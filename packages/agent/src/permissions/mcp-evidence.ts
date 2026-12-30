import type { PermissionDecision } from '../extensions';
import { canonicalJson } from '../json';
import { parseGrantOffer } from '../permission-grants';
import type { Json } from '../storage/types';
import { AgentError } from '../storage/types';
import { dispatchScopeLeaves } from './dispatch-scope';

type Snapshot = PermissionDecision['snapshot'];
const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const digest = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const builtin = (snapshot: Snapshot) =>
  snapshot &&
  ['builtin.permissions', 'agent.permission-intersection', 'builtin.business.permissions'].includes(
    snapshot.namespace,
  );

// Only the frozen host policy contributes an effect. Never walk arbitrary
// request arguments or an MCP result looking for evidence of authority.
export function mcpEffectProof(snapshot: Snapshot) {
  if (!builtin(snapshot) || !JSON.stringify(snapshot).includes('"mcpEffectProof"')) return;
  let effect: string | undefined;
  for (const leaf of dispatchScopeLeaves(snapshot, 'action_review_unavailable')) {
    if (leaf.namespace !== 'builtin.permissions') continue;
    const value = object(leaf.data.capability)?.mcpEffectProof;
    if (value === undefined) continue;
    if (!digest(value) || (effect && effect !== value))
      throw new AgentError('action_review_target_changed');
    effect = value;
  }
  return effect;
}

/** All contributing policies must independently qualify this exact operation.
 * Registration and policy bindings are checked per leaf, never copied between sessions. */
export function mcpQueryEvidence(snapshot: Snapshot, fingerprint: string) {
  if (!builtin(snapshot)) return;
  const leaves = [...dispatchScopeLeaves(snapshot, 'action_review_unavailable')];
  let common: Json | undefined;
  const offers: Json[] = [];
  for (const { namespace, data } of leaves) {
    const cap = object(data.capability);
    if (
      namespace !== 'builtin.permissions' ||
      data.mode !== 'auto' ||
      data.workspaceTrust !== true ||
      cap?.actionDomain !== 'mcp' ||
      cap.actionRiskFingerprint !== fingerprint ||
      cap.hardAllowed !== true ||
      !data.mcpQueryReview
    )
      return;
    const offer = parseGrantOffer(data.mcpQueryReview);
    const scope = object(offer.scope);
    const binding = offer.policyBindings[0];
    if (
      offer.ruleId !== 'builtin.mcp.query' ||
      offer.contractId !== 'builtin.mcp.auto-query' ||
      offer.bindings.length !== 1 ||
      !binding?.satisfiesCheck ||
      binding.requireApproval === true ||
      binding.capability.kind !== 'tool' ||
      binding.capability.definitionId !== cap.definitionId ||
      binding.capability.definitionVersion !== cap.definitionVersion ||
      !scope ||
      !digest(scope.registration) ||
      scope.registration !== cap.mcpRegistration ||
      !digest(scope.boundary)
    )
      return;
    offers.push(data.mcpQueryReview);
    if (leaves.length === 1 && scope.mcpReadProof === undefined && cap.mcpReadScope === undefined)
      return { local: data.mcpQueryReview };
    if (!digest(scope.mcpReadProof) || scope.mcpReadProof !== cap.mcpReadScope) return;
    const shared = { ...scope, registration: null };
    if (common && canonicalJson(common) !== canonicalJson(shared)) return;
    common = shared;
  }
  if (common) return { local: offers.length === 1 ? offers[0]! : offers, common };
  return;
}
