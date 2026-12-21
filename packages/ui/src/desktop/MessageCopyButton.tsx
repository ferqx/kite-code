import {
  CopyIcon,
  CopyXIcon,
  GitBranchIcon,
  PencilEdit02Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type MouseEvent, memo, useMemo } from 'react';
import { useSharedLabels } from '../shared-labels';
import { useTextCopy } from './clipboard';
import { Spinner } from './components/ui/spinner';
import { Button } from './ui';

export type MessageCopyRole = 'user' | 'assistant' | 'agent_result';

export function MessageEditButton({
  blocked,
  onClick,
}: {
  blocked?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const uiText = useSharedLabels();

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="message-copy"
      title={uiText('editAndResend')}
      aria-label={uiText('editAndResend')}
      data-message-edit=""
      aria-disabled={blocked || undefined}
      onClick={onClick}
    >
      <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={2} className="size-4" />
    </Button>
  );
}

export function MessageForkButton({
  pending,
  querying,
  disabled,
  onClick,
}: {
  pending: boolean;
  querying: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const uiText = useSharedLabels();

  const label = querying ? uiText('checkBranchCreation') : uiText('branchFromHere');
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="message-copy"
      title={label}
      aria-label={label}
      aria-busy={pending || undefined}
      data-message-fork=""
      disabled={pending || disabled}
      onClick={onClick}
    >
      {pending ? (
        <Spinner size={14} aria-hidden="true" />
      ) : (
        <HugeiconsIcon icon={GitBranchIcon} strokeWidth={2} className="size-4" />
      )}
    </Button>
  );
}

/** The host supplies exact text; this control never reconstructs a message or Turn. */
export function MessageCopyButton({
  text,
  copyRole,
  writeClipboardText,
  disabled = false,
}: {
  text: string;
  copyRole?: MessageCopyRole;
  writeClipboardText?: (text: string) => Promise<void>;
  disabled?: boolean;
}) {
  const { copyState, copyMessage, readActive } = useTextCopy(text, writeClipboardText, disabled);
  return useMemo(
    () => (
      <CopyButtonView
        copyState={copyState}
        copyRole={copyRole}
        copyMessage={copyMessage}
        readActive={readActive}
        disabled={disabled}
      />
    ),
    [copyState, copyRole, copyMessage, readActive, disabled],
  );
}

const CopyButtonView = memo(function CopyButtonView({
  copyState,
  copyRole,
  copyMessage,
  readActive,
  disabled,
}: {
  copyState: ReturnType<typeof useTextCopy>['copyState'];
  copyRole?: MessageCopyRole;
  copyMessage: () => Promise<void>;
  readActive: boolean;
  disabled: boolean;
}) {
  const uiText = useSharedLabels();

  const copyLabel =
    copyState === 'copied'
      ? uiText('messageCopied')
      : copyState === 'failed'
        ? uiText('copyFailedTryAgain')
        : copyRole === 'user'
          ? uiText('copyUserMessage')
          : copyRole === 'agent_result'
            ? uiText('copySubagentReport')
            : uiText('copyAgentReply');
  return (
    <Button
      type="button"
      className="message-copy"
      data-copy-state={copyState}
      variant="ghost"
      size="icon-sm"
      disabled={disabled}
      aria-disabled={!readActive || disabled || undefined}
      aria-label={copyLabel}
      title={copyLabel}
      onClick={() => void copyMessage()}
    >
      <HugeiconsIcon
        strokeWidth={2}
        className="size-4"
        icon={copyState === 'copied' ? Tick02Icon : copyState === 'failed' ? CopyXIcon : CopyIcon}
      />
    </Button>
  );
});
