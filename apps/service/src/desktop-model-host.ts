import { type MessagePort, Worker } from 'node:worker_threads';
import type { RuntimeOptions } from '@kite-ai/agent';
import { developmentWorkspaceLoader } from '@kite-ai/agent/platform-runtime';
import { openModelPartialLane, shouldCheckpointModel } from '@kite-ai/agent/sqlite';
import type { Store } from '@kite-ai/agent/storage';
import { AgentError } from '@kite-ai/agent/storage';
import {
  ModelAccessError,
  type ModelAdapter,
  ModelAttemptError,
  ModelContextOverflowError,
  type ModelEvent,
  type ModelRequest,
  ModelRequestFormatError,
  ModelRequestLimitError,
  ModelRequestPreparationError,
} from '@kite-ai/ai';
import {
  createCompatibleModelBinding,
  createSdkModelAdapter,
  type SdkModelPreset,
} from '@kite-ai/ai/sdk';
import { type CompressionSession, modelRequestCompression } from './model-request-compression';
import { providerModelFetch, resolveModelTransport } from './model-transport';

type PortableBinding = {
  identityOnly?: boolean;
  provider: Omit<Parameters<typeof createCompatibleModelBinding>[0], 'fetch'>;
  preset: SdkModelPreset;
  transport: Awaited<ReturnType<typeof resolveModelTransport>>['workerBinding'];
};
type HostBinding = Omit<PortableBinding, 'identityOnly'> & {
  compressionState?: CompressionSession;
};
const bindings = new WeakMap<ModelAdapter, HostBinding>();

export function rememberDesktopModelBinding(model: ModelAdapter, binding: HostBinding) {
  if (process.platform === 'win32' && !process.versions.bun) bindings.set(model, binding);
}

type Fault =
  | { kind: 'preparation'; stage: ModelRequestPreparationError['stage'] }
  | { kind: 'attempt'; args: ConstructorParameters<typeof ModelAttemptError> }
  | { kind: 'access'; status: 401 | 402 | 403 }
  | { kind: 'overflow' | 'too-large' | 'format' | 'failed' };
type Delivery =
  | { kind: 'compression-rejected' }
  | { kind: 'event'; id: number; event: ModelEvent }
  | { kind: 'ready' | 'local-partials' | 'end' }
  | { kind: 'failure'; fault: Fault };

export type DesktopModelWorkerData = {
  kind: 'desktop-model-stream';
  binding: PortableBinding;
  request: ModelRequest;
  session: { storeId: string; sessionId: string };
  lane: MessagePort;
};

function encodeFault(error: unknown): Fault {
  if (ModelRequestFormatError.isInstance(error)) return { kind: 'format' };
  if (ModelRequestPreparationError.isInstance(error))
    return { kind: 'preparation', stage: error.stage };
  if (ModelAttemptError.isInstance(error))
    return {
      kind: 'attempt',
      args: [error.reason, error.detail, error.retrySafety, error.providerMessage],
    };
  if (ModelContextOverflowError.isInstance(error)) return { kind: 'overflow' };
  if (ModelRequestLimitError.isInstance(error)) return { kind: 'too-large' };
  if (error instanceof ModelAccessError)
    return {
      kind: 'access',
      status:
        error.code === 'model_authentication_failed'
          ? 401
          : error.code === 'model_payment_required'
            ? 402
            : 403,
    };
  return { kind: 'failed' };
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
  entry: URL,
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
    let worker: Worker;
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
      worker = new Worker(entry, {
        workerData: data,
        transferList: [lane],
        execArgv: developmentWorkspaceLoader ? ['--import', developmentWorkspaceLoader] : [],
      });
    } catch (error) {
      lane.close();
      throw error;
    }
    const deliveries: Delivery[] = [];
    let wake = Promise.withResolvers<void>();
    let exited = false;
    let inline = true;
    const exit = Promise.withResolvers<void>();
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
    worker.on('error', () => {
      exited = true;
      wake.resolve();
      startup.resolve(false);
    });
    worker.once('exit', () => {
      exited = true;
      wake.resolve();
      exit.resolve();
      startup.resolve(false);
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const admissionTimer = setTimeout(() => startup.resolve(false), 5000);
    const prepared = await startup.promise;
    clearTimeout(admissionTimer);
    if (!prepared || exited || signal.aborted) {
      signal.removeEventListener('abort', abort);
      await worker.terminate();
      signal.throwIfAborted();
      return null;
    }
    try {
      worker.postMessage({ kind: 'start' });
    } catch (error) {
      signal.removeEventListener('abort', abort);
      await worker.terminate();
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
            const timer = setTimeout(() => {
              void worker.terminate();
            }, 2000);
            try {
              await exit.promise;
            } finally {
              clearTimeout(timer);
            }
          }
        },
      },
    };
  };
}

