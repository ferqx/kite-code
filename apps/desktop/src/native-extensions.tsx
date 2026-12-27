import type { ExtensionCatalogue, Json, PublicView } from '@kite-ai/client';
import { visualHistory, visualOwner } from '@kite-ai/client/visualize';
import { ActionInputForm, PublicViewCard } from '@kite-ai/ui';
import { NativeButton, VisualViewer } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type { NativeExtensionScope, NativeExtensionSubmission } from './extensions-bridge';
import type { NativeBridge, NativeCallerMetadata } from './native-bridge';
import { NativeDiagnostic, useNativeDiagnostics } from './native-diagnostics';
import { ExtensionReadError, readNativeExtensionBody } from './native-extension-read';
import { NativeExecutionResult, NativeExecutionResultRead } from './native-result';
import { type VisualHistoryPage, visualHistoryPage } from './visualize/bridge';

// Built-in commands have their own confirmation and permission flows. Do not
// expose their low-level command forms (or test connections) in a normal panel.
function sessionCatalogue(entries: ExtensionCatalogue[]) {
  return entries.flatMap((entry) => {
    if (!entry.extensionId.startsWith('builtin.'))
      return entry.actions.length || entry.queries.length ? [entry] : [];
    const queries = entry.queries.filter(
      (query) =>
        (entry.extensionId === 'builtin.planning' && query.id === 'planning.status') ||
        (entry.extensionId === visualOwner && query.id === visualHistory),
    );
    return queries.length ? [{ ...entry, actions: [], queries }] : [];
  });
}

