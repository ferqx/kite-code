import type { Json, ToolContext } from '../extensions';
import type { DesktopVisual } from './computer-vision';
import type { WindowsOwner } from './windows-computer-wait';

type Target = WindowsOwner & {
  app: string;
  processName: string;
  windowId: string;
  sessionId: string;
};
type Proof = {
  target: Target;
  runId: ToolContext['runId'];
  token: string;
  ref: string;
  method: string;
  expires: number;
  width: number;
  height: number;
};
const gestures = ['click', 'drag', 'scroll', 'doubleClick', 'rightClick', 'press'];
function valid(condition: unknown): asserts condition {
  if (!condition) throw Error('invalid_computer_arguments');
}
export class WindowsVision {
  private latest?: Proof;
  private readonly send: DesktopVisual;
  constructor(send: DesktopVisual) {
    this.send = send;
  }
  async capture(context: ToolContext, target: Target, method: Json) {
    valid(typeof method === 'string' && gestures.includes(method));
    this.latest = undefined;
    if (!context.artifacts) throw Error('computer_image_unavailable');
    const { png, token, width, height, error } = await this.send(
      { ...target, jobId: context.executionId, action: 'capture' },
      context.signal,
    );
    if (!png || !token || !width || !height) throw Error(error ?? 'computer_image_unavailable');
    const bytes = Buffer.from(png, 'base64');
    valid(
      bytes.length >= 24 &&
        bytes.length <= 4194304 &&
        bytes.readUInt32BE(0) === 0x89504e47 &&
        bytes.readUInt32BE(16) === width &&
        bytes.readUInt32BE(20) === height,
    );
    context.signal.throwIfAborted();
    const artifact = await context.artifacts.publish({
      key: 'computer-observation',
      content: bytes,
      mediaType: 'image/png',
    });
    const ref = crypto.randomUUID();
    this.latest = {
      target,
      runId: context.runId,
      token,
      ref,
      method,
      expires: Date.now() + 120000,
      width,
      height,
    };
    return { artifact, info: { imageRef: ref, width, height, window: target.windowId } };
  }
  async act(
    context: ToolContext,
    app: string,
    method: string,
    args: Record<string, Json>,
    dispatch: () => void,
  ) {
    const p = this.latest;
    this.latest = undefined;
    if (
      !p ||
      p.ref !== args.imageRef ||
      p.method !== method ||
      p.target.app !== app ||
      p.target.sessionId !== context.sessionId ||
      p.runId !== context.runId ||
      Date.now() >= p.expires
    )
      throw Error('computer_image_stale');
    const { x, y, toX, toY, direction, key, amount = 600 } = args;
    const timed = method === 'drag' && ('durationMs' in args || 'releaseDelayMs' in args);
    const axes = method === 'scroll' && ('deltaX' in args || 'deltaY' in args);
    const { durationMs = 120, releaseDelayMs = 0, deltaX = 0, deltaY = 0 } = args;
    const keys =
      method === 'press'
        ? ['key']
        : [
            'x',
            'y',
            ...(method === 'drag'
              ? ['toX', 'toY', 'durationMs', 'releaseDelayMs']
              : axes
                ? ['deltaX', 'deltaY', 'modifiers']
                : method === 'scroll'
                  ? ['direction', 'amount']
                  : []),
          ];
    valid(Object.keys(args).every((k) => k === 'imageRef' || keys.includes(k)));
    const coords =
      method === 'press' ? [0, 0, 0, 0] : [x, y, ...(method === 'drag' ? [toX, toY] : [0, 0])];
    valid(
      coords.every(
        (v, i) =>
          typeof v === 'number' &&
          Number.isInteger(v) &&
          v >= 0 &&
          v < (i % 2 ? p.height : p.width),
      ),
    );
    if (timed)
      valid(
        typeof durationMs === 'number' &&
          Number.isInteger(durationMs) &&
          durationMs >= 120 &&
          durationMs <= 1000 &&
          typeof releaseDelayMs === 'number' &&
          Number.isInteger(releaseDelayMs) &&
          releaseDelayMs >= 0 &&
          releaseDelayMs <= 500,
      );
    if ('modifiers' in args)
      valid(
        axes &&
          Array.isArray(args.modifiers) &&
          args.modifiers.length === 1 &&
          args.modifiers[0] === 'Shift',
      );
    if (axes)
      valid(
        typeof deltaX === 'number' &&
          Number.isInteger(deltaX) &&
          typeof deltaY === 'number' &&
          Number.isInteger(deltaY) &&
          (deltaX !== 0 || deltaY !== 0) &&
          Math.abs(deltaX) + Math.abs(deltaY) <= 2000,
      );
    else if (method === 'scroll')
      valid(
        typeof direction === 'string' &&
          ['up', 'down', 'left', 'right'].includes(direction) &&
          typeof amount === 'number' &&
          Number.isInteger(amount) &&
          amount >= 1 &&
          amount <= 2000,
      );
    if (method === 'press')
      valid(
        typeof key === 'string' &&
          [
            'ArrowLeft',
            'ArrowRight',
            'ArrowUp',
            'ArrowDown',
            'Home',
            'End',
            'PageUp',
            'PageDown',
            'Ctrl+A',
          ].includes(key),
      );
    context.signal.throwIfAborted();
    dispatch();
    const response = await this.send(
      {
        ...p.target,
        jobId: context.executionId,
        action: method,
        coords,
        token: p.token,
        argument: args.modifiers ? 'Shift' : (key ?? direction),
        amount: method === 'scroll' && !axes ? amount : 0,
        ...(timed ? { durationMs, releaseDelayMs } : axes ? { deltaX, deltaY } : {}),
      },
      context.signal,
    );
    return response;
  }
}
