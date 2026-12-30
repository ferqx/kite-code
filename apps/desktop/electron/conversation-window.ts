import {
  type AgentClient,
  ClientError,
  type ConversationWindow,
  type Session,
} from '@kite-ai/client';
import { recentConversationWindowRows } from '../src/native-bridge';
import {
  isRunModel,
  mcpSnapshotLabel,
  type NativeToolMessageFact,
  nativeRunFact,
  nativeToolExecution,
  presentableRun,
} from '../src/tool-messages-bridge';
import { nativeToolMessageFact } from './tool-message-fact';

export function nativeConversationOpening(client: AgentClient) {
  return {
    limit: recentConversationWindowRows,
    ...(client.serverInfo?.capabilities.includes('conversation_window_anchor')
      ? { anchor: 'turn' as const }
      : {}),
  };
}

export function verifyNativeConversationWindow(
  page: ConversationWindow,
  session: Session,
  storeId: string,
  minimumCursor?: string,
) {
  if (
    page.storeId !== storeId ||
    page.session.id !== session.id ||
    page.session.deletedAt !== null ||
    page.session.contextSelectionId !== session.contextSelectionId ||
    page.session.workspaceId !== session.workspaceId ||
    page.session.rootSessionId !== session.rootSessionId ||
    page.session.parentSessionId !== session.parentSessionId ||
    (minimumCursor !== undefined && BigInt(page.snapshotCursor) < BigInt(minimumCursor))
  )
    throw new ClientError('conversation_window_changed');
  return page;
}

/** Only the caller ever sees the execution evidence used to build these rows. */
export function nativeConversationWindow(window: ConversationWindow) {
  const { messages, session, storeId } = window;
  const runs = new Map(window.runs.map((run) => [run.id, run]));
  const byId = new Map(messages.map((message) => [message.id, message]));
  const tools: NativeToolMessageFact[] = [];
  for (const { messageId, execution, deferred } of window.tools) {
    const message = byId.get(messageId)!;
    const fact =
      !deferred &&
      nativeToolMessageFact({
        execution,
        run: execution.runId ? runs.get(execution.runId) : undefined,
        message,
        messages,
        sessionId: session.id,
      });
    if (fact) {
      tools.push(fact);
    } else if (deferred) {
      tools.push({
        messageId,
        executionId: execution.id,
        definitionId: execution.definitionId,
        definitionVersion: execution.definitionVersion,
        status: execution.status,
        resultRevision: execution.resultRevision,
        ...mcpSnapshotLabel(execution),
        deferredReceipt: true,
      });
    }
  }
  return {
    runs: window.runs.filter((run) => presentableRun(run, storeId, session.id)).map(nativeRunFact),
    tools,
    reviews: window.reviews,
    executions: window.models
      .filter(
        (model) =>
          session.parentSessionId === null || isRunModel(model, runs.get(model.runId ?? '')),
      )
      .map((model) => ({
        ...nativeToolExecution(model),
        ...(session.parentSessionId !== null && {
          rootWorkCommandId: model.rootWorkCommandId,
          rootWorkSeq: model.rootWorkSeq,
          modelRetry: model.modelRetry,
        }),
        result: model.result,
      })),
  };
}
