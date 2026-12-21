import { BrowserTransportError } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import type { PageNode } from './accessibility';

export type SendCommand = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export function denied(message: string): never {
  throw new BrowserTransportError(message, false);
}

// Fixed functions in a Chromium isolated world. No page source or selector is
// supplied by generated code. Arguments are data, never interpolated into JS.
const editable = `(field) => {
  const editor=field instanceof HTMLElement && field.isContentEditable &&
    !field.parentElement?.isContentEditable && field.hasAttribute('contenteditable');
  if (!field.isConnected || field.ownerDocument!==document ||
    !(editor || field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement &&
      ['text','email','tel','search','url','number'].includes(field.type)) ||
    field.readOnly || field.closest(':disabled,[aria-disabled=true],[aria-readonly=true],[inert]') ||
    ['disc','circle','square'].includes(getComputedStyle(field).webkitTextSecurity)) return false;
  const hints=(field.getAttribute('autocomplete')||'').toLowerCase().split(/\\s+/);
  return !hints.some(token=>['one-time-code','current-password','new-password','webauthn'].includes(token));
}`;
const prepareElement = `function (action) {
  const editable=${editable};
  if (!(this instanceof Element) || !this.isConnected || this.ownerDocument !== document) return null;
  if (this.matches(':disabled,[aria-disabled=true]')) return null;
  if (action === 'fill' && !editable(this)) return null;
  const pointFor = (target, labelled) => {
    if (!target.isConnected || target.ownerDocument!==document ||
        target.closest(':disabled,[aria-disabled=true],[inert]')) return null;
    target.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    const box=target.getBoundingClientRect();
    const left=Math.max(0,box.left), right=Math.min(innerWidth,box.right);
    const top=Math.max(0,box.top), bottom=Math.min(innerHeight,box.bottom);
    if(right<=left || bottom<=top) return null;
    const x=(left+right)/2,y=(top+bottom)/2;
    const hit=target.getRootNode().elementFromPoint(x,y);
    if(!target.isConnected || !hit || !target.contains(hit)) return null;
    // A label's other interactive descendants have their own activation,
    // not that of the exact radio/checkbox associated with the label.
    if(labelled && hit!==this && hit.closest('a[href],button,input,select,textarea,summary,[contenteditable],[role=button],[role=link]')) return null;
    return {x,y};
  };
  let point=pointFor(this,false);
  if (!point && ['click','check','uncheck'].includes(action) &&
      this instanceof HTMLInputElement && ['radio','checkbox'].includes(this.type) &&
      !this.closest(':disabled,[aria-disabled=true],[inert]')) {
    // Common styled controls have a zero-size native input and a visible
    // associated label. Resolve through DOM label ownership, never text or
    // a model-supplied selector, and still use physical hit-tested input.
    const labels=Array.from(this.labels || []).filter(label=>
      label.control===this && label.isConnected && label.ownerDocument===document &&
      label.getRootNode()===this.getRootNode());
    if(labels.length===1) {
      const label=labels[0];
      point=pointFor(label,true);
      if(label.control!==this || !this.isConnected ||
         this.closest(':disabled,[aria-disabled=true],[inert]')) return null;
    }
  }
  if(!point) return null;
  const {x,y}=point;
  // The exact DOM anchor may offer an informational destination hint. Never
  // interpret arbitrary role=link widgets, downloads or new-tab targets as URLs.
  let linkUrl;
  if (action==='click' && this instanceof HTMLAnchorElement && this.hasAttribute('href') && !this.hasAttribute('download')) {
    const target=(this.target || document.querySelector('base[target]')?.target || '_self').toLowerCase();
    try {
      const url=new URL(this.href);
      if(target==='_self' && /^https?:$/.test(url.protocol) && url.origin===location.origin && !url.username && !url.password && url.href.length<=8192) linkUrl=url.href;
    } catch {}
  }
  return {x,y,...(linkUrl ? {linkUrl} : {})};
}`;

const selectInput = `function () {
  const editable=${editable};
  const focused=()=>editable(this) && this.getRootNode().activeElement===this;
  if (!editable(this)) return false;
  this.focus({preventScroll:true});
  if(!focused())return false;
  if (!this.isContentEditable) {
    this.select();
    return focused();
  }
  const selection=this.ownerDocument.getSelection();
  if (!selection) return false;
  const range=this.ownerDocument.createRange();
  range.selectNodeContents(this);
  selection.removeAllRanges();
  selection.addRange(range);
  return focused() && selection.rangeCount===1 && selection.containsNode(this,true) &&
    this.contains(selection.anchorNode) && this.contains(selection.focusNode);
}`;

