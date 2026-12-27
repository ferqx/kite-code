import type { FileCheckpointPage, Message } from '@kite-ai/client';
import type { FileRecoveryIntent } from '@kite-ai/client/file-recovery-intent';
import { NativeButton } from '@kite-ai/ui/desktop';
import { currentLanguage, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type { NativeBridge, NativeFileRecoveryObservation, NativeSelection } from './native-bridge';
import { NativeDiagnostic, useNativeDiagnostics } from './native-diagnostics';
import { desktopUserText } from './native-presentation';

export function NativeFileRecoveryPanel({
  bridge,
  generation,
  selection,
  messages,
  submissions,
  onRefresh,
  onSelect,
}: {
  bridge: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  messages?: ReadonlyMap<string, Message>;
  submissions: readonly FileRecoveryIntent[];
  onRefresh: () => Promise<unknown>;
  onSelect: (id: string) => Promise<unknown>;
}) {
  const localize = useTranslation('content');
  const t = useTranslation('recovery');

  const diagnostics = useNativeDiagnostics();
  function pointLabel(item: FileCheckpointPage['payload']['items'][number]) {
    const { triggerMessageId, triggerSeq, sessionId } = item.checkpoint.boundary;
    const trigger = messages?.get(triggerMessageId);
    const source =
      trigger?.sessionId === sessionId && trigger.seq === triggerSeq && trigger.role === 'user'
        ? trigger
        : undefined;
    const recorded = item.recordedAt ?? source?.createdAt;
    const text = source && !source.deferredText ? desktopUserText(source.content).trim() : '';
    return [
      recorded != null && new Date(recorded).toLocaleString(currentLanguage()),
      t('turn', { seq: triggerSeq }),
      text.length > 60 ? `${text.slice(0, 60)}…` : text,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const identity = JSON.stringify([
    generation,
    selection?.viewSelection,
    selection?.storeId,
    selection?.session.id,
    selection?.session.contextSelectionId,
    selection?.session.controlRevision,
  ]);
  const current = useRef(identity);
  current.current = identity;
  const read = useRef<string | undefined>(undefined),
    revision = useRef(0),
    flight = useRef(false);
  const [open, setOpen] = useState(false),
    [page, setPage] = useState<FileCheckpointPage>(),
    [facts, setFacts] = useState<NativeFileRecoveryObservation>(),
    [editedPoint, setEditedPoint] = useState<string>(),
    [scope, setScope] = useState<FileRecoveryIntent['scope']>('session'),
    [title, setTitle] = useState(localize('restoredChat')),
    [confirmed, setConfirmed] = useState(false),
    [pending, setPending] = useState(false),
    [receipt, setReceipt] = useState<FileRecoveryIntent>(),
    [error, setError] = useState('');
  function cancel() {
    const id = read.current;
    read.current = undefined;
    revision.current++;
    setFacts(undefined);
    setEditedPoint(undefined);
    setConfirmed(false);
    if (id)
      void bridge.request({ method: 'fileRecovery.close', generation, readId: id }).catch(() => {});
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: Current observation authority changes with this full identity.
  useEffect(() => {
    current.current = identity;
    cancel();
    setPage(undefined);
    setError('');
    setPending(false);
    setReceipt(undefined);
    return () => {
      current.current = '';
      revision.current++;
      const id = read.current;
      read.current = undefined;
      if (id)
        void bridge
          .request({ method: 'fileRecovery.close', generation, readId: id })
          .catch(() => {});
    };
  }, [identity]);
  const readonly =
    !selection ||
    selection.permissionUnavailable ||
    selection.workspaceUnavailable ||
    selection.viewLoading ||
    selection.session.parentSessionId !== null ||
    selection.session.deletedAt !== null;
  async function action(run: () => Promise<unknown>, mutation = false) {
    if (flight.current) return;
    flight.current = true;
    setPending(true);
    setError('');
    const original = current.current;
    try {
      await run();
    } catch (cause) {
      if (current.current === original) {
        if (mutation) cancel();
        const code =
          (cause as { code?: string; message?: string }).code ?? (cause as Error).message;
        setError(
          /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '')
            ? code!
            : mutation
              ? 'restore_unconfirmed'
              : 'file_recovery_unavailable',
        );
      }
    } finally {
      flight.current = false;
      if (current.current) setPending(false);
      if (mutation && current.current === original) {
        try {
          await onRefresh();
        } catch {
          if (current.current === original) setError('restore_unconfirmed');
        }
      }
    }
  }
  async function list(afterKey?: string) {
    cancel();
    const id = crypto.randomUUID();
    read.current = id;
    const original = current.current;
    const value = await bridge.request({
      method: 'fileRecovery.list',
      generation,
      readId: id,
      ...(afterKey ? { afterKey } : {}),
    });
    if (
      current.current === original &&
      read.current === id &&
      value &&
      'payload' in value &&
      'items' in value.payload
    ) {
      const next = value as FileCheckpointPage;
      if (
        next.sessionId !== selection?.session.id ||
        next.storeId !== selection.storeId ||
        next.workspaceId !== selection.session.workspaceId
      )
        throw Error('file_recovery_observation_changed');
      setPage((previous) =>
        afterKey && previous && !diagnostics
          ? {
              ...next,
              payload: {
                ...next.payload,
                items: [
                  ...new Map(
                    [...previous.payload.items, ...next.payload.items].map((item) => [
                      item.checkpoint.id,
                      item,
                    ]),
                  ).values(),
                ],
              },
            }
          : next,
      );
    }
  }
  async function detail(pointId: string) {
    cancel();
    const id = crypto.randomUUID();
    read.current = id;
    const original = current.current,
      value = await bridge.request({
        method: 'fileRecovery.detail',
        generation,
        readId: id,
        pointId,
        inputRevision: revision.current,
      });
    if (
      current.current === original &&
      read.current === id &&
      value &&
      'kind' in value &&
      value.kind === 'fileRecovery.observation' &&
      'detail' in value &&
      'boundary' in value
    ) {
      if (
        value.boundary.sessionId !== selection?.session.id ||
        value.boundary.storeId !== selection.storeId ||
        value.boundary.contextSelectionId !== selection.session.contextSelectionId ||
        value.boundary.checkpoint.id !== pointId
      )
        throw Error('file_recovery_observation_changed');
      setFacts(value);
    }
  }
  const conflict =
    scope !== 'session' &&
    facts?.detail.payload.files.some(
      (file) => file.status === 'conflict' || file.status === 'unavailable',
    );
  const rows = new Map(
    [...(receipt ? [receipt] : []), ...submissions].map((intent) => [
      intent.code?.request.commandId ?? intent.fork!.request.commandId,
      intent,
    ]),
  );
  const unresolved =
    !diagnostics &&
    [...rows.values()].some((intent) =>
      [intent.code, intent.fork].some(
        (leg) => leg && ['unknown', 'prepared', 'pending', 'submitting'].includes(leg.phase),
      ),
    );
  return (
    <section aria-label={localize('restoreFileCheckpoint')} aria-busy={pending || undefined}>
      <NativeButton
        type="button"
        aria-label={localize('fileCheckpoints')}
        aria-expanded={open}
        onClick={() => {
          cancel();
          setOpen(!open);
          if (!diagnostics && !open && !readonly && !pending) void action(() => list());
        }}
      >
        {localize('fileCheckpoints')}
      </NativeButton>
      {open && (
        <>
          {(diagnostics || !page || !page.payload.items.length || !!error) && (
            <NativeButton
              type="button"
              disabled={readonly || pending}
              onClick={() => void action(() => list())}
            >
              {localize('loadCheckpoints')}
            </NativeButton>
          )}
          {page && page.payload.items.length === 0 && !pending && <p>{t('empty')}</p>}
          {page?.payload.items.map((item) => (
            <NativeButton
              type="button"
              key={item.checkpoint.id}
              disabled={readonly || pending}
              aria-pressed={(facts?.boundary.checkpoint.id ?? editedPoint) === item.checkpoint.id}
              onClick={() => void action(() => detail(item.checkpoint.id))}
            >
              {diagnostics ? `${localize('checkpoint')} ${item.checkpoint.id}` : pointLabel(item)}
            </NativeButton>
          ))}
          {page?.payload.nextAfterKey && (
            <NativeButton
              type="button"
              disabled={readonly || pending}
              onClick={() => void action(() => list(page.payload.nextAfterKey!))}
            >
              {diagnostics ? localize('nextPage') : t('morePoints')}
            </NativeButton>
          )}
          {(diagnostics || !!page?.payload.items.length) && (
            <>
              <label>
                {localize('restoreScope')}
                <select
                  disabled={pending}
                  data-slot="native-select"
                  aria-label={localize('restoreScope')}
                  value={scope}
                  onChange={(event) => {
                    const point = facts?.boundary.checkpoint.id ?? editedPoint;
                    cancel();
                    setScope(event.target.value as FileRecoveryIntent['scope']);
                    if (!diagnostics && point) void action(() => detail(point));
                  }}
                >
                  <optgroup label="">
                    <option value="session">{localize('chatOnly')}</option>
                    <option value="code">{localize('codeOnly')}</option>
                    <option value="both">{localize('codeAndChat')}</option>
                  </optgroup>
                </select>
              </label>
              {(diagnostics || scope !== 'code') && (
                <label>
                  {localize('newChatTitle')}
                  <input
                    disabled={pending}
                    aria-label={localize('restoredChatTitle')}
                    value={title}
                    onChange={(event) => {
                      cancel();
                      if (!diagnostics)
                        setEditedPoint(facts?.boundary.checkpoint.id ?? editedPoint);
                      setTitle(event.target.value);
                    }}
                  />
                </label>
              )}
            </>
          )}
          {editedPoint && (
            <NativeButton
              type="button"
              disabled={pending || readonly || !title.trim()}
              onClick={() => void action(() => detail(editedPoint))}
            >
              {t('reviewRestore')}
            </NativeButton>
          )}
          {facts && (
            <div className="restore-selection">
              <NativeDiagnostic>
                {' '}
                <p>
                  {localize('currentSource')} {facts.boundary.sessionId} {localize('select')}{' '}
                  {facts.boundary.contextSelectionId}
                </p>
                <p>
                  {localize('originalCheckpoint')} {facts.boundary.checkpoint.boundary.storeId}/
                  {facts.boundary.checkpoint.boundary.sessionId}
                </p>
              </NativeDiagnostic>
              {(diagnostics || scope !== 'session') &&
                facts.detail.payload.files.map((file) => (
                  <p key={file.path}>
                    {file.path} · {diagnostics ? file.status : t(file.status)}
                    {diagnostics && file.reason ? ` · ${file.reason}` : ''}
                  </p>
                ))}
              <label>
                <input
                  type="checkbox"
                  disabled={pending || conflict || unresolved}
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                {diagnostics || scope === 'session'
                  ? localize('confirmScopeAndCheckpoint')
                  : t('restoreRisk')}
              </label>
              <NativeButton
                type="button"
                disabled={
                  readonly ||
                  pending ||
                  conflict ||
                  unresolved ||
                  !confirmed ||
                  (scope !== 'code' && !title.trim())
                }
                onClick={() =>
                  void action(async () => {
                    const original = current.current,
                      input = revision.current;
                    const value = await bridge.request({
                      method: 'fileRecovery.begin',
                      generation,
                      observationId: facts.observationId,
                      scope,
                      title: scope === 'code' ? localize('restoredChat') : title,
                      inputRevision: facts.inputRevision,
                    });
                    const live = current.current === original && revision.current === input;
                    if (live) cancel();
                    if (
                      live &&
                      value &&
                      'version' in value &&
                      'fork' in value &&
                      value.version === 1
                    )
                      setReceipt(value);
                    if (
                      live &&
                      value &&
                      'version' in value &&
                      value.version === 1 &&
                      'fork' in value &&
                      value.fork?.phase === 'succeeded'
                    )
                      await onSelect(value.fork.request.newSessionId);
                  }, true)
                }
              >
                {localize('restore')}
              </NativeButton>
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert">
          {error === 'file_recovery_code_changed' || error === 'file_recovery_code_unconfirmed'
            ? localize('filesNoLongerMatchTheConfirmedCode')
            : diagnostics
              ? error
              : error === 'file_recovery_observation_changed'
                ? t('stale')
                : error === 'restore_unconfirmed'
                  ? t('requestFailed')
                  : t('readFailed')}
        </p>
      )}
      {[...rows.values()].map((intent) => {
        const id = intent.code?.request.commandId ?? intent.fork!.request.commandId,
          foreign = intent.storeId !== selection?.storeId;
        return (
          <div key={id}>
            {!diagnostics && (
              <p>
                {t('turn', { seq: intent.checkpoint.boundary.triggerSeq })}
                {intent.code && ` ${localize('fileRecoveryCode')} ${t(intent.code.phase)}`}
                {intent.fork && ` ${localize('chat')} ${t(intent.fork.phase)}`}
              </p>
            )}
            {diagnostics && (
              <p>
                {localize('savedRestore')}
                <NativeDiagnostic> {id}</NativeDiagnostic> · {intent.scope}{' '}
                {localize('fileRecoveryCode')} {intent.code?.phase ?? localize('none')}{' '}
                {localize('chat')} {intent.fork?.phase ?? localize('none')}
                {foreign ? localize('externalStoreReadOnly') : ''}
              </p>
            )}
            {(diagnostics ||
              [intent.code?.phase, intent.fork?.phase].some((phase) =>
                ['prepared', 'submitting', 'pending', 'unknown'].includes(phase ?? ''),
              )) && (
              <NativeButton
                type="button"
                disabled={pending || foreign}
                onClick={() =>
                  void action(async () => {
                    const readId = crypto.randomUUID();
                    cancel();
                    read.current = readId;
                    const reply = await bridge.request({
                      method: 'fileRecovery.lookup',
                      generation,
                      intentId: id,
                      readId,
                    });
                    if (
                      read.current === readId &&
                      reply &&
                      'version' in reply &&
                      'fork' in reply &&
                      reply.version === 1
                    )
                      setReceipt(reply);
                  }, true)
                }
              >
                {localize('checkOriginalRestore')}
              </NativeButton>
            )}
            {intent.scope === 'both' &&
              intent.code?.phase === 'succeeded' &&
              intent.fork?.phase === 'not_started' && (
                <NativeButton
                  type="button"
                  disabled={
                    pending || readonly || foreign || selection?.session.id !== intent.sessionId
                  }
                  onClick={() =>
                    void action(async () => {
                      const original = current.current,
                        input = revision.current;
                      const value = await bridge.request({
                        method: 'fileRecovery.continue',
                        generation,
                        intentId: id,
                      });
                      if (
                        current.current === original &&
                        revision.current === input &&
                        value &&
                        'version' in value &&
                        value.version === 1 &&
                        'fork' in value &&
                        value.fork?.phase === 'succeeded'
                      )
                        await onSelect(value.fork.request.newSessionId);
                    }, true)
                  }
                >
                  {localize('continueOriginalChatBranch')}
                </NativeButton>
              )}
            {intent.fork?.phase === 'succeeded' && (
              <NativeButton
                type="button"
                disabled={foreign || pending}
                onClick={() => void onSelect(intent.fork!.request.newSessionId)}
              >
                {localize('openRestoredChat')}
              </NativeButton>
            )}
          </div>
        );
      })}
    </section>
  );
}
