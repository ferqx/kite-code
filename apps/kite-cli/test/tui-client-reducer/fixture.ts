import type { RuntimeClientEvent } from '@kite-ai/runtime-contract';
import type { Action } from '../../src/tui/reducers';
import { eventReducer as reduceEvent } from '../../src/tui/reducers';
import type { TuiState } from '../../src/tui/types';
import { acceptedEnvelopeForState } from '../helpers/accepted-envelope';

type AcceptedEnvelopeAction = { type: 'ACCEPT_PRESENTATION_ENVELOPE'; event: RuntimeClientEvent };

/** Test-only adapter: production eventReducer accepts envelopes exclusively. */
export function eventReducer(state: TuiState, action: Action | AcceptedEnvelopeAction): TuiState {
  if (action.type !== 'ACCEPT_PRESENTATION_ENVELOPE') return reduceEvent(state, action);
  const event =
    typeof action.event === 'object' && action.event !== null && 'event' in action.event
      ? action.event
      : acceptedEnvelopeForState(action.event, state);
  return reduceEvent(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
}

export function runtimeAuthority(
  runId: string,
  turnId = `turn-for-${runId}`,
): NonNullable<TuiState['runtimeAuthority']> {
  return {
    revision: 1,
    currentRun: {
      runId,
      initialTurnId: turnId,
      activeTurnId: turnId,
      status: 'running',
      revision: 1,
    },
    interactionQueue: { revision: 1, interactions: [] },
  };
}
