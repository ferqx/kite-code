import { ClientError, type Command, type Interaction, type Run } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';

import type { InputRequest } from './input';
import type { NativeResult, NativeSelection } from './native-bridge';
import type { NativeModelChoice } from './native-model-picker';

function pendingRootInteraction(card: Interaction, selection: NativeSelection) {
  return (
    card.state === 'pending' &&
    card.originStoreId === selection.storeId &&
    card.sessionId === selection.session.id &&
    card.presentationSessionId === selection.session.id
  );
}

export function isNativeAskUserQuestion(card: Interaction): boolean {
  return card.kind === 'question' && card.definitionId === 'ask_user';
}

export function isNativeAsyncAskUserQuestion(card: Interaction): boolean {
  return isNativeAskUserQuestion(card) && card.policyRevision === 'information-async-question-2';
}

/** Only the answer transaction knows whether a Turn existed at acceptance. */
export function answerDeliveryTarget(command: Command | undefined) {
  const receipt = command?.receipt;
  if (
    command?.kind !== 'interaction.answer' ||
    command.status !== 'applied' ||
    !receipt ||
    typeof receipt !== 'object' ||
    Array.isArray(receipt) ||
    receipt.outcome !== 'answer_saved' ||
    receipt.cancelled !== false ||
    typeof receipt.deliveryCommandId !== 'string' ||
    !receipt.deliveryCommandId
  )
    return;
  const target = receipt.deliveryTargetRunId;
  return target === null || (typeof target === 'string' && target) ? target : undefined;
}

/** Passive questions stay with the root conversation that published them, not the active Run. */
export function nativeAskUserInSelection(card: Interaction, selection: NativeSelection): boolean {
  return (
    card.originStoreId === selection.storeId &&
    card.sessionId === selection.session.id &&
    card.presentationSessionId === selection.session.id
  );
}

export function canAnswerWithoutWorkspace(card: Interaction, runs: readonly Run[]): boolean {
  if (card.definitionVersion !== '1') return false;
  if (isNativeAskUserQuestion(card)) return true;
  if (card.kind !== 'approval' || !['web_fetch', 'web.search'].includes(card.definitionId))
    return false;
  const run = runs.find(
    (entry) =>
      entry.id === card.runId &&
      entry.isActive &&
      entry.sessionId === card.sessionId &&
      entry.originStoreId === card.originStoreId,
  );
  const configuration = run?.configuration;
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration))
    return false;
  const extensionId = card.definitionId === 'web_fetch' ? 'builtin.web' : 'builtin.web-search';
  return (
    Array.isArray(configuration.tools) &&
    configuration.tools.some(
      (tool) =>
        !!tool &&
        typeof tool === 'object' &&
        !Array.isArray(tool) &&
        tool.extensionId === extensionId &&
        tool.id === card.definitionId &&
        tool.version === card.definitionVersion,
    )
  );
}

export function nativeAskUserAwaitingAnswer(selection: NativeSelection | undefined): boolean {
  if (!selection) return false;
  // The card can stay pending after the tool has returned; only a genuinely
  // waiting Run with an unsettled ask_user execution can take over the composer.
  return runningToolAwaitingAnswer(selection, 'ask_user');
}

export function nativePlanReviewAwaitingAnswer(selection: NativeSelection | undefined): boolean {
  if (!selection) return false;
  return (
    selection.interactions.some(
      (card) => card.kind === 'plan_review' && pendingRootInteraction(card, selection),
    ) || runningToolAwaitingAnswer(selection, 'planning.review')
  );
}

function runningToolAwaitingAnswer(selection: NativeSelection, definitionId: string): boolean {
  const { session, storeId } = selection;

  // The pending page can omit a card while its original Run is still waiting.
  const waitingRun = selection.runs.find(
    (run) =>
      run.isActive &&
      run.status === 'waiting_interaction' &&
      run.originStoreId === storeId &&
      run.sessionId === session.id,
  );
  return (
    !!waitingRun &&
    selection.executions.some(
      (execution) =>
        execution.kind === 'tool' &&
        execution.definitionId === definitionId &&
        execution.originStoreId === storeId &&
        execution.sessionId === session.id &&
        execution.runId === waitingRun.id &&
        (execution.status === 'dispatching' || execution.status === 'running'),
    )
  );
}

