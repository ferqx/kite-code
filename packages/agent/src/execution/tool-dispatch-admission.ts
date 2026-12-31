import type { PermissionDecision, ToolResult } from '../extensions';
import { approvalOptions } from '../permission-grants';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import { AgentError } from '../storage/types';
import type { AcceptedAuthorization } from './interactions';
export class ToolDispatchCancelledError extends Error {
  readonly code = 'tool_dispatch_cancelled';
  constructor(reason: unknown) {
    super('Cancelled before Tool dispatch admission.', { cause: reason });
  }
}

/** The default policy orders admission, never Tool completion or resource ownership. */
export interface ToolDispatchAdmission {
  wait(signal?: AbortSignal): Promise<void>;
  /** The host knows this call's dependencies. This never advances approval or dispatch. */
  readonly allowsExactRetirement?: true;
  /** Independent file reviews may enter after their segment fence, before ordered dispatch. */
  review?: { wait(signal?: AbortSignal): Promise<void> };
  /** Wait on earlier mutations of a host-observed missing creation slot, if any. */
  observeCreation?():
    | ((probe: string, signal?: AbortSignal) => Promise<void> | undefined)
    | undefined;
  read?: { wait(): Promise<void>; authorized(): void; readonly revision: number };
  dispatched(): void;
  settled(
    result?: ToolResult,
    error?: unknown,
    dispatched?: boolean,
    exactUndispatchedRetirement?: true,
  ): void;
}
// Classification only. Permission comes from the complete gate decision, never a leaf.
// Only ordinary manual decisions with exact file scopes can follow the same
// verified independent review readiness. No broader grant or check is inferred.
export function independentManualApproval(decision: PermissionDecision) {
  if (
    decision.allowed ||
    !decision.approval ||
    decision.check ||
    decision.shellRisk ||
    decision.actionRisk ||
    !decision.snapshot
  )
    return false;
  try {
    const leaves = [...dispatchScopeLeaves(decision.snapshot, 'invalid_manual_approval_proof')];
    if (
      !leaves.length ||
      !leaves.every(
        (leaf) => leaf.namespace === 'builtin.permissions' && leaf.data.mode === 'accept_edits',
      )
    )
      return false;
    const options = decision.approval.options ?? approvalOptions(decision.grantOffers);
    return (
      options.length > 0 &&
      options.every(
        (option) =>
          option.kind === 'once' ||
          option.contractId === 'builtin.files.exact-location' ||
          option.contractId === 'builtin.files.read-slot',
      )
    );
  } catch {
    return false;
  }
}

// A native external mutation's revision commits the exact target and parent
// identity; the existing immediate parent rules out implicit parent creation.
// It is not a model path hint. Publication still checks the same
// native binding, baseline, and final authorization. Other effects retain the
// original admission order.
function exactExternalMutationCapabilities(
  decision: PermissionDecision,
  id: string,
  version: string,
) {
  if (
    !decision.snapshot ||
    !((id === 'files.write' && version === '3') || (id === 'files.edit' && version === '2'))
  )
    return;
  try {
    const leaves = [...dispatchScopeLeaves(decision.snapshot, 'invalid_external_mutation_proof')];
    if (!leaves.length) return;
    const capabilities = [];
    for (const leaf of leaves) {
      const c = leaf.data.capability;
      if (
        leaf.namespace !== 'builtin.permissions' ||
        leaf.data.workspaceTrust !== true ||
        !c ||
        typeof c !== 'object' ||
        Array.isArray(c) ||
        c.kind !== 'tool' ||
        c.definitionId !== id ||
        c.definitionVersion !== version ||
        c.hardAllowed !== true ||
        !Array.isArray(c.effects) ||
        c.effects.length !== 1 ||
        c.effects[0] !== 'external' ||
        typeof c.revision !== 'string' ||
        !/^full-file:1:[a-f0-9]{64}$/.test(c.revision)
      )
        return;
      capabilities.push(c);
    }
    return capabilities;
  } catch {
    return;
  }
}

export function independentExternalMutation(
  decision: AcceptedAuthorization,
  id: string,
  version: string,
) {
  return (
    decision.allowed &&
    !decision.executionConfirmation &&
    exactExternalMutationCapabilities(decision, id, version)?.every(
      (c) => c.nativeImmediateParent === true,
    ) === true
  );
}

