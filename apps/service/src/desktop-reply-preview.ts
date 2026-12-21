import { z } from 'zod';

export const replyPreviewPath = '/internal/desktop/reply-preview';
const id = z.string().min(1).max(256);
export const replyPreviewRequest = z.strictObject({
  expectedStoreId: id,
  sessionId: id,
  runId: id,
  executionId: id,
  offset: z.number().int().min(0).max(1048576),
});
export const replyPreviewResponse = z.strictObject({
  kind: z.literal('reply.preview'),
  text: z.string().max(16384),
  done: z.boolean(),
});
type Request = z.infer<typeof replyPreviewRequest>;
type Scope = Omit<Request, 'offset'>;
const keyOf = ({ expectedStoreId, sessionId, runId, executionId }: Scope) =>
  JSON.stringify([expectedStoreId, sessionId, runId, executionId]);

// One reference to the dispatcher's current public text. Readers may skip
// intermediate snapshots without dropping any code units or delaying the model.
export function desktopReplyPreviews() {
  const active = new Map<string, { text: string; waiters: Set<() => void> }>();
  return {
    open(scope: Scope, signal: AbortSignal) {
      const key = keyOf(scope);
      const row = { text: '', waiters: new Set<() => void>() };
      const wake = () => {
        for (const resolve of row.waiters) resolve();
        row.waiters.clear();
      };
      const close = () => {
        signal.removeEventListener('abort', close);
        if (active.get(key) === row) active.delete(key);
        wake();
      };
      if (!signal.aborted) {
        active.set(key, row);
        signal.addEventListener('abort', close, { once: true });
      }
      return {
        update(text: string) {
          if (text.length > 1048576) return close();
          if (active.get(key) !== row) return;
          row.text = text;
          wake();
        },
        close,
      };
    },
    async read(input: Request, signal: AbortSignal): Promise<z.infer<typeof replyPreviewResponse>> {
      const key = keyOf(input);
      const row = active.get(key);
      const done = { kind: 'reply.preview' as const, text: '', done: true };
      if (!row || input.offset > row.text.length || row.waiters.size >= 8) return done;
      signal.throwIfAborted();
      if (input.offset === row.text.length) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            row.waiters.delete(finish);
            resolve();
          };
          const timer = setTimeout(finish, 1000);
          row.waiters.add(finish);
          signal.addEventListener('abort', finish, { once: true });
        });
      }
      signal.throwIfAborted();
      if (active.get(key) !== row) return done;
      let end = Math.min(input.offset + 16384, row.text.length);
      if (end < row.text.length && /[\uD800-\uDBFF]/.test(row.text[end - 1]!)) end--;
      return { kind: 'reply.preview', text: row.text.slice(input.offset, end), done: false };
    },
  };
}
