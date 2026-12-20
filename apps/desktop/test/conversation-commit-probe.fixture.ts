import assert from 'node:assert/strict';
import type { Plugin } from 'vite';

/** Observe the full committed conversation before the viewport limits which rows it mounts. */
export function conversationCommitProbe(
  fixture: 'initialRenderFixture' | 'sessionCachePerformanceFixture',
): Plugin {
  return {
    name: 'fixture-only-conversation-commit',
    enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/packages/ui/src/desktop/conversation/use-conversation-state.tsx')) return;
      const anchor = 'const messages = preparing ? [] : incomingMessages;';
      assert.equal(source.split(anchor).length, 2, 'expected one conversation message projection');
      return source.replace(
        anchor,
        `${anchor}\nuseLayoutEffect(() => globalThis.${fixture}.observeCommittedMessages(messages), [messages]);`,
      );
    },
  };
}
