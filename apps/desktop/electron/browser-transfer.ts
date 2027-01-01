import { randomUUID } from 'node:crypto';
import { chooseBrowserUploads } from './browser-page-transfer';

const limit = 4 * 1024 * 1024;
const formats = new Map([
  ['text/plain', 'txt'],
  ['text/csv', 'csv'],
  ['application/json', 'json'],
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
]);

// Fixed code and isolated world only. The script gets neither a local path nor
// an HTTP client. The link itself supplies the destination of the single GET.
const verifyTarget = String.raw`function(kind,origin,key,create){
  if(!(this instanceof HTMLElement)||this.ownerDocument!==document||!this.isConnected||
    location.origin!==origin || this.closest(':disabled,[inert],[hidden],[aria-disabled="true"]')||
    document.querySelector('input[type="password" i], input[autocomplete~="one-time-code" i]'))return null;
  const box=this.getBoundingClientRect(),style=getComputedStyle(this);
  if(!box.width||!box.height||style.visibility!=='visible'||Number(style.opacity)===0)return null;
  if (kind==='upload') {
    if(!(this instanceof HTMLInputElement)||this.type!=='file'||this.files.length||
        this.webkitdirectory||this.hasAttribute('capture')||this.form?.action&&new URL(this.form.action).origin!==origin)
      return null;
    const form=this.form;
    const root=this.getRootNode();
    const nodes=[...Array.from(this.labels??[]),...(this.getAttribute('aria-labelledby')||'').split(/\s+/).filter(Boolean).map(id=>root.getElementById(id))];
    if(nodes.length>32||nodes.some(n=>!n||!n.isConnected))return null;
    const signature=JSON.stringify([this.accept,this.multiple,this.id,this.name,this.getAttribute('aria-label'),
      this.getAttribute('title'),this.getAttribute('aria-labelledby'),form?.action,form?.method,form?.target,form?.enctype,
      nodes.map(n=>n.textContent)]);
    if(signature.length>8192)return null;
    if(create){
      let dirty=false;
      const observer=new MutationObserver(()=>{dirty=true});
      observer.observe(this,{attributes:true,attributeFilter:['type','accept','multiple','disabled','form','name','id',
        'aria-label','aria-labelledby','title','capture','webkitdirectory']});
      if(form)observer.observe(form,{attributes:true,attributeFilter:['action','method','target','enctype','id']});
      for(const node of nodes)observer.observe(node,{childList:true,characterData:true,subtree:true});
      globalThis[key]={nodes,form,signature,root,close:()=>observer.disconnect(),
        current:()=>!dirty&&!observer.takeRecords().length};
      return {key,multiple:this.multiple,accept:this.accept};
    }
    const pinned=globalThis[key];
    return pinned&&pinned.current()&&pinned.root===root&&pinned.form===form&&pinned.signature===signature&&pinned.nodes.length===nodes.length&&
      nodes.every((n,i)=>n===pinned.nodes[i])?key:null;
  }
  if(!(this instanceof HTMLAnchorElement)||!this.hasAttribute('download')||!this.hasAttribute('href'))return null;
  const target=new URL(this.href);
  if(target.protocol==='blob:'){
    // The object URL and the proposed file name never leave this isolated world.
    // Only an existing same-origin Chromium object URL is eligible, never a
    // URL supplied by the caller, a data URI or an opaque origin.
    const prefix='blob:'+origin+'/';
    if(target.origin!==origin||!target.href.startsWith(prefix)||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(target.href.slice(prefix.length)))return null;
    const name=this.download;
    const extension=name.match(/\.(txt|json|csv|png|jpe?g|pdf)$/i)?.[1]?.toLowerCase().replace(/^jpeg$/,'jpg');
    if(name&&(name.length>255||/[\\/\x00-\x1f]/.test(name)||!extension))return null;
    if(create){
      let dirty=false;
      const observer=new MutationObserver(()=>{dirty=true});
      observer.observe(this,{attributes:true,childList:true,characterData:true,subtree:true});
      const close=()=>{observer.disconnect();clearTimeout(timer);delete globalThis[key]};
      const timer=setTimeout(close,20000);
      globalThis[key]={node:this,href:target.href,name,extension:extension||'',close,
        current:()=>!dirty&&!observer.takeRecords().length};
    }
    const pinned=globalThis[key];
    return pinned&&pinned.node===this&&pinned.href===target.href&&pinned.name===name&&pinned.current()?key:null;
  }
  if(target.origin!==origin||target.username||target.password||target.hash||!/^https?:$/.test(target.protocol)||
    target.href.length>8192 || target.search || !/\.(?:txt|json|csv|png|jpe?g|pdf)$/i.test(target.pathname))return null;
  return target.href;
}`;
const upload = `function(origin,signature,files){
  const verify=${verifyTarget};
  if(verify.call(this,'upload',origin,signature,false)!==signature)return 'stale';
  if(!files.length||files.length>(this.multiple?4:1))return 'rejected';
  const accept=this.accept.toLowerCase().split(',').map(v=>v.trim()).filter(Boolean);
  const transfer=new DataTransfer();
  let total=0;
  const items=[];
  for(const file of files){
    const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));
    total+=bytes.length;
    if(!bytes.length||bytes.length!==file.bytes||total>4194304)return 'rejected';
    const item=new File([bytes],file.name,{type:file.mediaType});
    if(accept.length&&!accept.some(v=>v===item.type||v.startsWith('.')&&item.name.toLowerCase().endsWith(v)||
      (v.endsWith('/*')&&item.type.startsWith(v.slice(0,-1)))))return 'rejected';
    if(!transfer.items.add(item))return 'rejected';
    items.push(item);
  }
  const intact=()=>this.isConnected&&this.ownerDocument===document&&this.type==='file'&&
    this.files.length===items.length&&items.every((item,i)=>this.files[i]===item);
  this.files=transfer.files;
  if(!intact())return 'unknown';
  this.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
  if(!intact())return 'unknown';
  this.dispatchEvent(new Event('change',{bubbles:true}));
  return 'sent';
}`;
const receive = `async function(origin,signature,key,limit){
  const verify=${verifyTarget};
  const binding=signature.startsWith('kite.file.')?signature:undefined;
  if(verify.call(this,'download',origin,binding,false)!==signature)return null;
  const blob=binding?globalThis[binding]:null;
  const address=blob?blob.href:signature;
  const cancel=new AbortController();
  const stop=()=>cancel.abort();
  globalThis[key]=stop;
  const timer=setTimeout(stop,15000);
  try{
    const response=await fetch(address,{method:'GET',mode:'same-origin',redirect:'error',
      referrerPolicy:'no-referrer',credentials:blob?'omit':'same-origin',cache:'no-store',signal:cancel.signal});
    if(!response.ok||response.status!==200||response.url!==address||response.redirected||
       !response.body||Number(response.headers.get('Content-Length'))>limit)return null;
    const mediaType=(response.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
    const reader=response.body.getReader();
    let bytes=0,data='';
    for(;;){
      const chunk=await reader.read();
      if(chunk.done)break;
      bytes+=chunk.value.length;
      if(bytes>limit)return null;
      for(let i=0;i<chunk.value.length;i+=8192)data+=String.fromCharCode(...chunk.value.subarray(i,i+8192));
    }
    if(!bytes||cancel.signal.aborted||verify.call(this,'download',origin,binding,false)!==signature)return null;
    return {mediaType,data:btoa(data),...(blob?{extension:blob.extension}:{})};
  }finally{
    clearTimeout(timer);stop();delete globalThis[key];
  }
}`;

