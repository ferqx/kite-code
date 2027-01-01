import { randomUUID } from 'node:crypto';
import { canonicalJson } from '../../../json';
import { recordedTokenUsage } from '../../../token-usage';
import { assertFileEditBatchMember, fileEditBatchSeal } from '../../file-edit-batch';
import type { AcceptCommandInput, Store } from '../../port';
import type { ChangeEvent } from '../../types';
import {
  AgentError,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type MessageRecord,
  type OwnerRef,
  type RequirementEvaluation,
  type RequirementRef,
  type RunRecord,
  type SessionRecord,
  type SessionStateExecution,
} from '../../types';
import { markStorageTransactionUnconfirmed } from '../../worker/error';
import { acceptedAgentReportPositionSql } from '../agent-result-display';
import {
  closeOutstandingAsyncQuestions,
  hasOutstandingAsyncQuestion,
  questionDeliveryKind,
} from '../async-questions';
import { executionAuthorizationObservation } from '../authorization-review';
import { recordStoppedTools, userStopCommand } from '../cancel-operations';
import { registerChildBatchSummary } from '../child-batch-summary';
import { verifyFirstActivation } from '../child-first-activation';
import { compressionDisplay } from '../compression-display';
import { validateMessageEdit } from '../context-selection-operations';
import { bindDesktopShell } from '../desktop-shell';
import type { Database, Statement } from '../driver';
import { restoreChildFields } from '../history-bodies';
import { admitInputFiles } from '../input-file-imports';
import {
  assertFirstInputAdmission,
  assertInputBoundary,
  validateInputAdmission,
} from '../input-operations';
import { retireCancelledJobApprovals } from '../interaction-operations';
import { childReportCarrier } from '../job-report-operations';
import {
  markRolledBackModelStep,
  modelStepTools,
  uncommittedModelStep,
} from '../model-step-rollback';
import {
  canCommitFinalFiles,
  outputCollectionWorkSequence,
  registerFinalFiles,
} from '../output-collection';
import { OutputFileIndex } from '../output-file-index';
import type { ReadPlan } from '../read-plan';
import { closeReconciledHistory } from '../reconciliation-admission';
import { RecoveryAudit } from '../recovery-audit';
import { matchesStoppedModelProof, stoppedModelHistory } from '../recovery-history';
import { commandText, restoreRequests } from '../request-bodies';
import { assertRequirementReadSet } from '../requirement-read-set';
import { leanChangePayload, notificationPayload, sessionLogEnvelope } from '../session-logs';
import { encodeTrajectoryFact } from '../trajectory-evidence';
import { recordTrajectoryFact, type VerificationTrajectoryFact } from '../trajectory-facts';
import { recordPendingTurnContext, saveTurnContext } from '../turn-context-estimates';
import { sessionHistoryCollectedAt, workspaceRemoval } from '../workspace-removal';
import { UnstartedSqliteWrite } from '../write-lock';
import { hash, parse, type Row } from './contracts';
import * as dispatchOps from './dispatch';
import { metadataFromRow, metadataSql } from './event-page';

// Count actual and potentially sent model attempts. Only a terminal, proven
// local non-dispatch with an absent usage receipt is outside provider accounting.
// A contradictory dispatched flag, any reported usage, or an unknown outcome
// remains in scope (and missing receipt counters remain honest).
const providerUsageRows = `session_id=? AND origin_store_id=? AND kind='model'
  AND state IN ('succeeded','failed','cancelled','outcome_unknown')
  AND CASE WHEN state IN ('failed','cancelled') AND dispatched=0 AND json_valid(result_json)
    THEN NOT (
      json_type(result_json,'$.dispatchCommitted') IS 'false'
      AND (json_type(result_json,'$.usage') IS NULL OR json_type(result_json,'$.usage')='null')
    )
    ELSE 1 END`;

