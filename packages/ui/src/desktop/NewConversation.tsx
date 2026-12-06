import {
  Folder01Icon,
  GitBranchIcon,
  GitForkIcon,
  MoreHorizontalIcon,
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
import { PillSelectTrigger } from './components/ui/pill-select-trigger';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from './components/ui/popover';
import { Switch } from './components/ui/switch';
import { Button } from './ui';

export interface NewConversationProps {
  projects: readonly { path: string; label: string }[];
  workspace: string;
  sessionBound?: boolean;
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
  onBranch: (branch: string) => void;
  onRefreshBranch: () => void;
}

export function NewConversationWelcome() {
  return (
    <section className="new-conversation-welcome" aria-label="新对话">
      <h1>今天想在这个项目中完成什么？</h1>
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
            leading={props.icon && <HugeiconsIcon icon={props.icon} />}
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
}) {
  return (
    <ContextMenu
      name="项目"
      label={props.projects.find((project) => project.id === props.value)?.label ?? '选择项目'}
      icon={Folder01Icon}
      selected={props.value}
      options={props.projects.map((project) => ({ value: project.id, label: project.label }))}
      singleLine
      disabled={!!props.disabled}
      onSelect={props.onChange}
      action={props.onAddProject ? { label: '添加项目…', run: props.onAddProject } : undefined}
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
  const currentBranch = worktree?.currentBranch;
  const headLabel = currentBranch ?? '当前提交';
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
      suffix: currentBranch ? '（当前分支）' : undefined,
    });
  return (
    <ContextMenu
      name={worktree ? '起始分支' : '分支'}
      label={worktree ? selected || headLabel : branch.label}
      icon={inSettings ? undefined : GitBranchIcon}
      selected={selected}
      options={options}
      singleLine
      disabled={busy || (inSettings && !branch.branches.length)}
      onSelect={worktree ? (value) => worktree.onBranch(value || undefined) : onBranch}
      action={onRefresh && { label: '刷新分支', run: onRefresh }}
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
  const switchId = useId();
  if (!worktree || !workspace) return null;
  return (
    <>
      <PopoverTrigger asChild>
        <Button
          aria-label="更多设置"
          className="context-more-settings"
          disabled={busy}
          size="icon-sm"
          title="更多设置"
          variant="ghost"
        >
          <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="更多设置"
        className="new-conversation-settings-popover"
        collisionPadding={16}
        side="top"
        sideOffset={6}
        variant="selection"
      >
        <label className="new-conversation-settings-row" htmlFor={switchId}>
          <span className="new-conversation-settings-label">
            <HugeiconsIcon icon={GitForkIcon} aria-hidden="true" />
            <span>新建工作树</span>
          </span>
          <Switch
            id={switchId}
            aria-label="新建工作树"
            checked={worktree.enabled}
            disabled={busy || branchBusy || (!worktree.available && !worktree.enabled)}
            onCheckedChange={worktree.onEnabledChange}
          />
        </label>
        {branch?.repository && (
          <div className="new-conversation-settings-row">
            <span className="new-conversation-settings-label">
              <HugeiconsIcon icon={GitBranchIcon} aria-hidden="true" />
              <span>{worktree.enabled ? '起始分支' : '分支'}</span>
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
  const worktreeLabel = props.worktree?.enabled
    ? `工作树 · ${props.worktree.branch ?? props.worktree.currentBranch ?? '当前提交'}`
    : undefined;
  return (
    <Popover>
      <PopoverAnchor asChild>
        <div className="new-conversation-context">
          <ProjectSelector
            projects={props.projects.map((project) => ({
              id: project.path,
              label: project.label,
            }))}
            value={props.workspace}
            disabled={props.busy}
            onChange={props.onProject}
            onAddProject={props.onAddProject}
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
      </PopoverAnchor>
    </Popover>
  );
}
