import type { Execution, Run } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';

import type { NativeCompressionSubmission } from './native-bridge';

export function compressionInFlight({ phase, run }: NativeCompressionSubmission): boolean {
  return (
    phase === 'saved' ||
    phase === 'submitting' ||
    phase === 'unknown' ||
    phase === 'accepted' ||
    !!run?.isActive
  );
}

type CompressionActivity = {
  readonly session: { readonly id: string };
  readonly storeId: string;
  readonly runs: readonly Run[];
  readonly executions: readonly Execution[];
};

type HistoricalShellRead = { runId: string; originStoreId: string };
type CompressionBlocker =
  | 'compression_run_active'
  | 'compression_execution_active'
  | 'compression_execution_outcome_unknown'
  | 'compression_shell_read_unverified';

export function finishedShellReadRun(
  run: Run | undefined,
  sessionId: string,
  read: HistoricalShellRead,
): boolean {
  return (
    !!run &&
    run.id === read.runId &&
    run.sessionId === sessionId &&
    run.originStoreId === read.originStoreId &&
    !run.isActive &&
    ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)
  );
}

/** Missing historical Runs require an exact read in Main before submission. */
export function manualCompressionAdmission(view: CompressionActivity): {
  blocker?: CompressionBlocker;
  historicalShellReads: readonly HistoricalShellRead[];
} {
  const historicalShellReads: HistoricalShellRead[] = [];
  if (view.runs.some((run) => run.isActive))
    return { blocker: 'compression_run_active', historicalShellReads };

  const runs = new Map(view.runs.map((run) => [run.id, run]));
  for (const execution of view.executions) {
    if (['planned', 'dispatching', 'running'].includes(execution.status)) {
      // A dispatched background Job can outlive its turn. Compaction changes
      // neither its owner nor the durable command/output cursor. Core still
      // enforces the live Run, recovery and context-selection transaction.
      if (
        execution.kind === 'job' &&
        execution.status === 'running' &&
        execution.sessionId === view.session.id &&
        execution.originStoreId === view.storeId &&
        execution.runId === null &&
        execution.parentExecutionId &&
        execution.authorization?.dispatched &&
        execution.cancelRequestedAt === null
      )
        continue;
      return { blocker: 'compression_execution_active', historicalShellReads };
    }
    if (execution.status !== 'outcome_unknown') continue;
    if (
      execution.kind !== 'tool' ||
      execution.definitionId !== 'shell.read' ||
      execution.definitionVersion !== '1' ||
      execution.sessionId !== view.session.id ||
      !execution.runId ||
      !execution.originStoreId
    )
      return { blocker: 'compression_execution_outcome_unknown', historicalShellReads };

    const read = { runId: execution.runId, originStoreId: execution.originStoreId };
    const run = runs.get(read.runId);
    if (!run) historicalShellReads.push(read);
    else if (!finishedShellReadRun(run, view.session.id, read))
      return { blocker: 'compression_shell_read_unverified', historicalShellReads };
  }
  return { historicalShellReads };
}

