import type { ToolExecutionResult } from './execution';
import { executeNextLoopModel, type LoopContext, type LoopDecision } from './loop';
import { createOwnedWorker } from './platform/process/owned-worker';
import { markMissingPublishedImage } from './published-blob-missing';
import type { RunFileEffect, RunFileEffectResult } from './run-file-effects';
import type { LoopCommand, LoopEffect, LoopEvent, LoopFault } from './run-loop-events';
import { AgentError, type ToolCall } from './storage/types';
import { deserializeStorageError } from './storage/worker/error';
import type { RunFileEffectReply, RunFileEffectRequest } from './storage/worker/run-file-effects';

export function agentLoopThreadAsset() {
  return new URL(
    import.meta.url.endsWith('.ts')
      ? './storage/worker/agent-loop.ts'
      : './storage/worker/agent-loop.js',
    import.meta.url,
  );
}

export function toolDecision({ result, dispatched }: ToolExecutionResult): ToolExecutionResult {
  const details = result.details;
  const code =
    details &&
    typeof details === 'object' &&
    !Array.isArray(details) &&
    typeof details.code === 'string'
      ? details.code
      : undefined;
  return {
    result: { outcome: result.outcome, content: '', ...(code ? { details: { code } } : {}) },
    dispatched,
  };
}

/** The Run's private thread owns its loop and admitted physical file work. */
export function openAgentLoopThread(identity: { sessionId: string; runId: string }) {
  return createThread(identity);
}

/** File-only workers have no Run identity and cannot start an execution loop. */
export function openRunFileWorker() {
  const thread = createThread();
  return {
    fileWork: thread.fileWork,
    close: thread.close,
    get healthy() {
      return thread.healthy;
    },
  };
}