export function NativeExtensions({
  bridge,
  scope,
  submissions = [],
  canRead = false,
  canInvoke = false,
}: {
  bridge: NativeBridge;
  scope: NativeExtensionScope;
  submissions?: readonly NativeCallerMetadata[];
  canRead?: boolean;
  canInvoke?: boolean;
}) {
  const settingsCopy = useTranslation('settings');
  const status = useTranslation('recovery');
  const native = useTranslation('native');
  const content = useTranslation('content');

  const diagnostics = useNativeDiagnostics();
  const [open, setOpen] = useState(false);
  const [catalogue, setCatalogue] = useState<ExtensionCatalogue[]>([]);
  const [views, setViews] = useState<PublicView[]>([]);
  const [designs, setDesigns] = useState<VisualHistoryPage>();
  const [observation, setObservation] = useState<number>();
  const [viewsObservation, setViewsObservation] = useState<number>();
  const [busy, setBusy] = useState(false);
  const activity = useTranslation('activity');
  const [error, setError] = useState<
    | ''
    | 'connectionCannotReadExtensions'
    | 'extensionLoadFailed'
    | 'extensionQueryFailed'
    | 'unknownOutcomeCheckOriginalCommand'
    | 'cannotVerifyOriginalCommand'
    | Error
  >('');
  const [result, setResult] = useState<NativeExtensionSubmission>();
  const [intent, setIntent] = useState<{ commandId: string; input: Json }>();
  const identity = JSON.stringify(scope),
    current = useRef(identity),
    epoch = useRef(0),
    locked = useRef(false);
  current.current = identity;
  const matches = (version: number) => current.current === identity && epoch.current === version;
  useEffect(
    () => () => {
      if (current.current === identity) current.current = '';
      epoch.current++;
      void bridge
        .request({ method: 'extensions.release', generation: scope.generation })
        .catch(() => {});
    },
    [bridge, scope.generation, identity],
  );
  async function load() {
    if (!canRead) {
      setError('connectionCannotReadExtensions');
      return;
    }
    const version = ++epoch.current;
    setBusy(true);
    setObservation(undefined);
    setViewsObservation(undefined);
    setError('');
    try {
      const body = await readNativeExtensionBody<ExtensionCatalogue>(
        bridge,
        {
          method: 'extensions.open',
          generation: scope.generation,
          readId: crypto.randomUUID(),
          viewSelection: scope.viewSelection,
          historyEpoch: scope.historyEpoch,
        },
        scope,
        'catalogue',
        () => matches(version),
      );
      if (matches(version)) {
        setCatalogue(diagnostics ? body.value : sessionCatalogue(body.value));
        setObservation(body.head.observationId);
      }
    } catch (cause) {
      if (matches(version))
        setError(cause instanceof ExtensionReadError ? cause : 'extensionLoadFailed');
    } finally {
      if (matches(version)) setBusy(false);
    }
  }
  async function query(extensionId: string, queryId: string, input: unknown) {
    if (!observation || locked.current) return;
    locked.current = true;
    const version = ++epoch.current,
      original = observation;
    setBusy(true);
    setObservation(undefined);
    setViewsObservation(undefined);
    setError('');
    try {
      const body = await readNativeExtensionBody<PublicView>(
        bridge,
        {
          method: 'extensions.query',
          generation: scope.generation,
          readId: crypto.randomUUID(),
          observationId: original,
          extensionId,
          queryId,
          input: input as Json,
        },
        scope,
        'views',
        () => matches(version),
      );
      if (matches(version)) {
        setDesigns(
          !diagnostics && extensionId === visualOwner && queryId === visualHistory
            ? visualHistoryPage(body.value, scope)
            : undefined,
        );
        setViews(body.value);
        setViewsObservation(body.head.observationId);
        setObservation(body.head.observationId);
      }
    } catch (cause) {
      if (matches(version))
        setError(cause instanceof ExtensionReadError ? cause : 'extensionQueryFailed');
    } finally {
      locked.current = false;
      if (matches(version)) setBusy(false);
    }
  }
  function matchesResult(value: NativeExtensionSubmission, commandId: string) {
    return (
      value.metadata.request.commandId === commandId &&
      value.metadata.request.kind === 'extension.invoke' &&
      value.metadata.scope.storeId === scope.storeId &&
      value.metadata.scope.sessionId === scope.sessionId &&
      value.metadata.scope.workspaceId === scope.workspaceId
    );
  }
  async function invoke(
    extensionId: string,
    actionId: string,
    definitionVersion: string,
    input: Json,
    viewIndex?: number,
    actionIndex?: number,
  ) {
    const authority = viewIndex === undefined ? observation : viewsObservation;
    if (!canInvoke || !authority || locked.current || intent) return;
    locked.current = true;
    const version = epoch.current,
      commandId = crypto.randomUUID();
    setIntent({ commandId, input });
    setResult(undefined);
    setBusy(true);
    setError('');
    try {
      const value = await bridge.request({
        method: 'extensions.invoke',
        generation: scope.generation,
        observationId: authority,
        commandId,
        extensionId,
        actionId,
        definitionVersion,
        input,
        ...(viewIndex !== undefined ? { viewIndex, actionIndex } : {}),
      });
      if (
        matches(version) &&
        value &&
        'metadata' in value &&
        value.kind === 'extensions.command' &&
        matchesResult(value, commandId)
      )
        setResult(value);
    } catch {
      if (matches(version)) setError('unknownOutcomeCheckOriginalCommand');
    } finally {
      locked.current = false;
      if (matches(version)) setBusy(false);
    }
  }
  async function lookup(commandId: string) {
    if (locked.current) return;
    locked.current = true;
    const version = epoch.current;
    setBusy(true);
    setError('');
    try {
      const value = await bridge.request({
        method: 'extensions.lookup',
        generation: scope.generation,
        commandId,
      });
      if (
        matches(version) &&
        value &&
        'metadata' in value &&
        value.kind === 'extensions.command' &&
        matchesResult(value, commandId)
      )
        setResult(value);
      else if (matches(version)) setError('cannotVerifyOriginalCommand');
    } catch {
      if (matches(version)) setError('cannotVerifyOriginalCommand');
    } finally {
      locked.current = false;
      if (matches(version)) setBusy(false);
    }
  }
  const records = submissions.filter(
    (value) =>
      value.request.kind === 'extension.invoke' &&
      (diagnostics || !value.request.extensionId?.startsWith('builtin.')) &&
      value.scope.storeId === scope.storeId &&
      value.scope.sessionId === scope.sessionId &&
      value.scope.workspaceId === scope.workspaceId,
  );
  const unsettled =
    !diagnostics &&
    records.some(
      (record) =>
        ['unknown', 'accepted', 'submitting'].includes(record.phase) &&
        !(
          result?.metadata.request.commandId === record.request.commandId &&
          ['succeeded', 'failed', 'cancelled', 'rejected'].includes(result.outcome)
        ),
    );
  return (
    <details
      aria-label={settingsCopy('extensions')}
      aria-busy={busy || undefined}
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next === open) return;
        setOpen(next);
        if (next) void load();
        else {
          epoch.current++;
          setBusy(false);
          setObservation(undefined);
          setViewsObservation(undefined);
          void bridge
            .request({ method: 'extensions.release', generation: scope.generation })
            .catch(() => {});
        }
      }}
    >
      <summary>{settingsCopy('extensions')}</summary>
      {open && (
        <>
          <NativeButton type="button" disabled={busy} onClick={() => void load()}>
            {settingsCopy('refreshExtensions')}
          </NativeButton>
          {error && (
            <p role="alert">
              {error instanceof ExtensionReadError
                ? activity(error.key)
                : error instanceof Error
                  ? error.message
                  : settingsCopy(error)}
            </p>
          )}
          {!busy && !error && catalogue.length === 0 && (
            <p>{settingsCopy('noExtensionsAvailableForThisChat')}</p>
          )}
          {catalogue.map((extension) => (
            <section key={`${extension.extensionId}/${extension.version}`}>
              <h3>
                {extension.extensionId === 'builtin.planning'
                  ? status('planResult')
                  : extension.extensionId === 'builtin.visualize'
                    ? status('designResult')
                    : extension.extensionId}
                <NativeDiagnostic> · {extension.version}</NativeDiagnostic>
              </h3>
              {!extension.actions.length && !extension.queries.length && (
                <p>{settingsCopy('noPublicActionsOrQueries')}</p>
              )}
              {extension.actions.map((action) => (
                <div key={action.id}>
                  <h4>{action.description || action.id}</h4>
                  <ActionInputForm
                    schema={action.inputSchema}
                    disabled={!canInvoke || busy || !observation || !!intent || unsettled}
                    submitLabel={settingsCopy('runAction')}
                    onSubmit={(input) =>
                      invoke(extension.extensionId, action.id, action.version, input as Json)
                    }
                  />
                </div>
              ))}
              {extension.queries.map((item) => (
                <div key={item.id}>
                  {(diagnostics || !extension.extensionId.startsWith('builtin.')) && (
                    <h4>{item.description || item.id}</h4>
                  )}
                  {!diagnostics && extension.extensionId.startsWith('builtin.') ? (
                    <NativeButton
                      type="button"
                      disabled={busy || !observation}
                      onClick={() => void query(extension.extensionId, item.id, {})}
                    >
                      {settingsCopy('readResult')}
                    </NativeButton>
                  ) : (
                    <ActionInputForm
                      schema={item.inputSchema}
                      disabled={busy || !observation}
                      submitLabel={settingsCopy('readResult')}
                      onSubmit={(input) => query(extension.extensionId, item.id, input)}
                    />
                  )}
                </div>
              ))}
            </section>
          ))}
          {designs && (
            <div>
              {!designs.rows.length && !designs.unavailable.length && <p>{status('noDesigns')}</p>}
              {designs.rows[0] && (
                <VisualViewer
                  key={designs.rows[0].id}
                  current={designs.rows[0]}
                  rows={designs.rows}
                  writeImage={window.kiteNative?.writeClipboardImage}
                />
              )}
              {designs.unavailable.length > 0 && <p role="alert">{status('readFailed')}</p>}
              {designs.next && (
                <NativeButton
                  type="button"
                  disabled={busy || !viewsObservation}
                  onClick={() => void query(visualOwner, visualHistory, { afterKey: designs.next })}
                >
                  {content('nextPage')}
                </NativeButton>
              )}
            </div>
          )}
          {views.map((view, viewIndex) =>
            !diagnostics &&
            view.extensionId === 'builtin.planning' &&
            view.contentType === 'builtin.planning.record' &&
            view.contentVersion === 1 &&
            view.payload === null ? (
              <p key={view.extensionId}>{native('noPlanYet')}</p>
            ) : designs?.rows.length || designs?.unavailable.length ? (
              <details key={view.extensionId}>
                <summary>{status('originalResult')}</summary>
                <PublicViewCard view={view} />
              </details>
            ) : designs ? null : (
              <PublicViewCard
                key={`${view.extensionId}/${viewIndex}`}
                view={view}
                onAction={
                  canInvoke &&
                  !busy &&
                  viewsObservation &&
                  !intent &&
                  !unsettled &&
                  (diagnostics || !view.extensionId.startsWith('builtin.'))
                    ? (action) =>
                        void invoke(
                          view.extensionId,
                          action.actionId,
                          action.definitionVersion,
                          action.input,
                          viewIndex,
                          view.actions.indexOf(action),
                        )
                    : undefined
                }
              />
            ),
          )}
          {intent && (
            <>
              <p>
                <NativeDiagnostic>
                  {settingsCopy('originalCommand')}
                  {intent.commandId}：
                </NativeDiagnostic>
                {diagnostics
                  ? (result?.outcome ?? 'unknown')
                  : status(result?.outcome ?? 'unknown')}
                {result?.outcome === 'accepted' ? settingsCopy('acceptedStillRunning') : ''}
              </p>
              <NativeDiagnostic>
                <NativeExecutionResult result={intent.input} />
              </NativeDiagnostic>
              {(diagnostics ||
                !result ||
                ['unknown', 'accepted', 'running'].includes(result.outcome)) && (
                <NativeButton
                  type="button"
                  disabled={busy}
                  onClick={() => void lookup(intent.commandId)}
                >
                  {settingsCopy('checkOriginalCommand')}
                </NativeButton>
              )}
              {result &&
                ['succeeded', 'failed', 'cancelled', 'rejected'].includes(result.outcome) && (
                  <NativeButton
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setIntent(undefined);
                      setResult(undefined);
                    }}
                  >
                    {settingsCopy('newAction')}
                  </NativeButton>
                )}
            </>
          )}
          {!intent && result && (
            <p role="status">
              <NativeDiagnostic>
                {settingsCopy('originalCommand')}
                {result.metadata.request.commandId}：
              </NativeDiagnostic>
              {diagnostics ? result.outcome : status(result.outcome)}
            </p>
          )}
          {result?.execution && !diagnostics && result.execution.resultRevision !== undefined && (
            <NativeExecutionResultRead
              key={JSON.stringify([result.execution.id, result.execution.resultRevision])}
              bridge={bridge}
              generation={scope.generation}
              viewSelection={scope.viewSelection}
              historyEpoch={scope.historyEpoch}
              executionId={result.execution.id}
              resultRevision={result.execution.resultRevision}
              model={false}
            />
          )}
          {records
            .filter(() => !intent)
            .map((record) => (
              <p key={record.request.commandId}>
                <NativeDiagnostic>{record.request.commandId} · </NativeDiagnostic>
                {!diagnostics &&
                  [record.request.extensionId, record.request.actionId]
                    .filter(Boolean)
                    .join(' · ')}{' '}
                {diagnostics
                  ? record.phase
                  : status(
                      result?.metadata.request.commandId === record.request.commandId
                        ? result.outcome
                        : record.phase === 'applied'
                          ? 'accepted'
                          : record.phase,
                    )}{' '}
                <NativeButton
                  type="button"
                  disabled={busy}
                  onClick={() => void lookup(record.request.commandId)}
                >
                  {settingsCopy('checkOriginalCommand')}
                </NativeButton>
              </p>
            ))}
        </>
      )}
    </details>
  );
}
