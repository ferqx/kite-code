import type { Message } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';

import type {
  NativeConversationResult,
  NativeDraft,
  NativeState,
  NativeWorktreePreparation,
} from './native-bridge';

type WorktreeHistory = NonNullable<NativeState['conversationWorktrees']>[number];
type WorktreeStatus = NonNullable<NativeConversationResult['worktree']>['status'];

const progress: Record<WorktreeStatus, number> = {
  creating: 0,
  cancelling: 1,
  cleaning: 2,
  created: 3,
  cancelled: 3,
  failed: 3,
};

export function worktreeProgress(status: WorktreeStatus | undefined) {
  return status ? progress[status] : -1;
}

export function worktreePreparationEnded(status: WorktreeStatus | undefined) {
  return status === 'cleaning' || status === 'cancelled' || status === 'failed';
}

function worktreeDisplayStatus(
  status: WorktreeStatus,
  reason?: string,
): Exclude<WorktreeStatus, 'cleaning'> {
  if (status !== 'cleaning') return status;
  return reason && reason !== 'conversation_worktree_cancelled' ? 'failed' : 'cancelled';
}

export function worktreeWithdrawsInput(status: WorktreeStatus | undefined, reason?: string) {
  return status !== undefined && worktreeDisplayStatus(status, reason) === 'cancelled';
}

export function findWorktreePreparation(
  state: NativeState | undefined,
  matches: (preparation: NativeWorktreePreparation) => boolean,
): (NativeWorktreePreparation & { draft?: NativeDraft }) | undefined {
  const latest = state?.worktreePreparation;
  return latest && matches(latest) ? latest : state?.worktreePreparations?.find(matches);
}

function failureReason(code: string | undefined, branch: string) {
  switch (code) {
    case 'invalid_request':
      return displayText('activity', 'firstMessagePreparationRejectedCheckContentAnd');
    case 'input_image_invalid':
    case 'input_image_scope_mismatch':
    case 'native_image_invalid':
    case 'native_image_missing':
      return displayText('activity', 'cannotSaveFirstMessageImagesCheckOr');
    case 'input_file_invalid':
    case 'input_file_scope_denied':
    case 'native_file_invalid':
    case 'native_file_missing':
      return displayText('activity', 'cannotPrepareFirstAttachmentsCheckOrReattach');
    case 'attachment_revision_conflict':
    case 'attachment_bytes_unavailable':
      return displayText('activity', 'attachmentsUnreadableCheckComposer');
    case 'worktree_invalid_branch':
    case 'invalid_base_ref':
      return displayText('activity', 'cannotReadBaseBranchOrCommit', [branch]);
    case 'workspace_missing':
    case 'workspace_removed':
      return displayText('activity', 'sourceProjectRemovedOrFolderMissing');
    case 'worktree_root_changed':
    case 'worktree_repository_mismatch':
    case 'execution_root_changed':
      return displayText('activity', 'sourceFolderOrGitRegistrationChangedCheck');
    case 'not_git_repository':
      return displayText('activity', 'noAccessibleGitRepositoryAtSource');
    case 'git_process_start_failed':
      return displayText('activity', 'cannotStartLocalGitCheckInstallation');
    case 'workspace_untrusted':
    case 'workspace_trust_changed':
    case 'workspace_access_unavailable':
      return displayText('activity', 'cannotVerifyWorktreeAuthorizationCheckPermissions');
    case 'git_permission_denied':
      return displayText('activity', 'osDeniedGitFileAccessCheckSource');
    case 'desktop_worktree_directory_invalid':
    case 'worktree_default_root_unavailable':
      return displayText('activity', 'defaultWorktreeFolderUnavailableCheckGeneralSettings');
    case 'target_exists':
    case 'startup_worktree_target_conflict':
    case 'worktree_occupied':
      return displayText('activity', 'destinationExistsOrUsedByAnotherWorktree');
    case 'unsafe_target_path':
    case 'temporary_worktree_target':
      return displayText('activity', 'invalidIndependentWorktreeDestinationCheckDefaultFolder');
    case 'worktree_target_changed':
    case 'target_identity_changed':
      return displayText('activity', 'destinationOrSourceChangedDuringSetup');
    case 'unsupported_repository_configuration':
      return displayText('activity', 'sourceGitSettingsDoNotSupportWorktree');
    case 'worktree_verification_failed':
    case 'worktree_protocol_error':
      return displayText('activity', 'gitWorktreeRegistrationOrCheckoutVerificationFailed');
    default:
      return displayText('activity', 'noFailureDetailsAvailable');
  }
}

/** Put each preparation after its own input, retaining attempts with no accepted input. */
export function insertWorktreePreparation(
  messages: Message[],
  history: readonly WorktreeHistory[],
  input: (commandId: string, continuationCommandId?: string) => string | undefined,
) {
  if (!history.length) return messages;
  const remaining: Message[] = [];
  for (const row of history) {
    const { branch, commandId, gitCommands, reason, requestSubmitted } = row;
    // The Store keeps the creation failure code or clears it for a confirmed cancellation.
    const status = worktreeDisplayStatus(row.status, reason);
    const failureCode = reason && /^[a-z][a-z0-9_]{1,80}$/u.test(reason) ? reason : undefined;
    const activity: Message = {
      id: `worktree-preparation:${commandId}`,
      role: 'tool',
      text: '',
      settled: worktreeProgress(status) === 3,
      preparationWorktree: {
        commandId,
        branch,
        status,
        ...(row.continuation && { continuingInWorkspace: true }),
        ...(requestSubmitted && { requestSubmitted }),
        ...(gitCommands && { gitCommands }),
        ...(status === 'failed' && { reason: failureReason(failureCode, branch), failureCode }),
      },
    };
    const inputId = input(commandId, row.continuation?.commandId);
    const index = messages.findIndex((message) => message.id === inputId);
    if (index < 0) {
      remaining.push(activity);
      continue;
    }
    const owner = messages[index]!;
    if (status === 'failed' && row.failedImages?.length && !owner.hasAttachments) {
      messages[index] = { ...owner, presentationKey: commandId, hasAttachments: true };
    } else if (status === 'failed' && !owner.text && !owner.hasAttachments) {
      messages[index] = {
        ...owner,
        presentationKey: commandId,
        text: displayText('activity', 'attachmentMessage'),
        copyText: null,
      };
    } else if ((owner.presentationKey ?? owner.id) !== commandId)
      messages[index] = { ...owner, presentationKey: commandId };
    messages.splice(index + 1, 0, activity);
    messages.splice(index, 0, ...remaining.splice(0));
  }
  // A cancelled preparation can withdraw the only input. Keep its row visible.
  messages.push(...remaining);
  return messages;
}
