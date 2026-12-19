import { Button } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './native-message.css';

export function humanReadableOperationError(code: string | undefined, operation?: string): string {
  switch (code) {
    case 'file_editor_target_unavailable':
      return displayText('activity', 'cannotOpenFileCheckExistenceAndPermissions');
    case 'file_editor_open_failed':
      return displayText('activity', 'appFailedToOpenFileCheckOr');
    case 'file_application_unavailable':
      return displayText('activity', 'appUnavailableChooseAnotherInGeneral');
    case 'file_application_target_unsupported':
      return displayText('activity', 'unsupportedFileTypeChangeAppInGeneral');
    case 'workspace_folder_unavailable':
      return displayText('activity', 'cannotOpenFolderCheckExistenceAndAccess');
    case 'workspace_folder_open_failed':
      return displayText('activity', 'systemCouldNotOpenFolderRetry');
    case 'workspace_not_found':
      return displayText('activity', 'projectMissingSelectAgain');
    case 'draft_storage_unavailable':
    case 'workspace_storage_unavailable':
      return displayText('activity', 'localDataUnavailableCheckCurrentStatus');
    case 'service_unavailable':
      return displayText('activity', 'serviceErrorCheckCurrentStatus');
    default:
      return displayText('activity', 'failedCheckCurrentStatus', [
        operation ?? displayText('activity', 'thisAction'),
      ]);
  }
}

export type NativeToastProps = {
  message?: {
    id: number;
    text: string;
    role?: 'alert' | 'status';
    actions?: readonly { label: string; onClick: () => void; disabled?: boolean }[];
  };
  onDismiss?: (id: number) => void;
  container?: HTMLElement;
};

function MessageOccurrence({
  message,
  onDismiss,
  container,
}: {
  message: NonNullable<NativeToastProps['message']>;
  onDismiss: NativeToastProps['onDismiss'];
  container: HTMLElement;
}) {
  const uiText = useTranslation('activity');

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(6000);
  const dismiss = useRef(onDismiss);
  const previousContainer = useRef(container);
  useLayoutEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);
  useLayoutEffect(() => {
    if (previousContainer.current === container) return;
    previousContainer.current = container;
    setHovered(false);
    setFocused(false);
  }, [container]);
  const paused = hovered || focused;
  const dismissible = onDismiss !== undefined;

  useEffect(() => {
    if (paused || !dismissible) return;
    let active = true;
    const deadline = Date.now() + remaining.current;
    const timer = setTimeout(() => {
      if (active) dismiss.current?.(message.id);
    }, remaining.current);
    return () => {
      active = false;
      clearTimeout(timer);
      remaining.current = Math.max(0, deadline - Date.now());
    };
  }, [message.id, paused, dismissible]);

  return createPortal(
    <div className="native-toast">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Hover and focus only pause dismissal. Buttons handle all actions. */}
      <div
        className="native-toast-card"
        role={message.role ?? 'status'}
        aria-live={message.role === 'alert' ? 'assertive' : 'polite'}
        aria-atomic="true"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
      >
        <p>{message.text}</p>
        {!!message.actions?.length && (
          <div className="native-toast-actions">
            {message.actions.map((action, index) => (
              <Button
                key={`${action.label}/${index}`}
                variant="outline"
                size="sm"
                type="button"
                disabled={action.disabled}
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            ))}
          </div>
        )}
        {dismissible && (
          <Button
            variant="ghost"
            size="icon"
            type="button"
            className="native-toast-close"
            aria-label={uiText('dismiss')}
            onClick={() => dismiss.current?.(message.id)}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.7}
              strokeLinecap="round"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </Button>
        )}
      </div>
    </div>,
    container,
  );
}

/** A viewport toast outside conversation layout; each occurrence owns its dismissal. */
export function NativeToast({ message, onDismiss, container = document.body }: NativeToastProps) {
  const current = useRef({ id: message?.id, onDismiss });
  useLayoutEffect(() => {
    current.current = { id: message?.id, onDismiss };
  }, [message?.id, onDismiss]);
  if (!message) return null;
  return (
    <MessageOccurrence
      key={message.id}
      message={message}
      container={container}
      onDismiss={
        onDismiss &&
        ((id) => {
          if (current.current.id === id) current.current.onDismiss?.(id);
        })
      }
    />
  );
}
