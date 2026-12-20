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
import { useNativeErrorFeedback } from './native-error-feedback';
import { NativeToast } from './native-message';
import { isNativeSessionSectionName } from './native-session-sidebar-bridge';

export function NativeSessionSectionDialog({
  initialName,
  moveSession,
  available,
  onClose,
  onSave,
  returnFocus,
}: {
  initialName?: string;
  moveSession: boolean;
  available: boolean;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
  returnFocus: () => void;
}) {
  const uiText = useTranslation('activity');

  const [name, setName] = useState(initialName ?? '');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const feedback = useNativeErrorFeedback('session-section');
  const saving = useRef(false);
  const inputId = useId(),
    errorId = useId(),
    input = useRef<HTMLInputElement>(null);
  const rename = initialName !== undefined;
  return (
    <Dialog open onOpenChange={(open) => !open && !saving.current && onClose()}>
      <DialogContent
        layout="prompt"
        className="native-management-dialog compact-dialog"
        showCloseButton
        closeDisabled={pending}
        ref={setHost}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
          if (rename) input.current?.select();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{rename ? uiText('renameSection') : uiText('newSection')}</DialogTitle>
          <DialogDescription>
            {rename
              ? uiText('changeTheSectionName')
              : moveSession
                ? uiText('createASectionAndMoveTheSelected')
                : uiText('createAnEmptySection')}
          </DialogDescription>
        </DialogHeader>
        <form
          className="dialog-form"
          noValidate
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving.current || !available) return;
            const next = name.trim();
            if (next === initialName) return;
            if (!isNativeSessionSectionName(next)) {
              setError(
                next ? uiText('enterAValidSingleLineSectionName') : uiText('enterASectionName'),
              );
              input.current?.focus();
              return;
            }
            saving.current = true;
            setPending(true);
            setError('');
            feedback.report();
            try {
              await onSave(next);
              onClose();
            } catch (cause) {
              const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
              if (code === 'session_section_name_exists') {
                setError(uiText('aSectionAlreadyHasThisName'));
                input.current?.focus();
              } else {
                feedback.report(
                  rename
                    ? uiText('couldNotSaveTheSectionNameTry')
                    : uiText('couldNotCreateSectionTryAgain'),
                );
              }
            } finally {
              saving.current = false;
              setPending(false);
            }
          }}
        >
          <div className="dialog-body dialog-field">
            <Input
              id={inputId}
              aria-label={uiText('sectionName')}
              placeholder={uiText('sectionName')}
              required
              ref={input}
              value={name}
              readOnly={pending}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setError('');
              }}
            />
            {error && (
              <p id={errorId} role="alert" className="text-destructive">
                {error}
              </p>
            )}
            {!available && (
              <p role="status">
                {moveSession
                  ? uiText('chatUnavailableWaitingToReconnect')
                  : uiText('cannotSaveTheSectionRightNow')}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {uiText('cancel')}
            </Button>
            <Button
              type="submit"
              variant="default"
              className="primary"
              disabled={pending || !available || name.trim() === initialName}
              aria-busy={pending || undefined}
            >
              <ButtonSpinner active={pending} />
              {rename ? uiText('save') : uiText('createSection')}
            </Button>
          </DialogFooter>
        </form>
        {host && (
          <NativeToast container={host} message={feedback.message} onDismiss={feedback.dismiss} />
        )}
      </DialogContent>
    </Dialog>
  );
}
