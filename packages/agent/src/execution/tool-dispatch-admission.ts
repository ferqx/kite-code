import type { PermissionDecision, ToolResult } from '../extensions';
import { approvalOptions } from '../permission-grants';
import { dispatchScopeLeaves, nativeFileObservations } from '../permissions/dispatch-scope';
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
  review?: {
    wait(signal?: AbortSignal): Promise<void>;
    /** A verified target can release other, disjoint calls. This never grants authorization. */
    observe(target: string): void;
    /** This call is waiting for its own observed creation slot to settle. */
    waitingForCreation(): void;
    /** The physical slot that allowed other calls to pass, never a permission decision. */
    readonly releasedTarget?: string;
    readonly targets: { wait(signal?: AbortSignal): Promise<void> };
  };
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
function independentManualApproval(decision: PermissionDecision) {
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

// Classify the complete, trusted AND tree. A single valid leaf is never
// sufficient and an observed native slot is not a grant.
function nativeFileCapabilities(decision: PermissionDecision, id: string, version: string) {
  const read = id === 'files.read' && version === '5';
  if (
    !decision.snapshot ||
    !(read || (id === 'files.write' && version === '3') || (id === 'files.edit' && version === '2'))
  )
    return;
  try {
    const capabilities = [];
    for (const leaf of dispatchScopeLeaves(decision.snapshot, 'invalid_file_target_proof')) {
      const c = leaf.data.capability;
      if (
        leaf.namespace !== 'builtin.permissions' ||
        leaf.data.workspaceTrust !== true ||
        typeof leaf.data.mode !== 'string' ||
        !['accept_edits', 'auto', 'full'].includes(leaf.data.mode) ||
        !c ||
        typeof c !== 'object' ||
        Array.isArray(c) ||
        c.kind !== 'tool' ||
        c.definitionId !== id ||
        c.definitionVersion !== version ||
        c.hardAllowed !== true ||
        !Array.isArray(c.effects) ||
        typeof c.revision !== 'string'
      )
        return;
      const workspace = c.revision === `builtin.files:1:${version}`;
      if (read) {
        if (
          !(workspace
            ? c.safeRead === true && c.effects.length === 1 && c.effects[0] === 'read'
            : c.safeRead === false &&
              c.effects.length === 2 &&
              c.effects[0] === 'read' &&
              c.effects[1] === 'external' &&
              /^external-read:1:[a-f0-9]{64}(?::prepared:[0-9a-f-]{36})?$/.test(c.revision))
        )
          return;
      } else if (
        c.effects.length !== 1 ||
        !(workspace
          ? c.effects[0] === 'workspace_write' &&
            (c.autoReview === 'none' || (leaf.data.mode === 'full' && c.autoReview === undefined))
          : c.effects[0] === 'external' && /^full-file:1:[a-f0-9]{64}$/.test(c.revision))
      )
        return;
      const observed = nativeFileObservations.get(c);
      capabilities.push({
        revision: c.revision,
        nativeFileTarget: observed?.stamp,
        nativeImmediateParent: workspace
          ? observed?.nativeImmediateParent
          : c.nativeImmediateParent,
        nativeCreationProbe: workspace ? observed?.nativeCreationProbe : c.nativeCreationProbe,
      });
    }
    return capabilities.length ? capabilities : undefined;
  } catch {
    return;
  }
}

function creationSlot(probe: unknown) {
  if (
    !probe ||
    typeof probe !== 'object' ||
    !('path' in probe) ||
    typeof probe.path !== 'string' ||
    !probe.path ||
    !('parent' in probe) ||
    !probe.parent ||
    typeof probe.parent !== 'object'
  )
    return;
  const parent = probe.parent;
  if (
    !('device' in parent) ||
    typeof parent.device !== 'string' ||
    !/^[0-9]+$/.test(parent.device) ||
    !('inode' in parent) ||
    typeof parent.inode !== 'string' ||
    !/^[1-9][0-9]*$/.test(parent.inode)
  )
    return;
  return { path: probe.path, device: parent.device, inode: parent.inode };
}

/** A private scheduling observation. Compare again after approval and at final admission. */
export function nativeFileTarget(decision: PermissionDecision, id: string, version: string) {
  if (
    decision.shellRisk ||
    decision.check ||
    (decision.actionRisk && decision.actionRisk.domain !== 'files')
  )
    return;
  const capabilities = nativeFileCapabilities(decision, id, version);
  if (!capabilities) return;
  let target: string | undefined;
  for (const c of capabilities) {
    if (typeof c.nativeFileTarget !== 'string' || !/^[a-f0-9]{64}$/.test(c.nativeFileTarget))
      return;
    const slot = creationSlot(c.nativeCreationProbe);
    if (id === 'files.read') {
      if (c.nativeImmediateParent !== undefined || c.nativeCreationProbe !== undefined) return;
    } else if (c.nativeImmediateParent === true) {
      if (c.nativeCreationProbe !== undefined) return;
    } else if (c.nativeImmediateParent !== undefined || id !== 'files.write' || !slot) return;
    const next = JSON.stringify([c.revision, c.nativeFileTarget, slot]);
    if (target && target !== next) return;
    target = next;
  }
  return target;
}

// Preparation and authorization use the same ordering proof. A direct allow
// can have an exact native target even when it has no pending review.
// This releases no target and never substitutes for final authorization.
export function fileAdmission(
  decision: PermissionDecision,
  id: string,
  version: string,
  bound = false,
  confirming = false,
) {
  const manual = independentManualApproval(decision);
  const reviewable = !!decision.actionRisk || manual;
  const target =
    !confirming && (decision.allowed || reviewable)
      ? nativeFileTarget(decision, id, version)
      : undefined;
  return { manual, target, ready: !!target || (!bound && reviewable) };
}

export function acceptedNativeFileTarget(
  decision: AcceptedAuthorization,
  id: string,
  version: string,
) {
  return decision.allowed && !decision.executionConfirmation
    ? nativeFileTarget(decision, id, version)
    : undefined;
}

// Each trusted native leaf may observe a different first missing slot when
// an earlier creator finishes during the permission intersection. These are
// scheduling facts only: wait on matching prior creators and refresh the
// complete policy, never use one leaf to authorize another.
export function nativeCreationProbes(decision: PermissionDecision, id: string, version: string) {
  if (id !== 'files.write') return [];
  const capabilities = nativeFileCapabilities(decision, id, version);
  if (!capabilities) return [];
  const paths = new Set<string>();
  for (const c of capabilities) {
    const slot = creationSlot(c.nativeCreationProbe);
    if (!c.nativeImmediateParent && slot) paths.add(slot.path);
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
    reads.some(
      (r) =>
        r.kind === 'permission.mode' &&
        r.scope.startsWith('session:') &&
        (r.revision !== '0' ||
          reads.some((control) => control.kind === 'permission.mode' && control.scope === 'user')),
    ) &&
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
  slots?: ReadonlyMap<string, string>,
) {
  const releases: (() => void)[] = [];
  let previous = Promise.resolve();
  let slotFence: Promise<void> | undefined;
  const slotTails = new Map<string, Promise<void>>();
  const admissions = new Map<string, ToolDispatchAdmission>();
  const completions = new Map<string, () => void>();
  let segment: { tail: Promise<void> } | undefined;
  let targets: { tail: Promise<void> } | undefined;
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
    const slot = slots?.get(id);
    const isolated = file || slot !== undefined || observations?.has(id) === true;
    if (!isolated) group++;
    const currentGroup = group;
    reviewFence = file ? (reviewFence ?? before) : undefined;
    const reviewReady = reviewFence
      ? Promise.all([reviewFence, files?.get(id)]).then(() => {})
      : undefined;
    // Unknown targets cannot be overtaken until completion. Join this queue
    // only when path dependencies are ready, so a blocked alias does not hold
    // up an unrelated file. Non-file calls keep their original fence.
    const observed = reviewReady ? Promise.withResolvers<void>() : undefined;
    let releasedTarget: string | undefined;
    let known: Promise<void> | undefined;
    if (observed && reviewReady) {
      targets ??= { tail: reviewFence! };
      const group = targets;
      const beforeReady = group.tail;
      const register = () => {
        const prior = group.tail;
        group.tail = Promise.all([prior, observed.promise]).then(() => {});
        return prior;
      };
      const ready = files?.get(id);
      known = ready
        ? ready.then(() =>
            Promise.race([Promise.all([before, beforeReady]).then(() => {}), register()]),
          )
        : register();
      completions.set(id, observed.resolve);
      releases.push(observed.resolve);
    } else targets = undefined;
    const { promise: admitted, resolve: release } = Promise.withResolvers<void>();
    let predecessor: Promise<void>;
    if (slot === undefined) slotFence = undefined;
    if (slot !== undefined) {
      // Only the host can identify a resource before authorization. Distinct
      // keys share the entry fence, repeated keys wait for the prior result.
      // The next unclassified action still waits for all earlier admissions.
      segment = undefined;
      slotFence ??= before;
      const prior = slotTails.get(slot);
      predecessor = prior ? Promise.all([slotFence, prior]).then(() => {}) : slotFence;
      const completed = Promise.withResolvers<void>();
      slotTails.set(slot, completed.promise);
      completions.set(id, completed.resolve);
      releases.push(completed.resolve);
      previous = Promise.all([before, admitted]).then(() => {});
    } else if (files?.has(id) && !reads?.has(id)) {
      // Only ready calls join the ordinary admission queue. A proven native
      // target has its own earlier-target barrier above.
      segment ??= { tail: previous };
      const queue = segment;
      const enqueue = () => {
        const prior = queue.tail;
        queue.tail = prior.then(() => admitted);
        return prior;
      };
      const ready = files.get(id);
      // A delayed call must never acquire a new dependency on an interactive
      // call *later* in model order merely because the latter was ready first.
      predecessor = ready ? ready.then(() => Promise.race([before, enqueue()])) : enqueue();
      previous = Promise.all([previous, admitted]).then(() => {});
    } else {
      segment = undefined;
      predecessor = previous;
      previous = predecessor.then(() => admitted);
    }
    const parallel = reads?.has(id) ? Promise.withResolvers<void>() : undefined;
    const priorRead = readTail ?? before;
    // A connection owns its server slot. Only a verified independent read may
    // skip that slot, and it must still observe earlier read dependencies.
    readTail = parallel
      ? Promise.all([priorRead, parallel.promise]).then(() => {})
      : slot !== undefined
        ? priorRead
        : undefined;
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
      ...(reviewReady && observed && known
        ? {
            review: {
              wait: (attempt) => wait(reviewReady, attempt),
              observe(value) {
                releasedTarget ??= value;
                observed.resolve();
              },
              waitingForCreation: observed.resolve,
              get releasedTarget() {
                return releasedTarget;
              },
              targets: { wait: (attempt) => wait(known, attempt) },
            },
          }
        : {}),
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
    complete: (id: string) => completions.get(id)?.(),
    settled: (id: string, result: ToolResult, dispatched?: boolean, exact?: true) => {
      if (dispatched === true) admissions.get(id)?.dispatched();
      else if (dispatched === false)
        admissions.get(id)?.settled(result, undefined, dispatched, exact);
      else cancel(new AgentError('tool_dispatch_not_admitted'));
    },
    finish() {
      admissions.clear();
      completions.clear();
      for (const release of releases) release();
      releases.length = 0;
    },
  };
}
