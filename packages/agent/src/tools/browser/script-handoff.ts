import type { Json } from '../../extensions';
import type { AgentRuntime } from '../../runtime';
import type { AgentRuntime as AgentRuntimeCore } from '../../runtime/core';

type Runtime = Pick<AgentRuntime, 'getCommand' | 'getExecution'> &
  Partial<
    Pick<AgentRuntime, 'getSession' | 'listMessages'> &
      Pick<AgentRuntimeCore, 'readResumeModelSource'>
  >;

const record = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

// Only a direct user command that was applied *after* the handoff and was
// visible to this exact model decision may lift the hold. Job results, model
// output, later queued instructions and child-agent messages cannot do so.
export async function continuationSequence(
  host: Runtime | undefined,
  sessionId: string,
  executionId: string,
  afterSeq: string,
  signal = new AbortController().signal,
): Promise<bigint> {
  if (!host?.listMessages || !host.getSession) return 0n;
  signal.throwIfAborted();
  const tool = await host.getExecution(executionId);
  const decision = record(tool?.decisionSource);
  if (
    !tool?.runId ||
    tool.sessionId !== sessionId ||
    tool.definitionId !== 'browser.execute' ||
    decision?.kind !== 'model_decision' ||
    typeof decision.modelExecutionId !== 'string'
  )
    return 0n;
  const model = await host.getExecution(decision.modelExecutionId);
  const indexedSource = record(model?.decisionSource);
  if (
    model?.kind !== 'model' ||
    model.status !== 'succeeded' ||
    model.runId !== tool.runId ||
    model.sessionId !== sessionId ||
    model.originStoreId !== tool.originStoreId ||
    model.originCommandId !== tool.originCommandId ||
    indexedSource?.kind !== 'model_request' ||
    !Array.isArray(indexedSource.sourceIds)
  )
    return 0n;
  const session = await host.getSession(sessionId);
  if (!session || session.parentSessionId !== null || session.rootSessionId !== sessionId)
    return 0n;
  // Compact production model provenance retains the source index but moves
  // the full continuation/high-water boundary to its immutable source body.
  // Reopen that exact sealed artifact through the existing authenticated
  // Runtime reader; never infer visibility from the latest Session state.
  const origin = await host.getCommand(tool.originCommandId);
  if (
    !origin ||
    origin.sessionId !== sessionId ||
    origin.originStoreId !== tool.originStoreId ||
    origin.status !== 'applied' ||
    origin.cancelRequestedAt !== null
  )
    return 0n;
  let source = indexedSource;
  if (indexedSource.sourceBody !== undefined) {
    if (!host.readResumeModelSource) return 0n;
    source = await host.readResumeModelSource(model, origin.subjectId, signal);
    if (
      source.kind !== 'model_request' ||
      !Array.isArray(source.sourceIds) ||
      JSON.stringify(source.sourceIds) !== JSON.stringify(indexedSource.sourceIds)
    )
      return 0n;
  }
  const upperSeq = record(source.continuation)?.sourceHistoryUpperSeq;
  if (
    typeof upperSeq !== 'string' ||
    !/^(?:0|[1-9][0-9]{0,18})$/.test(upperSeq) ||
    BigInt(upperSeq) <= BigInt(afterSeq)
  )
    return 0n;
  signal.throwIfAborted();
  const messages = await host.listMessages(sessionId, {
    afterSeq,
    upperSeq,
    newestFirst: true,
    limit: 200,
  });
  const message = messages.find(
    (m) =>
      m.sessionId === sessionId &&
      m.runId === tool.runId &&
      m.status === 'complete' &&
      m.role === 'user' &&
      m.originCommandId &&
      m.sourceIds?.length === 1 &&
      m.sourceIds[0] === m.originCommandId &&
      !m.agentMessage &&
      !m.agentResult,
  );
  if (
    !message?.originCommandId ||
    !Array.isArray(source.sourceIds) ||
    !source.sourceIds.includes(message.originCommandId)
  )
    return 0n;
  const command = await host.getCommand(message.originCommandId);
  const request = record(command?.request);
  const receipt = record(command?.receipt);
  if (
    !command ||
    command.sessionId !== sessionId ||
    command.originStoreId !== tool.originStoreId ||
    command.status !== 'applied' ||
    command.cancelRequestedAt !== null ||
    BigInt(command.seq) <= BigInt(afterSeq) ||
    request?.kind !== command.kind ||
    request.content !== message.content ||
    receipt?.runId !== tool.runId ||
    (command.kind === 'run.start'
      ? command.id !== tool.originCommandId
      : !['input.steer', 'input.follow_up'].includes(command.kind) ||
        message.inputKind !== command.kind ||
        receipt.messageId !== message.id ||
        receipt.outcome !== 'input_applied' ||
        (command.kind === 'input.steer' && request.targetRunId !== tool.runId))
  )
    return 0n;
  signal.throwIfAborted();
  return origin.subjectId === command.subjectId ? BigInt(command.seq) : 0n;
}
