import { ArrowDown01Icon, GitBranchIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useLayoutEffect, useRef } from 'react';
import { Button } from './components/ui/button';
import { CodeBlock, CodeBlockContent } from './components/ui/code-block';
import { ScrollArea } from './components/ui/scroll-area';
import { Spinner } from './components/ui/spinner';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/ui/trace';
import type { WorktreeGitResult, WorktreePreparation } from './types';
import { useTerminalText } from './useTerminalText';

const titles: Record<WorktreePreparation['status'], string> = {
  creating: '正在创建工作树',
  cancelling: '正在取消创建工作树',
  created: '已创建工作树',
  cancelled: '已取消创建工作树',
  failed: '工作树创建失败',
};

function gitCommand(args: readonly string[]) {
  return ['git', ...args.map((arg) => (/^[\w./:-]+$/u.test(arg) ? arg : JSON.stringify(arg)))].join(
    ' ',
  );
}

function GitCommandStep({
  args,
  waiting,
  running,
  result,
}: {
  args: readonly string[];
  waiting: string;
  running: boolean;
  result?: WorktreeGitResult;
}) {
  const exitCode = result?.exitCode;
  const failed = exitCode != null && exitCode !== 0;
  const meta =
    result?.running && running
      ? '执行中'
      : !result
        ? waiting
        : exitCode == null
          ? '未取得退出码'
          : `退出码 ${exitCode}`;
  return (
    <span className="worktree-log-step">
      <span className="worktree-log-command">
        <span className="shell-prompt" aria-hidden="true">
          ${' '}
        </span>
        <span data-worktree-command>{gitCommand(args)}</span>
      </span>
      {result?.stdout && <span className="worktree-log-line">{result.stdout}</span>}
      {result?.stderr && (
        <span className="worktree-log-line" data-git-failed={failed || undefined}>
          {result.stderr}
        </span>
      )}
      <span className="worktree-log-line" data-git-failed={failed || undefined}>
        {meta}
        {result?.truncated && ' · 输出已截断'}
      </span>
    </span>
  );
}

export function WorktreePreparationActivity({ worktree }: { worktree: WorktreePreparation }) {
  const viewport = useRef<HTMLDivElement>(null);
  const { gitCommands, reason, requestSubmitted, status } = useTerminalText(viewport, worktree);
  const running = status === 'creating' || status === 'cancelling';
  const activeStatus = worktree.status;
  const active = activeStatus === 'creating' || activeStatus === 'cancelling';
  const previousHeight = useRef<number | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: New log text changes the viewport height.
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const oldHeight = previousHeight.current;
    const follow =
      oldHeight === undefined ? running : oldHeight - node.clientHeight - node.scrollTop < 24;
    if (follow) node.scrollTop = node.scrollHeight;
    previousHeight.current = node.scrollHeight;
  }, [gitCommands?.results, running]);
  const unavailableResult = running && !gitCommands?.verified ? '执行待核实' : '未保存输出和退出码';
  const addExitCode = gitCommands?.results?.add?.exitCode;
  const checkoutSkipped =
    typeof addExitCode === 'number' && addExitCode !== 0 && !gitCommands?.results?.checkout;
  const gitReportedFailure = Object.values(gitCommands?.results ?? {}).some(
    ({ exitCode, stderr }) => exitCode !== null && exitCode !== 0 && stderr,
  );
  const failureText = status === 'failed' && !gitReportedFailure ? reason : undefined;
  let emptyLog = '未保存 Git 命令输出。';
  if (status === 'creating')
    emptyLog = requestSubmitted ? '已提交创建请求。' : '正在准备创建请求。';
  if (status === 'cancelling') emptyLog = '正在停止 Git 执行。';
  return (
    <TraceCollapsible asChild defaultOpen>
      <article aria-label="创建工作树" className="tool-activity worktree-preparation">
        <TraceCollapsibleTrigger asChild>
          <TraceLine
            asChild
            className="tool-activity-summary"
            status={active ? 'running' : activeStatus === 'failed' ? 'error' : undefined}
          >
            <Button variant="ghost" aria-label={titles[activeStatus]}>
              <TraceIcon className="tool-activity-marker-icon">
                {active ? (
                  <Spinner aria-hidden="true" size={13} />
                ) : (
                  <HugeiconsIcon icon={GitBranchIcon} />
                )}
              </TraceIcon>
              <TraceTitle className="tool-label" role="status">
                {titles[activeStatus]}
              </TraceTitle>
              <TraceIcon className="tool-activity-chevron">
                <HugeiconsIcon icon={ArrowDown01Icon} />
              </TraceIcon>
            </Button>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="tool-activity-content">
          <CodeBlock className="shell-output worktree-preparation-details">
            <ScrollArea
              className="shell-output-scroll"
              fade="y"
              chainScroll
              viewportRef={viewport}
              viewportClassName="shell-output-viewport"
              viewportProps={{
                role: 'region',
                tabIndex: 0,
                'aria-label': 'Git 执行日志',
                onKeyDown: (event) => {
                  if (
                    event.target === event.currentTarget &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.altKey &&
                    !event.shiftKey &&
                    (event.key === 'Home' || event.key === 'End')
                  ) {
                    // ScrollArea reveals the edge; a second native scroll can move it again.
                    event.preventDefault();
                  }
                },
              }}
            >
              <CodeBlockContent wrap tabIndex={-1}>
                {!gitCommands && !failureText && emptyLog}
                {gitCommands && (
                  <>
                    <GitCommandStep
                      args={gitCommands.add}
                      result={gitCommands.results?.add}
                      waiting={unavailableResult}
                      running={running}
                    />
                    {checkoutSkipped ? (
                      <span className="worktree-log-line">检出命令未执行</span>
                    ) : (
                      <GitCommandStep
                        args={gitCommands.checkout}
                        result={gitCommands.results?.checkout}
                        waiting={unavailableResult}
                        running={running}
                      />
                    )}
                  </>
                )}
                {failureText && <span className="worktree-log-line">{failureText}</span>}
              </CodeBlockContent>
            </ScrollArea>
          </CodeBlock>
        </TraceCollapsibleContent>
      </article>
    </TraceCollapsible>
  );
}
