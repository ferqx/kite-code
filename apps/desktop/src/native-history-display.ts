import type { Message } from '@kite-ai/client';
import type { HistoryState } from './native-history';

export function onlyReplyTextChanged(before: Message, after: Message) {
  if (
    before.role !== 'assistant' ||
    before.status !== 'incomplete' ||
    before.originMessage ||
    before.compression ||
    before.agentMessage ||
    before.agentResult ||
    before.contentFormat ||
    before.firstOutput === 'tool_calls' ||
    before.toolCalls?.length ||
    before.outputBody?.toolCallCount ||
    !(before.content || (before.outputBody && before.outputBody.contentBytes !== '0')) ||
    !(after.content || (after.outputBody && after.outputBody.contentBytes !== '0'))
  )
    return false;
  const { content: _oldText, outputBody: oldBody, ...oldFields } = before;
  const { content: _newText, outputBody: newBody, ...newFields } = after;
  const { contentBytes: _oldBytes, ...oldBodyFields } = oldBody ?? {};
  const { contentBytes: _newBytes, ...newBodyFields } = newBody ?? {};
  return (
    !!oldBody === !!newBody &&
    JSON.stringify(oldFields) === JSON.stringify(newFields) &&
    JSON.stringify(oldBodyFields) === JSON.stringify(newBodyFields)
  );
}

export class ReplyDisplay {
  private listeners = new Set<() => void>();
  private frame?: number;
  private value: Message;
  constructor(value: Message) {
    this.value = value;
  }
  snapshot = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  update(value: Message) {
    this.value = value;
    if (this.frame !== undefined) return;
    // Publish the first change immediately, then collapse a burst to the last snapshot.
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      if (this.value !== value) for (const listener of this.listeners) listener();
    });
    for (const listener of this.listeners) listener();
  }
  cancel() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }
}

/** One active reader. Only an atomic incremental batch may bypass the structural snapshot. */
export class NativeHistoryDisplay {
  private base?: HistoryState;
  private reply?: ReplyDisplay;
  reader(message: Message) {
    return message === this.base?.messages.at(-1) ? this.reply : undefined;
  }
  accept(next: HistoryState, incremental = false) {
    const base = this.base;
    const tail = next.messages.at(-1);
    const prior = this.reply?.snapshot();
    if (
      incremental &&
      base &&
      prior &&
      tail &&
      this.reply &&
      base.phase === 'complete' &&
      next.phase === 'complete' &&
      next.observation === 'baseline' &&
      base.observation === next.observation &&
      !next.error &&
      !base.error &&
      base.window === next.window &&
      base.historyStart === next.historyStart &&
      base.highWaterSeq === next.highWaterSeq &&
      base.cacheValidation === next.cacheValidation &&
      base.messages.length === next.messages.length &&
      tail.content.trim() &&
      onlyReplyTextChanged(prior, tail) &&
      base.messages.every((row, i) => i === base.messages.length - 1 || row === next.messages[i])
    ) {
      this.reply.update(tail);
      return false;
    }
    this.reply?.cancel();
    this.base = next;
    this.reply =
      tail?.role === 'assistant' &&
      tail.status === 'incomplete' &&
      tail.content.trim() &&
      !tail.outputBody &&
      !tail.deferredText &&
      (!tail.firstOutput || tail.firstOutput === 'content')
        ? new ReplyDisplay(tail)
        : undefined;
    return true;
  }
}
