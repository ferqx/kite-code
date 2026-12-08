import type { Execution, Message, Run } from '@kite-ai/client';
import type { NativeReasoningEffort } from './native-bridge';
import { nativeExecutionUnsettled } from './native-execution-observation';

export function editableUserMessage(message: Message | undefined): message is Message {
  return !!(
    message?.role === 'user' &&
    message.status === 'complete' &&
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
    return '当前会话有任务的结果待确认。请先核对原任务状态。';

  const child =
    runs?.some((run) => run.isActive && run.sessionId !== sessionId) ||
    pending?.some(({ childSessionId }) => !!childSessionId);
  const shell = pending?.some(
    ({ kind, definitionId }) => kind === 'job' && definitionId === 'shell.command',
  );
  if (child && shell) return '子 Agent 和后台 Shell 尚未结束。请等它们结束后再重发。';
  if (child) return '子 Agent 尚未结束。请等子 Agent 完成后再重发。';
  if (shell) return '后台 Shell 尚未结束。可在「后台总览」查看，结束后再重发。';
  if (runs?.some((run) => run.isActive)) return '当前会话正在执行。请等这一轮结束后再重发。';
  return pending?.length ? '当前会话还有任务未结束。请等任务结束后再重发。' : undefined;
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
