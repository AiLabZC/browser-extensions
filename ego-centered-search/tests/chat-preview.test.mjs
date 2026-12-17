import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { ChatPreview, previewPackets } from '../extension/chat-preview.js';

function windowFor(html, script) {
  const { window } = new JSDOM(html, { url: 'https://chatgpt.com/c/test', runScripts: 'outside-only' });
  window.DOMPurify = createDOMPurify(window);
  window.eval(fs.readFileSync(new URL(script, import.meta.url), 'utf8'));
  return window;
}

test('captures the current rendered conversation, public thinking, code and MathML only', () => {
  const window = windowFor(`<nav>private sidebar</nav><main>
    <article data-testid="conversation-turn-1"><div data-message-author-role="user"><p>问题</p></div></article>
    <article data-testid="conversation-turn-2"><button>思考了 3 秒</button><p>公开的思考摘要</p><div hidden>不可见内容</div>
      <div data-message-author-role="assistant"><p>答案 <span style="display:none">隐藏段落</span></p>
      <pre><code>const x = 1;\n  x++;</code><button>复制代码</button></pre>
      <span class="katex"><span class="katex-html">duplicated visual</span><span class="katex-mathml"><math><mi>x</mi><mo>=</mo><mn>1</mn></math></span></span>
      <details><summary>思考摘要</summary><p>未展开的内容</p></details></div></article>
    <form><textarea>草稿不能导出</textarea></form></main>`, '../extension/chatgpt-capture.js');
  const snapshot = window.EgoChatCapture.capture(window.document);
  assert.equal(snapshot.turns.length, 2);
  const text = snapshot.turns.map(turn => turn.html).join('');
  assert.match(text, /公开的思考摘要/); assert.match(text, /<math>/); assert.match(text, /const x = 1;/);
  for (const removed of ['private sidebar', '不可见内容', '隐藏段落', 'duplicated visual', '复制代码', '未展开的内容', '草稿不能导出']) assert.equal(text.includes(removed), false, removed);
  assert.equal(snapshot.status, 'complete');
  window.close();
});

test('rich rendering strips executable markup while preserving code, tables and formula', () => {
  const window = windowFor('<div id="chat"></div>', '../native/chat-view.js');
  const container = window.document.querySelector('#chat');
  const snapshot = { turns: [{ id: 'a', role: 'assistant', html: '<p onclick="alert(1)">答案<script>alert(1)</script></p><a href="javascript:alert(1)">bad</a><img src="https://example.org/image.png" onerror="alert(2)"><iframe src="https://evil.example"></iframe><form><input autofocus></form><svg><foreignObject><p>bad</p></foreignObject><path d="M0 0h2"/></svg><pre><code>let a = 1;</code></pre><table><tr><td>1</td></tr></table><math><mi>x</mi></math>' }] };
  window.EgoChatView.render(container, snapshot);
  assert.equal(container.querySelectorAll('script,iframe,input,form,foreignObject,[onclick],[onerror],[autofocus]').length, 0);
  assert.equal(container.querySelector('a').hasAttribute('href'), false);
  assert.equal(container.querySelector('pre code').textContent, 'let a = 1;');
  assert.ok(container.querySelector('math')); assert.ok(container.querySelector('td')); assert.ok(container.querySelector('img'));
  const original = container.querySelector('article');
  window.EgoChatView.render(container, snapshot);
  assert.equal(container.querySelector('article'), original, 'unchanged turns retain their DOM nodes');
  window.close();
});

test('chunk assembly rejects stale frames and preserves large Unicode conversations', () => {
  const window = windowFor('', '../native/chat-view.js'), received = [];
  const receiver = window.EgoChatView.receiver(snapshot => received.push(snapshot));
  const snapshot = { query: '问题', turns: [{ id: 'a', role: 'assistant', html: '😀中文'.repeat(30000) }] };
  const packets = previewPackets(snapshot, 3, 4);
  assert.ok(packets.length > 1);
  for (const packet of packets) {
    assert.equal(/[\uD800-\uDBFF]$/.test(packet.text), false);
    assert.ok(Buffer.byteLength(JSON.stringify(packet), 'utf8') < 1_048_576);
    receiver.receive(packet);
  }
  assert.equal(received.length, 1); assert.deepEqual(JSON.parse(JSON.stringify(received[0])), snapshot);
  receiver.receive({ ...packets[0], revision: 3 });
  assert.equal(received.length, 1);
  window.close();
});

