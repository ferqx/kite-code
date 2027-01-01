import { randomUUID } from 'node:crypto';

// Fixed isolated-world code. No document text, field values or frame identity
// are returned to Main. Keep the watch alive until the original capture settles.
const begin = String.raw`((key,decorationId)=>{
  const roots=new Set();
  const controls=new Map();
  const documents=new Map();
  let timer, cursorRoot, cursor, dirty=false;
  function changed(){dirty=true}
  function mutations(records){
    for(const record of records){
      // The trusted cursor's expiry removes its original SVG. Nothing else
      // (including a new node under an identically named host) is exempted.
      if(cursor && record.target===cursorRoot && record.type==='childList' &&
         !record.addedNodes.length && record.removedNodes.length===1 &&
         record.removedNodes[0]===cursor)continue;
      dirty=true;
    }
  }
  const observer=new MutationObserver(mutations);
  function discard(){
    clearTimeout(timer);
    observer.disconnect();
    for(const root of roots)for(const event of ['input','change','scroll'])
      root.removeEventListener(event,changed,true);
    roots.clear();controls.clear();documents.clear();
    delete globalThis[key];
  }
  const sensitive=/(?:验证码|校验码|动态码|一次性(?:密码|口令)|安全码|图形验证|人机验证|captcha|verification\s*code|one[\s-]*time[\s-]*(?:code|password|passcode)|security\s*code|\botp\b|\b2fa\b|\bmfa\b)/i;
  function inspect(initial){
    const pending=[document];
    let remaining=50000,budget=1048576,seen=0,fields=0;
    while(pending.length){
      const root=pending.pop();
      const doc=root.ownerDocument||root;
      const win=doc.defaultView;
      if(!win||!doc.documentElement)return false;
      if(initial){
        observer.observe(root,{childList:true,attributes:true,subtree:true,characterData:true});
        for(const event of ['input','change','scroll'])root.addEventListener(event,changed,true);
        roots.add(root);
        documents.set(doc,[doc.URL,win.scrollX,win.scrollY,win.innerWidth,win.innerHeight,win.devicePixelRatio]);
      }else{
        if(!roots.has(root))return false;
        const before=documents.get(doc);
        if(!before||[doc.URL,win.scrollX,win.scrollY,win.innerWidth,win.innerHeight,win.devicePixelRatio].some((v,i)=>v!==before[i]))return false;
      }
      seen++;
      let text='';
      const walker=doc.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
      for(let el;(el=walker.nextNode());){
        if(--remaining<0)return false;
        if(el.nodeType===3){
          if(el.parentElement?.matches('script,style,noscript,template'))continue;
          if((budget-=el.length)<0)return false;
          text+=el.data;
          continue;
        }
        if(el.matches('embed,object,input[type=password i],input[type=file i],[autocomplete~=one-time-code i],[autocomplete~=current-password i],[autocomplete~=new-password i],[autocomplete~=webauthn i]'))return false;
        if(el.shadowRoot){
          if(initial&&doc===document&&el.id===decorationId&&el.shadowRoot.childNodes.length===1&&
            el.shadowRoot.firstChild?.localName==='svg'){
            cursorRoot=el.shadowRoot;cursor=cursorRoot.firstChild;
          }
          pending.push(el.shadowRoot);
        }
        if(el.matches('iframe,frame')){
          const child=el.contentDocument;
          if(!child||child.readyState!=='complete'||child.location.origin!==location.origin)return false;
          pending.push(child);
        }
        if(el.matches('input,textarea,select,[contenteditable],[role=textbox]')){
          const hints=['name','id','aria-label','title','placeholder','autocomplete'].map(k=>el.getAttribute(k)||'').join(' ');
          if((budget-=hints.length)<0||sensitive.test(hints.replaceAll('_',' '))||
             /password|passcode|密码|口令/i.test(hints)||['disc','circle','square'].includes(win.getComputedStyle(el).webkitTextSecurity))return false;
          const value=typeof el.value==='string'?el.value:'';
          if((budget-=value.length)<0||sensitive.test(value))return false;
          const state=[value,el.checked,el.selectedIndex];
          if(initial)controls.set(el,state);
          else if(!controls.has(el)||state.some((v,i)=>controls.get(el)[i]!==v))return false;
          fields++;
        }
      }
      if(sensitive.test(text)||sensitive.test(text.replace(/[\s\u200b-\u200d]/g,'')))return false;
    }
    return seen===roots.size&&fields===controls.size;
  }
  try{
    if(!inspect(true)){discard();return false}
    globalThis[key]=()=>{
      try{
        mutations(observer.takeRecords());
        return !dirty&&inspect(false);
      }finally{discard()}
    };
    timer=setTimeout(discard,15000);
    return true;
  }catch{discard();return false}
})`;

export async function withCapturePrivacy<T>(
  contents: Pick<Electron.WebContents, 'executeJavaScriptInIsolatedWorld'>,
  decorationId: string,
  current: () => boolean,
  capture: () => Promise<T>,
): Promise<T> {
  const key = JSON.stringify(randomUUID());
  const run = (code: string) =>
    contents.executeJavaScriptInIsolatedWorld(1004, [
      { code: `/* formal capture privacy */${code}` },
    ]);
  if (!current()) throw Error('browser_page_read_stale');
  let safe = false;
  let result: T;
  try {
    if ((await run(`${begin}(${key},${JSON.stringify(decorationId)})`).catch(() => false)) !== true)
      throw Error('browser_capture_protected');
    if (!current()) throw Error('browser_page_read_stale');
    result = await capture();
  } finally {
    safe = (await run(`globalThis[${key}]?.()===true`).catch(() => false)) === true;
  }
  if (!current()) throw Error('browser_page_read_stale');
  if (!safe) throw Error('browser_capture_protected');
  return result;
}
