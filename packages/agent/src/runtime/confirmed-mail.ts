import type { ExecutionScope } from '../execution';
import { agentMailCommandId, agentMailPlaceholder } from '../storage/agent-collaboration';
import { AgentError, type ExecutionRecord, type Json } from '../storage/types';
import type { AgentRuntime } from './core';

/** The persisted, confirmed envelope owns delivery. The original tool may have
 * finished before its owner died. Never resend it to start the successor. */
export async function deliverConfirmedMail(
  runtime: AgentRuntime,
  scope: ExecutionScope,
  sender: ExecutionRecord,
) {
  const extensionId = 'builtin.task';
  const definition = scope.bindings?.tools.get(sender.definitionId);
  if (
    !definition ||
    sender.definitionId !== 'task.message' ||
    sender.definitionVersion !== '1' ||
    !scope.bindings?.extensions.some(
      (extension) =>
        extension.id === extensionId &&
        extension.tools?.some((t) => t.id === definition.id && t.version === '1'),
    ) ||
    sender.status !== 'succeeded' ||
    sender.runId !== scope.run.id ||
    scope.signal.aborted
  )
    return;
  const store = runtime.options.store;
  const storeId = sender.originStoreId,
    sessionId = sender.sessionId;
  const messageId = await agentMailCommandId(storeId, sessionId, sender.id, extensionId);
  const original = await store.getCommand(messageId);
  if (original?.status !== 'applied') return;
  const envelope = original.request as Record<string, Json>;
  const target = envelope.stableTarget;
  if (target === 'parent') {
    // The sender never waits for a parent model or a human answer.
    if (
      (sender.input as Record<string, Json>)?.needsReply === true &&
      typeof envelope.targetSessionId === 'string'
    )
      runtime.schedule(envelope.targetSessionId);
    return;
  }
  if (
    typeof target !== 'string' ||
    typeof envelope.targetRunId !== 'string' ||
    envelope.sourceExecutionId !== sender.id ||
    envelope.targetSessionId !== target
  )
    return;
  const run = await store.getRun(envelope.targetRunId);
  if (run?.status !== 'completed' || run.sessionId !== target) return;
  const identity = { expectedStoreId: storeId, subjectId: original.subjectId };
  const mail = await store.getAgentMessage({ ...identity, sessionId: target, messageId });
  if (mail?.state !== 'accepted' || mail.targetRunId !== run.id) return;
  const current = (
    await store.listStableAgents({ ...identity, sessionId, extensionId, agentIds: [target] })
  ).items[0];
  // A concurrently admitted successor drains its own mailbox at safe boundaries.
  if (
    !current ||
    current.contextSelectionId !== mail.contextSelectionId ||
    (current.state === 'idle' && current.lastOutcome !== 'succeeded')
  )
    return;
  if (current.ref.executionId !== envelope.carrierExecutionId) {
    if (!current.runId || !current.ref.executionId) return;
    const successor = await store.getRun(current.runId);
    if (successor?.status !== 'completed') return;
    // A previous wake can itself finish before another sender confirms.
    // Never traverse an unrelated explicit assignment or a stopped turn.
    const carrier = await store.getExecution(current.ref.executionId);
    if (!carrier?.parentExecutionId) return;
    const previous = await store.getAgentMessage({
      ...identity,
      sessionId: target,
      messageId: await agentMailCommandId(
        storeId,
        sessionId,
        carrier.parentExecutionId,
        extensionId,
      ),
    });
    if (
      previous?.state !== 'received' ||
      previous.receivedRunId !== successor.id ||
      previous.targetRunId !== run.id
    )
      return;
  }
  try {
    const context = await runtime.extensionHost.toolContext(
      scope,
      definition,
      sender.id,
      sender.decisionSource,
    );
    await context.operations.applyAgentCommand!({
      kind: 'follow_up',
      agentId: target,
      expectedWork: current.ref,
      content: agentMailPlaceholder,
    });
  } catch (error) {
    // A stale or cancelled wake cannot invalidate a committed send or redirect it.
    if (
      scope.signal.aborted ||
      (error instanceof AgentError &&
        [
          'input_target_changed',
          'input_target_stopped',
          'cancelled_before_dispatch',
          'context_selection_changed',
          'agent_unavailable',
          'run_not_active',
        ].includes(error.code))
    )
      return;
    throw error;
  }
}
