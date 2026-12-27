import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeBridge } from '../native-bridge';

export function useSandboxGuard(
  bridge: Pick<NativeBridge, 'request'>,
  generation: number | undefined,
  windows: boolean,
  workspace?: { refreshPermission(): Promise<void>; onFailure(): void },
) {
  const [phase, setPhase] = useState<'checking' | 'offer' | 'hidden' | 'ready' | 'failed'>(
    'checking',
  );
  const [busy, setBusy] = useState(false);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const sequence = useRef(0);
  const active = useRef(false);
  const availability = useRef<boolean | undefined>(undefined);
  const owner = useRef(workspace);
  owner.current = workspace;
  const startupChecked = useRef(false);
  const afterEnable = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    // Use the refreshed permission observation, not the one from before UAC.
    const select = afterEnable.current;
    afterEnable.current = undefined;
    if (phase === 'ready') select?.();
  }, [phase]);
  const request = useCallback(
    async (action: 'read' | 'enable', selectAuto?: () => void) => {
      if (!windows || !generation || active.current) return;
      const ticket = ++sequence.current;
      // Explicit retries also consume the startup prompt, even if elevation fails.
      if (action === 'enable') startupChecked.current = true;
      const readStatus = async (operation: 'read' | 'enable') => {
        if (operation === 'enable') {
          active.current = true;
          setBusy(true);
        }
        const reply = await bridge.request({
          method: `settings.general.sandbox.${operation}`,
          generation,
        });
        if (!reply || !('kind' in reply) || reply.kind !== 'settings.general.sandbox')
          throw Error('sandbox_unavailable');
        const status = reply.status;
        if (status !== 'ready' && status !== 'offer' && status !== 'hidden')
          throw Error('invalid_guard_status');
        return status;
      };
      try {
        let status = await readStatus(action);
        if (sequence.current !== ticket) return;
        if (owner.current && !startupChecked.current) {
          startupChecked.current = true;
          if (action === 'read' && status === 'offer') {
            availability.current = false;
            status = await readStatus('enable');
            if (sequence.current !== ticket) return;
          }
        }
        const ready = status === 'ready';
        if (availability.current !== undefined && availability.current !== ready) {
          // Only the host can distinguish a suspended Auto choice from an explicit manual mode.
          await owner.current?.refreshPermission();
          if (sequence.current !== ticket) return;
        }
        availability.current = ready;
        if (ready && selectAuto) afterEnable.current = selectAuto;
        if (ready) setNoticeDismissed(false);
        setPhase(status);
      } catch {
        if (sequence.current === ticket) {
          setPhase(active.current ? 'failed' : 'hidden');
          if (active.current) owner.current?.onFailure();
        }
      } finally {
        if (active.current && sequence.current === ticket) {
          active.current = false;
          setBusy(false);
        }
      }
    },
    [bridge, generation, windows],
  );
  useEffect(() => {
    availability.current = undefined;
    setBusy(false);
    setPhase('checking');
    if (!windows || !generation) return;
    const observe = () => void request('read');
    observe();
    window.addEventListener('focus', observe);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') observe();
    }, 15000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', observe);
      sequence.current++;
      afterEnable.current = undefined;
      active.current = false;
    };
  }, [request, generation, windows]);
  if (!windows || phase === 'ready') return;
  return {
    failed: phase === 'failed',
    busy: busy || phase === 'checking',
    enable: (selectAuto?: () => void) => void request('enable', selectAuto),
    notice:
      !noticeDismissed && (phase === 'hidden' || phase === 'failed' || phase === 'offer')
        ? { busy, enable: () => void request('enable'), dismiss: () => setNoticeDismissed(true) }
        : undefined,
  };
}
