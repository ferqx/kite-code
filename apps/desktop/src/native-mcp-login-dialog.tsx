import {
  Button,
  ButtonSpinner,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useRef, useState } from 'react';
import { StoreIcon } from './native-plugin-storefront';
import { LoginNeedsReview } from './native-storefront-mcp';

import './native-mcp-login-dialog.css';

export type OfferLoginCancellation = (cancel?: () => void) => void;

export type McpLoginPrompt = {
  id: string;
  name: string;
  origin: HTMLElement;
  login(offerCancel?: OfferLoginCancellation): Promise<void>;
};

export function NativeMcpLoginDialog({
  prompt,
  controls,
  onClose,
}: {
  prompt: McpLoginPrompt;
  controls: RefObject<HTMLElement | null>;
  onClose(): void;
}) {
  const settingsCopy = useTranslation('settings');

  const [busy, setBusy] = useState(false);
  const [cancel, setCancel] = useState<() => void>();
  const [cancelling, setCancelling] = useState(false);
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const dismiss = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !pending.current && onClose()}>
      <DialogContent
        layout="prompt"
        className="native-mcp-login-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dismiss.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement !== document.body) return;
          const doc = prompt.origin.ownerDocument;
          const targets = [
            prompt.origin,
            controls.current?.querySelector<HTMLElement>('button:enabled'),
            doc.querySelector<HTMLElement>('.kite-marketplace-search input[type="search"]'),
          ];
          for (const target of targets) {
            if (!target?.isConnected) continue;
            target.focus({ preventScroll: true });
            if (doc.activeElement === target) break;
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <StoreIcon name="Lock" size={15} />
            {settingsCopy('mcpSignin')}
          </DialogTitle>
          <DialogDescription asChild>
            <div>
              <bdi className="block font-medium">{prompt.name}</bdi>
              <span className="mt-1 block text-muted-foreground">
                {settingsCopy('kiteOpensYourDefaultBrowserAnd')}
              </span>
            </div>
          </DialogDescription>
        </DialogHeader>
        <footer className="grid min-w-0 gap-2">
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              ref={dismiss}
              type="button"
              size="sm"
              variant="outline"
              disabled={busy && (!cancel || cancelling)}
              aria-busy={cancelling || undefined}
              onClick={() => {
                if (!pending.current) return onClose();
                if (!cancel || cancelling) return;
                setCancelling(true);
                cancel();
              }}
            >
              {review
                ? settingsCopy('close')
                : busy
                  ? settingsCopy('cancelSignin')
                  : settingsCopy('signInLater')}
            </Button>
            {!review && (
              <Button
                type="button"
                size="sm"
                variant="default"
                className="primary"
                disabled={cancelling}
                aria-busy={(busy && !cancelling) || undefined}
                aria-disabled={busy || undefined}
                onClick={async () => {
                  if (pending.current) return;
                  pending.current = true;
                  setBusy(true);
                  setError('');
                  try {
                    await prompt.login((action) => setCancel(() => action));
                    onClose();
                  } catch (error) {
                    setReview(error instanceof LoginNeedsReview);
                    setError(
                      error instanceof Error ? error.message : settingsCopy('signinFailedRetry'),
                    );
                  } finally {
                    pending.current = false;
                    setCancel(undefined);
                    setCancelling(false);
                    setBusy(false);
                  }
                }}
              >
                <ButtonSpinner active={busy && !cancelling} />
                {error ? settingsCopy('signInAgain') : settingsCopy('signInViaBrowser')}
              </Button>
            )}
          </DialogFooter>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
