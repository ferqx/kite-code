import type { ExecutionOutputPage } from '@kite-ai/client';
import { NativeButton } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { NativeBridge, NativeJobOutputScope, NativeSelection } from './native-bridge';
import { NativeDiagnostic, useNativeDiagnostics } from './native-diagnostics';
import { readNativeJobOutput } from './native-job-output';

const safeError = (cause: unknown) => {
  const code = (cause as { code?: string; message?: string })?.code ?? (cause as Error)?.message;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code)
    ? code
    : 'job_output_unavailable';
};

export function NativeJobOutputPanel(
  props: {
    bridge: NativeBridge;
    generation: number;
    executionId: string;
  } & (
    | { selection: NativeSelection; historyEpoch: number }
    | { backgroundScope: NativeJobOutputScope }
  ),
) {
  const uiText = useTranslation('activity');

  const diagnostics = useNativeDiagnostics();
  const { bridge, generation, executionId } = props;
  const background = 'backgroundScope' in props;
  const storeId = background ? props.backgroundScope.storeId : props.selection.storeId,
    sessionId = background ? props.backgroundScope.sessionId : props.selection.session.id,
    workspaceId = background
      ? props.backgroundScope.workspaceId
      : props.selection.session.workspaceId,
    viewSelection = background
      ? props.backgroundScope.viewSelection
      : (props.selection.viewSelection ?? 0),
    historyEpoch = background ? 0 : props.historyEpoch;
  const originStoreId = background
    ? props.backgroundScope.originStoreId
    : (props.selection.executions.find((item) => item.id === executionId)?.originStoreId ?? '');
  const scope: NativeJobOutputScope = useMemo(
    () => ({
      generation,
      viewSelection,
      historyEpoch,
      storeId,
      originStoreId,
      sessionId,
      workspaceId,
      executionId,
    }),
    [
      generation,
      viewSelection,
      historyEpoch,
      storeId,
      originStoreId,
      sessionId,
      workspaceId,
      executionId,
    ],
  );
  const identity = JSON.stringify(background ? { ...scope, viewSelection: 0 } : scope);
  const target = useRef(scope);
  target.current = scope;
  const [opened, setOpened] = useState(''),
    [refresh, setRefresh] = useState(0),
    [view, setView] = useState<{
      identity: string;
      facts?: ExecutionOutputPage;
      busy: boolean;
      error?: string;
    }>({ identity, busy: false });
  const readIdentity = `${identity}/${refresh}`,
    current = useRef(readIdentity);
  current.current = readIdentity;
  const isOpen = opened === identity,
    facts = view.identity === identity ? view.facts : undefined,
    error = view.identity === identity ? view.error : undefined,
    busy = view.identity === identity && view.busy;
  useEffect(() => {
    if (!isOpen) return;
    const abort = new AbortController();
    setView((old) => ({
      identity,
      facts: old.identity === identity ? old.facts : undefined,
      busy: true,
    }));
    void readNativeJobOutput({
      bridge,
      scope: target.current,
      background,
      signal: abort.signal,
      isCurrent: () => current.current === readIdentity,
    })
      .then((value) => {
        if (!abort.signal.aborted && current.current === readIdentity)
          setView({ identity, facts: value, busy: false });
      })
      .catch((cause) => {
        if (!abort.signal.aborted && current.current === readIdentity)
          setView((old) => ({
            identity,
            facts: old.identity === identity ? old.facts : undefined,
            busy: false,
            error: safeError(cause),
          }));
      });
    return () => abort.abort();
  }, [bridge, background, identity, readIdentity, isOpen]);
  return (
    <section
      aria-label={
        diagnostics
          ? uiText('savedJobOutput', [executionId])
          : uiText('jobOutputPanelSavedJobOutput')
      }
      aria-busy={busy || undefined}
    >
      {!isOpen ? (
        <NativeButton type="button" onClick={() => setOpened(identity)}>
          {uiText('loadCompleteSavedOutput')}
        </NativeButton>
      ) : (
        <>
          <NativeButton type="button" onClick={() => setRefresh((value) => value + 1)}>
            {uiText('refreshSavedOutput')}
          </NativeButton>
          <NativeButton
            type="button"
            onClick={() => {
              setOpened('');
              setView({ identity, busy: false });
            }}
          >
            {uiText('closeOutput')}
          </NativeButton>
          {error && (
            <p role="alert">
              {uiText('outputLoadFailed')}
              {error}。
              {facts
                ? uiText('previousContentRetainedLatestOutputUnconfirmed')
                : uiText('fullContentNotYetAvailable')}
            </p>
          )}
          {facts && (
            <>
              <p>
                {diagnostics
                  ? uiText('savedOutputLoadedThrough', [facts.highWaterSeq])
                  : uiText('fullSavedRangeLoaded')}
              </p>
              <NativeJobOutputRecords items={facts.items} />
              <p>{uiText('includesSavedContentAndRecordedGapsLost')}</p>
            </>
          )}
        </>
      )}
    </section>
  );
}

function NativeJobOutputRecords({ items }: { items: ExecutionOutputPage['items'] }) {
  const uiText = useTranslation('activity');

  if (!items.length) return <p>{uiText('noSavedOutputYet')}</p>;
  return (
    <ol aria-label={uiText('savedOutputRecords')} className="native-job-output-records">
      {items.map((item) => {
        const gap = item.droppedBytes !== '0' || item.seq !== item.throughSeq;
        return (
          <li key={`${item.stream}/${item.seq}/${item.throughSeq}`} data-stream={item.stream}>
            <p>
              {item.stream}
              <NativeDiagnostic>
                {' '}
                {uiText('outputNumber')}
                {item.seq}
                {item.seq !== item.throughSeq ? `–${item.throughSeq}` : ''}
              </NativeDiagnostic>
            </p>
            {gap ? (
              <p>
                {uiText('outputGap')}
                {item.droppedBytes === null
                  ? uiText('unknownNumberOfLostBytes')
                  : uiText('bytesLost', [item.droppedBytes])}
                。
              </p>
            ) : (
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.content}</pre>
            )}
          </li>
        );
      })}
    </ol>
  );
}
