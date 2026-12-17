(() => {
  const cache = new WeakMap();
  let nextSVG = 0;
  const COLOR_HEX_RE = /^#[\da-f]{3,8}$/i;
  const COLOR_FN_RE = /^(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\([\d\s.,%+e/\-]+\)$/i;
  const COLOR_SPACE_RE = /^color\((?:srgb|srgb-linear|display-p3)\s+[\d\s.%+e/\-]+\)$/i;
  const VALID_ID_RE = /^ego-[a-f0-9-]+$/i;
  const URL_FUNC_RE = /url\(/i;
  const LOCAL_URL_RE = /^url\(["']?#([^"')]+)["']?\)$/;
  const isSafeColor = value => typeof value === 'string' && value.length <= 160 &&
    (COLOR_HEX_RE.test(value) || COLOR_FN_RE.test(value) || COLOR_SPACE_RE.test(value));
  const config = {
    USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true }, RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'textarea', 'select', 'link', 'meta', 'foreignObject', 'annotation-xml', 'video', 'audio', 'source'],
    FORBID_ATTR: ['style', 'srcset', 'name', 'autofocus', 'contenteditable', 'tabindex', 'role', 'aria-valuenow', 'aria-valuemin', 'aria-valuemax', 'aria-valuetext'],
    ADD_TAGS: ['use'],
    ADD_ATTR: ['data-ego-widget','data-ego-control','data-ego-node','data-ego-reset','data-ego-ink','data-ego-paper'],
    ALLOW_DATA_ATTR: false
  };
  function sanitize(html, scope, decorate = true) {
    const fragment = DOMPurify.sanitize(html, config);
    // Restore only literal color values after removing all untrusted inline CSS.
    for (const node of fragment.querySelectorAll('[data-ego-ink],[data-ego-paper]')) {
      if (node.closest('pre,code')) {
        if (isSafeColor(node.getAttribute('data-ego-ink'))) node.style.color = node.getAttribute('data-ego-ink');
        if (node.tagName === 'PRE' && isSafeColor(node.getAttribute('data-ego-paper'))) node.style.backgroundColor = node.getAttribute('data-ego-paper');
      }
      node.removeAttribute('data-ego-ink'); node.removeAttribute('data-ego-paper');
    }
    for (const control of fragment.querySelectorAll('input,button')) {
      const root=control.closest('[data-ego-widget]');
      const id=control.getAttribute(control.tagName==='INPUT' || !control.hasAttribute('data-ego-reset')?'data-ego-control':'data-ego-reset');
      if(!root || !VALID_ID_RE.test(root.getAttribute('data-ego-widget') || '') || !VALID_ID_RE.test(id || '') || (control.tagName==='INPUT' && !['range','number'].includes(control.type))) control.remove();
      else if(control.tagName==='BUTTON') control.type='button';
    }
    let svgIndex=0;
    for (const node of fragment.querySelectorAll('[id]')) if (!node.closest('svg')) node.removeAttribute('id');
    for (const svg of fragment.querySelectorAll('svg')) {
      if (svg.parentElement?.closest('svg')) continue;
      const prefix = `${scope || `ego-svg-${++nextSVG}`}-${++svgIndex}-`, ids = new Map();
      for (const node of [svg, ...svg.querySelectorAll('[id]')]) {
        if (!node.id) continue;
        const next = `${prefix}${ids.size}`; ids.set(node.id, next); node.id = next;
      }
      for (const node of [svg, ...svg.querySelectorAll('*')]) {
        for (const attr of [...node.attributes]) {
          if (attr.localName === 'href' && node.tagName.toLowerCase() !== 'image') {
            if (attr.value.startsWith('#') && ids.has(attr.value.slice(1))) node.setAttribute(attr.name, `#${ids.get(attr.value.slice(1))}`);
            else node.removeAttribute(attr.name);
          } else if (URL_FUNC_RE.test(attr.value)) {
            const local = attr.value.match(LOCAL_URL_RE);
            if (local && ids.has(local[1])) node.setAttribute(attr.name, `url(#${ids.get(local[1])})`);
            else node.removeAttribute(attr.name);
          }
        }
      }
    }
    if(!decorate)return fragment;
    let codeIndex=0,mediaIndex=0;
    for(const pre of [...fragment.querySelectorAll('pre')]) {
      const wrapper=document.createElement('div');wrapper.className='ego-codeblock';wrapper.setAttribute('data-ego-node',`${scope}-code-${++codeIndex}`);
      const button=document.createElement('button');button.type='button';button.className='ego-code-copy';button.setAttribute('data-ego-copy','');button.textContent='复制代码';
      pre.replaceWith(wrapper);wrapper.append(button,pre);
      if(pre.style.backgroundColor) { wrapper.style.backgroundColor=pre.style.backgroundColor; pre.style.backgroundColor='transparent'; }
    }
    for(const media of [...fragment.querySelectorAll('img,svg')]) {
      if(media.parentElement?.closest('svg') || media.closest('button,a'))continue;
      const wrapper=document.createElement('figure');wrapper.className='ego-media-inline';wrapper.setAttribute('data-ego-node',`${scope}-media-${++mediaIndex}`);
      const button=document.createElement('button');button.type='button';button.className='ego-media-open';button.setAttribute('data-ego-media','');button.textContent=media.tagName.toLowerCase()==='svg'?'放大图形':'查看图片';
      media.replaceWith(wrapper);wrapper.append(media,button);
    }
    return fragment;
  }
  function fitSVG(root) {
    for(const svg of root.querySelectorAll('svg')) {
      if(svg.parentElement?.closest('svg'))continue;
      try {
        const box=svg.getBBox();
        if(![box.x,box.y,box.width,box.height].every(Number.isFinite) || box.width<=0 || box.height<=0)continue;
        const original=(svg.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
        // Remove excessive canvas whitespace, with room for strokes and text.
        if(original.length===4 && original[2]>0 && original[3]>0 && box.width/original[2]>.75 && box.height/original[3]>.75)continue;
        let stroke=0;
        for(const node of [svg,...svg.querySelectorAll('*')])stroke=Math.max(stroke,parseFloat(node.getAttribute('stroke-width')) || 0);
        const pad=Math.max(box.width,box.height)*.06+stroke;
        svg.setAttribute('viewBox',`${box.x-pad} ${box.y-pad} ${box.width+pad*2} ${box.height+pad*2}`);
      } catch { /* Empty or not-yet-laid-out SVGs keep their source viewBox. */ }
    }
  }
  function render(container, snapshot) {
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 48;
    const state = cache.get(container) || new Map();
    const placeholders = container.getElementsByClassName?.('chat-placeholder');
    if (placeholders?.length) {
      for (const ph of [...placeholders]) {
        if (ph.parentElement === container) ph.remove();
      }
    }
    const keep = new Set();
    let cursor = container.firstElementChild;
    for (const turn of snapshot.turns || []) {
      keep.add(turn.id);
      let record = state.get(turn.id);
      if (!record) {
        const article = document.createElement('article'), label = document.createElement('div'), body = document.createElement('div');
        article.className = `chat-turn ${turn.role}`; label.className = 'chat-author';
        label.textContent = turn.role === 'user' ? '你' : 'ChatGPT'; body.className = 'chat-copy';
        article.append(label, body); record = { article, body, html: null, scope:`ego-view-${++nextSVG}` }; state.set(turn.id, record);
      }
      if (record.html !== turn.html) {
        // All source DOM is untrusted, including formula and image attributes.
        const fragment=sanitize(turn.html, record.scope);
        if(globalThis.morphdom) {
          const next=document.createElement('div'); next.append(fragment);
          morphdom(record.body,next,{childrenOnly:true,getNodeKey:node=>node.getAttribute?.('data-ego-node') || node.id,
            onBeforeElUpdated:(from,to)=> !from.hasAttribute('data-ego-editing')});
        } else record.body.replaceChildren(fragment);
        record.html = turn.html;
        fitSVG(record.body);
      }
      if (record.article !== cursor) container.insertBefore(record.article, cursor);
      cursor = record.article.nextElementSibling;
    }
    for (const [id, record] of state) if (!keep.has(id)) { record.article.remove(); state.delete(id); }
    cache.set(container, state);
    if (nearBottom) container.scrollTop = container.scrollHeight;
  }
  function bind(container, send) {
    let pending, timer, sequence=0, media,previousFocus;
    let resizeMedia;
    function closeMedia(){
      if(!media)return;resizeMedia?.disconnect();resizeMedia=null;media.remove();media=null;
      if(previousFocus?.isConnected)previousFocus.focus();previousFocus=null;
    }
    function mediaControls(){return media?[...media.querySelectorAll('button')]:[];}
    function focusNext(backwards=false){
      if(!media)return false;
      const buttons=mediaControls(),index=buttons.indexOf(document.activeElement);
      buttons[(index+(backwards?-1:1)+buttons.length)%buttons.length]?.focus();return true;
    }
    function openMedia(source){
      closeMedia();previousFocus=document.activeElement;
      media=document.createElement('div');media.className='ego-media-viewer';media.setAttribute('role','dialog');media.setAttribute('aria-modal','true');media.setAttribute('aria-label',source.tagName.toLowerCase()==='svg'?'图形预览':'图片预览');
      const header=document.createElement('div');header.className='ego-media-header';
      const title=document.createElement('strong');title.textContent=media.getAttribute('aria-label');header.append(title);
      const stage=document.createElement('div');stage.className='ego-media-stage';stage.tabIndex=0;stage.setAttribute('aria-label','预览画布，可滚动查看放大内容');
      const sheet=document.createElement('div');sheet.className='ego-media-sheet';stage.append(sheet);
      const isSVG=source.tagName.toLowerCase()==='svg';
      const content=isSVG?sanitize(source.outerHTML,`ego-media-${++nextSVG}`,false).firstElementChild:source.cloneNode(true);
      if(!content)return;
      sheet.append(content);
      const values=(source.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
      let width=isSVG?(values[2] || Number(source.getAttribute('width')) || 400):(source.naturalWidth || 480);
      let height=isSVG?(values[3] || Number(source.getAttribute('height')) || 300):(source.naturalHeight || 320);
      let zoom=1;
      const output=document.createElement('span');output.className='ego-media-zoom';output.setAttribute('aria-live','polite');
      const paint=()=>{
        const fit=Math.min((stage.clientWidth || 640)/width,(stage.clientHeight || 360)/height);
        content.style.width=`${Math.round(width*fit*zoom)}px`;content.style.height=`${Math.round(height*fit*zoom)}px`;
        content.style.maxWidth='none';content.style.maxHeight='none';output.textContent=`${Math.round(zoom*100)}%`;
      };
      for(const [label,action] of [['缩小',()=>{zoom=Math.max(.25,zoom-.25);paint();}],['放大',()=>{zoom=Math.min(4,zoom+.25);paint();}],['适应',()=>{zoom=1;paint();}],['关闭预览',closeMedia]]){
        const button=document.createElement('button');button.type='button';button.textContent=label;button.addEventListener('click',action);header.append(button);
      }
      header.insertBefore(output,header.lastElementChild);
      const note=document.createElement('div');note.className='ego-media-note';note.textContent='Esc 返回对话 · 放大后可滚动查看';
      media.append(header,stage,note);container.ownerDocument.body.append(media);paint();mediaControls().at(-1)?.focus();
      media.paint=paint;
      if(globalThis.ResizeObserver){resizeMedia=new ResizeObserver(paint);resizeMedia.observe(stage);}
      media.adjust=direction=>{zoom=Math.max(.25,Math.min(4,zoom+direction*.25));paint();};
      if(!isSVG)content.addEventListener('load',()=>{if(content.naturalWidth && content.naturalHeight){width=content.naturalWidth;height=content.naturalHeight;paint();}},{once:true});
    }
    window.addEventListener('resize',()=>media?.paint());
    document.addEventListener('keydown',e=>{
      if(!media)return;
      if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();closeMedia();}
      else if(e.key==='Tab'){e.preventDefault();e.stopImmediatePropagation();focusNext(e.shiftKey);}
      else if(['+','=','-'].includes(e.key)){e.preventDefault();e.stopImmediatePropagation();media.adjust(e.key==='-'?-1:1);}
    },true);
    const flush=()=>{ clearTimeout(timer); if(pending){send({...pending,type:'component',sequence:++sequence});pending=null;} };
    const commit=(control,immediate=false)=>{
      if(!control.matches('input[data-ego-control]')) return;
      if(!control.validity.valid){control.reportValidity();return;}
      pending={control:control.getAttribute('data-ego-control'),action:'set',value:control.value};
      if(immediate)flush();else {clearTimeout(timer);timer=setTimeout(flush,40);}
    };
    container.addEventListener('pointerdown',e=>{if(e.target.matches('input[data-ego-control]'))e.target.setAttribute('data-ego-editing','');});
    container.addEventListener('input',e=>{if(e.target.matches('input[type=range][data-ego-control]'))commit(e.target);else if(e.target.matches('input[data-ego-control]'))e.target.setAttribute('data-ego-editing','');});
    container.addEventListener('change',e=>{if(e.target.matches('input[data-ego-control]')){e.target.removeAttribute('data-ego-editing');commit(e.target,true);}});
    container.addEventListener('pointerup',e=>{if(e.target.matches('input[data-ego-control]')){e.target.removeAttribute('data-ego-editing');commit(e.target,true);}});
    container.addEventListener('keydown',e=>{if(e.key==='Enter' && e.target.matches('input[data-ego-control]')){e.preventDefault();e.stopPropagation();e.target.removeAttribute('data-ego-editing');commit(e.target,true);}});
    container.addEventListener('click',e=>{
      const copy=e.target.closest('[data-ego-copy]');
      if(copy){
        const pre=copy.parentElement.querySelector('pre');const value=pre?.querySelector('code')?.textContent ?? pre?.textContent ?? '';
        if(value.length>200000){copy.textContent='内容过长，请在网页复制';return;}
        send({type:'copy',text:value});copy.textContent='已复制';setTimeout(()=>{if(copy.isConnected)copy.textContent='复制代码';},1800);return;
      }
      const preview=e.target.closest('[data-ego-media]');
      const source=preview?.parentElement.querySelector('img,svg') || (e.target.closest('a,button')?null:e.target.closest('img,svg'));
      if(source){e.preventDefault();openMedia(source);return;}
      const disclosure=e.target.closest('button[data-ego-control][aria-expanded]');
      if(disclosure){send({type:'component',action:'disclose',control:disclosure.getAttribute('data-ego-control'),value:String(disclosure.getAttribute('aria-expanded')!=='true'),sequence:++sequence});return;}
      const button=e.target.closest('[data-ego-reset]');if(button){clearTimeout(timer);pending=null;send({type:'component',action:'reset',control:button.getAttribute('data-ego-reset'),sequence:++sequence});}});
    return {focusNext,isMediaOpen:()=>!!media,reset(){closeMedia();clearTimeout(timer);pending=null;for(const record of cache.get(container)?.values() || [])record.html=null;container.querySelectorAll('[data-ego-editing]').forEach(n=>n.removeAttribute('data-ego-editing'));}};
  }
  function receiver(apply) {
    let revision = -1, parts = [];
    return {
      reset() { revision = -1; parts = []; },
      receive(message) {
        if (!Number.isSafeInteger(message.revision) || message.revision < revision || !Number.isSafeInteger(message.count) || message.count < 1 || message.count > 200 || !Number.isSafeInteger(message.index) || message.index < 0 || message.index >= message.count || typeof message.text !== 'string' || message.text.length > 48000) return;
        if (message.revision !== revision) { revision = message.revision; parts = Array(message.count).fill(null); }
        if (parts.length !== message.count) return;
        parts[message.index] = message.text;
        if (parts.every(part => part !== null)) {
          try { apply(JSON.parse(parts.join(''))); } catch { /* Keep the last complete frame. */ }
        }
      }
    };
  }
  globalThis.EgoChatView = { render, receiver, bind, fitSVG };
})();
