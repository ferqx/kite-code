import { Folder01Icon, GitBranchIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ComponentProps, useState } from 'react';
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

export interface NewConversationProps {
  projects: readonly { path: string; label: string }[];
  workspace: string;
  branch?: { current?: string; branches: readonly string[]; label: string; repository: boolean };
  busy: boolean;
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

function ContextMenu(props: {
  name: string;
  label: string;
  icon: ComponentProps<typeof HugeiconsIcon>['icon'];
  selected?: string;
  options: readonly { value: string; label: string; detail?: string }[];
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
            leading={<HugeiconsIcon icon={props.icon} />}
          >
            {props.label}
          </PillSelectTrigger>
        </DropdownMenuTrigger>
        {open && (
          <DropdownMenuContent
            forceMount
            className={props.singleLine ? 'context-menu context-menu-single-line' : 'context-menu'}
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={16}
            loop
            portalled={false}
            aria-label={props.name}
          >
            {props.options.length > 0 && (
              <>
                <DropdownMenuRadioGroup value={props.selected}>
                  <DropdownMenuGroup>
                    {props.options.map((option) => (
                      <DropdownMenuRadioItem
                        key={option.value}
                        className="context-menu-item"
                        value={option.value}
                        indicatorPosition="end"
                        onSelect={() => props.onSelect(option.value)}
                      >
                        <span
                          className="context-menu-label"
                          title={props.singleLine ? option.label : undefined}
                        >
                          {option.label}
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

export function NewConversationContext(props: NewConversationProps) {
  return (
    <div className="new-conversation-context">
      <ProjectSelector
        projects={props.projects.map((project) => ({ id: project.path, label: project.label }))}
        value={props.workspace}
        disabled={props.busy}
        onChange={props.onProject}
        onAddProject={props.onAddProject}
      />
      {props.workspace && props.branch?.repository === true && (
        <ContextMenu
          name="分支"
          label={props.branch?.label ?? (props.busy ? '分支' : '分支暂不可用')}
          icon={GitBranchIcon}
          selected={props.branch?.current}
          options={props.branch?.branches.map((branch) => ({ value: branch, label: branch })) ?? []}
          disabled={props.busy}
          onSelect={props.onBranch}
          action={{ label: '刷新分支', run: props.onRefreshBranch }}
        />
      )}
    </div>
  );
}
