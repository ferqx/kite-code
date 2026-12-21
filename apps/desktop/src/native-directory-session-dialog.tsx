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
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NativeSessionFacts } from './native-bridge';
import { NativeToast, type NativeToastProps } from './native-message';

export type DirectorySessionDialog = {
  kind: 'rename' | 'delete';
  label: string;
  inlineHost?: HTMLElement;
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
  const uiText = useTranslation('activity');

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
  const inputId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const host = dialog.inlineHost;
  const [saveRequested, setSaveRequested] = useState(false);
  useLayoutEffect(() => {
    if (host) input.current?.select();
  }, [host]);
  useLayoutEffect(() => {
    if (!host || pending) return;
    if (!host.isConnected) {
      onClose();
      return;
    }
    if (!saveRequested || (!dialog.facts && !dialog.needsObservation)) return;
    setSaveRequested(false);
    if (valid) onSubmit(title.trim());
    else if (!dialog.needsObservation && title.trim() === dialog.facts?.session.title) onClose();
  }, [host, pending, saveRequested, dialog, valid, title, onClose, onSubmit]);
  if (host && rename) {
    return createPortal(
      <>
        <Input
          ref={input}
          aria-label={uiText('chatName')}
          value={title}
          required
          readOnly={pending}
          aria-busy={pending || saveRequested}
          aria-invalid={!bytes || bytes > 4096}
          aria-describedby={bytes > 4096 ? inputId : undefined}
          onChange={(event) => {
            setSaveRequested(false);
            setEditedTitle(event.target.value);
          }}
          onBlur={() => {
            if (!pending) onClose();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (pending || event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
              requestAnimationFrame(returnFocus);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (dialog.needsObservation && observeAvailable) onObserve();
              else if (bytes > 0 && bytes <= 4096) setSaveRequested(true);
            }
          }}
        />
        {bytes > 4096 && (
          <span id={inputId} role="alert">
            {uiText('chatNameTooLong')}
          </span>
        )}
        {dialog.needsObservation && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!observeAvailable || pending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onObserve}
          >
            {uiText('directorySessionDialogCheckAgain')}
          </Button>
        )}
        <NativeToast {...toast} />
      </>,
      host,
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        layout="prompt"
        className="native-management-dialog session-management-dialog compact-dialog"
        showCloseButton
        closeDisabled={pending}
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
          <DialogTitle>{rename ? uiText('renameChat') : uiText('deleteChat')}</DialogTitle>
          <DialogDescription className="break-words">
            {rename ? uiText('enterANewChatName') : uiText('theChatAndItsHistoryWillBe')}
          </DialogDescription>
        </DialogHeader>
        <form
          className={rename ? 'dialog-form' : 'grid gap-3'}
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && valid) onSubmit(title.trim());
          }}
        >
          {rename ? (
            <div className="dialog-body dialog-field">
              <Input
                id={inputId}
                aria-label={uiText('chatName')}
                placeholder={uiText('chatName')}
                required
                ref={input}
                value={title}
                readOnly={pending}
                aria-invalid={bytes > 4096 || undefined}
                aria-describedby={bytes > 4096 ? `${inputId}-error` : undefined}
                onChange={(event) => setEditedTitle(event.target.value)}
              />
              {bytes > 4096 && (
                <p id={`${inputId}-error`} role="alert" className="text-destructive">
                  {uiText('chatNameTooLong')}
                </p>
              )}
              {!observeAvailable && (
                <p role="status">{uiText('chatUnavailableWaitingToReconnect')}</p>
              )}
            </div>
          ) : (
            !observeAvailable && <p role="status">{uiText('chatUnavailableWaitingToReconnect')}</p>
          )}
          <DialogFooter>
            <Button ref={cancel} variant="outline" disabled={pending} onClick={onClose}>
              {uiText('cancel')}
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
                {uiText('directorySessionDialogCheckAgain')}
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
                {rename ? uiText('save') : uiText('delete')}
              </Button>
            )}
          </DialogFooter>
        </form>
        {toastHost && <NativeToast {...toast} container={toastHost} />}
      </DialogContent>
    </Dialog>
  );
}