export function checkedDownload(value: unknown, href: string) {
  return checkedAttachment(
    value,
    new URL(href).pathname
      .toLowerCase()
      .replace(/\.jpeg$/, '.jpg')
      .match(/\.([a-z]+)$/)?.[1],
  );
}

function checkedAttachment(value: unknown, expected: unknown) {
  const fail = (): never => {
    throw Error('browser_page_download_invalid');
  };
  const { mediaType, data } = (value ?? {}) as Record<string, unknown>;
  if (
    typeof mediaType !== 'string' ||
    typeof data !== 'string' ||
    !data ||
    data.length > 4 * Math.ceil(limit / 3)
  )
    return fail();
  const extension = formats.get(mediaType);
  if (!extension || (expected !== '' && expected !== extension)) return fail();
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.length > limit || bytes.toString('base64') !== data) return fail();
  if (extension === 'pdf') {
    if (bytes.toString('latin1', 0, 5) !== '%PDF-' || !bytes.subarray(-1024).includes('%%EOF'))
      return fail();
  } else if (extension === 'png') {
    if (
      bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      bytes.subarray(-8).toString('hex') !== '49454e44ae426082'
    )
      return fail();
  } else if (extension === 'jpg') {
    if (bytes.toString('hex', 0, 3) !== 'ffd8ff' || bytes.subarray(-2).toString('hex') !== 'ffd9')
      return fail();
  } else {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (
        text.includes('\0') ||
        /^\s*<(?:!doctype|html|script|svg)\b/i.test(text) ||
        /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/i.test(text)
      )
        return fail();
      if (extension === 'json') JSON.parse(text);
    } catch {
      return fail();
    }
  }
  return { mediaType, name: 'download.' + extension, bytes: bytes.length, data };
}

