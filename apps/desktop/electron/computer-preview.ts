import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, nativeImage, systemPreferences } from 'electron';
import type { ComputerFrame } from '../src/native-bridge';
import { verifyNativeAsset } from './native-assets';

declare const __KITE_DESKTOP_MACOS_ADDRESS__: { relativePath: string; sha256: string } | null;
type Stream = {
  (): Buffer | undefined;
  (stop: null): void;
  (windowId: number, bundle: string, document: string, pid?: number): void;
  (geometry: null, read: null): string | undefined;
  (action: string, x: number, y: number, tx: number, ty: number): number | undefined;
};
function loadStream(): Stream {
  const asset =
    typeof __KITE_DESKTOP_MACOS_ADDRESS__ === 'undefined' ? null : __KITE_DESKTOP_MACOS_ADDRESS__;
  if (asset?.relativePath !== 'macos-address-popup.node') throw Error('preview_unavailable');
  const path = join(app.getAppPath(), asset.relativePath);
  verifyNativeAsset(path, asset.sha256);
  return createRequire(import.meta.url)(path).computerPreview;
}
type Target = {
  storeId: string;
  sessionId: string;
  previewId: string;
  jobId: string;
  app: string;
  bundle: string;
  windowId?: string;
  document?: string;
};

type Publish = (frame: ComputerFrame) => boolean;
export class ComputerPreview {
  private last?: { token: string; scope: string; digest: string; expires: number };
  private stream?: Stream;
  private stop?: () => void;
  private job?: string;
  private readonly publish: Publish;
  constructor(publish: Publish) {
    this.publish = publish;
  }
  close() {
    this.last = undefined;
    this.stop?.();
  }
  async visual(input: unknown, signal: AbortSignal) {
    const t = input as Target & {
      pid: number;
      coords: number[];
      token?: string;
      action: string;
      key?: string;
      direction?: string;
      amount?: number;
      deltaX?: number;
      deltaY?: number;
      durationMs?: number;
      releaseDelayMs?: number;
    };
    const { app: application, windowId, bundle, storeId, sessionId, previewId, pid, coords } = t;
    const base = { app: application, storeId, sessionId, previewId };
    const { action, key, direction, amount } = t;
    const { deltaX, deltaY, durationMs, releaseDelayMs } = t;
    const axes = deltaX !== undefined || deltaY !== undefined;
    const timed = durationMs !== undefined || releaseDelayMs !== undefined;
    const inputAction = action !== 'capture';
    const scope = JSON.stringify([base, bundle, windowId, pid]);
    const last = this.last;
    this.last = undefined;
    const id = Number(windowId?.slice(2));
    if (
      process.platform !== 'darwin' ||
      !windowId ||
      !/^w-[0-9]{1,10}$/.test(windowId) ||
      !id ||
      id > 0xffffffff ||
      !Number.isSafeInteger(pid) ||
      pid < 1 ||
      pid > 0x7fffffff ||
      !Array.isArray(coords) ||
      ![
        'capture',
        'point',
        'drag',
        'rightClick',
        'doubleClick',
        'tripleClick',
        'press',
        'scroll',
      ].includes(action) ||
      coords.length !==
        (action === 'capture' || action === 'press' ? 0 : action === 'drag' ? 4 : 2) ||
      (action === 'press'
        ? typeof key !== 'string' ||
          !/^(?:Arrow(?:Left|Right|Up|Down)|Home|End|PageUp|PageDown|Meta\+(?:F|A|Plus|Minus|0))$/.test(
            key,
          )
        : key !== undefined) ||
      (timed &&
        (action !== 'drag' ||
          typeof durationMs !== 'number' ||
          !Number.isInteger(durationMs) ||
          durationMs < 120 ||
          durationMs > 1000 ||
          typeof releaseDelayMs !== 'number' ||
          !Number.isInteger(releaseDelayMs) ||
          releaseDelayMs < 0 ||
          releaseDelayMs > 500)) ||
      (axes &&
        (action !== 'scroll' ||
          typeof deltaX !== 'number' ||
          typeof deltaY !== 'number' ||
          !Number.isInteger(deltaX) ||
          !Number.isInteger(deltaY) ||
          (!deltaX && !deltaY) ||
          Math.abs(deltaX) + Math.abs(deltaY) > 2000)) ||
      (action === 'scroll' && !axes
        ? !direction ||
          !['left', 'right', 'up', 'down'].includes(direction) ||
          typeof amount !== 'number' ||
          !Number.isInteger(amount) ||
          amount < 1 ||
          amount > 2000
        : direction !== undefined || amount !== undefined) ||
      !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u.test(application) ||
      ![
        '/Applications',
        '/System/Applications',
        '/System/Applications/Utilities',
        '/System/Library/CoreServices',
      ].some((dir) => bundle === dir + '/' + application + '.app') ||
      systemPreferences.getMediaAccessStatus('screen') !== 'granted' ||
      !this.publish(base) ||
      signal.aborted
    )
      return { error: 'unavailable' };
    if (
      inputAction &&
      (!last || last.token !== t.token || last.scope !== scope || last.expires < Date.now())
    )
      return { error: 'stale' };
    this.stop?.();
    this.stream ??= loadStream();
    const stream = this.stream;
    let active = true;
    this.stop = () => {
      active = false;
      stream(null);
      this.stop = undefined;
    };
    try {
      stream(id, bundle, '', pid);
      let bytes: Buffer | undefined;
      for (let i = 0; i < 45 && active && !signal.aborted; i++) {
        await delay(60);
        if (!active || signal.aborted || !this.publish(base)) return { error: 'unavailable' };
        bytes = stream() ?? bytes;
        if (bytes && i >= 5) break;
      }
      const geometry = stream(null, null);
      if (!bytes || !geometry || signal.aborted || !active) return { error: 'unavailable' };
      const [, , w, h] = geometry.split(',').map(Number);
      if (!w || !h || w < 100 || h < 80) return { error: 'unavailable' };
      const image = nativeImage.createFromBuffer(bytes);
      const { width, height } = image.getSize();
      if (!width || !height || Math.abs(width * h - height * w) > 2 * Math.max(w, h))
        return { error: 'unavailable' };
      const digest = createHash('sha256')
        .update(geometry)
        .update(image.toBitmap().subarray(Math.ceil((48 * height) / h / 16) * 16 * width * 4))
        .digest('hex');
      if (!this.publish({ ...base, image: 'data:image/jpeg;base64,' + bytes.toString('base64') }))
        return { error: 'unavailable' };
      if (inputAction) {
        if (last?.digest !== digest) return { error: 'stale' };
        if (coords.some((n, i) => !Number.isInteger(n) || n < 0 || n >= (i % 2 ? height : width)))
          return { error: 'blocked' };
        const [x = 0, y = 0, tx = 0, ty = 0] = coords.map(
          (n, i) => n * (i % 2 ? h / height : w / width),
        );
        if (!active || signal.aborted) return { error: 'blocked' };
        const status =
          action === 'scroll'
            ? stream(
                'scroll',
                x,
                y,
                axes
                  ? -deltaX!
                  : direction === 'left'
                    ? amount!
                    : direction === 'right'
                      ? -amount!
                      : 0,
                axes
                  ? -deltaY!
                  : direction === 'up'
                    ? amount!
                    : direction === 'down'
                      ? -amount!
                      : 0,
              )
            : stream(
                timed
                  ? `drag:${durationMs}:${releaseDelayMs}`
                  : action === 'press'
                    ? 'press:' + key
                    : action,
                x,
                y,
                tx,
                ty,
              );
        if (status !== 1) return { error: status === 0 ? 'blocked' : 'unknown' };
        await delay(180);
        const after = active && !signal.aborted ? stream() : undefined;
        if (after)
          this.publish({ ...base, image: 'data:image/jpeg;base64,' + after.toString('base64') });
        return { sent: true };
      }
      const png = image.toPNG();
      if (png.length > 4 * 1024 * 1024) return { error: 'unavailable' };
      const token = randomUUID();
      this.last = { token, scope, digest, expires: Date.now() + 120000 };
      return { png: png.toString('base64'), width, height, token };
    } finally {
      if (active) this.stop?.();
    }
  }
  receive(input: unknown) {
    if (process.platform !== 'darwin' || !input || typeof input !== 'object') return;
    const t = input as Target & { phase: string };
    if (t.phase === 'end') {
      if (t.jobId === this.job) this.stop?.();
      return;
    }
    if (
      t.phase !== 'begin' ||
      ![t.storeId, t.sessionId, t.previewId, t.jobId, t.app, t.bundle].every(
        (v) => typeof v === 'string' && v.length > 0 && v.length < 512,
      ) ||
      !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u.test(t.app) ||
      ![
        '/Applications',
        '/System/Applications',
        '/System/Applications/Utilities',
        '/System/Library/CoreServices',
      ].some((dir) => t.bundle === dir + '/' + t.app + '.app') ||
      (t.windowId !== undefined && !/^w-[0-9]{1,12}$/.test(t.windowId)) ||
      (t.document !== undefined && (typeof t.document !== 'string' || !t.document.startsWith('/')))
    )
      return;
    this.stop?.();
    this.job = t.jobId;

    const base = { storeId: t.storeId, sessionId: t.sessionId, previewId: t.previewId, app: t.app };
    let delivered = false;
    const stop = () => {
      clearInterval(timer);
      clearTimeout(timeout);
      clearTimeout(unavailable);
      this.job = undefined;
      this.stop = undefined;
      this.stream?.(null);
    };
    this.stop = stop;
    const timeout = setTimeout(stop, 32000);
    const unavailable = setTimeout(() => {
      if (!delivered) this.publish({ ...base, issue: 'unavailable' });
    }, 1450);
    const timer = setInterval(() => {
      try {
        if (!this.publish(base)) return stop();
        const frame = this.stream?.();
        if (frame) {
          delivered = true;
          if (
            !this.publish({ ...base, image: 'data:image/jpeg;base64,' + frame.toString('base64') })
          )
            stop();
        }
      } catch {
        stop();
      }
    }, 100);
    try {
      if (!this.publish(base)) return stop();
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
        this.publish({ ...base, issue: 'permission' });
        return stop();
      }
      const id = t.windowId ? Number(t.windowId.slice(2)) : 0;
      if (t.windowId && (!id || id > 0xffffffff)) return stop();
      this.stream ??= loadStream();
      this.stream(id, t.bundle, t.document ?? '');
    } catch {
      stop();
      this.publish({ ...base, issue: 'unavailable' });
    }
  }
}
