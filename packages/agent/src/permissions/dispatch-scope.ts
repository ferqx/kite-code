import type { JobContext, PermissionDecision } from '../extensions';
import { AgentError, type Json } from '../storage/types';

type Snapshot = NonNullable<NonNullable<JobContext['dispatchAuthorization']>['snapshot']>;

/** Local observations are absent from policy digests, grants and persisted snapshots.
 * Cold recovery must observe native identity again before using the scheduling shortcut.
 */
export type NativeFileObservation = {
  stamp: string;
  nativeImmediateParent?: true;
  nativeCreationProbe?: { path: string; parent: { device: string; inode: string } };
};
export const nativeFileObservations = new WeakMap<object, NativeFileObservation>();

/** The trusted parent/child combiner freezes a private copy of each live policy decision. */
export function cloneFileDecision(decision: PermissionDecision) {
  const copy = structuredClone(decision);
  if (!decision.snapshot) return copy;
  try {
    const source = dispatchScopeLeaves(decision.snapshot, 'file_dispatch_scope_unavailable');
    for (const leaf of dispatchScopeLeaves(copy.snapshot, 'file_dispatch_scope_unavailable')) {
      const original = source.next().value?.data.capability;
      const target = leaf.data.capability;
      if (!original || typeof original !== 'object' || !target || typeof target !== 'object')
        continue;
      const observed = nativeFileObservations.get(original);
      if (observed) nativeFileObservations.set(target, observed);
    }
  } catch {
    // Keep the ordinary authorization path and its error handling for opaque policies.
  }
  return copy;
}

/** Visit the original accepted AND tree; individual leaves still belong to each adapter. */
export function* dispatchScopeLeaves(
  snapshot: Snapshot | undefined,
  unavailable: string,
): Generator<{ namespace: string; data: Record<string, Json> }> {
  const pending = [snapshot];
  let count = 0;
  while (pending.length) {
    const current = pending.pop();
    if (
      current?.version !== '1' ||
      ++count > 8192 ||
      !current.data ||
      typeof current.data !== 'object' ||
      Array.isArray(current.data)
    )
      throw new AgentError(unavailable);
    const data = current.data;
    if (current.namespace === 'builtin.business.permissions') {
      if (Object.keys(data).sort().join(',') !== 'current,gate') throw new AgentError(unavailable);
      const permission = data.current;
      const gate = data.gate;
      for (const value of [permission, ...(gate === null ? [] : [gate])]) {
        if (
          !value ||
          typeof value !== 'object' ||
          Array.isArray(value) ||
          typeof value.namespace !== 'string' ||
          value.version !== '1' ||
          !Object.hasOwn(value, 'data')
        )
          throw new AgentError(unavailable);
      }
      // Business evidence is retained, but is never an execution-scope permission leaf.
      pending.push(permission as Snapshot);
      continue;
    }
    if (current.namespace !== 'agent.permission-intersection') {
      // Yield as encountered so leaf rejection keeps its original error precedence.
      yield { namespace: current.namespace, data };
      continue;
    }
    if (!Array.isArray(data.policies) || !data.policies.length || data.policies.length > 2)
      throw new AgentError(unavailable);
    for (const [index, policy] of data.policies.entries()) {
      if (
        !policy ||
        typeof policy !== 'object' ||
        Array.isArray(policy) ||
        policy.scope !== (index === 0 ? 'parent' : 'child') ||
        typeof policy.revision !== 'string' ||
        !policy.revision ||
        typeof policy.allowed !== 'boolean' ||
        !policy.snapshot ||
        typeof policy.snapshot !== 'object' ||
        Array.isArray(policy.snapshot) ||
        typeof policy.snapshot.namespace !== 'string' ||
        typeof policy.snapshot.version !== 'string' ||
        !Object.hasOwn(policy.snapshot, 'data')
      )
        throw new AgentError(unavailable);
      // allowed=false may be an approval challenge accepted by final owned dispatch.
      // These snapshots explain the decision; no leaf grants authority by itself.
      pending.push(policy.snapshot as Snapshot);
    }
  }
}
