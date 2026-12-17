import { buildSubmission } from "./search.js";
import { ChatGPTJobs } from "./chatgpt-jobs.js";
import { ChatPreview, previewPackets } from './chat-preview.js';

const HOST = "com.egolite.centered_search";
let host;
let session;
let opening = false;
let nextToken = 0;
const timings = [];
let lastPaint;
let lastComponent;
let badgeIsError = false;
const chatGPTJobs = new ChatGPTJobs();
const previews = new ChatPreview();
let previewRevision = 0;
function sendPreview(preview) {
  if (!session || session.source.windowId !== preview.windowId || !host) return;
  for (const packet of previewPackets(preview.snapshot, session.token, ++previewRevision)) host.port.postMessage(packet);
}

function connectHost() {
  if (host) return host;
  const port = chrome.runtime.connectNative(HOST);
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {});
  const connection = { port, ready };
  host = connection;
  port.onMessage.addListener(async message => {
    if (host !== connection) return;
    if (message.type === "ready") { connection.warmed = true; resolveReady(); return; }
    if (message.type === "painted") { lastPaint = message; return; }
    if (message.type === "presented") {
      timings.push({ browserPreparationMs: session?.browserPreparationMs, ...message });
      if (timings.length > 20) timings.shift();
      return;
    }
    if (message.type === "closed") {
      if (session?.token === message.token) session = undefined;
      return;
    }
    const current = session;
    if (!current || message.token !== current.token) return;
    try {
      if (message.type === 'mode-change' && message.mode === 'c') {
        let preview=previews.byWindow.get(current.source.windowId);
        if(!preview) {
          const source=current.source;
          let probe; try {probe=await chrome.tabs.sendMessage(source.id,{type:'chatgpt-preview-probe'});} catch {return;}
          let url; try {url=new URL(probe?.url);} catch {return;}
          if(url.origin!=='https://chatgpt.com' || !/^\/c\/[^/]+$/.test(url.pathname))return;
          const nonce=crypto.randomUUID(); preview=previews.create(nonce,source.windowId,'');previews.bind(nonce,source.id);
          previews.resume({url:url.href,tab:{id:source.id}});sendPreview(preview);
          await chrome.tabs.sendMessage(source.id,{type:'chatgpt-preview-start',nonce});
        } else sendPreview(preview);
        return;
      }
      if (message.type === 'component') {
        const preview=previews.byWindow.get(current.source.windowId);
        if(!preview?.tabId || typeof message.control!=='string' || !/^ego-[a-f0-9-]+$/i.test(message.control) || !Number.isSafeInteger(message.sequence))return;
        lastComponent={stage:'sent',sequence:message.sequence,action:message.action};
        const result=await chrome.tabs.sendMessage(preview.tabId,{type:'chatgpt-component',nonce:preview.nonce,session:current.token,sequence:message.sequence,control:message.control,action:message.action,value:message.value});
        lastComponent={...lastComponent,stage:'returned',result};
        if(!result?.applied && session?.token===current.token)port.postMessage({type:'error',token:current.token,message:'此组件操作未完成，可在原网页中查看。'});
        return;
      }
      if (message.type === 'open-chat') {
        const preview = previews.byWindow.get(current.source.windowId);
        if (preview?.tabId) {
          port.postMessage({ type: 'dismiss', token: current.token }); session = undefined;
          await chrome.tabs.update(preview.tabId, { active: true });
          await chrome.windows.update(current.source.windowId, { focused: true });
        }
        return;
      }
      if (message.type === 'open-link') {
        const url = new URL(message.url);
        if (!['https:', 'http:'].includes(url.protocol)) return;
        await chrome.tabs.create({ windowId: current.source.windowId, url: url.href, active: true });
        port.postMessage({ type: 'dismiss', token: current.token }); session = undefined;
        return;
      }
      if (message.type === "submit" && typeof message.query === "string") {
        const query = message.query.slice(0, 8192);
        // Old candidate-list actions cannot be interpreted as a new direct submission.
        if (message.id) return;
        const item = buildSubmission(query, message.mode || null);
        if (!item) return;
        // Let navigation finish while the panel exits, with no extra wait after Enter.
        if (item.kind !== 'chatgpt') {
          port.postMessage({ type: "dismiss", token: current.token });
          session = undefined;
        }
        let nonce, target;
        try {
          let url = item.url;
          if (item.kind === 'chatgpt') {
            nonce = crypto.randomUUID();
            chatGPTJobs.create(item.query, nonce);
            sendPreview(previews.create(nonce, current.source.windowId, item.query));
            url += `#ego-search=${nonce}`;
          }
          target = await chrome.tabs.create({ windowId: current.source.windowId, active: item.kind !== 'chatgpt', ...(url ? { url } : {}) });
          if (nonce) { chatGPTJobs.bind(nonce, target.id); previews.bind(nonce, target.id); }
        } catch (error) {
          if (nonce) chatGPTJobs.cancel(nonce);
          throw error;
        }
        if (!item.url) await chrome.search.query({ text: item.query, tabId: target.id });
        if (item.kind !== 'chatgpt') await chrome.windows.update(current.source.windowId, { focused: true });
      }
    } catch (error) {
      console.error(error);
      badgeIsError = true;
      chrome.action.setBadgeText({ text: "!" });
      chrome.action.setTitle({ title: `搜索栏：${error.message}` });
      if (session?.token === current.token) port.postMessage({ type: 'error', token: current.token, message: `未能完成操作：${error.message}` });
    }
  });
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError;
    if (host === connection) { host = undefined; session = undefined; }
    rejectReady(new Error(error?.message || "搜索栏连接已关闭"));
    if (error) console.error("搜索栏连接失败:", error.message);
  });
  return connection;
}