function createThread(identity?: { sessionId: string; runId: string }) {
  const owner = createOwnedWorker(agentLoopThreadAsset());
  const worker = owner.worker;
  let active = false;
  let closed = false;
  let fault: Error | undefined;
  let failActiveRun: (() => void) | undefined;
  let fileCleanupFailure: Error | undefined;
  let fileSequence = 0;
  const fileEffects = new Map<
    number,
    { settle: (reply?: RunFileEffectReply) => void; done: Promise<unknown> }
  >();
  const lost = (code: string) => {
    fault ??= new AgentError(code);
    if (fileEffects.size) fileCleanupFailure ??= new AgentError('run_file_effect_unconfirmed');
    for (const pending of fileEffects.values()) pending.settle();
    failActiveRun?.();
  };
  worker.addEventListener('error', () => lost('agent_loop_thread_failed'));
  worker.addEventListener('close', () => lost('agent_loop_thread_closed'));
  worker.addEventListener('message', (event) => {
    const { data } = event as MessageEvent<LoopEvent | RunFileEffectReply>;
    if (data.kind === 'file-effect-result') fileEffects.get(data.id)?.settle(data);
  });

  async function fileWork<T extends RunFileEffect>(
    work: T,
    signal?: AbortSignal,
  ): Promise<RunFileEffectResult<T>> {
    signal?.throwIfAborted();
    if (closed || fault) throw fault ?? new AgentError('agent_loop_thread_unavailable');
    const id = ++fileSequence;
    const done = Promise.withResolvers<unknown>();
    const abort = () => {
      try {
        worker.postMessage({ kind: 'cancel-file-effect', id } satisfies RunFileEffectRequest);
      } catch {
        lost('agent_loop_thread_failed');
      }
    };
    fileEffects.set(id, {
      done: done.promise,
      settle(reply) {
        fileEffects.delete(id);
        signal?.removeEventListener('abort', abort);
        if (!reply) {
          done.reject(fileCleanupFailure ?? fault);
        } else if ('failure' in reply) {
          const error = deserializeStorageError(reply.failure);
          if (reply.missingHash) markMissingPublishedImage(error, reply.missingHash);
          if (reply.cleanupUnconfirmed) fileCleanupFailure ??= error;
          done.reject(signal?.aborted && !reply.cleanupUnconfirmed ? signal.reason : error);
        } else if (signal?.aborted) {
          done.reject(signal.reason);
        } else {
          done.resolve(reply.value);
        }
      },
    });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      worker.postMessage({ kind: 'file-effect', id, work } satisfies RunFileEffectRequest);
      if (signal?.aborted) abort();
    } catch (error) {
      // A synchronous post failure cannot admit this operation to the worker.
      fileEffects.delete(id);
      signal?.removeEventListener('abort', abort);
      throw error;
    }
    return done.promise as Promise<RunFileEffectResult<T>>;
  }

  return {
    fileWork,
    get healthy() {
      return !closed && !fault && !fileCleanupFailure;
    },
    async run(context: LoopContext) {
      if (!identity) throw new AgentError('agent_loop_thread_unavailable');
      if (fault || closed || active) throw fault ?? new AgentError('agent_loop_thread_unavailable');
      context.signal.throwIfAborted();
      active = true;
      const done = Promise.withResolvers<void>();
      const workerFailure = new AbortController();
      const signal = AbortSignal.any([context.signal, workerFailure.signal]);
      const pending = new Set<Promise<void>>();
      const references = new Map<number, unknown>();
      let sequence = 0;
      type HostBatch = {
        id: number;
        controller: AbortController;
        admission?: Awaited<ReturnType<NonNullable<LoopContext['beginToolBatch']>>>;
      };
      let batch: HostBatch | undefined;
      const toWire = (error: unknown): LoopFault => {
        const reference = ++sequence;
        references.set(reference, error);
        return { reference };
      };
      const fromWire = (value: LoopFault): unknown => {
        if ('reference' in value) return references.get(value.reference);
        if (value.errors)
          return new AggregateError(value.errors.map(fromWire), value.message, {
            cause: value.cause && fromWire(value.cause),
          });
        return value.code ? new AgentError(value.code, value.message) : new Error(value.message);
      };
      const failed = () => {
        fault ??= new AgentError('agent_loop_thread_failed');
        workerFailure.abort(fault);
        batch?.controller.abort(fault);
        // A prior batch-local cancellation may already own the abort reason.
        // No further completion notifications can arrive from a dead Worker.
        if (batch?.admission?.complete)
          for (const call of decision?.toolCalls ?? []) void batch.admission.complete(call.id);
        done.reject(fault);
      };
      failActiveRun = failed;
      const send = (event: LoopCommand) => {
        if (fault) return;
        try {
          worker.postMessage(event);
        } catch {
          lost('agent_loop_thread_failed');
        }
      };
      const stop = () => {
        batch?.controller.abort(context.signal.reason);
        send({ kind: 'stop', reason: toWire(context.signal.reason) });
      };
      const checkpoint = context.checkpoint;
      let plan = checkpoint?.kind === 'model' ? checkpoint : undefined;
      let decision: LoopDecision | undefined =
        checkpoint?.kind === 'response' ? checkpoint.response : undefined;
      let restored = checkpoint?.kind === 'response' ? checkpoint.settledCalls : undefined;
      const currentDecision = () => {
        if (!decision) throw new AgentError('agent_loop_decision_missing');
        return decision;
      };
      const call = (id: string): ToolCall => {
        const original = currentDecision().toolCalls.find((item) => item.id === id);
        if (!original) throw new AgentError('agent_loop_call_changed');
        return original;
      };
      const findBatch = (id: number) => {
        if (batch?.id !== id) throw new AgentError('agent_loop_batch_changed');
        return batch;
      };
      const apply = async (event: LoopEffect): Promise<unknown> => {
        workerFailure.signal.throwIfAborted();
        switch (event.kind) {
          case 'model': {
            if (batch || (event.resume && !plan)) throw new AgentError('agent_loop_model_changed');
            if (event.streak) {
              context.toolFailureStreak ??= { signature: null, count: 0 };
              Object.assign(context.toolFailureStreak, event.streak);
            }
            const saved = event.resume ? plan : undefined;
            plan = undefined;
            restored = undefined;
            const response = saved
              ? await context.executeModel(saved.request, saved.stepId, signal)
              : await executeNextLoopModel(context, event.continuation, signal);
            decision = {
              executionId: response.executionId,
              stepId: response.stepId,
              toolCalls: response.toolCalls,
              finishReason: response.finishReason,
            };
            return decision;
          }
          case 'prepare':
            return context.prepareToolCalls?.(currentDecision().toolCalls);
          case 'restore':
            return context.restoreToolCall?.(call(event.callId));
          case 'begin': {
            if (batch) throw new AgentError('agent_loop_batch_changed');
            const controller = new AbortController();
            const current: HostBatch = { id: event.batch, controller };
            batch = current;
            if (context.signal.aborted) controller.abort(context.signal.reason);
            try {
              current.admission = await context.beginToolBatch?.(
                currentDecision().toolCalls,
                controller.signal,
                (reason) => {
                  controller.abort(reason);
                  send({ kind: 'cancel-batch', batch: current.id, reason: toWire(reason) });
                },
              );
            } catch (error) {
              batch = undefined;
              throw error;
            }
            return;
          }
          case 'tool':
            return toolDecision(
              await context.executeTool(
                call(event.callId),
                currentDecision().stepId,
                currentDecision().executionId,
                findBatch(event.batch).controller.signal,
              ),
            );
          case 'settled': {
            const current = findBatch(event.batch);
            const outcome = restored?.find(({ callId }) => callId === event.callId);
            if (!outcome) throw new AgentError('agent_loop_call_changed');
            return current.admission?.settled(outcome.callId, outcome.result, outcome.dispatched);
          }
          case 'complete':
            return findBatch(event.batch).admission?.complete?.(event.callId);
          case 'finish': {
            const current = findBatch(event.batch);
            batch = undefined;
            await current.admission?.finish();
            restored = undefined;
            return;
          }
        }
      };
      const receive = (event: Event) => {
        const { data } = event as MessageEvent<LoopEvent>;
        switch (data.kind) {
          case 'effect': {
            const effect = apply(data.effect).then(
              (value) => send({ kind: 'result', id: data.id, value }),
              (error) => send({ kind: 'result', id: data.id, failure: toWire(error) }),
            );
            pending.add(effect);
            void effect.finally(() => pending.delete(effect));
            break;
          }
          case 'cancel-batch':
            if (batch?.id === data.batch) batch.controller.abort(fromWire(data.reason));
            break;
          case 'done':
            if (data.streak) {
              if (context.toolFailureStreak) Object.assign(context.toolFailureStreak, data.streak);
              else context.toolFailureStreak = data.streak;
            }
            if (data.failure) done.reject(fromWire(data.failure));
            else done.resolve();
            break;
        }
      };
      worker.addEventListener('message', receive);
      context.signal.addEventListener('abort', stop, { once: true });
      context.checkpoint = undefined;
      try {
        send({
          kind: 'run',
          ...identity,
          streak: context.toolFailureStreak,
          checkpoint:
            checkpoint?.kind === 'model'
              ? { kind: 'model' }
              : checkpoint?.kind === 'response'
                ? {
                    kind: 'response',
                    response: {
                      executionId: checkpoint.response.executionId,
                      stepId: checkpoint.response.stepId,
                      toolCalls: checkpoint.response.toolCalls,
                      finishReason: checkpoint.response.finishReason,
                    },
                    settledCalls: checkpoint.settledCalls.map((call) => ({
                      callId: call.callId,
                      ...toolDecision(call),
                    })),
                  }
                : undefined,
        });
        await done.promise;
      } finally {
        context.signal.removeEventListener('abort', stop);
        worker.removeEventListener('message', receive);
        failActiveRun = undefined;
        // A thread exit cannot make in-flight host effects safe to replay or forget.
        await Promise.allSettled(pending);
        try {
          await batch?.admission?.finish();
        } finally {
          active = false;
        }
      }
    },
    async close() {
      closed = true;
      await Promise.allSettled([...fileEffects.values()].map(({ done }) => done));
      await owner.terminate();
      if (fileCleanupFailure) throw fileCleanupFailure;
    },
  };
}
