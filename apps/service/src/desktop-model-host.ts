import type { RuntimeOptions } from '@kite-ai/agent';
import { openModelPartialLane } from '@kite-ai/agent/sqlite';
import type { Store } from '@kite-ai/agent/storage';
import { AgentError } from '@kite-ai/agent/storage';
import {
  ModelAccessError,
  type ModelAdapter,
  ModelAttemptError,
  ModelContextOverflowError,
  ModelRequestFormatError,
  ModelRequestLimitError,
  ModelRequestPreparationError,
} from '@kite-ai/ai';
import type { createModelWorkerPool } from './desktop-model-pool';
import type {
  Delivery,
  DesktopModelWorkerData,
  Fault,
  PortableBinding,
} from './desktop-model-stream';
import type { CompressionSession } from './model-request-compression';

export {
  type DesktopModelWorkerData,
  serveDesktopModelPool,
  streamDesktopModel,
} from './desktop-model-stream';

type HostBinding = Omit<PortableBinding, 'identityOnly'> & {
  compressionState?: CompressionSession;
};
const bindings = new WeakMap<ModelAdapter, HostBinding>();

export function rememberDesktopModelBinding(model: ModelAdapter, binding: HostBinding) {
  if (process.platform === 'win32' && !process.versions.bun) bindings.set(model, binding);
}

function decodeFault(fault: Fault) {
  switch (fault.kind) {
    case 'format':
      return new ModelRequestFormatError();
    case 'preparation':
      return new ModelRequestPreparationError(fault.stage);
    case 'attempt':
      return new ModelAttemptError(...fault.args);
    case 'access':
      return new ModelAccessError(fault.status);
    case 'overflow':
      return new ModelContextOverflowError();
    case 'too-large':
      return new ModelRequestLimitError();
    default:
      return new AgentError('model_failed');
  }
}

export function desktopModelHost(
  pool: ReturnType<typeof createModelWorkerPool>,
  store: Store,
): NonNullable<RuntimeOptions['openModelStream']> {
  return async (model, request, identity, signal) => {
    const binding = bindings.get(model);
    if (!binding) return null;
    const lane = await openModelPartialLane(store, identity).catch((error: unknown) => {
      if (
        error instanceof AgentError &&
        ['storage_queue_full', 'model_stream_lane_unavailable'].includes(error.code)
      )
        return null;
      throw error;
    });
    if (!lane) return null;
    let lease: ReturnType<typeof pool.start>;
    try {
      signal.throwIfAborted();
      const data: DesktopModelWorkerData = {
        kind: 'desktop-model-stream',
        binding: {
          provider: binding.provider,
          preset: binding.preset,
          transport: binding.transport,
          identityOnly: binding.compressionState?.identityOnly,
        },
        request,
        lane,
        session: { storeId: identity.expectedStoreId, sessionId: identity.sessionId },
      };
      lease = pool.start(data);
    } catch (error) {
      lane.close();
      throw error;
    }
    const worker = lease.port;
    const deliveries: Delivery[] = [];
    let wake = Promise.withResolvers<void>();
    let exited = false;
    let started = false;
    let inline = true;
    const startup = Promise.withResolvers<boolean>();
    const send = (message: unknown) => {
      if (exited) return;
      try {
        worker.postMessage(message);
      } catch {
        wake.resolve();
      }
    };
    const abort = () => {
      send({ kind: 'cancel' });
      // Cancellation can arrive while the consumer is paused at yield. Start
      // the cleanup deadline now; the iterator still awaits the same release.
      if (started) void lease.release(true).catch(() => {});
      startup.resolve(false);
      wake.resolve();
    };
    worker.on('message', (value: Delivery) => {
      if (value.kind === 'compression-rejected') {
        binding.compressionState?.rejectCompression();
        return;
      }
      if (value.kind === 'ready') startup.resolve(true);
      else {
        if (value.kind === 'failure') startup.resolve(false);
        deliveries.push(value);
        wake.resolve();
      }
    });
    void lease.done.then(() => {
      exited = true;
      wake.resolve();
      startup.resolve(false);
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const admissionTimer = setTimeout(() => startup.resolve(false), 5000);
    const prepared = await startup.promise;
    clearTimeout(admissionTimer);
    if (!prepared || exited || signal.aborted) {
      signal.removeEventListener('abort', abort);
      await lease.release(false);
      signal.throwIfAborted();
      return null;
    }
    try {
      worker.postMessage({ kind: 'start' });
      started = true;
    } catch (error) {
      signal.removeEventListener('abort', abort);
      await lease.release(false);
      throw error;
    }
    return {
      writesInline: () => inline,
      events: {
        async *[Symbol.asyncIterator]() {
          try {
            while (true) {
              signal.throwIfAborted();
              const delivery = deliveries.shift();
              if (!delivery) {
                if (exited) throw new AgentError('model_stream_worker_failed');
                await wake.promise;
                wake = Promise.withResolvers<void>();
                continue;
              }
              if (delivery.kind === 'local-partials') inline = false;
              if (delivery.kind === 'failure') throw decodeFault(delivery.fault);
              if (delivery.kind === 'end') return;
              if (delivery.kind === 'event') {
                yield delivery.event;
                send({ kind: 'applied', id: delivery.id });
              }
            }
          } finally {
            signal.removeEventListener('abort', abort);
            send({ kind: 'cancel' });
            await lease.release(true);
          }
        },
      },
    };
  };
}
