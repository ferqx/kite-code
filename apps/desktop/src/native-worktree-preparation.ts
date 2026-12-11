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

function failureReason(code: string | undefined, branch: string) {
  switch (code) {
    case 'invalid_request':
      return '首条消息的准备请求被拒绝。请检查正文和附件。';
    case 'input_image_invalid':
    case 'input_image_scope_mismatch':
    case 'native_image_invalid':
    case 'native_image_missing':
      return '无法保存首条消息的图片。请检查或重新添加图片。';
    case 'input_file_invalid':
    case 'input_file_scope_denied':
    case 'native_file_invalid':
    case 'native_file_missing':
      return '无法准备首条消息的文件附件。请检查或重新添加文件。';
    case 'attachment_revision_conflict':
    case 'attachment_bytes_unavailable':
      return '无法读取本次发送所用的附件。请核对输入框中的附件。';
    case 'worktree_invalid_branch':
    case 'invalid_base_ref':
      return `无法读取起始分支或提交「${branch}」。`;
    case 'workspace_missing':
    case 'workspace_removed':
      return '来源项目已移除或找不到来源目录。';
    case 'worktree_root_changed':
    case 'worktree_repository_mismatch':
    case 'execution_root_changed':
      return '来源仓库的目录或 Git 登记已变化。请核对项目路径。';
    case 'not_git_repository':
      return '来源目录没有可访问的 Git 仓库。';
    case 'git_process_start_failed':
      return '无法启动本机 Git 进程。请检查 Git 是否可用。';
    case 'workspace_untrusted':
    case 'workspace_trust_changed':
    case 'workspace_access_unavailable':
      return '无法确认项目的工作树创建授权。请核对项目权限。';
    case 'git_permission_denied':
      return '操作系统拒绝了 Git 的文件访问。请检查来源仓库和目标目录的权限。';
    case 'desktop_worktree_directory_invalid':
    case 'worktree_default_root_unavailable':
      return '默认工作树目录不可用。请在设置的「常规」中检查目录。';
    case 'target_exists':
    case 'startup_worktree_target_conflict':
    case 'worktree_occupied':
      return '目标目录已存在或已被其他工作树占用。';
    case 'unsafe_target_path':
    case 'temporary_worktree_target':
      return '目标目录不适合保存独立的工作树。请检查默认工作树目录。';
    case 'worktree_target_changed':
    case 'target_identity_changed':
      return '工作树的目标目录或来源仓库在准备期间发生了变化。';
    case 'unsupported_repository_configuration':
      return '来源仓库的 Git 配置不支持创建工作树。';
    case 'worktree_verification_failed':
    case 'worktree_protocol_error':
      return 'Git 返回的工作树登记或检出结果未通过核验。';
    default:
      return '这次尝试缺少可用的失败详情。';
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
