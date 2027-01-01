import { setTimeout as pause } from 'node:timers/promises';
import { BrowserTransportError } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import type { PageNode } from './accessibility';
import { denied, editable, resolveNode, type SendCommand } from './inputs';

// Keep the selection and existing value exclusively inside a remote closure.
// A separate rawKeyDown RPC could send its character to a newly focused
// field. These element-bound KeyboardEvents are synthetic (isTrusted=false).
// Chromium performs the actual edit only after the cancelable handler and
// another synchronous identity, focus, value and selection check.
const bind = `function(position){
 const editable=${editable};
 const el=this;
 const editor=el.isContentEditable;
 const content=()=>editor?el.innerText:el.value;
 const eligible=()=>editable(el)&&el.isContentEditable===editor&&el.getRootNode()===document&&
   (editor?position!=='current':el.selectionStart!==null)&&content().length<=65536;
 const visible=()=>{
   const box=el.getBoundingClientRect();
   const x=(Math.max(0,box.left)+Math.min(innerWidth,box.right))/2;
   const y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
   const hit=document.elementFromPoint(x,y);
   return getComputedStyle(el).opacity!=='0'&&
     (hit===el||(editor&&el.contains(hit)&&hit?.isContentEditable&&!hit.closest('input,button,a[href],textarea,select')));
 };
 if(!eligible())return null;
 if(position!=='current'){
   el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
   if(!eligible()||!visible())return null;
   el.focus({preventScroll:true});
   if(!eligible()||document.activeElement!==el)return null;
   if(editor){
     const selection=document.getSelection();
     if(!selection)return null;
     const range=document.createRange();
     range.selectNodeContents(el);
     if(position==='append')range.collapse(false);
     selection.removeAllRanges();
     selection.addRange(range);
   }else el.setSelectionRange(position==='replace'?0:el.value.length,el.value.length);
 }
 let value=content(),start=editor?(position==='replace'?0:value.length):el.selectionStart,
   end=editor?value.length:el.selectionEnd,direction=el.selectionDirection;
 const editorRange=()=>{
   const selection=document.getSelection();
   if(!selection||selection.rangeCount!==1||!el.contains(selection.anchorNode)||!el.contains(selection.focusNode))return false;
   const range=selection.getRangeAt(0);
   if(start!==end)return range.startContainer===el&&range.startOffset===0&&range.endContainer===el&&range.endOffset===el.childNodes.length;
   if(!range.collapsed)return false;
   const tail=document.createRange();
   tail.selectNodeContents(el);
   tail.setStart(range.endContainer,range.endOffset);
   return !tail.toString();
 };
 let expired=false;
 const same=()=>!expired&&document.activeElement===el&&eligible();
 const valid=()=>same()&&visible()&&content()===value&&
    (editor?editorRange():el.selectionStart===start&&el.selectionEnd===end&&(start===end||el.selectionDirection===direction));
 if(!valid())return null;
 const abort=new AbortController();
 const cleanup=()=>{expired=true;abort.abort();clearTimeout(timer);value=''};
 const timer=setTimeout(cleanup,60000);
 el.addEventListener('blur',cleanup,{once:true,signal:abort.signal});
 return function(stage,part){
   if(stage==='dispose'){cleanup();return true}
   if(!valid())return 'stale';
   if(stage==='validate')return true;
   const typed=stage==='type';
   const code=/^[a-zA-Z]$/.test(part)?'Key'+part.toUpperCase():
     /^[0-9]$/.test(part)?'Digit'+part:part===' '?'Space':'';
   const keyEvent=type=>new KeyboardEvent(type,{key:part,code,bubbles:true,cancelable:true,composed:true});
   try {
     if(typed&&(!el.dispatchEvent(keyEvent('keydown'))||!valid()))return false;
     const expected=value.slice(0,start)+part+value.slice(end);
     if(!document.execCommand('insertText',false,part))return false;
     value=expected;
     start+=part.length;
     end=start;
   } finally {
     if(typed&&same())el.dispatchEvent(keyEvent('keyup'));
   }
   return valid();
 };
}`;

export async function keyboardInput(
  send: SendCommand,
  node: PageNode,
  command: Record<string, Json>,
  signal: AbortSignal,
) {
  const locator = command.action === 'type';
  const { value, clear, delayMs = 0 } = command;
  const mode = locator ? (delayMs === 0 ? 'insert' : 'type') : command.mode;
  if (!['textbox', 'searchbox', 'combobox'].includes(node.role) || node.disabled)
    denied('browser_element_not_editable');
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 16384 ||
    (!locator && (clear !== undefined || (mode === 'insert' && command.delayMs !== undefined))) ||
    (locator && clear !== undefined && typeof clear !== 'boolean') ||
    (mode !== 'insert' && mode !== 'type') ||
    typeof delayMs !== 'number' ||
    !Number.isInteger(delayMs) ||
    delayMs < 0 ||
    delayMs > 1000
  )
    denied('browser_control_arguments_invalid');
  const parts = mode === 'type' ? Array.from(value) : [value];
  if (
    mode === 'type' &&
    (parts.length > 256 ||
      parts.length * delayMs > 15000 ||
      parts.some((part) => part.charCodeAt(0) < 32 || part.charCodeAt(0) === 127))
  )
    denied('browser_control_arguments_invalid');
  const objectId = await resolveNode(send, node.backendNodeId);
  let session: string | undefined;
  let dispatched = false;
  const check = async (stage: string, part = '') => {
    const reply = (await send('Runtime.callFunctionOn', {
      objectId: session,
      functionDeclaration: 'function(stage,part){return this(stage,part)}',
      returnByValue: true,
      arguments: [{ value: stage }, { value: part }],
    })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    if (reply?.exceptionDetails)
      throw new BrowserTransportError(
        'browser_action_interrupted',
        stage === 'type' || stage === 'insert',
      );
    return reply?.result?.value;
  };
  try {
    const bound = (await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: bind,
      returnByValue: false,
      arguments: [{ value: locator ? (clear ? 'replace' : 'append') : 'current' }],
    })) as { result?: { objectId?: string }; exceptionDetails?: unknown };
    session = bound?.result?.objectId;
    if (!session || bound.exceptionDetails) denied('browser_element_not_editable');
    for (const [index, part] of parts.entries()) {
      if (index && delayMs) await pause(delayMs, undefined, { signal });
      signal.throwIfAborted();
      if ((await check('validate')) !== true) denied('browser_element_not_editable');
      const receipt = await check(mode, part).catch((error: unknown) => {
        if (error instanceof BrowserTransportError) throw error;
        throw new BrowserTransportError('browser_action_interrupted', true);
      });
      if (receipt === 'stale') denied('browser_element_not_editable');
      dispatched = true;
      if (receipt !== true) denied('browser_element_action_failed');
      if (mode === 'type' && (await check('validate')) !== true)
        denied('browser_element_action_failed');
    }
  } catch (error) {
    if (dispatched) throw new BrowserTransportError('browser_action_interrupted', true);
    throw error;
  } finally {
    if (session) {
      await check('dispose').catch(() => {});
      await send('Runtime.releaseObject', { objectId: session }).catch(() => {});
    }
    await send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}
