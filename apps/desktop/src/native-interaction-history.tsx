import type { Interaction } from '@kite-ai/client';
import { InteractionCard } from '@kite-ai/ui';
import { InitialConversationPresentationContext, NativeButton } from '@kite-ai/ui/desktop';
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
    reviewExecutionId && reviewSettled
      ? JSON.stringify([
          generation,
          storeId,
          session.id,
          session.workspaceId,
          viewSelection,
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
        error: '交互记录未能完整核实，请重新读取。',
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
    // The read handle changes with the history epoch. A settled original
    // interaction can still be displayed in the same root reading selection.
    const cards =
      facts?.cards ??
      (planDisplayIdentity && view.planDisplayIdentity === planDisplayIdentity
        ? view.cards?.filter((card) => card.state !== 'pending')
        : undefined) ??
      (verifiedReview ? [verifiedReview] : undefined);
    return (
      <section
        aria-label="原计划审阅"
        aria-busy={waitingForPlanRead || facts?.loading || undefined}
      >
        {!cards?.length && fallback}
        {facts?.error && (
          <p role="alert">
            {facts.error}{' '}
            <NativeButton type="button" onClick={() => setRevision((value) => value + 1)}>
              重新读取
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
    <section aria-label="交互记录" aria-busy={facts?.loading || undefined}>
      <h2>交互记录</h2>
      <p>这里仅阅读原问题、计划和审批记录；任务状态由执行记录确认。</p>
      <NativeButton
        type="button"
        disabled={facts?.loading || selection.viewLoading || selection.permissionUnavailable}
        onClick={() => setRevision((value) => value + 1)}
      >
        重新读取交互记录
      </NativeButton>
      {facts?.error && <p role="alert">{facts.error}</p>}
      {facts?.cards && (
        <p role="status">
          {facts.loading || facts.error ? '上次读取' : '已完整读取'} {facts.cards.length}{' '}
          项交互记录。
        </p>
      )}
      {facts?.cards?.map((card) => (
        <details key={`${card.id}/${card.revision}`} data-interaction-id={card.id}>
          <summary>
            {interactionHistoryLabel(card)} · {card.definitionId}
          </summary>
          {card.originStoreId !== storeId && <p>恢复历史，只读。</p>}
          {card.kind !== 'plan_review' && (
            <>
              <p>
                {card.acceptedDecisionRevision === card.revision
                  ? '本次执行已接收该回答；这不表示执行成功。'
                  : card.answer !== null
                    ? '回答已保存，尚未确认被执行接收。'
                    : '没有已保存的回答。'}
              </p>
              {card.answer !== null && (
                <section aria-label="已保存的回答">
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
