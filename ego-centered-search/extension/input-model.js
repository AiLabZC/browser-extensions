// Shared by the native input and extension worker; no browser or DOM access.
(() => {
  const MODES = Object.freeze({
    c: Object.freeze({ key: 'c', label: 'ChatGPT', suffix: 'hatGPT', icon: 'icons/chatgpt.png' }),
    b: Object.freeze({ key: 'b', label: 'B 站', suffix: ' 站', icon: 'icons/bilibili.ico' })
  });
  function completionFor(value) {
    return MODES[value.toLowerCase()] || null;
  }
  function resolveInput(value, mode = null) {
    if (mode) return MODES[mode] ? { mode, query: value } : null;
    const prefix = value.trimStart().match(/^(c|b|gpt)\s+([\s\S]*)$/i);
    if (prefix) return { mode: prefix[1].toLowerCase() === 'gpt' ? 'c' : prefix[1].toLowerCase(), query: prefix[2] };
    return { mode: null, query: value };
  }
  globalThis.EgoSearchInput = Object.freeze({ MODES, completionFor, resolveInput });
})();
