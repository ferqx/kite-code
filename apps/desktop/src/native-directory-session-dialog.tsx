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
import { useId, useRef, useState } from 'react';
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
