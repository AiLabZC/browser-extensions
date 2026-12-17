// Relay registered diagram inputs and public disclosures in assistant turns only.
(() => {
  const DISCLOSURE_LABEL_RE = /思考|thought|thinking|reasoning|分析|详情|展开|收起|show details|explanation/i;
  const RESET_LABEL_RE = /^(?:重置学习模块|Reset learning module|Reset module|Reset)$/i;

  function create(document) {
    const window = document.defaultView, identities = new WeakMap(), baselines = new Map(), logicalIDs = new Map();
    const prefix = `ego-${window.crypto.randomUUID()}`;
    let counter = 0, widgets = new Map(), targets = new Map(), disclosures = new Map();
    let availCache = new Map();
    const key = node => { if (!identities.has(node)) identities.set(node, `${prefix}-${++counter}`); return identities.get(node); };
    const labelOf = node => (node.getAttribute('aria-label') || node.name || '参数').replace(/\s*value\s*$/i, '').trim();
    function begin() { widgets = new Map(); targets = new Map(); disclosures = new Map(); availCache = new Map(); }
    const stableKey = name => { if(!logicalIDs.has(name))logicalIDs.set(name,`${prefix}-${++counter}`);return logicalIDs.get(name); };
    const expanded = item => item.kind === 'details' ? item.target.open : item.target.getAttribute('aria-expanded') === 'true' || item.target.getAttribute('data-state') === 'open';

    function available(node) {
      if (!node?.isConnected || node.disabled) return false;
      if (availCache.has(node)) return availCache.get(node);
      const chain = [];
      let ok = true;
      for (let parent = node; parent; parent = parent.parentElement) {
        if (availCache.has(parent)) {
          ok = availCache.get(parent);
          break;
        }
        chain.push(parent);
        const tag = parent.tagName;
        if (tag === 'FORM' || tag === 'NAV' || parent.hidden || parent.getAttribute('aria-hidden') === 'true') {
          ok = false;
          break;
        }
        if (parent.style?.display === 'none' || parent.style?.visibility === 'hidden') {
          ok = false;
          break;
        }
        const style = window.getComputedStyle(parent);
        if (style.display === 'none' || style.visibility === 'hidden') {
          ok = false;
          break;
        }
      }
      for (let i = 0; i < chain.length; i += 1) {
        availCache.set(chain[i], ok);
      }
      return ok;
    }

    function register(source, sourceKey = key(source)) {
      const roots=[];
      let disclosureIndex=0;
      for(const node of source.querySelectorAll('details,button[aria-expanded],button[data-state]')) {
        if(!available(node))continue;
        const kind=node.tagName==='DETAILS'?'details':'button';
        const label=((kind==='details'?node.querySelector(':scope > summary')?.textContent:node.innerText || node.getAttribute('aria-label') || node.textContent) || '').trim();
        if(!label || label.length>240 || (kind==='button' && !DISCLOSURE_LABEL_RE.test(label)))continue;
        const item={id:stableKey(`${sourceKey}/disclosure-${++disclosureIndex}/${label}`),kind,target:node,label,source};
        disclosures.set(node,item);targets.set(item.id,item);
      }
      for (const slider of source.querySelectorAll('input[type="range"],[role="slider"]')) {
        if (slider.closest('form,nav,[hidden],[aria-hidden="true"]')) continue;
        let root = slider.parentElement;
        while (root && root !== source && ![...root.querySelectorAll('svg')].some(svg=>!svg.closest('.katex,button'))) root = root.parentElement;
        if (!root || root === source || root.querySelectorAll('input[type="range"],[role="slider"]').length > 12) continue;
        let item = widgets.get(root);
        if (!item) { roots.push(root); item = { id:stableKey(`${sourceKey}/widget-${roots.length}`), root, controls:[] }; widgets.set(root,item); targets.set(item.id,item); }
        if (item.controls.some(c=>c.slider===slider)) continue;
        const target = slider.tagName === 'INPUT' ? slider : [...root.querySelectorAll('input[type="number"],input[inputmode="decimal"],input[type="text"]')].find(n=>labelOf(n)===labelOf(slider));
        if (!target) continue;
        const value = Number(target.value), min = Number(slider.min || slider.getAttribute('aria-valuemin') || 0), max = Number(slider.max || slider.getAttribute('aria-valuemax') || 100);
        const step = slider.step || '0.1';
        if (![value,min,max].every(Number.isFinite) || max <= min) continue;
        const id=stableKey(`${item.id}/${labelOf(slider)}/${item.controls.length}`);
        if (!baselines.has(id)) baselines.set(id,String(value));
        const control = { id, target, slider, label:labelOf(slider), value:String(value), min, max, step };
        item.controls.push(control); targets.set(control.id,control);
      }
    }
    function render(node, clone) {
      const disclosure=disclosures.get(node);
      if(disclosure) {
        const section=document.createElement('section');section.className='ego-disclosure';section.setAttribute('data-ego-widget',disclosure.id);
        const button=document.createElement('button');button.type='button';button.className='ego-disclosure-toggle';button.textContent=disclosure.label;
        button.setAttribute('data-ego-control',disclosure.id);button.setAttribute('data-ego-node',`${disclosure.id}-disclosure`);button.setAttribute('aria-expanded',String(expanded(disclosure)));section.append(button);
        if(disclosure.kind==='details' && expanded(disclosure)) {
          const body=document.createElement('div');body.className='ego-disclosure-body';
          for(const child of node.childNodes)if(child.nodeName!=='SUMMARY'){const copied=clone(child);if(copied)body.append(copied);}
          section.append(body);
        } else if(disclosure.kind==='button' && expanded(disclosure)) {
          const id=node.getAttribute('aria-controls');const region=id && document.getElementById(id);
          if(region && !disclosure.source.contains(region) && !region.contains(node) && available(region)) {
            const copied=clone(region);if(copied){const body=document.createElement('div');body.className='ego-disclosure-body';body.append(copied);section.append(body);}
          }
        }
        return section;
      }
      const item = widgets.get(node); if (!item?.controls.length) return null;
      const frame = document.createElement('div'); frame.className='ego-widget'; frame.setAttribute('data-ego-widget',item.id);
      const equations = document.createElement('div'); equations.className='ego-widget-equations';
      for (const math of node.querySelectorAll('.katex')) { if(!math.textContent.includes('='))continue; const copied=clone(math); if(copied)equations.append(copied); }
      const controls=document.createElement('div'); controls.className='ego-widget-controls';
      for (const c of item.controls) {
        const row=document.createElement('label'); row.className='ego-widget-row';
        const label=document.createElement('span'); label.textContent=c.label; row.append(label);
        for (const type of ['range','number']) {
          const input=document.createElement('input'); input.type=type;
          for(const [name,value] of Object.entries({min:c.min,max:c.max,step:c.step,value:c.value})) input.setAttribute(name,String(value));
          input.setAttribute('data-ego-control',c.id); input.setAttribute('data-ego-node',`${c.id}-${type}`);
          input.title=`${c.min} – ${c.max} · ${c.step}`;
          input.setAttribute('aria-label',`${c.label}（${type==='range'?'滑块':'数值'}）`); row.append(input);
        }
        controls.append(row);
      }
      const reset=document.createElement('button'); reset.type='button'; reset.textContent='恢复初始值'; reset.setAttribute('data-ego-reset',item.id); controls.append(reset);
      const figure=document.createElement('div'); figure.className='ego-widget-figure';
      for(const svg of node.querySelectorAll('svg')) if(!svg.closest('button,.katex') && !svg.parentElement?.closest('svg')) {const copied=clone(svg); if(copied)figure.append(copied);}
      frame.append(equations,controls,figure); return frame;
    }
    function set(control, value) {
      if(!control.target.isConnected || control.target.disabled || !/^(?:range|number|text)$/.test(control.target.type)) return false;
      const numeric=Number(value); if(!Number.isFinite(numeric)||numeric<control.min||numeric>control.max) return false;
      const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(control.target,String(numeric));
      control.target.dispatchEvent(new window.Event('input',{bubbles:true,composed:true}));
      control.target.dispatchEvent(new window.Event('change',{bubbles:true,composed:true}));
      control.target.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,composed:true}));
      control.target.dispatchEvent(new window.FocusEvent('focusout',{bubbles:true,composed:true}));
      return true;
    }
    function apply(action) {
      if(!action || typeof action.control!=='string') return {applied:false};
      const target=targets.get(action.control); if(!target) return {applied:false};
      if(action.action==='disclose' && ['details','button'].includes(target.kind) && ['true','false'].includes(action.value) && available(target.target)) {
        const desired=action.value==='true';
        if(expanded(target)!==desired) {
          if(target.kind==='details')target.target.open=desired;
          else target.target.click();
        }
        return {applied:true};
      }
      if(action.action==='set' && target.target && typeof action.value==='string' && action.value.length<=40) return {applied:set(target,action.value)};
      if(action.action==='reset' && target.controls) {
        const button=[...target.root.querySelectorAll('button')].find(b=>RESET_LABEL_RE.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
        if(button?.isConnected && !button.disabled){button.click();return {applied:true};}
        return {applied:target.controls.every(c=>set(c,baselines.get(c.id)))};
      }
      return {applied:false};
    }
    return {begin,register,render,apply};
  }
  globalThis.EgoChatComponents={create};
})();
