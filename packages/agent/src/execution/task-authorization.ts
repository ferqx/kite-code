import type { ActionRisk } from '../permissions/action-risk';
import type { ShellReviewRecord } from '../storage/port';
import type { Json } from '../storage/types';
import { targetsInEvidence } from './action-assessment';
import type { executionGuarantees } from './review-facts';

// A prior dispatch matters for one-use limits, regardless of which session
// performed it. The originating session isn't a source of permission.
function effectCounts({
  dispatched,
  succeeded,
  failed,
  unresolved,
}: NonNullable<ShellReviewRecord['taskEffects']>) {
  return { dispatched, succeeded, failed, unresolved };
}

// References are request-local. The canonical identity, revision and effect hashes
// stay with the SQLite reservation. Never turn a previous appraisal into a grant.
export function taskAuthorization(
  context: Json[],
  action: ActionRisk,
  effects: ShellReviewRecord['taskEffects'],
  previous?: ShellReviewRecord['precedingEffects'],
  guarantees?: ReturnType<typeof executionGuarantees>,
) {
  const answers: number[] = [],
    identifiers: number[] = [];
  let current = context.length;
  for (const [index, entry] of context.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (entry.turn === undefined) current = Math.min(current, index);
    if (entry.source !== 'user') continue;
    if (entry.kind === 'ask_user') answers.push(index);
    if (action.unverifiedTargets?.length && targetsInEvidence(action.unverifiedTargets, [entry]))
      identifiers.push(index);
  }
  return {
    currentFrom: current,
    ...(answers.length ? { answers } : {}),
    ...(action.unverifiedTargets?.length ? { allTargetIdentifiersIn: identifiers } : {}),
    ...(guarantees ? { guarantees } : {}),
    ...(previous ? { sameEffectInPrecedingRun: effectCounts(previous) } : {}),
    ...(effects ? { sameEffectInRootTask: effectCounts(effects) } : {}),
  };
}
