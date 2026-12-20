import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  CursorPointer01Icon,
  Edit02Icon,
  File01Icon,
  GitBranchIcon,
  Globe02Icon,
  PlugSocketIcon,
  Search01Icon,
  Shield01Icon,
  TerminalIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  AnchorIcon,
  BellIcon,
  CameraIcon,
  CloudIcon,
  DiamondIcon,
  FlagIcon,
  FlowerIcon,
  GiftIcon,
  KeyIcon,
  LeafIcon,
  LightningIcon,
  MoonIcon,
  MusicNoteIcon,
  StarIcon,
  SunIcon,
  UmbrellaIcon,
} from '@phosphor-icons/react';
import { createContext, type ReactNode, useContext } from 'react';
import { displayText, useTranslation } from './i18n';

import { Button } from './ui';

const childIcons = [
  FlowerIcon,
  StarIcon,
  DiamondIcon,
  SunIcon,
  MoonIcon,
  LeafIcon,
  CloudIcon,
  LightningIcon,
  MusicNoteIcon,
  FlagIcon,
  AnchorIcon,
  KeyIcon,
  BellIcon,
  UmbrellaIcon,
  GiftIcon,
  CameraIcon,
];
const childColorCount = 10;

/** Verified zero-based child order. A missing entry waits for the host directory. */
export const ChildAgentIconSlotsContext = createContext<ReadonlyMap<string, number> | null>(null);

export function childAgentAppearance(identity: string, slot?: number) {
  if (slot !== undefined) return { icon: slot, color: slot % childColorCount };
  // A standalone view may only have the child's stable identity.
  let hash = 2166136261;
  for (const character of identity) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return { icon: (hash >>> 0) % childIcons.length, color: (hash >>> 8) % childColorCount };
}

export function useChildAgentAppearance(identity?: string) {
  const slots = useContext(ChildAgentIconSlotsContext);
  if (!identity) return undefined;
  const slot = slots?.get(identity);
  if (slots && slot === undefined) return undefined;
  return childAgentAppearance(identity, slot);
}

/** Shared stable child identity decoration; presentation only. */
export function ChildAgentIcon({
  identity,
  neutral = false,
}: {
  identity?: string;
  neutral?: boolean;
}) {
  const appearance = useChildAgentAppearance(identity);
  const Icon = appearance ? childIcons[appearance.icon] : identity ? undefined : FlowerIcon;
  const numbered = !!appearance && !Icon;
  const placeholder = !!identity && !appearance;
  return (
    <span
      className={
        numbered || placeholder
          ? 'approval-child-icon child-agent-icon-slot'
          : 'approval-child-icon'
      }
      data-child-icon={appearance?.icon}
      data-child-color={appearance?.color}
      data-neutral={neutral || undefined}
      aria-hidden="true"
    >
      {Icon ? (
        <Icon size="var(--ui-icon-size, 14px)" weight="regular" aria-hidden="true" />
      ) : (
        numbered && appearance.icon + 1
      )}
    </span>
  );
}

export interface ApprovalHeaderProps {
  terminal?: boolean;
  operationKind?:
    | 'search'
    | 'read'
    | 'mcp'
    | 'fileRead'
    | 'fileWrite'
    | 'fileEdit'
    | 'create'
    | 'remove'
    | 'exit';
  title?: string;
  handoffNote?: ReactNode;
  child?: { identity: string; name: string };
  scopeLabel?: string;
  application?: { name?: string; purpose?: string };
  index?: number;
  count?: number;
  onPrevious?: () => void;
  onNext?: () => void;
}

export function ApprovalHeader({
  terminal,
  operationKind,
  title = displayText('activity', 'approvalRequired'),
  handoffNote,
  child,
  scopeLabel,
  application,
  index = 0,
  count = 1,
  onPrevious,
  onNext,
}: ApprovalHeaderProps) {
  const uiText = useTranslation('activity');

  return (
    <header className="approval-heading" data-handoff={handoffNote ? true : undefined}>
      <div className="approval-heading-label">
        <HugeiconsIcon
          icon={
            terminal
              ? TerminalIcon
              : operationKind
                ? {
                    search: Search01Icon,
                    read: Globe02Icon,
                    mcp: PlugSocketIcon,
                    fileRead: File01Icon,
                    fileWrite: Edit02Icon,
                    fileEdit: Edit02Icon,
                    create: GitBranchIcon,
                    remove: GitBranchIcon,
                    exit: GitBranchIcon,
                  }[operationKind]
                : Shield01Icon
          }
          aria-hidden="true"
        />
        <strong>{title}</strong>
        {child && (
          <span className="approval-child" title={child.name}>
            <ChildAgentIcon identity={child.identity} />
            <span className="approval-child-name">{child.name}</span>
          </span>
        )}
        {scopeLabel && <span className="approval-child-name">{scopeLabel}</span>}
      </div>
      {handoffNote && <span className="approval-handoff-note">{handoffNote}</span>}
      {(application || count > 1) && (
        <div className="approval-heading-end">
          {application && (
            <span className="approval-application">
              <HugeiconsIcon icon={CursorPointer01Icon} aria-hidden="true" />
              <span className="approval-application-action">
                {application.name ? uiText('requestedAction') : uiText('graphicalExecution')}
              </span>
              {application.name && <bdi>{application.name}</bdi>}
              {application.purpose && (
                <span className="approval-application-purpose">{application.purpose}</span>
              )}
            </span>
          )}
          {count > 1 && (
            <nav className="approval-pager" aria-label={uiText('switchApprovals')}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={uiText('previousApproval')}
                onClick={onPrevious}
              >
                <HugeiconsIcon icon={ArrowLeft01Icon} />
              </Button>
              <span aria-live="polite">
                {index + 1}/{count}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={uiText('nextApproval')}
                onClick={onNext}
              >
                <HugeiconsIcon icon={ArrowRight01Icon} />
              </Button>
            </nav>
          )}
        </div>
      )}
    </header>
  );
}
