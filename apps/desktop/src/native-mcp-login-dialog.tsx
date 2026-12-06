import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '@kite-ai/ui/desktop';
import { useRef, useState } from 'react';

export type McpLoginPrompt = {
  id: string;
  name: string;
  origin: HTMLElement;
  login(): Promise<void>;
};

export function NativeMcpLoginDialog({
  prompt,
  onClose,
}: {
  prompt: McpLoginPrompt;
  onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dismiss = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !pending.current && onClose()}>
      <DialogContent
        className="kite-client"
        style={{
          boxSizing: 'border-box',
          width: 'min(28rem, calc(100vw - 32px))',
          borderColor: 'var(--border)',
        }}
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dismiss.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement !== document.body) return;
          const target = prompt.origin.isConnected
            ? prompt.origin
            : (document.querySelector<HTMLElement>(
                '.kite-storefront-detail button[aria-label="关闭详情"]',
              ) ?? document.querySelector<HTMLElement>('.kite-storefront input[type="search"]'));
          target?.focus({ preventScroll: true });
        }}
      >
        <DialogTitle>登录 {prompt.name}</DialogTitle>
        <DialogDescription>在系统浏览器中登录并授权，完成后 Kite 会继续连接。</DialogDescription>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <footer className="flex justify-end gap-2">
          <Button ref={dismiss} type="button" variant="outline" disabled={busy} onClick={onClose}>
            稍后登录
          </Button>
          <Button
            type="button"
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            onClick={async () => {
              if (pending.current) return;
              pending.current = true;
              setBusy(true);
              setError('');
              try {
                await prompt.login();
                onClose();
              } catch (error) {
                setError(error instanceof Error ? error.message : '登录未能完成，请重试。');
              } finally {
                pending.current = false;
                setBusy(false);
              }
            }}
          >
            {busy ? '等待登录…' : '在浏览器中登录'}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