test('only the bound ChatGPT tab may update its window preview', () => {
  const previews = new ChatPreview(); previews.create('n', 1, '问题'); previews.bind('n', 7);
  const message = { nonce: 'n', revision: 1, snapshot: { status: 'streaming', turns: [{ id: 'a', role: 'assistant', html: '<p>答案</p>' }] } };
  assert.equal(previews.accept(message, { url: 'https://evil.example', tab: { id: 7 } }), null);
  assert.equal(previews.accept(message, { url: 'https://chatgpt.com/c/x', tab: { id: 8 } }), null);
  assert.ok(previews.accept(message, { url: 'https://chatgpt.com/c/x', tab: { id: 7 } }));
  assert.equal(previews.accept(message, { url: 'https://chatgpt.com/c/x', tab: { id: 7 } }), null);
  previews.create('new', 1, '新问题');
  assert.equal(previews.accept({ ...message, revision: 2 }, { url: 'https://chatgpt.com/c/x', tab: { id: 7 } }), null);
});

test('preview resumes after ChatGPT navigates its owned tab, without another send job',()=>{
  const previews=new ChatPreview(); previews.create('n',1,'问题'); previews.bind('n',7);
  assert.equal(previews.resume({url:'https://chatgpt.com/c/a-b',tab:{id:8}}),null);
  const first=previews.resume({url:'https://chatgpt.com/c/a-b',tab:{id:7}});
  assert.equal(first.nonce,'n'); assert.equal(first.revision,0);
  assert.equal(previews.resume({url:'https://chatgpt.com/c/different',tab:{id:7}}),null);
  assert.equal(previews.accept({nonce:'n',revision:1,snapshot:{status:'complete',turns:[]}}, {url:'https://chatgpt.com/c/different',tab:{id:7}}),null);
});

test('current semantic turns without legacy article or author attributes retain full message bodies',()=>{
  const w=windowFor('<nav>history</nav><main><div role="log"><section><h4>你说：</h4><div><p>问题</p></div></section><section><button>思考了 3 秒</button><h4>ChatGPT 说：</h4><div><p>正文</p><pre><code>a = 3\nb = 4</code></pre><math><mi>x</mi></math></div></section></div><form><div contenteditable="true" role="textbox">草稿</div></form></main>','../extension/chatgpt-capture.js');
  const s=w.EgoChatCapture.capture(w.document);
  assert.deepEqual(Array.from(s.turns,t=>t.role),['user','assistant']);
  assert.match(s.turns[1].html,/正文/); assert.match(s.turns[1].html,/a = 3/);
  assert.match(s.turns[1].html,/思考了 3 秒/); assert.doesNotMatch(JSON.stringify(s),/草稿|history/);
  w.close();
});

test('semantic web code editors become readable static code blocks',()=>{
 const w=windowFor('<main><section><h4>ChatGPT 说：</h4><div role="textbox" aria-label="编辑代码" contenteditable="true"><div>a = 3</div><div>b = 4</div><div>print(a+b)</div></div></section></main>','../extension/chatgpt-capture.js');
 const s=w.EgoChatCapture.capture(w.document);
 const doc=new JSDOM(s.turns[0].html).window.document;
 assert.equal(doc.querySelector('pre code')?.textContent,'a = 3\nb = 4\nprint(a+b)');
 w.close();
});

