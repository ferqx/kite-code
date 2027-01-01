import type { Json, ToolContext } from '../extensions';
import { parseDesktopCommand, visualKeys } from '../jobs/desktop-application';

type Basis = {
  app: string;
  sessionId: string;
  runId: string | null;
  windowId: string;
  state: string;
  instance: string;
  width: number;
  height: number;
  token: string;
  expires: number;
};
export type DesktopVisual = (
  event: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<{
  error?: string;
  png?: string;
  token?: string;
  width?: number;
  height?: number;
  sent?: boolean;
}>;

export const visualGestures = [
  'drag',
  'press',
  'scroll',
  'rightClick',
  'doubleClick',
  'tripleClick',
];
export function observationArgs(method: string, args: Json) {
  if (!args || typeof args !== 'object' || Array.isArray(args))
    throw Error('invalid_computer_arguments');
  if (method !== 'snapshot') return { args };
  const { target, gesture, ...rest } = args;
  if (
    (target !== undefined &&
      (typeof target !== 'string' || !target.trim() || target.length > 120)) ||
    (gesture !== undefined && (typeof gesture !== 'string' || !visualGestures.includes(gesture)))
  )
    throw Error('invalid_computer_arguments');
  return { args: rest, target, gesture };
}
export function needsImage(view: Record<string, Json>, target?: Json, gesture?: Json) {
  if (!view.window || !view.state) return false;
  // A label or drag hint cannot select a window from an incomplete AX tree.
  if (view.incomplete === true && view.visualNeeded !== true) return false;
  if (gesture !== undefined || view.notClicked === true) return true;
  if (typeof target === 'string') {
    if (Array.isArray(view.values) && view.values.includes(target)) return false;
    if (Array.isArray(view.buttons) && view.buttons.includes(target)) return false;
    if (
      Array.isArray(view.fields) &&
      view.fields.some((f) => f && typeof f === 'object' && !Array.isArray(f) && f.name === target)
    )
      return false;
    return true;
  }
  return view.visualNeeded === true;
}

export class ComputerVision {
  private latest?: Basis;
  private readonly send: DesktopVisual;
  constructor(send: DesktopVisual) {
    this.send = send;
  }
  gesture(context: ToolContext, app: string, method: string, args: Json) {
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw Error('invalid_computer_arguments');
    const basis = this.latest;
    if (
      !basis ||
      basis.app !== app ||
      basis.sessionId !== context.sessionId ||
      basis.runId !== context.runId ||
      basis.token !== args.imageRef ||
      Date.now() > basis.expires
    )
      throw Error('computer_image_stale');
    const action = method === 'click' ? 'point' : method;
    const keys =
      method === 'press' ? [] : method === 'drag' ? ['x', 'y', 'toX', 'toY'] : ['x', 'y'];
    const allowed = ['imageRef', ...keys];
    let key: string | undefined;
    let scroll: { direction: string; amount: number } | undefined;
    let axes: { deltaX: number; deltaY: number } | undefined;
    let timing: { durationMs: number; releaseDelayMs: number } | undefined;
    if (method === 'press') {
      if (typeof args.key !== 'string' || !visualKeys.includes(args.key))
        throw Error('invalid_computer_key');
      key = args.key;
      allowed.push('key');
    } else if (method === 'drag' && ('durationMs' in args || 'releaseDelayMs' in args)) {
      const { durationMs = 120, releaseDelayMs = 0 } = args;
      if (
        typeof durationMs !== 'number' ||
        !Number.isInteger(durationMs) ||
        durationMs < 120 ||
        durationMs > 1000 ||
        typeof releaseDelayMs !== 'number' ||
        !Number.isInteger(releaseDelayMs) ||
        releaseDelayMs < 0 ||
        releaseDelayMs > 500
      )
        throw Error('invalid_computer_drag');
      timing = { durationMs, releaseDelayMs };
      allowed.push('durationMs', 'releaseDelayMs');
    } else if (method === 'scroll' && ('deltaX' in args || 'deltaY' in args)) {
      const { deltaX = 0, deltaY = 0 } = args;
      if (
        typeof deltaX !== 'number' ||
        typeof deltaY !== 'number' ||
        !Number.isInteger(deltaX) ||
        !Number.isInteger(deltaY) ||
        (!deltaX && !deltaY) ||
        Math.abs(deltaX) + Math.abs(deltaY) > 2000
      )
        throw Error('invalid_computer_scroll');
      axes = { deltaX, deltaY };
      allowed.push('deltaX', 'deltaY');
    } else if (method === 'scroll') {
      const { direction, amount = 600 } = args;
      if (
        typeof direction !== 'string' ||
        !['up', 'down', 'left', 'right'].includes(direction) ||
        typeof amount !== 'number' ||
        !Number.isInteger(amount) ||
        amount < 1 ||
        amount > 2000
      )
        throw Error('invalid_computer_scroll');
      scroll = { direction, amount };
      allowed.push('direction', 'amount');
    } else if (!['click', 'drag', 'doubleClick', 'tripleClick', 'rightClick'].includes(method))
      throw Error('invalid_computer_action');
    if (Object.keys(args).some((k) => !allowed.includes(k)))
      throw Error('invalid_computer_arguments');
    const coords = keys.map((key, index) => {
      const n = args[key];
      if (
        typeof n !== 'number' ||
        !Number.isInteger(n) ||
        n < 0 ||
        n >= (index % 2 ? basis.height : basis.width)
      )
        throw Error('invalid_computer_coordinates');
      return n;
    });
    this.latest = undefined;
    return { basis, coords, action, key, scroll, axes, timing };
  }
  async perform(
    context: ToolContext,
    app: string,
    view: Record<string, Json>,
    authorize: (command: string) => Promise<Record<string, Json>>,
    gesture?: ReturnType<ComputerVision['gesture']>,
  ) {
    if (!context.artifacts) throw Error('computer_image_unavailable');
    const coords = gesture?.coords ?? [];
    const action = gesture?.action ?? 'capture';
    const windowId = String(view.window),
      state = String(view.state);
    const command =
      `computer_execute ${action} --app '${app}' --window-id ${windowId} --state ${state}` +
      (coords.length ? ' --pixels ' + coords.join(',') : '') +
      (gesture?.key ? ' --key ' + gesture.key : '') +
      (gesture?.axes ? ` --axes ${gesture.axes.deltaX} ${gesture.axes.deltaY}` : '') +
      (gesture?.timing
        ? ` --timing ${gesture.timing.durationMs} ${gesture.timing.releaseDelayMs}`
        : '') +
      (gesture?.scroll
        ? ' --scroll ' + gesture.scroll.direction + ' ' + gesture.scroll.amount
        : '');
    const parsed = parseDesktopCommand(command);
    if (!parsed || !('visual' in parsed)) throw Error('invalid_computer_arguments');
    const proof = await authorize(command);
    if (
      proof.window !== windowId ||
      proof.state !== state ||
      typeof proof.instance !== 'string' ||
      !Number.isSafeInteger(proof.pid) ||
      typeof proof.bundle !== 'string' ||
      (gesture && gesture.basis.instance !== proof.instance)
    )
      throw Error('computer_window_changed');
    context.signal.throwIfAborted();
    this.latest = undefined;
    const reply = await this.send(
      {
        sessionId: context.sessionId,
        app,
        windowId,
        bundle: proof.bundle,
        pid: proof.pid,
        coords,
        action,
        ...(gesture?.scroll ?? {}),
        ...gesture?.axes,
        ...gesture?.timing,
        ...(gesture?.key ? { key: gesture.key } : {}),
        token: gesture?.basis.token,
      },
      context.signal,
    );
    if (reply?.error) throw Error('computer_visual_' + reply.error);
    if (gesture) {
      if (reply.sent !== true) throw Error('computer_input_unknown');
      return {
        info: {
          action,
          window: windowId,
          coordinates: coords,
          ...(gesture.scroll ?? {}),
          ...gesture.axes,
          ...gesture.timing,
          ...(gesture.key ? { key: gesture.key } : {}),
          delivery: 'sent_unverified',
          verify: 'Read a new snapshot to verify before any more input.',
        } as Json,
      };
    }
    const { png, width, height, token } = reply;
    if (
      !png ||
      !token ||
      !width ||
      !height ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height)
    )
      throw Error('computer_image_unavailable');
    const bytes = Buffer.from(png, 'base64');
    if (
      bytes.length > 4 * 1024 * 1024 ||
      bytes.length < 24 ||
      bytes.readUInt32BE(0) !== 0x89504e47 ||
      bytes.readUInt32BE(16) !== width ||
      bytes.readUInt32BE(20) !== height
    )
      throw Error('computer_image_invalid');
    const artifact = await context.artifacts.publish({
      key: 'computer-observation',
      content: bytes,
      mediaType: 'image/png',
    });
    this.latest = {
      app,
      sessionId: context.sessionId,
      runId: context.runId,
      instance: proof.instance,
      windowId,
      state,
      width,
      height,
      token,
      expires: Date.now() + 120000,
    };
    return {
      artifact,
      info: {
        window: windowId,
        width,
        height,
        imageRef: token,
        coordinates:
          'image pixels from top left; use the authorized gesture with this imageRef once in the next call. No input sent yet.',
      } as Json,
    };
  }
}
