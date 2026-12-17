import test from 'node:test';import assert from 'node:assert/strict';import {JSDOM} from 'jsdom';import fs from 'node:fs';
const read=n=>fs.readFileSync(new URL('../'+n,import.meta.url),'utf8');
function fixture(){
 const {window:w}=new JSDOM('<main><section><h4>ChatGPT 说：</h4><div class="widget"><span class="katex"><math><mn>5</mn></math></span><input type="range" aria-label="a value" min="0" max="10" step="0.1" value="3"><input type="range" aria-label="b value" min="0" max="10" step="0.1" value="4"><svg viewBox="0 0 10 10"><path d="M0 0L3 0L3 4Z"/></svg></div></section><form><input type="range" value="2"></form></main>',{url:'https://chatgpt.com/c/test',runScripts:'outside-only'});
 w.eval(read('extension/chatgpt-components.js'));w.eval(read('extension/chatgpt-capture.js'));
 const controls=w.EgoChatComponents.create(w.document), a=w.document.querySelector('.widget input'),b=a.nextElementSibling;
 a.addEventListener('input',()=>{w.document.querySelector('mn').textContent=String(Math.hypot(+a.value,+b.value));w.document.querySelector('path').setAttribute('d',`M0 0L${a.value} 0L${a.value} ${b.value}Z`);});
 return {w,controls,a,b,capture:()=>w.EgoChatCapture.capture(w.document,new Map(),controls)};
}
test('numeric diagram controls relay updates into the original component and reset without touching composer',()=>{
 const f=fixture();const first=f.capture();const d=new JSDOM(first.turns[0].html).window.document;const range=d.querySelector('input[type=range]');
 assert.ok(range,'assistant widget must have usable controls');
 const id=range.getAttribute('data-ego-control');assert.equal(f.controls.apply({action:'set',control:id,value:'6'}).applied,true);
 assert.equal(f.a.value,'6');assert.match(f.capture().turns[0].html,/L6 0L6 4Z/);
 assert.equal(f.controls.apply({action:'set',control:id,value:'999'}).applied,false);
 assert.equal(f.controls.apply({action:'set',control:'forged',value:'2'}).applied,false);
 const reset=d.querySelector('[data-ego-reset]').getAttribute('data-ego-reset');assert.equal(f.controls.apply({action:'reset',control:reset}).applied,true);assert.equal(f.a.value,'3');
 assert.equal(f.w.document.querySelector('form input').value,'2');f.w.close();
});

test('native controls survive frame updates and send numeric actions without executable page code',async()=>{
 const {window:w}=new JSDOM('<div id="chat"></div>',{runScripts:'outside-only'});
 const {default:createDOMPurify}=await import('dompurify');w.DOMPurify=createDOMPurify(w);
 w.eval(read('node_modules/morphdom/dist/morphdom-umd.js'));w.eval(read('native/chat-view.js'));
 const c=w.document.querySelector('#chat'),id='ego-12345678-1234-1234-1234-123456789abc-1';
 const snapshot=value=>({turns:[{id:'a',role:'assistant',html:`<div class="ego-widget" data-ego-widget="${id}"><input type="range" min="0" max="10" value="${value}" data-ego-control="${id}" data-ego-node="${id}-range"><span>${value}</span></div>`}]});
 const sent=[];w.EgoChatView.bind(c,m=>sent.push(m));w.EgoChatView.render(c,snapshot(3));const input=c.querySelector('input');assert.ok(input);
 w.EgoChatView.render(c,snapshot(6));assert.equal(c.querySelector('input'),input,'stream updates must preserve a dragging control');assert.equal(input.value,'6');
 input.value='7';input.dispatchEvent(new w.Event('change',{bubbles:true}));assert.equal(sent[0].value,'7');assert.equal(sent[0].type,'component');
 assert.equal(c.querySelector('script,form'),null);w.close();
});

test('occluded pages do not wait for animation frames to acknowledge component actions',async()=>{
 const f=fixture();f.w.requestAnimationFrame=()=>1;let snapshot;
 const stop=f.w.EgoChatCapture.watch(f.w.document,s=>snapshot=s);
 const id=new JSDOM(snapshot.turns[0].html).window.document.querySelector('input').getAttribute('data-ego-control');
 try {
  const result=await Promise.race([stop.interact({action:'set',control:id,value:'4'}),new Promise((_,reject)=>setTimeout(()=>reject(new Error('occluded frame blocked reply')),500))]);
  assert.equal(result.applied,true);assert.match(snapshot.turns[0].html,/L4 0L4 4Z/);
 }finally{stop();f.w.close();}
});

test('reopening restores a source value even when only a local input property changed',async()=>{
 const {window:w}=new JSDOM('<div id="chat"></div>',{runScripts:'outside-only'});const {default:createDOMPurify}=await import('dompurify');w.DOMPurify=createDOMPurify(w);
 w.eval(read('node_modules/morphdom/dist/morphdom-umd.js'));w.eval(read('native/chat-view.js'));
 const c=w.document.querySelector('#chat'),id='ego-12345678-1234-1234-1234-123456789abc-1';
 const s={turns:[{id:'a',role:'assistant',html:`<div data-ego-widget="${id}"><input type="number" value="3" data-ego-control="${id}" data-ego-node="${id}-number"></div>`}]};
 const ui=w.EgoChatView.bind(c,()=>{});w.EgoChatView.render(c,s);c.querySelector('input').value='9';ui.reset();w.EgoChatView.render(c,s);
 assert.equal(c.querySelector('input').value,'3');w.close();
});

test('component remounts keep control identity and the original reset baseline',()=>{
 const f=fixture();const first=new JSDOM(f.capture().turns[0].html).window.document;
 const id=first.querySelector('input').getAttribute('data-ego-control'),reset=first.querySelector('[data-ego-reset]').getAttribute('data-ego-reset');
 f.controls.apply({action:'set',control:id,value:'6'});
 const replacement=f.a.cloneNode(true);f.a.replaceWith(replacement);f.capture();
 assert.equal(f.controls.apply({action:'set',control:id,value:'7'}).applied,true,'in-flight actions must resolve to the remounted control');
 assert.equal(f.controls.apply({action:'reset',control:reset}).applied,true);assert.equal(replacement.value,'3');f.w.close();
});

test('reset delegates to the original visible widget reset when available',()=>{
 const f=fixture();const button=f.w.document.createElement('button');button.setAttribute('aria-label','重置学习模块');let clicked=0;
 button.addEventListener('click',()=>{clicked++;f.a.value='3';});f.w.document.querySelector('.widget').append(button);
 const d=new JSDOM(f.capture().turns[0].html).window.document;
 const reset=d.querySelector('[data-ego-reset]').getAttribute('data-ego-reset');
 assert.equal(f.controls.apply({action:'reset',control:reset}).applied,true);assert.equal(clicked,1);f.w.close();
});
