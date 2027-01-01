import { BroadcastChannel, type MessagePort } from 'node:worker_threads';
import { workerChannel as parent } from '../../platform/process/worker-channel';
import type { ProfileAccess } from '../../platform/profile';
import { assertSelectedSqliteEngine, type SqliteEngineSelection } from '../../sqlite-engine';
import {
  ArtifactVerificationPending,
  disposeArtifactVerification,
} from '../sqlite/artifact-operations';
import { openDatabase } from '../sqlite/connection';
import { SqliteOperations } from '../sqlite/operations';
import {
  blockedOwnerAction,
  closeAbandonedOwnerTitles,
  hasPendingOwnerCommands,
  hasUnsettledOwnerGroup,
  independentOwnerInput,
  pendingOutputCollectionCommand,
} from '../sqlite/owner-dispatch';
import { readRecoveryHistory, readStoppedModelHistory } from '../sqlite/recovery-history';
import { getRecoveryReceipt } from '../sqlite/recovery-operations';
import { inspectSessionReconciliation } from '../sqlite/session-reconciliation';
import { UnstartedSqliteWrite } from '../sqlite/write-lock';
import { isStorageTransactionUnconfirmed, markStorageRequestSettled } from '../transaction-state';
import { AgentError, type OwnerRef } from '../types';
import { deserializeStorageError, type StorageWorkerError, serializeStorageError } from './error';
import { storeEventNotificationName } from './event-notification';
import type { WorkerRequest } from './protocol';
import { WorkerQueue } from './queue';
import type { DbTiming } from './timing';

