import type { BackgroundExecutionItem } from '@kite-ai/client';
import { NativeButton } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type { NativeBackgroundChild } from './background-bridge';
import { readNativeBackground, readNativeBackgroundChild } from './native-background';
import type { NativeBridge } from './native-bridge';
import { NativeDiagnostic, useNativeDiagnostics } from './native-diagnostics';
import { NativeJobOutputPanel } from './native-job-output-panel';
import { NativeModelOutputMessage } from './native-model-output-message';

const safeError = (cause: unknown) => {
  const code = (cause as { code?: string; message?: string })?.code ?? (cause as Error)?.message;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code)
    ? code
    : 'background_unavailable';
};

type NativeBackgroundPanelProps = {
  bridge: NativeBridge;
  generation: number;
  storeId: string;
  unavailable: boolean;
  onChanged: () => Promise<void>;
};

export function NativeBackgroundPanel(props: NativeBackgroundPanelProps) {
  return <BackgroundPanel key={JSON.stringify([props.generation, props.storeId])} {...props} />;
}

function BackgroundPanel({
  bridge,
  generation,
  storeId,
  unavailable,
  onChanged,
}: NativeBackgroundPanelProps) {
  const uiText = useTranslation('activity');

  const diagnostics = useNativeDiagnostics();
  const [opened, setOpened] = useState(false),
    [refresh, setRefresh] = useState(0),
    [view, setView] = useState<{
      items?: BackgroundExecutionItem[];
      observationId?: number;
      busy: boolean;
      error?: string;
    }>({ busy: false }),
    [stopping, setStopping] = useState<string>(),
    [stopError, setStopError] = useState(''),
    [accepted, setAccepted] = useState('');
  const epoch = useRef(0);
  const activeStop = useRef(false);
  const latest = useRef<Awaited<ReturnType<typeof readNativeBackground>> | undefined>(undefined);
  const directoryRead = useRef<Promise<void> | undefined>(undefined);
  const admissions = useRef(0);
  const admitChild = async (item: BackgroundExecutionItem, signal: AbortSignal) => {
    admissions.current++;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        admissions.current--;
        signal.removeEventListener('abort', release);
      }
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      signal.throwIfAborted();
      const pending = directoryRead.current;
      if (pending) {
        let aborted!: () => void;
        try {
          await Promise.race([
            pending,
            new Promise<never>((_, reject) => {
              aborted = () => reject(signal.reason);
              signal.addEventListener('abort', aborted, { once: true });
            }),
          ]);
        } finally {
          signal.removeEventListener('abort', aborted);
        }
      }
      signal.throwIfAborted();
      const facts = latest.current,
        current = facts?.items.find((entry) => entry.execution.id === item.execution.id);
      const identity = (entry: BackgroundExecutionItem) =>
        JSON.stringify([
          entry.seq,
          entry.execution.id,
          entry.execution.originStoreId,
          entry.execution.sessionId,
          entry.execution.runId,
          entry.execution.originCommandId,
          entry.execution.rootSessionId,
          entry.execution.rootWorkCommandId,
          entry.execution.rootWorkSeq,
          entry.execution.parentExecutionId,
          entry.execution.cancelWithParent,
          entry.execution.childSessionId,
          entry.execution.definitionId,
          entry.execution.definitionVersion,
          entry.session.id,
          entry.session.workspaceId,
          entry.session.parentSessionId,
          entry.session.rootSessionId,
          entry.rootSession.id,
          entry.rootSession.parentSessionId,
          entry.rootSession.workspaceId,
          entry.childSession?.id,
          entry.childSession?.parentSessionId,
          entry.childSession?.rootSessionId,
          entry.childSession?.workspaceId,
          entry.childRun?.id,
          entry.childRun?.originStoreId,
          entry.childRun?.originCommandId,
        ]);
      if (!facts || facts.storeId !== storeId || !current || identity(current) !== identity(item))
        throw Error('background_observation_changed');
      const admittedBridge: NativeBridge = {
        watch: bridge.watch,
        request: async (request) => {
          try {
            return await bridge.request(request);
          } finally {
            if (request.method === 'background.child.open') release();
          }
        },
      };
      return { item: current, observationId: facts.observationId, bridge: admittedBridge, release };
    } catch (error) {
      release();
      throw error;
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refresh reopens the same observation without changing its scope.
  useEffect(() => {
    if (!opened) return;
    const abort = new AbortController(),
      current = ++epoch.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (!abort.signal.aborted && epoch.current === current)
        timer = setTimeout(() => {
          void read();
        }, 1000);
    };
    const read = () => {
      if (activeStop.current) return;
      if (admissions.current) {
        schedule();
        return;
      }
      const operation = (async () => {
        setView((old) => ({ ...old, busy: true, error: undefined }));
        latest.current = undefined;
        try {
          const facts = await readNativeBackground({
            bridge,
            generation,
            storeId,
            signal: abort.signal,
            isCurrent: () => epoch.current === current,
          });
          if (!abort.signal.aborted && epoch.current === current) {
            latest.current = facts;
            setView({ ...facts, busy: false });
          }
        } catch (cause) {
          if (!abort.signal.aborted && epoch.current === current)
            setView((old) => ({ ...old, busy: false, error: safeError(cause) }));
        }
        schedule();
      })();
      directoryRead.current = operation;
      void operation.finally(() => {
        if (directoryRead.current === operation) directoryRead.current = undefined;
      });
    };
    void read();
    return () => {
      epoch.current++;
      clearTimeout(timer);
      abort.abort();
      latest.current = undefined;
    };
  }, [bridge, generation, storeId, opened, refresh]);
  return (
    <section aria-label={uiText('backgroundOverview')} aria-busy={view.busy || undefined}>
      <h2>{uiText('backgroundOverview')}</h2>
      {!opened ? (
        <NativeButton type="button" onClick={() => setOpened(true)}>
          {uiText('openBackgroundOverview')}
        </NativeButton>
      ) : (
        <>
          <NativeButton type="button" onClick={() => setRefresh((n) => n + 1)}>
            {uiText('refreshBackgroundOverview')}
          </NativeButton>
          <NativeButton
            type="button"
            onClick={() => {
              setOpened(false);
              setView({ busy: false });
            }}
          >
            {uiText('closeBackgroundOverview')}
          </NativeButton>
          <p>{uiText('allSavedBackgroundRunsFromTheOriginal')}</p>
          {(view.error || unavailable) && (
            <p role="alert">
              {uiText('backgroundListNotUpdated')}
              {view.error ?? uiText('connectionMonitoringUnavailable')}
              {uiText('lastCompleteStateRetainedStopUnavailable')}
            </p>
          )}
          {view.items && (
            <p role="status">
              {uiText('backgroundListLoadedTotal')}
              {view.items.length} {uiText('backgroundPanelItems')}
            </p>
          )}
          {view.items?.length === 0 && <p>{uiText('noSavedBackgroundRunsForThisIdentity')}</p>}
          {stopError && (
            <p role="alert">
              {uiText('originalStopRequest')}
              {stopError}
              {uiText('verifyCommandInOriginalRequestPanel')}
            </p>
          )}
          {accepted && (
            <p role="status">
              {uiText('stopRequestAccepted')}
              <NativeDiagnostic>：{accepted}</NativeDiagnostic>
              {uiText('checkSubsequentStatusForExecutionAndCleanup')}
            </p>
          )}
          {view.items?.map((item) => {
            const e = item.execution,
              stoppable =
                !e.childSessionId &&
                !view.busy &&
                !view.error &&
                e.originStoreId === storeId &&
                !unavailable &&
                !!view.observationId &&
                ['planned', 'dispatching', 'running'].includes(e.status) &&
                !e.cancelRequested &&
                e.cancelRequestedAt === null;
            return (
              <article
                key={`${generation}/${storeId}/${e.id}`}
                aria-label={
                  diagnostics
                    ? uiText('backgroundTask', [e.id])
                    : uiText('background', [e.childSessionId ? uiText('subagent') : 'Job'])
                }
                data-execution-id={e.id}
              >
                <p>
                  {e.childSessionId ? uiText('subagent') : 'Job'} · {e.definitionId} · {e.status}
                  {e.cancelRequested ? uiText('backgroundPanelStopRequested') : ''}
                </p>
                <p>
                  {uiText('originalChat')}
                  {item.rootSession.title}
                  <NativeDiagnostic>
                    {' '}
                    · {item.rootSession.id} {uiText('workspace')}
                    {item.session.workspaceId}
                  </NativeDiagnostic>
                </p>
                <NativeDiagnostic>
                  {' '}
                  <p>
                    {uiText('originalRun')}
                    {e.id} {uiText('sourceChat')}
                    {e.sessionId} {uiText('originalCommand')}
                    {e.originCommandId} {uiText('attempt')} {e.attempt}
                  </p>
                  <p>
                    {uiText('backgroundPanelOriginalStore')}
                    {e.originStoreId}
                  </p>
                </NativeDiagnostic>
                {e.originStoreId !== storeId && (
                  <p>{uiText('restoredReadOnlyHistoryConnectionUsesA')}</p>
                )}
                {item.run && (
                  <p>
                    {uiText('originalParentTurn')}
                    <NativeDiagnostic>{item.run.id} · </NativeDiagnostic>
                    {item.run.status}
                    {item.run.reason ? ` · ${item.run.reason}` : ''}
                  </p>
                )}
                {e.childSessionId && (
                  <p>
                    {uiText('childChat')}
                    <NativeDiagnostic> {e.childSessionId}</NativeDiagnostic>{' '}
                    {uiText('originalChildTurn')}{' '}
                    {item.childRun
                      ? diagnostics
                        ? `${item.childRun.id} · ${item.childRun.status}`
                        : item.childRun.status
                      : uiText('unconfirmed')}
                  </p>
                )}
                {e.delivery && (
                  <p>
                    {uiText('resultAcceptance')}
                    {e.delivery}
                    {e.deliveryReason ? ` · ${e.deliveryReason}` : ''}
                  </p>
                )}
                {stoppable && (
                  <NativeButton
                    type="button"
                    disabled={!!stopping}
                    onClick={() => {
                      const observationId = view.observationId!;
                      activeStop.current = true;
                      setStopping(e.id);
                      setStopError('');
                      setAccepted('');
                      void bridge
                        .request({
                          method: 'background.stop',
                          generation,
                          observationId,
                          executionId: e.id,
                          commandId: crypto.randomUUID(),
                        })
                        .then((result) => {
                          if (result && 'status' in result && result.status === 'applied')
                            setAccepted(e.id);
                          else setStopError('caller_receipt_unavailable');
                        })
                        .catch((cause) => setStopError(safeError(cause)))
                        .finally(() => {
                          activeStop.current = false;
                          setStopping(undefined);
                          setRefresh((n) => n + 1);
                          void onChanged();
                        });
                    }}
                  >
                    {uiText('stopBackgroundTask')}
                    {diagnostics ? ` · ${e.id}` : ''}
                  </NativeButton>
                )}
                {view.observationId && (
                  <NativeJobOutputPanel
                    bridge={bridge}
                    generation={generation}
                    executionId={e.id}
                    backgroundScope={{
                      generation,
                      viewSelection: view.observationId,
                      historyEpoch: 0,
                      storeId,
                      originStoreId: e.originStoreId,
                      sessionId: item.session.id,
                      workspaceId: item.session.workspaceId,
                      executionId: e.id,
                    }}
                  />
                )}
                {e.childSessionId && view.observationId && (
                  <BackgroundChildPanel
                    bridge={bridge}
                    generation={generation}
                    storeId={storeId}
                    observationId={view.observationId}
                    item={item}
                    admitChild={admitChild}
                  />
                )}
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}

function BackgroundChildPanel({
  bridge,
  generation,
  storeId,
  observationId,
  item,
  admitChild,
}: {
  bridge: NativeBridge;
  generation: number;
  storeId: string;
  observationId: number;
  item: BackgroundExecutionItem;
  admitChild: (
    item: BackgroundExecutionItem,
    signal: AbortSignal,
  ) => Promise<{
    item: BackgroundExecutionItem;
    observationId: number;
    bridge: NativeBridge;
    release: () => void;
  }>;
}) {
  const uiText = useTranslation('activity');

  const diagnostics = useNativeDiagnostics();
  const [opened, setOpened] = useState(false),
    [refresh, setRefresh] = useState(0),
    [view, setView] = useState<{ facts?: NativeBackgroundChild; busy: boolean; error?: string }>({
      busy: false,
    });
  const target = useRef({ item, observationId, admitChild });
  target.current = { item, observationId, admitChild };
  const executionId = item.execution.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refresh and original carrier changes reopen the detail, directory polls do not.
  useEffect(() => {
    if (!opened) return;
    const abort = new AbortController();
    setView((old) => ({ ...old, busy: true, error: undefined }));
    void (async () => {
      const admitted = await target.current.admitChild(target.current.item, abort.signal);
      try {
        return await readNativeBackgroundChild({
          bridge: admitted.bridge,
          generation,
          storeId,
          item: admitted.item,
          observationId: admitted.observationId,
          signal: abort.signal,
          isCurrent: () => !abort.signal.aborted,
        });
      } finally {
        admitted.release();
      }
    })()
      .then((facts) => {
        if (!abort.signal.aborted) setView({ facts, busy: false });
      })
      .catch((cause) => {
        if (!abort.signal.aborted)
          setView((old) => ({ ...old, busy: false, error: safeError(cause) }));
      });
    return () => abort.abort();
  }, [bridge, generation, storeId, executionId, opened, refresh]);
  return (
    <section
      aria-label={
        diagnostics
          ? uiText('fullSubagentLog', [executionId])
          : uiText('backgroundPanelFullSubagentLog')
      }
      aria-busy={view.busy || undefined}
    >
      {!opened ? (
        <NativeButton type="button" onClick={() => setOpened(true)}>
          {uiText('loadFullChildLog')}
        </NativeButton>
      ) : (
        <>
          <NativeButton type="button" onClick={() => setRefresh((n) => n + 1)}>
            {uiText('refreshChildLog')}
          </NativeButton>
          <NativeButton
            type="button"
            onClick={() => {
              setOpened(false);
              setView({ busy: false });
            }}
          >
            {uiText('closeChildLog')}
          </NativeButton>
          {view.error && (
            <p role="alert">
              {uiText('childLogReadFailed')}
              {view.error}。
              {view.facts
                ? uiText('lastCompleteContentRetainedNotUpdated')
                : uiText('fullContentNotYetAvailable')}
            </p>
          )}
          {view.facts && (
            <>
              <p>
                {uiText('fullChildChatLogLoaded')}
                <NativeDiagnostic>
                  {uiText('originalChat')}
                  {view.facts.session.id} {uiText('throughSequence')}
                  {view.facts.upperSeq} {uiText('backgroundPanelOriginalChildTurn')}{' '}
                  {view.facts.item.childRun?.id ?? uiText('unconfirmed')}。
                </NativeDiagnostic>
              </p>
              <p>{uiText('logsAreReadOnlyLaterTurnsIn')}</p>
              {view.facts.messages.map((message) => {
                const output = view.facts!.modelOutputs.find(
                  (entry) => entry.messageId === message.id,
                )?.snapshot;
                return (
                  <article
                    key={message.id}
                    aria-label={
                      diagnostics
                        ? uiText('childMessage', [message.id])
                        : uiText('backgroundPanelChildMessage')
                    }
                  >
                    <small>
                      {message.role}
                      <NativeDiagnostic>
                        {' '}
                        · {message.seq} {uiText('turn')}
                        {message.runId ?? uiText('notRecorded')}
                      </NativeDiagnostic>
                    </small>
                    <NativeModelOutputMessage
                      message={message}
                      storeId={storeId}
                      canReadRestoredOrigin
                      verifiedSnapshot={output}
                      showReasoning={diagnostics}
                      onRead={
                        output
                          ? async ({ signal }) => {
                              signal.throwIfAborted();
                              return output;
                            }
                          : undefined
                      }
                    />
                  </article>
                );
              })}
            </>
          )}
        </>
      )}
    </section>
  );
}
