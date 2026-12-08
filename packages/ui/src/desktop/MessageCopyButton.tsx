import {
  Copy01Icon,
  CopyXIcon,
  GitForkIcon,
  PencilEdit01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type MouseEvent, memo, useMemo } from 'react';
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
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="message-copy"
      title="编辑并重发"
      aria-label="编辑并重发"
      data-message-edit=""
      aria-disabled={blocked || undefined}
      onClick={onClick}
    >
      <HugeiconsIcon icon={PencilEdit01Icon} />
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
  const label = querying ? '查询分支创建结果' : '从此处创建分支';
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
        <HugeiconsIcon icon={GitForkIcon} className="size-4" />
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
  const copyLabel =
    copyState === 'copied'
      ? '已复制消息'
      : copyState === 'failed'
        ? '复制失败，请重试'
        : copyRole === 'user'
          ? '复制本轮用户消息'
          : copyRole === 'agent_result'
            ? '复制子 Agent 报告'
            : '复制本轮Agent回复';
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
        icon={copyState === 'copied' ? Tick02Icon : copyState === 'failed' ? CopyXIcon : Copy01Icon}
      />
    </Button>
  );
});
