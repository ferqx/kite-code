import type { Message } from '@kite-ai/ui/desktop';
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

function failureReason(code: string | undefined) {
  switch (code) {
    case 'worktree_invalid_branch':
    case 'invalid_base_ref':
      return '所选起始分支或提交已不可用。';
    case 'workspace_missing':
    case 'worktree_root_changed':
    case 'not_git_repository':
      return '项目的 Git 仓库已变化或无法访问。';
    case 'git_process_start_failed':
      return '当前项目无法运行 Git。';
    case 'workspace_untrusted':
    case 'workspace_trust_changed':
      return '当前项目缺少创建工作树所需的授权。';
    case 'git_permission_denied':
      return 'Git 缺少创建工作树所需的文件权限。';
    case 'desktop_worktree_directory_invalid':
      return '默认工作树目录已不可用。请在设置的「常规」中修改目录，再次发送。';
    default:
      return 'Git 工作树未能完成创建。';
  }
}

/** Put each preparation after its own input, retaining attempts with no accepted input. */
export function insertWorktreePreparation(
  messages: Message[],
  history: readonly WorktreeHistory[],
  input: (commandId: string) => string | undefined,
) {
  if (!history.length) return messages;
  const remaining: Message[] = [];
  for (const row of history) {
    const { branch, commandId, gitCommands, reason, requestSubmitted } = row;
    // The Store keeps the creation failure code or clears it for a confirmed cancellation.
    const status = worktreeDisplayStatus(row.status, reason);
    const activity: Message = {
      id: `worktree-preparation:${commandId}`,
      role: 'tool',
      text: '',
      settled: worktreeProgress(status) === 3,
      preparationWorktree: {
        commandId,
        branch,
        status,
        ...(requestSubmitted && { requestSubmitted }),
        ...(gitCommands && { gitCommands }),
        ...(status === 'failed' ? { reason: failureReason(reason) } : {}),
      },
    };
    const inputId = input(commandId);
    const index = messages.findIndex((message) => message.id === inputId);
    if (index < 0) {
      remaining.push(activity);
      continue;
    }
    const owner = messages[index]!;
    if (status === 'failed' && !owner.text && !owner.hasAttachments) {
      messages[index] = { ...owner, presentationKey: commandId, text: '附件消息', copyText: null };
    } else if ((owner.presentationKey ?? owner.id) !== commandId)
      messages[index] = { ...owner, presentationKey: commandId };
    messages.splice(index + 1, 0, activity);
    messages.splice(index, 0, ...remaining.splice(0));
  }
  // A cancelled preparation can withdraw the only input. Keep its row visible.
  messages.push(...remaining);
  return messages;
}
