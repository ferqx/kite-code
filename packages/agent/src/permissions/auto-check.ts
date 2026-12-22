import { createHash } from 'node:crypto';
import type { AuthorizationRequest, PermissionDecision } from '../extensions';
import { canonicalJson } from '../json';
import type { Json } from '../storage/types';
import type { ToolBehaviorBinding } from '../tool-behavior';

/** Same exact reviewed policy facts; no execution or grant authority is derived. */
export function bindReviewPolicy(binding: ToolBehaviorBinding, policy: Json): ToolBehaviorBinding {
  return {
    ...binding,
    configurationDigest: createHash('sha256')
      .update(canonicalJson({ binding: binding as unknown as Json, policy }))
      .digest('hex'),
  };
}

export function reviewPolicyFacts(request: Json, invocation: AuthorizationRequest): Json[] | null {
  if (request === null) return [];
  if (!request || typeof request !== 'object' || Array.isArray(request)) return null;
  if (Array.isArray(request.policies)) {
    if (
      Object.keys(request).some((key) => !['kind', 'policies'].includes(key)) ||
      (request.kind !== undefined && request.kind !== 'parent_child_permission_intersection')
    )
      return null;
    const facts: Json[] = [];
    for (const entry of request.policies) {
      if (entry === null) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
      if (
        Object.hasOwn(entry, 'request') &&
        Object.keys(entry).some((key) => !['scope', 'revision', 'request'].includes(key))
      )
        return null;
      const part = reviewPolicyFacts(
        entry.request ?? (Object.hasOwn(entry, 'request') ? null : entry),
        invocation,
      );
      if (!part) return null;
      facts.push(...part);
    }
    return facts;
  }
  const { signal: _signal, ...exactInvocation } = invocation;
  if (
    Object.keys(request).some(
      (key) => !['mode', 'effects', 'executionScope', 'invocation'].includes(key),
    ) ||
    canonicalJson(request.invocation ?? null) !==
      canonicalJson(exactInvocation as unknown as Json) ||
    request.mode !== 'auto' ||
    !Array.isArray(request.effects) ||
    request.effects.some((effect) => typeof effect !== 'string') ||
    !request.invocation ||
    typeof request.invocation !== 'object' ||
    Array.isArray(request.invocation)
  )
    return null;
  return [
    {
      mode: request.mode,
      effects: request.effects,
      executionScope: request.executionScope ?? null,
    },
  ];
}

/** Continuing on timeout requires every challenged policy's agreement. */
export function autoCheckOptions(checks: readonly NonNullable<PermissionDecision['check']>[]) {
  const keys = checks.map((check) => check.operationKey);
  const scopes = checks.map((check) => check.timeoutScope);
  const scope = scopes[0];
  const behavior = checks[0]?.behavior;
  const stopOnTimeout = checks.some((check) => check.stopOnTimeout);
  const unanimous =
    behavior &&
    checks.every(
      (check) =>
        check.behavior &&
        canonicalJson(check.behavior as unknown as Json) ===
          canonicalJson(behavior as unknown as Json),
    );
  const anyEquivalent = checks.some((check) => check.reviewOwnerBindings !== undefined);
  const allEquivalent = checks.every((check) => !!check.reviewOwnerBindings?.length);
  return {
    ...(unanimous && (!anyEquivalent || allEquivalent) ? { behavior } : {}),
    ...(unanimous && allEquivalent
      ? { reviewOwnerBindings: checks.flatMap((check) => check.reviewOwnerBindings!) }
      : {}),
    ...(keys.length && keys.every(Boolean)
      ? {
          operationKey:
            new Set(keys).size === 1
              ? keys[0]!
              : createHash('sha256').update(JSON.stringify(keys)).digest('hex'),
        }
      : {}),
    ...(stopOnTimeout ? { stopOnTimeout: true as const } : {}),
    ...(checks.some((check) => check.modelOnly) ? { modelOnly: true as const } : {}),
    ...(!stopOnTimeout &&
    scopes.length &&
    scopes.every(
      (candidate) =>
        candidate &&
        (candidate === scope ||
          (typeof candidate === 'object' &&
            typeof scope === 'object' &&
            candidate.filesystem === scope.filesystem &&
            candidate.network === scope.network)),
    )
      ? { timeoutScope: scope! }
      : {}),
  };
}