export async function transferBrowserFile(
  contents: Pick<Electron.WebContents, 'getURL' | 'debugger'>,
  parent: Electron.BaseWindow,
  input: { kind: 'download' | 'upload'; backendNodeId: number },
  current: () => boolean,
  dispatched: () => void,
  dialog: Pick<Electron.Dialog, 'showOpenDialog' | 'showMessageBox'>,
) {
  const original = contents.getURL();
  const source = new URL(original);
  const valid = () => current() && contents.getURL() === original;
  const stale = () => {
    throw Error('browser_page_read_stale');
  };
  if (
    !valid() ||
    source.username ||
    source.password ||
    !['http:', 'https:'].includes(source.protocol)
  )
    return stale();
  const group = 'kite.file.' + randomUUID();
  const send = async (method: string, params: Record<string, unknown>) => {
    if (!valid()) return stale();
    const result = await contents.debugger.sendCommand(method, params);
    if (!valid()) return stale();
    return result;
  };
  const frameId = (await send('Page.getFrameTree', {})).frameTree?.frame?.id;
  if (!frameId) return stale();
  const executionContextId = (
    await send('Page.createIsolatedWorld', { frameId, worldName: 'kite.page.files' })
  ).executionContextId;
  if (!Number.isSafeInteger(executionContextId)) return stale();
  try {
    const resolved = await send('DOM.resolveNode', {
      backendNodeId: input.backendNodeId,
      executionContextId,
      objectGroup: group,
    });
    const objectId = resolved.object?.objectId;
    if (!objectId) return stale();
    const call = async (fn: string, ...args: unknown[]) => {
      const reply = await send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: fn,
        arguments: args.map((value) => ({ value })),
        awaitPromise: true,
        returnByValue: true,
      });
      if (reply.exceptionDetails) throw Error('browser_page_transfer_failed');
      return reply.result?.value;
    };
    const binding = await call(verifyTarget, input.kind, source.origin, group, true);
    if (input.kind === 'upload') {
      if (
        binding?.key !== group ||
        typeof binding.multiple !== 'boolean' ||
        typeof binding.accept !== 'string'
      )
        throw Error('browser_page_transfer_invalid');
      const files = await chooseBrowserUploads(parent, source.origin, valid, dialog, binding);
      if (!valid() || (await call(verifyTarget, input.kind, source.origin, group, false)) !== group)
        return stale();
      dispatched();
      const status = await call(upload, source.origin, group, files);
      if (status !== 'sent') throw Error('browser_page_upload_unconfirmed');
      if (files.length === 1)
        return { selected: true, bytes: files[0]!.bytes, mediaType: files[0]!.mediaType };
      return {
        selected: true,
        count: files.length,
        bytes: files.reduce((total, file) => total + file.bytes, 0),
      };
    }
    const signature = binding;
    if (!signature || typeof signature !== 'string' || signature.length > 8192)
      throw Error('browser_page_transfer_invalid');
    const key = randomUUID();
    let cancelling = false;
    const monitor = setInterval(() => {
      if (cancelling || valid()) return;
      cancelling = true;
      // The original context and object are the only valid cancellation target.
      void contents.debugger
        .sendCommand('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function(key){globalThis[key]?.()}',
          arguments: [{ value: key }],
        })
        .catch(() => {});
    }, 100);
    try {
      dispatched();
      const result = await call(receive, source.origin, signature, key, limit);
      return signature === group
        ? checkedAttachment(result, result?.extension)
        : checkedDownload(result, signature);
    } finally {
      clearInterval(monitor);
    }
  } finally {
    await contents.debugger
      .sendCommand('Runtime.callFunctionOn', {
        executionContextId,
        functionDeclaration: 'function(key){globalThis[key]?.close?.();delete globalThis[key]}',
        arguments: [{ value: group }],
      })
      .catch(() => {});
    await contents.debugger
      .sendCommand('Runtime.releaseObjectGroup', { objectGroup: group })
      .catch(() => {});
  }
}
