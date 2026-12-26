import {
  useConversationReadActive,
  verifyWebSearchAnchors,
  type WebSearchAnchor,
  type WebSearchDisplay,
  WebSearchSources,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
export type NativeSearchReader = {
  scope: string;
  displayScope?: string;
  paused?: boolean;
  executionId: string;
  live: boolean;
  read(): Promise<WebSearchDisplay | undefined>;
};
/** Observation only: reads at most one request at a time, never a probe, and drops out-of-scope completions. */
function useNativeSearchReading(reader?: NativeSearchReader, relevant = true) {
  const active = useConversationReadActive() && !reader?.paused,
    current = useRef(reader);
  current.current = reader;
  const scope = reader?.scope,
    displayScope = reader?.displayScope ?? scope,
    executionId = reader?.executionId,
    live = reader?.live;
  const [saved, setSaved] = useState<{ scope: string; data: WebSearchDisplay }>();
  const [failed, setFailed] = useState<{ scope: string; executionId: string }>();
  useEffect(() => {
    if (!active || !relevant || !scope || !displayScope || !executionId) return;
    const isCurrent = () =>
      !done && current.current?.scope === scope && current.current.executionId === executionId;
    let done = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      delay = 1000;
    const read = async () => {
      const reader = current.current;
      if (!reader || !isCurrent()) return;
      const again = live;
      try {
        const data = await reader.read();
        if (!isCurrent()) return;
        if (data && data.executionId === executionId) {
          setFailed(undefined);
          setSaved((old) =>
            old?.scope === displayScope &&
            old.data.executionId === executionId &&
            old.data.revision >= data.revision
              ? old
              : { scope: displayScope, data },
          );
          // One model execution may contain several native search calls; stop polling when the owning execution settles, not at the first result.
        } else if (!again) {
          setSaved(undefined);
          setFailed({ scope, executionId });
        }
        delay = 1250;
      } catch {
        if (!isCurrent()) return;
        if (!again) setSaved(undefined);
        setFailed({ scope, executionId });
        delay = Math.min(8000, delay * 2);
      }
      if (!done && again) timer = setTimeout(() => void read(), delay);
    };
    setFailed(undefined);
    void read();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [scope, displayScope, executionId, live, active, relevant]);
  // Ordinary search has its own tool status. Only model search needs a fallback here.
  const evidence =
    saved && saved.scope === displayScope && saved.data.executionId === executionId
      ? !live && saved.data.route !== 'provider' && saved.data.status === 'running'
        ? { ...saved.data, status: 'unknown' as const }
        : saved.data
      : undefined;
  const unavailable = !!failed && failed.scope === scope && failed.executionId === executionId;
  return {
    evidence,
    unavailable,
    loading: active && relevant && !!scope && !!executionId && !evidence && !unavailable,
  };
}
export function useNativeSearchEvidence(reader?: NativeSearchReader, relevant = true) {
  return useNativeSearchReading(reader, relevant).evidence;
}
/** Keep the last verified sources visible during collapse without starting or continuing reads. */
export function NativeWebSearchToolDetails({
  reader,
  unsupported,
  headingQuery,
  active = true,
}: {
  reader?: NativeSearchReader;
  unsupported?: boolean;
  headingQuery?: string;
  active?: boolean;
}) {
  const uiText = useTranslation('activity');

  const { evidence, unavailable, loading } = useNativeSearchReading(reader, active);
  if (evidence?.route === 'provider')
    return <WebSearchSources evidence={evidence} toolReceipt headingQuery={headingQuery} />;
  if (unsupported) return <small>{uiText('searchSourcesUnsupportedForThisConnection')}</small>;
  if (unavailable || (evidence && reader?.live === false))
    return <small role="status">{uiText('searchSourcesUnavailable')}</small>;
  if (loading) return <small role="status">{uiText('readingToolResults')}</small>;
  return null;
}
export function NativeWebSearchActivity({ reader }: { reader: NativeSearchReader }) {
  const evidence = useNativeSearchEvidence(reader);
  return evidence ? <WebSearchSources evidence={evidence} /> : null;
}
export function useNativeSearchAnchors(
  text: string,
  executionId: string | undefined,
  evidence: WebSearchDisplay | undefined,
) {
  const [accepted, setAccepted] = useState<{
    text: string;
    data: WebSearchDisplay;
    anchors: WebSearchAnchor[];
  }>();
  useEffect(() => {
    if (!executionId || !evidence?.citations.length) return;
    let active = true;
    void verifyWebSearchAnchors(text, executionId, evidence)
      .then((anchors) => {
        if (active && anchors.length) setAccepted({ text, data: evidence, anchors });
      })
      .catch(() => {
        /* Unavailable verification falls back to ordinary source links. */
      });
    return () => {
      active = false;
    };
  }, [text, executionId, evidence]);
  return executionId &&
    executionId === evidence?.executionId &&
    accepted?.text === text &&
    accepted.data === evidence
    ? accepted.anchors
    : undefined;
}
