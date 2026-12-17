import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import createDOMPurify from 'dompurify';
const read=name=>fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
function capture(html){
 const {window:w}=new JSDOM(html,{url:'https://chatgpt.com/c/test',runScripts:'outside-only'});w.eval(read('extension/chatgpt-capture.js'));
 return {w,snapshot:w.EgoChatCapture.capture(w.document)};
}
function view(snapshot){
 const {window:w}=new JSDOM('<div id="chat"></div>',{runScripts:'outside-only'});w.DOMPurify=createDOMPurify(w);w.eval(read('native/chat-view.js'));
 const chat=w.document.querySelector('#chat');w.EgoChatView.render(chat,snapshot);const ui=w.EgoChatView.bind(chat,()=>{});return {w,chat,ui};
}
test('CodeMirror syntax colors and code surface survive capture and safe rendering with exact whitespace',()=>{
 const f=capture('<style>.cm-content {color:rgb(240,240,243);background-color:rgb(45,45,45)} .keyword{color:rgb(224,144,192)} .number{color:rgb(241,165,112)}</style><main><section><h4>ChatGPT 说：</h4><div class="cm-content" role="textbox" aria-label="编辑代码"><div class="cm-line"><span class="keyword">def</span> square_sum(a, b):</div><div class="cm-line">    return a**<span class="number">2</span> + b**<span class="number">2</span></div></div></section></main>');
 const v=view(f.snapshot),code=v.chat.querySelector('pre code');assert.equal(code.textContent,'def square_sum(a, b):\n    return a**2 + b**2');
 assert.equal([...code.querySelectorAll('span')].find(n=>n.textContent==='def')?.style.color,'rgb(224, 144, 192)');
 assert.equal([...code.querySelectorAll('span')].find(n=>n.textContent==='2')?.style.color,'rgb(241, 165, 112)');
 assert.equal(v.chat.querySelector('.ego-codeblock').style.backgroundColor,'rgb(45, 45, 45)');f.w.close();v.w.close();
});
test('ordinary highlighted pre blocks retain colors but reject CSS payloads and decoration forgery',()=>{
 const f=capture('<main><section><h4>ChatGPT 说：</h4><pre style="color:rgb(230,230,230);background:rgb(25,25,25)"><code><span style="color:rgb(198,120,221)">import</span> math</code></pre></section></main>');
 const v=view(f.snapshot);assert.equal(v.chat.querySelector('pre span').style.color,'rgb(198, 120, 221)');
 v.w.EgoChatView.render(v.chat,{turns:[{id:'bad',role:'assistant',html:'<pre data-ego-paper="red;position:fixed;inset:0"><code><span data-ego-ink="url(https://evil.example)">bad</span></code></pre><p data-ego-ink="rgb(255,0,0)" style="position:fixed">text</p>'}]});
 assert.equal(v.chat.querySelector('pre').style.cssText,'');assert.equal(v.chat.querySelector('span').style.cssText,'');assert.equal(v.chat.querySelector('p').style.cssText,'');f.w.close();v.w.close();
});
test('sparse SVG fits visible geometry including labels, and viewer recomputes for resized canvas',()=>{
 const v=view({turns:[{id:'a',role:'assistant',html:'<svg viewBox="0 0 1200 800" width="600" height="400"><path d="M510 310h100v80z"/><text x="620" y="390">c</text></svg>'}]});
 // A real SVG geometry seam: browsers provide the union including labels, not the outer viewBox whitespace.
 v.w.SVGElement.prototype.getBBox=()=>({x:500,y:300,width:150,height:100});
 v.w.EgoChatView.fitSVG(v.chat);let box=v.chat.querySelector('svg').getAttribute('viewBox').split(/\s+/).map(Number);
 assert.ok(box[2]>=150 && box[2]<200);assert.ok(box[3]>=100 && box[3]<150);assert.ok(box[0]<500 && box[1]<300);
 v.chat.querySelector('[data-ego-media]').click();const stage=v.w.document.querySelector('.ego-media-stage'),svg=v.w.document.querySelector('.ego-media-viewer svg');
 Object.defineProperty(stage,'clientWidth',{configurable:true,value:800});Object.defineProperty(stage,'clientHeight',{configurable:true,value:500});v.w.dispatchEvent(new v.w.Event('resize'));
 assert.ok(parseInt(svg.style.width)>600);assert.ok(parseInt(svg.style.height)<=500);assert.ok(Math.abs(parseFloat(svg.style.width)/parseFloat(svg.style.height)-box[2]/box[3])<.02);
 v.w.close();
});
