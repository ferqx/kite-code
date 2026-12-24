import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeBridge } from '../native-bridge';

export function useSandboxGuard(
  bridge: NativeBridge,
  generation: number | undefined,
  windows: boolean,
) {
  const [phase, setPhase] = useState<'checking' | 'offer' | 'hidden' | 'ready' | 'failed'>(
    'checking',
  );
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const active = useRef(false);
  const request = useCallback(
    async (action: 'read' | 'enable' | 'dismiss') => {
      if (!windows || !generation || active.current) return;
      const ticket = ++sequence.current;
      if (action !== 'read') {
        active.current = true;
        setBusy(true);
      }
      try {
        const reply = await bridge.request({
          method: `settings.general.sandbox.${action}`,
          generation,
        });
        if (sequence.current !== ticket) return;
        if (!reply || !('kind' in reply) || reply.kind !== 'settings.general.sandbox')
          throw Error('sandbox_unavailable');
        if (reply.status !== 'ready' && reply.status !== 'offer' && reply.status !== 'hidden')
          throw Error('invalid_guard_status');
        setPhase(reply.status);
      } catch {
        if (sequence.current === ticket) setPhase(action === 'read' ? 'hidden' : 'failed');
      } finally {
        if (action !== 'read' && sequence.current === ticket) {
          active.current = false;
          setBusy(false);
        }
      }
    },
    [bridge, generation, windows],
  );
  useEffect(() => {
    setBusy(false);
    setPhase('checking');
    if (!windows || !generation) return;
    const observe = () => void request('read');
    observe();
    window.addEventListener('focus', observe);
    return () => {
      window.removeEventListener('focus', observe);
      sequence.current++;
      active.current = false;
    };
  }, [request, generation, windows]);
  if (!windows || phase === 'ready') return;
  return {
    show: phase === 'offer' || phase === 'failed',
    failed: phase === 'failed',
    busy: busy || phase === 'checking',
    enable: () => void request('enable'),
    dismiss: () => void request('dismiss'),
  };
}
