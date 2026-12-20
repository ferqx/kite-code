import type { Message, Run } from '@kite-ai/client';

type ReplyRun = Pick<Run, 'id' | 'sessionId' | 'originStoreId' | 'status' | 'isActive'>;

function finalAssistant(message: Message | undefined): message is Message {
  return !!(
    message?.role === 'assistant' &&
    message.status === 'complete' &&
    !message.compression &&
    !message.agentMessage &&
    !message.agentResult &&
    message.contentFormat !== 'unsupported' &&
    !message.toolCalls?.length &&
    (!message.outputBody || (message.outputBody.complete && message.outputBody.toolCallCount === 0))
  );
}

function replyBody(message: Message, fullContent?: (message: Message) => string | undefined) {
  if (message.status !== 'complete' || message.contentFormat === 'unsupported') return;
  const body = message.outputBody;
  if (!body) return message.content;
  if (!body.complete || body.readAvailability === 'unsupported') return;
  return body.contentBytes === '0' ? '' : fullContent?.(message);
}

/** Hosts prove Run metadata and loaded bodies; this projection performs no reads. */
export function completeRunReplies({
  messages,
  runs,
  sessionId,
  fullContent,
  copyScope = 'run',
}: {
  messages: readonly Message[];
  runs: readonly ReplyRun[];
  sessionId: string;
  fullContent?: (message: Message) => string | undefined;
  /** Final-only copy also accepts a sealed final reply verified by the service. */
  copyScope?: 'run' | 'final';
}): ReadonlyMap<string, { runId: string; text?: string }> {
  const replies = new Map<string, { runId: string; text?: string }>();
  const messagesByRun = new Map<string, Message[]>();
  for (const run of runs) {
    if (
      run.sessionId !== sessionId ||
      !run.originStoreId ||
      run.status !== 'completed' ||
      run.isActive
    )
      continue;
    messagesByRun.set(run.id, []);
  }
  for (const message of messages) {
    if (message.sessionId !== sessionId) continue;
    const origin = message.originMessage;
    if (
      copyScope === 'final' &&
      origin?.completedReply &&
      origin.runId &&
      origin.sessionId !== sessionId &&
      message.runId === null &&
      finalAssistant(message)
    ) {
      const text = replyBody(message, fullContent);
      replies.set(message.id, { runId: origin.runId, ...(text ? { text } : {}) });
    } else if (!origin && message.runId !== null) {
      messagesByRun.get(message.runId)?.push(message);
    }
  }
  for (const [runId, own] of messagesByRun) {
    own.sort((a, b) =>
      BigInt(a.seq) < BigInt(b.seq) ? -1 : BigInt(a.seq) > BigInt(b.seq) ? 1 : 0,
    );
    const assistant = own.filter((message) => message.role === 'assistant' && !message.compression);
    const last = assistant.at(-1);
    if (
      !finalAssistant(last) ||
      own.some((message) => message.role === 'tool' && BigInt(message.seq) > BigInt(last.seq))
    )
      continue;
    const parts: string[] = [];
    let complete = true;
    for (const message of copyScope === 'final' ? [last] : assistant) {
      const text = replyBody(message, fullContent);
      if (text === undefined) {
        complete = false;
        break;
      }
      if (text.length) parts.push(text);
    }
    const text = complete ? parts.join('\n\n') : undefined;
    replies.set(last.id, { runId, ...(text ? { text } : {}) });
  }
  return replies;
}
