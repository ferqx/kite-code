import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { createContext, type ReactNode, type Ref, useContext, useRef } from 'react';

export const NativeSettingsDetailNavigation = createContext(false);

/** Let the outgoing modal release its focus trap before returning to the underlying page. */
export function focusSettingsOrigin(target: HTMLElement | null | undefined) {
  if (!target) return;
  queueMicrotask(() => {
    if (!target.isConnected) return;
    const active = target.ownerDocument.activeElement;
    if (
      !active?.isConnected ||
      active === target.ownerDocument.body ||
      active === target.closest('[role="dialog"]') ||
      active.closest('.native-settings-back') ||
      active === target
    )
      target.focus({ preventScroll: true });
  });
}

type Heading = {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  mark?: ReactNode;
  detailFocus?: Ref<HTMLHeadingElement>;
};

export function NativeSettingsHeading({ title, description, actions, mark, detailFocus }: Heading) {
  return (
    <header className="settings-page-heading native-settings-heading">
      <div className="native-settings-heading-copy">
        {mark}
        <div>
          <h2
            ref={description ? undefined : detailFocus}
            tabIndex={!description && detailFocus ? -1 : undefined}
          >
            {title}
          </h2>
          {description &&
            (detailFocus ? (
              <h3 ref={detailFocus} tabIndex={-1}>
                {description}
              </h3>
            ) : (
              <p>{description}</p>
            ))}
        </div>
      </div>
      {actions}
    </header>
  );
}

export function NativeSettingsDetail({
  id,
  label,
  title = label,
  description,
  mark,
  detailFocus,
  extra,
  onClose,
  children,
}: {
  id?: string;
  label: string;
  title?: string;
  extra?: ReactNode;
  onClose: () => void;
  children: ReactNode;
} & Omit<Heading, 'title' | 'actions'>) {
  const settingsCopy = useTranslation('settings');

  const hasSharedBack = useContext(NativeSettingsDetailNavigation);
  return (
    <aside
      className={
        hasSharedBack
          ? 'right-sidebar native-settings-detail desktop-settings'
          : 'right-sidebar native-settings-detail'
      }
      id={id}
      aria-label={label}
    >
      <div className="right-sidebar-heading native-settings-detail-header">
        <NativeSettingsHeading
          title={title}
          description={description}
          mark={mark}
          detailFocus={detailFocus}
          actions={
            (extra || !hasSharedBack) && (
              <div className="native-settings-detail-actions">
                {extra}
                {!hasSharedBack && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="right-sidebar-close"
                    aria-label={settingsCopy('close')}
                    title={settingsCopy('close')}
                    onClick={onClose}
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
            )
          }
        />
      </div>
      <div className="right-sidebar-content">{children}</div>
    </aside>
  );
}

export function NativeSettingsDiscard({
  discard,
  onClose,
}: {
  discard: (() => void) | null;
  onClose(): void;
}) {
  const settingsCopy = useTranslation('settings');

  const discardCancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={!!discard}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        layout="prompt"
        className="native-settings-discard"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          discardCancel.current?.focus();
        }}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            <SettingsActionIcon name="info" />
            {settingsCopy('discardUnsavedChanges')}
          </DialogTitle>
          <DialogDescription>{settingsCopy('thisFormHasUnsavedChanges')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={discardCancel} variant="outline" onClick={() => onClose()}>
            {settingsCopy('keepEditing')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              const proceed = discard;
              onClose();
              proceed?.();
            }}
          >
            {settingsCopy('discardChanges')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