export function nativeInputErrorText(
  phase: 'failed' | 'unknown',
  reason?: string,
  verifiedFirstInputRetry = false,
): string {
  if (phase === 'unknown')
    return displayText('activity', 'sendUnconfirmedOriginalSubmissionWillBeChecked');
  if (reason === 'workspace_access_unavailable')
    return displayText('permissions', 'projectAccessRevoked');
  if (
    [
      'workspace_directory_unavailable',
      'workspace_identity_unavailable',
      'workspace_missing',
      'workspace_removed',
    ].includes(reason ?? '')
  )
    return displayText('activity', 'sourceProjectRemovedOrFolderMissing');
  if (reason === 'projectless_workspace_unavailable')
    return displayText('activity', 'cannotPrepareWorkingFolderCheckAvailabilityAnd');
  if (reason === 'shell_asset_unavailable' || reason === 'native_asset_unavailable')
    return displayText('activity', 'localRuntimeNotReadyRestoreAndResend');
  if (reason === 'credential_unavailable' || reason === 'credential_revoked')
    return displayText('activity', 'sendFailedSavedCredentialUnavailable');
  if (reason === 'model_credential_readiness_unavailable')
    return displayText('activity', 'sendFailedCredentialCheckUnavailable');
  if (reason === 'model_selection_unavailable')
    return displayText('activity', 'selectedModelUnavailableChooseAnotherAndResend');
  if (reason === 'model_reasoning_effort_unsupported')
    return displayText('activity', 'sendFailedReasoningEffortUnavailable');
  if (reason === 'file_native_unavailable')
    return displayText('activity', 'notSentLocalFileProcessingUnavailableKeep');
  if (reason === 'prompt_references_unavailable')
    return displayText('activity', 'notSentCannotVerifySkillsOrPlugins');
  if (
    reason === 'native_request_too_large' ||
    reason === 'draft_capacity_exceeded' ||
    reason === 'output_draft_too_large'
  )
    return displayText('activity', 'messageOrAttachmentsTooLargeReduceAnd');
  if (
    reason === 'local_preview_changed' ||
    reason === 'local_preview_unavailable' ||
    reason === 'content_reference_invalid' ||
    reason === 'output_draft_mismatch'
  )
    return displayText('activity', 'referenceInvalid');
  if (reason === 'input_image_invalid')
    return displayText('activity', 'notSentRemoveUnreadableOrInvalidImages');
  if (reason === 'git_workspace_dirty')
    return displayText('activity', 'notSentResolveUncommittedChangesBeforeSwitching');
  if (reason === 'git_active_work')
    return displayText('activity', 'notSentWaitForProjectTasksBefore');
  if (reason === 'draft_changed_before_send')
    return displayText('activity', 'draftChangedNotSentCheckAndResend');
  if (reason === 'caller_capacity_exceeded')
    return displayText('activity', 'notSentCannotSaveSendRecordKeep');
  if (reason === 'conversation_original_unresolved')
    return displayText('activity', 'firstMessageCannotSafelyRetryStartNew');
  if (reason === 'conversation_submission_pending')
    return displayText('activity', 'anotherFirstMessageIsUnconfirmedNotSent');
  if (
    reason &&
    [
      'draft_storage_unavailable',
      'draft_revision_conflict',
      'browser_draft_save_unconfirmed',
      'draft_not_loaded',
    ].includes(reason)
  )
    return displayText('activity', 'draftSaveUnconfirmedNotSentKeepContent');
  if (verifiedFirstInputRetry)
    return displayText('activity', 'sessionCreatedFirstInputNotSentRetryHere');
  return displayText('activity', 'sendFailedCheckModelAndRuntime');
}

/** Empty input has one exact target; ordinary new conversations never use it. */
export function nativeContinuationTarget(selection: NativeSelection) {
  if (
    selection.viewLoading ||
    selection.permissionUnavailable ||
    selection.runs.some((run) => run.isActive)
  )
    return undefined;
  const run = selection.runs.at(-1);
  if (
    !run ||
    run.sessionId !== selection.session.id ||
    run.originStoreId !== selection.storeId ||
    run.contextSelectionId !== selection.session.contextSelectionId ||
    run.transcriptExcluded ||
    run.compressionReset ||
    run.agentContinuationOf ||
    run.carrierExecutionId ||
    !(
      run.status === 'interrupted' ||
      (run.status === 'cancelled' &&
        ['cancel_requested', 'service_shutdown'].includes(run.reason ?? ''))
    )
  )
    return undefined;
  return { runId: run.id, contextSelectionId: selection.session.contextSelectionId };
}

/** Preserve the exact stopped Run selected before the asynchronous submit. */
export function nativeContinuationIntent(
  selection: NativeSelection,
  commandId: string,
  continuation: NonNullable<ReturnType<typeof nativeContinuationTarget>>,
  modelChoice?: NativeModelChoice,
): InputRequest {
  return {
    kind: 'run.start',
    expectedStoreId: selection.storeId,
    commandId,
    content: '',
    continuation,
    ...(modelChoice?.modelId ? { modelId: modelChoice.modelId } : {}),
    ...(modelChoice?.reasoningEffort ? { reasoningEffort: modelChoice.reasoningEffort } : {}),
  };
}

export function nativeContinuationAcceptedPhase(value: NativeResult) {
  if (!value || !('phase' in value) || !['accepted', 'applied', 'terminal'].includes(value.phase))
    throw Error(
      value && 'error' in value && typeof value.error === 'string' ? value.error : 'input_rejected',
    );
  return value.phase;
}

/** Freeze the click's observed Run and selection; subsequent refresh cannot retarget it. */
export function nativeTextIntent(
  selection: NativeSelection,
  commandId: string,
  content: string,
  plan = false,
  modelChoice?: NativeModelChoice,
): InputRequest {
  if (selection.permissionUnavailable || selection.viewLoading)
    throw new ClientError('session_view_unavailable');
  const base = {
    expectedStoreId: selection.storeId,
    commandId,
    content,
    extensionInputs: [
      {
        extensionId: 'builtin.planning',
        definitionVersion: '1',
        input: { mode: plan ? 'plan' : 'revision' },
      },
    ],
  };
  const next = {
    ...base,
    ...(modelChoice?.modelId ? { modelId: modelChoice.modelId } : {}),
    ...(modelChoice?.reasoningEffort ? { reasoningEffort: modelChoice.reasoningEffort } : {}),
  };
  const run = selection.runs.find((value) => value.isActive);
  if (!run) return { ...next, kind: 'run.start' };
  const command = selection.activeCommand;
  if (
    !command ||
    command.id !== run.originCommandId ||
    command.sessionId !== selection.session.id ||
    command.originStoreId !== selection.storeId
  )
    throw new ClientError('active_command_identity_unavailable');
  const contextSelectionId = selection.session.contextSelectionId;
  return { ...next, kind: 'input.follow_up', afterRunId: run.id, contextSelectionId };
}
