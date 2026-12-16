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
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useId, useRef, useState } from 'react';
import { useNativeErrorFeedback } from './native-error-feedback';
import { NativeToast } from './native-message';
import { isWorkspaceDisplayName } from './native-workspace-name-policy';

export function NativeWorkspaceNameDialog({
  name,
  trigger,
  onClose,
  onSave,
}: {
  name: string;
  trigger: HTMLButtonElement;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const uiText = useTranslation('activity');

  const [value, setValue] = useState(name);
  const [error, setError] = useState<'' | 'projectNameTooLong' | 'enterProjectName'>('');
  const [pending, setPending] = useState(false);
  const [toastHost, setToastHost] = useState<HTMLDivElement | null>(null);
  const feedback = useNativeErrorFeedback('workspace-name');
  const saving = useRef(false);
  const inputId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && !saving.current && onClose()}>
      <DialogContent
        layout="prompt"
        className="native-management-dialog"
        ref={setToastHost}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
          input.current?.select();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (trigger.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <SettingsActionIcon name="edit" />
            {uiText('editProjectName')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {uiText('changeTheLocalProjectDisplayName')}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving.current) return;
            const next = value.trim();
            if (!isWorkspaceDisplayName(next)) {
              setError(next ? 'projectNameTooLong' : 'enterProjectName');
              input.current?.focus();
              return;
            }
            saving.current = true;
            setPending(true);
            setError('');
            try {
              if (next !== name) await onSave(next);
              onClose();
            } catch {
              feedback.report(uiText('nameSaveFailedRetry'));
            } finally {
              saving.current = false;
              setPending(false);
            }
          }}
        >
          <div className="grid gap-1.5">
            <label className="sr-only" htmlFor={inputId}>
              {uiText('projectName')}
            </label>
            <Input
              id={inputId}
              ref={input}
              value={value}
              readOnly={pending}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setValue(event.target.value);
                setError('');
              }}
            />
            {error && (
              <p id={errorId} role="alert" className="text-destructive">
                {uiText(error)}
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
              disabled={pending}
              aria-busy={pending || undefined}
            >
              <ButtonSpinner active={pending} />
              {uiText('save')}
            </Button>
          </DialogFooter>
        </form>
        {toastHost && (
          <NativeToast
            container={toastHost}
            message={feedback.message}
            onDismiss={feedback.dismiss}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
