import type { MessagePort } from 'node:worker_threads';
import { shouldCheckpointModel } from '@kite-ai/agent/storage';
import {
  ModelAccessError,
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
import type { ModelAttempt, ModelRelease } from './desktop-model-pool';
import { modelRequestCompression } from './model-request-compression';
import { providerModelFetch, resolveModelTransport } from './model-transport';

export type PortableBinding = {
  identityOnly?: boolean;
  provider: Omit<Parameters<typeof createCompatibleModelBinding>[0], 'fetch'>;
  preset: SdkModelPreset;
  transport: Awaited<ReturnType<typeof resolveModelTransport>>['workerBinding'];
};
export type Fault =
  | { kind: 'preparation'; stage: ModelRequestPreparationError['stage'] }
  | { kind: 'attempt'; args: ConstructorParameters<typeof ModelAttemptError> }
  | { kind: 'access'; status: 401 | 402 | 403 }
  | { kind: 'overflow' | 'too-large' | 'format' | 'failed' };
export type Delivery =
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

// Count only the appended text. A surrogate pair can span two provider
// deltas, in which case the two replacement characters (6 bytes) become 4.
export function appendedUtf8Bytes(prefix: string, delta: string) {
  const first = delta.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) {
    const last = prefix.charCodeAt(prefix.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) return Buffer.byteLength(delta) - 2;
  }
  return Buffer.byteLength(delta);
}

export function serveDesktopModelPool(parent: MessagePort) {
  parent.on('message', ({ id, port, data }: ModelAttempt) => {
    const settled = (clean: boolean) => parent.postMessage({ id, clean } satisfies ModelRelease);
    void streamDesktopModel(port, data).then(
      () => settled(true),
      () => settled(false),
    );
  });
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
  const cancel = () => {
    controller.abort();
    start.resolve();
    wake.resolve();
  };
  port.once('close', cancel);
  port.on(
    'message',
    (message: { kind: 'cancel' } | { kind: 'start' } | { kind: 'applied'; id: number }) => {
      if (message.kind === 'start') start.resolve();
      else if (message.kind === 'cancel') cancel();
      else {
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
  let inlineBytes = 0;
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
    content = '';
    reasoning = '';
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
          inlineBytes += appendedUtf8Bytes(content, event.text);
          content += event.text;
          if (event.text) firstOutput ??= 'content';
        } else if (event.type === 'reasoning_delta') {
          inlineBytes += appendedUtf8Bytes(reasoning, event.text);
          reasoning += event.text;
          if (event.text) firstOutput ??= 'reasoning';
        } else if (event.type === 'tool_call') {
          inlineBytes += Buffer.byteLength(event.arguments);
          firstOutput ??= 'tool_calls';
        }
        const length = content.length + reasoning.length;
        if (inlineBytes > 64 * 1024) {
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
      port.off('close', cancel);
      lane.close();
      port.close();
    }
  }
}
