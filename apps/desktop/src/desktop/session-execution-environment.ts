import type { NativeToolMessageFact } from '../tool-messages-bridge';

type Environment = NonNullable<NativeToolMessageFact['shellExecutionEnvironment']>;
type Message = { id: string; sessionId: string; originMessage?: unknown };

/** Use transcript order of the original start, not the order that background polls finish. */
export function latestSessionShellEnvironmentFact(
  sessionId: string,
  messages: readonly Message[],
  facts: readonly NativeToolMessageFact[],
  executionRootEpoch?: string,
): NativeToolMessageFact | undefined {
  const scopedIds = new Set(
    messages
      .filter((message) => message.sessionId === sessionId && !message.originMessage)
      .map((message) => message.id),
  );
  const byMessage = new Map(
    facts
      .filter(
        (fact) =>
          scopedIds.has(fact.messageId) &&
          (executionRootEpoch === undefined ||
            (fact.executionRootEpoch ?? '0') === executionRootEpoch),
      )
      .map((fact) => [fact.messageId, fact]),
  );
  const byStarter = new Map<string, NativeToolMessageFact>();
  for (const message of messages) {
    const fact = byMessage.get(message.id);
    if (!fact) continue;
    const starter = fact.shellSession?.starterExecutionId ?? fact.executionId;
    if (fact.shellExecutionEnvironmentReset || fact.shellExecutionEnvironment)
      byStarter.set(starter, fact);
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const fact = byMessage.get(messages[i]!.id);
    if (!fact) continue;
    if (
      fact.worktreeSummary?.action === 'use' ||
      fact.worktreeSummary?.action === 'exit' ||
      fact.worktreeSummary?.entered
    )
      return;
    if (byStarter.has(fact.executionId)) return byStarter.get(fact.executionId);
  }
  return;
}

export function sessionShellEnvironment(
  sessionId: string,
  messages: readonly Message[],
  facts: readonly NativeToolMessageFact[],
  executionRootEpoch?: string,
): Environment | undefined {
  const fact = latestSessionShellEnvironmentFact(sessionId, messages, facts, executionRootEpoch);
  const environment = fact?.shellExecutionEnvironment;
  return !fact?.shellExecutionEnvironmentReset && environment?.branch !== undefined
    ? environment
    : undefined;
}
