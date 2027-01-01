import { setTimeout as delay } from 'node:timers/promises';
import type { Json } from '@kite-ai/agent/extensions';
import type { PageNode } from './accessibility';
import { denied, resolveNode, type SendCommand } from './inputs';

// Scroll this exact panel without wheel chaining to another scrolling ancestor.
const scroll = `function(dx,dy){
 if(!(this instanceof HTMLElement)||!this.isConnected||this.ownerDocument!==document||
    this.closest('[inert],:disabled,[aria-disabled=true]'))return null;
 const box=this.getBoundingClientRect();
 const x=(Math.max(0,box.left)+Math.min(innerWidth,box.right))/2;
 const y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
 const css=getComputedStyle(this);
 if(!this.contains(document.elementFromPoint(x,y))||css.opacity==='0'||
    !['auto','scroll','overlay'].includes(dx?css.overflowX:css.overflowY)||
    (dx?this.scrollWidth<=this.clientWidth:this.scrollHeight<=this.clientHeight))return null;
 const old=dx?this.scrollLeft:this.scrollTop;
 this.scrollBy({left:dx,top:dy,behavior:'instant'});
 return (dx?this.scrollLeft:this.scrollTop)!==old;
}`;
export async function scrollContainer(send: SendCommand, node: PageNode, dx: number, dy: number) {
  const objectId = await resolveNode(send, node.backendNodeId);
  try {
    const result = (await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: scroll,
      arguments: [{ value: dx }, { value: dy }],
      returnByValue: true,
    })) as { result?: { value?: boolean }; exceptionDetails?: unknown };
    if (result.exceptionDetails || typeof result.result?.value !== 'boolean')
      denied('browser_scroll_target_unavailable');
    return result.result.value;
  } finally {
    await send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

const highlight = `function(duration){
 if(!(this instanceof HTMLElement)||this.ownerDocument!==document||!this.isConnected)return null;
 const box=this.getBoundingClientRect();
 const x=(Math.max(0,box.left)+Math.min(innerWidth,box.right))/2;
 const y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
 if(!box.width||!box.height||!this.contains(document.elementFromPoint(x,y))||getComputedStyle(this).opacity==='0')return null;
 const style={outline:'3px solid #1675ed',outlineOffset:'-3px'};
 return this.animate([style,style],{duration,fill:'none'});
}`;
export async function highlightElement(
  send: SendCommand,
  node: PageNode,
  ms: Json | undefined,
  signal: AbortSignal,
  cleanup: SendCommand,
) {
  const duration = ms === undefined ? 1200 : ms;
  if (
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    duration < 100 ||
    duration > 5000
  )
    denied('browser_control_arguments_invalid');
  const objectId = await resolveNode(send, node.backendNodeId);
  let animation: string | undefined;
  try {
    const answer = (await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: highlight,
      arguments: [{ value: duration }],
      returnByValue: false,
    })) as { result?: { objectId?: string }; exceptionDetails?: unknown };
    animation = answer.result?.objectId;
    if (!animation || answer.exceptionDetails) denied('browser_element_unavailable');
    await delay(duration, undefined, { signal });
  } finally {
    if (animation) {
      await cleanup('Runtime.callFunctionOn', {
        objectId: animation,
        functionDeclaration: 'function(){this.cancel()}',
        returnByValue: true,
      }).catch(() => {});
      await cleanup('Runtime.releaseObject', { objectId: animation }).catch(() => {});
    }
    await cleanup('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}
