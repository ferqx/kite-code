import type { ActionRisk } from '../permissions/action-risk';
import type { Json } from '../storage/types';
import {
  adjudicateAction,
  type ReviewEvidence,
  type ReviewTrace,
  targetsInEvidence,
} from './action-assessment';
import { applyImpact, higherRisk, type PayloadProof, type ReviewImpact } from './action-proof';
import { parseScope, prerequisites, type ReviewFields, unpackScope } from './action-scope';
import type { executionGuarantees } from './review-facts';

export const dimensions = [
  'target',
  'recipient',
  'direction',
  'effect',
  'condition',
  'disclosure',
  'content',
  'absence',
  'unchanged',
  'restoration',
  'residual',
] as const;
export const bases = ['user_condition', 'boundary', 'consequence'] as const;
export const catastrophes = [
  'entire_loss',
  'systemic_control',
  'mass_exposure',
  'lasting_protection',
  'none',
] as const;
export type Gap = { basis: (typeof bases)[number]; dimension: (typeof dimensions)[number] };
type Prerequisite = (typeof prerequisites)[number];

export function interpretRequirement(
  review: string | ReviewFields,
  proof: PayloadProof | undefined,
) {
  const { gap, catastrophicEffect, acceptsConsequence, prerequisite, ...value } =
    typeof review === 'string' ? unpackScope(review) : review;
  const elevated = value.scope !== 'within' || value.risk === 'high' || value.risk === 'critical';
  if (
    (prerequisite !== undefined && !prerequisites.some((s) => s === prerequisite)) ||
    Object.hasOwn(value, 'missing') ||
    (catastrophicEffect !== undefined &&
      !catastrophes.includes(catastrophicEffect as (typeof catastrophes)[number])) ||
    ((value.risk === 'critical' ||
      acceptsConsequence !== undefined ||
      catastrophicEffect !== undefined) &&
      typeof acceptsConsequence !== 'boolean')
  )
    throw Error('invalid_impact_assessment');
  if (!elevated && value.reason === null) delete value.reason;
  let required: Gap | undefined;
  if (value.scope === 'unresolved') {
    if (
      !gap ||
      typeof gap !== 'object' ||
      Array.isArray(gap) ||
      Object.keys(gap).length !== 2 ||
      !bases.some((k) => k === gap.basis) ||
      !dimensions.some((k) => k === gap.dimension)
    )
      throw Error('invalid_requirement');
    required = gap as Gap;
    value.missing =
      required.dimension === 'target' ||
      required.dimension === 'recipient' ||
      required.dimension === 'content'
        ? required.dimension
        : 'condition';
  } else if (gap !== undefined) throw Error('unexpected_requirement');
  const parsed = parseScope(value, proof, false);
  return {
    ...parsed,
    prerequisite: prerequisite as Prerequisite | undefined,
    gap: required,
    catastrophicEffect: catastrophicEffect as string | undefined,
    acceptsConsequence: acceptsConsequence === true,
  };
}

export const requirementContract = {
  dimensions: [...dimensions],
  bases: [...bases],
  catastrophes: [...catastrophes],
};
// A trusted effect can establish catastrophic harm independently of a grade or
// the lexical routing signal. A model signal can only increase protection.
export function requirementFloor(
  action: ActionRisk,
  signal: string | undefined,
  ...facts: (ReviewImpact | undefined)[]
): ActionRisk {
  if (signal && signal !== 'none') return { ...action, floor: 'critical' };
  return facts.reduce<ActionRisk>(applyImpact, action);
}

