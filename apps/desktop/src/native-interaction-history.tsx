import type { Interaction } from '@kite-ai/client';
import { InteractionCard } from '@kite-ai/ui';
import { InitialConversationPresentationContext, NativeButton } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  interactionHistoryLabel,
  type NativeInteractionHistoryScope,
  verifyInteractionHistoryPage,
} from './interaction-history-bridge';
import type { NativeBridge, NativeSelection } from './native-bridge';
import { readNativeInteractionAttachment } from './native-interaction-attachment';
import { nativeReadDeadline } from './native-read-deadline';

export function NativeInteractionHistory({
  bridge,
  generation,
  selection,
  historyEpoch,
  planReview,
  fallback,
  verifiedReview,
  carriedPlanDocument,
}: {
  bridge: NativeBridge;
  generation: number;
  selection: NativeSelection;
  historyEpoch: number;
  planReview?: {
    executionId: string;
    runId: string;
    sessionId: string;
    storeId: string;
    settled?: boolean;
  };
  fallback?: ReactNode;
  verifiedReview?: Interaction;
  carriedPlanDocument?: {
    cardId: string;
    request: Interaction['request'];
    content?: string;
    expanded?: boolean;
  };
}) {
  const uiText = useTranslation('activity');

  const { storeId, session } = selection;
  const {
    executionId: reviewExecutionId,
    runId: reviewRunId,
    sessionId: reviewSessionId,
    storeId: reviewStoreId,
    settled: reviewSettled,
  } = planReview ?? {};
  const viewSelection = selection.viewSelection ?? selection.viewGeneration;
  const scope: NativeInteractionHistoryScope = useMemo(
    () => ({
      generation,
      storeId,
      sessionId: session.id,
      workspaceId: session.workspaceId,
      viewSelection,
      historyEpoch,
    }),
    [generation, storeId, session.id, session.workspaceId, viewSelection, historyEpoch],
  );
  const identity = JSON.stringify([
    scope,
    reviewExecutionId,
    reviewRunId,
    reviewSessionId,
    reviewStoreId,
    reviewSettled,
  ]);
  const planDisplayIdentity =
    reviewExecutionId &&
    reviewSettled &&
    (!selection.permissionUnavailable || selection.viewLoading)
      ? JSON.stringify([
          generation,
          storeId,
          session.id,
          session.workspaceId,
          reviewExecutionId,
          reviewRunId,
          reviewSessionId,
          reviewStoreId,
        ])
      : undefined;
  const [admittedPlanRead, setAdmittedPlanRead] = useState<string>();
  const planReadable = !selection.permissionUnavailable && !selection.viewLoading;
  useEffect(() => {
    if (reviewExecutionId && planReadable) setAdmittedPlanRead(identity);
  }, [identity, reviewExecutionId, planReadable]);
  const waitingForPlanRead =
    !!reviewExecutionId && (!planReadable || admittedPlanRead !== identity);
  const [revision, setRevision] = useState(0);
  const current = useRef('');
  current.current = `${identity}/${revision}`;
  const [view, setView] = useState<{
    identity: string;
    planDisplayIdentity?: string;
    readId?: string;
    cards?: Interaction[];
    error?: string;
    loading: boolean;
  }>({ identity, loading: true });
  const facts = view.identity === identity ? view : undefined;
  const holdInitialPresentation = useContext(InitialConversationPresentationContext);
  const preparingPlan =
    !!reviewExecutionId && planReadable && !verifiedReview && (facts?.loading ?? true);
  useLayoutEffect(
    () => (preparingPlan ? holdInitialPresentation?.() : undefined),
    [holdInitialPresentation, preparingPlan],
  );
  useEffect(() => {
    if (waitingForPlanRead) return;
    const readId = crypto.randomUUID(),
      key = `${identity}/${revision}`;
    let active = true;
    const close = () =>
      bridge.request({ method: 'interactionHistory.close', generation, readId }).catch(() => {});
    setView((old) => ({
      identity,
      planDisplayIdentity,
      cards:
        old.identity === identity
          ? old.cards
          : planDisplayIdentity && old.planDisplayIdentity === planDisplayIdentity
            ? old.cards?.filter((card) => card.state !== 'pending')
            : undefined,
      loading: true,
    }));
    void (async () => {
      const cards: Interaction[] = [];
      let previous: { cursor: string; afterId?: string } | undefined;
      for (;;) {
        const request = bridge.request(
          previous
            ? {
                method: 'interactionHistory.next',
                generation,
                readId,
              }
            : {
                method: 'interactionHistory.open',
                generation,
                readId,
                viewSelection,
                historyEpoch,
              },
        );
        const result = await (reviewExecutionId ? nativeReadDeadline(request) : request);
        if (!active || current.current !== key) return;
        if (
          !result ||
          !('kind' in result) ||
          !('readId' in result) ||
          !('scope' in result) ||
          !('page' in result) ||
          result.kind !== 'interactionHistory.page' ||
          result.readId !== readId ||
          Object.keys(scope).some(
            (key) =>
              result.scope[key as keyof NativeInteractionHistoryScope] !==
              scope[key as keyof NativeInteractionHistoryScope],
          )
        )
          throw Error('interaction_history_identity_mismatch');
        verifyInteractionHistoryPage(result.page, scope, previous);
        cards.push(
          ...(reviewExecutionId
            ? result.page.interactions.filter(
                (card) =>
                  card.kind === 'plan_review' &&
                  card.definitionId === 'planning.review' &&
                  card.definitionVersion === '1' &&
                  card.executionId === reviewExecutionId &&
                  card.runId === reviewRunId &&
                  card.sessionId === reviewSessionId &&
                  card.originStoreId === reviewStoreId,
              )
            : result.page.interactions),
        );
        if (result.page.nextAfterId === null || (reviewExecutionId && cards.length)) {
          setView({ identity, planDisplayIdentity, readId, cards, loading: false });
          return;
        }
        previous = { cursor: result.page.snapshotCursor, afterId: result.page.nextAfterId };
      }
    })().catch((failure: unknown) => {
      void close();
      if (!active || current.current !== key) return;
      const code =
        failure && typeof failure === 'object' && 'code' in failure
          ? failure.code
          : failure instanceof Error
            ? failure.message
            : undefined;
      if (
        reviewExecutionId &&
        (code === 'native_selection_changed' ||
          code === 'interaction_history_view_changed' ||
          code === 'interaction_history_read_missing')
      ) {
        setView((old) => (old.identity === identity ? { ...old, loading: false } : old));
        return;
      }
      setView((old) => ({
        identity,
        planDisplayIdentity,
        cards: old.identity === identity ? old.cards : undefined,
        loading: false,
        error: displayText('activity', 'interactionHistoryUnverifiedReload'),
      }));
    });
    return () => {
      active = false;
      void close();
    };
  }, [
    bridge,
    generation,
    viewSelection,
    historyEpoch,
    identity,
    revision,
    scope,
    reviewExecutionId,
    reviewRunId,
    reviewSessionId,
    reviewStoreId,
    planDisplayIdentity,
    waitingForPlanRead,
  ]);
  const readId = waitingForPlanRead ? undefined : facts?.readId;
  const attachmentReader = useMemo(
    () =>
      readId
        ? (
            attachment: Parameters<typeof readNativeInteractionAttachment>[0]['attachment'],
            options: { signal: AbortSignal },
          ) =>
            readNativeInteractionAttachment({
              bridge,
              generation,
              viewSelection,
              attachment,
              signal: options.signal,
              surface: 'history',
              isCurrent: () => current.current === `${identity}/${revision}`,
            })
        : undefined,
    [bridge, generation, viewSelection, readId, identity, revision],
  );
  if (planReview) {
    // A settled card belongs to its original execution. Attachment reads
    // still require the active selection's own history handle.
    const cards =
      facts?.cards ??
      (verifiedReview ? [verifiedReview] : undefined) ??
      (planDisplayIdentity && view.planDisplayIdentity === planDisplayIdentity
        ? view.cards?.filter((card) => card.state !== 'pending')
        : undefined);
    return (
      <section
        aria-label={uiText('originalPlanReview')}
        aria-busy={waitingForPlanRead || facts?.loading || undefined}
      >
        {!cards?.length && fallback}
        {facts?.error && (
          <p role="alert">
            {facts.error}{' '}
            <NativeButton type="button" onClick={() => setRevision((value) => value + 1)}>
              {uiText('interactionHistoryReload')}
            </NativeButton>
          </p>
        )}
        {cards?.map((card) => (
          <InteractionCard
            key={`${card.id}/${card.revision}`}
            interaction={card}
            inlinePlanReview
            onReadAttachment={attachmentReader}
            planDocument={
              carriedPlanDocument?.cardId === card.id &&
              JSON.stringify(carriedPlanDocument.request) === JSON.stringify(card.request)
                ? carriedPlanDocument
                : undefined
            }
          />
        ))}
      </section>
    );
  }
  return (
    <section aria-label={uiText('interactionHistory')} aria-busy={facts?.loading || undefined}>
      <h2>{uiText('interactionHistory')}</h2>
      <p>{uiText('readOnlyQuestionsPlansAndApprovalsCheck')}</p>
      <NativeButton
        type="button"
        disabled={facts?.loading || selection.viewLoading || selection.permissionUnavailable}
        onClick={() => setRevision((value) => value + 1)}
      >
        {uiText('reloadInteractions')}
      </NativeButton>
      {facts?.error && <p role="alert">{facts.error}</p>}
      {facts?.cards && (
        <p role="status">
          {uiText(facts.loading || facts.error ? 'lastInteractionCount' : 'interactionCount', {
            count: facts.cards.length,
          })}
        </p>
      )}
      {facts?.cards?.map((card) => (
        <details key={`${card.id}/${card.revision}`} data-interaction-id={card.id}>
          <summary>
            {interactionHistoryLabel(card)} · {card.definitionId}
          </summary>
          {card.originStoreId !== storeId && (
            <p>{uiText('interactionHistoryRestoredHistoryReadOnly')}</p>
          )}
          {card.kind !== 'plan_review' && (
            <>
              <p>
                {card.acceptedDecisionRevision === card.revision
                  ? uiText('answerReceivedByThisRunSuccessNot')
                  : card.answer !== null
                    ? uiText('answerSavedReceiptByRunUnconfirmed')
                    : uiText('noSavedAnswers')}
              </p>
              {card.answer !== null && (
                <section aria-label={uiText('savedAnswer')}>
                  <pre data-saved-answer>{JSON.stringify(card.answer, null, 2)}</pre>
                </section>
              )}
            </>
          )}
          <InteractionCard
            interaction={card}
            inlinePlanReview={card.kind === 'plan_review'}
            onReadAttachment={attachmentReader}
          />
        </details>
      ))}
    </section>
  );
}
