import type { Message } from '@kite-ai/client';
import { parseDesktopMarkdown } from '@kite-ai/ui/desktop/markdown';
import { desktopMessages } from './native-presentation';

export type PreparedHistory = {
  rows: ReturnType<typeof desktopMessages>;
  markdown: { index: number; tree: ReturnType<typeof parseDesktopMarkdown> }[];
};
export type AgentPresentationInput =
  | { kind: 'history'; messages: readonly Message[] }
  | { kind: 'markdown'; text: string };
export type AgentPresentationReply = {
  id: number;
  result?: PreparedHistory;
  text?: string;
  tree?: ReturnType<typeof parseDesktopMarkdown>;
};

self.onmessage = (event: MessageEvent<AgentPresentationInput & { id: number }>) => {
  const { id } = event.data;
  try {
    if (event.data.kind === 'markdown') {
      const { text } = event.data;
      self.postMessage({
        id,
        text,
        tree: parseDesktopMarkdown(text),
      } satisfies AgentPresentationReply);
      return;
    }
    const { messages } = event.data;
    const markdown: PreparedHistory['markdown'] = [];
    for (let index = messages.length - 1; index >= 0 && markdown.length < 4; index--) {
      const message = messages[index]!;
      if (
        (message.role === 'assistant' || message.role === 'user') &&
        !message.deferredText &&
        message.content.length >= 1_024 &&
        message.content.length <= 65_536
      )
        markdown.push({ index, tree: parseDesktopMarkdown(message.content) });
    }
    const result = { rows: desktopMessages(messages), markdown } satisfies PreparedHistory;
    self.postMessage({ id, result } satisfies AgentPresentationReply);
  } catch {
    self.postMessage({ id });
  }
};
