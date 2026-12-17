import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function panel() {
  const elements = new Map(), keys = new Map(), messages = [], frames = new Map();
  let nextFrame = 0;
  const element = id => {
    if (!elements.has(id)) {
      const listeners = new Map(), classes = new Set(), attributes = new Map();
      elements.set(id, {
        hidden: false, textContent: '', selectionStart: 0, selectionEnd: 0, offsetHeight: 30,
        get value() { return this._value || ''; },
        set value(value) { this._value = value; this.selectionStart = this.selectionEnd = value.length; },
        classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); }, contains: name => classes.has(name) },
        setAttribute: (name, value) => attributes.set(name, value),
        addEventListener: (name, fn) => listeners.set(name, fn),
        emit: (name, event = {}) => listeners.get(name)?.(event),
        focus() { document.activeElement = this; }
      });
    }
    return elements.get(id);
  };
  const document = { body: element('body'), querySelector: element, addEventListener: (name, fn) => keys.set(name, fn) };
  const context = vm.createContext({ document, EgoChatView: { bind:()=>({reset(){}}), receiver: () => ({ reset() {}, receive() {} }) }, window: { webkit: { messageHandlers: { ego: { postMessage: item => messages.push(item) } } }, addEventListener() {} },
    requestAnimationFrame: fn => { frames.set(++nextFrame, fn); return nextFrame; }, cancelAnimationFrame: id => frames.delete(id) });
  vm.runInContext(fs.readFileSync(new URL('../extension/input-model.js', import.meta.url), 'utf8'), context);
  const html = fs.readFileSync(new URL('../native/Panel.html', import.meta.url), 'utf8');
  vm.runInContext([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1], context);
  context.window.receive({ type: 'show', token: 42 });
  return { element, messages, nativeTab: () => context.window.completeMode(), type(value) { element('#query').value = value; element('#query').emit('input'); },
    key(key, options = {}) { keys.get('keydown')({ key, target:element('#query'), preventDefault() {}, ...options }); },
    flush() { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn()); } };
}

test('c and b complete inline with icons, then submit the highlighted mode', () => {
  for (const [key, label, query] of [['c', 'ChatGPT', '解释公式'], ['b', 'B 站', '数学']]) {
    const ui = panel();
    ui.type(key);
    assert.equal(ui.element('#ghost').hidden, false);
    assert.match(ui.element('#preview-icon').src, /icons\//);
    ui.key('Tab');
    assert.equal(ui.element('#mode').hidden, false);
    assert.equal(ui.element('#mode-name').textContent, label);
    assert.equal(ui.element('body').classList.contains('scoped'), true);
    assert.equal(ui.element('#query').value, '');
    ui.type(query); ui.key('Enter'); ui.key('Enter');
    assert.equal(ui.messages.filter(message => message.type === 'submit').length, 1);
    const sent = ui.messages.find(message => message.type === 'submit');
    assert.equal(sent.query, query); assert.equal(sent.mode, key);
    assert.equal(ui.messages.some(message => message.type === 'query'), false);
    ui.flush();
    assert.equal(ui.messages.findLast(message => message.type === 'layout').height, 106);
  }
});

test('paste shortcuts, clear modes, IME, and shifted Tab preserve input intent', () => {
  const ui = panel();
  ui.type('c 中文问题');
  assert.equal(ui.element('#query').value, '中文问题');
  assert.equal(ui.element('#mode-name').textContent, 'ChatGPT');
  ui.type(''); ui.key('Backspace');
  assert.equal(ui.element('#mode').hidden, true);
  assert.equal(ui.element('#query').value, 'c');
  ui.key('Tab', { shiftKey: true });
  assert.equal(ui.element('#mode').hidden, true);
  ui.element('#query').emit('compositionstart'); ui.type('c 问题'); ui.key('Enter', { isComposing: true });
  assert.equal(ui.messages.some(message => message.type === 'submit'), false);
  ui.element('#query').emit('compositionend');
  assert.equal(ui.element('#mode-name').textContent, 'ChatGPT');
  ui.element('#mode').emit('click');
  assert.equal(ui.element('#mode').hidden, true);
  assert.equal(ui.element('#query').value, '问题');
});

test('native Tab route confirms completion even when AppKit consumes the DOM key event', () => {
  const ui = panel(); ui.type('c'); ui.nativeTab();
  assert.equal(ui.element('#mode-name').textContent, 'ChatGPT');
  assert.equal(ui.element('#query').value, '');
});
