import { GitBranchIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Spinner } from './components/ui/spinner';
import { TraceIcon, TraceLine, TraceTitle } from './components/ui/trace';
import type { WorktreePreparation } from './types';

const titles: Record<WorktreePreparation['status'], string> = {
  creating: '正在创建工作树…',
  cancelling: '正在取消创建工作树',
  cleaning: '正在清理工作树',
  created: '已创建工作树',
  cancelled: '已取消创建工作树',
  failed: '工作树创建失败',
};

export function WorktreePreparationActivity({ worktree }: { worktree: WorktreePreparation }) {
  const { branch, reason, status } = worktree;
  const running = status === 'creating' || status === 'cancelling' || status === 'cleaning';
  return (
    <article aria-label="创建工作树" className="tool-activity worktree-preparation">
      <TraceLine
        className="tool-activity-summary worktree-preparation-summary"
        status={running ? 'running' : status === 'failed' ? 'error' : undefined}
      >
        <TraceIcon className="tool-activity-marker-icon">
          {running ? (
            <Spinner aria-hidden="true" size={13} />
          ) : (
            <HugeiconsIcon icon={GitBranchIcon} />
          )}
        </TraceIcon>
        <TraceTitle className="tool-label" role="status">
          {titles[status]}
        </TraceTitle>
        <code className="worktree-preparation-branch" title={branch}>
          {branch}
        </code>
      </TraceLine>
      {status === 'failed' && reason && <p className="worktree-preparation-reason">{reason}</p>}
    </article>
  );
}
