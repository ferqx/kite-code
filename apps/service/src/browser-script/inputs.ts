import { setTimeout as delay } from 'node:timers/promises';
import { BrowserTransportError } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import type { PageNode } from './accessibility';

export type SendCommand = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export function denied(message: string): never {
  throw new BrowserTransportError(message, false);
}

// Fixed functions in a Chromium isolated world. No page source or selector is
// supplied by generated code. Arguments are data, never interpolated into JS.
export const editable = `(field) => {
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
const prepareElement = `function (action, scroll) {
  const editable=${editable};
  if (!(this instanceof Element) || !this.isConnected || this.ownerDocument !== document) return null;
  if (this.matches(':disabled,[aria-disabled=true]')) return null;
  if (['fill','type'].includes(action) && !editable(this)) return null;
  if (['focus','tap'].includes(action) && ((this instanceof HTMLInputElement &&
      !['button','submit','reset','checkbox','radio','range'].includes(this.type)) ||
      this instanceof HTMLTextAreaElement || this.isContentEditable) && !editable(this)) return null;
  const pointFor = (target, labelled) => {
    if (!target.isConnected || target.ownerDocument!==document ||
        target.closest(':disabled,[aria-disabled=true],[inert]')) return null;
    if(scroll && action!=='drag') target.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    if(!target.isConnected || target.ownerDocument!==document)return null;
    const box=target.getBoundingClientRect();
    const left=Math.max(0,box.left), right=Math.min(innerWidth,box.right);
    const top=Math.max(0,box.top), bottom=Math.min(innerHeight,box.bottom);
    if(right<=left || bottom<=top) return null;
    const x=(left+right)/2,y=(top+bottom)/2;
    let root=target.getRootNode();
    const hit=root.elementFromPoint(x,y);
    while(root.host){
      const host=root.host;
      root=host.getRootNode();
      if(root.elementFromPoint(x,y)!==host)return null;
    }
    if(!target.isConnected || !hit || !target.contains(hit)) return null;
    // A label's other interactive descendants have their own activation,
    // not that of the exact radio/checkbox associated with the label.
    if(action==='tap' && (!target.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})||
       target.closest('[aria-readonly=true]')))return null;
    if(hit!==this && (labelled || ['drag','dblclick','tap'].includes(action))) {
      const interactive=hit.closest('a[href],button,input,select,textarea,summary,[contenteditable],[role=button],[role=link]');
      if(interactive && interactive!==this)return null;
    }
    return {x,y,width:box.width,height:box.height};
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
  return {...point,...(linkUrl ? {linkUrl} : {})};
}`;

const checkedState = `function kiteCheckedState(role) {
  if (!(this instanceof Element) || !this.isConnected || this.ownerDocument!==document ||
      this.closest(':disabled,[aria-disabled=true],[aria-readonly=true],[inert]')) return null;
  const explicit=this.getAttribute('role')?.trim().toLowerCase();
  if (this instanceof HTMLInputElement) {
    if (!['checkbox','radio'].includes(this.type) || this.indeterminate || this.readOnly ||
        (explicit || this.type)!==role || (this.type==='radio')!==(role==='radio')) return null;
    return this.checked;
  }
  if (explicit!==role) return null;
  const state=this.getAttribute('aria-checked');
  return state==='true' ? true : state==='false' ? false : null;
}`;

// Keep the focused node in the original isolated world, never in a page
// attribute or a worker-visible identifier. A background page may start
// unfocused, but must not lose focus or switch to a different control.
const tapFocus = `function(){
  const root=this.getRootNode(),active=root.activeElement,outer=document.activeElement;
  const focused=document.hasFocus();
  return ()=>this.isConnected&&this.ownerDocument===document&&this.getRootNode()===root&&
    root.activeElement===active&&document.activeElement===outer&&document.hasFocus()===focused;
}`;

// Intermediate points may only hit either endpoint or their common
// non-interactive background, never an unrelated control or subframe.
const dragPath = `function(destination,points){
  if(!this.isConnected||!destination.isConnected||this.ownerDocument!==document||
     destination.ownerDocument!==document)return false;
  return points.every(({x,y})=>{
    const hit=document.elementFromPoint(x,y);
    if(!hit||hit.closest('iframe,frame,object,embed,[inert]'))return false;
    if(this.contains(hit)||destination.contains(hit)){
      const control=hit.closest('input,button,a[href],textarea,select,[contenteditable],[role],[draggable=true]');
      return !control||control===this||control===destination;
    }
    return hit.contains(this)&&hit.contains(destination)&&
      !hit.closest('input,button,a[href],textarea,select,[contenteditable],[draggable=true],[tabindex],[role=button],[role=link]');
  });
}`;

const focusElement = `function () {
  const focused=()=>this.isConnected && this.ownerDocument===document && this.getRootNode().activeElement===this;
  if(focused())return 'unchanged';
  if(typeof this.focus!=='function')return false;
  this.focus({preventScroll:true});
  return focused();
}`;

const selectInput = `function (append) {
  const editable=${editable};
  const focused=()=>editable(this) && this.getRootNode().activeElement===this;
  if (!editable(this)) return false;
  if (append && !this.isContentEditable && this.selectionStart==null) return false;
  this.focus({preventScroll:true});
  if(!focused())return false;
  if (!this.isContentEditable) {
    if(append){
      const end=this.value.length;
      this.setSelectionRange(end,end);
      return focused() && this.selectionStart===end && this.selectionEnd===end;
    }
    this.select();
    return focused();
  }
  const selection=this.ownerDocument.getSelection();
  if (!selection) return false;
  const range=this.ownerDocument.createRange();
  range.selectNodeContents(this);
  if(append)range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  return focused() && selection.rangeCount===1 &&
    (append ? selection.isCollapsed && selection.anchorNode===this &&
      selection.anchorOffset===this.childNodes.length : selection.containsNode(this,true)) &&
    this.contains(selection.anchorNode) && this.contains(selection.focusNode);
}`;

export const setSelection = `function (values, by, exact) {
  if(!this.isConnected || this.ownerDocument!==document || !(this instanceof HTMLSelectElement) ||
     this.closest(':disabled,[aria-disabled=true],[inert]') || (!this.multiple && values.length !== 1)) return false;
  const options=Array.from(this.options);
  const selected=options.filter(o=>values.includes(o[by]));
  if(exact&&(this.multiple||selected.length!==1||selected[0]!==exact))return false;
  if(!values.every(v=>selected.filter(o=>o[by]===v).length===1) ||
     options.some(o=>(selected.includes(o) || (this.multiple && o.selected)) &&
       o.closest(':disabled,[aria-disabled=true],[hidden],[inert]')))return false;
  if(options.every(o=>o.selected===selected.includes(o)))return 'unchanged';
  const originalValue=exact?.value;
  const verified=()=>!exact||(this.isConnected&&this.ownerDocument===document&&!this.multiple&&
    exact.isConnected&&exact.closest('select')===this&&exact.label===values[0]&&exact.value===originalValue&&
    this.selectedOptions.length===1&&this.selectedOptions[0]===exact);
  for(const option of options) option.selected=selected.includes(option);
  this.dispatchEvent(new Event('input',{bubbles:true}));
  if(!verified())return 'interrupted';
  this.dispatchEvent(new Event('change',{bubbles:true}));
  return verified()?true:'interrupted';
}`;

// Closed native selects often expose AX options with no drawable box. Bind
// both objects before touching the parent. An ARIA option keeps its ordinary
// hit-tested mouse path; a rejected native option never falls back to it.
const clickOption = `function(owner,name){
  const prepare=${prepareElement};
  const select=${setSelection};
  const valid=()=>this instanceof HTMLOptionElement&&owner instanceof HTMLSelectElement&&
    this.isConnected&&owner.isConnected&&this.ownerDocument===document&&owner.ownerDocument===document&&
    this.closest('select')===owner&&this.getRootNode()===owner.getRootNode()&&
    name&&this.label===name&&!owner.multiple&&
    !this.closest(':disabled,[hidden],[inert],[aria-disabled=true],[aria-readonly=true]')&&
    getComputedStyle(this).display!=='none'&&getComputedStyle(this).visibility==='visible'&&
    owner.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  if(!valid())return false;
  const original=this.value;
  if(!prepare.call(owner,'select',true)||!valid()||this.value!==original)return false;
  return select.call(owner,[name],'label',this);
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

export async function resolveNode(send: SendCommand, backendNodeId: number) {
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
  target?: PageNode,
  gesture?: { signal: AbortSignal; cancelTouch: () => Promise<void> },
): Promise<{ sent: boolean; linkUrl?: string }> {
  const action = String(command.action);
  const { steps = 1, durationMs = 0 } = command;
  if (
    (action !== 'drag' && (command.steps !== undefined || command.durationMs !== undefined)) ||
    typeof steps !== 'number' ||
    !Number.isInteger(steps) ||
    steps < 1 ||
    steps > 24 ||
    typeof durationMs !== 'number' ||
    !Number.isInteger(durationMs) ||
    durationMs < 0 ||
    durationMs > 2000
  )
    denied('browser_control_arguments_invalid');
  const button = command.button === undefined ? 'left' : command.button;
  const options = command.modifiers === undefined ? [] : command.modifiers;
  if (
    (action !== 'click' &&
      action !== 'dblclick' &&
      (command.button !== undefined || command.modifiers !== undefined)) ||
    (button !== 'left' && button !== 'right' && button !== 'middle') ||
    !Array.isArray(options) ||
    options.length > 4 ||
    new Set(options).size !== options.length
  )
    denied('browser_control_arguments_invalid');
  let modifiers = 0;
  for (const option of options) {
    if (typeof option !== 'string' || !Object.hasOwn(flags, option))
      denied('browser_control_arguments_invalid');
    modifiers |= flags[option]!;
  }
  const alternate = button !== 'left' || modifiers !== 0;
  if (
    action === 'drag' &&
    (!target ||
      target.navigation !== node.navigation ||
      target.backendNodeId === node.backendNodeId ||
      target.disabled)
  )
    denied('browser_element_unavailable');
  if (
    action === 'select' &&
    (!Array.isArray(command.values) ||
      !command.values.length ||
      command.values.length > 16 ||
      !command.values.every((value) => typeof value === 'string' && value.length <= 1024) ||
      new Set(command.values).size !== command.values.length ||
      (command.by !== undefined && command.by !== 'value' && command.by !== 'label'))
  )
    denied('browser_control_arguments_invalid');
  if (
    (action === 'fill' || action === 'type') &&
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
  const toggle = action === 'check' || action === 'uncheck';
  let objectId: string;
  try {
    objectId = await resolveNode(send, node.backendNodeId);
  } catch {
    denied('browser_stale_element');
  }
  const invoke = async (objectId: string, functionDeclaration: string, ...args: Json[]) => {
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
  const onNode = (fn: string, ...args: Json[]) => invoke(objectId, fn, ...args);
  const satisfied = async () => {
    const checked = await onNode(checkedState, node.role);
    if (typeof checked !== 'boolean') denied('browser_element_not_checkable');
    return checked === (action === 'check');
  };
  let dispatched = false;
  let destination: string | undefined;
  try {
    if (action === 'click' && node.role === 'option') {
      const native = await onNode('function(){return this instanceof HTMLOptionElement}');
      if (typeof native !== 'boolean') denied('browser_stale_element');
      if (native) {
        const owner = node.optionOwner;
        if (!owner || alternate || owner.multiple || owner.disabled || node.disabled)
          denied('browser_element_unavailable');
        destination = await resolveNode(send, owner.backendNodeId);
        gesture?.signal.throwIfAborted();
        const answer = (await send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: clickOption,
          returnByValue: true,
          arguments: [{ objectId: destination }, { value: node.name }],
        }).catch((error: unknown) => {
          if (error instanceof BrowserTransportError) throw error;
          throw new BrowserTransportError('browser_action_interrupted', true);
        })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
        const result = answer?.result?.value;
        if (!answer?.exceptionDetails && result === false) denied('browser_element_unavailable');
        if (!answer?.exceptionDetails && result === 'unchanged') return { sent: false };
        if (answer?.exceptionDetails || result !== true || gesture?.signal.aborted)
          throw new BrowserTransportError('browser_action_interrupted', true);
        return { sent: true };
      }
    }
    type Point = {
      x: number;
      y: number;
      width?: number;
      height?: number;
      linkUrl?: unknown;
    };
    const locate = async (id: string, scroll: boolean, previous?: Point) => {
      const point = (await invoke(id, prepareElement, action, scroll)) as Point | null;
      if (
        !point ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y) ||
        (previous &&
          (point.x !== previous.x ||
            point.y !== previous.y ||
            point.width !== previous.width ||
            point.height !== previous.height))
      )
        denied('browser_element_unavailable');
      return point;
    };
    if (action === 'scrollintoview') {
      if (await onNode(prepareElement, action, false)) return { sent: false };
      dispatched = true;
      await locate(objectId, true);
      return { sent: true };
    }
    if (toggle && (await satisfied())) return { sent: false };
    const point = await locate(objectId, action !== 'focus');
    if (action === 'focus') {
      const focused = await onNode(focusElement);
      if (focused === 'unchanged') return { sent: false };
      if (focused !== true) denied('browser_element_unavailable');
      return { sent: true };
    }
    if (action === 'fill' || action === 'type') {
      if ((await onNode(selectInput, action === 'type')) !== true)
        denied('browser_element_not_editable');
      dispatched = true;
      await send('Input.insertText', { text: command.value });
      return { sent: true };
    }
    if (action === 'select' || action === 'setvalue') {
      dispatched = true;
      const applied =
        action === 'select'
          ? await onNode(setSelection, command.values!, command.by ?? 'value')
          : await onNode(setRange, command.value!);
      if (applied === 'unchanged') return { sent: false };
      if (applied !== true) denied('browser_element_unavailable');
      return { sent: true };
    }
    if (!['hover', 'click', 'check', 'uncheck', 'dblclick', 'drag', 'tap'].includes(action))
      denied('browser_api_unavailable');
    const { x, y } = point;
    if (action === 'tap') {
      const focus = (await send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: tapFocus,
        returnByValue: false,
      })) as { result?: { objectId?: string }; exceptionDetails?: unknown };
      const monitor = focus.result?.objectId;
      if (!monitor || focus.exceptionDetails) denied('browser_element_unavailable');
      const verify = async () => {
        await locate(objectId, false, point);
        const reply = (await send('Runtime.callFunctionOn', {
          objectId: monitor,
          functionDeclaration: 'function(){return this()}',
          returnByValue: true,
        })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
        if (reply.exceptionDetails || reply.result?.value !== true)
          denied('browser_element_unavailable');
        gesture?.signal.throwIfAborted();
      };
      let started = false,
        attempted = false;
      try {
        await verify();
        attempted = true;
        const press = (await send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x, y, id: 0 }],
        })) as { dialogOpened?: boolean };
        dispatched = true;
        started = true;
        if (press?.dialogOpened) denied('browser_page_dialog_pending');
        await verify();
        const release = (await send('Input.dispatchTouchEvent', {
          type: 'touchEnd',
          touchPoints: [],
        })) as { dialogOpened?: boolean };
        started = false;
        if (release?.dialogOpened) denied('browser_page_dialog_pending');
        return { sent: true };
      } catch (error) {
        if (
          started ||
          (attempted &&
            !dispatched &&
            (!(error instanceof BrowserTransportError) || error.dispatched))
        ) {
          dispatched = true;
          if (gesture) await gesture.cancelTouch().catch(() => {});
          else
            await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }).catch(
              () => {},
            );
        }
        throw error;
      } finally {
        await send('Runtime.releaseObject', { objectId: monitor }).catch(() => {});
      }
    }
    if (action === 'hover') {
      dispatched = true;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      return { sent: true };
    }
    let end = point;
    if (action === 'drag' && target) {
      destination = await resolveNode(send, target.backendNodeId);
      end = await locate(destination, false);
      if (end.x === x && end.y === y) denied('browser_element_unavailable');
    }
    const path = Array.from({ length: steps }, (_, i) => ({
      x: x + ((end.x - x) * (i + 1)) / steps,
      y: y + ((end.y - y) * (i + 1)) / steps,
    }));
    const checkPath = async (points: { x: number; y: number }[]) => {
      const answer = (await send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: dragPath,
        arguments: [{ objectId: destination }, { value: points }],
        returnByValue: true,
      })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
      if (answer.exceptionDetails || answer.result?.value !== true)
        denied('browser_element_unavailable');
    };
    if (destination && steps > 1) await checkPath(path);
    const mouse = async (type: string, at: Point, clickCount: number) => {
      const reply = (await send('Input.dispatchMouseEvent', {
        type,
        x: at.x,
        y: at.y,
        button,
        buttons: type === 'mouseReleased' ? 0 : button === 'left' ? 1 : button === 'right' ? 2 : 4,
        ...(modifiers ? { modifiers } : {}),
        clickCount,
      })) as { dialogOpened?: boolean };
      dispatched = true;
      return reply?.dialogOpened;
    };
    for (let count = 1; count <= (action === 'dblclick' ? 2 : 1); count++) {
      if (destination || action === 'dblclick' || alternate) await locate(objectId, false, point);
      if (destination) await locate(destination, false, end);
      if (toggle) {
        await locate(objectId, false, point);
        if (await satisfied()) return { sent: false };
      }
      if (await mouse('mousePressed', point, count)) {
        if (toggle) throw new BrowserTransportError('browser_action_interrupted', true);
        return { sent: true };
      }
      if (destination) {
        const start = performance.now();
        for (const [index, step] of path.entries()) {
          const remaining = start + (durationMs * (index + 1)) / steps - performance.now();
          if (remaining > 0) await delay(remaining, undefined, { signal: gesture?.signal });
          await locate(objectId, false, point);
          await locate(destination, false, end);
          if (steps > 1) await checkPath([step]);
          if (await mouse('mouseMoved', step, 0)) return { sent: true };
        }
        await locate(destination, false, end);
      } else if (action === 'dblclick' || alternate) await locate(objectId, false, point);
      if (await mouse('mouseReleased', end, count)) {
        if (toggle) throw new BrowserTransportError('browser_action_interrupted', true);
        return { sent: true };
      }
      if (toggle && !(await satisfied()))
        throw new BrowserTransportError('browser_action_interrupted', true);
    }
    return {
      sent: true,
      ...(action === 'click' &&
      !alternate &&
      node.role === 'link' &&
      typeof point.linkUrl === 'string'
        ? { linkUrl: point.linkUrl }
        : {}),
    };
  } catch (error) {
    if (
      dispatched &&
      (!(error instanceof BrowserTransportError) || !error.dispatched) &&
      action !== 'select' &&
      action !== 'setvalue'
    )
      throw new BrowserTransportError('browser_action_interrupted', true);
    throw error;
  } finally {
    // A completed click may have destroyed its own document.
    if (destination) await send('Runtime.releaseObject', { objectId: destination }).catch(() => {});
    await send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

const flags: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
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
