import {
  Add01Icon,
  Cancel01Icon,
  ComputerIcon,
  Folder01Icon,
  GitBranchIcon,
  GitForkIcon,
  MoreHorizontalIcon,
  Search01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ComponentProps, useId, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Input } from './components/ui/input';
import { PillSelectTrigger } from './components/ui/pill-select-trigger';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from './components/ui/popover';
import { Separator } from './components/ui/separator';
import { Switch } from './components/ui/switch';
import { useTranslation } from './i18n';

import { Button } from './ui';

export interface NewConversationProps {
  projects: readonly { path: string; label: string }[];
  workspace: string;
  sessionBound?: boolean;
  sandboxNotice?: { busy: boolean; enable(): void; dismiss(): void };
  branch?: { current?: string; branches: readonly string[]; label: string; repository: boolean };
  worktree?: {
    enabled: boolean;
    available: boolean;
    branch?: string;
    currentBranch?: string;
    issue?: string;
    onEnabledChange: (enabled: boolean) => void;
    onBranch: (branch: string | undefined) => void;
  };
  busy: boolean;
  branchBusy?: boolean;
  onProject: (path: string) => void;
  onAddProject: () => void;
  projectless?: { selected: boolean; onSelect: () => void };
  onBranch: (branch: string) => void;
  onRefreshBranch: () => void;
}

export function NewConversationWelcome({ projectless = false }: { projectless?: boolean }) {
  const copy = useTranslation('common');

  return (
    <section className="new-conversation-welcome" aria-label={copy('newChat')}>
      <h1>
        <span>{projectless ? copy('welcome') : copy('welcomeProject')}</span>
      </h1>
    </section>
  );
}

type ContextMenuOption = {
  value: string;
  label: string;
  suffix?: string;
  detail?: string;
  disabled?: boolean;
};

