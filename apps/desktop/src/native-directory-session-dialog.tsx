import {
  Button,
  ButtonSpinner,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { useRef, useState } from 'react';
import type { NativeSessionFacts } from './native-bridge';
import { NativeToast, type NativeToastProps } from './native-message';

export type DirectorySessionDialog = {
  kind: 'rename' | 'delete';
  label: string;
  facts?: NativeSessionFacts;
  needsObservation?: boolean;
};

export function NativeDirectorySessionDialog({
  dialog,
  pending,
  onClose,
  onObserve,
  returnFocus,
  onSubmit,
  observeAvailable,
  toast,
}: {
  dialog: DirectorySessionDialog;
  pending: boolean;
  onClose: () => void;
  onObserve: () => void;
  returnFocus: () => void;
  onSubmit: (title: string) => void;
  observeAvailable: boolean;
  toast: NativeToastProps;
}) {
  const [editedTitle, setEditedTitle] = useState<string>();
  const [toastHost, setToastHost] = useState<HTMLDivElement | null>(null);
  const rename = dialog.kind === 'rename';
  const title = editedTitle ?? dialog.label;
  const bytes = new TextEncoder().encode(title.trim()).length;
  const valid =
    observeAvailable &&
    !!dialog.facts &&
    !dialog.needsObservation &&
    (!rename || (bytes > 0 && bytes <= 4096 && title.trim() !== dialog.facts.session.title));
  const cancel = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        layout="prompt"
        className="native-management-dialog session-management-dialog"
        ref={setToastHost}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (rename ? input.current : cancel.current)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <SettingsActionIcon name={rename ? 'edit' : 'remove'} />
            {rename ? '重命名会话' : '删除会话？'}
          </DialogTitle>
          <DialogDescription className={rename ? 'sr-only' : 'break-words'}>
            {rename
              ? '输入新的会话名称。'
              : '此会话及其中的聊天记录将被删除，且无法恢复。附件原文件会保留。'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && valid) onSubmit(title.trim());
          }}
        >
          {rename && (
            <Input
              ref={input}
              aria-label="会话名称"
              placeholder="新对话"
              value={title}
              readOnly={pending}
              onChange={(event) => setEditedTitle(event.target.value)}
            />
          )}
          {rename && bytes > 4096 && <p role="alert">会话名称过长。</p>}
          {!observeAvailable && <p role="status">会话暂不可用，等待连接恢复。</p>}
          <DialogFooter>
            <Button ref={cancel} variant="outline" disabled={pending} onClick={onClose}>
              取消
            </Button>
            {dialog.needsObservation ? (
              <Button
                key="observe"
                className="primary"
                variant="default"
                disabled={pending || !observeAvailable}
                aria-busy={pending || undefined}
                onClick={(event) => {
                  event.preventDefault();
                  onObserve();
                }}
              >
                <ButtonSpinner active={pending} />
                重新核对
              </Button>
            ) : (
              <Button
                key="submit"
                type="submit"
                className={rename ? 'primary' : undefined}
                variant={rename ? 'default' : 'destructive'}
                disabled={pending || !valid}
                aria-busy={pending || undefined}
              >
                <ButtonSpinner active={pending} />
                {rename ? '保存' : '删除'}
              </Button>
            )}
          </DialogFooter>
        </form>
        {toastHost && <NativeToast {...toast} container={toastHost} />}
      </DialogContent>
    </Dialog>
  );
}
