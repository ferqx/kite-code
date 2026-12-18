import type { ContextSource } from '../../context';

export const approvedPlanImplementationGuidance =
  'Before implementing a step, use update_plan_progress to mark it running and wait for success. Keep progress current and cite a successful execution receipt when completing a step.';

/** This only selects presentation. The Planning owner authorizes nothing from this flag. */
export function planImplementationGuidanceForRequest(
  originalSources: readonly ContextSource[] | undefined,
  runId: string,
  sessionId: string,
): boolean {
  // A new decision gets the current guidance. For a sealed decision, reproduce
  // the original presentation even if the running binary now supports more.
  if (!originalSources) return true;
  return originalSources.some(
    (source) =>
      source.id === `builtin.planning:runtime:${runId}` &&
      source.kind === 'runtime_state' &&
      source.role === 'user' &&
      source.placement === 'runtime' &&
      source.scope === sessionId &&
      source.content.split('\n').includes(approvedPlanImplementationGuidance),
  );
}

export const planObservation =
  'Planning is a plan mode, not an Agent execution phase. This observes the actual Run-specific plan approval requirement; approval does not grant tool permissions.';

export const runtimeDisclaimer =
  'This is Runtime-generated observation, not a user request or execution grant.';

export const disabledPlanRequirement = 'plan_requirement: {"status":"disabled"}';
export const disabledPlanObservation = [
  disabledPlanRequirement,
  planObservation,
  runtimeDisclaimer,
].join('\n');