async function showSearch(tab) {
  const started = performance.now();
  if (opening) return;
  opening = true;
  try {
    const connection = connectHost();
    const source = tab?.id ? tab : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (!source?.id || source.incognito) return;
    const [win] = await Promise.all([
      chrome.windows.get(source.windowId),
      connection.ready,
    ]);
    session = { source, token: ++nextToken, browserPreparationMs: performance.now() - started };
    // Visibility belongs to the panel. An asynchronous old "closed" receipt must
    // never turn a rapid reopen into another close.
    connection.port.postMessage({ type: "toggle", token: session.token, window: { left: win.left, top: win.top, width: win.width, height: win.height } });
    const preview = previews.byWindow.get(source.windowId);
    if (preview) sendPreview(preview);
    if (badgeIsError) {
      badgeIsError = false;
      chrome.action.setBadgeText({ text: "" });
      chrome.action.setTitle({ title: "打开居中搜索栏（⌥Space）" });
    }
  } catch (error) {
    console.error(error);
    badgeIsError = true;
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#b45309" });
    chrome.action.setTitle({ title: `搜索栏未连接：${error.message}` });
  } finally { opening = false; }
}

chrome.commands.onCommand.addListener((name, tab) => {
  if (name === "open-search") showSearch(tab);
});
chrome.action.onClicked.addListener(tab => showSearch(tab));
chrome.runtime.onStartup.addListener(() => connectHost());
chrome.runtime.onInstalled.addListener(() => connectHost());
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id === chrome.runtime.id && message?.type === 'chatgpt-preview-request') { respond(previews.resume(sender)); return; }
  if (sender.id === chrome.runtime.id && message?.type === 'chatgpt-snapshot') {
    const preview = previews.accept(message, sender);
    if (preview) sendPreview(preview);
    respond({ accepted: !!preview });
    return;
  }
  if (sender.id === chrome.runtime.id && ['chatgpt-request', 'chatgpt-claim', 'chatgpt-finished'].includes(message?.type)) {
    chatGPTJobs.handle(message, sender).then(result => {
      if (result?.finished) {
        badgeIsError = !result.success;
        chrome.action.setBadgeText({ text: result.success ? '' : '!' });
        chrome.action.setTitle({ title: result.success ? '已发送到 ChatGPT' : 'ChatGPT 未自动发送，请检查页面中的问题后手动发送' });
        const preview = previews.find(message.nonce);
        if (preview && !result.success) { preview.snapshot = { ...preview.snapshot, status: 'send-failed' }; sendPreview(preview); }
      }
      respond(result);
    }).catch(() => respond(null));
    return true;
  }
  if (sender.id === chrome.runtime.id && message?.type === "diagnostics") {
    chrome.commands.getAll().then(commands => respond({ ready: !!host?.warmed, visible: !!session, commands, lastPaint, lastComponent, timings }));
    return true;
  }
});
chrome.tabs.onRemoved?.addListener(tabId => {
  for (const preview of previews.byWindow.values()) if (preview.tabId === tabId) {
    preview.tabId = null; preview.snapshot = { ...preview.snapshot, status: 'closed' }; sendPreview(preview);
  }
});
connectHost();
