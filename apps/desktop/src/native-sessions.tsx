import { NativeButton } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type {
  NativeBridge,
  NativeResult,
  NativeSelection,
  NativeSessionFacts,
  NativeSessionSubmission,
} from './native-bridge';

export function NativeSessionPanel({
  bridge,
  generation,
  selection,
  submissions,
  onRefresh,
  onDeleteResult,
  onSelect,
}: {
  bridge: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  submissions: readonly NativeSessionSubmission[];
  onRefresh: () => Promise<unknown>;
  onDeleteResult?: (message: string) => void;
  onSelect: (sessionId: string) => Promise<unknown>;
}) {
  const uiText = useTranslation('activity');

  const identity = `${generation}/${selection?.storeId}/${selection?.session.id}/${selection?.viewSelection}`;
  const current = useRef(identity);
  current.current = identity;
  const [facts, setFacts] = useState<NativeSessionFacts>(),
    [title, setTitle] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState('');
  const flight = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A scope change clears the old observation without requiring a remount.
  useEffect(() => {
    setFacts(undefined);
    setTitle('');
    setConfirmed(false);
    setError('');
  }, [identity]);
  useEffect(() => {
    if (selection?.permissionUnavailable && !selection.viewLoading) setFacts(undefined);
  }, [selection?.permissionUnavailable, selection?.viewLoading]);
  const unresolved = submissions.some((entry) =>
    ['saved', 'submitting', 'unknown'].includes(entry.phase),
  );
  const readonly =
    !selection ||
    selection.permissionUnavailable ||
    selection.session.parentSessionId !== null ||
    selection.session.deletedAt !== null;
  async function action(
    run: () => Promise<NativeResult>,
    mutation?: NativeSessionSubmission['kind'],
  ) {
    if (flight.current) return;
    const original = identity;
    flight.current = true;
    setPending(true);
    setError('');
    try {
      const result = await run();
      if (mutation === 'delete' && onDeleteResult) {
        const command =
          result && 'kind' in result && result.kind === 'session.delete' && 'status' in result
            ? result
            : undefined;
        onDeleteResult(
          uiText(
            command?.status === 'applied'
              ? 'chatDeleted'
              : command?.status === 'rejected'
                ? 'cannotCompleteChatActionRightNowCheck'
                : 'chatActionUnconfirmedCheckTheProjectSidebar',
          ),
        );
      }
    } catch (cause) {
      if (mutation === 'delete')
        onDeleteResult?.(uiText('chatActionUnconfirmedCheckTheProjectSidebar'));
      if (current.current === original) {
        const code =
          (cause as { code?: string; message?: string }).code ?? (cause as Error).message;
        setError(/^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code! : 'session_unavailable');
      }
    } finally {
      flight.current = false;
      setPending(false);
      if (mutation) {
        if (current.current === original) {
          setFacts(undefined);
          setConfirmed(false);
        }
        await onRefresh();
      }
    }
  }
  return (
    <section aria-label={uiText('manageChat')}>
      {selection && (
        <>
          <NativeButton
            type="button"
            disabled={pending}
            onClick={() =>
              void action(async () => {
                setFacts(undefined);
                const original = identity,
                  result = await bridge.request({
                    method: 'session.observe',
                    generation,
                    sessionId: selection.session.id,
                  });
                if (current.current !== original) return null;
                if (
                  !result ||
                  !('observationId' in result) ||
                  !('session' in result) ||
                  result.session.id !== selection.session.id
                )
                  throw Error('session_scope_mismatch');
                setFacts(result);
                setTitle(result.session.title);
                return result;
              })
            }
          >
            {uiText('readCurrentChatManagementDetails')}
          </NativeButton>
          {readonly && <p>{uiText('chatManagementIsReadOnlyChildChat')}</p>}
          {facts && (
            <>
              <p>
                {uiText('originalChat')}
                {facts.session.id} {uiText('originalStore')}
                {selection.storeId} {uiText('controlRevision')} {facts.session.controlRevision}{' '}
                {uiText('sessionsContext')}
                {facts.session.contextSelectionId}
              </p>
              <label>
                {uiText('chatName')}
                <input
                  aria-label={uiText('chatManagementName')}
                  value={title}
                  disabled={pending || unresolved || readonly}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              {!readonly && (
                <>
                  <NativeButton
                    type="button"
                    disabled={pending || unresolved || !title.trim()}
                    onClick={() =>
                      void action(
                        () =>
                          bridge.request({
                            method: 'session.rename',
                            generation,
                            observationId: facts.observationId,
                            title,
                          }),
                        'rename',
                      )
                    }
                  >
                    {uiText('saveCurrentChatName')}
                  </NativeButton>
                  {selection.canReadContext && (
                    <>
                      <p>{uiText('branchingCopiesTheSelectedHistoryExtensionState')}</p>
                      <NativeButton
                        type="button"
                        disabled={pending || unresolved || !title.trim()}
                        onClick={() =>
                          void action(
                            () =>
                              bridge.request({
                                method: 'session.fork',
                                generation,
                                observationId: facts.observationId,
                                title,
                              }),
                            'fork',
                          )
                        }
                      >
                        {uiText('branchFromSelectedContext')}
                      </NativeButton>
                    </>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      disabled={pending || unresolved}
                      onChange={(event) => setConfirmed(event.target.checked)}
                    />
                    {uiText('iConfirmDeletionTheServiceRequestsCancellation')}
                  </label>
                  <p>{uiText('deletingHidesTheChatAndRequestsThat')}</p>
                  <NativeButton
                    type="button"
                    disabled={pending || unresolved || !confirmed}
                    onClick={() =>
                      void action(
                        () =>
                          bridge.request({
                            method: 'session.delete',
                            generation,
                            observationId: facts.observationId,
                          }),
                        'delete',
                      )
                    }
                  >
                    {uiText('deleteCurrentChat')}
                  </NativeButton>
                </>
              )}
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert">
          {uiText('chatActionUnconfirmed')}
          {error}
          {uiText('keepTheOriginalIntentAndVerifyIt')}
        </p>
      )}
      {submissions.map((entry) => (
        <div key={entry.intent.commandId}>
          <p>
            {uiText('originalChat')}
            {entry.sessionId} {uiText('originalStore')}
            {entry.intent.expectedStoreId} {uiText('originalCommand')} {entry.intent.commandId} ·{' '}
            {entry.kind}：{entry.phase}
            {entry.error ? ` · ${entry.error}` : ''}
          </p>
          {entry.omittedExtensionState && (
            <p>{uiText('branchConfirmedExtensionStateWasNotCopied')}</p>
          )}
          {entry.kind === 'delete' && entry.phase === 'applied' && (
            <p>{uiText('deletionRequestedShutdownOfAllExecutionResources')}</p>
          )}
          {entry.kind === 'fork' && entry.phase === 'applied' && entry.newSessionId && (
            <NativeButton type="button" onClick={() => void onSelect(entry.newSessionId!)}>
              {uiText('openConfirmedBranch')}
            </NativeButton>
          )}
          {entry.phase === 'unknown' && (
            <NativeButton
              type="button"
              disabled={pending}
              onClick={() =>
                void action(
                  () =>
                    bridge.request({
                      method: 'lookupSessionMutation',
                      generation,
                      commandId: entry.intent.commandId,
                    }),
                  entry.kind,
                )
              }
            >
              {uiText('checkOriginalChatAction')}
            </NativeButton>
          )}
        </div>
      ))}
    </section>
  );
}
