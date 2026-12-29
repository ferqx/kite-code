import type { Message } from '@kite-ai/client';
import type { NativeRunFact, NativeToolExecution } from './tool-messages-bridge';

/** A persisted prefix is only replaced by a different, later model producing prose in its exact Run. */
export function supersededInterruptedReplies(input: {
  messages: readonly Message[];
  runs: ReadonlyMap<string, NativeRunFact>;
  executions: ReadonlyMap<string, readonly NativeToolExecution[]>;
  storeId: string;
  sessionId: string;
}) {
  const { messages, runs, executions, storeId, sessionId } = input;
  type Reply = { message: Message; source: string; seq: bigint };
  const newest = new Map<string, Reply>();
  const retries = new Map<string, Reply>();
  const prefixes: (Reply & { resumed: boolean })[] = [];
  for (const message of messages) {
    if (
      message.role !== 'assistant' ||
      message.originMessage ||
      message.sessionId !== sessionId ||
      !message.runId ||
      runs.get(message.runId)?.originStoreId !== storeId ||
      message.sourceIds?.length !== 1 ||
      message.compression ||
      message.agentResult ||
      message.agentMessage ||
      message.contentFormat === 'unsupported' ||
      (message.outputBody
        ? !/^[1-9][0-9]*$/.test(message.outputBody.contentBytes)
        : !message.content.trim())
    )
      continue;
    const source = message.sourceIds[0]!;
    if (message.outputBody && message.outputBody.executionId !== source) continue;
    const facts = executions.get(source);
    if (
      facts?.some(
        (fact) =>
          fact.kind !== 'model' ||
          fact.originStoreId !== storeId ||
          fact.sessionId !== sessionId ||
          fact.runId !== message.runId,
      )
    )
      continue;
    const reply = { message, source, seq: BigInt(message.seq) };
    const isPrefix = message.status === 'incomplete' && message.id === `partial_${source}`;
    if (!isPrefix && message.status !== 'complete') continue;
    if (
      isPrefix &&
      facts?.length &&
      facts.every((fact) => ['failed', 'cancelled'].includes(fact.status))
    )
      prefixes.push({
        ...reply,
        resumed: facts.every(
          (fact) =>
            fact.status === 'failed' &&
            fact.result &&
            typeof fact.result === 'object' &&
            !Array.isArray(fact.result) &&
            fact.result.code === 'model_attempt_interrupted',
        ),
      });
    const previousAttempt = facts?.[0]?.modelRetry?.previousExecutionId;
    if (
      previousAttempt &&
      facts?.every((fact) => fact.modelRetry?.previousExecutionId === previousAttempt)
    ) {
      const previous = retries.get(previousAttempt);
      if (!previous || previous.seq < reply.seq) retries.set(previousAttempt, reply);
    }
    const previous = newest.get(message.runId);
    if (!previous || previous.seq < reply.seq) newest.set(message.runId, reply);
  }
  return new Set(
    prefixes.flatMap(({ message, source, seq, resumed }) => {
      const replacement = resumed ? newest.get(message.runId!) : retries.get(source);
      return replacement &&
        replacement.message.runId === message.runId &&
        replacement.source !== source &&
        replacement.seq > seq
        ? [message.id]
        : [];
    }),
  );
}
