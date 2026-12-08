import type { Message } from '@kite-ai/client';
import type { NativeReasoningEffort } from './native-bridge';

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