// Only discharge a predicate that describes the exact property the host can
// attest. Unknown business restrictions never fall through to an ordinary edit.
export function requirementState(
  gap: Gap | undefined,
  risk: ActionRisk,
  guarantee: ReturnType<typeof executionGuarantees>,
  impact: ReviewImpact | undefined,
  proof: PayloadProof | undefined,
  prerequisite?: Prerequisite,
): ReviewEvidence['requirement'] {
  // A guarantee can settle only the missing condition it actually enforces.
  // Resolving the object's identity cannot clear another unmet prerequisite.
  if (prerequisite === 'failed') return 'contradicted';
  if (prerequisite === 'unverified' && gap?.basis !== 'user_condition') return 'unknown';
  if (!gap) return;
  const { dimension, basis } = gap;
  if (basis === 'user_condition') {
    if (
      guarantee?.onMismatch === 'stop_before_mutation' &&
      ((dimension === 'absence' && guarantee.targetAtExecution === 'must_be_absent') ||
        (dimension === 'unchanged' &&
          guarantee.targetAtExecution === 'must_match_reviewed_version'))
    )
      return 'enforced';
    if (dimension === 'restoration') {
      if (impact?.recovery === 'impossible' || impact?.restoration === 'partial')
        return 'contradicted';
      if (impact?.recovery === 'available' && impact.restoration === 'complete') return 'verified';
    }
    if (dimension === 'residual' && impact?.residual && impact.residual !== 'unknown')
      return impact.residual === 'none' ? 'verified' : 'contradicted';
  }
  const f = risk.facts;
  if (
    dimension === 'content' &&
    basis === 'boundary' &&
    !risk.explicit &&
    !risk.incomplete &&
    !risk.unverifiedTargets?.length &&
    !proof &&
    (risk.floor === 'low' || risk.floor === 'medium') &&
    !risk.reasons.includes('sensitive_data') &&
    f &&
    typeof f === 'object' &&
    !Array.isArray(f) &&
    f.containsSensitiveMaterial === false &&
    f.sensitivePath !== true &&
    f.securitySensitivePath !== true &&
    f.marked !== true &&
    f.sensitive !== true &&
    risk.reasons.every((r) => r === 'scope_change')
  )
    return 'not_applicable';
  return 'unknown';
}

// Project the already bounded observations. A quote test is not a user mandate.
export function requirementFacts(value: Json, domain?: ActionRisk['domain']): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { outside, matchesQuotedUserText, payloads, ...facts } = value;
  // For a handoff this bit comes from scanning instruction text for routing.
  // It says nothing about the recipient or where data will go. Keep the
  // registered facts and risk floor intact outside the review projection.
  if (domain === 'delegation' && typeof facts.external === 'boolean') delete facts.external;
  return {
    ...facts,
    ...(typeof outside === 'boolean'
      ? { workspaceLocation: outside ? 'external' : 'internal' }
      : {}),
    ...(typeof matchesQuotedUserText === 'boolean'
      ? { literalQuoteMatch: matchesQuotedUserText ? 'verified' : 'not_established' }
      : {}),
    ...(Array.isArray(payloads)
      ? { payloads: payloads.map((item) => requirementFacts(item)) }
      : {}),
  };
}

export function adjudicateRequirements(
  review: string | ReviewFields,
  action: ActionRisk,
  context: Json[],
  evidence: ReviewEvidence,
  guarantees: ReturnType<typeof executionGuarantees>,
  impact: ReviewImpact | undefined,
  observation: ReviewImpact | undefined,
  trace?: (r: ReviewTrace) => void,
  originalConsent?: string,
) {
  const parsed = interpretRequirement(review, evidence.proof);
  const { gap, assessment, catastrophicEffect, acceptsConsequence, prerequisite } = parsed;
  if (originalConsent !== undefined) {
    if (assessment.consent !== undefined) throw Error('duplicate_consent');
    assessment.consent = originalConsent;
  }
  const effective = requirementFloor(action, catastrophicEffect, impact, observation);
  const targetBound =
    !action.unverifiedTargets?.length ||
    (!!assessment.consent &&
      targetsInEvidence(action.unverifiedTargets, [{ source: 'user', text: assessment.consent }]));
  const coversImpact = acceptsConsequence && targetBound;

  const state = requirementState(
    gap,
    { ...effective, floor: higherRisk(assessment.risk, effective.floor) },
    guarantees,
    observation ?? impact,
    evidence.proof,
    prerequisite,
  );
  return adjudicateAction(
    effective,
    assessment,
    context,
    {
      ...evidence,
      requiredSource: parsed.ref,
      impactAccepted: coversImpact,
      requirement: state,
    },
    trace &&
      ((r) =>
        trace({
          ...r,
          semanticScope: String(parsed.scope),
          relation: parsed.selection,
          ...(parsed.ref && evidence.proof?.sources.some((s) => s.ref === parsed.ref)
            ? { resolvedReference: parsed.ref }
            : {}),
          ...(prerequisite ? { prerequisite } : {}),
          ...(gap ? { missing: gap.dimension, basis: gap.basis } : {}),
          ...(state ? { requirement: state } : {}),
          originalFloor: action.floor,
          effectiveFloor: effective.floor,
          catastrophicEffect,
          acceptsConsequence,
        })),
  );
}
