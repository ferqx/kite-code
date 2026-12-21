import {
  AiElementsIcon,
  ArrowDown01Icon,
  Cursor01Icon,
  Edit02Icon,
  TerminalIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ApprovalOptionView } from '@kite-ai/client';
import { ApprovalHeader, type ApprovalHeaderProps } from './ApprovalHeader';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { DeviceIcon } from './DeviceIcon';
import { useTranslation } from './i18n';
import { cn } from './lib/utils';
import { Button } from './ui';

function ApprovalTarget({
  text,
  tooltip,
  shell,
}: {
  text?: string;
  tooltip?: string;
  shell?: boolean;
}) {
  if (tooltip === undefined) return <code className="approval-command">{text}</code>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard focus exposes the full truncated tool text. */}
        <code className="approval-command" tabIndex={0}>
          {text}
        </code>
      </TooltipTrigger>
      <TooltipContent
        className="kite-client approval-command-tooltip"
        data-shell-command={shell ? '' : undefined}
        side="top"
        align="start"
      >
        <code>{tooltip}</code>
      </TooltipContent>
    </Tooltip>
  );
}

/** Renders only the grants offered by the host; selection directly submits that decision. */
export function Approval({
  header,
  application,
  guiSession,
  terminal,
  operationKind,
  browserSite,
  reviewerHandoff = false,
  nativeWindows = false,
  scopeNote,
  command,
  summary,
  toolLabel,
  tooltipText,
  editRows,
  attachment,
  status,
  options,
  onceLabel,
  scopePresentation,
  disabled,
  onDecide,
  embedded = false,
}: {
  embedded?: boolean;
  header?: ApprovalHeaderProps;
  browserSite?: { origin: string; once: string; site: string; all: string };
  operationKind?: ApprovalHeaderProps['operationKind'];
  terminal?: { purpose?: string };
  guiSession?: { optionId: string; browser: boolean; shellCommand?: string };
  application?: ApprovalHeaderProps['application'];
  reviewerHandoff?: boolean;
  nativeWindows?: boolean;
  scopeNote?: string;
  command?: string;
  summary?: string;
  toolLabel?: string;
  tooltipText?: string;
  editRows?: readonly {
    callId: string;
    path: string;
    counts?: { added: number; removed: number };
  }[];
  attachment?: { phase: 'idle' | 'loading' | 'failed' | 'loaded'; retry?: () => void };
  status?: string;
  options: readonly ApprovalOptionView[];
  onceLabel?: string;
  scopePresentation?: ReadonlyMap<
    string,
    {
      label: string;
      description: string;
      title?: string;
      direct?: 'prefix' | 'session';
    }
  >;
  disabled: boolean;
  onDecide: (optionId: string | null) => void;
}) {
  const uiText = useTranslation('activity');

  if (browserSite || (guiSession && application?.name)) {
    const browser = !!browserSite || !!guiSession?.browser;
    const [before, after] = uiText(browserSite ? 'siteConsentQuestion' : 'guiConsentQuestion', [
      '\uFFFC',
    ]).split('\uFFFC');
    const showContext = header?.child || header?.scopeLabel || (header?.count ?? 0) > 1;
    return (
      <section
        className={cn(
          'tool-approval-form gui-consent',
          browserSite && 'browser-site-consent',
          !embedded && 'notice',
        )}
        aria-label={uiText('toolApproval')}
      >
        {showContext && <ApprovalHeader {...header} application={undefined} />}
        <div className="gui-consent-source" data-browser={browser || undefined}>
          <DeviceIcon browser={browser} />
          {browserSite
            ? 'Browser'
            : guiSession?.shellCommand
              ? 'Shell GUI'
              : browser
                ? 'Browser Use'
                : 'Computer Use'}
        </div>
        <h3>
          {before}
          <bdi>{browserSite?.origin ?? application?.name}</bdi>
          {after}
        </h3>
        {guiSession?.shellCommand && (
          <>
            <code className="gui-consent-command">{guiSession.shellCommand}</code>
            <p>{uiText('guiShellScope')}</p>
          </>
        )}
        <div className="approval-actions">
          {browserSite && (
            <Button
              className="approval-all-sites"
              variant="ghost"
              disabled={disabled}
              onClick={() => onDecide(browserSite.all)}
            >
              {uiText('allowAllWebsites')}
            </Button>
          )}
          {status ? (
            <span className="approval-submission" role="status" title={status}>
              {status}
            </span>
          ) : (
            <Button className="approval-deny" disabled={disabled} onClick={() => onDecide(null)}>
              {uiText('deny')}
            </Button>
          )}
          {browserSite ? (
            <div className="approval-confirm approval-split">
              <Button
                className="primary"
                disabled={disabled}
                onClick={() => onDecide(browserSite.once)}
              >
                {uiText('allowWebsiteOnce')}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    className="primary"
                    disabled={disabled}
                    aria-label={uiText('moreApprovalOptions')}
                  >
                    <HugeiconsIcon icon={ArrowDown01Icon} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  className="kite-client approval-menu"
                  side="top"
                  align="end"
                  sideOffset={8}
                >
                  <DropdownMenuItem disabled={disabled} onSelect={() => onDecide(browserSite.once)}>
                    {uiText('allowWebsiteOnce')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={disabled}
                    aria-description={uiText('websiteSessionNote')}
                    onSelect={() => onDecide(browserSite.site)}
                  >
                    {uiText('allowThisWebsite')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            guiSession && (
              <Button
                className="primary"
                disabled={disabled}
                onClick={() => onDecide(guiSession.optionId)}
              >
                {uiText('allowGuiSession')}
              </Button>
            )
          )}
        </div>
      </section>
    );
  }

  const once = options.find((option) => option.kind === 'once');
  // The host prepends a fixed question to the original once option. Older
  // Windows requests only have the native scope notice, already shown below.
  const detail = reviewerHandoff ? once?.presentation.details[0] : undefined;
  const question = detail !== scopeNote ? detail : undefined;
  const shellScope = command !== undefined && scopeNote;
  const headingNote = shellScope ? (
    <span
      className="approval-native-scope"
      title={[question, scopeNote].filter(Boolean).join('\n')}
      aria-description={question}
    >
      {nativeWindows ? uiText('internetAndExternalFileAccess') : scopeNote}
    </span>
  ) : (
    question
  );
  const operation = terminal || operationKind;
  const showHeader = operation || header || !embedded || application;
  const subsequent = options.filter((option) => option.kind === 'scope');
  const direct = terminal
    ? undefined
    : (subsequent.find((option) => scopePresentation?.get(option.optionId)?.direct === 'prefix') ??
      subsequent.find((option) => scopePresentation?.get(option.optionId)?.direct === 'session'));
  const directCopy = direct && scopePresentation?.get(direct.optionId);
  const menu = !direct && subsequent.length > 0;
  const label = application?.name ? uiText('allowControlOf', [application.name]) : onceLabel;
  return (
    <section
      className={cn('tool-approval-form', !embedded && 'notice', operation && 'operation-consent')}
      onKeyDown={
        operation
          ? (event) => {
              if (
                event.key === 'Escape' &&
                !event.defaultPrevented &&
                !disabled &&
                !status &&
                event.currentTarget.contains(event.target as Node)
              ) {
                event.stopPropagation();
                event.preventDefault();
                onDecide(null);
              }
            }
          : undefined
      }
      aria-label={uiText('toolApproval')}
    >
      {showHeader && (
        <ApprovalHeader
          {...(header ?? { title: embedded ? undefined : uiText('manualApprovalRequired') })}
          {...(terminal ? { terminal: true, title: uiText('shellTerminal') } : {})}
          {...(operationKind ? { operationKind, title: toolLabel } : {})}
          application={application}
          handoffNote={terminal && !shellScope ? undefined : headingNote}
        />
      )}
      {operationKind && (
        <h3>
          {uiText(
            (
              {
                search: 'searchConsent',
                read: 'readConsent',
                mcp: 'mcpConsent',
                fileRead: 'fileReadConsent',
                fileWrite: 'fileWriteConsent',
                fileEdit: 'fileEditConsent',
                create: 'worktreeCreateConsent',
                remove: 'worktreeRemoveConsent',
                exit: 'worktreeExitConsent',
              } as const
            )[operationKind],
          )}
        </h3>
      )}
      {terminal && (
        <h3>
          {question ||
            (terminal.purpose
              ? uiText('shellConsentPurpose', [terminal.purpose.replace(/[。？?]+$/u, '')])
              : uiText('shellConsentQuestion'))}
        </h3>
      )}
      {!showHeader && headingNote && <p className="approval-handoff-note">{headingNote}</p>}
      {scopeNote && !shellScope && <p className="approval-native-scope">{scopeNote}</p>}
      {application ? (
        <div className="approval-tool-line" aria-hidden="true" />
      ) : (
        <TooltipProvider delayDuration={350}>
          {editRows ? (
            <ol className="approval-edit-list" aria-label={uiText('batchEdits')}>
              {editRows.map(({ callId, path, counts }) => (
                <li className="approval-tool-line" key={callId}>
                  <HugeiconsIcon
                    icon={Edit02Icon}
                    className="approval-edit-icon"
                    aria-hidden="true"
                  />
                  <ApprovalTarget text={path.split(/[\\/]/).at(-1) || path} tooltip={path} />
                  {counts && (
                    <>
                      <span className="approval-edit-line-counts" aria-hidden="true">
                        <span>+{counts.added}</span>
                        <span>−{counts.removed}</span>
                      </span>
                      <span className="approval-edit-count-description">
                        {uiText('linesAddedRemoved', [counts.added, counts.removed])}
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <div className="approval-tool-line">
              {!operation && (
                <span className="approval-tool-label">
                  <HugeiconsIcon
                    icon={command ? TerminalIcon : AiElementsIcon}
                    aria-hidden="true"
                  />
                  {toolLabel ?? (command ? 'Shell' : uiText('tool'))}
                </span>
              )}
              <ApprovalTarget
                text={command ?? summary}
                tooltip={tooltipText}
                shell={command !== undefined}
              />
              {attachment?.phase === 'failed' && attachment.retry && (
                <Button variant="ghost" size="xs" onClick={attachment.retry}>
                  {uiText('checkAgain')}
                </Button>
              )}
            </div>
          )}
        </TooltipProvider>
      )}
      {application && directCopy?.direct === 'session' && (
        <p className="approval-application-scope">{directCopy.description}</p>
      )}
      <div className="approval-actions" data-direct={direct ? true : undefined}>
        {status ? (
          <span className="approval-submission" role="status" title={status}>
            {status}
          </span>
        ) : (
          <Button className="approval-deny" disabled={disabled} onClick={() => onDecide(null)}>
            {uiText('deny')}
            {operation && <span aria-hidden="true" data-key="Esc" />}
          </Button>
        )}
        <div className={cn('approval-confirm', menu && 'approval-split')}>
          {direct && directCopy && (
            <Button
              className="approval-reuse"
              disabled={disabled}
              title={directCopy.description}
              aria-description={directCopy.description}
              onClick={() => onDecide(direct.optionId)}
            >
              {directCopy.label}
            </Button>
          )}
          <Button
            className="primary"
            disabled={disabled || !once}
            aria-description={label && once ? uiText('approveOnce') : undefined}
            onClick={() => once && onDecide(once.optionId)}
          >
            {application && (
              <HugeiconsIcon icon={Cursor01Icon} data-icon="inline-start" aria-hidden="true" />
            )}
            <span className="approval-once-label">
              {operation && once
                ? uiText('allowWebsiteOnce')
                : !once || direct || (reviewerHandoff && command)
                  ? uiText('justThisOnce')
                  : (label ?? once.presentation.label)}
            </span>
            {operation && <span aria-hidden="true" data-key="↵" />}
          </Button>
          {menu && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  className="primary"
                  disabled={disabled}
                  aria-label={uiText('moreApprovalOptions')}
                >
                  <HugeiconsIcon icon={ArrowDown01Icon} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                className="kite-client approval-menu"
                side="top"
                align="end"
                sideOffset={8}
              >
                <DropdownMenuGroup>
                  {operation && once && (
                    <DropdownMenuItem disabled={disabled} onSelect={() => onDecide(once.optionId)}>
                      {uiText('allowWebsiteOnce')}
                    </DropdownMenuItem>
                  )}
                  {subsequent.map((option) => {
                    const compact = scopePresentation?.get(option.optionId);
                    return (
                      <DropdownMenuItem
                        key={option.optionId}
                        disabled={disabled}
                        aria-description={compact?.description}
                        title={compact?.title ?? compact?.description}
                        onSelect={() => onDecide(option.optionId)}
                      >
                        {compact ? (
                          <span className="approval-scope-option">
                            {compact.label}
                            {operation && (
                              <span aria-hidden="true" className="operation-scope-info" />
                            )}
                          </span>
                        ) : (
                          <span className="approval-session-option">
                            <span>{option.presentation.label}</span>
                            {option.presentation.details.map((detail, index) => (
                              <small key={index}>{detail}</small>
                            ))}
                          </span>
                        )}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </section>
  );
}
