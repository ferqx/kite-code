import { BrowserTransportError } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import type { PageNode } from './accessibility';

export type SendCommand = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export function denied(message: string): never {
  throw new BrowserTransportError(message, false);
}

// Fixed functions in a Chromium isolated world. No page source or selector is
// supplied by generated code. Arguments are data, never interpolated into JS.
const prepareElement = `function (action) {
  if (!(this instanceof Element) || !this.isConnected || this.ownerDocument !== document) return null;
  if (this.matches(':disabled,[aria-disabled=true]')) return null;
  if (action === 'fill' && (!(this instanceof HTMLTextAreaElement ||
    this instanceof HTMLInputElement && ['text','email','tel','search','url','number'].includes(this.type)) ||
    this.readOnly || this.autocomplete === 'one-time-code')) return null;
  this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
  const box = this.getBoundingClientRect();
  const x=(Math.max(0,box.left)+Math.min(innerWidth,box.right))/2;
  const y=(Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2;
  const hit=this.getRootNode().elementFromPoint(x,y);
  if(!this.isConnected || box.height<=0 || box.width<=0 || !hit || !this.contains(hit)) return null;
  return {x,y};
}`;

const selectInput = `function () {
  if (!this.isConnected || this.matches(':disabled,[readonly],[aria-disabled=true]')) return false;
  this.focus({preventScroll:true});
  if(!this.isConnected || this.getRootNode().activeElement !== this) return false;
  this.select();
  return this.isConnected && this.getRootNode().activeElement === this;
}`;

const setSelection = `function (values) {
  if(!this.isConnected || !(this instanceof HTMLSelectElement) ||
     this.matches(':disabled,[aria-disabled=true]') || (!this.multiple && values.length !== 1)) return false;
  const options=Array.from(this.options);
  if(!values.every(v=>options.filter(o=>o.value===v && !o.matches(':disabled')).length===1))return false;
  for(const option of options) option.selected=values.includes(option.value);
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

async function resolveNode(send: SendCommand, backendNodeId: number) {
  const tree = (await send('Page.getFrameTree', {})) as { frameTree?: { frame?: { id?: string } } };
  const frameId = tree.frameTree?.frame?.id;
  if (!frameId) denied('browser_page_document_not_ready');
  const world = (await send('Page.createIsolatedWorld', {
    frameId,
    worldName: 'kite.page.input',
  })) as { executionContextId?: number };
  if (!Number.isSafeInteger(world.executionContextId)) denied('browser_page_document_not_ready');
  const result = (await send('DOM.resolveNode', {
    backendNodeId,
    executionContextId: world.executionContextId,
  })) as { object?: { objectId?: string } };
  if (!result.object?.objectId) denied('browser_stale_element');
  return result.object.objectId;
}

export async function operateElement(
  send: SendCommand,
  node: PageNode,
  command: Record<string, Json>,
) {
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
  if ((action === 'check' || action === 'uncheck') && node.checked === (action === 'check')) return;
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
    const point = (await onNode(prepareElement, action)) as { x: number; y: number } | null;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y))
      denied('browser_element_unavailable');
    if (action === 'fill') {
      if ((await onNode(selectInput)) !== true) denied('browser_element_not_editable');
      dispatched = true;
      await send('Input.insertText', { text: command.value });
      return;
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
      return;
    }
    if (!['hover', 'click', 'check', 'uncheck'].includes(action)) denied('browser_api_unavailable');
    const { x, y } = point;
    if (action === 'hover') {
      dispatched = true;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      return;
    }
    const mouse = { x, y, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed', buttons: 1 });
    dispatched = true;
    await send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased', buttons: 0 });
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
export async function pressKey(send: SendCommand, key: string) {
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
  } catch {
    throw new BrowserTransportError('browser_action_interrupted', true);
  }
}
