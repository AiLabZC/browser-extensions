import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import createDOMPurify from 'dompurify';
const read=name=>fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
function source(html){
 const {window:w}=new JSDOM(html,{url:'https://chatgpt.com/c/test',runScripts:'outside-only'});
 w.eval(read('extension/chatgpt-components.js'));w.eval(read('extension/chatgpt-capture.js'));
 const controls=w.EgoChatComponents.create(w.document);
 return {w,controls,capture:()=>w.EgoChatCapture.capture(w.document,new Map(),controls)};
}
function view(html){
 const {window:w}=new JSDOM('<input id="query"><div id="chat"></div>',{runScripts:'outside-only'});w.DOMPurify=createDOMPurify(w);
 w.eval(read('node_modules/morphdom/dist/morphdom-umd.js'));w.eval(read('native/chat-view.js'));
 const chat=w.document.querySelector('#chat'),sent=[],ui=w.EgoChatView.bind(chat,m=>sent.push(m));
 w.EgoChatView.render(chat,{turns:[{id:'answer',role:'assistant',html}]});return {w,chat,sent,ui};
}

test('public details are loaded through the original disclosure and never export a folded body',()=>{
 const f=source('<main><section><h4>ChatGPT 说：</h4><details><summary>公开解题说明</summary><p>已展开的说明</p><p hidden>隐藏推理</p></details></section><form><details><summary>account</summary><p>草稿</p></details></form></main>');
 const initial=f.capture();assert.doesNotMatch(initial.turns[0].html,/已展开的说明|隐藏推理|草稿/);
 const v=view(initial.turns[0].html),button=v.chat.querySelector('button[data-ego-control]');assert.ok(button);
 button.click();assert.equal(v.sent[0].action,'disclose');assert.equal(v.sent[0].value,'true');assert.equal(f.controls.apply(v.sent[0]).applied,true);
 assert.equal(f.w.document.querySelector('details').open,true);const expanded=f.capture();assert.match(expanded.turns[0].html,/已展开的说明/);assert.doesNotMatch(expanded.turns[0].html,/隐藏推理/);
 assert.equal(f.controls.apply({...v.sent[0],value:'false'}).applied,true);assert.doesNotMatch(f.capture().turns[0].html,/已展开的说明/);
 v.w.close();f.w.close();
});

test('thinking disclosures mirror only the publicly visible controlled region and are idempotent',()=>{
 const f=source('<main><section><h4>ChatGPT 说：</h4><button aria-expanded="false" aria-controls="public-thought">思考了 3 秒</button><button aria-expanded="false">删除对话</button></section></main><aside id="public-thought" hidden><p>网页公开摘要</p><span hidden>不可见内部内容</span></aside>');
 let clicks=0;const button=f.w.document.querySelector('button');button.addEventListener('click',()=>{clicks++;const open=button.getAttribute('aria-expanded')!=='true';button.setAttribute('aria-expanded',String(open));f.w.document.querySelector('aside').hidden=!open;});
 const d=new JSDOM(f.capture().turns[0].html).window.document,id=d.querySelector('button').getAttribute('data-ego-control');
 assert.doesNotMatch(d.body.innerHTML,/网页公开摘要|删除对话/);
 assert.equal(f.controls.apply({action:'disclose',control:id,value:'true'}).applied,true);
 assert.equal(f.controls.apply({action:'disclose',control:id,value:'true'}).applied,true);assert.equal(clicks,1);
 assert.match(f.capture().turns[0].html,/网页公开摘要/);assert.doesNotMatch(f.capture().turns[0].html,/不可见内部内容/);
 assert.equal(f.controls.apply({action:'disclose',control:'forged',value:'true'}).applied,false);f.w.close();
});

test('code copying preserves exact whitespace and dispatches only the native clipboard operation',()=>{
 const code='def square_sum(a, b):\n    result = a**2 + b**2\n    return result\n';
 const v=view(`<pre><code>${code}</code><button onclick="alert(1)">untrusted</button></pre><script>throw 1</script>`);
 const copy=v.chat.querySelector('[data-ego-copy]');assert.ok(copy);copy.click();
 assert.equal(v.sent.length,1);assert.equal(v.sent[0].type,'copy');assert.equal(v.sent[0].text,code);assert.equal(copy.textContent,'已复制');
 assert.equal(v.chat.querySelector('script,[onclick]'),null);v.w.close();
});

test('image viewer zooms locally, traps focus, and consumes Escape before closing the search panel',()=>{
 const v=view('<img src="data:image/png;base64,iVBORw0KGgo=" alt="测试图">');const open=v.chat.querySelector('[data-ego-media]');open.focus();open.click();
 const dialog=v.w.document.querySelector('[role=dialog]');assert.ok(dialog);assert.equal(v.ui.isMediaOpen(),true);assert.equal(v.sent.length,0);
 const img=dialog.querySelector('img'),width=parseInt(img.style.width);const zoom=[...dialog.querySelectorAll('button')].find(b=>b.textContent==='放大');zoom.click();assert.ok(parseInt(img.style.width)>width);assert.equal(dialog.querySelector('.ego-media-zoom').textContent,'125%');
 assert.equal(v.ui.focusNext(),true);assert.ok(dialog.contains(v.w.document.activeElement));let searchClosed=false;v.w.document.addEventListener('keydown',()=>{searchClosed=true;});
 dialog.dispatchEvent(new v.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(searchClosed,false);assert.equal(v.ui.isMediaOpen(),false);assert.equal(v.w.document.activeElement,open);
 assert.equal(v.chat.querySelector('img').getAttribute('src'),'data:image/png;base64,iVBORw0KGgo=');v.w.close();
});

test('SVG enlargement preserves paint references with independent IDs and clears on a new search session',()=>{
 const v=view('<svg width="400" height="200" viewBox="0 0 400 200"><defs><linearGradient id="paint"><stop stop-color="red"/></linearGradient></defs><rect width="400" height="200" fill="url(#paint)"/></svg>');
 v.chat.querySelector('[data-ego-media]').click();const svg=v.w.document.querySelector('.ego-media-viewer svg'),original=v.chat.querySelector('svg');assert.ok(svg);assert.notEqual(svg.querySelector('linearGradient').id,original.querySelector('linearGradient').id);
 assert.equal(svg.querySelector('rect').getAttribute('fill'),`url(#${svg.querySelector('linearGradient').id})`);
 assert.equal(v.w.document.querySelector('.ego-media-viewer [data-ego-media]'),null);v.ui.reset();assert.equal(v.w.document.querySelector('[role=dialog]'),null);v.w.close();
});

test('an image that finishes loading inside its viewer restores its true aspect ratio',()=>{
 const v=view('<img src="data:image/png;base64,iVBORw0KGgo=" alt="late image">');v.chat.querySelector('[data-ego-media]').click();
 const image=v.w.document.querySelector('.ego-media-viewer img');Object.defineProperty(image,'naturalWidth',{value:480});Object.defineProperty(image,'naturalHeight',{value:240});image.dispatchEvent(new v.w.Event('load'));
 assert.equal(parseInt(image.style.width)/parseInt(image.style.height),2);v.w.close();
});
