import { driveLoop, type LoopDecision, type LoopSteps } from '../../loop';
import { workerChannel } from '../../platform/process/worker-channel';
import type { LoopCommand, LoopEffect, LoopEvent, LoopFault } from '../../run-loop-events';
import { AgentError } from '../types';
import { createRunFileEffectReceiver, type RunFileEffectRequest } from './run-file-effects';

const send = (event: LoopEvent) => workerChannel.postMessage(event);
const references = new WeakMap<Error, number>();
const fromWire = (fault: LoopFault): Error => {
  if ('reference' in fault) {
    const error = new Error('agent_host_effect_failed');
    references.set(error, fault.reference);
    return error;
  }
  return fault.code ? new AgentError(fault.code, fault.message) : new Error(fault.message);
};
function toWire(error: unknown): LoopFault {
  if (error instanceof Error) {
    const reference = references.get(error);
    if (reference !== undefined) return { reference };
    if (error instanceof AggregateError)
      return {
        message: error.message,
        errors: error.errors.map(toWire),
        ...(error.cause === undefined ? {} : { cause: toWire(error.cause) }),
      };
    if (error instanceof AgentError) return { message: error.message, code: error.code };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

const pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
let sequence = 0;
function effect<Result>(request: LoopEffect): Promise<Result> {
  const id = ++sequence;
  const response = Promise.withResolvers<unknown>();
  pending.set(id, response);
  send({ kind: 'effect', id, effect: request });
  return response.promise as Promise<Result>;
}

let controller: AbortController | undefined;
let batch: { id: number; cancel: (reason: unknown) => void } | undefined;
let batchSequence = 0;
async function run(command: Extract<LoopCommand, { kind: 'run' }>) {
  const active = new AbortController();
  controller = active;
  const checkpoint = command.checkpoint;
  const context: LoopSteps = {
    signal: active.signal,
    toolFailureStreak: command.streak,
    prepareToolCalls: () => effect({ kind: 'prepare' }),
    restoreToolCall: (call) => effect({ kind: 'restore', callId: call.id }),
    async beginToolBatch(_calls, signal, cancel) {
      const current = { id: ++batchSequence, cancel };
      batch = current;
      await effect({
        kind: 'begin',
        batch: current.id,
      });
      const cancelled = () =>
        send({ kind: 'cancel-batch', batch: current.id, reason: toWire(signal.reason) });
      signal.addEventListener('abort', cancelled, { once: true });
      if (signal.aborted) cancelled();
      return {
        complete(callId) {
          return effect<void>({ kind: 'complete', callId, batch: current.id });
        },
        settled(callId) {
          return effect({ kind: 'settled', callId, batch: current.id });
        },
        async finish() {
          signal.removeEventListener('abort', cancelled);
          batch = undefined;
          await effect({ kind: 'finish', batch: current.id });
        },
      };
    },
    executeTool: (call) => effect({ kind: 'tool', callId: call.id, batch: batch!.id }),
  };
  const model = (options: { continuation?: string; resume?: true }) =>
    effect<LoopDecision>({ kind: 'model', streak: context.toolFailureStreak, ...options });
  try {
    await driveLoop(
      context,
      (continuation) => model({ continuation }),
      checkpoint?.kind === 'model'
        ? { kind: 'model', resume: () => model({ resume: true }) }
        : checkpoint,
    );
    send({ kind: 'done', streak: context.toolFailureStreak });
  } catch (error) {
    send({ kind: 'done', streak: context.toolFailureStreak, failure: toWire(error) });
  } finally {
    controller = undefined;
    batch = undefined;
  }
}

const files = createRunFileEffectReceiver((reply, transfer) =>
  workerChannel.postMessage(reply, transfer),
);
workerChannel.receive<LoopCommand | RunFileEffectRequest>(({ data }) => {
  switch (data.kind) {
    case 'file-effect':
    case 'cancel-file-effect':
      files(data);
      break;
    case 'run':
      if (!controller) void run(data);
      break;
    case 'result': {
      const response = pending.get(data.id);
      pending.delete(data.id);
      if (data.failure) response?.reject(fromWire(data.failure));
      else response?.resolve(data.value);
      break;
    }
    case 'stop':
      controller?.abort(fromWire(data.reason));
      break;
    case 'cancel-batch':
      if (batch?.id === data.batch) batch.cancel(fromWire(data.reason));
      break;
  }
});