// Each trusted native leaf may observe a different first missing slot when
// an earlier creator finishes during the permission intersection. These are
// scheduling facts only: wait on matching prior creators and refresh the
// complete policy, never use one leaf to authorize another.
export function nativeCreationProbes(decision: PermissionDecision, id: string, version: string) {
  const capabilities = exactExternalMutationCapabilities(decision, id, version);
  if (!capabilities) return [];
  const paths = new Set<string>();
  for (const c of capabilities) {
    const probe = c.nativeCreationProbe;
    if (
      c.nativeImmediateParent ||
      !probe ||
      typeof probe !== 'object' ||
      Array.isArray(probe) ||
      typeof probe.path !== 'string' ||
      !probe.path ||
      !probe.parent ||
      typeof probe.parent !== 'object' ||
      Array.isArray(probe.parent) ||
      typeof probe.parent.device !== 'string' ||
      typeof probe.parent.inode !== 'string'
    )
      continue;
    paths.add(probe.path);
  }
  return [...paths];
}

export function independentRead(
  decision: PermissionDecision,
  id: string,
  version: string,
  kind: 'tool' | 'job' = 'tool',
) {
  if (!decision.allowed || decision.approval || decision.check || !decision.snapshot) return false;
  let seen = false;
  try {
    for (const leaf of dispatchScopeLeaves(decision.snapshot, 'invalid_read_proof')) {
      const c = leaf.data.capability;
      if (
        leaf.namespace !== 'builtin.permissions' ||
        !c ||
        typeof c !== 'object' ||
        Array.isArray(c) ||
        c.kind !== kind ||
        c.definitionId !== id ||
        c.definitionVersion !== version ||
        c.hardAllowed !== true ||
        !(
          (c.safeRead === true &&
            Array.isArray(c.effects) &&
            c.effects.length === 1 &&
            c.effects[0] === 'read') ||
          (id === 'shell.execute' &&
            c.windowsNativeUserProcess === true &&
            c.readOnlyShellHandoff === true &&
            leaf.data.mode === 'auto')
        )
      )
        return false;
      seen = true;
    }
  } catch {
    return false;
  }
  return seen;
}

// Only a direct allow can be committed without a second policy round. The
// Store checks all four revisions, the owner and cancellation in markDispatching.
export function canCommitShellRead(
  decision: AcceptedAuthorization,
  kind: 'tool' | 'job',
  sessionId: string,
) {
  const reads = decision.controlReads;
  return (
    !!reads &&
    !decision.grant &&
    !decision.checkExecutionId &&
    !decision.interactionId &&
    !decision.policyEvidenceId &&
    !decision.executionConfirmation &&
    !decision.materialReviewed &&
    reads.some((r) => r.kind === 'session.execution_root' && r.scope === 'session:' + sessionId) &&
    reads.some((r) => r.kind === 'workspace.trust') &&
    reads.some((r) => r.kind === 'permission.mode' && r.scope === 'user') &&
    reads.some((r) => r.kind === 'permission.mode' && r.scope.startsWith('session:')) &&
    independentRead(decision, kind === 'tool' ? 'shell.execute' : 'shell.command', '1', kind)
  );
}

