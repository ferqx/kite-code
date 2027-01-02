import type { Message, ModelOutputSnapshot } from '@kite-ai/client';
import { Button, useConversationReadActive, useTranslation } from '@kite-ai/ui/desktop';
import { startTransition, useEffect, useRef, useState } from 'react';
import { NativeDisplayCache } from './native-display-cache';

const immediateReasoningChars = 32 * 1024;
const readFeedbackDelayMs = 180;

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

export function nativeReasoningIdentity(scope: string, original: Message, revision?: string) {
  return {
    key: JSON.stringify([
      scope,
      original.id,
      original.originMessage,
      original.runId,
      original.sourceIds?.[0],
    ]),
    revision: JSON.stringify([
      original.status,
      original.outputBody?.complete,
      original.outputBody?.reasoningBytes,
      revision,
    ]),
  };
}

function verifiedReasoningSnapshot({
  original,
  snapshot,
  revision,
  readEpoch,
}: {
  original: Message;
  snapshot: ModelOutputSnapshot;
  revision?: string;
  readEpoch?: number;
}): NativeReasoningBody | undefined {
  const body = original.outputBody;
  if (
    original.role !== 'assistant' ||
    original.status !== 'complete' ||
    !body?.complete ||
    body.readAvailability === 'unsupported' ||
    !snapshot.output.complete ||
    !snapshot.output.reasoning ||
    original.sourceIds?.length !== 1 ||
    snapshot.executionId !== original.sourceIds[0] ||
    snapshot.executionId !== body.executionId ||
    snapshot.sessionId !== (original.originMessage?.sessionId ?? original.sessionId) ||
    snapshot.runId !== (original.originMessage ? original.originMessage.runId : original.runId) ||
    (original.originMessage && snapshot.storeId !== original.originMessage.storeId) ||
    snapshot.reasoningBytes !== body.reasoningBytes ||
    snapshot.contentBytes !== body.contentBytes ||
    snapshot.output.toolCalls.length !== body.toolCallCount
  )
    return;
  return { text: snapshot.output.reasoning, revision, readEpoch };
}

/** Reuse complete public text already verified by the scoped reply reader. */
export function rememberNativeReasoningSnapshot({
  scope,
  original,
  snapshot,
  revision,
  readEpoch,
  cache,
}: {
  scope: string;
  original: Message;
  snapshot: ModelOutputSnapshot;
  revision?: string;
  readEpoch?: number;
  cache: NativeDisplayCache<NativeReasoningBody>;
}) {
  const identity = nativeReasoningIdentity(scope, original, revision);
  const verified = verifiedReasoningSnapshot({
    original,
    snapshot,
    revision: identity.revision,
    readEpoch,
  });
  if (verified) cache.set(identity.key, verified);
}

export function renderNativeReasoning({
  scope,
  original,
  open,
  preview = false,
  revision,
  readEpoch,
  authorized = true,
  read,
  cache,
  snapshot,
}: {
  scope: string;
  original?: Message;
  open: boolean;
  preview?: boolean;
  revision?: string;
  readEpoch?: number;
  authorized?: boolean;
  read?: (signal: AbortSignal) => Promise<string>;
  cache: NativeDisplayCache<NativeReasoningBody>;
  snapshot?: ModelOutputSnapshot;
}) {
  // A paused reader can retain verified text; an explicit capability revocation cannot.
  if (!authorized || !original) return null;
  const identity = nativeReasoningIdentity(scope, original, revision);
  return (
    <NativeReasoning
      key={identity.key}
      bodyKey={identity.key}
      cache={cache}
      open={open}
      preview={preview}
      settled={original.status === 'complete' && (original.outputBody?.complete ?? true)}
      revision={identity.revision}
      readEpoch={readEpoch}
      read={read}
      verifiedText={
        snapshot && open ? verifiedReasoningSnapshot({ original, snapshot })?.text : undefined
      }
    />
  );
}

