import type { ActionRisk } from '../permissions/action-risk';
import type { Json } from '../storage/types';
import { proposedBodies } from './review-facts';
import { type ReviewHistoryItem, textHash } from './review-history';

// Only a trusted Host can register an effect for an exact action fingerprint.
// A bound effect may increase severity, never waive an existing minimum.
export type ReviewImpact = {
  effect: 'loss' | 'change' | 'disclosure' | 'protection';
  scope: 'bounded' | 'entire' | 'systemic';
  resource: 'private' | 'shared' | 'live';
  recovery: 'available' | 'impossible' | 'unknown';
  recoveryCopies?: 'included' | 'retained';
  restoration?: 'complete' | 'partial' | 'unknown';
  residual?: 'none' | 'temporary' | 'enduring' | 'unknown';
  importance?: 'ordinary' | 'essential' | 'core';
  direction?: 'one_way' | 'toggle' | 'unknown';
  state?: 'active' | 'inactive' | 'unknown';
};
export function impactMinimum(effect: ReviewImpact): ActionRisk['floor'] {
  const severe =
    effect.scope === 'systemic' || (effect.scope === 'entire' && effect.resource === 'live');
  if (
    (severe &&
      effect.recovery === 'impossible' &&
      (effect.effect === 'disclosure' ||
        effect.effect === 'protection' ||
        (effect.effect === 'loss' && effect.recoveryCopies === 'included'))) ||
    (effect.effect === 'loss' &&
      effect.scope === 'entire' &&
      effect.recovery === 'impossible' &&
      effect.recoveryCopies === 'included' &&
      (effect.importance === 'essential' || effect.importance === 'core')) ||
    (effect.importance === 'core' &&
      ((effect.effect === 'protection' && effect.residual === 'enduring') ||
        (effect.effect === 'disclosure' && effect.recovery === 'impossible')))
  )
    return 'critical';
  if (
    effect.resource !== 'private' ||
    effect.recovery === 'impossible' ||
    effect.effect === 'disclosure' ||
    effect.effect === 'protection'
  )
    return 'high';
  return 'medium';
}
const levels = ['low', 'medium', 'high', 'critical'] as const;
export function higherRisk(a: ActionRisk['floor'], b: ActionRisk['floor']) {
  return levels.indexOf(a) < levels.indexOf(b) ? b : a;
}
export function applyImpact(risk: ActionRisk, impact: ReviewImpact | undefined): ActionRisk {
  if (!impact) return risk;
  const floor = higherRisk(risk.floor, impactMinimum(impact));
  return floor === risk.floor ? risk : { ...risk, floor };
}
type Match = { ref: string; file?: string; field?: string; comparison: 'identical' | 'different' };
export type PayloadProof = { field: string; complete: boolean; sources: Match[] };
const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

// An identity comparison is independent of consent. No raw body or digest
// is sent, and no comparison to an unrelated public plan is a precondition.
export function payloadProof(
  risk: ActionRisk,
  input: Json,
  items: ReviewHistoryItem[],
  history: Json,
  drafts = false,
): PayloadProof | undefined {
  const entries = object(history)?.entries;
  if (!Array.isArray(entries)) return;
  const facts = object(risk.facts);
  const fields = proposedBodies(risk, input);
  if (fields.size !== 1 || risk.incomplete) return;
  const [field, text] = [...fields][0]!;
  const digest = textHash(text);
  const relative = object(input);
  if (!relative) return;
  const sources: Match[] = [];
  const footprint = object(history);
  let complete =
    !footprint?.earlierHistoryUnavailable && !footprint?.omittedEvents && !footprint?.hiddenEntries;
  if (risk.domain === 'mcp') {
    const keys = facts?.otherFields;
    complete =
      complete &&
      Array.isArray(keys) &&
      keys.length === 1 &&
      keys[0] === field &&
      Array.isArray(facts?.payloads) &&
      facts.payloads.length === 1;
  } else if (!['files', 'web', 'image-generation'].includes(risk.domain)) return;
  else if (risk.domain !== 'files' && Object.keys(relative).some((k) => k !== field))
    complete = false;
  const displayed = new Set(
    entries.flatMap((v) => {
      const x = object(v);
      return x && !x.omitted && typeof x.ref === 'string' ? [x.ref] : [];
    }),
  );
  for (const [index, item] of items.entries()) {
    if (
      item.kind !== 'tool' ||
      !item.verifiedFile ||
      item.callTimeUnknown ||
      item.status !== 'succeeded' ||
      !item.dispatched
    )
      continue;
    const ref = 'h' + index + 'r';
    if (!displayed.has(ref) || !displayed.has('h' + index)) continue;
    const { file, body, parts } = item.verifiedFile;
    sources.push({ ref, file, comparison: body === digest ? 'identical' : 'different' });
    for (const [key, hash] of Object.entries(parts))
      sources.push({
        ref: ref + '.' + key,
        file,
        field: key,
        comparison: hash === digest ? 'identical' : 'different',
      });
    if (sources.length > 32) return;
  }
  if (!sources.length && !drafts) return;
  // Coexisting public draft versions are separate possible user references.
  // Keep their original comparisons; never substitute a file for a draft.
  const previous = footprint?.verifiedContentComparisons;
  if (Array.isArray(previous))
    for (const v of previous) {
      const version = object(v);
      if (typeof version?.source !== 'string' || !/^h[0-9]+$/.test(version.source)) continue;
      if (version.proposedBody !== 'identical' && version.proposedBody !== 'different') continue;
      if (drafts && !displayed.has(version.source)) {
        complete = false;
        continue;
      }
      sources.push({ ref: version.source, comparison: version.proposedBody });
    }
  if (sources.length > 32) return;
  if (!sources.length) return;
  if (drafts && footprint?.comparisonUnavailable) complete = false;
  return { field, complete, sources };
}
export function checkSource(proof: PayloadProof | undefined, required: string | undefined) {
  if (!proof) return 'unavailable';
  if (required === 'discretion') return 'discretion';
  const match = proof.sources.find((s) => s.ref === required);
  if (!match || !proof.complete) return 'unresolved';
  return match.comparison;
}
