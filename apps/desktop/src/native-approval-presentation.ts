import type { Interaction } from '@kite-ai/client';
import type { InteractionAnswer } from '@kite-ai/ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isOrdinaryNativeApproval } from './native-approval-priority';
import { type PendingAskReply, pendingAskReply } from './native-ask-reply-display';
import type { NativeAnswerMetadata, NativeResult, NativeState } from './native-bridge';
import { answerDeliveryTarget, isNativeAskUserQuestion } from './native-input';

export const isNativeReceiptManagedInteraction = (card: Interaction) =>
  isOrdinaryNativeApproval(card) || isNativeAskUserQuestion(card);

export const nativeApprovalKey = (card: Interaction) =>
  JSON.stringify([card.originStoreId, card.presentationSessionId, card.id, card.revision]);

function journalSubmission(row: NativeAnswerMetadata, state: NativeState) {
  const live = state.interactionSubmissions.find(
    (entry) =>
      entry.interaction.originStoreId === row.scope.storeId &&
      entry.interaction.presentationSessionId === row.scope.sessionId &&
      entry.interaction.id === row.interaction.id &&
      entry.interaction.revision === row.interaction.revision &&
      entry.intent.commandId === row.request.commandId,
  );
  // The journal restores submitting as unknown. An exact live POST is still in
  // flight, not an unknown result. Terminal journal proofs continue to win.
  const phase =
    row.phase === 'unknown' && (live?.phase === 'saved' || live?.phase === 'submitting')
      ? live.phase
      : row.phase;
  return {
    phase,
    commandId: row.request.commandId,
    error: undefined,
    deliveryTargetRunId:
      row.deliveryTargetRunId === undefined
        ? answerDeliveryTarget(live?.receipt)
        : row.deliveryTargetRunId,
  };
}

function savedApproval(card: Interaction, state: NativeState | undefined) {
  return state?.answerSubmissions?.find(
    (row) =>
      row.scope.storeId === card.originStoreId &&
      row.scope.sessionId === card.presentationSessionId &&
      row.interaction.id === card.id &&
      row.interaction.revision === card.revision,
  );
}
/** Display only: neither dismissal nor a saved answer proves approval or execution. */
export function nativeApprovalSubmission(card: Interaction, state: NativeState | undefined) {
  const saved = savedApproval(card, state);
  if (saved) return journalSubmission(saved, state!);
  const current = state?.interactionSubmissions.find(
    (row) => nativeApprovalKey(row.interaction) === nativeApprovalKey(card),
  );
  return current
    ? {
        phase: current.phase,
        commandId: current.intent.commandId,
        error: current.error,
        deliveryTargetRunId: answerDeliveryTarget(current.receipt),
      }
    : undefined;
}

// These errors are raised by Main admission before answer registration/transport.
// Generic IPC failures and any error after registration never permit another POST.
const notSubmitted = new Set([
  'interaction_observation_changed',
  'interaction_scope_mismatch',
  'attachment_not_loaded',
  'attachment_invalid',
  'view_not_ready',
  'workspace_identity_unavailable',
  'native_selection_changed',
]);
export type NativeApprovalNotice = {
  key: string;
  phase: 'unknown' | 'failed';
  kind?: 'question';
  commandId?: string;
  retryable: boolean;
  admission?: {
    expectedStoreId: string;
    sessionId: string;
    interactionId: string;
    revision: string;
    commandId: string;
  };
};

