import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');

function createCandidateContext() {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
  window.eval(read('extension/input-model.js'));
  window.eval(read('extension/candidates.js'));
  return { window, api: window.EgoSearchCandidates };
}

function createPanelDom({ withTimers = true } = {}) {
  const html = read('native/Panel.html');
  const { window } = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  const messages = [];

  window.webkit = {
    messageHandlers: {
      ego: {
        postMessage: msg => messages.push(msg),
      },
    },
  };
  window.EgoChatView = {
    bind: () => ({ focusNext: () => false, isMediaOpen: () => false, reset() {} }),
    receiver: () => ({ reset() {}, receive() {} }),
    render() {},
  };

  let nextTimer = 1;
  const timers = new Map();
  if (withTimers) {
    window.setTimeout = (fn, _ms) => {
      const id = nextTimer++;
      timers.set(id, fn);
      return id;
    };
    window.clearTimeout = id => timers.delete(id);
  }

  let nextFrame = 1;
  const frames = new Map();
  window.requestAnimationFrame = fn => {
    const id = nextFrame++;
    frames.set(id, fn);
    return id;
  };
  window.cancelAnimationFrame = id => frames.delete(id);

  window.eval(read('extension/input-model.js'));
  window.eval(read('extension/candidates.js'));
  const inlineScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  window.eval(inlineScript);

  const input = window.document.querySelector('#query');

  return {
    window,
    messages,
    input,
    show(extra = {}) {
      window.receive({ type: 'show', token: 77, ...extra });
    },
    type(text) {
      input.value = text;
      input.setSelectionRange(text.length, text.length);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    key(key, opts = {}) {
      const ev = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts });
      input.dispatchEvent(ev);
    },
    flushTimers() {
      const pending = [...timers.values()];
      timers.clear();
      pending.forEach(fn => fn());
    },
    flushFrames() {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(fn => fn());
    },
  };
}

test('evaluateMath handles precedence, parentheses, floating precision, and rejects invalid input', () => {
  const { window, api } = createCandidateContext();
  try {
    assert.equal(api.evaluateMath('2 + 3 * 4'), '14');
    assert.equal(api.evaluateMath('(2 + 3) * 4'), '20');
    assert.equal(api.evaluateMath('2^10'), '1024');
    assert.equal(api.evaluateMath('10 % 3'), '1');
    assert.equal(api.evaluateMath('-5 + 12'), '7');
    assert.equal(api.evaluateMath('0.1 + 0.2'), '0.3');
    assert.equal(api.evaluateMath('6 × 7'), '42');

    assert.equal(api.evaluateMath('42'), null);
    assert.equal(api.evaluateMath('1 / 0'), null);
    assert.equal(api.evaluateMath('hello'), null);
    assert.equal(api.evaluateMath('127.0.0.1'), null);
    assert.equal(api.evaluateMath('alert(1)'), null);
    assert.equal(api.evaluateMath('process.exit(1)'), null);
  } finally {
    window.close();
  }
});

test('buildCandidates merges direct action, math, mode shortcut, history, quick sites, and live suggestions', () => {
  const { window, api } = createCandidateContext();
  try {
    assert.equal(api.buildCandidates({ input: '   ' }).length, 0);

    const urlCands = api.buildCandidates({ input: 'github.com' });
    assert.equal(urlCands[0].kind, 'url');
    assert.equal(urlCands.some(c => c.kind === 'site' && c.subtitle === 'github.com'), false);

    const calcCands = api.buildCandidates({ input: '2+2' });
    assert.equal(calcCands[0].kind, 'search');
    assert.equal(calcCands[1].kind, 'calc');
    assert.equal(calcCands[1].copyValue, '4');

    const modeCands = api.buildCandidates({ input: 'c' });
    assert.equal(modeCands.some(c => c.kind === 'mode' && c.modeKey === 'c'), true);

    const merged = api.buildCandidates({
      input: 'git',
      mode: null,
      history: [
        { query: 'git rebase -i', subtitle: '最近搜索' },
        { query: 'b 站音乐', mode: 'b', subtitle: '在 B 站搜索' },
      ],
      remoteSuggestions: ['git', 'github', 'git cherry-pick'],
      maxTotal: 6,
    });
    assert.equal(merged[0].kind, 'search');
    assert.equal(merged.some(c => c.kind === 'history' && c.title === 'git rebase -i'), true);
    assert.equal(merged.some(c => c.title === 'b 站音乐'), false, 'history must respect active mode');
    assert.equal(merged.some(c => c.kind === 'site' && c.title === 'GitHub'), true);
    assert.equal(merged.some(c => c.kind === 'suggest' && c.title === 'git cherry-pick'), true);
    assert.equal(merged.filter(c => (c.submitQuery || '').toLowerCase() === 'git').length, 1, 'must deduplicate primary query');
    assert.ok(merged.length <= 6);

    const biliCands = api.buildCandidates({ input: '线代', mode: 'b', remoteSuggestions: ['线性代数'] });
    assert.equal(biliCands[0].kind, 'bilibili');
    assert.equal(biliCands[1].kind, 'suggest');
    assert.equal(biliCands[1].submitMode, 'b');
  } finally {
    window.close();
  }
});

