import {
  AiSearch01Icon,
  AiWebBrowsingIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  CursorPointer01Icon,
  Edit02Icon,
  File01Icon,
  GitBranchIcon,
  PlugSocketIcon,
  Shield01Icon,
  TerminalIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { createContext, type ReactNode, useContext } from 'react';
import { childAgentGlyphs } from './child-agent-glyphs';
import { displayText, useTranslation } from './i18n';
import { iconMotion, useIconMotion } from './icon-motion';

import { Button } from './ui';

const childColorCount = 10;

/** Verified zero-based child order. A missing entry waits for the host directory. */
export const ChildAgentIconSlotsContext = createContext<ReadonlyMap<string, number> | null>(null);

export function childAgentAppearance(identity: string, slot?: number) {
  if (slot !== undefined) return { icon: slot, color: slot % childColorCount };
  // A standalone view may only have the child's stable identity.
  let hash = 2166136261;
  for (const character of identity) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return { icon: (hash >>> 0) % childAgentGlyphs.length, color: (hash >>> 8) % childColorCount };
}

export function useChildAgentAppearance(identity?: string, savedSlot?: number) {
  const slots = useContext(ChildAgentIconSlotsContext);
  if (!identity) return undefined;
  const slot = savedSlot ?? slots?.get(identity);
  if (slots && slot === undefined) return undefined;
  return childAgentAppearance(identity, slot);
}

/** Shared stable child identity decoration; presentation only. */
export function ChildAgentIcon({
  identity,
  iconSlot,
  neutral = false,
  moving = false,
  fallback,
}: {
  identity?: string;
  iconSlot?: number;
  neutral?: boolean;
  moving?: boolean;
  fallback?: ReactNode;
}) {
  const appearance = useChildAgentAppearance(identity, iconSlot);
  const glyph = appearance
    ? childAgentGlyphs[appearance.icon]
    : identity || fallback
      ? undefined
      : childAgentGlyphs[0];
  // Stagger adjacent animals while keeping all views of one child in sync.
  const phase = ((appearance?.icon ?? 0) * 0.382) % 1;
  const ref = useIconMotion(
    moving && glyph ? iconMotion(glyph.duration, glyph.frame) : undefined,
    phase,
  );
  if (!appearance && fallback) return fallback;
  const numbered = !!appearance && !glyph;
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
      data-moving={moving || undefined}
      aria-hidden="true"
    >
      {glyph ? (
        <svg
          ref={ref}
          data-agent-glyph={glyph.name}
          width="14"
          height="14"
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.95"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          {glyph.drawing}
        </svg>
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
                    search: AiSearch01Icon,
                    read: AiWebBrowsingIcon,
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
