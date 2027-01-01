import { BrowserTransportError, matchesBrowserLocator } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import type { PageNode } from './accessibility';
import { denied, editable, inputContext, type SendCommand, setSelection } from './inputs';
import { inspectElement } from './inspect';

function record(value: Json) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    denied('browser_control_arguments_invalid');
  return value;
}
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max;
}
const reads = [
  'count',
  'getValue',
  'getText',
  'getAttribute',
  'isVisible',
  'isChecked',
  'isEnabled',
  'getStyles',
  'getBox',
];
export function validateFrameAction(rawLocator: Json, rawCommand: Json) {
  const locator = record(rawLocator),
    command = structuredClone(record(rawCommand));
  const keys = Object.keys(locator).sort().join(',');
  const match =
    keys === 'kind,value' && locator.kind === 'label' && text(locator.value, 1000)
      ? { kind: 'label', value: locator.value }
      : (keys === 'role' || (keys === 'name,role' && text(locator.name, 1000))) &&
          text(locator.role, 128)
        ? {
            role: locator.role,
            ...(typeof locator.name === 'string' ? { name: locator.name } : {}),
          }
        : undefined;
  const shape = Object.keys(command).sort().join(',');
  const { action, attribute, value, values, by } = command;
  if (
    !match ||
    typeof action !== 'string' ||
    !(
      (shape === 'action' &&
        [
          'count',
          'getValue',
          'getText',
          'getStyles',
          'getBox',
          'isVisible',
          'isEnabled',
          'isChecked',
          'click',
          'check',
          'uncheck',
        ].includes(action)) ||
      (action === 'getAttribute' && shape === 'action,attribute' && text(attribute, 64)) ||
      (['fill', 'type'].includes(action) &&
        shape === 'action,value' &&
        typeof value === 'string' &&
        value.length <= 16384 &&
        (action === 'fill' || !!value)) ||
      (action === 'select' &&
        (shape === 'action,values' ||
          (shape === 'action,by,values' && (by === 'label' || by === 'value'))) &&
        Array.isArray(values) &&
        values.length > 0 &&
        values.length <= 16 &&
        new Set(values).size === values.length &&
        values.every((v) => typeof v === 'string' && v.length <= 1024))
    )
  )
    denied('browser_control_arguments_invalid');
  return { match, command, action };
}

// The frame and the node must both be hit in their own viewports. Reject
// transformed frame coordinates instead of guessing the parent hit point.
// Activation and selection stay on this object in one isolated-world call.
const activate = `function (command, role, url, ancestors) {
 const editable=${editable};
 const select=${setSelection};
 const {action,value}=command;
 const ready=(focus=false)=>{
   if(!(this instanceof HTMLElement)||!this.isConnected||this.ownerDocument!==document||
     this.closest(':disabled,[inert],[aria-disabled=true],[aria-readonly=true]')||
     location.href!==url||!this.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;
   const box=this.getBoundingClientRect();
   let x=box.x+box.width/2,y=box.y+box.height/2;
   if(!box.width||!box.height||x<0||y<0||x>=innerWidth||y>=innerHeight||getComputedStyle(this).opacity==='0')return false;
   const hit=document.elementFromPoint(x,y);
   if(!hit||!this.contains(hit))return false;
   const interactive=hit.closest('button,a[href],input,textarea,select,[contenteditable],[role]');
   if(interactive&&interactive!==this&&this.contains(interactive))return false;
   let child=window;
   for(const address of ancestors){
     const frame=child.frameElement,parent=child.parent;
     if(!frame||frame.localName!=='iframe'||!frame.isConnected||frame.contentWindow!==child||
        parent===child||parent.location.href!==address||frame.ownerDocument!==parent.document||
        frame.closest('[inert],[aria-disabled=true]')||(focus&&parent.document.activeElement!==frame))return false;
     for(let el=frame;el;el=el.parentElement){
       const style=parent.getComputedStyle(el);
       if(style.transform!=='none'||style.rotate!=='none'||style.scale!=='none'||style.translate!=='none'||
         parseFloat(style.zoom)!==1||style.perspective!=='none'||style.opacity==='0')return false;
     }
     const css=parent.getComputedStyle(frame);
     if(parseFloat(css.paddingLeft)||parseFloat(css.paddingTop)||frame.clientWidth!==child.innerWidth||frame.clientHeight!==child.innerHeight)return false;
     const bounds=frame.getBoundingClientRect();
     x+=bounds.x+frame.clientLeft;
     y+=bounds.y+frame.clientTop;
     if(parent.document.elementFromPoint(x,y)!==frame)return false;
     child=parent;
   }
   return child===window.top;
 };
 if(!ready())return 'blocked';
 if(action==='fill'||action==='type'){
   if(!editable(this)||this.isContentEditable||this.selectionStart==null)return 'blocked';
   this.focus({preventScroll:true});
   const focused=()=>ready(true)&&editable(this)&&document.activeElement===this;
   if(!focused())return 'interrupted';
   const old=this.value;
   const expected=action==='type'?old+value:value;
   const start=action==='type'?old.length:0;
   this.setSelectionRange(start,old.length);
   if(!focused()||this.selectionStart!==start||this.selectionEnd!==old.length)return 'interrupted';
   if(!document.execCommand('insertText',false,value)||!focused()||this.value!==expected)return 'interrupted';
   return 'sent';
 }
 if(action==='select'){
   const result=select.call(this,command.values,command.by||'value');
   return result===true?'sent':result==='unchanged'?'unchanged':'blocked';
 }
 if(action==='check'||action==='uncheck'){
   const valid=()=>this instanceof HTMLInputElement&&this.type===role&&['radio','checkbox'].includes(role)&&
     !this.indeterminate&&!this.readOnly&&!(role==='radio'&&action==='uncheck');
   if(!valid())return 'blocked';
   const desired=action==='check';
   if(this.checked===desired)return 'unchanged';
   this.click();
   return valid()&&this.isConnected&&this.checked===desired?'sent':'interrupted';
 }
 if(action==='click' && (this instanceof HTMLButtonElement || this instanceof HTMLAnchorElement ||
   (this instanceof HTMLInputElement&&['button','submit','checkbox','radio'].includes(this.type))||
   (this.getAttribute('role')==='button'&&!this.isContentEditable&&!this.matches('input,textarea,select')))){
   this.click();
   return 'sent';
 }
 return 'blocked';
}`;

