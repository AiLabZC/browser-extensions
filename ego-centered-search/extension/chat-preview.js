export class ChatPreview {
  constructor() {
    this.byWindow = new Map();
    this.byNonce = new Map();
    this.byTabId = new Map();
  }
  create(nonce, windowId, query) {
    const previous = this.byWindow.get(windowId);
    if (previous) {
      this.byNonce.delete(previous.nonce);
      if (previous.tabId !== null && previous.tabId !== undefined) {
        this.byTabId.delete(previous.tabId);
      }
    }
    const preview = { nonce, windowId, query, revision: 0, tabId: null, snapshot: { query, turns: [], status: 'sending' } };
    this.byWindow.set(windowId, preview);
    this.byNonce.set(nonce, preview);
    return preview;
  }
  bind(nonce, tabId) {
    const item = this.byNonce.get(nonce);
    if (!item) return;
    if (item.tabId !== null && item.tabId !== undefined) {
      this.byTabId.delete(item.tabId);
    }
    item.tabId = tabId;
    if (tabId !== null && tabId !== undefined) {
      this.byTabId.set(tabId, item);
    }
  }
  find(nonce) { return this.byNonce.get(nonce); }
  resume(sender) {
    let url; try { url = new URL(sender.url); } catch { return null; }
    if (url.origin !== 'https://chatgpt.com' || !/^\/c\/[^/]+$/.test(url.pathname)) return null;
    const item = this.byTabId.get(sender.tab?.id);
    if (!item || (item.conversationPath && item.conversationPath !== url.pathname)) return null;
    if (!url.pathname.includes('local-chatgpt')) item.conversationPath = url.pathname;
    return { nonce: item.nonce, revision: item.revision };
  }
  accept(message, sender) {
    const item = this.byNonce.get(message.nonce);
    let parsedUrl; try { parsedUrl = new URL(sender.url); } catch { return null; }
    if (!item || parsedUrl.origin !== 'https://chatgpt.com' || sender.tab?.id !== item.tabId || !Number.isSafeInteger(message.revision) || message.revision <= item.revision) return null;
    if (item.conversationPath && parsedUrl.pathname !== item.conversationPath) return null;
    const input = message.snapshot;
    if (!input || !Array.isArray(input.turns) || !['waiting', 'streaming', 'complete'].includes(input.status)) return null;
    let estimatedSize = 128;
    for (let i = 0; i < input.turns.length; i += 1) {
      const turn = input.turns[i];
      if (!turn || typeof turn.id !== 'string' || !['user', 'assistant'].includes(turn.role) || typeof turn.html !== 'string') return null;
      estimatedSize += turn.id.length + turn.html.length + 48;
    }
    if (estimatedSize > 8_000_000) {
      item.snapshot = { ...item.snapshot, status: 'too-large' };
    } else {
      item.snapshot = { query: item.query, status: input.status, turns: input.turns.map(({ id, role, html }) => ({ id, role, html })) };
    }
    const path = parsedUrl.pathname;
    if (!item.conversationPath && /^\/c\/[a-f0-9-]+$/i.test(path) && input.turns.length) item.conversationPath = path;
    item.revision = message.revision;
    return item;
  }
}

export function previewPackets(snapshot, token, revision) {
  const serialized = JSON.stringify(snapshot), chunks = [];
  for (let start = 0; start < serialized.length;) {
    let end = Math.min(start + 48000, serialized.length);
    if (end < serialized.length && /[\uD800-\uDBFF]/.test(serialized[end - 1])) end--;
    chunks.push(serialized.slice(start, end)); start = end;
  }
  return chunks.map((text, index) => ({ type: 'chat-chunk', token, revision, index, count: chunks.length, text }));
}
