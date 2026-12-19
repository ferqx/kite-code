import type { Message } from '@kite-ai/client';
import { Button, useConversationReadActive, useTranslation } from '@kite-ai/ui/desktop';
import { startTransition, useEffect, useRef, useState } from 'react';
import { NativeDisplayCache } from './native-display-cache';

const immediateReasoningChars = 32 * 1024;

type ReadAttempt = { revision: string; settled: boolean; retry: number };

export type NativeReasoningBody = {
  text: string;
  revision?: string;
  readEpoch?: number;
};

/** Body and retained-tree invalidation is observed even when no disclosure is mounted. */
export class NativeReasoningCache extends NativeDisplayCache<NativeReasoningBody> {
  private boundary = '';
  private revoked = false;
  private epoch = 0;

  observe(boundary: string, authorized: boolean | undefined): number {
    const boundaryChanged = boundary !== this.boundary;
    // No selection during navigation carries no new capability information.
    const revoked =
      authorized === false || (authorized === undefined && !boundaryChanged && this.revoked);
    const accessRevoked = revoked && !this.revoked;
    if (boundaryChanged || accessRevoked) this.clear();
    if (accessRevoked) this.epoch++;
    this.boundary = boundary;
    this.revoked = revoked;
    return this.epoch;
  }
}

export function renderNativeReasoning({
  scope,
  original,
  open,
  revision,
  readEpoch,
  authorized = true,
  read,
  cache,
}: {
  scope: string;
  original?: Message;
  open: boolean;
  revision?: string;
  readEpoch?: number;
  authorized?: boolean;
  read?: (signal: AbortSignal) => Promise<string>;
  cache: NativeDisplayCache<NativeReasoningBody>;
}) {
  // A paused reader can retain verified text; an explicit capability revocation cannot.
  if (!authorized || !original) return null;
  const key = JSON.stringify([
    scope,
    original.id,
    original.originMessage,
    original.runId,
    original.sourceIds?.[0],
  ]);
  return (
    <NativeReasoning
      key={key}
      bodyKey={key}
      cache={cache}
      open={open}
      settled={original.status === 'complete' && (original.outputBody?.complete ?? true)}
      revision={JSON.stringify([
        original.status,
        original.outputBody?.complete,
        original.outputBody?.reasoningBytes,
        revision,
      ])}
      readEpoch={readEpoch}
      read={read}
    />
  );
}

/** The trace requests only the public reasoning text and closes an in-flight read on disclosure. */
export function NativeReasoning({
  bodyKey,
  open,
  revision,
  readEpoch,
  settled,
  read,
  cache,
}: {
  bodyKey: string;
  open: boolean;
  revision: string;
  readEpoch?: number;
  settled: boolean;
  read?: (signal: AbortSignal) => Promise<string>;
  cache: NativeDisplayCache<NativeReasoningBody>;
}) {
  const localize = useTranslation('content');
  const activityText = useTranslation('activity');
  const readActive = useConversationReadActive();
  const reader = useRef(read);
  reader.current = read;
  const available = !!read;
  // Presentation survives regrouping and revision changes. A cache hit alone grants no read.
  const [body, setBody] = useState(() => cache.get(bodyKey));
  const [retry, setRetry] = useState(0);
  const [failure, setFailure] = useState<{
    revision: string;
    readEpoch: number | undefined;
    retry: number;
    retryable: boolean;
  }>();
  const displayed = useRef(body);
  displayed.current = body;
  const reading = useRef<{
    signal: AbortSignal;
    busy: boolean;
    next?: ReadAttempt;
  }>(undefined);
  // A newer output revision can wait. Leaving the disclosure or losing admission must cancel immediately.
  // biome-ignore lint/correctness/useExhaustiveDependencies: These values define one reader's lifetime independently of output revisions.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    reading.current = { signal: controller.signal, busy: false };
    return () => {
      controller.abort();
      reading.current = undefined;
    };
  }, [open, readActive, available, bodyKey, cache, readEpoch]);
  useEffect(() => {
    const current = reading.current;
    if (!open || !current) return;
    current.next = { revision, settled, retry };
    if (current.busy) return;
    current.busy = true;
    const { signal } = current;
    async function readVersion(target: ReadAttempt) {
      const cached = target.settled ? cache.get(bodyKey) : undefined;
      if (cached?.revision === target.revision && cached.readEpoch === readEpoch) {
        if (cached.text !== displayed.current?.text)
          setBody((previous) => (signal.aborted ? previous : cached));
        return;
      }
      if (!readActive || !available) return;
      setFailure(undefined);
      let text: string | undefined;
      let retryable = true;
      try {
        text = await reader.current?.(signal);
      } catch (error) {
        // A stale selection or lost capability cannot be restored by a retry button.
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        retryable = ![
          'model_output_view_changed',
          'native_selection_changed',
          'store_identity_mismatch',
          'capability_unavailable',
        ].includes(String(code));
      }
      if (signal.aborted) return;
      const previous = displayed.current;
      if (!text) {
        if (!previous?.text)
          setFailure({ revision: target.revision, readEpoch, retry: target.retry, retryable });
        return;
      }
      if (previous?.text === text) {
        cache.set(bodyKey, { ...previous, revision: target.revision, readEpoch });
        return;
      }
      const next = { text, revision: target.revision, readEpoch };
      cache.set(bodyKey, next);
      const publish = () =>
        setBody((previous) => (signal.aborted || previous?.text === text ? previous : next));
      // A normal-sized first read is plain text, so don't leave it behind streaming
      // transitions. Very large bodies and later refreshes retain nonurgent rendering.
      if (!previous && text.length <= immediateReasoningChars) publish();
      else startTransition(publish);
    }
    void (async () => {
      while (current.next && !signal.aborted) {
        const target = current.next;
        current.next = undefined;
        await readVersion(target);
      }
      current.busy = false;
    })();
  }, [open, readActive, available, bodyKey, cache, revision, readEpoch, settled, retry]);

  if (body?.text) return <div className="typeset typeset-chat reasoning-text">{body.text}</div>;
  if (!open) return null;
  const problem =
    failure?.revision === revision && failure.readEpoch === readEpoch && failure.retry === retry
      ? failure
      : undefined;
  const readable = readActive && available;
  const loading = readable && !problem;
  return (
    <div
      className="typeset typeset-chat flex items-center gap-2 text-xs text-muted-foreground"
      data-reasoning-read-state={loading ? 'loading' : 'unavailable'}
    >
      <span role="status">
        {loading
          ? localize('loading')
          : readable
            ? localize('previewFailed')
            : activityText('previewUnavailable')}
      </span>
      {readable && problem?.retryable && (
        <Button
          variant="link"
          size="xs"
          className="h-auto py-0"
          onClick={() => setRetry((previous) => previous + 1)}
        >
          {localize('retry')}
        </Button>
      )}
    </div>
  );
}