const setSelection = `function (values) {
  if(!this.isConnected || !(this instanceof HTMLSelectElement) ||
     this.matches(':disabled,[aria-disabled=true]') || (!this.multiple && values.length !== 1)) return false;
  const options=Array.from(this.options);
  const selected=options.filter(o=>values.includes(o.value));
  if(new Set(values).size!==values.length ||
    selected.some(o=>o.matches(':disabled,[aria-disabled=true]')) ||
    !values.every(v=>selected.filter(o=>o.value===v).length===1))return false;
  for(const option of options) option.selected=selected.includes(option);
  this.dispatchEvent(new Event('input',{bubbles:true}));
  this.dispatchEvent(new Event('change',{bubbles:true}));
  return true;
}`;

const setRange = `function (value) {
  if(!this.isConnected || !(this instanceof HTMLInputElement) || this.type!=='range' ||
      this.matches(':disabled,[aria-disabled=true]') || !value || !Number.isFinite(Number(value)))return false;
  this.value=value;
  this.dispatchEvent(new Event('input',{bubbles:true}));
  this.dispatchEvent(new Event('change',{bubbles:true}));
  return true;
}`;

export async function inputContext(send: SendCommand) {
  const tree = (await send('Page.getFrameTree', {})) as { frameTree?: { frame?: { id?: string } } };
  const frameId = tree.frameTree?.frame?.id;
  if (!frameId) denied('browser_page_document_not_ready');
  const world = (await send('Page.createIsolatedWorld', {
    frameId,
    worldName: 'kite.page.input',
  })) as { executionContextId?: number };
  const id = world.executionContextId;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    denied('browser_page_document_not_ready');
  return id;
}

// Pick a point belonging to the document or to its only visible scrollable
// pane. Prefer the focused pane if several are visible. Do not steer a wheel
// at an arbitrary panel merely because it is the first in DOM order.
const scrollTarget = `function (horizontal) {
  const root=document.scrollingElement;
  if (!root) return null;
  const moves=el=>horizontal ? el.scrollWidth>el.clientWidth : el.scrollHeight>el.clientHeight;
  const scrollable=el=> {
    if(el===root || !moves(el))return false;
    const css=getComputedStyle(el);
    return ['auto','scroll','overlay'].includes(horizontal ? css.overflowX : css.overflowY);
  };
  const point=(x,y)=>{
    const hit=document.elementFromPoint(x,y);
    if(!hit)return null;
    let owner=hit;
    while(owner && owner!==root && !scrollable(owner))owner=owner.parentElement;
    return {owner:owner||root,x,y};
  };
  if(moves(root)){
    for(const [x,y] of [[.5,.5],[.25,.5],[.75,.5],[.5,.75],[.05,.5],[.95,.5]]){
      const p=point(innerWidth*x,innerHeight*y);
      if(p?.owner===root)return {x:p.x,y:p.y};
    }
  }
  let selected=null, count=0;
  const all=document.getElementsByTagName('*');
  if(all.length>10000)return null;
  for(const el of all){
    if(!scrollable(el))continue;
    const box=el.getBoundingClientRect();
    const left=Math.max(0,box.left), right=Math.min(innerWidth,box.right);
    const top=Math.max(0,box.top), bottom=Math.min(innerHeight,box.bottom);
    if(left>=right || top>=bottom)continue;
    const p=point((left+right)/2,(top+bottom)/2);
    if(p?.owner!==el)continue;
    selected={x:p.x,y:p.y};
    if(el.contains(document.activeElement))return selected;
    count++;
  }
  return count===1 ? selected : null;
}`;

export async function scrollPoint(send: SendCommand, horizontal: boolean) {
  const executionContextId = await inputContext(send);
  const value = (await send('Runtime.callFunctionOn', {
    executionContextId,
    functionDeclaration: scrollTarget,
    returnByValue: true,
    arguments: [{ value: horizontal }],
  })) as { exceptionDetails?: unknown; result?: { value?: { x: number; y: number } } };
  const point = value.result?.value;
  if (
    value.exceptionDetails ||
    !point ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    point.x < 0 ||
    point.y < 0 ||
    point.x > 1920 ||
    point.y > 1080
  )
    denied('browser_scroll_target_unavailable');
  return { x: point.x, y: point.y };
}

async function resolveNode(send: SendCommand, backendNodeId: number) {
  const executionContextId = await inputContext(send);
  const result = (await send('DOM.resolveNode', {
    backendNodeId,
    executionContextId,
  })) as { object?: { objectId?: string } };
  if (!result.object?.objectId) denied('browser_stale_element');
  return result.object.objectId;
}

