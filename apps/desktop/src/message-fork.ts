import type { Message } from '@kite-ai/client';

export type ForkReplySource = { kind: 'local'; runId: string } | { kind: 'sealed' };

export function forkReplySource(message: Message | undefined): ForkReplySource | undefined {
  if (
    message?.role !== 'assistant' ||
    message.status !== 'complete' ||
    message.compression ||
    message.agentMessage ||
    message.contentFormat ||
    message.toolCalls?.length ||
    (message.outputBody && (!message.outputBody.complete || message.outputBody.toolCallCount !== 0))
  )
    return undefined;
  if (message.originMessage)
    return message.originMessage.completedReply &&
      message.originMessage.runId &&
      message.runId === null
      ? { kind: 'sealed' }
      : undefined;
  return message.runId ? { kind: 'local', runId: message.runId } : undefined;
}
