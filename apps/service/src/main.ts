import { Readable } from 'node:stream';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { isRuntimeEntrypoint } from '@kite-ai/agent/platform-runtime';
import { createDesktopReadHost } from '@kite-ai/agent/sqlite';
import {
  bootstrapLimitBytes,
  isDesktopPairedStartup,
  type PrivateStartup,
  privateStartupSchema,
  startupLimitBytes,
} from './bootstrap';
import { startVerifiedContextProjection } from './context-projection-worker';
import {
  type DesktopEventWorkerData,
  openDesktopEventHost,
  serveDesktopEvents,
} from './desktop-event-host';
import {
  type DesktopModelWorkerData,
  serveDesktopModelPool,
  streamDesktopModel,
} from './desktop-model-host';
import { retainFailedProcess } from './process-failure';
import {
  assembleProcessService,
  ProcessServiceCleanupError,
  type ProcessServiceOptions,
} from './process-service';

export { startVerifiedContextProjection };

/** stdin is startup once, then only the parent's liveness channel; never business RPC. */
async function startupChannel(signal: AbortSignal): Promise<{
  startup: PrivateStartup;
  parentEnded: Promise<void>;
  stopParentWatch: () => Promise<void>;
}> {
  signal.throwIfAborted();
  const stdin = process.versions.bun
    ? Bun.stdin.stream()
    : (Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>);
  const reader = stdin.getReader();
  const stop = () => {
    void reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  const release = () => {
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
  };
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    let bytes = 0;
    while (!text.includes('\n')) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) throw new Error('startup_channel_closed');
      bytes += chunk.value.byteLength;
      if (bytes > startupLimitBytes) throw new Error('startup_too_large');
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    const line = text.slice(0, text.indexOf('\n'));
    if (text.slice(text.indexOf('\n') + 1).length) throw new Error('unexpected_startup_data');
    const startup = privateStartupSchema.parse(JSON.parse(line));
    signal.throwIfAborted();
    const parentEnded = (async () => {
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) return;
          if (chunk.value.byteLength) throw new Error('unexpected_startup_data');
        }
      } finally {
        release();
      }
    })();
    // Retain protocol failures until the listener has been established and closed.
    void parentEnded.catch(() => {});
    return {
      startup,
      parentEnded,
      async stopParentWatch() {
        await reader.cancel().catch(() => {});
        await parentEnded.catch(() => {});
      },
    };
  } catch (error) {
    await reader.cancel().catch(() => {});
    release();
    throw error;
  }
}

