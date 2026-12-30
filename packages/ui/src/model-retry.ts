import type { Execution, Message } from '@kite-ai/client';

type ModelFact = Pick<
  Execution,
  | 'id'
  | 'kind'
  | 'status'
  | 'originStoreId'
  | 'sessionId'
  | 'runId'
  | 'rootWorkCommandId'
  | 'rootWorkSeq'
> &
  Partial<Pick<Execution, 'result'>> & {
    modelRetry?: Partial<Pick<NonNullable<Execution['modelRetry']>, 'reason'>> &
      Omit<NonNullable<Execution['modelRetry']>, 'reason'>;
  };

/** Display consumers only join adjacent, verified Model attempts of the same work. */
export function modelRetryLink(execution: ModelFact | undefined, previous: ModelFact | undefined) {
  const retry = execution?.modelRetry;
  if (
    execution?.kind !== 'model' ||
    !retry ||
    !Number.isSafeInteger(retry.attempt) ||
    retry.attempt < 2 ||
    (retry.maxAttempts !== null &&
      (!Number.isSafeInteger(retry.maxAttempts) || retry.maxAttempts < retry.attempt)) ||
    previous?.kind !== 'model' ||
    previous.status !== 'failed' ||
    previous.id !== retry.previousExecutionId ||
    previous.id === execution.id ||
    !execution.originStoreId ||
    !execution.runId ||
    !execution.rootWorkCommandId ||
    execution.rootWorkSeq === undefined ||
    previous.originStoreId !== execution.originStoreId ||
    previous.sessionId !== execution.sessionId ||
    previous.runId !== execution.runId ||
    previous.rootWorkCommandId !== execution.rootWorkCommandId ||
    previous.rootWorkSeq !== execution.rootWorkSeq ||
    !previous.result ||
    typeof previous.result !== 'object' ||
    Array.isArray(previous.result) ||
    (retry.reason === undefined
      ? previous.result.code !== 'model_attempt_interrupted' || previous.result.incomplete !== true
      : previous.result.code !== `MODEL_ATTEMPT_RETRYABLE_FAILURE:${retry.reason}`) ||
    (previous.modelRetry?.attempt ?? 1) !== retry.attempt - 1
  )
    return;
  return retry;
}

export function supersededInterruptedReplies(input: {
  messages: readonly Message[];
  executions: ReadonlyMap<string, readonly ModelFact[]>;
  storeId: string;
  sessionId: string;
  runs: ReadonlyMap<string, Pick<Execution, 'originStoreId' | 'sessionId'>>;
  /** A completed Desktop turn can keep the interrupted text in its expandable activity. */
  activityFinals?: ReadonlyMap<string, { runId: string }>;
}) {
  const { messages, executions, storeId, sessionId, runs } = input;
  const sources = new Map<string, Message>();
  const hidden = new Set<string>();
  const children = new Map<string, number>();
  for (const facts of executions.values()) {
    for (const fact of facts) {
      const previous = fact.modelRetry?.previousExecutionId;
      if (previous) children.set(previous, (children.get(previous) ?? 0) + 1);
    }
  }
  const one = (id: string) => {
    const facts = executions.get(id);
    return facts?.length === 1 ? facts[0] : undefined;
  };
  // A retry can produce a Tool step instead of text. Its receipt and the verified
  // final reply must both be present before moving the original into activity.
  function completedStep(index: number, retry: ModelFact) {
    const step = messages[index]!;
    if (
      !input.activityFinals ||
      !retry.modelRetry ||
      !step.toolCalls?.length ||
      step.status !== 'complete'
    )
      return false;
    const pending = new Set(step.toolCalls.map((call) => call.id));
    if (pending.size !== step.toolCalls.length) return false;
    for (let i = index + 1; i < messages.length; i++) {
      const row = messages[i]!;
      if (
        row.runId !== step.runId ||
        row.originMessage ||
        row.sessionId !== sessionId ||
        row.sourceIds?.length !== 1 ||
        row.status !== 'complete' ||
        BigInt(row.seq) !== BigInt(step.seq) + BigInt(i - index)
      )
        return false;
      const execution = one(row.sourceIds[0]!);
      if (
        !execution ||
        execution.runId !== step.runId ||
        execution.originStoreId !== storeId ||
        execution.sessionId !== sessionId ||
        execution.status !== 'succeeded'
      )
        return false;
      if (!pending.size)
        return (
          execution.kind === 'model' &&
          execution.rootWorkCommandId === retry.rootWorkCommandId &&
          execution.rootWorkSeq === retry.rootWorkSeq &&
          input.activityFinals.get(row.id)?.runId === step.runId &&
          (row.outputBody ? row.outputBody.contentBytes !== '0' : !!row.content.trim())
        );
      if (
        row.role !== 'tool' ||
        execution.kind !== 'tool' ||
        !row.toolCallId ||
        !pending.delete(row.toolCallId)
      )
        return false;
    }
    return false;
  }
  for (const [index, message] of messages.entries()) {
    if (
      message.role !== 'assistant' ||
      message.originMessage ||
      message.sessionId !== sessionId ||
      !message.runId ||
      runs.get(message.runId)?.originStoreId !== storeId ||
      runs.get(message.runId)?.sessionId !== sessionId ||
      message.sourceIds?.length !== 1 ||
      message.compression ||
      message.agentResult ||
      message.agentMessage ||
      message.contentFormat === 'unsupported'
    )
      continue;
    const source = message.sourceIds[0]!;
    const model = one(source);
    if (
      model?.kind !== 'model' ||
      model.originStoreId !== storeId ||
      model.sessionId !== sessionId ||
      model.runId !== message.runId ||
      (message.toolCalls?.length || message.outputBody?.toolCallCount
        ? !completedStep(index, model)
        : message.outputBody
          ? !/^[1-9][0-9]*$/.test(message.outputBody.contentBytes)
          : !message.content.trim()) ||
      (message.outputBody && message.outputBody.executionId !== source) ||
      (message.status === 'incomplete'
        ? message.id !== `partial_${source}` ||
          !['running', 'dispatching', 'failed'].includes(model.status)
        : model.status !== 'succeeded')
    )
      continue;
    sources.set(source, message);
  }
  // A failed attempt may have produced no visible text. Only its actual retry edge
  // can carry the replacement through to an earlier prefix.
  const visited = new Set<string>();
  for (const [source, reply] of sources) {
    let current = one(source);
    while (current?.modelRetry) {
      const id = current.modelRetry.previousExecutionId;
      const previous = one(id);
      if (visited.has(id) || children.get(id) !== 1 || !modelRetryLink(current, previous)) break;
      const prefix = sources.get(id);
      if (prefix && BigInt(prefix.seq) >= BigInt(reply.seq)) break;
      visited.add(id);
      if (prefix?.status === 'incomplete') hidden.add(prefix.id);
      current = previous;
    }
  }
  return hidden;
}