test('SVG keeps its dimensions, gradient, clip and use references after safe local rendering',()=>{
 const w=windowFor('<div id="chat"></div>','../native/chat-view.js');
 w.EgoChatView.render(w.document.querySelector('#chat'),{turns:[{id:'svg',role:'assistant',html:'<svg width="420" height="220" viewBox="0 0 420 220"><defs><linearGradient id="paint"><stop stop-color="red"/></linearGradient><clipPath id="cut"><rect width="200" height="150"/></clipPath><path id="shape" d="M10 10h80v80z"/></defs><rect fill="url(#paint)" clip-path="url(#cut)" width="400" height="200"/><use href="#shape"/><use href="https://evil.example/a.svg#x"/><script>alert(1)</script></svg>'}]});
 const svg=w.document.querySelector('svg');
 assert.equal(svg.getAttribute('width'),'420');
 const rect=svg.querySelector('rect[fill]'), gradient=svg.querySelector('linearGradient');
 assert.ok(gradient.id); assert.equal(rect.getAttribute('fill'),`url(#${gradient.id})`);
 assert.equal(svg.querySelector('use').getAttribute('href'),`#${svg.querySelector('path').id}`);
 assert.equal(svg.querySelectorAll('use[href^="https"],script').length,0);
 const css=fs.readFileSync(new URL('../native/Panel.html',import.meta.url),'utf8');
 assert.doesNotMatch(css,/\n  svg\s*\{/,'search icon CSS must never resize chat SVG');
 w.close();
});

test('captured page-local images use portable image bytes instead of Chromium blob URLs',()=>{
 const w=windowFor('<main><section><h4>你说：</h4><img src="blob:https://chatgpt.com/image" alt="test image"></section></main>','../extension/chatgpt-capture.js');
 const bytes='data:image/png;base64,iVBORw0KGgo=';
 const s=w.EgoChatCapture.capture(w.document,new Map([['blob:https://chatgpt.com/image',bytes]]));
 assert.match(s.turns[0].html,/data:image\/png;base64/);
 assert.doesNotMatch(s.turns[0].html,/blob:https/);
 w.close();
});


test('image hydration republishes portable pixels and retains ordinary text while loading',async()=>{
 const w=windowFor('<main><section><h4>你说：</h4><p>图片测试</p><img src="blob:https://chatgpt.com/a" alt="pattern"></section></main>','../extension/chatgpt-capture.js');
 const frames=[];
 const stop=w.EgoChatCapture.watch(w.document,s=>frames.push(s),{loadImage:async()=> 'data:image/png;base64,iVBORw0KGgo='});
 await new Promise(resolve=>setImmediate(resolve));
 assert.ok(frames.length>=2);
 assert.match(frames[0].turns[0].html,/图片测试/);
 assert.match(frames.at(-1).turns[0].html,/data:image\/png;base64/);
 stop(); w.close();
});

test('image loader carries raster bytes across processes without changing them',async()=>{
 const w=windowFor('<img src="blob:https://chatgpt.com/test">','../extension/chatgpt-capture.js');
 const bytes=Uint8Array.from([137,80,78,71,13,10,26,10]);let credentials;
 w.fetch=async(_url,options)=>{credentials=options.credentials;return {ok:true,blob:async()=>new w.Blob([bytes],{type:'image/png'})};};
 const data=await w.EgoChatCapture.inlineImage(w.document.querySelector('img'),new w.AbortController().signal);
 assert.equal(credentials,'include'); assert.equal(data,'data:image/png;base64,iVBORw0KGgo=');
 w.close();
});

test('SVG class-driven paints are baked into portable presentation attributes',()=>{
 const w=windowFor('<style>.shape{fill:rgb(20, 80, 160);stroke:rgb(220, 80, 40);stroke-width:3px}</style><main><section><h4>ChatGPT 说：</h4><svg viewBox="0 0 100 50"><rect class="shape" width="90" height="40"/></svg></section></main>','../extension/chatgpt-capture.js');
 const s=w.EgoChatCapture.capture(w.document); const d=new JSDOM(s.turns[0].html).window.document;
 assert.equal(d.querySelector('rect').getAttribute('fill'),'rgb(20, 80, 160)');
 assert.equal(d.querySelector('rect').getAttribute('stroke-width'),'3px');
 w.close();
});
