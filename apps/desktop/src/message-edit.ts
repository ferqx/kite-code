import type { Execution, Message, Run } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';

import type { NativeReasoningEffort } from './native-bridge';
import { nativeExecutionUnsettled } from './native-execution-observation';

export function messageSpan(message: object | undefined) {
  return (message as { referenceSpan?: readonly [number, number] } | undefined)?.referenceSpan;
}

function hasEditableBody(message: Message) {
  if (message.deferredText) return true;
  const span = messageSpan(message);
  if (!span) return !!message.content.trim();
  return !!(message.content.slice(0, span[0]).trim() || message.content.slice(span[1]).trim());
}

export function editableUserMessage(message: Message | undefined): message is Message {
  return !!(
    message?.role === 'user' &&
    message.status === 'complete' &&
    hasEditableBody(message) &&
    !message.agentMessage &&
    !message.agentResult &&
    !message.contentFormat &&
    !message.humanInput?.duplicateOfMessageId &&
    (message.inputKind === 'input.follow_up' ||
      (message.inputKind === undefined && (message.runId || message.originMessage?.runId)))
  );
}

export function messageEditWorkBlock(
  sessionId: string | undefined,
  runs: readonly Pick<Run, 'isActive' | 'sessionId'>[] | undefined,
  executions:
    | readonly Pick<Execution, 'status' | 'childSessionId' | 'kind' | 'definitionId'>[]
    | undefined,
): string | undefined {
  const pending = executions?.filter(nativeExecutionUnsettled);
  if (pending?.some(({ status }) => status === 'outcome_unknown'))
    return displayText('activity', 'aTaskInThisChatHasAn');

  const child =
    runs?.some((run) => run.isActive && run.sessionId !== sessionId) ||
    pending?.some(({ childSessionId }) => !!childSessionId);
  const shell = pending?.some(
    ({ kind, definitionId }) => kind === 'job' && definitionId === 'shell.command',
  );
  if (child && shell) return displayText('activity', 'subagentsAndBackgroundShellsAreStillRunning');
  if (child) return displayText('activity', 'aSubagentIsStillRunningWaitFor');
  if (shell) return displayText('activity', 'aBackgroundShellIsStillRunningCheck');
  if (runs?.some((run) => run.isActive))
    return displayText('activity', 'thisChatIsRunningWaitForThe');
  return pending?.length ? displayText('activity', 'thisChatHasUnfinishedTasksWaitFor') : undefined;
}

export type MessageEditRequest = {
  method: 'messageEdit.send';
  generation: number;
  sessionId: string;
  messageId: string;
  commandId: string;
  content: string;
  modelId: string;
  reasoningEffort?: NativeReasoningEffort;
};

export type MessageEditLookupRequest = Pick<
  MessageEditRequest,
  'generation' | 'sessionId' | 'messageId' | 'commandId'
> & {
  method: 'messageEdit.lookup';
};

export type MessageEditCancelRequest = Omit<MessageEditLookupRequest, 'method'> & {
  method: 'messageEdit.cancel';
};

export type MessageEditResult = {
  kind: 'messageEdit.result';
  phase: 'applied' | 'failed' | 'unknown' | 'ready';
  sessionId?: string;
  inputCommandId?: string;
  error?: string;
};