test('Panel candidate dropdown interaction: keyboard navigation, Tab fill, stale suggest guard, copy calc, ChatGPT privacy', () => {
  const ui = createPanelDom();
  try {
    ui.show({
      history: [{ query: 'github actions docs', subtitle: '最近搜索' }],
    });
    ui.flushFrames();
    assert.equal(ui.messages.at(-1).type, 'layout');
    assert.equal(ui.messages.at(-1).height, 106);

    // 1. Typing shows local candidates immediately & debounces native suggest
    ui.type('git');
    const candidatesBox = ui.window.document.querySelector('#candidates');
    assert.equal(candidatesBox.hidden, false);
    const rows = () => [...ui.window.document.querySelectorAll('.candidate-row')];
    assert.ok(rows().length >= 3);
    assert.equal(rows()[0].classList.contains('is-active'), true);

    ui.flushFrames();
    const layoutMsg = ui.messages.filter(m => m.type === 'layout').at(-1);
    assert.ok(layoutMsg.height > 106);

    ui.flushTimers();
    const suggestReq = ui.messages.find(m => m.type === 'suggest');
    assert.ok(suggestReq);
    assert.equal(suggestReq.query, 'git');

    // 2. Stale suggest-results must be ignored
    const beforeCount = rows().length;
    ui.window.receive({
      type: 'suggest-results',
      token: 77,
      requestId: suggestReq.requestId - 1,
      suggestions: ['stale suggestion ignored'],
    });
    assert.equal(rows().some(r => r.textContent.includes('stale suggestion ignored')), false);
    assert.equal(rows().length, beforeCount);

    // Matching requestId appends remote suggestions
    ui.window.receive({
      type: 'suggest-results',
      token: 77,
      requestId: suggestReq.requestId,
      suggestions: ['git status tutorial'],
    });
    assert.equal(rows().some(r => r.textContent.includes('git status tutorial')), true);

    // 3. ArrowDown / ArrowUp moves selection; Tab fills selected candidate
    ui.key('ArrowDown');
    assert.equal(rows()[1].classList.contains('is-active'), true);
    assert.equal(rows()[1].getAttribute('aria-selected'), 'true');
    ui.key('ArrowUp');
    assert.equal(rows()[0].classList.contains('is-active'), true);

    ui.key('ArrowDown');
    const secondText = rows()[1].querySelector('.candidate-title').textContent;
    ui.key('Tab');
    assert.equal(ui.input.value, secondText);

    // Pressing Enter submits selected candidate cleanly with NO id property
    ui.key('Enter');
    const submitMsg = ui.messages.find(m => m.type === 'submit');
    assert.ok(submitMsg);
    assert.equal(submitMsg.query, secondText);
    assert.equal(submitMsg.id, undefined);
    assert.equal(candidatesBox.hidden, true);

    // 4. Math calc row copies without submitting
    ui.show();
    ui.type('0.1 + 0.2');
    const calcIdx = rows().findIndex(r => r.classList.contains('is-calc'));
    assert.ok(calcIdx > 0);
    for (let i = 0; i < calcIdx; i += 1) ui.key('ArrowDown');
    const submitBeforeCalc = ui.messages.filter(m => m.type === 'submit').length;
    ui.key('Enter');
    const copyMsg = ui.messages.findLast(m => m.type === 'copy');
    assert.equal(copyMsg.text, '0.3');
    assert.equal(ui.messages.filter(m => m.type === 'submit').length, submitBeforeCalc);

    // 5. ChatGPT mode preserves shortcut Tab & never fires remote suggest
    ui.show();
    ui.type('c');
    ui.key('Tab');
    assert.equal(ui.window.document.querySelector('#mode-name').textContent, 'ChatGPT');
    const suggestCountBefore = ui.messages.filter(m => m.type === 'suggest').length;
    ui.type('private prompt');
    ui.flushTimers();
    assert.equal(ui.messages.filter(m => m.type === 'suggest').length, suggestCountBefore);
  } finally {
    ui.window.close();
  }
});
