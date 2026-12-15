import { FolderEditIcon, Shield01Icon, ShieldAlertIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { PermissionModeState } from '@kite-ai/client';
import { type ComponentProps, Fragment } from 'react';
import { Button } from './components/ui/button';
import { ButtonLabel } from './components/ui/button-label';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { PillSelectTrigger } from './components/ui/pill-select-trigger';
import { Spinner } from './components/ui/spinner';
import { cn } from './lib/utils';

const ShieldTerminalIcon: ComponentProps<typeof HugeiconsIcon>['icon'] = [
  ...Shield01Icon,
  [
    'path',
    {
      d: 'M8 9.5L10.5 12L8 14.5M13 14.5H16',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      key: 'terminal',
    },
  ],
];

const permissionModes = [
  { value: 'accept_edits', icon: FolderEditIcon },
  { value: 'auto', icon: ShieldTerminalIcon },
  { value: 'full', icon: ShieldAlertIcon },
] as const;

const permissionCopy = {
  zh: {
    name: '权限',
    placeholder: '审核方式',
    heading: '如何处理操作请求？',
    helper: '为当前对话选择审批方式',
    followDefault: '跟随默认',
    accept_edits: {
      label: '工作区内修改',
      menuLabel: '工作区内修改',
      detail: '直接读写普通工作区文件，外部文件和联网须批准',
    },
    auto: {
      label: '自动审核',
      menuLabel: '自动审核',
      detail: '直接读写可核实的普通工作区文件，外部修改由模型审核',
    },
    full: {
      label: '完全访问',
      menuLabel: '完全访问',
      detail: '允许外部写入和联网；极危险操作仍拒绝',
    },
  },
  en: {
    name: 'Permission',
    placeholder: 'Approval mode',
    heading: 'How should actions be approved?',
    helper: 'Choose an approval mode for this conversation',
    followDefault: 'Follow default',
    accept_edits: {
      label: 'Request Approval',
      menuLabel: 'Request Approval',
      detail: 'Allow ordinary workspace files. Approve external file access and internet use.',
    },
    auto: {
      label: 'Auto',
      menuLabel: 'Automatic check',
      detail: 'Allow verified workspace file operations. Review external changes automatically.',
    },
    full: {
      label: 'Full',
      menuLabel: 'Full permission',
      detail: 'Allow external writes and internet access; extreme dangers remain denied',
    },
  },
} as const;

type PermissionMode = PermissionModeState['mode'];

interface PermissionSelectorProps {
  mode?: PermissionMode;
  language: 'zh' | 'en';
  onChange: (mode: PermissionMode) => void;
  onManageGrants?: () => void;
  field?: { onFollowDefault?: () => void };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  pending?: boolean;
  confirming?: boolean;
  readOnly?: boolean;
  readGated?: boolean;
}

export function PermissionSelector({
  mode,
  language,
  onChange,
  onManageGrants,
  field,
  open,
  onOpenChange,
  disabled,
  pending,
  confirming,
  readOnly,
  readGated,
}: PermissionSelectorProps) {
  const text = permissionCopy[language];
  const followDefault = field?.onFollowDefault;
  const label = mode ? text[mode].label : followDefault ? text.followDefault : text.placeholder;
  const icon = permissionModes.find((option) => option.value === mode)?.icon;
  const leading = icon ? (
    <HugeiconsIcon data-icon="inline-start" icon={icon} />
  ) : pending ? (
    <Spinner aria-hidden="true" />
  ) : (
    <HugeiconsIcon data-icon="inline-start" icon={Shield01Icon} />
  );
  const value = mode ?? (followDefault ? 'default' : undefined);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        {field ? (
          <PillSelectTrigger
            aria-label={text.name}
            disabled={disabled}
            leading={leading}
            className={cn(mode === 'full' && 'permission-trigger-full')}
          >
            {label}
          </PillSelectTrigger>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className={cn('permission-trigger', mode === 'full' && 'permission-trigger-full')}
            data-permission-trigger
            readOnly={readGated}
            aria-disabled={pending || undefined}
            aria-busy={confirming || pending || undefined}
            aria-label={`${text.name}${language === 'zh' ? '：' : ': '}${label}${pending ? (language === 'zh' ? '，切换中' : ', changing') : ''}`}
            title={label}
            disabled={confirming || !mode || (disabled && !pending)}
          >
            {leading}
            <ButtonLabel className="permission-trigger-label">{label}</ButtonLabel>
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="permission-menu"
        portalled={!!field}
        side="top"
        align={field ? 'end' : 'start'}
        sideOffset={6}
        aria-label={text.name}
      >
        {!field && (
          <DropdownMenuLabel className="permission-menu-heading">
            <span>{text.heading}</span>
            <small>{text.helper}</small>
          </DropdownMenuLabel>
        )}
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(selection) => {
            if (selection === 'default') followDefault?.();
            else {
              const option = permissionModes.find(({ value }) => value === selection);
              if (option) onChange(option.value);
            }
          }}
        >
          <DropdownMenuGroup>
            {followDefault && (
              <DropdownMenuRadioItem value="default" indicatorPosition="end">
                <HugeiconsIcon icon={Shield01Icon} aria-hidden="true" />
                {text.followDefault}
              </DropdownMenuRadioItem>
            )}
            {permissionModes.map((option) => (
              <Fragment key={option.value}>
                {option.value === 'full' && <DropdownMenuSeparator />}
                <DropdownMenuRadioItem
                  value={option.value}
                  disabled={disabled || pending || confirming || readOnly || readGated || !value}
                  indicatorPosition="end"
                  className={cn(
                    'permission-menu-item',
                    option.value === 'full' && 'permission-menu-item-full',
                  )}
                >
                  <HugeiconsIcon icon={option.icon} aria-hidden="true" />
                  <span className="permission-menu-copy">
                    <span>{text[option.value].menuLabel}</span>
                    {!field && <small>{text[option.value].detail}</small>}
                  </span>
                </DropdownMenuRadioItem>
              </Fragment>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
        {onManageGrants && !field && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={onManageGrants}
              disabled={disabled || pending || confirming || readOnly || readGated || !value}
            >
              {language === 'zh' ? '管理授权' : 'Manage grants'}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
