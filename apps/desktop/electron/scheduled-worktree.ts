import { ClientError, type StartCommandRequest } from '@kite-ai/client';
import type { StartupWorktreeAttemptView, StartupWorktreeRequest } from '@kite-ai/service/paired';
import type { ScheduledTaskRun, ScheduledTaskRunUpdate } from '../src/scheduled-task-types';
import type { StartupWorktreePort } from './conversation-worktree';

type Operation = Extract<
  StartupWorktreeRequest,
  { operation: 'reserve' | 'lookup' | 'submit' | 'failPreparation' }
>;
/** The reservation owns both Session creation and the first Run. Never fall back to the source tree. */
export function scheduledWorktree(run: ScheduledTaskRun, port: StartupWorktreePort | undefined) {
  const expectedStoreId = run.task.storeId;
  const scope = { expectedStoreId, commandId: run.startCommandId };
  const workspaceId = run.task.workspaceId;
  if (!workspaceId || !port) throw new ClientError('scheduled_worktree_unavailable');

  async function call(request: Operation) {
    const { attempts } = await port!(request);
    const row = attempts[0];
    if (
      attempts.length !== 1 ||
      !row ||
      row.storeId !== expectedStoreId ||
      row.workspaceId !== workspaceId ||
      row.sessionId !== run.sessionId ||
      row.creationCommandId !== run.createCommandId ||
      row.commandId !== run.startCommandId ||
      row.startBranch !== run.task.worktreeBranch ||
      row.continuationCommandId !== undefined
    )
      throw new ClientError('scheduled_worktree_unconfirmed');
    return row;
  }
  return {
    reserve: () =>
      call({
        operation: 'reserve',
        ...scope,
        workspaceId,
        sessionId: run.sessionId,
        creationCommandId: run.createCommandId,
        title: run.task.name,
        content: run.task.prompt,
        ...(run.task.worktreeBranch && { startBranch: run.task.worktreeBranch }),
      }),
    submit: ({ expectedStoreId: _store, commandId: _command, ...request }: StartCommandRequest) =>
      call({ operation: 'submit', ...scope, request }),
    fail: (reason: string) => call({ operation: 'failPreparation', ...scope, reason }),
    lookup: () => call({ operation: 'lookup', ...scope, sessionId: run.sessionId }),
  };
}

export function worktreeError(code?: string, branch?: string) {
  switch (code) {
    case 'scheduled_permission_failed':
    case 'scheduled_permission_unknown':
    case 'scheduled_stopped_before_start':
      return code;
    case 'worktree_worker_unavailable':
      return 'scheduled_worktree_unavailable';
    case 'invalid_base_ref':
    case 'worktree_invalid_branch':
      return branch ? 'scheduled_worktree_branch_unavailable' : 'scheduled_worktree_failed';
    case 'temporary_worktree_target':
    case 'unsafe_target_path':
    case 'desktop_worktree_directory_invalid':
    case 'worktree_default_root_unavailable':
      return 'scheduled_worktree_directory';
    case 'workspace_removed':
    case 'workspace_missing':
      return 'scheduled_workspace_missing';
    case 'workspace_untrusted':
    case 'workspace_trust_changed':
    case 'workspace_access_unavailable':
      return 'workspace_untrusted';
    case 'not_git_repository':
      return 'not_git_repository';
    default:
      return 'scheduled_worktree_failed';
  }
}

export function worktreeProgress(
  row: StartupWorktreeAttemptView,
): ScheduledTaskRunUpdate | undefined {
  switch (row.phase) {
    case 'accepted':
      return undefined;
    case 'failed':
      return {
        status: 'failed',
        error: worktreeError(row.code, row.startBranch),
        settlementVersion: 1,
      };
    case 'cancelled':
      return { status: 'cancelled', error: null, settlementVersion: 1 };
    case 'reserved':
      return { status: 'unknown', error: 'scheduled_worktree_unconfirmed' };
    case 'creating':
    case 'cleaning':
    case 'cancelling':
      return { status: 'starting', error: null };
  }
}
