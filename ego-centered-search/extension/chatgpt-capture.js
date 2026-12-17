// Export only the rendered conversation. Never inspect account/session internals.
(() => {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'FORM', 'TEXTAREA', 'INPUT', 'SELECT', 'NAV']);
  const imageSource = node => node.currentSrc || node.src || node.getAttribute('href') || node.getAttribute('xlink:href') || '';
  const RASTER = /^data:image\/(png|jpeg|webp|gif|avif);/i;
  const TRANSPARENT_RGBA_RE = /^rgba\([^)]*,\s*0\s*\)$/;
  const EDITOR_ARIA_RE = /编辑代码|code editor|edit code/i;
  const THINKING_LABEL_RE = /思考|thought|thinking|reasoning|分析中/i;
  const URL_REF_RE = /url\(/i;
  const HASH_REF_RE = /#([^"')]+)["']?\)/;
  const STOP_BTN_SELECTOR = '[data-testid="stop-button"],button[aria-label="停止"],button[aria-label="Stop"],button[aria-label="Stop generating"]';
  const SVG_PROPS = ['fill','stroke','stroke-width','opacity','fill-opacity','stroke-opacity','stroke-linecap','stroke-linejoin','font-size','font-family','font-weight','text-anchor','dominant-baseline','stop-color','stop-opacity','color'];

  function capture(document, assets = new Map(), components) {
    components?.begin();
    const root = document.querySelector('main');
    if (!root) return { turns: [], status: 'waiting' };
    const articles = [...root.querySelectorAll('article[data-testid^="conversation-turn-"]')];
    let sources = articles.length ? articles : [...root.querySelectorAll('[data-message-author-role]')];
    const semanticRoles = new Map();
    const headingRole = heading => {
      const label = heading.textContent.replace(/\s/g, '').replace(/[：:]$/, '').toLowerCase();
      return ['你说', 'yousaid'].includes(label) ? 'user' : ['chatgpt说', 'chatgptsaid'].includes(label) ? 'assistant' : null;
    };
    if (!sources.length) {
      const headings = [...root.querySelectorAll('h4')].filter(heading => headingRole(heading));
      sources = headings.map(heading => {
        let source = heading;
        while (source.parentElement && source.parentElement !== root) {
          const parent = source.parentElement;
          if (parent.querySelector('form') || headings.filter(h => parent.contains(h)).length !== 1) break;
          source = parent;
        }
        semanticRoles.set(source, headingRole(heading));
        return source;
      });
    }

    const inspectVisibility = element => {
      if (element.hidden || element.getAttribute('aria-hidden') === 'true' || element.classList.contains('sr-only')) {
        return { ok: false, style: null };
      }
      if (element.style?.display === 'none' || element.style?.visibility === 'hidden') {
        return { ok: false, style: null };
      }
      const style = document.defaultView?.getComputedStyle(element) || null;
      return {
        ok: style?.display !== 'none' && style?.visibility !== 'hidden',
        style,
      };
    };

    function codePaint(original, copy, surface = false, cachedStyle = null) {
      const style = cachedStyle || document.defaultView?.getComputedStyle(original);
      if (style?.color) copy.setAttribute('data-ego-ink', style.color);
      if (!surface) return;
      for (let node = original; node && node !== root; node = node.parentElement) {
        const nodeStyle = node === original && style ? style : document.defaultView?.getComputedStyle(node);
        const color = nodeStyle?.backgroundColor;
        if (color && color !== 'transparent' && !TRANSPARENT_RGBA_RE.test(color)) {
          copy.setAttribute('data-ego-paper', color);
          break;
        }
      }
    }

    function clone(node, inCode = false, inFoldedDetails = false) {
      if (node.nodeType === 3) return document.createTextNode(node.textContent);
      if (node.nodeType !== 1) return null;
      const widget = components?.render(node, child => clone(child, inCode, inFoldedDetails));
      if (widget) return widget;
      const tag = node.tagName;
      if (SKIP.has(tag)) return null;
      if (inFoldedDetails && tag !== 'SUMMARY') return null;

      // KaTeX provides public MathML for the visible formula. Use that directly
      // instead of duplicating its visual HTML and accessibility representation.
      if (node.classList.contains('katex')) {
        const math = node.querySelector('math');
        if (math) return math.cloneNode(true);
      }

      const vis = inspectVisibility(node);
      if (!vis.ok) return null;

      const nextFolded = inFoldedDetails || (tag === 'DETAILS' && !node.open);

      if ((node.getAttribute('role') === 'textbox' && EDITOR_ARIA_RE.test(node.getAttribute('aria-label') || '')) || node.classList.contains('cm-content')) {
        const pre = document.createElement('pre'), code = document.createElement('code');
        codePaint(node, pre, true, vis.style);
        const lines = node.children;
        if (lines.length) {
          for (let index = 0; index < lines.length; index += 1) {
            if (index) code.append(document.createTextNode('\n'));
            for (const child of lines[index].childNodes) {
              const copied = clone(child, true, nextFolded);
              if (copied) code.append(copied);
            }
          }
        } else {
          for (const child of node.childNodes) {
            const copied = clone(child, true, nextFolded);
            if (copied) code.append(copied);
          }
        }
        pre.append(code);
        return pre;
      }

      if (tag === 'BUTTON') {
        const label = (node.innerText || node.textContent || node.getAttribute('aria-label') || '').trim();
        if (!THINKING_LABEL_RE.test(label)) return null;
        const labelNode = document.createElement('strong');
        labelNode.className = 'thinking-label';
        labelNode.textContent = label;
        return labelNode;
      }

      if (node.tagName.toLowerCase() === 'svg') {
        const result = node.cloneNode(true), bounds = node.getBoundingClientRect();
        if (bounds.width > 0 && bounds.height > 0) {
          result.setAttribute('width', String(Math.round(bounds.width)));
          result.setAttribute('height', String(Math.round(bounds.height)));
          if (!result.hasAttribute('viewBox')) result.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
        }
        const originals = [node, ...node.querySelectorAll('*')], copies = [result, ...result.querySelectorAll('*')];
        for (let i = 0; i < originals.length; i += 1) {
          const original = originals[i], copy = copies[i];
          const style = original === node && vis.style ? vis.style : document.defaultView?.getComputedStyle(original);
          for (let p = 0; p < SVG_PROPS.length; p += 1) {
            const property = SVG_PROPS[p];
            let value = style?.getPropertyValue(property);
            if (!value) continue;
            if (URL_REF_RE.test(value)) {
              const reference = value.match(HASH_REF_RE);
              if (reference) value = `url(#${reference[1]})`;
            }
            copy.setAttribute(property, value);
          }
          if (original.tagName.toLowerCase() === 'image') {
            const src = imageSource(original), portable = assets.get(src);
            if (portable) { copy.setAttribute('href', portable); copy.removeAttribute('xlink:href'); }
          }
        }
        return result;
      }

      const nextInCode = inCode || tag === 'PRE' || tag === 'CODE';
      const result = node.cloneNode(false);
      if (nextInCode) codePaint(node, result, tag === 'PRE', vis.style);
      if (tag === 'IMG') {
        const original = imageSource(node), source = assets.get(original) || original;
        if (!/^https?:/i.test(source) && !RASTER.test(source)) {
          const pending = document.createElement('span');
          pending.className = 'chat-image-pending';
          pending.textContent = node.alt || '图片载入中…';
          return pending;
        }
        result.setAttribute('src', source);
        result.removeAttribute('srcset');
      }
      if (tag === 'A' && node.href) result.setAttribute('href', node.href);

      for (const child of node.childNodes) {
        const copied = clone(child, nextInCode, nextFolded);
        if (copied) result.append(copied);
      }
      return result;
    }

    const turns = sources.map((source, index) => {
      const author = source.matches('[data-message-author-role]') ? source : source.querySelector('[data-message-author-role]');
      const role = author?.getAttribute('data-message-author-role') || semanticRoles.get(source);
      if (!['user', 'assistant'].includes(role)) return null;
      if (role === 'assistant') components?.register(source, source.getAttribute('data-testid') || `turn-${index}`);
      const copied = clone(source, false, false);
      return copied ? { id: source.getAttribute('data-testid') || `turn-${index}`, role, html: copied.outerHTML } : null;
    }).filter(Boolean);

    const streaming = !!document.querySelector(STOP_BTN_SELECTOR);
    return { turns, status: streaming ? 'streaming' : turns.some(turn => turn.role === 'assistant') ? 'complete' : 'waiting' };
  }

  async function inlineImage(node, signal) {
    const source = imageSource(node);
    if (RASTER.test(source)) return source;
    if (!/^https?:|^blob:|^data:image\/svg\+xml/i.test(source)) return null;
    try {
      const response = await fetch(source, { credentials:'include', signal });
      if (!response.ok) throw new Error('image response');
      const blob = await response.blob();
      if (!/^image\/(png|jpeg|webp|gif|avif)$/i.test(blob.type) || blob.size > 5_500_000) throw new Error('image format or size');
      return await new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob);
      });
    } catch {
      if (signal.aborted || !node.complete || !node.naturalWidth) return null;
      try {
        const canvas = node.ownerDocument.createElement('canvas');
        canvas.width = node.naturalWidth; canvas.height = node.naturalHeight;
        if (canvas.width * canvas.height > 16_000_000) return null;
        canvas.getContext('2d').drawImage(node, 0, 0);
        const data = canvas.toDataURL('image/png');
        return data.length < 7_400_000 ? data : null;
      } catch { return null; }
    }
  }

  function watch(document, publish, options = {}) {
    let last = '', lastStatus = '', timer, stopped = false, dirty = true;
    const components = globalThis.EgoChatComponents?.create(document);
    const assets = new Map(), attempts = new Map(), controllers = new Set();
    const loadImage = options.loadImage || inlineImage;
    function prepareImages() {
      for (const node of document.querySelectorAll('main img,main svg image')) {
        if (node.closest('form,nav,[hidden],[aria-hidden="true"]')) continue;
        const source = imageSource(node);
        if (!source || assets.has(source) || RASTER.test(source) || Date.now() - (attempts.get(source) || 0) < 15000 || controllers.size >= 4) continue;
        attempts.set(source, Date.now());
        const controller = new AbortController(); controllers.add(controller);
        const timeout = setTimeout(() => controller.abort(), 10000);
        Promise.resolve(loadImage(node, controller.signal)).then(data => {
          if (!stopped && typeof data === 'string' && RASTER.test(data)) {
            assets.set(source, data);
            dirty = true;
            update();
          }
        }).catch(()=>{}).finally(()=>{ clearTimeout(timeout); controllers.delete(controller); });
      }
    }
    function update(force = false) {
      if (stopped) return;
      if (!force && !dirty && lastStatus === 'complete' && !document.querySelector(STOP_BTN_SELECTOR)) {
        return;
      }
      dirty = false;
      prepareImages();
      const snapshot = capture(document, assets, components), serialized = JSON.stringify(snapshot);
      lastStatus = snapshot.status;
      if (serialized !== last) { last = serialized; publish(snapshot); }
    }
    const observer = new MutationObserver(() => {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => update(true), 120);
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'aria-expanded', 'open', 'data-state', 'src', 'srcset', 'href'] });
    const interval = setInterval(() => update(false), 1000);
    update(true);
    const stop = () => { stopped = true; observer.disconnect(); clearTimeout(timer); clearInterval(interval); for (const controller of controllers) controller.abort(); };
    stop.interact = async action => {
      const result = components?.apply(action) || {applied:false};
      dirty = true;
      await new Promise(resolve => setTimeout(resolve,50));
      update(true); return result;
    };
    return stop;
  }
  globalThis.EgoChatCapture = { capture, watch, inlineImage };
})();
