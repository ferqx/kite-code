import { type PreparedDesktopMarkdown, streamingMarkdownBlocks } from '@kite-ai/ui/desktop';
import { useEffect, useState } from 'react';
import type { NativeBridge, NativeRequest } from './native-bridge';
import { prepareAgentMarkdown } from './native-history-preparation';

export type ReplyPreview = {
  /** A refreshing view can keep the same painted prefix but cannot request more. */
  paused?: boolean;
  bridge: Pick<NativeBridge, 'request'>;
  scope: Omit<Extract<NativeRequest, { method: 'reply.preview' }>, 'method' | 'offset'>;
};

// Pull only while the exact message is mounted and admitted. One outstanding
// request per reader. A slow or hidden frame leaves the suffix on the producer.
export function followReplyPreview(
  { bridge, scope }: ReplyPreview,
  publish: (text: string, prepared?: PreparedDesktopMarkdown) => void,
  view: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let blocks: ReturnType<typeof streamingMarkdownBlocks> | undefined;
  let frame: number | undefined;
  let text = '';
  async function read() {
    try {
      const reply = await bridge.request({
        ...scope,
        method: 'reply.preview',
        offset: text.length,
      });
      if (signal.aborted) return;
      if (
        !reply ||
        typeof reply !== 'object' ||
        !('kind' in reply) ||
        reply.kind !== 'reply.preview' ||
        !('done' in reply) ||
        typeof reply.done !== 'boolean' ||
        typeof reply.text !== 'string'
      ) {
        publish('');
        return;
      }
      if (reply.done) return;
      if (reply.text.length > 16384 || text.length + reply.text.length > 1048576) return;
      text += reply.text;
      // Never enqueue a parse per token. While a large active block is in
      // the worker, later deltas accumulate behind this reader's offset.
      let prepared: PreparedDesktopMarkdown | undefined;
      if (reply.text && text.length >= 8192 && typeof Worker !== 'undefined') {
        blocks = streamingMarkdownBlocks(text, blocks);
        const tail = blocks.at(-1)!.text;
        if (tail.length >= 8192) {
          const tree = await prepareAgentMarkdown(
            { storeId: scope.expectedStoreId, sessionId: scope.sessionId },
            tail,
            signal,
          );
          if (signal.aborted) return;
          prepared = { text: tail, tree };
        }
      }
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        if (signal.aborted) return;
        if (reply.text) publish(text, prepared);
        void read();
      });
    } catch {
      // Unconfirmed display data never becomes a saved message or a retry.
      if (!signal.aborted) publish('');
    }
  }
  void read();
  return () => {
    controller.abort();
    if (frame !== undefined) view.cancelAnimationFrame(frame);
  };
}

export function useReplyPreview(
  source: ReplyPreview | undefined,
  saved: string,
  streaming: boolean,
) {
  const [live, setLive] = useState<{
    key: string;
    text: string;
    bridge: ReplyPreview['bridge'];
    prepared?: PreparedDesktopMarkdown;
  }>();
  const bridge = source?.bridge;
  const key = source && JSON.stringify(source.scope);
  const paused = source?.paused;
  useEffect(() => {
    if (!key || !bridge) {
      setLive(undefined);
      return;
    }
    // A completed artifact may still be waiting for its first verified full
    // read. Keep its existing display, without opening any more preview reads.
    if (!streaming || paused) return;
    return followReplyPreview(
      { bridge, scope: JSON.parse(key) },
      (text, prepared) =>
        setLive((previous) => {
          // A resumed reader starts at offset zero. Its first page can be shorter
          // than the already painted text. An empty publication revokes it.
          if (
            text &&
            previous?.key === key &&
            previous.bridge === bridge &&
            previous.text.length > text.length &&
            previous.text.startsWith(text)
          )
            return previous;
          return { key, text, bridge, prepared };
        }),
      window,
    );
  }, [bridge, key, streaming, paused]);
  return live &&
    live.key === key &&
    live.bridge === bridge &&
    live.text.length > saved.length &&
    live.text.startsWith(saved)
    ? live
    : undefined;
}
