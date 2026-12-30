import { z } from 'zod';
import { decimal64Schema } from './cursor';

export const integrityReasonSchema = z.enum([
  'history_purged',
  'missing_fact',
  'corrupt_fact',
  'unknown_version',
  'unknown_event',
  'identity_unverified',
  'missing_material',
  'truncated_material',
  'incomplete_prefix',
  'source_unavailable',
]);
export const integritySchema = z.strictObject({
  facts: z.enum(['complete', 'partial', 'unknown']),
  identityConfidence: z.literal('verified_origin'),
  reasons: z.array(integrityReasonSchema),
});
export const historyCoverageSchema = z.strictObject({
  enabledAfterCursor: decimal64Schema,
  upperCursor: decimal64Schema,
  status: z.enum(['retained', 'purged', 'unknown']),
  integrity: integritySchema,
});
export type TrajectoryIntegrity = z.infer<typeof integritySchema>;
export type HistoryCoverage = z.infer<typeof historyCoverageSchema>;

const completeness = { unknown: 0, partial: 1, complete: 2 } as const;

/** Combining pages retains gaps and material observations from either input. */
export function mergeTrajectoryIntegrity(
  left: TrajectoryIntegrity,
  right: TrajectoryIntegrity,
): TrajectoryIntegrity {
  if (
    left.identityConfidence !== 'verified_origin' ||
    right.identityConfidence !== 'verified_origin'
  )
    throw Error('trajectory_identity_unsupported');
  return {
    facts: completeness[left.facts] <= completeness[right.facts] ? left.facts : right.facts,
    identityConfidence: left.identityConfidence,
    reasons: [...new Set([...left.reasons, ...right.reasons])],
  };
}
