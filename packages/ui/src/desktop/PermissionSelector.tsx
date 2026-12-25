import { FolderEditIcon, Shield01Icon, ShieldAlertIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { PermissionModeState } from '@kite-ai/client';
import { translate } from '@kite-ai/i18n';
import { type DialogLanguage, normalizeDialogLanguage } from '@kite-ai/i18n/locale';
import { type ComponentProps, Fragment } from 'react';
import { Button } from './components/ui/button';
import { ButtonLabel } from './components/ui/button-label';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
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

type PermissionMode = PermissionModeState['mode'];

interface PermissionSelectorProps {
  sandboxGuard?: { busy: boolean; enable(): void };
  mode?: PermissionMode;
  language: DialogLanguage;
  onChange: (mode: PermissionMode) => void;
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
  sandboxGuard,
  mode,
  language,
  onChange,
  field,
  open,
  onOpenChange,
  disabled,
  pending,
  confirming,
  readOnly,
  readGated,
}: PermissionSelectorProps) {
  const locale = normalizeDialogLanguage(language);
  const followDefault = field?.onFollowDefault;
  const label =
    sandboxGuard && mode === 'accept_edits'
      ? translate(locale, 'settings', 'sandboxGuardAsk')
      : translate(
          locale,
          'permissions',
          mode ? `${mode}Label` : followDefault ? 'followDefault' : 'placeholder',
        );
  const accessibleLabel = translate(
    locale,
    'permissions',
    pending ? 'changingMode' : 'currentMode',
    { label },
  );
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
            aria-label={accessibleLabel}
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
            aria-label={accessibleLabel}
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
        aria-label={translate(locale, 'permissions', 'name')}
      >
        {!field && (
          <DropdownMenuLabel className="permission-menu-heading">
            <span>{translate(locale, 'permissions', 'heading')}</span>
            <small>{translate(locale, 'permissions', 'helper')}</small>
          </DropdownMenuLabel>
        )}
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(selection) => {
            if (selection === 'default') followDefault?.();
            else {
              const option = permissionModes.find(({ value }) => value === selection);
              if (option?.value === 'auto' && sandboxGuard) sandboxGuard.enable();
              else if (option) onChange(option.value);
            }
          }}
        >
          <DropdownMenuGroup>
            {followDefault && (
              <DropdownMenuRadioItem value="default" indicatorPosition="end">
                <HugeiconsIcon icon={Shield01Icon} aria-hidden="true" />
                {translate(locale, 'permissions', 'followDefault')}
              </DropdownMenuRadioItem>
            )}
            {permissionModes.map((option) => (
              <Fragment key={option.value}>
                {option.value === 'full' && <DropdownMenuSeparator />}
                <DropdownMenuRadioItem
                  value={option.value}
                  disabled={
                    disabled ||
                    pending ||
                    confirming ||
                    readOnly ||
                    readGated ||
                    !value ||
                    (option.value === 'auto' && sandboxGuard?.busy)
                  }
                  indicatorPosition="end"
                  className={cn(
                    'permission-menu-item',
                    option.value === 'full' && 'permission-menu-item-full',
                  )}
                >
                  <HugeiconsIcon icon={option.icon} aria-hidden="true" />
                  <span className="permission-menu-copy">
                    <span>
                      {sandboxGuard && option.value !== 'full'
                        ? translate(
                            locale,
                            'settings',
                            option.value === 'auto' ? 'sandboxGuardEnable' : 'sandboxGuardAsk',
                          )
                        : translate(locale, 'permissions', `${option.value}MenuLabel`)}
                    </span>
                    {!field && (!sandboxGuard || option.value === 'full') && (
                      <small>{translate(locale, 'permissions', `${option.value}Detail`)}</small>
                    )}
                  </span>
                </DropdownMenuRadioItem>
              </Fragment>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