function ContextMenu(props: {
  name: string;
  label: string;
  icon?: ComponentProps<typeof HugeiconsIcon>['icon'];
  selected?: string;
  options: readonly ContextMenuOption[];
  singleLine?: boolean;
  disabled: boolean;
  onSelect: (value: string) => void;
  action?: { label: string; run: () => void };
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="context-selector">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <PillSelectTrigger
            className="context-trigger"
            aria-label={props.name}
            title={props.label}
            disabled={props.disabled}
            leading={props.icon && <HugeiconsIcon icon={props.icon} aria-hidden="true" />}
          >
            {props.label}
          </PillSelectTrigger>
        </DropdownMenuTrigger>
        {open && (
          <DropdownMenuContent
            forceMount
            className="context-menu"
            data-single-line={props.singleLine || undefined}
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={16}
            loop
            portalled={false}
            aria-label={props.name}
          >
            <div data-slot="selection-menu-viewport">
              {props.options.length > 0 && (
                <>
                  <DropdownMenuRadioGroup value={props.selected}>
                    <DropdownMenuGroup>
                      {props.options.map((option) => (
                        <DropdownMenuRadioItem
                          key={option.value}
                          className="context-menu-item"
                          value={option.value}
                          disabled={option.disabled}
                          title={props.singleLine ? option.label : undefined}
                          indicatorPosition="end"
                          onSelect={() => props.onSelect(option.value)}
                        >
                          <span className="context-menu-label">
                            <span className="context-menu-option-name">{option.label}</span>
                            {option.suffix && (
                              <span className="context-menu-option-suffix">{option.suffix}</span>
                            )}
                            {option.detail && <small>{option.detail}</small>}
                          </span>
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuGroup>
                  </DropdownMenuRadioGroup>
                  {props.action && <DropdownMenuSeparator />}
                </>
              )}
              {props.action && (
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    className="context-menu-item context-menu-action"
                    onSelect={props.action.run}
                  >
                    <span>{props.action.label}</span>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              )}
            </div>
          </DropdownMenuContent>
        )}
      </DropdownMenu>
    </div>
  );
}

/** The same registered-project selector is used by new conversations and scheduled work. */
export function ProjectSelector(props: {
  projects: readonly { id: string; label: string }[];
  value: string;
  disabled?: boolean;
  onChange: (id: string) => void;
  onAddProject?: () => void;
  projectless?: NewConversationProps['projectless'];
}) {
  const copy = useTranslation('common');

  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const label = props.projectless?.selected
    ? copy('noProject')
    : (props.projects.find((project) => project.id === props.value)?.label ??
      copy('chooseProject'));
  const icon = props.projectless?.selected ? ComputerIcon : Folder01Icon;
  const query = search.trim().toLocaleLowerCase();
  const matches = props.projects.filter((project) =>
    project.label.toLocaleLowerCase().includes(query),
  );
  if (props.onAddProject)
    return (
      <div className="context-selector">
        <Popover
          modal
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) setSearch('');
          }}
        >
          <PopoverTrigger asChild>
            <PillSelectTrigger
              className="context-trigger"
              aria-label={copy('projects')}
              title={label}
              disabled={props.disabled}
              leading={<HugeiconsIcon icon={icon} aria-hidden="true" />}
            >
              {label}
            </PillSelectTrigger>
          </PopoverTrigger>
          <PopoverContent
            variant="selection"
            className="context-menu project-search-menu"
            aria-label={copy('projects')}
            align="start"
            side="top"
            sideOffset={6}
            collisionPadding={16}
          >
            <div className="project-search-field">
              <HugeiconsIcon icon={Search01Icon} aria-hidden="true" />
              <Input
                aria-label={copy('searchProject')}
                placeholder={copy('searchProject')}
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (!query || matches.length !== 1 || props.disabled) return;
                  setOpen(false);
                  props.onChange(matches[0]!.id);
                }}
              />
            </div>
            <Separator className="selection-divider" />
            {(matches.length > 0 || query) && (
              <>
                <div data-slot="selection-menu-viewport">
                  {matches.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      className="selection-option context-menu-item project-search-option"
                      title={project.label}
                      aria-pressed={props.value === project.id}
                      disabled={props.disabled}
                      onClick={() => {
                        setOpen(false);
                        props.onChange(project.id);
                      }}
                    >
                      <HugeiconsIcon icon={Folder01Icon} aria-hidden="true" />
                      <span>{project.label}</span>
                      {props.value === project.id && (
                        <HugeiconsIcon icon={Tick02Icon} aria-hidden="true" />
                      )}
                    </button>
                  ))}
                  {query && !matches.length && (
                    <p className="project-search-empty" role="status">
                      {copy('noMatch')}
                    </p>
                  )}
                </div>
                <Separator className="selection-divider" />
              </>
            )}
            <button
              type="button"
              className="selection-option context-menu-item project-search-option"
              disabled={props.disabled}
              onClick={() => {
                setOpen(false);
                props.onAddProject?.();
              }}
            >
              <HugeiconsIcon icon={Add01Icon} aria-hidden="true" />
              <span>{copy('addProjectMenu')}</span>
            </button>
            {props.projectless && (
              <button
                type="button"
                className="selection-option context-menu-item project-search-option"
                aria-pressed={props.projectless.selected}
                disabled={props.disabled}
                onClick={() => {
                  setOpen(false);
                  props.projectless?.onSelect();
                }}
              >
                <HugeiconsIcon icon={ComputerIcon} aria-hidden="true" />
                <span>{copy('noProject')}</span>
                {props.projectless.selected && (
                  <HugeiconsIcon icon={Tick02Icon} aria-hidden="true" />
                )}
              </button>
            )}
          </PopoverContent>
        </Popover>
      </div>
    );
  return (
    <ContextMenu
      name={copy('projects')}
      label={label}
      icon={icon}
      selected={props.projectless?.selected ? '' : props.value}
      options={[
        ...props.projects.map((project) => ({ value: project.id, label: project.label })),
        ...(props.projectless ? [{ value: '', label: copy('noProject') }] : []),
      ]}
      singleLine
      disabled={!!props.disabled}
      onSelect={(id) => {
        if (id === '') props.projectless?.onSelect();
        else props.onChange(id);
      }}
    />
  );
}

function BranchSelector({
  branch,
  busy,
  onBranch,
  onRefresh,
  worktree,
  inSettings = false,
}: Pick<NewConversationProps, 'busy' | 'onBranch' | 'worktree'> & {
  branch: NonNullable<NewConversationProps['branch']>;
  onRefresh?: () => void;
  inSettings?: boolean;
}) {
  const copy = useTranslation('common');

  const currentBranch = worktree?.currentBranch;
  const headLabel = currentBranch ?? copy('commit');
  const selected = worktree
    ? worktree.branch === currentBranch
      ? ''
      : (worktree.branch ?? '')
    : branch.current;
  const options: ContextMenuOption[] = branch.branches
    .filter((name) => name !== currentBranch)
    .map((name) => ({ value: name, label: name }));
  if (inSettings && selected && !branch.branches.includes(selected))
    options.unshift({ value: selected, label: selected, disabled: true });
  if (worktree)
    options.unshift({
      value: '',
      label: headLabel,
      suffix: currentBranch ? copy('currentBranch') : undefined,
    });
  return (
    <ContextMenu
      name={worktree ? copy('startBranch') : copy('branch')}
      label={worktree ? selected || headLabel : branch.label}
      icon={inSettings ? undefined : GitBranchIcon}
      selected={selected}
      options={options}
      singleLine
      disabled={busy || (inSettings && !branch.branches.length)}
      onSelect={worktree ? (value) => worktree.onBranch(value || undefined) : onBranch}
      action={onRefresh && { label: copy('refreshBranch'), run: onRefresh }}
    />
  );
}

