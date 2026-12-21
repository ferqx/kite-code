import { ContextPanel, ContextSubmissionNotice } from '@kite-ai/ui';
import { NativeButton } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import type { ContextSubmission } from './controller';
import type {
  NativeBridge,
  NativeCompressionSubmission,
  NativeContextFacts,
  NativeSelection,
} from './native-bridge';
import {
  compressionFailureReason,
  compressionInFlight,
  manualCompressionAdmission,
  manualCompressionFailure,
} from './native-compression-status';
import { NativeDiagnostic, useNativeDiagnostics } from './native-diagnostics';
import type { NativeModelChoice } from './native-model-picker';

/** This view forwards the shared Include scope unchanged; it never chooses an active Run. */
export function NativeContextView({
  bridge,
  generation,
  selection,
  submissions = [],
  compressionSubmissions = [],
  compressionModel,
  compressionModelUnavailable = false,
  onInspectModel,
  onRefresh,
}: {
  bridge: NativeBridge;
  generation: number;
  selection: NativeSelection;
  submissions?: readonly ContextSubmission[];
  compressionSubmissions?: readonly NativeCompressionSubmission[];
  compressionModel?: NativeModelChoice;
  compressionModelUnavailable?: boolean;
  onInspectModel?: (executionId: string) => void;
  onRefresh: () => Promise<unknown>;
}) {
  const uiText = useTranslation('activity');

  const diagnostics = useNativeDiagnostics();
  const failure = (cause: unknown) => {
    const value =
      (cause as { code?: string; message?: string } | undefined)?.code ??
      (cause as { message?: string } | undefined)?.message;
    const code = value && /^[a-z][a-z0-9_]{0,80}$/.test(value) ? value : 'context_unavailable';
    return uiText('contextReadOnlyOriginalSelectionAndCommands', [code]);
  };
  const [facts, setFacts] = useState<NativeContextFacts>(),
    [focus, setFocus] = useState(''),
    [error, setError] = useState(''),
    [reading, setReading] = useState(false);
  const identity = `${generation}/${selection.storeId}/${selection.session.id}/${selection.viewSelection}`;
  const current = useRef(identity),
    mutation = useRef(false),
    readId = useRef<string | undefined>(undefined),
    readSequence = useRef(0);
  current.current = identity;
  // biome-ignore lint/correctness/useExhaustiveDependencies: The identity invalidates this view even when the component is not remounted.
  useEffect(() => {
    setFacts(undefined);
    setFocus('');
    setError('');
    setReading(false);
    readSequence.current++;
    return () => {
      readSequence.current++;
      if (readId.current)
        void bridge
          .request({ method: 'context.close', generation, readId: readId.current })
          .catch(() => {});
      readId.current = undefined;
    };
  }, [bridge, generation, identity]);
  useEffect(() => {
    if (selection.permissionUnavailable && !selection.viewLoading) setFacts(undefined);
  }, [selection.permissionUnavailable, selection.viewLoading]);
  async function read(next = false) {
    if (reading || !selection.canReadContext) return;
    const original = identity,
      sequence = ++readSequence.current,
      id = crypto.randomUUID();
    readId.current = id;
    setReading(true);
    setFacts(undefined);
    setError('');
    try {
      const value = await bridge.request({
        method: next ? 'context.next' : 'context.read',
        generation,
        sessionId: selection.session.id,
        readId: id,
      });
      if (original !== current.current || sequence !== readSequence.current) return;
      if (
        !value ||
        !('observationId' in value) ||
        !('page' in value) ||
        !('historicalResults' in value) ||
        !('selection' in value.page) ||
        value.page.selection.sessionId !== selection.session.id
      )
        throw Error('context_scope_mismatch');
      setFacts({
        observationId: value.observationId,
        page: value.page,
        historicalResults: value.historicalResults,
      });
    } catch (cause) {
      if (original === current.current && sequence === readSequence.current)
        setError(failure(cause));
    } finally {
      if (original === current.current && sequence === readSequence.current) setReading(false);
    }
  }
  async function nextResults() {
    if (!facts || reading || facts.historicalResults.nextIndex === null) return;
    const original = identity,
      sequence = ++readSequence.current,
      observationId = facts.observationId;
    setReading(true);
    setError('');
    try {
      const value = await bridge.request({
        method: 'context.results.next',
        generation,
        observationId,
      });
      if (original !== current.current || sequence !== readSequence.current) return;
      if (
        !value ||
        !('observationId' in value) ||
        value.observationId !== observationId ||
        !('historicalResults' in value)
      )
        throw Error('context_scope_mismatch');
      setFacts((previous) =>
        previous?.observationId === observationId
          ? { ...previous, historicalResults: value.historicalResults }
          : previous,
      );
    } catch (cause) {
      if (original === current.current && sequence === readSequence.current)
        setError(failure(cause));
    } finally {
      if (original === current.current && sequence === readSequence.current) setReading(false);
    }
  }
  async function mutate(action: () => Promise<unknown>, describeFailure = failure) {
    if (mutation.current) return;
    mutation.current = true;
    const original = identity;
    setError('');
    try {
      await action();
    } catch (cause) {
      if (original === current.current) setError(describeFailure(cause));
    } finally {
      mutation.current = false;
      if (original === current.current) setFacts(undefined);
      await onRefresh();
    }
  }
  const unresolved = submissions.some(
    (value) =>
      value.sessionId === selection.session.id &&
      value.intent.expectedStoreId === selection.storeId &&
      ['saved', 'submitting', 'unknown', 'queued'].includes(value.phase),
  );
  const writable =
    !unresolved && !selection.permissionUnavailable && !selection.workspaceUnavailable;
  const canCompress = !unresolved && !selection.permissionUnavailable;
  const scopedCompression = compressionSubmissions.filter(
    (value) =>
      value.sessionId === selection.session.id &&
      value.intent.expectedStoreId === selection.storeId,
  );
  const pendingCompression = scopedCompression.find(compressionInFlight);
  const retryCompression =
    pendingCompression?.kind === 'compress' &&
    !pendingCompression.run?.isActive &&
    (pendingCompression.phase === 'unknown' || pendingCompression.phase === 'accepted');
  const active = selection.runs.filter((run) => run.isActive);
  const compressionBlocker = manualCompressionAdmission(selection).blocker;
  const busy =
    selection.runs.some((run) => run.isActive) ||
    selection.executions.some((execution) =>
      ['planned', 'dispatching', 'running', 'outcome_unknown'].includes(execution.status),
    );
  return (
    <section aria-label={uiText('selectedContext')} aria-busy={reading || undefined}>
      {selection.canReadContext ? (
        <NativeButton type="button" disabled={reading} onClick={() => void read()}>
          {uiText('loadSelectedContext')}
        </NativeButton>
      ) : (
        <p>{uiText('contextFeaturesUnavailableReadOnly')}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {facts && (
        <section aria-label={uiText('manualContextCompaction')}>
          {facts.page.compression ? (
            <div>
              <NativeDiagnostic>
                {' '}
                <p>
                  {uiText('activeCompactionRecord')}
                  {facts.page.compression.id} {uiText('originalStore')}{' '}
                  {facts.page.compression.originStoreId} {uiText('contextOriginalChat')}{' '}
                  {facts.page.compression.originSessionId}
                </p>
                <p>
                  {uiText('throughMessage')}
                  {facts.page.compression.coveredThroughSeq} {uiText('publicationSequence')}{' '}
                  {facts.page.compression.publishedSeq} {uiText('previousRecord')}{' '}
                  {facts.page.compression.previousCompressionId ?? uiText('none')}
                </p>
                <p>
                  {uiText('actualModelExecution')}
                  {facts.page.compression.modelExecutionId} {uiText('originalTurn')}{' '}
                  {facts.page.compression.runId} ·{' '}
                  {facts.page.compression.trigger === 'manual'
                    ? uiText('manualRequest')
                    : uiText('automaticRequest')}
                </p>
              </NativeDiagnostic>
              {onInspectModel &&
                facts.page.compression.originSessionId === selection.session.id && (
                  <NativeButton
                    type="button"
                    onClick={() => onInspectModel(facts.page.compression!.modelExecutionId)}
                  >
                    {uiText('viewOriginalModelInputForCompaction')}
                  </NativeButton>
                )}
            </div>
          ) : (
            <p>{uiText('noActiveCheckpointResetRequiresNoModel')}</p>
          )}
          <p>{uiText('onlyFutureInputsAreAffectedHistoryAnd')}</p>
          <label>
            {uiText('fullCompactionGuidance')}
            <textarea
              aria-label={uiText('fullCompactionGuidance')}
              value={focus}
              onChange={(event) => setFocus(event.target.value)}
            />
          </label>
          {canCompress && selection.session.parentSessionId === null && (
            <>
              <NativeButton
                type="button"
                disabled={
                  !!compressionBlocker ||
                  (!!pendingCompression && !retryCompression) ||
                  (compressionModelUnavailable && !retryCompression)
                }
                onClick={() =>
                  void mutate(
                    () =>
                      bridge.request({
                        method: 'context.compress',
                        generation,
                        observationId: facts.observationId,
                        focus,
                        ...compressionModel,
                      }),
                    (cause) => manualCompressionFailure(cause).message,
                  )
                }
              >
                {uiText('requestManualCompaction')}
              </NativeButton>
              <NativeButton
                type="button"
                disabled={!writable || busy || !!pendingCompression}
                onClick={() =>
                  void mutate(() =>
                    bridge.request({
                      method: 'context.resetCompression',
                      generation,
                      observationId: facts.observationId,
                    }),
                  )
                }
              >
                {uiText('checkAndResetCheckpoint')}
              </NativeButton>
            </>
          )}
          {selection.session.parentSessionId !== null ? (
            <p>{uiText('childChatIsReadOnlyReturnTo')}</p>
          ) : compressionBlocker ? (
            <p>{manualCompressionFailure(compressionBlocker, true).message}</p>
          ) : busy ? (
            <p>{uiText('cannotResetWhileToolReadsRemainUnverified')}</p>
          ) : null}
        </section>
      )}
      {scopedCompression.map((value) => {
        const manual = value.kind === 'compress';
        const runReason = manual ? compressionFailureReason(value.run?.reason) : value.run?.reason;
        const feedback =
          manual && value.phase === 'failed'
            ? manualCompressionFailure(value.command?.receipt ?? value.error, true).message
            : manual && value.command?.dispatchFailure
              ? manualCompressionFailure(value.command.dispatchFailure).message
              : value.error
                ? uiText('actionUnconfirmedOrFailedServiceRetainsHistory', [value.error])
                : undefined;
        return (
          <div key={value.intent.commandId}>
            <p>
              <NativeDiagnostic>
                {uiText('originalCompactionCommand')}
                {value.intent.commandId} {uiText('contextOriginalChat')}
                {value.sessionId} ·{' '}
              </NativeDiagnostic>
              {value.kind === 'compress' ? uiText('manualCompaction') : uiText('compactionReset')}：
              {value.phase} {uiText('fullGuidance')} {value.intent.focusBytes} {uiText('bytes')}
            </p>
            {value.run && (
              <p>
                {uiText('originalCompactionTurn')}
                {value.run.status}
                {runReason ? `（${runReason}）` : ''}
                {uiText('thisIsTheActualExecutionRecord')}
              </p>
            )}
            {feedback && feedback !== error && <p role="alert">{feedback}</p>}
            <NativeButton
              type="button"
              onClick={() =>
                void mutate(() =>
                  bridge.request({
                    method: 'lookupCompression',
                    generation,
                    commandId: value.intent.commandId,
                  }),
                )
              }
            >
              {uiText('checkOriginalCompactionCommandAndRun')}
            </NativeButton>
          </div>
        );
      })}
      {facts && (
        <section aria-label={uiText('pastTaskResults')}>
          <p>
            {uiText('pastResultsSnapshot')}
            {facts.historicalResults.total} {uiText('itemsShowing')}{' '}
            {facts.historicalResults.executions.length
              ? `${facts.historicalResults.startIndex + 1}–${facts.historicalResults.startIndex + facts.historicalResults.executions.length}`
              : '0'}{' '}
            {uiText('itemsReadingDoesNotRerunTasksExplicitly')}
          </p>
          {facts.historicalResults.nextIndex !== null && (
            <NativeButton type="button" disabled={reading} onClick={() => void nextResults()}>
              {uiText('loadMorePastResults')}
            </NativeButton>
          )}
        </section>
      )}
      {facts && (
        <ContextPanel
          context={facts.page}
          history={facts.historicalResults.executions}
          storeId={selection.storeId}
          activeRun={active.length === 1 ? active[0] : undefined}
          busy={busy || unresolved}
          onNextPage={() => read(true)}
          onRewind={
            writable
              ? (boundary) =>
                  mutate(() =>
                    bridge.request({
                      method: 'context.rewind',
                      generation,
                      observationId: facts.observationId,
                      boundary,
                    }),
                  )
              : undefined
          }
          onInclude={
            writable
              ? (execution, scope) =>
                  mutate(() =>
                    bridge.request({
                      method: 'context.include',
                      generation,
                      observationId: facts.observationId,
                      executionId: execution.id,
                      resultRevision: execution.resultRevision!,
                      scope,
                    }),
                  )
              : undefined
          }
        />
      )}
      {submissions.map((submission) => (
        <div key={submission.intent.commandId}>
          <NativeDiagnostic>
            {' '}
            <p>
              {uiText('originalChat')}
              {submission.sessionId} {uiText('originalStore')}
              {submission.intent.expectedStoreId} {uiText('originalContext')}{' '}
              {submission.intent.expectedContextSelectionId}
            </p>
          </NativeDiagnostic>
          <ContextSubmissionNotice
            submission={{
              kind: submission.kind,
              commandId: diagnostics ? submission.intent.commandId : uiText('currentAction'),
              phase: submission.phase,
              error: submission.error,
            }}
          />
          {['unknown', 'queued'].includes(submission.phase) && (
            <NativeButton
              type="button"
              onClick={() =>
                void mutate(() =>
                  bridge.request({
                    method: 'lookupContext',
                    generation,
                    commandId: submission.intent.commandId,
                  }),
                )
              }
            >
              {uiText('checkOriginalContextCommand')}
            </NativeButton>
          )}
        </div>
      ))}
    </section>
  );
}
