export function toURL(input) {
  const value = input.trim();
  if (!value || /\s/.test(value)) return null;
  // Only navigation schemes are accepted. Never execute javascript:, data:, or shell input.
  if (/^(https?|file|chrome|chrome-extension|ego):/i.test(value)) {
    try { return new URL(value).href; } catch { return null; }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^localhost:\d+/i.test(value) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(value)) return null;
  if (/^(localhost|\[[\da-f:]+\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]|$)/i.test(value)) {
    try { return new URL(`http://${value}`).href; } catch { return null; }
  }
  if (/^[^/:]+(?:\.[^/:.]+)+(?::\d+)?(?:[/?#]|$)/.test(value)) {
    try { return new URL(`https://${value}`).href; } catch { return null; }
  }
  return null;
}

import './input-model.js';

export function buildSubmission(query, mode = null) {
  const input = globalThis.EgoSearchInput.resolveInput(query, mode);
  if (!input || !input.query.trim()) return null;
  const text = input.query.trim().replace(/\r\n/g, '\n');
  if (input.mode === 'b') {
    const url = new URL('https://search.bilibili.com/all');
    url.searchParams.set('keyword', text);
    return { kind: 'site', url: url.href, query: text };
  }
  if (input.mode === 'c') {
    const url = new URL('https://chatgpt.com/');
    url.searchParams.set('q', text);
    return { kind: 'chatgpt', url: url.href, query: text };
  }
  const url = toURL(text);
  return url ? { kind: 'url', url, query: text } : { kind: 'search', query: text };
}
