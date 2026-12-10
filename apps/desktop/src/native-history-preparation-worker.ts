import type { Message } from '@kite-ai/client';
import { parseDesktopMarkdown } from '@kite-ai/ui/desktop/markdown';
import { desktopMessages } from './native-presentation';

export type PreparedHistory = {
  rows: ReturnType<typeof desktopMessages>;
  markdown: { index: number; tree: ReturnType<typeof parseDesktopMarkdown> }[];
};

self.onmessage = (event: MessageEvent<{ id: number; messages: readonly Message[] }>) => {
  const { id, messages } = event.data;
  try {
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
    self.postMessage({ id, result });
  } catch {
    self.postMessage({ id });
  }
};
