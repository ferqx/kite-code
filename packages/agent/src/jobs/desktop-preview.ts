import { join } from 'node:path';
import type { JobContext, JobHandle } from '../extensions';
import { desktopProof, desktopTarget, parseDesktopCommand } from './desktop-application';

export type DesktopPreview = (
  event: { sessionId: string; jobId: string } & (
    | { phase: 'begin'; app: string; bundle: string; windowId?: string; document?: string }
    | { phase: 'end' }
  ),
) => Promise<void>;

/** Presentation must never fail a dispatched job, leak text or replay an action. */
export class DesktopPreviewJobs {
  private readonly stops = new WeakMap<JobHandle, () => void>();
  private readonly publish?: DesktopPreview;
  constructor(publish?: DesktopPreview) {
    this.publish = publish;
  }
  start(
    handle: JobHandle,
    context: JobContext,
    command: string,
    cli: string | undefined,
    cwd: string,
  ) {
    const publish = this.publish;
    if (!publish || !command.startsWith('computer_execute ') || context.signal.aborted) return;
    try {
      const request = parseDesktopCommand(command);
      if (
        !request ||
        'visual' in request ||
        request.action === 'status' ||
        request.action === 'launch'
      )
        return;
      const target = desktopTarget(command, request.app, cli);
      if (!target || target.digest !== desktopProof(context)) return;
      const base = { sessionId: context.sessionId, jobId: context.executionId };
      const ready = publish({
        ...base,
        phase: 'begin',
        app: target.app,
        bundle: target.bundle,
        windowId: target.windowId,
        document: target.file ? join(cwd, target.file) : undefined,
      }).catch(() => {});
      const stop = () => {
        context.signal.removeEventListener('abort', stop);
        this.stops.delete(handle);
        void ready.then(() => publish({ ...base, phase: 'end' })).catch(() => {});
      };
      this.stops.set(handle, stop);
      context.signal.addEventListener('abort', stop, { once: true });
    } catch {
      /* No unverified fallback. */
    }
  }
  stop(handle: JobHandle) {
    this.stops.get(handle)?.();
  }
}
