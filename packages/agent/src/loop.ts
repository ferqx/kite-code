import type { ModelMessage, ModelRequest, ModelTool } from '@kite-ai/ai';
import type { ModelResponse, ToolExecutionResult } from './execution';
import type { ToolResult } from './extensions';
import { canonicalJson } from './json';
import { AgentError, type ToolCall } from './storage/types';

/** A Run-local streak, retained across completion checks and reconstructed on resume. */
export interface ToolFailureStreak {
  signature: string | null;
  count: number;
}
export function recordToolOutcome(
  streak: ToolFailureStreak,
  call: ToolCall,
  result: ToolResult,
  dispatched?: boolean,
): void {
  const details = result.details;
  if (
    result.outcome === 'failed' &&
    dispatched === false &&
    details &&
    typeof details === 'object' &&
    !Array.isArray(details) &&
    [
      'context_refresh_required',
      'capability_refresh_required',
      'input_pending',
      'work_not_selected',
      'work_paused',
    ].includes(String(details.code))
  )
    // A retired decision neither consumes nor resets genuine failure attempts.
    return;
  if (result.outcome !== 'failed') {
    streak.signature = null;
    streak.count = 0;
    return;
  }
  let parameters: string;
  try {
    parameters = canonicalJson(JSON.parse(call.arguments));
  } catch {
    parameters = call.arguments;
  }
  const signature = JSON.stringify([call.name, parameters]);
  streak.count =
    streak.signature === signature ? Math.min(Number.MAX_SAFE_INTEGER, streak.count + 1) : 1;
  streak.signature = signature;
}

