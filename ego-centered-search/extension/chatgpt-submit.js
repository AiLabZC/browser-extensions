// Inert on ordinary ChatGPT pages. Only an extension-created, one-use job may send.
(() => {
  const match = location.hash.match(/^#ego-search=([a-f0-9-]{36})$/i);
  if (window !== window.top) return;
  let activeWatch, activeNonce, interactionSession, lastInteraction = 0;
  function startCapture(nonce, base = 0) {
    activeWatch?.(); activeNonce = nonce; lastInteraction = 0;
    if (globalThis.EgoChatCapture) {
      let revision = base;
      const stop = EgoChatCapture.watch(document, snapshot => {
        chrome.runtime.sendMessage({ type: 'chatgpt-snapshot', nonce, revision: ++revision, snapshot }).catch(() => {});

      });
      activeWatch = stop;
      window.addEventListener('pagehide', stop, { once: true });
    }
  }
  chrome.runtime.onMessage?.addListener((message, sender, respond) => {
    if(sender.id !== chrome.runtime.id) return;
    if(message?.type === 'chatgpt-preview-probe') { respond({url:location.origin==='https://chatgpt.com' && /^\/c\/[^/]+$/.test(location.pathname) ? location.href : null}); return; }
    if(message?.type === 'chatgpt-preview-start') {
      chrome.runtime.sendMessage({type:'chatgpt-preview-request'}).then(preview=>{
        if(preview?.nonce !== message.nonce) {respond({started:false});return;}
        startCapture(preview.nonce,preview.revision);respond({started:true});
      }).catch(()=>respond({started:false})); return true;
    }
    if(message?.type === 'chatgpt-component') {
      if(message.nonce!==activeNonce || !activeWatch || !Number.isSafeInteger(message.sequence)) {respond({applied:false});return;}
      chrome.runtime.sendMessage({type:'chatgpt-preview-request'}).then(async preview=>{
        if(preview?.nonce!==activeNonce) return {applied:false};
        if(interactionSession!==message.session){interactionSession=message.session;lastInteraction=0;}
        if(message.sequence<=lastInteraction)return {applied:false};
        lastInteraction=message.sequence;
        return activeWatch.interact(message);
      }).then(respond).catch(()=>respond({applied:false}));return true;
    }
  });
  if (!match) {
    if (!/^\/c\/[^/]+$/.test(location.pathname || '')) return;
    // A full navigation after sending loses the URL nonce. Only the background's
    // exact bound conversation tab can resume, and this path never sends.
    chrome.runtime.sendMessage({type:'chatgpt-preview-request'}).then(preview => {
      if (preview?.nonce) startCapture(preview.nonce, preview.revision);
    }).catch(()=>{});
    return;
  }
  const nonce = match[1];
  const ask = type => chrome.runtime.sendMessage({ type, nonce });
  let timer, observer, checkQueued = false, stopped = false, phase = 'waiting', submittedAt = 0;
  const started = Date.now();
  const textOf = editor => (editor.value ?? editor.innerText ?? '').replace(/\r\n/g, '\n').trim();
  const findEditor = () => {
    const legacy = document.querySelector('#prompt-textarea');
    if (legacy) return legacy;
    const candidates = [...document.querySelectorAll('main [contenteditable="true"][role="textbox"], main textarea')];
    return candidates.length === 1 ? candidates[0] : null;
  };
  const canSend = button => button && button.isConnected !== false && !button.disabled && button.getAttribute('aria-disabled') !== 'true' && button.getClientRects().length;
  function finish(success) {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    observer?.disconnect();
    document.removeEventListener('keydown', cancelForUser, true);
    document.removeEventListener('beforeinput', cancelForUser, true);
    chrome.runtime.sendMessage({ type: 'chatgpt-finished', nonce, success }).catch(() => {});
  }
  function cancelForUser(event) { if (event.isTrusted && phase !== 'submitted') finish(false); }
  ask('chatgpt-request').then(job => {
    if (!job?.query) return;
    startCapture(nonce);
    document.addEventListener('keydown', cancelForUser, true);
    document.addEventListener('beforeinput', cancelForUser, true);
    async function check() {
      checkQueued = false;
      if (stopped) return;
      if (Date.now() - started > 60000) { finish(false); return; }
      const editor = findEditor();
      if (!editor) return;
      if (phase === 'submitted') {
        if (!textOf(editor) || document.querySelector('[data-testid="stop-button"]')) finish(true);
        else if (Date.now() - submittedAt > 10000) finish(false);
        return;
      }
      if (phase !== 'waiting' || textOf(editor) !== job.query) return;
      const button = document.querySelector('[data-testid="send-button"]') || editor.closest('form')?.querySelector('button[type="submit"]');
      if (!canSend(button)) return;
      phase = 'claiming';
      try {
        const permission = await ask('chatgpt-claim');
        if (stopped || !permission?.allowed || textOf(editor) !== job.query || findEditor() !== editor || !canSend(button)) { finish(false); return; }
        // Claim first: refreshes and delayed callbacks can never send a second time.
        phase = 'submitted'; submittedAt = Date.now();
        button.click();
      } catch { finish(false); }
    }
    if (typeof MutationObserver === 'function' && document.documentElement) {
      observer = new MutationObserver(() => {
        if (stopped || checkQueued) return;
        checkQueued = true;
        Promise.resolve().then(check);
      });
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled'] });
    }
    timer = setInterval(check, 200);
    check();
  }).catch(() => {});
})();