function NewConversationSettings({
  branch,
  branchBusy,
  busy,
  onBranch,
  worktree,
  workspace,
}: NewConversationProps) {
  const copy = useTranslation('common');

  const switchId = useId();
  if (!worktree || !workspace) return null;
  return (
    <>
      <PopoverTrigger asChild>
        <Button
          aria-label={copy('moreSettings')}
          className="context-more-settings"
          disabled={busy}
          size="icon-sm"
          title={copy('moreSettings')}
          variant="ghost"
        >
          <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={copy('moreSettings')}
        className="new-conversation-settings-popover"
        collisionPadding={16}
        side="top"
        sideOffset={6}
        variant="selection"
      >
        <label className="new-conversation-settings-row" htmlFor={switchId}>
          <span className="new-conversation-settings-label">
            <HugeiconsIcon icon={GitForkIcon} aria-hidden="true" />
            <span>{copy('newWorktree')}</span>
          </span>
          <Switch
            id={switchId}
            aria-label={copy('newWorktree')}
            checked={worktree.enabled}
            disabled={busy || branchBusy || (!worktree.available && !worktree.enabled)}
            onCheckedChange={worktree.onEnabledChange}
          />
        </label>
        {branch?.repository && (
          <div className="new-conversation-settings-row">
            <span className="new-conversation-settings-label">
              <HugeiconsIcon icon={GitBranchIcon} aria-hidden="true" />
              <span>{worktree.enabled ? copy('startBranch') : copy('branch')}</span>
            </span>
            <BranchSelector
              branch={branch}
              busy={busy || !!branchBusy}
              inSettings
              onBranch={onBranch}
              worktree={worktree.enabled ? worktree : undefined}
            />
          </div>
        )}
        {worktree.issue && <p className="new-conversation-settings-note">{worktree.issue}</p>}
      </PopoverContent>
    </>
  );
}

export function NewConversationContext(props: NewConversationProps) {
  const copy = useTranslation('common');
  const activity = useTranslation('activity');
  const settings = useTranslation('settings');
  const notice = props.sandboxNotice;
  const hintId = useId();

  const worktreeLabel = props.worktree?.enabled
    ? `${copy('worktree')} · ${props.worktree.branch ?? props.worktree.currentBranch ?? copy('commit')}`
    : undefined;
  return (
    <Popover>
      <PopoverAnchor asChild>
        <div className="new-conversation-context">
          <div className="new-conversation-target">
            <ProjectSelector
              projects={props.projects.map((project) => ({
                id: project.path,
                label: project.label,
              }))}
              value={props.workspace}
              disabled={props.busy}
              onChange={props.onProject}
              onAddProject={props.onAddProject}
              projectless={props.projectless}
            />
            {worktreeLabel ? (
              <span className="new-conversation-worktree-summary" title={worktreeLabel}>
                <HugeiconsIcon icon={GitForkIcon} aria-hidden="true" />
                <span>{worktreeLabel}</span>
              </span>
            ) : props.workspace && props.branch?.repository === true ? (
              <BranchSelector
                branch={props.branch}
                busy={props.busy || !!props.branchBusy}
                onBranch={props.onBranch}
                onRefresh={props.onRefreshBranch}
              />
            ) : null}
            <NewConversationSettings {...props} />
          </div>
          {notice && (
            <div className="new-conversation-sandbox">
              <span id={hintId} title={settings('sandboxGuardNotice')}>
                {settings('sandboxGuardNotice')}
              </span>
              <span className="sandbox-notice-short" title={settings('sandboxGuardNotice')}>
                {settings('sandboxGuardNoticeShort')}
              </span>
              <Button
                size="xs"
                variant="secondary"
                aria-describedby={hintId}
                aria-busy={notice.busy || undefined}
                disabled={notice.busy || props.busy}
                onClick={notice.enable}
              >
                {activity('allow')}
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={activity('dismiss')}
                aria-describedby={hintId}
                onClick={notice.dismiss}
              >
                <HugeiconsIcon icon={Cancel01Icon} size={13} aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
      </PopoverAnchor>
    </Popover>
  );
}
