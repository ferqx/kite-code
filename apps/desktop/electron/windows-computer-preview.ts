import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { app, nativeImage } from 'electron';
import type { ComputerFrame } from '../src/native-bridge';
import { verifyNativeAsset } from './native-assets';

declare const __KITE_DESKTOP_WINDOWS_VISUAL__: { relativePath: string; sha256: string } | null;
type Target = {
  storeId: string;
  sessionId: string;
  previewId: string;
  app: string;
  processName: string;
  windowId: string;
  pid: number;
  instance: string;
  action: string;
  token?: string;
  coords?: number[];
  argument?: string;
  amount?: number;
  jobId: string;
};
const execute = promisify(execFile);

export class WindowsComputerPreview {
  private last?: { scope: string; token: string; digest: string; expires: number };
  private active?: { job: string; stop: AbortController };
  private generation = 0;
  private readonly publish: (frame: ComputerFrame) => boolean;
  constructor(publish: (frame: ComputerFrame) => boolean) {
    this.publish = publish;
  }
  close() {
    this.generation++;
    this.active?.stop.abort();
    this.active = undefined;
    this.last = undefined;
  }
  receive(event: unknown) {
    if (this.active && (event as Target)?.jobId === this.active.job) {
      this.active.stop.abort();
      this.active = undefined;
    }
  }
  async visual(input: unknown, signal: AbortSignal) {
    const t = input as Target;
    const {
      storeId,
      sessionId,
      previewId,
      app: label,
      windowId,
      pid,
      instance,
      processName,
      action,
      jobId,
    } = t;
    const base = { storeId, sessionId, previewId, app: label };
    const local = action === 'preview';
    const capture = local || action === 'capture';
    const last = this.last;
    if (!local) this.last = undefined;
    const generation = this.generation;
    const scope = JSON.stringify([base, windowId, pid, instance, processName]);
    if (
      ![storeId, sessionId, previewId, label, jobId, instance, processName].every(
        (v) => typeof v === 'string' && v.length > 0 && v.length <= 512,
      ) ||
      !/^w-\d+$/.test(windowId) ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      !this.publish(base)
    )
      return { error: 'computer_target_unavailable' };
    const args = [
      windowId.slice(2),
      String(pid),
      instance,
      processName,
      capture ? 'capture' : action,
    ];
    if (!capture) {
      if (
        !['click', 'drag', 'press', 'scroll', 'doubleClick', 'rightClick'].includes(action) ||
        !last ||
        last.token !== t.token ||
        last.scope !== scope ||
        Date.now() >= last.expires ||
        !Array.isArray(t.coords) ||
        t.coords.length !== 4 ||
        !t.coords.every((n) => Number.isInteger(n) && n >= 0 && n < 4096)
      )
        return { error: 'computer_image_stale' };
      args.push(last.digest, ...t.coords.map(String), t.argument ?? '-', String(t.amount ?? 0));
    }
    let sent = false;
    try {
      const asset = __KITE_DESKTOP_WINDOWS_VISUAL__;
      if (asset?.relativePath !== 'kite-window.exe') throw Error();
      const program = join(app.getAppPath(), asset.relativePath);
      verifyNativeAsset(program, asset.sha256);
      const run = async (abort: AbortSignal) => {
        abort.throwIfAborted();
        if (generation !== this.generation || !this.publish(base)) throw Error();
        sent = !capture;
        const { stdout } = await execute(program, args, {
          windowsHide: true,
          encoding: 'buffer',
          maxBuffer: 36000072,
          timeout: 5000,
          signal: abort,
        });
        abort.throwIfAborted();
        if (generation !== this.generation || !this.publish(base)) throw Error();
        if (!capture) return { sent: true };
        const width = stdout.readUInt32LE(0),
          height = stdout.readUInt32LE(4),
          digest = stdout.toString('ascii', 8, 72);
        if (
          !width ||
          !height ||
          width > 4096 ||
          height > 4096 ||
          stdout.length !== 72 + width * height * 4 ||
          !/^[a-f0-9]{64}$/i.test(digest)
        )
          throw Error();
        const image = nativeImage.createFromBitmap(stdout.subarray(72), { width, height });
        if (image.isEmpty()) throw Error();
        const frame = width > 1024 ? image.resize({ width: 1024 }) : image;
        if (
          !this.publish({
            ...base,
            image: 'data:image/jpeg;base64,' + frame.toJPEG(70).toString('base64'),
          })
        )
          throw Error();
        if (local) return {};
        const png = image.toPNG();
        if (png.length > 4194304) return { error: 'computer_image_too_large' };
        const token = randomUUID();
        this.last = { token, scope, digest, expires: Date.now() + 120000 };
        return { token, png: png.toString('base64'), width, height };
      };
      if (!local) return await run(signal);
      this.active?.stop.abort();
      const stop = new AbortController();
      this.active = { job: jobId, stop };
      await run(AbortSignal.any([stop.signal, signal]));
      const until = Date.now() + 30000;
      const refresh = async () => {
        if (stop.signal.aborted || Date.now() > until) return;
        try {
          await run(stop.signal);
          setTimeout(refresh, 700).unref();
        } catch {
          /* End on selection change or capture failure. */
        }
      };
      setTimeout(refresh, 700).unref();
      return {};
    } catch (error) {
      if (local && !signal.aborted && generation === this.generation && this.active?.job === jobId)
        this.publish({ ...base, issue: 'unavailable' });
      return {
        error: sent
          ? (error as { code?: number }).code === 2
            ? 'computer_native_POLICY_DENIED'
            : 'computer_delivery_unknown'
          : 'computer_image_unavailable',
      };
    }
  }
}
