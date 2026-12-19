import type { ExecutionOutputPage } from '@kite-ai/client';
import { useTerminalText } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeJobOutputScope } from './job-output-bridge';
import type { NativeBridge } from './native-bridge';
import { readNativeJobOutput } from './native-job-output';
import { nativeShellOutput } from './native-shell-output';

/** The open card reads the exact original Job, independent of model poll cursors. */
export function NativeConversationShellOutput({
  bridge,
  scope: selection,
  fallback,
}: {
  bridge: NativeBridge;
  scope: NativeJobOutputScope;
  fallback?: string;
}) {
  const uiText = useTranslation('activity');
  const identity = JSON.stringify(selection);
  const scopeRef = useRef(selection);
  scopeRef.current = selection;
  const root = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);
  const [view, setView] = useState<{
    identity: string;
    facts?: ExecutionOutputPage;
    failed?: true;
  }>();
  useEffect(() => {
    const scope = scopeRef.current;
    const controller = new AbortController();
    let reading = false;
    let dirty = true;
    let seenCursor = 0n;
    const read = async () => {
      if (reading || controller.signal.aborted) return;
      reading = true;
      try {
        while (dirty && !controller.signal.aborted) {
          dirty = false;
          try {
            const facts = await readNativeJobOutput({
              bridge,
              scope,
              signal: controller.signal,
              isCurrent: () => !controller.signal.aborted,
            });
            if (!controller.signal.aborted)
              setView((old) =>
                old?.identity === identity &&
                old.facts?.highWaterSeq === facts.highWaterSeq &&
                !old.failed
                  ? old
                  : { identity, facts },
              );
          } catch {
            if (!controller.signal.aborted)
              setView((old) => ({
                identity,
                facts: old?.identity === identity ? old.facts : undefined,
                failed: true,
              }));
          }
        }
      } finally {
        reading = false;
      }
    };
    const unwatch = bridge.watch((event) => {
      if (
        event.kind !== 'shellOutput.changed' ||
        event.generation !== scope.generation ||
        event.storeId !== scope.storeId ||
        event.sessionId !== scope.sessionId ||
        event.viewSelection !== scope.viewSelection ||
        event.historyEpoch !== scope.historyEpoch ||
        event.executionId !== scope.executionId ||
        BigInt(event.cursor) <= seenCursor
      )
        return;
      seenCursor = BigInt(event.cursor);
      // While a fixed high-water snapshot is being read, coalesce every new
      // output event into one catch-up read. Never infer bytes from an event.
      dirty = true;
      void read();
    });
    void read();
    return () => {
      unwatch();
      controller.abort();
    };
  }, [bridge, identity]);
  const facts = view?.identity === identity ? view.facts : undefined;
  const failed = view?.identity === identity && view.failed;
  const output = useMemo(() => facts && nativeShellOutput(facts.items), [facts]);
  const visible = useTerminalText(
    root,
    useMemo(() => ({ output, fallback }), [output, fallback]),
  );
  useLayoutEffect(() => {
    const viewport = root.current?.closest('.shell-output-viewport');
    if (!viewport) return;
    const remember = () => {
      followTail.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24;
    };
    viewport.addEventListener('scroll', remember);
    return () => viewport.removeEventListener('scroll', remember);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new content changes the scroll height.
  useLayoutEffect(() => {
    const viewport = root.current?.closest('.shell-output-viewport');
    if (followTail.current && viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [visible]);
  return (
    <div ref={root}>
      {failed && <span role="status">{uiText('couldNotReadSavedOutput')}</span>}
      {visible.output?.length ? (
        <pre>
          {visible.output.map(({ start, text, style }) => (
            <span key={start} style={style}>
              {text}
            </span>
          ))}
        </pre>
      ) : visible.fallback ? (
        <pre>{visible.fallback}</pre>
      ) : null}
    </div>
  );
}