const approvalReceiptWaitMs = 8000;
type Attempt = {
  card: Interaction;
  answer: InteractionAnswer;
  commandId: string;
  phase: 'submitting' | 'unknown' | 'failed';
  previewHandled?: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

export function useNativeApprovalPresentation(
  state: NativeState | undefined,
  receiptWaitMs = approvalReceiptWaitMs,
) {
  const attempts = useRef(new Map<string, Attempt>());
  const [pendingReplies, setPendingReplies] = useState<PendingAskReply[]>([]);
  const retireReplies = useCallback((ids: Set<string>) => {
    setPendingReplies((replies) => replies.filter((reply) => !ids.has(reply.message.id)));
  }, []);
  const rejectReply = (storeId: string, sessionId: string, commandId: string) => {
    for (const attempt of attempts.current.values()) {
      if (
        attempt.commandId === commandId &&
        attempt.card.originStoreId === storeId &&
        attempt.card.presentationSessionId === sessionId
      ) {
        attempt.previewHandled = true;
        retireReplies(new Set([commandId]));
      }
    }
  };
  const reopened = useRef(new Map<string, number>());
  const fenced = useRef(new Map<string, string>());
  const [, changed] = useState(0);
  const publish = () => changed((value) => value + 1);
  useEffect(() => {
    const current = attempts.current;
    return () => {
      for (const attempt of current.values()) clearTimeout(attempt.timer);
      current.clear();
      reopened.current.clear();
      fenced.current.clear();
    };
  }, []);
  useLayoutEffect(() => {
    const accepted: PendingAskReply[] = [];
    for (const attempt of attempts.current.values()) {
      const submission = nativeApprovalSubmission(attempt.card, state);
      const phase = submission?.phase;
      if (phase === 'accepted' || phase === 'failed') clearTimeout(attempt.timer);
      // A compact receipt may be replaced by the next answer before the
      // receiving Run can consume either one (for example during a Tool).
      if (
        submission?.phase !== 'accepted' ||
        submission.commandId !== attempt.commandId ||
        attempt.previewHandled
      )
        continue;
      attempt.previewHandled = true;
      const reply = pendingAskReply(
        attempt.card,
        attempt.answer,
        attempt.commandId,
        submission.deliveryTargetRunId,
      );
      if (reply) accepted.push(reply);
    }
    if (accepted.length) setPendingReplies((replies) => [...replies, ...accepted]);
  }, [state]);
  const submissionFor = (card: Interaction) => {
    const submission = nativeApprovalSubmission(card, state);
    // A fresh receipt may lag behind the Main's successful fence. Ignore only
    // the exact old failed live projection; durable/active results always win.
    if (
      submission?.phase === 'failed' &&
      fenced.current.get(nativeApprovalKey(card)) === submission.commandId &&
      !savedApproval(card, state)
    )
      return undefined;
    return submission;
  };
  const received = (card: Interaction) => submissionFor(card)?.phase === 'accepted';

  // A local click is not a receipt. Keep an unresolved card visible, but its
  // original choice locked until the Main/Service admission is reconciled.
  const hidden = (card: Interaction) => isNativeReceiptManagedInteraction(card) && received(card);
  const presentationPhase = (card: Interaction) => {
    if (!isNativeReceiptManagedInteraction(card)) return undefined;
    const attempt = attempts.current.get(nativeApprovalKey(card));
    const submission = submissionFor(card);
    if (submission?.phase === 'accepted') return undefined;
    if (
      attempt?.phase === 'unknown' &&
      (!submission || submission.phase === 'saved' || submission.phase === 'submitting')
    )
      return 'unknown' as const;
    if (submission)
      return submission.phase === 'saved' ? ('submitting' as const) : submission.phase;
    // Verified pre-submission errors leave the original choice actionable.
    return attempt?.phase === 'submitting' ? ('submitting' as const) : undefined;
  };
  async function submit(
    card: Interaction,
    answer: InteractionAnswer,
    action: (answer: InteractionAnswer) => void | Promise<void>,
  ) {
    if (
      card.state !== 'pending' ||
      !isNativeReceiptManagedInteraction(card) ||
      answer.kind !== card.kind
    )
      return;
    const key = nativeApprovalKey(card);
    const previous = attempts.current.get(key);
    if (submissionFor(card) || (previous && previous.phase !== 'failed')) return;
    const attempt: Attempt = {
      card,
      answer: structuredClone(answer),
      commandId: crypto.randomUUID(),
      phase: 'submitting',
    };
    attempts.current.set(key, attempt);
    publish(); // Synchronous lock, before IPC, receipt, execution or observation refresh.
    attempt.timer = setTimeout(() => {
      if (attempts.current.get(key) !== attempt) return;
      // A missing reply is not proof of rejection. Keep the original locked, with
      // a read-only recovery entry, even when the Main IPC never settles.
      attempt.phase = 'unknown';
      publish();
    }, receiptWaitMs);
    try {
      await action(structuredClone(attempt.answer));
      // Only the verified Main/Service observation proves receipt.
    } catch (error) {
      if (attempts.current.get(key) !== attempt) return;
      clearTimeout(attempt.timer);
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      attempt.phase = typeof code === 'string' && notSubmitted.has(code) ? 'failed' : 'unknown';
      publish();
    }
  }
  const projectedSubmission = (card: Interaction) => {
    const actual = submissionFor(card);
    const attempt = attempts.current.get(nativeApprovalKey(card));
    const phase = presentationPhase(card);
    return isNativeAskUserQuestion(card) && attempt && phase
      ? {
          phase,
          commandId: actual?.commandId ?? attempt.commandId,
          error: actual?.error,
        }
      : actual;
  };
  const pendingQuestion = (card: Interaction) => {
    const attempt = attempts.current.get(nativeApprovalKey(card));
    if (!isNativeAskUserQuestion(card) || presentationPhase(card) !== 'submitting')
      return undefined;
    return attempt?.answer.kind === 'question' && attempt.answer.answers === null
      ? ('alternative' as const)
      : ('submit' as const);
  };
  const commandId = (card: Interaction) => attempts.current.get(nativeApprovalKey(card))?.commandId;
  const retryEpoch = (card: Interaction) => reopened.current.get(nativeApprovalKey(card)) ?? 0;
  // Only the caller's authenticated exact non-admission response fences the
  // original command. A fresh pending card or missing receipt alone does not.
  const reconcileAdmission = (notice: NativeApprovalNotice, result: NativeResult | null) => {
    const admission = notice.admission;
    if (
      !admission ||
      !result ||
      !('kind' in result) ||
      result.kind !== 'interaction.admission' ||
      !('commandId' in result) ||
      !('interactionId' in result) ||
      !('revision' in result) ||
      result.commandId !== admission.commandId ||
      result.interactionId !== admission.interactionId ||
      result.revision !== admission.revision ||
      result.status === 'unavailable'
    )
      throw Error('interaction_admission_unavailable');
    if (result.status !== 'not_admitted') return;
    const attempt = attempts.current.get(notice.key);
    const submission = attempt && nativeApprovalSubmission(attempt.card, state);
    if (
      !attempt ||
      attempt.commandId !== admission.commandId ||
      attempt.card.originStoreId !== admission.expectedStoreId ||
      attempt.card.presentationSessionId !== admission.sessionId ||
      attempt.card.id !== admission.interactionId ||
      attempt.card.revision !== admission.revision ||
      state?.selection?.storeId !== admission.expectedStoreId ||
      state.selection.session.id !== admission.sessionId ||
      !state.selection.interactions.some(
        (card) =>
          card.state === 'pending' &&
          nativeApprovalKey(card) === notice.key &&
          card.kind === attempt.card.kind &&
          card.sessionId === attempt.card.sessionId &&
          card.inputDigest === attempt.card.inputDigest,
      ) ||
      savedApproval(attempt.card, state) ||
      (submission && (submission.phase !== 'failed' || submission.commandId !== attempt.commandId))
    )
      return;
    clearTimeout(attempt.timer);
    attempts.current.delete(notice.key);
    reopened.current.set(notice.key, retryEpoch(attempt.card) + 1);
    fenced.current.set(notice.key, admission.commandId);
    publish();
  };
  const notices = new Map<string, NativeApprovalNotice>();
  const selection = state?.selection;
  if (selection) {
    const add = (card: Interaction) => {
      const attempt = attempts.current.get(nativeApprovalKey(card));
      const submission = submissionFor(card);
      if (
        !isNativeReceiptManagedInteraction(card) ||
        card.originStoreId !== selection.storeId ||
        card.presentationSessionId !== selection.session.id
      )
        return;
      const phase =
        attempt?.phase === 'unknown' &&
        (!submission || submission.phase === 'saved' || submission.phase === 'submitting')
          ? 'unknown'
          : (submission?.phase ?? attempt?.phase);
      if (phase !== 'unknown' && phase !== 'failed') return;
      const key = nativeApprovalKey(card);
      if (
        !submission &&
        phase === 'failed' &&
        !selection.interactions.some(
          (current) => current.state === 'pending' && nativeApprovalKey(current) === key,
        )
      )
        return;
      notices.set(key, {
        key,
        phase,
        ...(isNativeAskUserQuestion(card) && { kind: 'question' as const }),
        commandId: submission?.commandId,
        retryable: !submission && phase === 'failed',
        ...(attempt &&
        !savedApproval(card, state) &&
        ((!submission && phase === 'unknown') ||
          (submission?.phase === 'failed' && submission.commandId === attempt.commandId))
          ? {
              admission: {
                expectedStoreId: card.originStoreId,
                sessionId: card.presentationSessionId,
                interactionId: card.id,
                revision: card.revision,
                commandId: attempt.commandId,
              },
            }
          : {}),
      });
    };
    for (const attempt of attempts.current.values()) add(attempt.card);
    for (const card of selection.interactions) add(card);
    for (const row of state.interactionSubmissions) add(row.interaction);
    // A cold reopen may retain the original journal even after its card left the pending page.
    for (const row of state.answerSubmissions ?? []) {
      if (
        row.interaction.kind !== 'approval' ||
        row.scope.storeId !== selection.storeId ||
        row.scope.sessionId !== selection.session.id ||
        (row.phase !== 'unknown' && row.phase !== 'failed')
      )
        continue;
      const submission = journalSubmission(row, state);
      if (submission.phase !== 'unknown' && submission.phase !== 'failed') continue;
      const key = JSON.stringify([
        row.scope.storeId,
        row.scope.sessionId,
        row.interaction.id,
        row.interaction.revision,
      ]);
      notices.set(key, {
        key,
        phase: submission.phase,
        commandId: submission.commandId,
        retryable: false,
      });
    }
  }
  return {
    hidden,
    submissionFor,
    projectedSubmission,
    pendingReplies,
    retireReplies,
    rejectReply,
    pendingQuestion,
    presentationPhase,
    received,
    submit,
    commandId,
    retryEpoch,
    reconcileAdmission,
    notices: [...notices.values()],
  };
}
