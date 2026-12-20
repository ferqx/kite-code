import type { PermissionDecision, ToolResult } from '../extensions';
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
  wait(): Promise<void>;
  read?: { wait(): Promise<void>; authorized(): void; readonly revision: number };
  dispatched(): void;
  settled(result?: ToolResult, error?: unknown, dispatched?: boolean): void;
}
// Classification only. Permission comes from the complete gate decision, never a leaf.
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
) {
  const releases: (() => void)[] = [];
  let previous = Promise.resolve();
  const admissions = new Map<string, ToolDispatchAdmission>();
  let segment: { tail: Promise<void> } | undefined;
  let readTail: Promise<void> | undefined;
  let revision = 0;
  for (const id of callIds) {
    const before = previous;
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
    const wait = async (barrier: Promise<void>) => {
      if (signal.aborted) throw new ToolDispatchCancelledError(signal.reason);
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          signal.removeEventListener('abort', abort);
          reject(new ToolDispatchCancelledError(signal.reason));
        };
        signal.addEventListener('abort', abort, { once: true });
        barrier.then(() => {
          signal.removeEventListener('abort', abort);
          resolve();
        });
        if (signal.aborted) abort();
      });
      if (signal.aborted) throw new ToolDispatchCancelledError(signal.reason);
    };
    admissions.set(id, {
      wait: () => wait(predecessor),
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
      settled(result, error, dispatched) {
        if (released) return;
        const retired =
          dispatched === false &&
          result?.outcome === 'cancelled' &&
          ['superseded_by_user_input', 'cancelled_before_dispatch'].includes(result.content);
        if (!error && !signal.aborted && (retired || result?.outcome === 'failed')) {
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
    settled: (id: string, result: ToolResult, dispatched?: boolean) => {
      if (dispatched === true) admissions.get(id)?.dispatched();
      else if (dispatched === false) admissions.get(id)?.settled(result, undefined, dispatched);
      else cancel(new AgentError('tool_dispatch_not_admitted'));
    },
    finish() {
      admissions.clear();
      for (const release of releases) release();
      releases.length = 0;
    },
  };
}