/** Default model assembly is per Run; startup remains usable without model/config/credentials. */
export async function runServiceProcess(options: ProcessServiceOptions = {}): Promise<void> {
  let service: Awaited<ReturnType<typeof assembleProcessService>> | undefined;
  let parentWatch: Awaited<ReturnType<typeof startupChannel>> | undefined;
  let closeContextProjection: (() => Promise<void>) | undefined;
  let warmProjection: (() => void) | undefined;
  let childReaderStarted = false;
  let eventHost: Awaited<ReturnType<typeof openDesktopEventHost>> | undefined;
  const stop = new AbortController();
  const stopReason = new Error('service_stop_requested');
  let requestStop!: () => void;
  const stopping = new Promise<void>((resolve) => {
    requestStop = () => {
      stop.abort(stopReason);
      resolve();
    };
  });
  // Terminal process-group signals must enter the same drain as private parent EOF.
  // Keep these handlers until durable work and owned resources have actually closed.
  process.on('SIGINT', requestStop);
  process.on('SIGTERM', requestStop);
  try {
    parentWatch = await startupChannel(stop.signal);
    const { startup, parentEnded } = parentWatch;
    stop.signal.throwIfAborted();
    const desktopReadHost =
      process.platform === 'win32' && !process.versions.bun && isDesktopPairedStartup(startup)
        ? createDesktopReadHost()
        : undefined;
    service = await assembleProcessService(startup, {
      ...options,
      desktopReadHost,
      warmContextProjection: () => warmProjection?.(),
      desktopWorkerEntrypoint: options.desktopWorkerEntrypoint ?? new URL(import.meta.url),
      onChildReader() {
        childReaderStarted = true;
        eventHost?.warmChild();
      },
      beforeResourceClose: async () => {
        await eventHost?.close();
        await options.beforeResourceClose?.();
      },
    });
    if (!stop.signal.aborted) {
      if (
        process.platform === 'win32' &&
        !process.versions.bun &&
        isDesktopPairedStartup(startup) &&
        service.bootstrap.storeId
      ) {
        eventHost = await openDesktopEventHost(
          options.desktopEventWorkerEntrypoint ?? new URL(import.meta.url),
          {
            kind: 'desktop-event-feed',
            profile: startup.profile,
            storeId: service.bootstrap.storeId,
            token: startup.token,
            subjectId: options.subjectId ?? 'local-user',
          },
          desktopReadHost?.attach,
        ).catch(() => undefined);
        if (childReaderStarted) eventHost?.warmChild();
      }
      const bootstrap = `${JSON.stringify({ ...service.bootstrap, eventEndpoint: eventHost?.endpoint })}\n`;
      if (Buffer.byteLength(bootstrap) > bootstrapLimitBytes)
        throw new Error('bootstrap_too_large');
      process.stdout.write(bootstrap);
      if (
        process.platform === 'win32' &&
        !process.versions.bun &&
        isDesktopPairedStartup(startup) &&
        service.bootstrap.dataAvailability === 'available'
      ) {
        // Verification must not hold the readiness receipt or the parent shutdown channel.
        const controller = new AbortController();
        const ready = startVerifiedContextProjection(controller.signal).catch(() => {
          if (!controller.signal.aborted)
            process.stderr.write('{"code":"context_projection_worker_failed"}\n');
          // The failed worker has unregistered. Subsequent requests use local computation.
        });
        void ready.then((handle) => {
          if (handle && !controller.signal.aborted) warmProjection = handle.warm;
        });
        closeContextProjection = async () => {
          warmProjection = undefined;
          controller.abort();
          const close = await ready;
          if (close) await close();
        };
      }
    }
    const parentLost = await Promise.race([
      parentEnded.then(() => true),
      service.closedPromise.then(() => false),
      stopping.then(() => false),
    ]);
    await service.close({ desktopParentLost: parentLost && isDesktopPairedStartup(startup) });
  } catch (error) {
    if (error === stopReason && !service) return;
    if (error instanceof ProcessServiceCleanupError) await retainFailedProcess(error);
    process.stderr.write(`${JSON.stringify({ code: 'service_process_failed' })}\n`);
    process.exitCode = 1;
    try {
      await service?.close();
    } catch {
      process.stderr.write(`${JSON.stringify({ code: 'shutdown_cleanup_unconfirmed' })}\n`);
      await service?.closedPromise;
    }
  } finally {
    // A failed assembly still owns the original stdin read. Leaving it open
    // keeps the failed child alive while its parent is waiting for bootstrap.
    try {
      await closeContextProjection?.();
      await eventHost?.close();
    } finally {
      try {
        await parentWatch?.stopParentWatch();
      } finally {
        process.removeListener('SIGINT', requestStop);
        process.removeListener('SIGTERM', requestStop);
      }
    }
  }
}

// Bun folds import.meta.main for inlined imports. The URL also guards separately built modules.
if (!isMainThread && parentPort && workerData?.kind === 'desktop-event-feed')
  await serveDesktopEvents(parentPort, workerData as DesktopEventWorkerData);
else if (!isMainThread && parentPort && workerData?.kind === 'desktop-model-stream')
  await streamDesktopModel(parentPort, workerData as DesktopModelWorkerData);
else if (parentPort && workerData?.kind === 'desktop-model-pool') serveDesktopModelPool(parentPort);
else if (import.meta.main && isRuntimeEntrypoint(import.meta.url)) await runServiceProcess();