export async function frameAction(
  request: ReturnType<typeof validateFrameAction>,
  original: PageNode[],
  nodes: PageNode[],
  send: SendCommand,
  url: string,
  ancestorUrls: string[],
  verify: () => Promise<{ id: string }>,
  history?: { edits: Map<string, Json>; identity: string },
): Promise<Json> {
  const { match, command, action } = request;
  const matches = nodes.filter((node) => matchesBrowserLocator(node, match));
  if (action === 'count') return { value: matches.length };
  if (!matches.length) denied('browser_locator_not_found');
  if (matches.length !== 1) denied('browser_locator_ambiguous');
  const node = matches[0]!;
  // The shared isolated-world helper consumes the root of a frame tree.
  // Project only this document from a fresh, fully checked ancestor chain.
  const child: SendCommand = async (method, params) =>
    method === 'Page.getFrameTree'
      ? { frameTree: { frame: await verify() } }
      : send(method, params);
  const key = JSON.stringify([history?.identity, node.backendNodeId, node.role, node.name]);
  const remembered = history?.edits.get(key);
  if (reads.includes(action)) {
    if (action === 'getValue' && remembered === undefined) return { value: { verified: false } };
    const value = await inspectElement(
      child,
      node,
      action,
      typeof command.attribute === 'string' ? command.attribute : undefined,
      action === 'getValue' ? remembered : undefined,
    );
    await verify();
    return { value };
  }
  const initial = original.filter((item) => matchesBrowserLocator(item, match));
  if (
    initial.length !== 1 ||
    initial[0]!.backendNodeId !== node.backendNodeId ||
    initial[0]!.role !== node.role ||
    initial[0]!.name !== node.name
  )
    denied('browser_stale_element');
  if (node.disabled) denied('browser_element_disabled');
  const executionContextId = await inputContext(child);
  const resolved = (await send('DOM.resolveNode', {
    executionContextId,
    backendNodeId: node.backendNodeId,
  })) as { object?: { objectId?: string } };
  const objectId = resolved.object?.objectId;
  if (!objectId) denied('browser_stale_element');
  function remember() {
    if (!history) return;
    const edits = history.edits;
    if (edits.size >= 32 && !edits.has(key)) edits.delete(edits.keys().next().value!);
    if (action === 'select') edits.set(key, { values: command.values!, by: command.by ?? 'value' });
    else if (action === 'fill') edits.set(key, command.value!);
    else if (
      action === 'type' &&
      typeof remembered === 'string' &&
      remembered.length + String(command.value).length <= 16384
    )
      edits.set(key, remembered + String(command.value));
  }
  try {
    await verify();
    history?.edits.delete(key);
    const answer = (await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: activate,
      returnByValue: true,
      arguments: [command, node.role, url, ancestorUrls].map((value) => ({ value })),
    }).catch((error: unknown) => {
      if (error instanceof BrowserTransportError) throw error;
      throw new BrowserTransportError('browser_action_interrupted', true);
    })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    const result = answer?.result?.value;
    if (!answer?.exceptionDetails && result === 'blocked') denied('browser_element_unavailable');
    if (!answer?.exceptionDetails && result === 'unchanged') {
      await verify();
      remember();
      return { inputDispatched: false };
    }
    if (answer?.exceptionDetails || result !== 'sent')
      throw new BrowserTransportError('browser_action_interrupted', true);
    try {
      await verify();
    } catch {
      throw new BrowserTransportError('browser_action_interrupted', true);
    }
    remember();
    return { inputDispatched: true };
  } finally {
    await send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}