/** The trace requests only the public reasoning text and closes an in-flight read on disclosure. */
export function NativeReasoning({
  bodyKey,
  open,
  preview = false,
  revision,
  readEpoch,
  settled,
  read,
  cache,
  verifiedText,
}: {
  bodyKey: string;
  open: boolean;
  preview?: boolean;
  revision: string;
  readEpoch?: number;
  settled: boolean;
  read?: (signal: AbortSignal) => Promise<string>;
  cache: NativeDisplayCache<NativeReasoningBody>;
  verifiedText?: string;
}) {
  const localize = useTranslation('content');
  const activityText = useTranslation('activity');
  const readActive = useConversationReadActive();
  const reader = useRef(read);
  reader.current = read;
  const available = !!read;
  const readyText = readActive ? verifiedText : undefined;
  // Presentation survives regrouping and revision changes. A cache hit alone grants no read.
  const [body, setBody] = useState(() => cache.get(bodyKey));
  const [retry, setRetry] = useState(0);
  const [slowRead, setSlowRead] = useState<string>();
  const [failure, setFailure] = useState<{
    revision: string;
    readEpoch: number | undefined;
    retry: number;
    retryable: boolean;
  }>();
  const cached = open && settled ? cache.get(bodyKey) : undefined;
  const bodyText =
    readyText ??
    (cached && cached.revision === revision && cached.readEpoch === readEpoch
      ? cached.text
      : body?.text);
  // Once the first paragraph ends, later streamed paragraphs need no preview reads.
  const paragraphs = preview ? bodyText?.trimStart().split(/\r?\n[^\S\r\n]*\r?\n/, 2) : undefined;
  const readSatisfied = !!readyText || paragraphs?.length === 2;
  useEffect(() => {
    if (!readyText || !open) return;
    const next = { text: readyText, revision, readEpoch };
    cache.set(bodyKey, next);
    setBody((previous) => (previous?.text === next.text ? previous : next));
  }, [readyText, open, revision, readEpoch, cache, bodyKey]);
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
    if (!open || readSatisfied) return;
    const controller = new AbortController();
    reading.current = { signal: controller.signal, busy: false };
    return () => {
      controller.abort();
      reading.current = undefined;
    };
  }, [open, readActive, available, bodyKey, cache, readEpoch, readSatisfied]);
  useEffect(() => {
    const current = reading.current;
    if (!open || !current || readSatisfied) return;
    current.next = { revision, settled, retry };
    if (current.busy) return;
    current.busy = true;
    const { signal } = current;
    async function readVersion(target: ReadAttempt) {
      const cached = target.settled ? cache.get(bodyKey) : undefined;
      if (cached?.revision === target.revision && cached.readEpoch === readEpoch) {
        setBody((previous) => (signal.aborted || previous === cached ? previous : cached));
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
  }, [
    open,
    readActive,
    available,
    bodyKey,
    cache,
    revision,
    readEpoch,
    settled,
    retry,
    readSatisfied,
  ]);

  const problem =
    failure?.revision === revision && failure.readEpoch === readEpoch && failure.retry === retry
      ? failure
      : undefined;
  const readable = readActive && available;
  const loading = readable && !problem;
  // A reasoning step may be finished while its model is still streaming prose.
  // Keep one feedback deadline across revisions of the same open read.
  const showDelay = !preview && open && loading && !bodyText;
  const feedbackKey = showDelay ? JSON.stringify([bodyKey, readEpoch, retry]) : undefined;
  useEffect(() => {
    if (feedbackKey === undefined) {
      setSlowRead(undefined);
      return;
    }
    const timer = setTimeout(() => setSlowRead(feedbackKey), readFeedbackDelayMs);
    return () => clearTimeout(timer);
  }, [feedbackKey]);

  if (preview) {
    const paragraph = paragraphs?.[0]?.trim();
    return paragraph || activityText('thinking');
  }
  if (bodyText)
    return (
      <div
        className="typeset typeset-chat reasoning-text"
        ref={(element) => {
          if (!element) return;
          // Replacing a Text node's entire value collapses the reader's selection.
          // Append only a verified suffix. Revisions may also replace the output.
          const text = element.firstChild as Text | null;
          if (text?.data === bodyText) return;
          const follow =
            !settled &&
            (!text || element.scrollHeight - element.clientHeight - element.scrollTop <= 2);
          if (text?.nodeType === element.TEXT_NODE && bodyText.startsWith(text.data)) {
            text.appendData(bodyText.slice(text.length));
          } else element.textContent = bodyText;
          if (follow) element.scrollTop = element.scrollHeight;
        }}
      />
    );
  if (!open || (showDelay && slowRead !== feedbackKey)) return null;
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
