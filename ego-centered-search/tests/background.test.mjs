import test from 'node:test';
import assert from 'node:assert/strict';

class Events {
  listeners = [];
  addListener = listener => this.listeners.push(listener);
  emit = async (...args) => { for (const listener of this.listeners) await listener(...args); };
}

test('a delayed close receipt cannot cancel a newly reopened search session', async () => {
  const sent = [], created = [], searched = [];
  const port = { onMessage: new Events(), onDisconnect: new Events(), postMessage: message => sent.push(message) };
  const source = { id: 7, windowId: 3, url: 'https://example.org', title: 'Current page' };
  globalThis.chrome = {
    runtime: { id: 'test-extension', connectNative: () => port, onStartup: new Events(), onInstalled: new Events(), onMessage: new Events() },
    tabs: { query: async options => { assert.deepEqual(options, { active: true, currentWindow: true }); return [source]; }, create: async options => { created.push(options); return { id: 99 }; } },
    windows: { get: async () => ({ left: 10, top: 25, width: 1200, height: 800 }), update: async () => {} },
    commands: { onCommand: new Events(), getAll: async () => [] },
    action: { onClicked: new Events(), setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
    search: { query: async options => searched.push(options) }
  };
  try {
    await import('../extension/background.js?race-regression');
    await port.onMessage.emit({ type: 'ready' });
    const command = () => chrome.commands.onCommand.emit('open-search', source);
    const settle = () => new Promise(resolve => setImmediate(resolve));
    await command(); await settle();
    const first = sent.find(message => message.type === 'toggle');
    assert.equal(first.items, undefined, 'the panel has no candidate list');
    await command(); await settle();
    const second = sent.filter(message => message.type === 'toggle')[1];
    assert.ok(second, 'the second key press must reach the panel, even before its old close receipt arrives');
    assert.notEqual(first.token, second.token);
    await port.onMessage.emit({ type: 'closed', token: first.token });
    const before = sent.length;
    await port.onMessage.emit({ type: 'query', token: first.token, query: 'old', requestId: 1 });
    assert.equal(sent.length, before, 'ignore queries from an old presentation');
    await port.onMessage.emit({ type: 'submit', token: second.token, query: 'example.com' });
    assert.deepEqual(created, [{ windowId: 3, active: true, url: 'https://example.com/' }]);
    assert.ok(sent.some(message => message.type === 'dismiss' && message.token === second.token));
    const submit = async (query, mode = null, id = null) => {
      // Also exercise the active-tab lookup without the broad tabs permission.
      await chrome.commands.onCommand.emit('open-search'); await settle();
      const token = sent.filter(message => message.type === 'toggle').at(-1).token;
      await port.onMessage.emit({ type: 'submit', token, query, mode, id });
    };
    await submit('b 中文 & 数学');
    assert.equal(new URL(created.at(-1).url).hostname, 'search.bilibili.com');
    assert.equal(new URL(created.at(-1).url).searchParams.get('keyword'), '中文 & 数学');
    await submit('解释公式', 'c');
    assert.equal(new URL(created.at(-1).url).hostname, 'chatgpt.com');
    assert.equal(new URL(created.at(-1).url).searchParams.get('q'), '解释公式');
    assert.match(new URL(created.at(-1).url).hash, /^#ego-search=[a-f0-9-]{36}$/);
    await submit('默认搜索');
    assert.deepEqual(searched, [{ text: '默认搜索', tabId: 99 }]);
    const count = created.length;
    await submit('b ');
    assert.equal(created.length, count, 'a shortcut without terms must not navigate');
    await submit('数学', null, 'tab:7');
    assert.equal(created.length, count, 'a stale removed tab action must not navigate');
  } finally { delete globalThis.chrome; }
});

test('current-conversation preview and numeric component actions stay in the bound tab and session',async()=>{
 const sent=[],browserMessages=[];const port={onMessage:new Events(),onDisconnect:new Events(),postMessage:m=>sent.push(m)};
 const source={id:7,windowId:3,url:'https://chatgpt.com/c/a-b'};
 globalThis.chrome={runtime:{id:'test-extension',connectNative:()=>port,onStartup:new Events(),onInstalled:new Events(),onMessage:new Events()},tabs:{get:async()=>source,sendMessage:async(id,m)=>{browserMessages.push({id,...m});return m.type==='chatgpt-preview-probe'?{url:source.url}:{started:true,applied:true};}},windows:{get:async()=>({left:0,top:0,width:1200,height:800})},commands:{onCommand:new Events(),getAll:async()=>[]},action:{onClicked:new Events(),setBadgeText(){},setTitle(){}}};
 try{
  await import('../extension/background.js?component-session');await port.onMessage.emit({type:'ready'});
  await chrome.commands.onCommand.emit('open-search',source);await new Promise(r=>setImmediate(r));
  const token=sent.find(m=>m.type==='toggle').token;
  await port.onMessage.emit({type:'mode-change',mode:'c',token});assert.equal(browserMessages[1].type,'chatgpt-preview-start');assert.equal(browserMessages[0].id,7);
  const control='ego-12345678-1234-1234-1234-123456789abc-1';
  await port.onMessage.emit({type:'component',token:token-1,control,action:'set',value:'6',sequence:1});assert.equal(browserMessages.length,2);
  await port.onMessage.emit({type:'component',token,control,action:'set',value:'6',sequence:1});
  assert.equal(browserMessages[2].id,7);assert.equal(browserMessages[2].nonce,browserMessages[1].nonce);assert.equal(browserMessages[2].session,token);
 }finally{delete globalThis.chrome;}
});
