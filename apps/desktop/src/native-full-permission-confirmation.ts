import type { PermissionModeState } from '@kite-ai/client';
import type { DialogLanguage } from '@kite-ai/i18n/locale';
import { useLayoutEffect, useRef, useState } from 'react';
import type { NativeWindowBridge } from './native-bridge';

let confirmationSequence = 0;
type PermissionMode = PermissionModeState['mode'];

type FullPermissionConfirmation = (options: {
  language: DialogLanguage;
  signal: AbortSignal;
}) => Promise<boolean>;

/** The native modal only returns a decision; the existing permission command owns mutation. */
export async function confirmNativeFullPermission(
  host: Partial<NativeWindowBridge>,
  { language, signal }: { language: DialogLanguage; signal: AbortSignal },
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

/** Keep the user's choice through a refresh of the same session and permission revision. */
export function useNativeSessionPermissionChoice(options: {
  confirm: FullPermissionConfirmation;
  scope: string | undefined;
  revision: string | undefined;
  eligible: boolean;
  ready: boolean;
  unavailable: boolean;
  apply(mode: PermissionMode): void;
  onError(reason: 'dialog' | 'observation'): void;
}) {
  const { confirm, scope, revision, eligible, ready, unavailable, apply, onError } = options;
  const observed = useRef<{ scope: string; revision: string } | undefined>(undefined);
  const expectedRevision =
    revision ?? (observed.current?.scope === scope ? observed.current?.revision : undefined);
  const canChoose = eligible && !unavailable && !!scope && expectedRevision !== undefined;
  const active = useRef<
    | {
        scope: string;
        revision: string;
        confirm: FullPermissionConfirmation;
        controller: AbortController;
      }
    | undefined
  >(undefined);
  const [phase, setPhase] = useState<'confirming' | PermissionMode>();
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
    if (!scope || unavailable) observed.current = undefined;
    else if (revision !== undefined) observed.current = { scope, revision };
    const request = active.current;
    if (!request) return;
    if (request.scope !== scope || request.confirm !== confirm) {
      clear();
    } else if (unavailable || (revision !== undefined && request.revision !== revision)) {
      clear();
      if (phase && phase !== 'confirming') onError('observation');
    } else if (phase && phase !== 'confirming' && ready) {
      clear();
      apply(phase);
    }
  });
  function begin() {
    if (active.current || !canChoose || !scope || expectedRevision === undefined) return;
    const request = {
      scope,
      revision: expectedRevision,
      confirm,
      controller: new AbortController(),
    };
    active.current = request;
    return request;
  }
  return {
    canChoose,
    pendingMode: phase === 'confirming' ? undefined : phase,
    choose(mode: Exclude<PermissionMode, 'full'>) {
      if (begin()) setPhase(mode);
    },
    pending: phase === 'confirming',
    async open(language: DialogLanguage) {
      const request = begin();
      if (!request) return;
      setPhase('confirming');
      try {
        const accepted = await confirm({ language, signal: request.controller.signal });
        if (active.current !== request) return;
        if (accepted) setPhase('full');
        else clear();
      } catch {
        if (active.current !== request) return;
        clear();
        onError('dialog');
      }
    },
  };
}