function serve(port?: MessagePort) {
  let disconnected = false;
  function releaseReader() {
    operations?.releaseStatements();
    operations?.db.close(true);
    operations = undefined;
  }
  // A terminated event host cannot send a final close. Finish any native callback
  // before releasing this lane, without affecting the other connections.
  port?.once('close', () => {
    disconnected = true;
    if (!scheduled) releaseReader();
  });
  const workerChannel = port
    ? {
        postMessage(message: unknown) {
          port.postMessage(message);
        },
        receive(receive: (event: MessageEvent<WorkerRequest>) => void) {
          port.on('message', (request) => {
            if (request.detach) {
              // Even failed opens must release a partially initialized connection before ACK.
              if (scheduled || queue.size) throw Error('sqlite_reader_still_active');
              releaseReader();
              port.postMessage({ detached: true });
              port.close();
              return;
            }
            receive(new MessageEvent('message', { data: request }));
          });
        },
      }
    : {
        postMessage: parent.postMessage,
        receive(receive: (event: MessageEvent<WorkerRequest>) => void) {
          parent.receive<WorkerRequest | { reader: MessagePort }>((event) => {
            if ('reader' in event.data) serve(event.data.reader);
            else receive(event as MessageEvent<WorkerRequest>);
          });
        },
      };
  let operations: SqliteOperations | undefined;
  let notifications: BroadcastChannel | undefined;
  const queue = new WorkerQueue();
  let scheduled = false;
  const arrivals = new Map<number, number>();
  const modelLanes = new Map<string, MessagePort>();
  const modelAcks = new Map<number, (error?: StorageWorkerError) => void>();
  let modelRequestId = 0;
  let idleCache: ReturnType<typeof setTimeout> | undefined;
  function trimIdleCache() {
    idleCache = undefined;
    if (!operations || scheduled || disconnected || modelLanes.size) return;
    try {
      if (!operations.db.inTransaction) operations.db.run('PRAGMA shrink_memory');
    } catch {
      // Best effort only. Never alter an ACK or retry a transaction for cache maintenance.
    }
  }
  async function pump() {
    const request = queue.next();
    if (request) await execute(request);
    if (disconnected) {
      releaseReader();
      return;
    }
    scheduled = queue.size > 0;
    if (scheduled) {
      if (request) setImmediate(pump);
      else setTimeout(pump, 25);
    } else if (
      operations &&
      !operations.readonly &&
      process.platform === 'win32' &&
      process.versions.electron &&
      !process.versions.bun
    ) {
      if (idleCache) idleCache.refresh();
      else {
        idleCache = setTimeout(trimIdleCache, 60_000);
        idleCache.unref();
      }
    } else clearTimeout(idleCache);
  }
  function enqueue(request: WorkerRequest) {
    queue.push(request);
    arrivals.set(request.id, performance.now());
    if (!scheduled) {
      scheduled = true;
      setImmediate(pump);
    }
  }
  workerChannel.receive((event: MessageEvent<WorkerRequest>) => {
    try {
      enqueue(event.data);
    } catch (error) {
      workerChannel.postMessage({
        id: event.data.id,
        error: {
          code: 'storage_queue_full',
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  });

  function openModelLane(
    input: Extract<WorkerRequest, { method: 'openModelPartialLane' }>['args'],
  ) {
    const [lane, port] = input;
    const db = operations!;
    if (db.readonly || modelLanes.has(lane.executionId) || modelLanes.size >= 32) {
      port.close();
      throw new AgentError('model_stream_lane_unavailable');
    }
    db.identity(lane.expectedStoreId);
    db.owner(lane.owner, lane.sessionId);
    modelLanes.set(lane.executionId, port);
    port.once('close', () => modelLanes.delete(lane.executionId));
    let awaiting = false;
    port.on(
      'message',
      (frame: {
        content: string;
        reasoning: string;
        firstOutput?: 'content' | 'reasoning' | 'tool_calls';
      }) => {
        if (
          awaiting ||
          typeof frame?.content !== 'string' ||
          typeof frame.reasoning !== 'string' ||
          Buffer.byteLength(frame.content) + Buffer.byteLength(frame.reasoning) > 64 * 1024 ||
          (frame.firstOutput !== undefined &&
            !['content', 'reasoning', 'tool_calls'].includes(frame.firstOutput))
        ) {
          port.close();
          return;
        }
        const id = --modelRequestId;
        awaiting = true;
        const acknowledge = (error?: StorageWorkerError) => {
          modelAcks.delete(id);
          awaiting = false;
          port.postMessage(error ? { error } : {});
        };
        modelAcks.set(id, acknowledge);
        try {
          enqueue({
            id,
            method: 'persistModelPartial',
            args: [
              {
                owner: lane.owner,
                expectedStoreId: lane.expectedStoreId,
                executionId: lane.executionId,
                admittedLane: { sessionId: lane.sessionId, runId: lane.runId },
                content: frame.content,
                reasoning: frame.reasoning,
                firstOutput: frame.firstOutput,
              },
            ],
          });
        } catch (error) {
          acknowledge(serializeStorageError(error));
        }
      },
    );
  }
  async function execute(request: WorkerRequest) {
    const { id, method, args } = request;
    const cancelled = () => request.cancelled && Atomics.load(request.cancelled, 0) !== 0;
    const arrived = arrivals.get(id) ?? performance.now();
    const began = performance.now();
    const tracked = operations;
    const failure = serializeStorageError;
    let closeFinalizationAttempted = false;
    const post = (
      message: {
        id: number;
        result?: unknown;
        error?: StorageWorkerError;
      },
      finalized = closeFinalizationAttempted,
    ): void => {
      try {
        if (tracked) disposeArtifactVerification(tracked, id);
      } catch (error) {
        message = {
          id,
          error: failure(
            message.error
              ? new AggregateError(
                  [deserializeStorageError(message.error), error],
                  'Artifact verification and reader cleanup failed.',
                  { cause: deserializeStorageError(message.error) },
                )
              : error,
          ),
        };
      }
      if (!finalized) {
        try {
          (operations ?? tracked)?.releaseStatements();
        } catch (error) {
          // Cleanup failure is a real failed ACK, even when the business transaction
          // committed. Never finalize a second time here or retry that transaction.
          message = {
            id,
            error: failure(
              message.error
                ? new AggregateError(
                    [deserializeStorageError(message.error), error],
                    'Database operation and statement cleanup failed.',
                    { cause: deserializeStorageError(message.error) },
                  )
                : error,
            ),
          };
        }
      }
      if (method !== 'close') {
        try {
          (operations ?? tracked)?.assertRequestSettled(
            message.error ? deserializeStorageError(message.error) : undefined,
          );
        } catch (error) {
          if (!message.error) message = { id, error: failure(error) };
        }
      }
      arrivals.delete(id);
      const timing: DbTiming = {
        operation: method,
        requestId: id,
        queueWaitMs: began - arrived,
        ...(method === 'open' ? {} : (tracked?.getTiming() ?? {})),
        totalMs: performance.now() - arrived,
        outcome: message.error ? 'failed' : 'succeeded',
      };
      const direct = modelAcks.get(id);
      if (direct) direct(message.error);
      else workerChannel.postMessage({ ...message, timing });
      if (!message.error && tracked?.eventWritten && timing.commitMs !== undefined) {
        try {
          notifications?.postMessage(tracked.pendingChanges ?? null);
        } catch {
          /* Readers also poll the committed watermark. */
        } finally {
          tracked.pendingChanges = undefined;
        }
      }
    };
    try {
      if (method === 'close') tracked?.resetTiming();
      else tracked?.beginRequest(id);
      if (cancelled()) throw new AgentError('storage_read_cancelled');
      if (method === 'open') {
        const input = args[0] as {
          access: ProfileAccess;
          readOnly: boolean;
          checkChildren?: true;
          engine: SqliteEngineSelection | null;
          compactApprovalInputHistory?: true;
          compactDesktopHistory?: true;
          leanHistory?: true;
        };
        if (port && !input.readOnly) throw new AgentError('read_only');
        if (input.engine === undefined) throw new AgentError('sqlite_engine_selection_invalid');
        if (input.engine) assertSelectedSqliteEngine(input.engine);
        operations = new SqliteOperations(
          openDatabase(input.access, input.readOnly, input.engine),
          input.readOnly,
          input.compactApprovalInputHistory === true,
          input.compactDesktopHistory === true,
          input.leanHistory === true,
        );
        // Live requests yield between short native waits. Startup retains its own
        // bounded format/initialization checks before any request is admitted.
        if (!input.readOnly) operations.db.run('PRAGMA busy_timeout=25');
        const metadata = operations.metadata();
        if (
          !input.readOnly &&
          (input.compactDesktopHistory || (process.platform === 'win32' && !process.versions.bun))
        ) {
          notifications = new BroadcastChannel(storeEventNotificationName(metadata.storeId));
          operations.publishChanges = input.compactDesktopHistory === true;
          notifications.unref();
        }
        // Private opening hint for the desktop main reader only. Do not expose session
        // identities or change public Store metadata. An unavailable hint is a cold read.
        let hasChildren = false;
        if (input.readOnly && input.checkChildren) {
          try {
            hasChildren = !!operations.row(
              'SELECT 1 FROM session WHERE parent_id IS NOT NULL AND delete_requested=0 AND deleted_at IS NULL LIMIT 1',
            );
          } catch {
            // Readiness and retry still belong to the normal read path.
          }
        }
        post({ id, result: hasChildren ? { ...metadata, hasChildren } : metadata });
        return;
      }
      if (!operations) throw new AgentError('store_not_open');
      let result: unknown;
      if (method === 'close') {
        // Release outstanding prepared statements and the SQLite handle before close ACK.
        // close(false) can leave a zombie connection until Worker garbage collection.
        closeFinalizationAttempted = true;
        for (const port of modelLanes.values()) port.close();
        modelLanes.clear();
        notifications?.close();
        notifications = undefined;
        operations.releaseStatements();
        operations.db.close(true);
        operations = undefined;
        result = null;
      } else if (method === 'openModelPartialLane') result = openModelLane(args);
      else if (method === 'getRecoveryReceipt') result = getRecoveryReceipt(operations, args[0]);
      else if (method === 'inspectSessionReconciliation')
        result = inspectSessionReconciliation(operations, args[0]);
      else if (method === 'readRecoveryHistory' || method === 'readRecoveryToolHistory') {
        const history = readRecoveryHistory(operations, args[0]);
        result = method === 'readRecoveryHistory' ? history : history.histories;
      } else if (method === 'readStoppedModelHistory')
        result = readStoppedModelHistory(operations, args[0]);
      else if (method === 'acquireSessionOwner')
        result = operations.tx(() => {
          const sessionId = String(args[0]);
          const instanceId = String(args[1]);
          const session = operations!.row('SELECT * FROM session WHERE id=?', sessionId);
          if (!session || session.delete_requested) throw new AgentError('session_not_found');
          if (session.parent_id !== null) throw new AgentError('group_root_required');
          closeAbandonedOwnerTitles(operations!, sessionId);
          const storeId = operations!.metadata().storeId;
          const ownerInput =
            args[2] === undefined
              ? undefined
              : operations!.row(
                  `SELECT c.id FROM command c WHERE c.id=? AND c.session_id=? AND c.origin_store_id=?
                 AND c.status='accepted' AND ${independentOwnerInput}`,
                  String(args[2]),
                  sessionId,
                  storeId,
                );
          const candidate =
            !ownerInput && args[2] !== undefined
              ? operations!.row(
                  `SELECT c.* FROM command c JOIN session source ON source.id=c.session_id
                 WHERE c.id=? AND source.root_id=? AND source.delete_requested=0
                   AND c.origin_store_id=? AND c.kind='extension.invoke'`,
                  String(args[2]),
                  sessionId,
                  storeId,
                )
              : undefined;
          const archive = candidate && pendingOutputCollectionCommand(operations!, candidate);
          // Settled public rows do not retire the private history-pairing boundary.
          // Ordinary dispatch must wait for explicit resume or proven new-work closure.
          if (
            operations!.row(
              'SELECT root_session_id FROM session_reconciliation WHERE root_session_id=?',
              sessionId,
            ) ||
            hasUnsettledOwnerGroup(
              operations!,
              sessionId,
              storeId,
              ownerInput || archive ? 'live' : 'all',
            )
          )
            throw new AgentError('recovery_required');
          if (BigInt(session.owner_generation!) >= 9223372036854775807n)
            throw new AgentError('sequence_exhausted');
          operations!.run(
            'UPDATE session SET owner_generation=owner_generation+1,owner_instance=? WHERE id=?',
            instanceId,
            sessionId,
          );
          const updated = operations!.row(
            'SELECT owner_generation FROM session WHERE id=?',
            sessionId,
          )!;
          return { sessionId, instanceId, generation: String(updated.owner_generation) };
        });
      else if (method === 'inspectOwnerDispatch')
        result = operations.tx(() => {
          const input = args[0] as Parameters<import('../port').Store['inspectOwnerDispatch']>[0];
          operations!.identity(input.expectedStoreId);
          operations!.owner(input.owner, input.sessionId);
          const root = input.owner.sessionId;
          const hasUnsettledWork = hasUnsettledOwnerGroup(
            operations!,
            root,
            input.expectedStoreId,
            'live',
          );
          const hasPendingCommands = hasPendingOwnerCommands(
            operations!,
            root,
            input.expectedStoreId,
            input.sessionId,
          );
          // A detached Job is not the ordinary Action's primary receipt Execution.
          // Only actual current-owner identity can establish this submission boundary.
          const hasUncommittedAction = !!operations!.row(
            `SELECT e.id FROM command c JOIN execution e
          ON e.id=json_extract(c.receipt_json,'$.executionId')
          WHERE c.session_id=? AND c.kind='extension.invoke' AND c.status='applied'
          AND c.origin_store_id=? AND e.origin_store_id=c.origin_store_id
          AND e.origin_command_id=c.id AND e.session_id=c.session_id
          AND e.root_session_id=? AND e.owner_generation=?
          AND e.root_work_command_id=c.root_work_command_id AND e.root_work_seq=c.root_work_seq
          AND e.kind='job' AND e.run_id IS NULL AND e.state IN('planned','dispatching','running')
          AND json_extract(c.request_json,'$.kind')=c.kind
          AND e.adapter_id=json_extract(c.request_json,'$.extensionId') || '/' || json_extract(c.request_json,'$.actionId')
          AND e.definition_version=json_extract(c.request_json,'$.definitionVersion') LIMIT 1`,
            input.sessionId,
            input.expectedStoreId,
            root,
            input.owner.generation,
          );
          const action =
            input.actionCommandId &&
            operations!.row(
              'SELECT * FROM command WHERE id=? AND session_id=? AND origin_store_id=?',
              input.actionCommandId,
              input.sessionId,
              input.expectedStoreId,
            );
          const actionBlocked = !!action && blockedOwnerAction(operations!, action);
          return { hasPendingCommands, hasUnsettledWork, hasUncommittedAction, actionBlocked };
        });
      else if (method === 'releaseSessionOwner')
        result = operations.tx(() => {
          const owner = args[0] as OwnerRef;
          operations!.owner(owner);
          const storeId = operations!.metadata().storeId;
          if (
            hasUnsettledOwnerGroup(operations!, owner.sessionId, storeId, 'live') ||
            hasPendingOwnerCommands(
              operations!,
              owner.sessionId,
              storeId,
              undefined,
              args[1] === true,
            )
          )
            return false;
          operations!.run('UPDATE session SET owner_instance=NULL WHERE id=?', owner.sessionId);
          return true;
        });
      else if (port) {
        operations.cancelled = cancelled;
        try {
          result = await operations.call(method, args);
        } finally {
          operations.cancelled = undefined;
        }
      } else result = operations.call(method, args);
      if (method !== 'close') operations?.assertRequestSettled();
      if (cancelled()) throw new AgentError('storage_read_cancelled');
      post({ id, result });
    } catch (error) {
      if (error instanceof ArtifactVerificationPending) {
        try {
          operations!.releaseStatements();
          operations!.assertRequestSettled();
        } catch (cleanup) {
          post({ id, error: failure(cleanup) }, true);
          return;
        }
        queue.deferArtifactVerification(request);
        return;
      }
      if (error instanceof UnstartedSqliteWrite) {
        // No callback, SQL commit, adapter or external effect has run. Keep the exact
        // request ID and admission slot; other queue categories may continue observing.
        try {
          operations!.releaseStatements();
        } catch (cleanup) {
          post({ id, error: failure(cleanup) }, true);
          return;
        }
        queue.deferUnstartedWrite(request);
        return;
      }
      let rejected = error;
      if (method !== 'close') {
        try {
          (operations ?? tracked)?.assertRequestSettled(error);
        } catch (unsettled) {
          rejected = unsettled;
        }
      }
      // Exact title publication and child terminal settlement consume this lifetime evidence.
      // Unstarted writes above retain their original request and never reach this branch.
      if (
        (method === 'publishAutomaticSessionTitle' || method === 'finishExecution') &&
        rejected !== null &&
        typeof rejected === 'object' &&
        !isStorageTransactionUnconfirmed(rejected)
      )
        markStorageRequestSettled(rejected);
      post({ id, error: failure(rejected) });
    }
  }
}
serve();