export class SqliteOperations {
  cancelled?: () => boolean | undefined;
  *batch(...args: Parameters<SqliteOperations['rows']>): ReadPlan<Row[]> {
    if (!this.cancelled) return this.rows(...args);
    return yield this.nativeRows(args, this.cancelled);
  }
  *scan(
    visit: (row: Row) => boolean,
    ...args: Parameters<SqliteOperations['rows']>
  ): ReadPlan<void> {
    if (this.cancelled) {
      yield this.nativeRows(args, this.cancelled, visit);
      return;
    }
    const [sql, ...bindings] = args;
    const query = this.db.prepare<Row, typeof bindings>(sql);
    (query as typeof query & { safeIntegers(value: boolean): typeof query }).safeIntegers(true);
    try {
      for (const row of query.iterate(...bindings)) if (!visit(row)) break;
    } finally {
      query.finalize();
    }
  }
  private async nativeRows(
    [sql, ...args]: Parameters<SqliteOperations['rows']>,
    cancelled: () => boolean | undefined,
    visit?: (row: Row) => boolean,
  ) {
    const statement = this.db.prepare(sql) as unknown as ReturnType<
      import('../node-database').NativeSqliteDatabase['prepare']
    >;
    const start = performance.now();
    const rows: Row[] = [];
    try {
      await statement.safeIntegers().readAsync(
        args,
        () => {
          if (cancelled()) throw new AgentError('storage_read_cancelled');
        },
        (row) => {
          if (visit) return visit(row as Row);
          rows.push(row as Row);
          return true;
        },
      );
    } finally {
      this.sqlDurationMs += performance.now() - start;
    }
    return this.restoreRows(rows);
  }
  requestId: number | undefined;
  readonly db: Database;
  readonly readonly: boolean;
  readonly statements = new Set<Statement>();
  private readonly requestQueries = new Map<
    string,
    Statement<Row, (string | number | bigint | null)[]>
  >();
  readonly recoveryAudit: RecoveryAudit;
  readonly outputFileIndex: OutputFileIndex;
  readonly recordedEvents = 'recorded_event';
  readonly compactApprovalInputHistory: boolean;
  readonly compactDesktopHistory: boolean;
  readonly leanHistory: boolean;
  constructor(
    db: Database,
    readOnly: boolean,
    compactApprovalInputHistory = false,
    compactDesktopHistory = false,
    leanHistory = false,
  ) {
    this.db = this.timedDatabase(db);
    this.readonly = readOnly;
    this.compactDesktopHistory = compactDesktopHistory;
    this.leanHistory = leanHistory;
    this.compactApprovalInputHistory = compactApprovalInputHistory || compactDesktopHistory;
    this.recoveryAudit = new RecoveryAudit(this);
    this.outputFileIndex = new OutputFileIndex(this);
    if (!readOnly) this.tx(() => retireCancelledJobApprovals(this));
    this.outputFileIndex.initialize();
  }
  sqlDurationMs = 0;
  commitMs: number | undefined;
  eventWritten = false;
  // A request-local handoff, never replayed after an error or savepoint rollback.
  publishChanges = false;
  pendingChanges:
    | { storeId: string; replayFloor: string; events: ChangeEvent[] }
    | null
    | undefined;
  mayWaitForWriter = false;
  transactionFailure: Error | undefined;
  assertAvailable(): void {
    if (this.transactionFailure) throw this.transactionFailure;
  }
  /** No result may cross the Worker boundary while an operation still owns a transaction. */
  assertRequestSettled(error?: unknown): void {
    if (this.transactionFailure) throw this.transactionFailure;
    if (this.db.inTransaction) {
      const unfinished = new AgentError('storage_transaction_unconfirmed');
      this.transactionFailure =
        error === undefined
          ? unfinished
          : Object.assign(
              new AggregateError(
                [error, unfinished],
                `storage_transaction_unconfirmed: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
              ),
              { code: 'storage_transaction_unconfirmed' },
            );
      markStorageTransactionUnconfirmed(this.transactionFailure);
      throw this.transactionFailure;
    }
  }
  rollback(error: unknown): never {
    this.outputFileIndex.discard();
    try {
      this.db.run('ROLLBACK');
    } catch (cleanup) {
      const failure = Object.assign(
        new AggregateError(
          [error, cleanup],
          `${this.db.inTransaction ? 'storage_transaction_unconfirmed' : 'storage_rollback_failed'}: SQLite transaction failed: ${error instanceof Error ? error.message : String(error)}; rollback failed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`,
          { cause: error },
        ),
        {
          code: this.db.inTransaction
            ? 'storage_transaction_unconfirmed'
            : 'storage_rollback_failed',
        },
      );
      if (this.db.inTransaction)
        this.transactionFailure = markStorageTransactionUnconfirmed(failure);
      throw failure;
    }
    this.assertRequestSettled(error);
    throw error;
  }
  beginRequest(requestId?: number): void {
    this.assertAvailable();
    this.requestId = requestId;
    this.resetTiming();
    this.mayWaitForWriter = true;
  }
  resetTiming(): void {
    this.sqlDurationMs = 0;
    this.commitMs = undefined;
    this.eventWritten = false;
    this.pendingChanges = undefined;
  }
  getTiming(): { sqlDurationMs: number; commitMs?: number } {
    return {
      sqlDurationMs: this.sqlDurationMs,
      ...(this.commitMs === undefined ? {} : { commitMs: this.commitMs }),
    };
  }
  /** Worker operations return materialized values; no native statement crosses an ACK. */
  releaseStatements(): void {
    this.requestQueries.clear();
    for (const statement of this.statements) {
      statement.finalize();
      this.statements.delete(statement);
    }
  }
  timedDatabase(database: Database): Database {
    const measure = <T>(sql: string, work: () => T): T => {
      const began = performance.now();
      try {
        return work();
      } finally {
        const elapsed = performance.now() - began;
        if (/^COMMIT\b/i.test(sql)) this.commitMs = (this.commitMs ?? 0) + elapsed;
        else this.sqlDurationMs += elapsed;
      }
    };
    return new Proxy(database, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target) as unknown;
        if (typeof value !== 'function') return value;
        if (key === 'run' || key === 'exec')
          return (...args: unknown[]) =>
            measure(String(args[0]), () => {
              this.assertAvailable();
              if (this.publishChanges && /^ROLLBACK/i.test(String(args[0])))
                this.pendingChanges = null;
              return Reflect.apply(value, target, args);
            });
        if (key === 'query' || key === 'prepare')
          return (...args: unknown[]) => {
            this.assertAvailable();
            const statement = measure(String(args[0]), () =>
              Reflect.apply(value, target, args),
            ) as Statement;
            this.statements.add(statement);
            return new Proxy(statement, {
              get: (stmt, property) => {
                const operation = Reflect.get(stmt, property, stmt) as unknown;
                if (typeof operation !== 'function') return operation;
                if (['get', 'all', 'values', 'run'].includes(String(property)))
                  return (...values: unknown[]) =>
                    measure(String(args[0]), () => Reflect.apply(operation, stmt, values));
                if (property === 'iterate')
                  return (...values: unknown[]) => {
                    const iterator = Reflect.apply(
                      operation,
                      stmt,
                      values,
                    ) as IterableIterator<unknown>;
                    const timed: IterableIterator<unknown> = {
                      next: (value?: unknown) =>
                        measure(String(args[0]), () => iterator.next(value)),
                      return: (value?: unknown) =>
                        measure(String(args[0]), () =>
                          iterator.return ? iterator.return(value) : { done: true, value },
                        ),
                      [Symbol.iterator]: () => timed,
                    };
                    return timed;
                  };
                return operation.bind(stmt);
              },
            });
          };
        return value.bind(target);
      },
    });
  }
  private readStatement(sql: string) {
    // Only materialized reads share a prepared statement, and only until
    // the worker releases the current operation's statements before ACK.
    const prepared = this.requestQueries.get(sql);
    if (prepared) return prepared;
    const query = this.db.prepare<Row, (string | number | bigint | null)[]>(sql);
    (query as typeof query & { safeIntegers(value: boolean): typeof query }).safeIntegers(true);
    if (this.requestId !== undefined) this.requestQueries.set(sql, query);
    return query;
  }
  row(sql: string, ...args: (string | number | bigint | null)[]): Row | null {
    const query = this.readStatement(sql);
    const row = query.get(...args);
    if (row) restoreRequests(this.db, row);
    return row && restoreChildFields(this.db, row);
  }
  rows(sql: string, ...args: (string | number | bigint | null)[]): Row[] {
    const query = this.readStatement(sql);
    return this.restoreRows(query.all(...args));
  }
  private restoreRows(rows: Row[]) {
    for (const row of rows) {
      restoreRequests(this.db, row);
      restoreChildFields(this.db, row);
    }
    return rows;
  }
  run(sql: string, ...args: (string | number | bigint | null | undefined)[]): void {
    this.db.run(
      sql,
      args.map((value) => value ?? null),
    );
  }
  tx<T>(work: () => T): T {
    this.assertAvailable();
    if (this.readonly) throw new AgentError('read_only');
    try {
      this.db.run('BEGIN IMMEDIATE');
    } catch (error) {
      if (
        this.mayWaitForWriter &&
        !this.db.inTransaction &&
        error instanceof Error &&
        'code' in error &&
        error.code === 'SQLITE_BUSY'
      )
        throw new UnstartedSqliteWrite(error);
      throw error;
    }
    // A later transaction in the same request must never replay an earlier commit.
    this.mayWaitForWriter = false;
    try {
      const value = work();
      this.outputFileIndex.flush();
      this.recoveryAudit.flush();
      this.db.run('COMMIT');
      return value;
    } catch (error) {
      return this.rollback(error);
    }
  }
  identity(expected: string): string {
    const id = String(this.row('SELECT store_id FROM storage_meta WHERE singleton=1')!.store_id);
    if (id !== expected) throw new AgentError('store_identity_mismatch');
    return id;
  }
  owner(owner: OwnerRef, sessionId: string = owner.sessionId): Row {
    const root = this.row('SELECT * FROM session WHERE id=?', owner.sessionId);
    if (
      !root ||
      root.parent_id !== null ||
      root.root_id !== root.id ||
      root.owner_instance !== owner.instanceId ||
      String(root.owner_generation) !== owner.generation
    )
      throw new AgentError('owner_changed');
    const target =
      sessionId === owner.sessionId
        ? root
        : this.row('SELECT * FROM session WHERE id=? AND root_id=?', sessionId, owner.sessionId);
    if (!target) throw new AgentError('owner_changed');
    return target;
  }
  /** Carrier identity follows the exact Run/start command, never Session insertion order. */
  childCarrier(command: Row, runId?: string | null): Row | null {
    const session = this.row('SELECT * FROM session WHERE id=?', command.session_id!);
    if (!session || session.parent_id === null) return null;
    let start: Row | null = null;
    if (runId) {
      const run = this.row(
        'SELECT origin_command_id FROM run WHERE id=? AND session_id=?',
        runId,
        session.id!,
      );
      start = run && this.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
    } else if (
      command.agent_carrier_execution_id !== null &&
      command.agent_carrier_execution_id !== undefined
    ) {
      return this.row(
        'SELECT * FROM execution WHERE id=? AND child_session_id=?',
        command.agent_carrier_execution_id,
        session.id!,
      );
    } else if (command.kind === 'child.start' || command.kind === 'job.report') start = command;
    else {
      const request = parse(command.request_json) as Record<string, Json>;
      let parentId =
        typeof request.parentExecutionId === 'string' ? request.parentExecutionId : null;
      const visited = new Set<string>();
      while (parentId) {
        if (visited.has(parentId) || visited.size >= 32)
          throw new AgentError('invalid_operation_parent');
        visited.add(parentId);
        const parent = this.row(
          'SELECT run_id,parent_execution_id FROM execution WHERE id=? AND session_id=?',
          parentId,
          session.id!,
        );
        if (!parent) throw new AgentError('invalid_operation_parent');
        if (parent.run_id !== null) {
          const run = this.row(
            'SELECT origin_command_id FROM run WHERE id=? AND session_id=?',
            parent.run_id!,
            session.id!,
          );
          start = run && this.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
          break;
        }
        parentId = parent.parent_execution_id === null ? null : String(parent.parent_execution_id);
      }
      if (!start && !visited.size) {
        const run = this.row(
          'SELECT origin_command_id FROM run WHERE session_id=? AND is_active=1',
          session.id!,
        );
        start = run && this.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
      }
    }
    if (!start) return null;
    if (start.kind === 'job.report') return childReportCarrier(this, start);
    if (start.agent_carrier_execution_id !== null && start.agent_carrier_execution_id !== undefined)
      return this.row(
        'SELECT * FROM execution WHERE id=? AND child_session_id=?',
        start.agent_carrier_execution_id,
        session.id!,
      );
    const body = parse(start.request_json) as Record<string, Json>;
    if (
      start.kind !== 'child.start' ||
      typeof body.parentExecutionId !== 'string' ||
      start.id !== `child-start-${body.parentExecutionId}`
    )
      throw new AgentError('operation_unverifiable');
    return this.row(
      'SELECT * FROM execution WHERE id=? AND child_session_id=?',
      body.parentExecutionId,
      session.id!,
    );
  }
  active(
    owner: OwnerRef,
    commandId: string,
    runId?: string | null,
    independentActivatedChild = false,
  ): Row {
    const command = this.row('SELECT * FROM command WHERE id=?', commandId);
    if (!command) throw new AgentError('cancelled_before_dispatch');
    const session = this.owner(owner, String(command.session_id));
    if (command.cancelled) throw new AgentError('cancelled_before_dispatch');
    const collectionWorkSeq = !runId ? outputCollectionWorkSequence(this, command) : null;
    if (session.parent_id !== null && collectionWorkSeq === null) {
      const carrier = this.childCarrier(command, runId);
      const deadline = carrier?.report_command_id
        ? { deadline_at: carrier.report_deadline_at }
        : carrier &&
          this.row(
            'SELECT deadline_at FROM run WHERE origin_command_id=? AND session_id=?',
            `child-start-${carrier.id}`,
            session.id!,
          );
      if (
        !independentActivatedChild &&
        deadline &&
        deadline.deadline_at !== null &&
        BigInt(deadline.deadline_at!) <= BigInt(Date.now())
      )
        throw new AgentError('child_deadline_exceeded');
      if (
        !carrier ||
        carrier.origin_store_id !== this.metadata().storeId ||
        String(carrier.owner_generation) !== owner.generation ||
        (!independentActivatedChild &&
          (carrier.cancel_requested ||
            (!carrier.report_command_id &&
              !['dispatching', 'running'].includes(String(carrier.state)))))
      )
        throw new AgentError('child_not_active');
    }
    if (command.origin_store_id !== this.metadata().storeId)
      throw new AgentError('operation_unverifiable');
    let current: Row | null = session;
    const visited = new Set<string>();
    while (current) {
      if (visited.has(String(current.id)) || visited.size >= 64)
        throw new AgentError('invalid_cancel_relation');
      visited.add(String(current.id));
      if (
        current.delete_requested ||
        BigInt(collectionWorkSeq ?? command.root_work_seq!) <= BigInt(current.stop_boundary!)
      )
        throw new AgentError('cancelled_before_dispatch');
      current =
        current.parent_id === null
          ? null
          : this.row(
              'SELECT * FROM session WHERE id=? AND root_id=?',
              current.parent_id!,
              owner.sessionId,
            );
    }
    if (runId) {
      const run = this.row(
        'SELECT origin_command_id,is_active,cancel_requested FROM run WHERE id=? AND session_id=?',
        runId,
        command.session_id!,
      );
      if (!run || run.origin_command_id !== commandId || !run.is_active || run.cancel_requested)
        throw new AgentError('run_not_active');
    }
    return command;
  }
  ancestors(owner: OwnerRef, id: string): void {
    const visited = new Set<string>();
    let current: string | null = id;
    while (current) {
      if (visited.has(current) || visited.size >= 64)
        throw new AgentError('invalid_cancel_relation');
      visited.add(current);
      const execution = this.row(
        'SELECT id,session_id,owner_generation,origin_store_id,child_session_id,cancel_with_parent,dispatched,origin_command_id,cancel_requested,run_id,parent_execution_id FROM execution WHERE id=?',
        current,
      );
      if (!execution || String(execution.owner_generation) !== owner.generation)
        throw new AgentError('invalid_operation_parent');
      this.owner(owner, String(execution.session_id));
      if (execution.origin_store_id !== this.metadata().storeId)
        throw new AgentError('operation_unverifiable');
      const independentChild =
        execution.child_session_id !== null &&
        !execution.cancel_with_parent &&
        Boolean(execution.dispatched) &&
        Boolean(
          this.row(
            'SELECT id FROM run WHERE session_id=? AND origin_command_id=?',
            execution.child_session_id!,
            `child-start-${execution.id}`,
          ),
        );
      // An independently activated child has its own carrier and deadline. The
      // original parent remains provenance, not a liveness dependency after its
      // foreground Run/carrier settles. Group stop/delete and Store fencing stay.
      this.active(owner, String(execution.origin_command_id), undefined, independentChild);
      if (execution.cancel_requested) throw new AgentError('cancelled_before_dispatch');
      if (
        execution.run_id !== null &&
        this.row(
          'SELECT cancel_requested FROM run WHERE id=? AND session_id=?',
          execution.run_id!,
          execution.session_id!,
        )?.cancel_requested
      )
        throw new AgentError('run_not_active');
      current =
        execution.cancel_with_parent && execution.parent_execution_id !== null
          ? String(execution.parent_execution_id)
          : null;
    }
  }
  event(
    session: string | null,
    object: string,
    type: string,
    payload: Json = null,
    verification?: VerificationTrajectoryFact,
  ): void {
    const head = this.row(
      'SELECT last_change_cursor,store_id,replay_floor FROM storage_meta WHERE singleton=1',
    )!;
    const next = BigInt(head.last_change_cursor!) + 1n;
    if (next > 9223372036854775807n) throw new AgentError('sequence_exhausted');
    this.run('UPDATE storage_meta SET last_change_cursor=last_change_cursor+1 WHERE singleton=1');
    let envelope: Json;
    if (this.leanHistory) {
      envelope = leanChangePayload(this, session, object, type, payload);
      this.run(
        'INSERT INTO change_event(cursor,scope_session_id,object_id,revision,type,payload_json) VALUES(?,?,?,0,?,?)',
        next,
        session,
        object,
        type,
        canonicalJson(envelope),
      );
    } else {
      envelope = this.recordHistory(session, object, type, payload, verification, next);
    }
    this.outputFileIndex.note(session, object, type);
    if (this.publishChanges && this.pendingChanges !== null) {
      const value = notificationPayload(session, type, envelope);
      // Output ownership is resolved from the committed index. Fall back to the durable feed.
      if (
        (session && type === 'extension.record_updated' && value === null) ||
        (this.pendingChanges?.events.length ?? 0) >= 100
      )
        this.pendingChanges = null;
      else {
        this.pendingChanges ??= {
          storeId: String(head.store_id),
          replayFloor: String(head.replay_floor),
          events: [],
        };
        this.pendingChanges.events.push({
          cursor: String(next),
          sessionId: session,
          objectId: object,
          type,
          revision: '0',
          payload: value,
        });
      }
    }
    this.eventWritten = true;
  }
  private recordHistory(
    session: string | null,
    object: string,
    type: string,
    payload: Json,
    verification: VerificationTrajectoryFact | undefined,
    next: bigint,
  ) {
    const full = sessionLogEnvelope(this, session, object, type, payload);

    const { occurredAt } = full;
    const separate = this.compactDesktopHistory;
    const links = new Map<string, number>();
    const fact = encodeTrajectoryFact(
      recordTrajectoryFact(this, session, object, type, occurredAt, verification),
      this.compactDesktopHistory,
      { db: this.db, links, indexed: separate },
    );
    this.run(
      'INSERT INTO change_event(cursor,scope_session_id,object_id,revision,type,payload_json,trajectory_fact_json) SELECT last_change_cursor,?,?,0,?,?,? FROM storage_meta WHERE singleton=1',
      session,
      object,
      type,
      separate ? 'null' : canonicalJson(full),
      separate ? null : fact.json,
    );
    if (separate) {
      const snapshot = full.snapshot;
      this.run(
        'INSERT INTO event_history(cursor,occurred_at,category,recorded_status,details_json,model_id,input_digest,payload_json,trajectory_fact_json,indexed_fact) VALUES(?,?,?,?,?,?,?,?,?,?)',
        next,
        occurredAt,
        snapshot.category,
        snapshot.recordedStatus,
        canonicalJson(snapshot.details),
        snapshot.modelExecutionId,
        snapshot.modelInputDigest,
        canonicalJson(payload),
        fact.json,
        fact.indexed ? 1 : null,
      );
    }
    for (const digest of links.keys())
      this.run(
        'INSERT INTO history_link(cursor,digest) SELECT last_change_cursor,? FROM storage_meta WHERE singleton=1',
        digest,
      );
    if (fact.compressed)
      this.db.run(
        'INSERT INTO trajectory_evidence(cursor,raw_bytes,compressed) SELECT last_change_cursor,?,? FROM storage_meta WHERE singleton=1',
        [fact.length, fact.compressed],
      );
    return full;
  }
  metadata() {
    return metadataFromRow(this.row(metadataSql));
  }
  session(row: Row): SessionRecord {
    const authority =
      row.parent_id === null ? row : this.row('SELECT * FROM session WHERE id=?', row.root_id!)!;
    const historyPurgedAt = row.delete_requested
      ? sessionHistoryCollectedAt(
          this.row('SELECT metadata_json FROM workspace WHERE id=?', row.workspace_id!)!
            .metadata_json,
          String(row.root_id),
        )
      : null;
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      parentSessionId: row.parent_id === null ? null : String(row.parent_id),
      rootSessionId: String(row.root_id),
      title: String(row.title),
      controlRevision: String(row.control_revision),
      contextSelectionId: String(row.context_selection_id),
      ownerInstanceId: authority.owner_instance === null ? null : String(authority.owner_instance),
      ownerGeneration: String(authority.owner_generation),
      nextSeq: String(row.next_seq),
      deletedAt: row.delete_requested
        ? row.deleted_at === null
          ? 0
          : Number(row.deleted_at)
        : null,
      ...(historyPurgedAt === null ? {} : { historyPurgedAt }),
    };
  }
  command(row: Row): CommandRecord {
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      seq: String(row.seq),
      originStoreId: String(row.origin_store_id),
      rootWorkCommandId: String(row.root_work_command_id),
      rootWorkSeq: String(row.root_work_seq),
      subjectId: String(row.subject_id),
      request: parse(row.request_json),
      requestDigest: String(row.request_digest),
      kind: String(row.kind),
      status: row.status as CommandRecord['status'],
      receipt: parse(row.receipt_json),
      cancelRequestedAt: row.cancel_requested_at === null ? null : Number(row.cancel_requested_at),
    };
  }
  runStatus(
    status: RunRecord['status'],
    isActive: boolean,
    cancelRequested: boolean,
  ): RunRecord['status'] {
    return isActive && cancelRequested ? 'cancelling' : status;
  }
  runRecord(row: Row): RunRecord {
    const visited = new Set<string>();
    const carrierFor = (run: Row, subject?: string): string | undefined => {
      // Only these two command identities can establish a carrier below.
      // Ordinary user turns need neither the request body nor its attached input.
      const originId = String(run.origin_command_id);
      if (!originId.startsWith('child-start-') && !originId.startsWith('report-')) return;
      const runId = String(run.id);
      if (visited.size >= 64 || visited.has(runId)) return;
      visited.add(runId);
      const command = this.row(
        'SELECT id,seq,kind,status,session_id,origin_store_id,root_work_command_id,root_work_seq,subject_id,request_json,request_digest,agent_carrier_execution_id,agent_source_execution_id,after_run_id,input_context_selection_id FROM command WHERE id=?',
        run.origin_command_id!,
      );
      if (
        !command ||
        command.session_id !== run.session_id ||
        command.origin_store_id !== run.origin_store_id ||
        command.root_work_command_id !== run.root_work_command_id ||
        String(command.root_work_seq) !== String(run.root_work_seq) ||
        (subject !== undefined && command.subject_id !== subject)
      )
        return;
      let request: Record<string, Json>;
      try {
        const body = parse(command.request_json);
        // Offline GC clears request bodies while retaining the Run ledger.
        // Missing lineage removes this optional projection, never the Run itself.
        if (body === null || typeof body !== 'object' || Array.isArray(body)) return;
        request = body;
      } catch {
        return;
      }
      if (command.kind === 'job.report') {
        const result =
          typeof request.executionId === 'string'
            ? this.row(
                'SELECT id,origin_command_id,after_turn_json,origin_store_id,result_revision,session_id,root_work_command_id,root_work_seq FROM execution WHERE id=?',
                request.executionId,
              )
            : null;
        let binding: Record<string, Json> | undefined;
        try {
          binding = result?.after_turn_json
            ? (parse(result.after_turn_json) as Record<string, Json>)
            : undefined;
        } catch {
          return;
        }
        if (
          !result ||
          !binding ||
          command.id !==
            `report-${hash([String(result.origin_store_id), String(result.id), String(result.result_revision)])}` ||
          !['accepted', 'applied'].includes(String(command.status)) ||
          result.session_id !== run.session_id ||
          result.origin_store_id !== run.origin_store_id ||
          result.root_work_command_id !== run.root_work_command_id ||
          String(result.root_work_seq) !== String(run.root_work_seq) ||
          String(request.resultRevision) !== String(result.result_revision) ||
          request.parentRunId !== binding.parentRunId ||
          typeof request.parentRunId !== 'string'
        )
          return;
        const parent = this.row(
          'SELECT id,origin_command_id,session_id,origin_store_id,root_work_command_id,root_work_seq FROM run WHERE id=?',
          request.parentRunId,
        );
        if (
          !parent ||
          parent.session_id !== run.session_id ||
          parent.origin_store_id !== run.origin_store_id ||
          parent.root_work_command_id !== run.root_work_command_id ||
          String(parent.root_work_seq) !== String(run.root_work_seq)
        )
          return;
        return carrierFor(parent, String(command.subject_id));
      }
      const carrierId =
        command.kind === 'child.start'
          ? request.parentExecutionId
          : command.kind === 'input.follow_up'
            ? command.agent_carrier_execution_id
            : undefined;
      if (typeof carrierId !== 'string' || command.id !== `child-start-${carrierId}`) return;
      const carrier = this.row(
        `SELECT id,kind,origin_command_id,session_id,child_session_id,root_session_id,
          origin_store_id,root_work_command_id,root_work_seq,parent_execution_id,predecessor_execution_id,
          CASE WHEN predecessor_execution_id IS NOT NULL THEN child_configuration_json END AS child_configuration_json,
          CASE WHEN predecessor_execution_id IS NOT NULL THEN intent_json END AS intent_json
         FROM execution WHERE id=?`,
        carrierId,
      );
      const session = this.row('SELECT parent_id,root_id FROM session WHERE id=?', run.session_id!);
      const source = carrier
        ? this.row(
            `SELECT id,seq,kind,session_id,origin_store_id,root_work_command_id,root_work_seq,subject_id,request_digest,
               CASE WHEN json_valid(request_json) THEN
                 CASE WHEN json_type(request_json,'$.firstActivation') IS NOT NULL THEN request_json END
               ELSE request_json END AS request_json
             FROM command WHERE id=?`,
            carrier.origin_command_id!,
          )
        : null;
      if (
        !carrier ||
        !session ||
        !source ||
        carrier.kind !== 'job' ||
        carrier.child_session_id !== run.session_id ||
        carrier.session_id !== session.parent_id ||
        carrier.root_session_id !== session.root_id ||
        carrier.origin_store_id !== run.origin_store_id ||
        carrier.root_work_command_id !== run.root_work_command_id ||
        String(carrier.root_work_seq) !== String(run.root_work_seq) ||
        source.subject_id !== command.subject_id ||
        source.session_id !== carrier.session_id ||
        source.origin_store_id !== carrier.origin_store_id ||
        source.root_work_command_id !== carrier.root_work_command_id ||
        String(source.root_work_seq) !== String(carrier.root_work_seq) ||
        (command.kind === 'input.follow_up' &&
          command.agent_source_execution_id !== carrier.parent_execution_id)
      )
        return;
      if (command.kind === 'input.follow_up') {
        const predecessor = this.row(
          `SELECT r.id,r.context_selection_id FROM run r JOIN execution p ON p.id=? AND p.child_session_id=r.session_id
           WHERE r.id=? AND r.session_id=? AND r.origin_command_id='child-start-'||p.id
           AND r.origin_store_id=? AND p.origin_store_id=r.origin_store_id
           AND p.session_id=? AND p.root_session_id=?`,
          carrier.predecessor_execution_id!,
          command.after_run_id!,
          run.session_id!,
          run.origin_store_id!,
          carrier.session_id!,
          carrier.root_session_id!,
        );
        if (
          !predecessor ||
          request.afterRunId !== predecessor.id ||
          request.contextSelectionId !== predecessor.context_selection_id ||
          command.input_context_selection_id !== predecessor.context_selection_id
        )
          return;
      }
      try {
        // A regular child has neither a predecessor nor a first-activation proof.
        // Only the proof path needs the large configuration and original operation body.
        if (
          source.request_json !== null ||
          request.firstActivation !== undefined ||
          (command.kind === 'child.start' && carrier.predecessor_execution_id !== null)
        )
          verifyFirstActivation(this, carrier, command, source);
      } catch {
        return;
      }
      return carrierId;
    };
    const carrierExecutionId = carrierFor(row);
    return {
      ...(carrierExecutionId ? { carrierExecutionId } : {}),
      ...this.runState(row),
      configuration: parse(row.config_json),
      requirements: parse(row.requirements_json) as unknown as RequirementRef[],
    };
  }

  runState(row: Row) {
    const reportPosition =
      row.agent_report_position === undefined && String(row.origin_command_id).startsWith('report-')
        ? this.row(
            `SELECT ${acceptedAgentReportPositionSql('run')} AS agent_report_position FROM run WHERE id=?`,
            row.id!,
          )?.agent_report_position
        : row.agent_report_position;
    const report = parse(reportPosition) as Record<string, Json> | null;
    const continuation = this.row(
      `SELECT receipt_json FROM command WHERE id=? AND kind='run.start'
        AND json_type(request_json,'$.continuation')='object' AND status='applied'`,
      row.origin_command_id!,
    );
    const continuationReceipt = continuation
      ? (parse(continuation.receipt_json) as Record<string, Json>)
      : null;
    return {
      ...(typeof continuationReceipt?.previousRunId === 'string' &&
      typeof continuationReceipt.conversationTurnId === 'string' &&
      continuationReceipt.runId === row.id
        ? {
            continuedFromRunId: continuationReceipt.previousRunId,
            conversationTurnId: continuationReceipt.conversationTurnId,
          }
        : {}),
      ...(typeof report?.agentContinuationOf === 'string'
        ? { agentContinuationOf: report.agentContinuationOf }
        : {}),
      ...(typeof report?.conversationTurnId === 'string'
        ? { conversationTurnId: report.conversationTurnId }
        : {}),
      contextSelectionId: String(row.context_selection_id),
      id: String(row.id),
      sessionId: String(row.session_id),
      originCommandId: String(row.origin_command_id),
      originStoreId: String(row.origin_store_id),
      ...(row.compression_reset ? { compressionReset: true as const } : {}),
      ...(row.transcript_excluded ? { transcriptExcluded: true as const } : {}),
      rootWorkCommandId: String(row.root_work_command_id),
      rootWorkSeq: String(row.root_work_seq),
      status: this.runStatus(
        row.status as RunRecord['status'],
        Boolean(row.is_active),
        Boolean(row.cancel_requested),
      ),
      isActive: Boolean(row.is_active),
      createdAt: Number(row.started_at),
      deadlineAt: row.deadline_at === null ? null : Number(row.deadline_at),
      finishedAt: row.finished_at === null ? null : Number(row.finished_at),
      reason: row.reason === null ? null : String(row.reason),
    };
  }
  runModelConfiguration(manifest: Json, pendingWeb: Json): Json {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      Array.isArray(manifest) ||
      typeof manifest.modelId !== 'string'
    )
      return null;
    const modelId = manifest.modelId;
    const snapshot = manifest.snapshot;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
    if (snapshot.kind === 'human_input_processing')
      throw new AgentError('input_processing_removed');
    const original = snapshot;
    if (
      !original ||
      typeof original !== 'object' ||
      Array.isArray(original) ||
      original.version !== 1 ||
      typeof original.digest !== 'string'
    )
      return null;
    const configuration = original.configuration;
    if (
      !configuration ||
      typeof configuration !== 'object' ||
      Array.isArray(configuration) ||
      !Array.isArray(configuration.models)
    )
      return null;
    const models = configuration.models.flatMap((model) => {
      if (!model || typeof model !== 'object' || Array.isArray(model) || model.id !== modelId)
        return [];
      const options = model.options;
      const reasoningEffort =
        options && typeof options === 'object' && !Array.isArray(options)
          ? options.reasoningEffort
          : undefined;
      return [
        {
          id: modelId,
          ...(typeof model.provider === 'string' ? { provider: model.provider } : {}),
          ...(typeof model.protocol === 'string' ? { protocol: model.protocol } : {}),
          ...(typeof reasoningEffort === 'string' ? { options: { reasoningEffort } } : {}),
        },
      ];
    });
    // Native verifies the original built-in binding before enabling a web approval
    // without a workspace. Never return the rest of the tool manifest or its options.
    const tools: Json[] = [];
    if (Array.isArray(pendingWeb) && Array.isArray(manifest.tools)) {
      for (const id of pendingWeb) {
        if (id !== 'web_fetch' && id !== 'web.search') continue;
        const extensionId = id === 'web_fetch' ? 'builtin.web' : 'builtin.web-search';
        const matches = manifest.tools.filter(
          (tool) => tool && typeof tool === 'object' && !Array.isArray(tool) && tool.id === id,
        );
        const tool = matches[0];
        if (
          matches.length === 1 &&
          tool &&
          typeof tool === 'object' &&
          !Array.isArray(tool) &&
          tool.version === '1' &&
          tool.extensionId === extensionId
        )
          tools.push({ id, version: '1', extensionId });
      }
    }
    const projected = { version: 1, digest: original.digest, configuration: { models } };
    return {
      modelId,
      ...(tools.length ? { tools } : {}),
      snapshot: projected,
    };
  }
  executionState(row: Row, projectedResult?: Json): SessionStateExecution {
    const pendingReview = row.pending_review
      ? executionAuthorizationObservation(this, row)?.check
      : undefined;
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      runId: row.run_id === null ? null : String(row.run_id),
      originStoreId: String(row.origin_store_id),
      rootWorkCommandId: String(row.root_work_command_id),
      rootWorkSeq: String(row.root_work_seq),
      parentExecutionId: row.parent_execution_id === null ? null : String(row.parent_execution_id),
      childSessionId: row.child_session_id === null ? null : String(row.child_session_id),
      cancelWithParent: Boolean(row.cancel_with_parent),
      callId: String(row.call_id),
      kind: row.kind as ExecutionRecord['kind'],
      definitionId: String(row.adapter_id),
      definitionVersion: String(row.definition_version),
      status: row.state as ExecutionRecord['status'],
      cancelRequestedAt: row.cancel_requested_at === null ? null : Number(row.cancel_requested_at),
      resultRevision: String(row.result_revision),
      delivery: row.delivery as ExecutionRecord['delivery'],
      deliveryReason: row.delivery_reason === null ? null : String(row.delivery_reason),
      ...(pendingReview
        ? { authorization: { dispatched: false, check: pendingReview } }
        : row.kind === 'tool' ||
            (row.kind === 'model' && row.retry != null) ||
            (row.kind === 'job' &&
              row.parent_execution_id !== null &&
              // A background Job can outlive its turn. Project only its
              // dispatch bit, even when the heavier record isn't requested.
              (row.state === 'running' ||
                (row.adapter_id === 'builtin.mcp.sources/mcp.auth.login' &&
                  row.definition_version === '1')))
          ? { authorization: { dispatched: Boolean(row.dispatched) } }
          : {}),
      ...(row.display_input != null ? { input: parse(row.display_input) } : {}),
      decisionSource: row.retry == null ? null : { kind: 'model_request', retry: parse(row.retry) },
      result:
        projectedResult ??
        (row.model_failure_code == null
          ? null
          : {
              code: String(row.model_failure_code),
              incomplete: row.model_incomplete === 1 || row.model_incomplete === 1n,
              ...(row.model_failure_detail != null || row.model_provider_message != null
                ? {
                    modelFailure: {
                      ...(row.model_failure_detail == null
                        ? {}
                        : { detail: String(row.model_failure_detail) }),
                      ...(row.model_provider_message == null
                        ? {}
                        : { providerMessage: String(row.model_provider_message) }),
                    },
                  }
                : {}),
            }),
    };
  }
  fileEditBatchRows(row: Row, phase: 'dispatch' | 'settlement') {
    const seal = fileEditBatchSeal(parse(row.decision_source_json));
    if (!seal) return;
    if (row.id !== seal.leaderExecutionId)
      throw new AgentError('file_edit_batch_member_not_dispatchable');
    const modelRow = this.row('SELECT * FROM execution WHERE id=?', seal.modelExecutionId);
    if (!modelRow || !row.run_id) throw new AgentError('file_edit_batch_binding_changed');
    const model = this.execution(modelRow);
    const leader = this.execution(row);
    const members = seal.members.slice(1).map(({ callId }) => {
      const selected = this.rows(
        'SELECT * FROM execution WHERE session_id=? AND run_id=? AND step_id=? AND call_id=?',
        leader.sessionId,
        leader.runId,
        leader.stepId,
        callId,
      );
      if (selected.length !== 1) throw new AgentError('file_edit_batch_binding_changed');
      const member = this.execution(selected[0]!);
      assertFileEditBatchMember(leader, member, model, phase);
      return member;
    });
    return { leader, members, model };
  }

  execution(row: Row): ExecutionRecord {
    const accepted = this.row(
      "SELECT c.* FROM context_snapshot c JOIN session s ON s.id=c.session_id WHERE c.kind='result_ref' AND c.execution_id=? AND c.result_revision=? AND c.selection_id=s.context_selection_id AND COALESCE(json_extract(c.request_json,'$.diagnostic'),0)=0 AND COALESCE(json_extract(c.request_json,'$.pendingInput'),0)=0 ORDER BY c.seq LIMIT 1",
      row.id!,
      row.result_revision!,
    );
    const proof = accepted ? (parse(accepted.request_json) as Record<string, Json>) : null;
    const authorization = executionAuthorizationObservation(this, row);
    return {
      ...(row.kind === 'model' ? { modelDispatched: Boolean(row.dispatched) } : {}),
      resultAcceptance: accepted
        ? {
            runId: typeof proof?.targetRunId === 'string' ? proof.targetRunId : null,
            selectionId: String(accepted.selection_id),
            sourceId: String(accepted.id),
            resultRevision: String(accepted.result_revision),
          }
        : null,
      interactionBinding: parse(
        row.interaction_binding_json,
      ) as ExecutionRecord['interactionBinding'],
      childSessionId: row.child_session_id === null ? null : String(row.child_session_id),
      afterTurn: parse(row.after_turn_json),
      childConfiguration:
        row.child_configuration_json === null
          ? null
          : (parse(
              row.child_configuration_json,
            ) as unknown as import('../../types').ChildConfiguration),
      id: String(row.id),
      sessionId: String(row.session_id),
      runId: row.run_id === null ? null : String(row.run_id),
      originCommandId: String(row.origin_command_id),
      originStoreId: String(row.origin_store_id),
      rootWorkCommandId: String(row.root_work_command_id),
      rootWorkSeq: String(row.root_work_seq),
      parentExecutionId: row.parent_execution_id === null ? null : String(row.parent_execution_id),
      cancelWithParent: Boolean(row.cancel_with_parent),
      stepId: String(row.step_id),
      callId: String(row.call_id),
      attempt: Number(row.attempt),
      kind: row.kind as ExecutionRecord['kind'],
      definitionId: String(row.adapter_id),
      definitionVersion: String(row.definition_version),
      status: row.state as ExecutionRecord['status'],
      input: parse(row.intent_json),
      decisionSource: parse(row.decision_source_json),
      result: parse(row.result_json),
      ownerGeneration: String(row.owner_generation),
      cancelRequestedAt: row.cancel_requested_at === null ? null : Number(row.cancel_requested_at),
      resultRevision: String(row.result_revision),
      reference: parse(row.reference_json),
      ...(authorization ? { authorization } : {}),
      recoveryManifest: parse(row.recovery_manifest_json),
      requirements: parse(row.requirements_json) as unknown as RequirementRef[],
      delivery: row.delivery as ExecutionRecord['delivery'],
      deliveryReason: row.delivery_reason === null ? null : String(row.delivery_reason),
      deliveryTargetSessionId:
        row.delivery_target_session_id === null ? null : String(row.delivery_target_session_id),
      contextSelectionId:
        row.context_selection_id === null ? null : String(row.context_selection_id),
    };
  }
  message(row: Row): MessageRecord {
    const source = parse(row.source_json) as Record<string, Json>;
    const compression = compressionDisplay(this, row, source);
    const answerDeliveryKind = questionDeliveryKind(this, row, source);
    const content = String(source.content ?? '');

    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      runId: row.run_id === null ? null : String(row.run_id),
      seq: String(row.seq),
      status:
        row.status === 'startup_pending' || row.status === 'startup_withdrawn'
          ? 'complete'
          : (row.status as MessageRecord['status']),
      role: row.role as MessageRecord['role'],
      content,
      ...(row.role === 'assistant' &&
      row.status === 'incomplete' &&
      source.firstOutput === 'reasoning' &&
      !source.modelOutput &&
      typeof source.reasoning === 'string'
        ? { inlineReasoningBytes: String(Buffer.byteLength(source.reasoning)) }
        : {}),
      ...(typeof source.createdAt === 'number' &&
      Number.isSafeInteger(source.createdAt) &&
      source.createdAt >= 0
        ? { createdAt: source.createdAt }
        : {}),
      ...(source.images ? { images: source.images as unknown as MessageRecord['images'] } : {}),
      ...(source.files ? { files: source.files as unknown as MessageRecord['files'] } : {}),
      ...(compression ? { compression } : {}),
      ...(answerDeliveryKind ? { answerDeliveryKind } : {}),
      ...(['content', 'reasoning', 'tool_calls'].includes(String(source.firstOutput))
        ? { firstOutput: source.firstOutput as MessageRecord['firstOutput'] }
        : {}),
      ...(source.modelOutput
        ? { modelOutput: source.modelOutput as unknown as MessageRecord['modelOutput'] }
        : {}),
      ...(source.toolCalls
        ? { toolCalls: source.toolCalls as unknown as MessageRecord['toolCalls'] }
        : {}),
      ...(source.toolCallId ? { toolCallId: String(source.toolCallId) } : {}),
      ...(source.sourceIds ? { sourceIds: source.sourceIds as string[] } : {}),
      ...(source.contextSelectionId
        ? { contextSelectionId: String(source.contextSelectionId) }
        : {}),
      ...(source.originCommandId ? { originCommandId: String(source.originCommandId) } : {}),
      ...(source.inputKind ? { inputKind: source.inputKind as MessageRecord['inputKind'] } : {}),
    };
  }
  messageRecords(rows: Row[]): MessageRecord[] {
    const messages = rows.map((row) => this.message(row));
    const missing = messages.filter((message) => message.createdAt === undefined);
    // A retained update after pruning cannot prove when a message was first published.
    if (
      !missing.length ||
      String(this.row('SELECT replay_floor FROM storage_meta WHERE singleton=1')!.replay_floor) !==
        '0'
    )
      return messages;
    const times = new Map<string, number>();
    for (const row of this.rows(
      `SELECT object_id,payload_json FROM ${this.recordedEvents} WHERE cursor IN (
        SELECT MIN(cursor) FROM change_event WHERE type='message.updated'
        AND (SELECT replay_floor FROM storage_meta WHERE singleton=1)=0
        AND object_id IN (${missing.map(() => '?').join(',')}) GROUP BY object_id
      )`,
      ...missing.map((message) => message.id),
    )) {
      let event: Record<string, Json> | null;
      try {
        event = parse(row.payload_json) as Record<string, Json> | null;
      } catch (error) {
        // Optional display metadata cannot make the original Message unreadable.
        if (error instanceof SyntaxError) continue;
        throw error;
      }
      if (
        event?.format === 'kite.session-log' &&
        event.version === 1 &&
        typeof event.occurredAt === 'number' &&
        Number.isSafeInteger(event.occurredAt) &&
        event.occurredAt >= 0
      )
        times.set(String(row.object_id), event.occurredAt);
    }
    return messages.map((message) => {
      const createdAt = message.createdAt ?? times.get(message.id);
      return createdAt === undefined ? message : { ...message, createdAt };
    });
  }
  appendMessage(
    sessionId: string,
    runId: string | null,
    content: Json,
    role: string,
    status = 'complete',
    id: string = randomUUID(),
  ): string {
    const source = { ...(content as Record<string, Json>), createdAt: Date.now() };
    this.allocateSessionSequence(sessionId);
    this.run(
      'INSERT INTO message(id,session_id,run_id,seq,role,status,source_json) SELECT ?,id,?,next_seq,?,?,? FROM session WHERE id=?',
      id,
      runId,
      role,
      status,
      canonicalJson(source),
      sessionId,
    );
    this.run('INSERT INTO message_part VALUES(?,0,?,1,0,?)', id, 'text', canonicalJson(source));
    this.event(sessionId, id, 'message.updated');
    return id;
  }
  requirements(
    refs: RequirementRef[],
    evaluations: RequirementEvaluation[],
    phase: 'dispatch' | 'completion',
    boundaryExecutionId?: string,
  ): void {
    for (const ref of refs.filter((r) => r.phase === phase || r.phase === 'both')) {
      const evaluation = evaluations.find(
        (e) =>
          canonicalJson(e.requirement as unknown as Json) === canonicalJson(ref as unknown as Json),
      );
      const record = this.row(
        'SELECT revision,origin_store_id FROM extension_record WHERE fork_provenance_json IS NULL AND extension_id=? AND scope_kind=? AND scope_id=? AND key=?',
        ref.extensionId,
        'session',
        ref.sessionId,
        ref.recordKey,
      );
      if (
        !evaluation ||
        !record ||
        String(record.revision) !== evaluation.recordRevision ||
        evaluation.recordRevision !== ref.revision ||
        !['satisfied', 'waived'].includes(evaluation.outcome) ||
        ref.originStoreId !== this.metadata().storeId ||
        record.origin_store_id !== ref.originStoreId
      )
        throw new AgentError('requirement_not_satisfied');
      assertRequirementReadSet(this, evaluation, phase, boundaryExecutionId);
    }
  }
  call(...args: Parameters<typeof dispatchOps.call>) {
    return dispatchOps.call.call(this, ...args);
  }

  // One most-recent observed session per reader, never durable history or an execution gate.
  // Exact terminal identities/revisions are cheap to compare and invalidate on new/recovered
  // terminal outcomes even if unrelated streaming writes advance the Store cursor.
  private observedUsage?: {
    storeId: string;
    sessionId: string;
    snapshotCursor: string;
    revision: string;
    usage: ReturnType<typeof recordedTokenUsage>;
  };

  observedSessionTokenUsage(expectedStoreId: string, sessionId: string, snapshotCursor: string) {
    this.identity(expectedStoreId);
    const previous = this.observedUsage;
    const sameScope = previous?.storeId === expectedStoreId && previous.sessionId === sessionId;
    if (sameScope && previous.snapshotCursor === snapshotCursor) return previous.usage;
    const revision = JSON.stringify(
      this.rows(
        `SELECT id,result_revision,state FROM execution
         WHERE ${providerUsageRows} ORDER BY rowid`,
        sessionId,
        expectedStoreId,
      ).map((row) => [row.id, String(row.result_revision), row.state]),
    );
    const usage =
      sameScope && previous.revision === revision
        ? previous.usage
        : this.sessionTokenUsage(expectedStoreId, sessionId);
    this.observedUsage = { storeId: expectedStoreId, sessionId, snapshotCursor, revision, usage };
    return usage;
  }

  sessionTokenUsage(expectedStoreId: string, sessionId: string, throughCursor?: string) {
    this.identity(expectedStoreId);
    const rows = this.rows(
      `SELECT json_extract(result_json,'$.usage') AS usage_json FROM execution
       WHERE ${providerUsageRows}
       ${throughCursor === undefined ? '' : 'AND (completed_cursor IS NULL OR completed_cursor<=?)'} ORDER BY rowid`,
      sessionId,
      expectedStoreId,
      ...(throughCursor === undefined ? [] : [BigInt(throughCursor)]),
    );
    return recordedTokenUsage(
      rows.map((row) => (row.usage_json ? parse(row.usage_json) : undefined)),
    );
  }
  finishRun(
    input: Parameters<Store['finishRun']>[0],
    register?: (index: number) => void,
  ): RunRecord {
    this.identity(input.expectedStoreId);
    this.owner(input.owner);
    const run = this.row('SELECT * FROM run WHERE id=?', input.runId);
    if (!run) throw new AgentError('run_not_found');
    this.owner(input.owner, String(run.session_id));
    const command = this.row(
      'SELECT cancelled FROM command WHERE id=?',
      String(run.origin_command_id),
    );
    const status =
      input.status === 'failed' && (run.cancel_requested || command?.cancelled)
        ? 'cancelled'
        : input.status;
    if (!run.is_active) {
      if (run.status !== status) throw new AgentError('terminal_conflict');
      return this.runRecord(run);
    }
    const userStopped = status === 'cancelled' ? userStopCommand(this, input.runId) : undefined;
    if (status === 'cancelled' && Number(run.cancel_requested) === 1) {
      const history = stoppedModelHistory(this, input.runId, userStopped ?? null);
      if (history) {
        if (!matchesStoppedModelProof(history, input.stoppedModelOutput))
          throw new AgentError('recovery_tool_history_changed');
        recordStoppedTools(
          this,
          input.expectedStoreId,
          input.stoppedModelOutput,
          Boolean(userStopped),
        );
      }
    }
    // The same terminal boundary applies to a system interruption or failure
    // that reaches settlement before a cancellation receipt was committed.
    if (status !== 'completed' && !userStopped) {
      const model = uncommittedModelStep(this, input.runId);
      if (model) markRolledBackModelStep(this, model, modelStepTools(this, model));
    }
    if (input.status === 'completed') {
      if (Object.hasOwn(input, 'inputHandoffCommandId'))
        throw new AgentError('input_processing_removed');
      assertInputBoundary(this, String(input.runId));
      if (hasOutstandingAsyncQuestion(this, input.expectedStoreId, input.runId))
        throw new AgentError('input_pending');
      this.active(input.owner, String(run.origin_command_id), input.runId);
      if (canCommitFinalFiles(this, input)) {
        registerFinalFiles(this, input, register);
      }
      // A recorded Tool outcome_unknown can be explained by a completed reply.
      // It remains unknown in the original Execution; completion never resolves
      // its external effect or releases resources still owned by a Job.
      if (
        this.row(
          "SELECT id FROM execution WHERE run_id=? AND (state IN ('planned','dispatching','running') OR (state='outcome_unknown' AND kind!='tool'))",
          input.runId,
        )
      )
        throw new AgentError('execution_unsettled');
      this.requirements(
        parse(run.requirements_json) as unknown as RequirementRef[],
        input.requirements,
        'completion',
      );
    }
    this.run(
      'UPDATE run SET status=?,is_active=0,finished_at=?,reason=? WHERE id=?',
      status,
      Date.now(),
      userStopped ? 'cancel_requested' : (input.reason ?? null),
      input.runId,
    );
    if (status !== 'completed')
      closeOutstandingAsyncQuestions(
        this,
        input.expectedStoreId,
        String(run.session_id),
        input.runId,
      );
    this.event(String(run.session_id), String(input.runId), 'run.finished');
    if (status === 'completed') registerChildBatchSummary(this, input.runId);
    const turnContext = input.turnContext;
    if (turnContext && turnContext.contextSelectionId === run.context_selection_id)
      saveTurnContext(this, input.expectedStoreId, input.runId, turnContext);
    else if (input.deferTurnContext)
      recordPendingTurnContext(
        this,
        input.expectedStoreId,
        input.runId,
        String(run.session_id),
        String(run.context_selection_id),
      );
    return this.runRecord(this.row('SELECT * FROM run WHERE id=?', input.runId)!);
  }
  /** Shared by ordinary and provisional creation. Callers own the write transaction. */
  createSessionInTransaction(
    input: Parameters<Store['createSession']>[0],
    desktopShell?: Parameters<Store['createSession']>[1],
  ) {
    const storeId = this.identity(input.expectedStoreId);
    if (input.firstInputCommandId === input.commandId)
      throw new AgentError('invalid_input_request');
    const request = {
      kind: 'session.create',
      workspaceId: input.workspaceId,
      title: input.title,
      ...(input.firstInputCommandId !== undefined
        ? { firstInputCommandId: input.firstInputCommandId }
        : {}),
    };
    const digest = hash(request);
    const prior = this.row('SELECT * FROM command WHERE id=?', input.commandId);
    if (prior) {
      if (
        prior.request_digest !== digest ||
        prior.session_id !== input.sessionId ||
        prior.subject_id !== input.subjectId
      )
        throw new AgentError('command_conflict');
      return this.session(this.row('SELECT * FROM session WHERE id=?', input.sessionId)!);
    }
    const workspace = this.row('SELECT metadata_json FROM workspace WHERE id=?', input.workspaceId);
    if (!workspace) throw new AgentError('workspace_not_found');
    if (workspaceRemoval(workspace.metadata_json)) throw new AgentError('workspace_removed');
    this.run(
      'INSERT INTO session(id,workspace_id,root_id,title,context_selection_id) VALUES(?,?,?,?,?)',
      input.sessionId,
      input.workspaceId,
      input.sessionId,
      input.title,
      randomUUID(),
    );
    bindDesktopShell(this, storeId, input.sessionId, desktopShell);
    this.insertCommand(input, request, digest, 'applied', { sessionId: input.sessionId });
    this.event(input.sessionId, input.sessionId, 'session.created');
    return this.session(this.row('SELECT * FROM session WHERE id=?', input.sessionId)!);
  }
  /** Admission and startup handoff share the caller's write transaction. */
  acceptCommandInTransaction(
    input: AcceptCommandInput,
    beforeRun?: Parameters<Store['acceptCommand']>[1],
  ) {
    this.identity(input.expectedStoreId);
    const digest = hash(input.request as unknown as Json);
    const prior = this.row('SELECT * FROM command WHERE id=?', input.commandId);
    if (prior) {
      assertFirstInputAdmission(this, input, beforeRun);
      if (
        prior.request_digest !== digest ||
        prior.session_id !== input.sessionId ||
        prior.subject_id !== input.subjectId
      )
        throw new AgentError('command_conflict');
      if (prior.status === 'accepted') closeReconciledHistory(this, input);
      return this.command(prior);
    }
    const session = this.row('SELECT * FROM session WHERE id=?', input.sessionId);
    if (!session || session.delete_requested) throw new AgentError('session_not_found');
    const inputBinding = validateInputAdmission(this, input, false, beforeRun);
    if (input.request.kind === 'input.steer' && input.request.queuedInputCommandId) {
      const targetId = input.request.queuedInputCommandId;
      this.run(
        "UPDATE command SET status='rejected',cancelled=1,cancel_requested_at=?,receipt_json=? WHERE id=?",
        Date.now(),
        canonicalJson({ outcome: 'steered_before_apply', steerCommandId: input.commandId }),
        targetId,
      );
      this.event(input.sessionId, targetId, 'input.withdrawn');
    }
    closeReconciledHistory(this, input);
    validateMessageEdit(this, input, session);
    this.insertCommand(input, input.request as unknown as Json, digest, 'accepted', {
      commandId: input.commandId,
    });
    if (!inputBinding)
      this.run(
        'UPDATE command SET input_context_selection_id=? WHERE id=?',
        session.context_selection_id,
        input.commandId,
      );
    if (inputBinding)
      this.run(
        'UPDATE command SET input_target_run_id=?,input_context_selection_id=?,after_run_id=?,root_work_command_id=COALESCE(?,root_work_command_id),root_work_seq=COALESCE(?,root_work_seq) WHERE id=?',
        inputBinding.targetRunId,
        inputBinding.contextSelectionId,
        inputBinding.afterRunId,
        inputBinding.rootWorkCommandId,
        inputBinding.rootWorkSeq,
        input.commandId,
      );
    if (session.parent_id !== null) {
      const actual = this.childCarrier(
        this.row('SELECT * FROM command WHERE id=?', input.commandId)!,
      );
      const carrier =
        actual &&
        this.row(
          'SELECT e.*,c.subject_id FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE e.id=?',
          actual.id!,
        );
      if (
        !carrier ||
        carrier.subject_id !== input.subjectId ||
        carrier.origin_store_id !== input.expectedStoreId ||
        carrier.cancel_requested ||
        !['dispatching', 'running'].includes(String(carrier.state))
      )
        throw new AgentError('child_not_active');
      this.run(
        'UPDATE command SET root_work_command_id=?,root_work_seq=? WHERE id=?',
        carrier.root_work_command_id,
        carrier.root_work_seq,
        input.commandId,
      );
    }
    this.event(input.sessionId, input.commandId, 'command.accepted');
    return this.command(this.row('SELECT * FROM command WHERE id=?', input.commandId)!);
  }
  allocateSessionSequence(id: string): void {
    // Do not admit new work or a rename between the idle check and Git settlement.
    const session = this.row(
      `SELECT next_seq, EXISTS(SELECT 1 FROM startup_worktree a WHERE a.session_id=s.root_id
        AND a.state='accepted' AND json_type(a.evidence_json,'$.storageRemoval')='text'
        AND json_type(a.evidence_json,'$.storageSessionRevision')='text') AS removing
        FROM session s WHERE s.id=?`,
      id,
    )!;
    if (session.removing) throw new AgentError('execution_root_remove_pending');
    if (BigInt(session.next_seq!) >= 9223372036854775807n)
      throw new AgentError('sequence_exhausted');
    this.run('UPDATE session SET next_seq=next_seq+1 WHERE id=?', id);
  }
  insertCommand(
    input: Pick<AcceptCommandInput, 'expectedStoreId' | 'commandId' | 'sessionId' | 'subjectId'>,
    request: Json,
    digest: string,
    status: string,
    receipt: Json,
  ): void {
    {
      const startup = this.row(
        'SELECT session_id,subject_id,origin_store_id,state FROM startup_worktree WHERE command_id=?',
        input.commandId,
      );
      if (
        startup &&
        ((request as { kind?: string }).kind !== 'run.start' ||
          startup.state !== 'accepted' ||
          startup.session_id !== input.sessionId ||
          startup.subject_id !== input.subjectId ||
          startup.origin_store_id !== input.expectedStoreId)
      )
        throw new AgentError('command_conflict');
    }
    this.allocateSessionSequence(input.sessionId);
    const session = this.row('SELECT * FROM session WHERE id=?', input.sessionId);
    if (!session) throw new AgentError('session_not_found');
    this.run(
      'INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq,target_command_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      input.commandId,
      input.sessionId,
      session.next_seq,
      (request as { kind: string }).kind,
      input.subjectId,
      digest,
      commandText(this, input.commandId, request),
      status,
      canonicalJson(receipt),
      this.metadata().storeId,
      input.commandId,
      session.next_seq,
      (request as { targetCommandId?: string }).targetCommandId ?? null,
    );
    const value = request as { kind?: string; files?: Json };
    if (
      ['run.start', 'input.steer', 'input.follow_up'].includes(value.kind ?? '') &&
      value.files !== undefined
    )
      admitInputFiles(this, input, value.files, input.commandId);
  }
}
