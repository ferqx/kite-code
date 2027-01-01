import type { BrowserWaitCondition } from '@kite-ai/agent/browser';
import { denied, inputContext, type SendCommand } from './inputs';

type ElementWait = Extract<BrowserWaitCondition, { kind: 'element' }>;

// Hidden DOM nodes disappear from Chromium's AX tree. This fallback answers
// only presence/visibility. It never mints an input ref or reads field values.
const presence = String.raw`function kiteElementPresence(query) {
  const candidates=[];
  const matches=(text,expected)=>query.exact===false?text.includes(expected):text===expected;
  const compact=text=>(text||'').replace(/\s+/g,' ').trim();
  const excluded='textarea,select,input,script,style,noscript,[contenteditable],[role="textbox"],[role="searchbox"]';
  function plain(el) {
    if(!el||el.closest(excluded)||el.querySelector(excluded))return '';
    return compact(el.textContent);
  }
  function label(el){
    const ids=compact(el.getAttribute('aria-labelledby'));
    if(ids)return compact(ids.split(' ').map(id=>plain(el.getRootNode().getElementById(id))).join(' '));
    const name=compact(el.getAttribute('aria-label'));
    if(name)return name;
    if(el.labels?.length)return compact(Array.from(el.labels,l=>l.innerText || l.textContent).join(' '));
    if(el.localName==='img')return el.getAttribute('alt')||'';
    return plain(el);
  }
  function role(el){
    const explicit=el.getAttribute('role');
    if(explicit)return compact(explicit).split(' ')[0];
    switch(el.localName){
      case 'input':
        if (['button','submit','reset'].includes(el.type))return 'button';
        return ({checkbox:'checkbox',radio:'radio',range:'slider',number:'spinbutton',search:'searchbox',hidden:''})[el.type]??'textbox';
      case 'textarea':return 'textbox';
      case 'select':return el.multiple||el.size>1?'listbox':'combobox';
      case 'a':return el.hasAttribute('href')?'link':'';
      case 'img':return 'image';
      case 'h1':case 'h2':case 'h3':case 'h4':case 'h5':case 'h6':return 'heading';
      case 'li':return 'listitem';
      default:return el.localName;
    }
  }
  const roots=[document];
  let count=0;
  for(const root of roots){
    const walk=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);
    for(let el=walk.nextNode();el;el=walk.nextNode()){
      if(++count>50000)return null;
      if(el.shadowRoot)roots.push(el.shadowRoot);
      let match;
      if(query.kind==='text'){
        if(el.closest(excluded))continue;
        match=Array.from(el.childNodes).some(node=>node.nodeType===Node.TEXT_NODE && matches(compact(node.nodeValue),query.value));
      }else if(query.kind==='label'){
        match=['textbox','searchbox','combobox','spinbutton','checkbox','radio','switch','listbox','slider'].includes(role(el))&&matches(label(el),query.value);
      }else if(query.kind){
        match=el.getAttribute(query.kind)===query.value;
      }else{
        match=role(el)===query.role&&(query.name===undefined||matches(label(el),query.name));
      }
      if(!match)continue;
      if(candidates.length>=200)return null;
      const box=el.getBoundingClientRect();
      const style=getComputedStyle(el);
      candidates.push(box.width>0&&box.height>0&&style.visibility!=='hidden'&&style.visibility!=='collapse'&&!el.closest('[hidden]'));
    }
  }
  return candidates;
}`;

export async function checkElementPresence(send: SendCommand, condition: ElementWait) {
  const result = (await send('Runtime.callFunctionOn', {
    executionContextId: await inputContext(send),
    functionDeclaration: presence,
    arguments: [{ value: condition.locator }],
    returnByValue: true,
  })) as { exceptionDetails?: unknown; result?: { value?: unknown } };
  const items = result.result?.value;
  if (
    result.exceptionDetails ||
    !Array.isArray(items) ||
    items.length > 200 ||
    items.some((v) => typeof v !== 'boolean')
  )
    denied('browser_locator_incomplete');
  const index = condition.locator.index;
  if (index === undefined && items.length > 1) denied('browser_locator_ambiguous');
  const visible = items.at(index ?? 0);
  switch (condition.state) {
    case 'visible':
      return visible === true;
    case 'hidden':
      return visible !== true;
    case 'attached':
      return visible !== undefined;
    case 'detached':
      return visible === undefined;
  }
}