const failureReasons = () =>
  new Map<string, string>([
    ['input_busy', displayText('activity', 'waitForCurrentWorkToFinishBefore')],
    ['session_busy', displayText('activity', 'waitForThisTurnToEndBefore')],
    ['recovery_required', displayText('activity', 'checkTheOriginalTaskBeforeRecoveringThis')],
    [
      'session_recovery_required',
      displayText('activity', 'checkTheOriginalTaskBeforeRecoveringThis'),
    ],
    ['context_rewound', displayText('activity', 'contextVersionChangedCheckBeforeCompacting')],
    ['model_unavailable', displayText('activity', 'modelUnavailableCheckModelSettings')],
    ['compression_run_active', displayText('activity', 'waitForThisTurnToEndBefore')],
    [
      'compression_input_submitting',
      displayText('activity', 'waitForThePreviousSubmissionToFinish'),
    ],
    [
      'compression_waiting_for_answer',
      displayText('activity', 'answerTheQuestionOrConfirmThePlan'),
    ],
    ['compression_execution_active', displayText('activity', 'toolsAreQueuedOrRunning')],
    [
      'compression_execution_outcome_unknown',
      displayText('activity', 'unverifiedToolResultsCheckTheTraceFirst'),
    ],
    [
      'compression_shell_read_unverified',
      displayText('activity', 'cannotConfirmTheTurnContainingAnEarlier'),
    ],
    ['execution_group_fenced', displayText('activity', 'anotherActionIsPendingCheckItsResult')],
    ['input_pending', displayText('activity', 'inputStillAwaitingExecution')],
    ['context_view_unavailable', displayText('activity', 'retryAfterTheChatLoads')],
    [
      'compression_permission_unverified',
      displayText('activity', 'permissionsUnconfirmedRefreshChatAndRetry'),
    ],
    [
      'compression_execution_unverified',
      displayText('activity', 'turnEndUnconfirmedRefreshChatToCheck'),
    ],
    [
      'native_generation_changed',
      displayText('activity', 'desktopReconnectedRestartCompactionInThisChat'),
    ],
    [
      'native_selection_changed',
      displayText('activity', 'chatChangedRestartCompactionInTheTarget'),
    ],
    ['context_observation_changed', displayText('activity', 'contextExpiredReloadIt')],
    ['context_selection_changed', displayText('activity', 'contextChangedCheckChatAgain')],
    [
      'compression_selection_changed',
      displayText('activity', 'checkpointOrContextChangedCheckChatAgain'),
    ],
    ['compression_context_changed', displayText('activity', 'newContextArrivedDuringCompaction')],
    ['compression_conflict', displayText('activity', 'compactionCheckpointChanged')],
    [
      'workspace_identity_unavailable',
      displayText('activity', 'workspacePathUnverifiedCheckAccess'),
    ],
    ['permission_denied', displayText('activity', 'youCannotCompactThisChat')],
    ['child_session_readonly', displayText('activity', 'readOnlyChildChatReturnToMain')],
    ['group_root_required', displayText('activity', 'manualCompactionRequiresTheMainChat')],
    ['capability_unavailable', displayText('activity', 'connectedKiteServiceDoesNotSupportManual')],
    ['compression_unavailable', displayText('activity', 'noCompactionConfigurationAvailable')],
    ['compression_slot_conflict', displayText('activity', 'multipleCompactionMethodsConfigured')],
    ['compression_no_new_messages', displayText('activity', 'nothingNewToCompact')],
    ['compression_not_reducible', displayText('activity', 'notEnoughContextCanBeReduced')],
    ['compression_insufficient_space', displayText('activity', 'inputWindowTooSmallForSummary')],
    [
      'compression_content_unsupported',
      displayText('activity', 'contextContainsUnsupportedHistory'),
    ],
    ['compression_summary_invalid', displayText('activity', 'summaryFailedValidation')],
    ['compression_configuration_invalid', displayText('activity', 'invalidCompactionSettings')],
    [
      'image_delivery_pending',
      displayText('activity', 'imagesPendingDeliveryResumeOriginalTaskFirst'),
    ],
    ['context_item_too_large', displayText('activity', 'aContextRecordExceedsTheSizeLimit')],
    ['compression_reset_unsafe', displayText('activity', 'fullContextExceedsTheCurrentModelInput')],
    [
      'model_response_incomplete',
      displayText('activity', 'summaryTransferInterruptedResponseIncomplete'),
    ],
    ['model_connection_failed', displayText('activity', 'cannotConnectToModelForSummarization')],
    ['model_provider_unavailable', displayText('activity', 'modelServiceCannotSummarizeNow')],
    ['model_authentication_failed', displayText('activity', 'modelServiceRejectedCredentials')],
    [
      'model_permission_denied',
      displayText('activity', 'modelConnectionLacksPermissionToSummarize'),
    ],
    ['model_payment_required', displayText('activity', 'modelBillingRequiresAttention')],
    ['model_body_storage_full', displayText('activity', 'notEnoughDiskSpaceForKiteData')],
    ['worker_unavailable', displayText('activity', 'localChatServiceUnavailable')],
    ['service_unavailable', displayText('activity', 'kiteServiceUnavailable')],
    ['service_draining', displayText('activity', 'kiteServiceShuttingDown')],
    ['service_shutdown', displayText('activity', 'serviceShutdownInterruptedCompaction')],
    ['execution_failed', displayText('activity', 'noFurtherFailureDetailsRecorded')],
  ]);

function isFailureCode(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(value);
}

export function compressionFailureReason(value: unknown): string | undefined {
  const code = compressionFailureCode(value);
  return code
    ? (failureReasons().get(code) ?? displayText('activity', 'compressionStatusErrorCode', [code]))
    : undefined;
}

function compressionFailureCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return isFailureCode(value) ? value : undefined;
  const { reason, code, message } = value as {
    reason?: unknown;
    code?: unknown;
    message?: unknown;
  };
  return [reason, code, message].find(isFailureCode);
}

const uncertainReceipts = new Set([
  'network_outcome_unknown',
  'native_request_failed',
  'invalid_response',
  'response_too_large',
  'compression_scope_mismatch',
  'compression_receipt_mismatch',
  'compression_run_unavailable',
]);

export function manualCompressionFailure(value: unknown, rejected = false) {
  const code = compressionFailureCode(value);
  const outcomeUnknown = !rejected && (!code || uncertainReceipts.has(code));
  if (outcomeUnknown)
    return {
      outcomeUnknown,
      message: displayText('activity', 'compactionUnverifiedCheckTheOriginalResultIn'),
    };
  if (code === 'compression_intent_pending' || code === 'compression_intent_already_saved')
    return {
      outcomeUnknown,
      message: displayText('activity', 'compactionOrResetPendingVerificationCheckChat'),
    };
  const reason = compressionFailureReason(value);
  return {
    outcomeUnknown,
    message: reason
      ? displayText('activity', 'manualCompactionUnavailable', [reason])
      : displayText('activity', 'manualCompactionDeniedWithoutAReason'),
  };
}