export async function streamDesktopModel(port: MessagePort, data: DesktopModelWorkerData) {
  const { binding, request, lane, session } = data;
  const controller = new AbortController();
  const signal = controller.signal;
  const pending = new Map<number, number>();
  let inFlightBytes = 0;
  let wake = Promise.withResolvers<void>();
  let seq = 0;
  let transport: Awaited<ReturnType<typeof resolveModelTransport>> | undefined;
  let laneOpen = true;
  let awaitingPartial: ReturnType<typeof Promise.withResolvers<boolean>> | undefined;
  const start = Promise.withResolvers<void>();
  port.on(
    'message',
    (message: { kind: 'cancel' } | { kind: 'start' } | { kind: 'applied'; id: number }) => {
      if (message.kind === 'start') start.resolve();
      else if (message.kind === 'cancel') {
        controller.abort();
        start.resolve();
      } else {
        inFlightBytes -= pending.get(message.id) ?? 0;
        pending.delete(message.id);
      }
      wake.resolve();
    },
  );
  lane.on('message', (result: { error?: unknown }) => awaitingPartial?.resolve(!result.error));
  lane.once('close', () => {
    laneOpen = false;
    awaitingPartial?.resolve(false);
  });
  signal.addEventListener('abort', () => awaitingPartial?.resolve(false), { once: true });
  let content = '',
    reasoning = '',
    lastSavedAt = 0,
    savedLength = 0;
  let callBytes = 0;
  let firstOutput: 'content' | 'reasoning' | 'tool_calls' | undefined;
  let inline = true;
  const checkpoint = async () => {
    signal.throwIfAborted();
    if (!laneOpen) return false;
    awaitingPartial = Promise.withResolvers<boolean>();
    lane.postMessage({ content, reasoning, firstOutput });
    const saved = await awaitingPartial.promise;
    awaitingPartial = undefined;
    signal.throwIfAborted();
    return saved;
  };
  const useLocalPartials = () => {
    inline = false;
    laneOpen = false;
    lane.close();
    port.postMessage({ kind: 'local-partials' } satisfies Delivery);
  };
  try {
    const { provider, preset } = binding;
    transport = await resolveModelTransport({
      networkPolicy: binding.transport.networkPolicy,
      env: binding.transport.environment,
      systemProxy: async () => binding.transport.proxy,
    });
    const model = createSdkModelAdapter({
      models: new Map([
        [
          request.modelId,
          createCompatibleModelBinding({
            ...provider,
            fetch: modelRequestCompression(
              {
                provider: provider.name!,
                protocol: provider.protocol!,
                baseURL: provider.baseURL,
              },
              providerModelFetch(provider.baseURL, session.sessionId, transport.fetch),
              {
                get identityOnly() {
                  return binding.identityOnly === true;
                },
                rejectCompression() {
                  binding.identityOnly = true;
                  port.postMessage({ kind: 'compression-rejected' } satisfies Delivery);
                },
              },
            ),
          }),
        ],
      ]),
      presets: new Map([[request.modelId, preset]]),
    });
    port.postMessage({ kind: 'ready' } satisfies Delivery);
    await start.promise;
    signal.throwIfAborted();
    let finished = false;
    for await (const event of model.stream(request, { signal, session })) {
      signal.throwIfAborted();
      if (inline && !finished) {
        const firstText = event.type === 'text_delta' && !!event.text && !content;
        if (event.type === 'text_delta') {
          content += event.text;
          if (event.text) firstOutput ??= 'content';
        } else if (event.type === 'reasoning_delta') {
          reasoning += event.text;
          if (event.text) firstOutput ??= 'reasoning';
        } else if (event.type === 'tool_call') {
          callBytes += Buffer.byteLength(event.arguments);
          firstOutput ??= 'tool_calls';
        }
        const length = content.length + reasoning.length;
        if (Buffer.byteLength(content) + Buffer.byteLength(reasoning) + callBytes > 64 * 1024) {
          useLocalPartials();
        } else if (
          shouldCheckpointModel(length, savedLength, Date.now() - lastSavedAt, firstText) ||
          (event.type === 'finish' && length > savedLength)
        ) {
          if (!(await checkpoint())) useLocalPartials();
          else {
            savedLength = length;
            lastSavedAt = Date.now();
          }
        }
      }
      finished ||= event.type === 'finish';
      const bytes = Buffer.byteLength(JSON.stringify(event));
      const id = ++seq;
      pending.set(id, bytes);
      inFlightBytes += bytes;
      port.postMessage({ kind: 'event', id, event } satisfies Delivery);
      while (pending.size >= 256 || inFlightBytes >= 512 * 1024) {
        signal.throwIfAborted();
        await wake.promise;
        wake = Promise.withResolvers<void>();
      }
    }
    port.postMessage({ kind: 'end' } satisfies Delivery);
  } catch (error) {
    if (inline && !signal.aborted && content.length + reasoning.length > savedLength)
      await checkpoint().catch(() => {});
    port.postMessage({ kind: 'failure', fault: encodeFault(error) } satisfies Delivery);
  } finally {
    try {
      await transport?.close();
    } finally {
      lane.close();
      port.close();
    }
  }
}
