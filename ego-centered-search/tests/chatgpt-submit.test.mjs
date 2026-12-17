import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extension/chatgpt-submit.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
async function page({ text = '测试问题', disabled = false, allowed = true, hash = '#ego-search=12345678-1234-1234-1234-123456789abc', afterClaim, modern = false } = {}) {
  const messages = [], events = new Map();
  let check, clicks = 0, now = 0, cleared = false;
  const editor = { innerText: text, closest: () => modern ? {querySelector:()=>button} : null };
  const button = { disabled, getAttribute: () => null, getClientRects: () => [{}], isConnected: true,
    click() { clicks++; editor.innerText = ''; } };
  const document = {
    querySelector: selector => selector === '#prompt-textarea' ? (modern ? null : editor) : selector === '[data-testid="send-button"]' ? (modern ? null : button) : null,
    querySelectorAll: () => modern ? [editor] : [],
    addEventListener: (type, listener) => events.set(type, listener), removeEventListener: type => events.delete(type)
  };
  const window = {}; window.top = window;
  vm.runInNewContext(source, { location: { hash }, window, document, Date: { now: () => now },
    setInterval: fn => { check = fn; return 1; }, clearInterval: () => { cleared = true; },
    chrome: { runtime: { sendMessage: async message => {
      messages.push(message);
      if (message.type === 'chatgpt-request') return { query: '测试问题' };
      if (message.type === 'chatgpt-claim') { afterClaim?.(editor, button); return { allowed }; }
    } } }
  });
  await flush();
  return { messages, editor, button, get clicks() { return clicks; }, get cleared() { return cleared; },
    async tick(time = now) { now = time; await check?.(); await flush(); },
    userInput() { events.get('beforeinput')?.({ isTrusted: true }); } };
}

test('only the exact prefilled question is sent, once, and success requires composer transition', async () => {
  const ui = await page();
  assert.equal(ui.clicks, 1);
  assert.equal(ui.messages.some(message => message.type === 'chatgpt-finished'), false);
  await ui.tick(); await ui.tick();
  assert.equal(ui.clicks, 1);
  assert.equal(ui.messages.at(-1).success, true);
  assert.equal(ui.cleared, true);
});

test('ordinary tabs, unrelated drafts, and disabled buttons cannot send', async () => {
  const ordinary = await page({ hash: '' });
  assert.equal(ordinary.messages.length, 0);
  const draft = await page({ text: '用户原有草稿' });
  assert.equal(draft.clicks, 0);
  await draft.tick(60001);
  assert.equal(draft.messages.at(-1).success, false);
  const disabled = await page({ disabled: true });
  assert.equal(disabled.clicks, 0);
  disabled.userInput(); disabled.button.disabled = false; await disabled.tick();
  assert.equal(disabled.clicks, 0, 'trusted editing cancels the job');
});

test('a denied claim or a changed draft during the claim cannot send', async () => {
  assert.equal((await page({ allowed: false })).clicks, 0);
  assert.equal((await page({ afterClaim: editor => { editor.innerText = '新的草稿'; } })).clicks, 0);
  assert.equal((await page({ afterClaim: (_, button) => { button.isConnected = false; } })).clicks, 0);
});

test('current ChatGPT semantic composer without a legacy id sends through its own form', async()=>{
  const ui=await page({modern:true});
  assert.equal(ui.clicks,1);
  await ui.tick();
  assert.equal(ui.messages.at(-1).success,true);
});