export async function operateElement(
  send: SendCommand,
  node: PageNode,
  command: Record<string, Json>,
): Promise<{ sent: boolean; linkUrl?: string }> {
  const action = String(command.action);
  if (
    action === 'fill' &&
    (typeof command.value !== 'string' ||
      !['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(node.role))
  )
    denied('browser_element_not_editable');
  if (
    (action === 'check' || action === 'uncheck') &&
    (!['checkbox', 'radio', 'switch'].includes(node.role) ||
      node.checked === undefined ||
      (node.role === 'radio' && action === 'uncheck'))
  )
    denied('browser_element_not_checkable');
  if ((action === 'check' || action === 'uncheck') && node.checked === (action === 'check'))
    return { sent: false };
  let objectId: string;
  try {
    objectId = await resolveNode(send, node.backendNodeId);
  } catch {
    denied('browser_stale_element');
  }
  const onNode = async (functionDeclaration: string, ...args: Json[]) => {
    const answer = (await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration,
      returnByValue: true,
      arguments: args.map((value) => ({ value })),
    })) as { exceptionDetails?: unknown; result?: { value?: unknown } };
    if (answer.exceptionDetails)
      throw new BrowserTransportError('browser_element_action_failed', true);
    return answer.result?.value;
  };
  let dispatched = false;
  try {
    const point = (await onNode(prepareElement, action)) as {
      x: number;
      y: number;
      linkUrl?: unknown;
    } | null;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y))
      denied('browser_element_unavailable');
    if (action === 'fill') {
      if ((await onNode(selectInput)) !== true) denied('browser_element_not_editable');
      dispatched = true;
      await send('Input.insertText', { text: command.value });
      return { sent: true };
    }
    if (action === 'select' || action === 'setvalue') {
      if (action === 'select' && !Array.isArray(command.values))
        denied('browser_control_arguments_invalid');
      dispatched = true;
      const applied =
        action === 'select'
          ? await onNode(setSelection, command.values!)
          : await onNode(setRange, command.value!);
      if (applied !== true) denied('browser_element_unavailable');
      return { sent: true };
    }
    if (!['hover', 'click', 'check', 'uncheck'].includes(action)) denied('browser_api_unavailable');
    const { x, y } = point;
    if (action === 'hover') {
      dispatched = true;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      return { sent: true };
    }
    const mouse = { x, y, button: 'left', clickCount: 1 };
    const press = (await send('Input.dispatchMouseEvent', {
      ...mouse,
      type: 'mousePressed',
      buttons: 1,
    })) as { dialogOpened?: boolean };
    if (press?.dialogOpened) return { sent: true };
    dispatched = true;
    await send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased', buttons: 0 });
    return {
      sent: true,
      ...(action === 'click' && node.role === 'link' && typeof point.linkUrl === 'string'
        ? { linkUrl: point.linkUrl }
        : {}),
    };
  } catch (error) {
    if (
      dispatched &&
      error instanceof BrowserTransportError &&
      !error.dispatched &&
      action !== 'select' &&
      action !== 'setvalue'
    )
      throw new BrowserTransportError('browser_action_interrupted', true);
    throw error;
  } finally {
    // A completed click may have destroyed its own document.
    await send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

const keys: Record<string, number> = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  Space: 32,
};
export async function pressKey(
  send: SendCommand,
  key: string,
  releaseSkipped?: (error: unknown) => Promise<boolean>,
) {
  const parts = key.split('+');
  const base = parts.pop()!;
  const letter = /^[A-Za-z]$/.test(base),
    digit = /^\d$/.test(base);
  if (!letter && !digit && !Object.hasOwn(keys, base)) denied('browser_control_arguments_invalid');
  const flags: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
  let modifiers = 0;
  for (const part of parts) {
    if (!Object.hasOwn(flags, part)) denied('browser_control_arguments_invalid');
    modifiers |= flags[part]!;
  }
  const code = letter ? `Key${base.toUpperCase()}` : digit ? `Digit${base}` : base;
  const name = base === 'Space' ? ' ' : base;
  const text = modifiers & 7 ? '' : name === 'Enter' ? '\r' : name.length === 1 ? name : '';
  const input = {
    code,
    key: name,
    windowsVirtualKeyCode: keys[base] ?? base.toUpperCase().charCodeAt(0),
    modifiers,
  };
  await send('Input.dispatchKeyEvent', {
    ...input,
    type: text ? 'keyDown' : 'rawKeyDown',
    ...(text ? { text } : {}),
  });
  try {
    await send('Input.dispatchKeyEvent', { ...input, type: 'keyUp' });
  } catch (error) {
    if (await releaseSkipped?.(error).catch(() => false)) return { keyReleaseSkipped: true };
    throw new BrowserTransportError('browser_action_interrupted', true);
  }
  return {};
}