export function createToolDispatchBatch(
  callIds: readonly string[],
  signal: AbortSignal,
  cancel: (reason: unknown) => void,
  files?: ReadonlyMap<string, Promise<void> | undefined>,
  reads?: ReadonlySet<string>,
  observeCreation?: (id: string) => ((probe: string) => Promise<void> | undefined) | undefined,
  observations?: ReadonlySet<string>,
) {
  const releases: (() => void)[] = [];
  let previous = Promise.resolve();
  const admissions = new Map<string, ToolDispatchAdmission>();
  let segment: { tail: Promise<void> } | undefined;
  let reviewFence: Promise<void> | undefined;
  let group = 0;
  let retiredGroup: number | undefined;
  let readTail: Promise<void> | undefined;
  let revision = 0;
  for (const id of callIds) {
    const before = previous;
    const file = files?.has(id) === true;
    // A registered observation remains an ordered dispatch fence. Only calls
    // with unknown dependencies propagate a prior cancellation to every later group.
    const isolated = file || observations?.has(id) === true;
    if (!isolated) group++;
    const currentGroup = group;
    reviewFence = file ? (reviewFence ?? before) : undefined;
    const reviewReady = reviewFence
      ? Promise.all([reviewFence, files?.get(id)]).then(() => {})
      : undefined;
    const { promise: admitted, resolve: release } = Promise.withResolvers<void>();
    let predecessor: Promise<void>;
    if (files?.has(id) && !reads?.has(id)) {
      // Only ready calls join the admission queue. An outstanding approval
      // still blocks every later admission. Non-file tools fence the segment.
      segment ??= { tail: previous };
      const queue = segment;
      const enqueue = () => {
        const prior = queue.tail;
        queue.tail = prior.then(() => admitted);
        return prior;
      };
      const ready = files.get(id);
      predecessor = ready ? ready.then(enqueue) : enqueue();
      previous = Promise.all([previous, admitted]).then(() => {});
    } else {
      segment = undefined;
      predecessor = previous;
      previous = predecessor.then(() => admitted);
    }
    const parallel = reads?.has(id) ? Promise.withResolvers<void>() : undefined;
    const priorRead = readTail ?? before;
    readTail = parallel ? Promise.all([priorRead, parallel.promise]).then(() => {}) : undefined;
    if (parallel) releases.push(parallel.resolve);
    let released = false;
    let readAuthorized = false;
    const advance = () => {
      if (!released) {
        released = true;
        release();
        if (parallel && !readAuthorized) revision++;
        parallel?.resolve();
      }
    };
    const wait = async (barrier: Promise<void>, attempt?: AbortSignal) => {
      const current = attempt ? AbortSignal.any([signal, attempt]) : signal;
      const reason = () =>
        signal.aborted ? new ToolDispatchCancelledError(signal.reason) : current.reason;
      if (current.aborted) throw reason();
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          current.removeEventListener('abort', abort);
          reject(reason());
        };
        current.addEventListener('abort', abort, { once: true });
        barrier.then(() => {
          current.removeEventListener('abort', abort);
          resolve();
        });
        if (current.aborted) abort();
      });
      if (current.aborted) throw reason();
      if (retiredGroup !== undefined && currentGroup > retiredGroup)
        throw new AgentError('tool_dependency_cancelled');
    };
    admissions.set(id, {
      wait: (attempt) => wait(predecessor, attempt),
      ...(isolated ? { allowsExactRetirement: true as const } : {}),
      ...(reviewReady ? { review: { wait: (attempt) => wait(reviewReady, attempt) } } : {}),
      ...(file && observeCreation
        ? {
            observeCreation() {
              const observed = observeCreation(id);
              if (!observed) return;
              return (probe: string, attempt?: AbortSignal) => {
                const pending = observed(probe);
                return pending ? wait(pending, attempt) : undefined;
              };
            },
          }
        : {}),
      ...(parallel
        ? {
            read: {
              get revision() {
                return revision;
              },
              wait: () => wait(priorRead),
              authorized: () => {
                readAuthorized = true;
                parallel.resolve();
              },
            },
          }
        : {}),
      dispatched: advance,
      settled(result, error, dispatched, exactUndispatchedRetirement) {
        if (released) return;
        const exactRetired =
          exactUndispatchedRetirement === true &&
          isolated &&
          dispatched === false &&
          result?.outcome === 'cancelled';
        if (exactRetired && !error && !signal.aborted)
          retiredGroup = Math.min(retiredGroup ?? currentGroup, currentGroup);
        const retired =
          dispatched === false &&
          result?.outcome === 'cancelled' &&
          ['superseded_by_user_input', 'cancelled_before_dispatch'].includes(result.content);
        if (
          !error &&
          !signal.aborted &&
          (retired || exactRetired || result?.outcome === 'failed')
        ) {
          // A rejection or retired decision can settle before an earlier interactive
          // Tool. It cannot let the next call jump that unresolved admission.
          void predecessor.then(() => {
            if (!signal.aborted) advance();
          });
          return;
        }
        cancel(error ?? new AgentError(result?.content ?? 'tool_dispatch_not_admitted'));
      },
    });
    releases.push(release);
  }
  return {
    forCall: (id: string) => admissions.get(id),
    settled: (id: string, result: ToolResult, dispatched?: boolean, exact?: true) => {
      if (dispatched === true) admissions.get(id)?.dispatched();
      else if (dispatched === false)
        admissions.get(id)?.settled(result, undefined, dispatched, exact);
      else cancel(new AgentError('tool_dispatch_not_admitted'));
    },
    finish() {
      admissions.clear();
      for (const release of releases) release();
      releases.length = 0;
    },
  };
}
