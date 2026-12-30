import {
  Button,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useState } from 'react';
import type { UpdateState } from './desktop-update-bridge';

function UpdateIcon({
  failed,
  percent,
  indeterminate,
}: {
  failed: boolean;
  percent: number | undefined;
  indeterminate: boolean;
}) {
  const active = indeterminate || percent !== undefined;
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {active ? (
        <>
          <circle cx="12" cy="12" r="9.5" opacity=".22" />
          <circle
            className="update-arc"
            cx="12"
            cy="12"
            r="9.5"
            pathLength="100"
            strokeDasharray="100"
            strokeDashoffset={100 - (percent ?? 28)}
            strokeLinecap={percent === 0 ? 'butt' : 'round'}
            transform="rotate(-90 12 12)"
          />
        </>
      ) : failed ? (
        <path d="M4 5v6h6M4 11a8 8 0 1 1 2 6" />
      ) : (
        <path d="M12 19V5m-6 6 6-6 6 6" />
      )}
    </svg>
  );
}

// The download and the on-disk verification each process the entire package.
// Preparing installation starts a separate, user-initiated operation.
function updatePercent(state: UpdateState) {
  if (!('bytes' in state)) return undefined;
  const completed = state.phase === 'verifying' ? state.total + state.bytes : state.bytes;
  const total = state.phase === 'opening' ? state.total : state.total * 2;
  return Math.floor((completed * 100) / total);
}

function megabytes(bytes: number) {
  return (bytes / 1_000_000).toFixed(1);
}

export function DesktopUpdateButton() {
  const copy = useTranslation('native');
  const [state, setState] = useState<UpdateState>({ phase: 'idle' });
  const [waiting, setWaiting] = useState(false);
  useEffect(() => window.kiteNative?.watchUpdate?.(setState), []);
  if (state.phase === 'idle') return null;
  const { phase, version } = state;
  const failed = phase === 'failed';
  const available = phase === 'available';
  const actionable = available || phase === 'ready' || failed;
  const percent = updatePercent(state);
  const indeterminate = phase === 'quitting' || phase === 'preparing';
  const title = copy('updateKite', { version });
  const status = available
    ? undefined
    : copy(
        (
          {
            downloading: 'updateTransfer',
            verifying: 'updateVerify',
            ready: 'updateReady',
            failed: 'updateFailed',
            opening: 'updatePrepare',
            preparing: 'updatePrepare',
            quitting: 'updateExiting',
          } as const
        )[phase],
      );
  const amount =
    percent === undefined
      ? undefined
      : phase === 'opening'
        ? `${percent}%`
        : copy('updateOverall', { percent });
  const description = amount ? `${status} · ${amount}` : status;
  async function activate() {
    if (!actionable || waiting) return;
    setWaiting(true);
    try {
      await window.kiteNative?.updateKite?.();
    } catch {
      setState({ phase: 'failed', version });
    } finally {
      setWaiting(false);
    }
  }
  return (
    <TooltipProvider delayDuration={350}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="desktop-update"
            data-progress={
              indeterminate ? 'waiting' : percent !== undefined ? 'measured' : undefined
            }
            data-phase={phase}
            aria-label={title}
            aria-description={description}
            aria-disabled={!actionable || waiting}
            onClick={activate}
          >
            <UpdateIcon failed={failed} percent={percent} indeterminate={indeterminate} />
          </Button>
        </TooltipTrigger>
        <TooltipContent
          className="desktop-update-panel"
          data-compact={available}
          side="top"
          align="end"
          sideOffset={10}
          collisionPadding={12}
          aria-label={description}
        >
          <strong className="update-heading">{title}</strong>
          {(percent !== undefined || indeterminate) && (
            <progress aria-label={title} aria-valuetext={amount} max={100} value={percent} />
          )}
          {status && (
            <div className="update-status" data-error={failed}>
              <span>
                <span>
                  {status}
                  {!actionable && ' …'}
                </span>
                {phase === 'downloading' && (
                  <span className="update-volume">
                    {megabytes(state.bytes)} MB / {megabytes(state.total)} MB
                  </span>
                )}
              </span>
              {amount && <span className="update-amount">{amount}</span>}
            </div>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