export interface LoopContext {
  readonly modelId: string;
  readonly signal: AbortSignal;
  toolFailureStreak?: ToolFailureStreak;
  getMessages(signal: AbortSignal): Promise<ModelMessage[]>;
  getTools(): readonly ModelTool[];
  executeModel(request: ModelRequest, stepId: string, signal: AbortSignal): Promise<ModelResponse>;
  prepareToolCalls?(calls: readonly ToolCall[]): Promise<void>;
  beginToolBatch?(
    calls: readonly ToolCall[],
    signal: AbortSignal,
    cancel: (reason: unknown) => void,
  ): ToolBatch | undefined | Promise<ToolBatch | undefined>;
  executeTool(
    call: ToolCall,
    stepId: string,
    sourceExecutionId: string,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult>;
  restoreToolCall?(call: ToolCall): void | Promise<void>;
  /** A verified durable boundary, consumed once before the ordinary loop proceeds. */
  checkpoint?:
    | { kind: 'model'; stepId: string; request: ModelRequest }
    | {
        kind: 'response';
        response: ModelResponse;
        settledCalls: readonly (ToolExecutionResult & { callId: string })[];
      };
}

interface ToolBatch {
  complete?(callId: string): void | Promise<void>;
  settled(callId: string, result: ToolResult, dispatched?: boolean): void | Promise<void>;
  finish(): void | Promise<void>;
}

export type LoopDecision = Pick<
  ModelResponse,
  'toolCalls' | 'stepId' | 'executionId' | 'finishReason'
>;
export type LoopSteps = Pick<
  LoopContext,
  | 'signal'
  | 'toolFailureStreak'
  | 'prepareToolCalls'
  | 'beginToolBatch'
  | 'executeTool'
  | 'restoreToolCall'
>;
type RestoredResponse = {
  kind: 'response';
  response: LoopDecision;
  settledCalls: readonly (ToolExecutionResult & { callId: string })[];
};

/** A transient loop-owned instruction, tied only to an actual length result. */
export function outputLengthContinuation(executionId: string): ModelMessage {
  return {
    role: 'user',
    content:
      'The preceding Model response reached its output length. Continue the original task from the saved response; do not repeat completed work. This continuation grants no additional permission.',
    sourceIds: [executionId],
  };
}

export async function executeNextLoopModel(
  context: LoopContext,
  continuation?: string,
  signal = context.signal,
) {
  signal.throwIfAborted();
  const request = {
    messages: [
      ...(await context.getMessages(signal)),
      ...(continuation ? [outputLengthContinuation(continuation)] : []),
    ],
    modelId: context.modelId,
    requestId: crypto.randomUUID(),
    tools: context.getTools(),
  };
  signal.throwIfAborted();
  return context.executeModel(request, crypto.randomUUID(), signal);
}

export function defaultLoop(context: LoopContext): Promise<void> {
  const checkpoint = context.checkpoint;
  context.checkpoint = undefined;
  return driveLoop(
    context,
    (continuation) => executeNextLoopModel(context, continuation),
    checkpoint?.kind === 'model'
      ? {
          kind: 'model',
          resume: () => context.executeModel(checkpoint.request, checkpoint.stepId, context.signal),
        }
      : checkpoint,
  );
}

/** The single model/tool loop for root and child Sessions. */
export async function driveLoop(
  context: LoopSteps,
  nextModel: (continuation?: string) => Promise<LoopDecision>,
  checkpoint?: RestoredResponse | { kind: 'model'; resume: () => Promise<LoopDecision> },
): Promise<void> {
  context.toolFailureStreak ??= { signature: null, count: 0 };
  const streak = context.toolFailureStreak;
  let continuation: string | undefined;
  while (true) {
    context.signal.throwIfAborted();
    const initial = checkpoint;
    checkpoint = undefined;
    const response =
      initial?.kind === 'response'
        ? initial.response
        : await (initial?.kind === 'model' ? initial.resume() : nextModel(continuation));
    if (!response.toolCalls.length) {
      if (response.finishReason === 'length') {
        continuation = response.executionId;
        continue;
      }
      return;
    }
    continuation = undefined;
    await context.prepareToolCalls?.(response.toolCalls);
    const batch = new AbortController();
    const abort = () => batch.abort(context.signal.reason);
    context.signal.addEventListener('abort', abort, { once: true });
    if (context.signal.aborted) abort();
    let admission: ToolBatch | undefined;
    let failed = false,
      failure: unknown;
    let outcomes: PromiseSettledResult<void>[] = [];
    const results = new Map<string, ToolExecutionResult>();
    try {
      admission = await context.beginToolBatch?.(response.toolCalls, batch.signal, (reason) =>
        batch.abort(reason),
      );
      // executeTool returns only after the original result and message are durable.
      // Unknown effects stop this batch's successors before the next Model.
      // A rejection is a Core/Store failure whose missing result cannot be fabricated here.
      outcomes = await Promise.allSettled(
        response.toolCalls.map(async (call) => {
          try {
            const settled =
              initial?.kind === 'response'
                ? initial.settledCalls.find((candidate) => candidate.callId === call.id)
                : undefined;
            const outcome =
              settled ??
              (await context.executeTool(
                call,
                response.stepId,
                response.executionId,
                batch.signal,
              ));
            const { result } = outcome;
            results.set(call.id, outcome);
            if (settled) await context.restoreToolCall?.(call);
            if (settled) await admission?.settled(call.id, result, settled.dispatched);
            if (result.outcome === 'outcome_unknown')
              batch.abort(new AgentError('tool_batch_stopped'));
          } catch (error) {
            if (!failed) {
              failed = true;
              failure = error;
              batch.abort(error);
            }
            throw error;
          } finally {
            await admission?.complete?.(call.id);
          }
        }),
      );
    } finally {
      context.signal.removeEventListener('abort', abort);
      await admission?.finish();
    }
    if (failed) {
      const failures = [
        ...new Set(
          outcomes.flatMap((outcome) => (outcome.status === 'rejected' ? [outcome.reason] : [])),
        ),
      ];
      if (failures.length > 1)
        throw new AggregateError(failures, 'tool_batch_failed', { cause: failure });
      throw failure;
    }
    context.signal.throwIfAborted();
    // Physical completion order can differ from the Model's call order. Keep the
    // original failure facts without making a Tool failure a Run stop condition.
    for (const call of response.toolCalls) {
      const outcome = results.get(call.id)!;
      recordToolOutcome(streak, call, outcome.result, outcome.dispatched);
    }
  }
}
