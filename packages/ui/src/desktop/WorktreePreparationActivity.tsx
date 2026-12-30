import {
  ArrowDown01Icon,
  ArrowRight02Icon,
  Cancel01Icon,
  GitBranchIcon,
  RefreshIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { memo, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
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
import { displayText, useTranslation } from './i18n';
import type { WorktreeGitResult, WorktreePreparation } from './types';
import { useTerminalText } from './use-terminal-text';

const titles: Record<WorktreePreparation['status'], string> = {
  get creating() {
    return displayText('activity', 'creatingWorktree');
  },
  get cancelling() {
    return displayText('activity', 'cancellingWorktreeCreation');
  },
  get created() {
    return displayText('activity', 'worktreeCreated');
  },
  get cancelled() {
    return displayText('activity', 'worktreeCreationCancelled');
  },
  get failed() {
    return displayText('activity', 'worktreeCreationFailed');
  },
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
  const uiText = useTranslation('activity');

  const exitCode = result?.exitCode;
  const failed = exitCode != null && exitCode !== 0;
  const meta =
    result?.running && running
      ? uiText('running')
      : !result
        ? waiting
        : exitCode == null
          ? uiText('exitCodeUnavailable')
          : uiText('exitCode', [exitCode]);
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
        {result?.truncated && uiText('outputTruncated')}
      </span>
    </span>
  );
}

function gitFailureReason(step: string, result: WorktreeGitResult | undefined) {
  if (result?.exitCode == null || result.exitCode === 0) return;
  const lines = (result.stderr.trim() || result.stdout.trim()).split('\n').reverse();
  const diagnostic = (lines.find((line) => /^\s*(fatal|error):/iu.test(line)) ?? lines[0])?.trim();
  const excerpt =
    diagnostic && diagnostic.length > 240 ? `${diagnostic.slice(0, 239)}…` : diagnostic;
  return [displayText('activity', 'failedExit', [step, result.exitCode]), excerpt]
    .filter(Boolean)
    .join(' · ');
}

// Keep the previous log and action height until Radix finishes the closing animation.
const WorktreeDetails = memo(
  function WorktreeDetails({ children }: { open: boolean; children: ReactNode }) {
    return <>{children}</>;
  },
  (_, next) => !next.open,
);

export function WorktreePreparationActivity({
  worktree,
  cancel,
  retry,
  continueInWorkspace,
}: {
  worktree: WorktreePreparation;
  cancel?: { onClick: () => void; disabled: boolean };
  retry?: { formId: string; disabled: boolean };
  continueInWorkspace?:
    | { onClick: () => void; disabled: boolean }
    | { formId: string; value: string; disabled: boolean };
}) {
  const uiText = useTranslation('activity');

  const terminal = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const { gitCommands, failureCode, reason, requestSubmitted, status } = useTerminalText(
    terminal,
    worktree,
  );
  const running = status === 'creating' || status === 'cancelling';
  const created = worktree.status === 'created';
  const [choice, setChoice] = useState<{ commandId: string; created: boolean; open: boolean }>();
  const manual = choice?.commandId === worktree.commandId && choice.created === created;
  const open = manual ? choice.open : !created;
  const activeStatus = worktree.status;
  const active = activeStatus === 'creating' || activeStatus === 'cancelling';
  const retryAction = activeStatus === 'failed' ? retry : undefined;
  const continueAction = active || activeStatus === 'failed' ? continueInWorkspace : undefined;
  const title = worktree.continuingInWorkspace
    ? active
      ? uiText('switchingToCurrentProject')
      : uiText('continuingInCurrentProject')
    : titles[activeStatus];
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
  const unavailableResult =
    running && !gitCommands?.verified
      ? uiText('runUnverified')
      : uiText('outputAndExitCodeNotSaved');
  const addExitCode = gitCommands?.results?.add?.exitCode;
  const checkoutSkipped =
    typeof addExitCode === 'number' && addExitCode !== 0 && !gitCommands?.results?.checkout;
  const failureReason =
    status === 'failed'
      ? (gitFailureReason(uiText('registerWorktree'), gitCommands?.results?.add) ??
        gitFailureReason(uiText('checkOutWorktree'), gitCommands?.results?.checkout) ??
        reason)
      : undefined;
  let emptyLog = uiText('gitOutputNotSaved');
  if (status === 'creating')
    emptyLog = requestSubmitted
      ? uiText('creationRequestSubmitted')
      : uiText('preparingCreationRequest');
  if (status === 'cancelling')
    emptyLog = worktree.continuingInWorkspace
      ? uiText('preparingFirstMessage')
      : uiText('stoppingWorktreeCreation');
  return (
    <TraceCollapsible
      asChild
      open={open}
      onOpenChange={(next) => setChoice({ commandId: worktree.commandId, created, open: next })}
    >
      <article
        data-restored-expanded={(!manual && open) || undefined}
        aria-label={uiText('createWorktree')}
        className="tool-activity worktree-preparation"
      >
        <div className="tool-activity-heading-row">
          <TraceCollapsibleTrigger asChild>
            <TraceLine
              asChild
              className="tool-activity-summary"
              status={active ? 'running' : activeStatus === 'failed' ? 'error' : undefined}
            >
              <Button variant="ghost" aria-label={title}>
                <TraceIcon className="tool-activity-marker-icon">
                  {active ? (
                    <Spinner aria-hidden="true" size={13} />
                  ) : (
                    <HugeiconsIcon icon={GitBranchIcon} />
                  )}
                </TraceIcon>
                <TraceTitle className="tool-label" role="status">
                  {title}
                </TraceTitle>
                <TraceIcon className="tool-activity-chevron">
                  <HugeiconsIcon icon={ArrowDown01Icon} />
                </TraceIcon>
              </Button>
            </TraceLine>
          </TraceCollapsibleTrigger>
        </div>
        <TraceCollapsibleContent className="tool-activity-content">
          <WorktreeDetails open={open}>
            <CodeBlock ref={terminal} className="shell-output worktree-preparation-details">
              {(failureReason || failureCode) && (
                <div className="worktree-failure-summary">
                  {failureReason && <p>{failureReason}</p>}
                  {failureCode && (
                    <p>
                      {uiText('errorCode')}
                      <code>{failureCode}</code>
                    </p>
                  )}
                </div>
              )}
              {(gitCommands || !failureCode) && (
                <ScrollArea
                  className="shell-output-scroll"
                  fade="y"
                  chainScroll
                  viewportRef={viewport}
                  viewportClassName="shell-output-viewport"
                  viewportProps={{
                    role: 'region',
                    tabIndex: 0,
                    'aria-label': uiText('gitLog'),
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
                    {gitCommands ? (
                      <>
                        <GitCommandStep
                          args={gitCommands.add}
                          result={gitCommands.results?.add}
                          waiting={unavailableResult}
                          running={running}
                        />
                        {checkoutSkipped ? (
                          <span className="worktree-log-line">{uiText('checkoutNotRun')}</span>
                        ) : (
                          <GitCommandStep
                            args={gitCommands.checkout}
                            result={gitCommands.results?.checkout}
                            waiting={unavailableResult}
                            running={running}
                          />
                        )}
                      </>
                    ) : (
                      emptyLog
                    )}
                  </CodeBlockContent>
                </ScrollArea>
              )}
            </CodeBlock>
            {(cancel || retryAction || continueAction) && (
              <div className="worktree-preparation-actions">
                {cancel && (
                  <Button
                    variant="secondary"
                    disabled={cancel.disabled}
                    onClick={cancel.onClick}
                    aria-label={uiText('cancelWorktreeCreation')}
                  >
                    <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
                    {uiText('cancel')}
                  </Button>
                )}
                {retryAction && (
                  <Button
                    type="submit"
                    variant="secondary"
                    form={retryAction.formId}
                    disabled={retryAction.disabled}
                    aria-label={uiText('retryWorktreeCreation')}
                  >
                    <HugeiconsIcon icon={RefreshIcon} aria-hidden="true" />
                    {uiText('retry')}
                  </Button>
                )}
                {continueAction && (
                  <Button
                    variant="secondary"
                    disabled={continueAction.disabled}
                    {...('formId' in continueAction
                      ? {
                          type: 'submit',
                          form: continueAction.formId,
                          name: 'composer-action',
                          value: continueAction.value,
                        }
                      : { type: 'button', onClick: continueAction.onClick })}
                  >
                    <HugeiconsIcon icon={ArrowRight02Icon} aria-hidden="true" />
                    {uiText('createWithoutWorktree')}
                  </Button>
                )}
              </div>
            )}
          </WorktreeDetails>
        </TraceCollapsibleContent>
      </article>
    </TraceCollapsible>
  );
}
