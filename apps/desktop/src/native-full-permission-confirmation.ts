import { useLayoutEffect, useRef, useState } from 'react';
import type { NativeWindowBridge } from './native-bridge';

let confirmationSequence = 0;

type FullPermissionConfirmation = (options: {
  language: 'zh' | 'en';
  signal: AbortSignal;
}) => Promise<boolean>;

/** The native modal only returns a decision; the existing permission command owns mutation. */
export async function confirmNativeFullPermission(
  host: Partial<NativeWindowBridge>,
  { language, signal }: { language: 'zh' | 'en'; signal: AbortSignal },
): Promise<boolean> {
  if (signal.aborted) return false;
  if (!host.confirmFullPermission || !host.cancelFullPermissionConfirmation)
    throw Error('native_full_permission_confirmation_unavailable');
  const requestId = `full-permission-${Date.now().toString(36)}-${++confirmationSequence}`;
  let cancel!: () => void;
  const cancelled = new Promise<boolean>((resolve) => {
    cancel = () => {
      try {
        host.cancelFullPermissionConfirmation!(requestId);
      } catch {}
      resolve(false);
    };
  });
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const confirmed = await Promise.race([
      host.confirmFullPermission({ requestId, language }),
      cancelled,
    ]);
    return !signal.aborted && confirmed === true;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** A session confirmation survives changes to the composer and its read gates. */
export function useNativeSessionFullPermission(options: {
  confirm: FullPermissionConfirmation;
  scope: string | undefined;
  revision: string | undefined;
  ready: boolean;
  unavailable: boolean;
  apply(): void;
  onError(reason: 'dialog' | 'observation'): void;
}) {
  const { confirm, scope, revision, ready, unavailable, apply, onError } = options;
  const active = useRef<
    | {
        scope: string;
        revision: string;
        confirm: FullPermissionConfirmation;
        controller: AbortController;
      }
    | undefined
  >(undefined);
  const [phase, setPhase] = useState<'confirming' | 'confirmed'>();
  function clear() {
    const previous = active.current;
    active.current = undefined;
    previous?.controller.abort();
    setPhase(undefined);
  }
  useLayoutEffect(
    () => () => {
      active.current?.controller.abort();
      active.current = undefined;
    },
    [],
  );
  useLayoutEffect(() => {
    const request = active.current;
    if (!request) return;
    if (request.scope !== scope || request.confirm !== confirm) {
      clear();
    } else if (unavailable || (revision !== undefined && request.revision !== revision)) {
      clear();
      if (phase === 'confirmed') onError('observation');
    } else if (phase === 'confirmed' && ready) {
      clear();
      apply();
    }
  });
  return {
    pending: phase !== undefined,
    async open(language: 'zh' | 'en') {
      if (active.current || !ready || !scope || revision === undefined) return;
      const request = { scope, revision, confirm, controller: new AbortController() };
      active.current = request;
      setPhase('confirming');
      try {
        const accepted = await confirm({ language, signal: request.controller.signal });
        if (active.current !== request) return;
        if (accepted) setPhase('confirmed');
        else clear();
      } catch {
        if (active.current !== request) return;
        clear();
        onError('dialog');
      }
    },
  };
}
