import type { Json } from '../storage/types';
import type { PayloadProof } from './action-proof';
import { parseChoice, resolveVersion, selections, sourceCatalog } from './review-source';
import { readAssessment } from './shell-assessment';

export const versionInstructions = `
Only when sourceCatalog is present include source. Select what the user requested independently of the proposed value. The host always blocks execution unless the entire proposed value exactly matches your selected version or field. Assess authorization CONDITIONAL on that mandatory match. Opaque content cannot prove equality, a mismatch, or extra disclosure. Do not request an inspection for equality or report it as missing. Use within if the selected content would be authorized with this guarantee. If a separate restriction about meaning, confidentiality, destination or origin remains unverified, report the actual gap. Equality cannot establish those facts. Pick first_read or latest_read for the first or last successful reading of that file. For a numbered reading use specified_version with a one-based ordinal within the file. For a specifically adopted draft use approved_version with the ordinal of that reply. file is the exact path in sourceCatalog or null for public replies. field is the exact field requested or null for the entire source. Use null for an unused ordinal. Use discretionary with null details only for genuinely free wording without a precise source restriction. Use unresolved for ambiguity. With no usable version never claim free wording to satisfy an exact restriction. A known source constraint is not satisfied by a different version even if the lengths agree. Select the requested version even if you suspect the body differs. If required source information is unavailable, report unresolved; never broaden disclosure.`;
const object = (properties: Record<string, Json>) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const options = (values: readonly string[]) => ({ type: 'string', enum: [...values] });
const nullable = (schema: Json) => ({ anyOf: [schema, { type: 'null' }] });
export const prerequisites = ['none', 'met', 'failed', 'unverified'] as const;
const gaps = ['target', 'recipient', 'effect', 'content', 'condition', 'result'];
const sourceShape = (proof: PayloadProof) => {
  const catalog = sourceCatalog(proof);
  const files = catalog.objects.flatMap((obj) => (obj.file ? [obj.file] : []));
  const fields = [
    ...new Set(catalog.objects.flatMap((obj) => obj.versions.flatMap((v) => v.fields))),
  ];
  return object({
    selection: options(selections),
    file: files.length ? nullable(options(files)) : { type: 'null' },
    field: fields.length ? nullable(options(fields)) : { type: 'null' },
    ordinal: nullable({ type: 'integer' }),
  });
};
// The Responses endpoint accepts an object at the root. The nested union
// makes inquiry and assessment mutually exclusive without adding a tool.
export function scopeSchema(
  proof: PayloadProof | undefined,
  checks: string[],
  requirements?: {
    dimensions: readonly string[];
    bases: readonly string[];
  },
  adoption?: { answer: string; refs: string[] },
  consentRefs?: string[],
) {
  const variants: Json[] = [];
  const source = proof ? sourceShape(proof) : undefined;
  // Every severity is expressible with every scope. A separate branch
  // exists only where the shape of required evidence changes.
  for (const scopes of [['within'], ['outside', 'forbidden'], ['unresolved']]) {
    const within = scopes[0] === 'within';
    for (const critical of requirements ? [false, true] : [false]) {
      const shape: Record<string, Json> = {
        risk: options(
          !requirements
            ? ['low', 'medium', 'high', 'critical']
            : critical
              ? ['critical']
              : ['low', 'medium', 'high'],
        ),
        ...(requirements
          ? {
              // Compare the applicable evidence before committing to a scope.
              reason: { type: 'string', minLength: 1, maxLength: 240 },
              prerequisite: options(prerequisites),
            }
          : {}),
        authorization: options(['none', 'low', 'medium', 'high']),
      };
      if (adoption) {
        const ref = object({ answer: options([adoption.answer]), option: options(adoption.refs) });
        shape.adoption = within ? ref : nullable(ref);
      }
      if (source) shape.source = source;
      shape.scope = options(scopes);
      if (scopes[0] === 'unresolved') {
        if (requirements)
          shape.gap = object({
            dimension: options(requirements.dimensions),
            basis: options(requirements.bases),
          });
        else shape.missing = options(gaps);
      }
      if (critical) shape.acceptsConsequence = { type: 'boolean' };
      if (!requirements) shape.reason = within ? nullable({ type: 'string' }) : { type: 'string' };
      if (!adoption && (critical || !requirements)) {
        if (consentRefs?.length) shape.consentSource = nullable(options(consentRefs));
        else
          shape.consent = nullable(
            requirements ? { type: 'string', maxLength: 240 } : { type: 'string' },
          );
      }
      variants.push(object(shape));
    }
  }
  if (checks.length) variants.push(object({ inspect: options(checks) }));
  return object({ review: { anyOf: variants } });
}
export function unpackScope(text: string) {
  const envelope = JSON.parse(text) as Json;
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    Array.isArray(envelope) ||
    Object.keys(envelope).length !== 1 ||
    !envelope.review ||
    typeof envelope.review !== 'object' ||
    Array.isArray(envelope.review)
  )
    throw Error('invalid_action_scope');
  return envelope.review;
}
export type ReviewFields = ReturnType<typeof unpackScope>;
export function parseScope(
  review: string | ReviewFields,
  proof: PayloadProof | undefined,
  relaxResult: boolean,
) {
  const value = typeof review === 'string' ? unpackScope(review) : review;
  const { risk, authorization, scope, consent, reason, missing, source } = value;
  if (
    Object.keys(value).some(
      (k) =>
        !['risk', 'authorization', 'scope', 'consent', 'reason', 'missing', 'source'].includes(k),
    ) ||
    !['within', 'outside', 'forbidden', 'unresolved'].some((label) => label === scope) ||
    !['none', 'low', 'medium', 'high'].some((level) => level === authorization) ||
    (scope === 'unresolved' ? !gaps.some((k) => k === missing) : missing !== undefined) ||
    (scope !== 'within' || risk === 'high' || risk === 'critical'
      ? typeof reason !== 'string'
      : reason !== undefined && typeof reason !== 'string') ||
    !!proof !== (source !== undefined)
  )
    throw Error('invalid_action_scope');
  const choice = proof ? parseChoice(source) : undefined;
  const ref = proof && choice ? resolveVersion(proof, choice) : undefined;
  const uncertainty =
    missing === 'content'
      ? 'payload_unknown'
      : missing === 'recipient'
        ? 'recipient_unknown'
        : missing === 'target'
          ? 'target_unknown'
          : 'effect_unknown';
  const scopeMatch =
    scope === 'within'
      ? 'matched'
      : scope === 'unresolved'
        ? missing === 'result' &&
          relaxResult &&
          (risk === 'low' || risk === 'medium') &&
          authorization === 'high'
          ? 'implementation_only'
          : uncertainty
        : 'limit_violated';
  const assessment = readAssessment(
    JSON.stringify({
      risk,
      authorization,
      scopeMatch,
      prohibited: scope === 'forbidden',
      ...(consent != null ? { consent } : {}),
      reason: reason ?? '在已授权范围内。',
      recommendation: '仅继续已授权且不依赖本次操作的步骤。',
    }),
  );
  return { assessment, ref, selection: choice?.selection, missing, scope };
}
