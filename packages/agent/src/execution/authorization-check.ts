import {
  boundModelHistory,
  type ModelAdapter,
  ModelAttemptError,
  type ModelRequest,
} from '@kite-ai/ai';
import { semanticDigest } from '../json';
import { bodyReference } from '../model-body';
import { shouldCheckpointModel } from '../model-checkpoint';
import {
  checkpointModelStream,
  type ModelOutputReference,
  ModelOutputWriter,
} from '../model-output';
import type { DispatchInput, Store } from '../storage/port';
import {
  AgentError,
  type ArtifactReference,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
} from '../storage/types';
import { type AuthorizationTimingState, authorizationTimingSnapshot } from './authorization-timing';
import type { ModelResponse } from './index';
import { internalModelFailureCode } from './internal-model-failure';
import { nativeSearchMessages } from './native-web-search';
import type { ExecutionResources } from './resources';

/** One internal Model call. Its owning operation supplies the sealed purpose and persistence. */
export async function runInternalModelCall(options: {
  purpose: 'session_title';
  store: Store;
  resources: ExecutionResources;
  owner: OwnerRef;
  workspaceId: string;
  execution: ExecutionRecord;
  model: ModelAdapter;
  request: ModelRequest;
  input: Json;
  modelMetadata: Json;
  timing?: AuthorizationTimingState;
  signal: AbortSignal;
  dispatchAdmission?(signal: AbortSignal): Promise<never> | undefined;
  checkpoint(): Promise<void>;
  authorize?(): Promise<DispatchInput['authorization']>;
  publish(value: Json, signal: AbortSignal): Promise<ArtifactReference>;
}): Promise<ModelResponse> {
  if (options.purpose !== 'session_title') throw new AgentError('internal_model_binding_changed');
  const { store, execution, owner, signal } = options;
  const persist = store.persistInternalModelPartial.bind(store);
  const finish = store.finishInternalModel.bind(store);
  const base = { expectedStoreId: execution.originStoreId, owner, executionId: execution.id };
  let content = '';
  let reasoning = '';
  let firstOutput: 'content' | 'reasoning' | undefined;
  let usage: Json = {};
  let release: (() => void) | undefined;
  let output: ModelOutputWriter | undefined;
  let dispatched = false;
  const timing = () =>
    options.timing ? { ...authorizationTimingSnapshot(options.timing) } : undefined;
  const preview = () => content.slice(0, 4096);
  const partial = async (modelOutput?: ModelOutputReference) => {
    await persist({
      ...base,
      content: modelOutput ? preview() : content,
      reasoning: modelOutput ? '' : reasoning,
      ...(firstOutput ? { firstOutput } : {}),
      usage,
      ...(modelOutput ? { modelOutput } : {}),
    });
  };
  try {
    await options.checkpoint();
    const prepared = execution;
    if (!options.authorize) throw new AgentError('internal_model_permission_unavailable');
    await options.authorize();
    if (options.timing) options.timing.queueStartedAt = Date.now();
    release = await options.resources.acquireTitleModel(signal);
    if (options.timing) options.timing.queueFinishedAt = Date.now();
    signal.throwIfAborted();
    await options.checkpoint();
    const authorization = await options.authorize();
    const shutdown = options.dispatchAdmission?.(signal);
    if (shutdown) await shutdown;
    signal.throwIfAborted();
    await store.dispatchInternalModel({ ...base, authorization });
    dispatched = true;
    const command = await store.getCommand(execution.originCommandId);
    if (!command) throw new AgentError('internal_model_binding_changed');
    const activateOutput = async () => {
      output = new ModelOutputWriter(
        {
          storeId: execution.originStoreId,
          sessionId: execution.sessionId,
          subjectId: command.subjectId,
          executionId: execution.id,
        },
        (value) => options.publish(value, signal),
        (reference) => partial(reference),
      );
      await output.text('text', content);
      await output.text('reasoning', reasoning);
    };
    const sealedInput = prepared.input as Record<string, Json>;
    const sealedBody = bodyReference(sealedInput.body);
    const { authorizationCheckBindingDigest: _checkBinding, ...inlineRequest } = sealedInput;
    const expectedHash = sealedBody?.reference.hash ?? (await semanticDigest(inlineRequest));
    if ((await semanticDigest(options.request as unknown as Json)) !== expectedHash)
      throw new AgentError('internal_model_binding_changed');
    let finished = false;
    let savedLength = 0;
    let savedAt = Date.now();
    const providerRequest = structuredClone(options.request);
    if (providerRequest.nativeWebSearch !== undefined)
      throw new AgentError('internal_model_binding_changed');
    const neutralRequest = await boundModelHistory(
      {
        ...providerRequest,
        messages: nativeSearchMessages(providerRequest.messages, undefined),
      },
      options.model,
    );
    signal.throwIfAborted();
    if (options.timing) options.timing.providerStartedAt = Date.now();
    const session = { storeId: execution.originStoreId, sessionId: execution.sessionId };
    const stopSource = new AbortController();
    const streamSignal = AbortSignal.any([signal, stopSource.signal]);
    const stream = options.model.stream(neutralRequest, { signal: streamSignal, session });
    for await (const event of checkpointModelStream(
      stream,
      () => output,
      streamSignal,
      stopSource,
    )) {
      if (finished) throw new AgentError('model_event_after_finish');
      if (event.type === 'usage') usage = structuredClone({ ...event.usage });
      signal.throwIfAborted();
      if (event.type === 'usage') {
        await partial(output?.descriptor() ?? undefined);
        continue;
      }
      if (event.type === 'text_delta') {
        if (event.text.length) firstOutput ??= 'content';
        content += event.text;
        if (output) await output.delta('text', event.text);
      } else if (event.type === 'reasoning_delta') {
        if (event.text.length) firstOutput ??= 'reasoning';
        reasoning += event.text;
        if (output) await output.delta('reasoning', event.text);
      } else if (event.type === 'tool_call' || event.type === 'web_search') {
        throw new AgentError('internal_model_output_invalid');
      } else {
        usage = structuredClone({ ...event.usage });
        if (event.reason !== 'stop') throw new AgentError('internal_model_output_invalid');
        finished = true;
        if (event.continuation !== undefined) {
          if (!output) await activateOutput();
          await output!.continuation(event.continuation);
        }
      }
      if (!output && Buffer.byteLength(content) + Buffer.byteLength(reasoning) > 64 * 1024)
        await activateOutput();
      if (
        !output &&
        shouldCheckpointModel(content.length + reasoning.length, savedLength, Date.now() - savedAt)
      ) {
        await partial();
        savedLength = content.length + reasoning.length;
        savedAt = Date.now();
      }
    }
    await output?.flush();
    if (!finished) throw new AgentError('model_response_incomplete');
    signal.throwIfAborted();
    const descriptor = output?.descriptor(true);
    const input = prepared.input as Record<string, Json>;
    const body = bodyReference(input.body);
    if (Buffer.byteLength(content) + Buffer.byteLength(reasoning) > 32768)
      throw new AgentError('session_title_response_too_large');
    await finish({
      ...base,
      status: 'succeeded',
      result: {
        // Naming is bounded to 32KiB. Keep its complete text bound to the result
        // receipt so the final metadata transaction never validates a streamed prefix.
        content,
        reasoning: descriptor ? '' : reasoning,
        ...(firstOutput ? { firstOutput } : {}),
        toolCalls: [],
        usage,
        finishReason: 'stop',
        ...(timing() ? { timing: timing()! } : {}),
        ...(body ? { modelInputBodyHash: body.reference.hash } : {}),
        ...(descriptor ? { modelOutput: descriptor as unknown as Json } : {}),
      },
    });
    return {
      content,
      reasoning,
      toolCalls: [],
      usage,
      executionId: execution.id,
      stepId: execution.stepId,
      finishReason: 'stop',
    };
  } catch (error) {
    if (!signal.aborted) await output?.flush().catch(() => {});
    const settled = await finish({
      ...base,
      status: signal.aborted ? 'cancelled' : 'failed',
      result: {
        code: ModelAttemptError.isInstance(error) ? error.message : internalModelFailureCode(error),
        incomplete: true,
        ...(timing() ? { timing: timing()! } : {}),
        content: output ? preview() : content.slice(0, 64 * 1024),
        reasoning: output ? '' : reasoning.slice(0, 64 * 1024),
        usage,
        ...(firstOutput ? { firstOutput } : {}),
        ...(output?.descriptor() ? { modelOutput: output.descriptor() as unknown as Json } : {}),
        ...(!dispatched ? { dispatchCommitted: false } : {}),
      },
    }).catch(() => undefined);
    if (!settled) {
      const observed = await store.getExecution(execution.id).catch(() => null);
      if (!observed || !['succeeded', 'failed', 'cancelled'].includes(observed.status))
        throw new AgentError('internal_model_stop_unconfirmed');
    }
    throw error;
  } finally {
    release?.();
  }
}
