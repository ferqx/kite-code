import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { isImageObservation } from '../../execution/image-window';
import { canonicalJson } from '../../json';
import { bodyReference } from '../../model-body';
import { recordedTokenUsage } from '../../token-usage';
import { assertFileEditBatchMember, coveredFileEdit, fileEditBatchSeal } from '../file-edit-batch';
import type {
  AcceptCommandInput,
  CancelCommandInput,
  DispatchInput,
  FinishExecutionInput,
  OwnedWrite,
  PlanExecutionInput,
  Store,
} from '../port';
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
  USER_STOPPED_UNDISPATCHED_TOOL,
} from '../types';
import { markStorageTransactionUnconfirmed } from '../worker/error';
import { acceptAgentInput, applyAgentCommand, interruptAgent } from './agent-input-operations';
import {
  getAgentMessage,
  listAgentMessages,
  queueAgentMessage,
  readAgentMessageTarget,
  receiveAgentMessages,
  settleAgentMessages,
} from './agent-mail-operations';
import {
  acceptedAgentReportPositionSql,
  readOriginalAgentReport,
  readPublicMessageEntries,
  readPublicMessages,
  readPublicMessageWindow,
} from './agent-result-display';
import { callArtifact } from './artifact-operations';
import {
  dispatchAuthorizationCheck,
  ensureAuthorizationCheck,
  finishAuthorizationCheck,
  getAuthorizationCheck,
  invalidateAuthorizationCheck,
  persistAuthorizationCheckPartial,
  prepareAuthorizationCheck,
  verifyAuthorizationCheckDispatch,
} from './authorization-check';
import {
  autoAuthorizationContext,
  resolveAutoAuthorization,
  resolveShellAuthorization,
  resolveWorktreeAuthorization,
} from './authorization-policy-evidence';
import { executionAuthorizationObservation } from './authorization-review';
import { readBackgroundExecutions } from './background-directory';
import {
  cancel,
  cancelWorkBody,
  recordStoppedTools,
  undispatchedToolSettlement,
  userStopCommand,
} from './cancel-operations';
import { verifyFirstActivation } from './child-first-activation';
import {
  activateChildRun,
  assertCurrentChildPurpose,
  assertCurrentExecutionPurpose,
  ensureAgent,
  inspectChildSettlement,
} from './child-operations';
import {
  confirmCancelledAgentStart,
  getAgentSummary,
  listAgentEvents,
  listAgentSummaries,
  listRunAgentWaitRefs,
  listStableAgents,
  readAgentTargets,
  readRunAgentWaitRefs,
} from './child-query-operations';
import { compressionDisplay, readCompressionStateMessages } from './compression-display';
import {
  beginCompression,
  commitCompression,
  getCompressionOrigin,
  publishedCompressionUsage,
  resetCompression,
  verifyCompressionModel,
} from './compression-operations';
import { readForkModel, readForkOrigin } from './context-lineage';
import {
  applyMessageEdit,
  callContextSelection,
  conversationHistoryWhere,
  validateMessageEdit,
} from './context-selection-operations';
import { readConversationOutputs } from './conversation-outputs';
import {
  bindDesktopShell,
  readDesktopShellPreference,
  readSessionDesktopShell,
  saveDesktopShellPreference,
} from './desktop-shell';
import {
  readDesktopWorktreeDirectory,
  saveDesktopWorktreeDirectory,
} from './desktop-worktree-settings';
import { publishedSessionCreation, readDirectory } from './directory';
import { assertDispatchReadSet } from './dispatch-read-set';
import type { Database, Statement } from './driver';
import { readExecutionEvidence } from './execution-evidence';
import {
  assertNoExecutionGroupFence,
  readExecutionGroupSafetySnapshot,
} from './execution-group-safety';
import { callExtension } from './extension-operations';
import { readForkNamespacePage } from './fork-namespaces';
import { forkSession, getMessageOrigin, readConversationOrigins } from './fork-operations';
import {
  prepareForkReadonlySources,
  readForkSourceMessage,
  readForkSourceProjection,
} from './fork-readonly-sources';
import { readForkRecordSources } from './fork-record-sources';
import { readHistoricallyConfirmedImageMembers } from './historical-image-members';
import { verifyHostControlDispatch, verifyHostControlReads } from './host-control-dispatch';
import { callHostMutation } from './host-mutation-operations';
import { type HumanInputPage, humanInputDisplay } from './human-input-display';
import {
  beginHumanInputProcessing,
  decideHumanInput,
  humanInputInterpretation,
  readHumanWorkEligibility,
  readHumanWorkState,
  recordHumanCommandRejection,
  registerHumanCommand,
  registerHumanInput,
} from './human-work-control';
import { assertHumanRunHandoff, handoffHumanRun } from './human-work-handoff';
import {
  admitInputFiles,
  getInputFileImport,
  registerInputFileImport,
  releaseInputFileImport,
} from './input-file-imports';
import {
  applyInput,
  assertFirstInputAdmission,
  assertInputBoundary,
  listPendingInputs,
  validateInputAdmission,
} from './input-operations';
import { getWorkingInput, getWorkingInputRoot, registerWorkingInput } from './input-working-files';
import {
  callInteraction,
  closeUndispatchedApprovalAfterFailure,
  interactionRecord,
  verifyInteractionDispatch,
} from './interaction-operations';
import {
  dispatchInternalModel,
  ensureInternalModel,
  finishInternalModel,
  persistInternalModelPartial,
} from './internal-model';
import { callJob, finishJobDelivery } from './job-operations';
import { callJobReconciliation } from './job-reconcile-operations';
import {
  applyJobReport,
  childReportCarrier,
  listPendingJobReports,
  registerJobReport,
  runnableCommandPredicate,
  verifyJobReportRecovery,
} from './job-report-operations';
import { readMessageChanges } from './message-changes';
import { prepareMessageEditAttachments } from './message-edit-attachments';
import { verifyModelBody } from './model-body';
import { modelFirstOutput } from './model-first-output';
import { getModelInputSnapshot, listModelInputs } from './model-input-operations';
import {
  getModelOutputSnapshot,
  modelOutputOf,
  readModelOutputIndex,
  verifyModelOutput,
} from './model-output';
import {
  assertMutationIntent,
  commitMutationCheck,
  listMutationFacts,
  registerMutationIntent,
  settleMutation,
} from './mutation-operations';
import {
  listOutputLibrary,
  outputCollectionOperation,
  outputCollectionWorkSequence,
  registerOutputCollectionAtTerminal,
  registerTextOutputAtTerminal,
} from './output-collection';
import { OutputFileIndex, outputChangeRunId } from './output-file-index';
import {
  assertManualCompressionHistoryReady,
  hasUnknownOwnerEffects,
  independentOwnerInput,
  listPendingOutputCollectionCommands,
  ordinaryOwnerInput,
  outputCollectionCandidate,
} from './owner-dispatch';
import { getPendingInputQueue, mutatePendingInputQueue } from './pending-input-queue';
import { callPermissionGrant, verifyPermissionGrantDispatch } from './permission-grants';
import { drizzle } from './queries';
import { closeReconciledHistory } from './reconciliation-admission';
import { RecoveryAudit } from './recovery-audit';
import { assertContextRefreshPlan } from './recovery-audit-validation';
import { matchesStoppedModelProof, stoppedModelHistory } from './recovery-history';
import { recoverSession } from './recovery-operations';
import { initializeRunRecord } from './requirement-initialization';
import { registerRunRequirements } from './requirement-operations';
import { assertRequirementReadSet } from './requirement-read-set';
import { readRunExecutionSafetySnapshot } from './run-execution-safety';
import { callRunResume } from './run-resume-operations';
import { storageMeta } from './schema';
import {
  finalizeSessionExecutionRoot,
  getSessionExecutionRoot,
  getSessionExecutionRootPreparation,
  listSessionExecutionRoots,
  prepareSessionExecutionRoot,
} from './session-execution-root';
import { callSessionExport } from './session-export';
import { readFirstSessionRun } from './session-first-run';
import {
  getSessionLogs,
  messageChangePayload,
  sessionLogEnvelope,
  unwrapChangePayload,
} from './session-logs';
import { manageSession } from './session-management-operations';
import { readLatestBusinessModelPreference } from './session-model-preference';
import { reconcileSession } from './session-reconciliation';
import { claimAutomaticSessionTitle } from './session-title-operations';
import {
  bindAutomaticSessionTitle,
  closeAutomaticSessionTitle,
  publishAutomaticSessionTitle,
  readAutomaticSessionTitlePublication,
} from './session-title-publication';
import {
  admitStartupWorktree,
  adoptStartupWorktreeMessage,
  advanceStartupWorktree,
  cancelStartupWorktree,
  commitStartupWorktree,
  getStartupWorktree,
  getStartupWorktreeWorkingInputs,
  isAcceptedStartupWorktreeRoot,
  listStartupWorktrees,
  recordStartupWorkingInputStaging,
  reserveStartupWorktree,
} from './startup-worktree';
import { recordTrajectoryFact, type VerificationTrajectoryFact } from './trajectory-facts';
import { openTrajectory, readTrajectoryBinding, readTrajectoryEvents } from './trajectory-reader';
import {
  contextObservationRevision,
  listPendingTurnContexts,
  readForkContextSource,
  readPendingTurnContext,
  readSavedTurnContext,
  recordPendingTurnContext,
  saveTurnContext,
  settlePendingTurnContext,
  turnContextModel,
} from './turn-context-estimates';
import {
  readWorkspaceRemoval,
  removeWorkspace,
  sessionHistoryCollectedAt,
  workspaceRemoval,
} from './workspace-removal';
import { UnstartedSqliteWrite } from './write-lock';

type Input = {
  modelOutput?: import('../../model-output').ModelOutputReference;
  reasoning?: string;
  firstOutput?: 'content' | 'reasoning' | 'tool_calls';
} & OwnedWrite &
  AcceptCommandInput &
  PlanExecutionInput &
  Omit<DispatchInput, 'requirements'> &
  Omit<FinishExecutionInput, 'status'> &
  CancelCommandInput & {
    id: string;
    rootUri: string;
    name: string;
    workspaceId: string;
    title: string;
    firstInputCommandId?: string;
    reason: string;
    needsReview?: boolean;
    configuration: Json;
    requirements: RequirementRef[] & RequirementEvaluation[];
    runId: string | null;
    after: string;
    limit?: number;
    afterId?: string;
    sessionIds?: string[];
    content: string;
    status: ExecutionRecord['status'] | RunRecord['status'];
  };
type Row = Record<string, string | number | bigint | null>;

type AgentSpawnBatch = { callId: string; executionId?: string }[];
const agentSpawnViewBytes = 256 * 1024;
const compressionResetRunSql = `EXISTS(
  SELECT 1 FROM command
  WHERE command.id=run.origin_command_id AND command.session_id=run.session_id
    AND command.origin_store_id=run.origin_store_id AND command.kind='context.compression.reset'
)`;

const agentSpawnCalls = `
  CASE WHEN kind='model' AND state='succeeded' AND dispatched=1
    AND run_id IS NOT NULL AND origin_store_id=?
    AND json_valid(decision_source_json) AND json_valid(result_json)
    AND json_extract(decision_source_json,'$.kind')='model_request'
    AND json_type(decision_source_json,'$.toolBindings')='array'
    AND (SELECT CASE WHEN count(*)=1 THEN max(
           json_extract(decision_source_json,binding.fullkey||'.version')='1'
           AND json_extract(decision_source_json,binding.fullkey||'.extensionId')='builtin.task'
         ) END
         FROM json_each(decision_source_json,'$.toolBindings') binding
         WHERE json_extract(decision_source_json,binding.fullkey||'.id')='task.spawn')=1
    THEN (
      SELECT json_group_array(json_array(
        CASE WHEN typeof(call_id)='text' AND length(CAST(call_id AS BLOB)) BETWEEN 1 AND 512
          THEN call_id END,
        CASE WHEN typeof(tool_name)='text' AND tool_name<>'' THEN tool_name='task.spawn' END,
        CASE WHEN tool_name='task.spawn' THEN (
          SELECT CASE WHEN count(*)=1 THEN min(tool.id) END
          FROM execution tool
          WHERE tool.run_id=execution.run_id AND tool.step_id=execution.step_id
            AND tool.call_id=calls.call_id AND tool.kind='tool'
            AND tool.adapter_id='task.spawn' AND tool.definition_version='1'
            AND tool.origin_store_id=execution.origin_store_id AND tool.session_id=execution.session_id
            AND tool.root_work_command_id=execution.root_work_command_id
            AND tool.root_work_seq=execution.root_work_seq
            AND length(CAST(tool.id AS BLOB)) BETWEEN 1 AND 128
            AND json_valid(tool.decision_source_json)
            AND json_extract(tool.decision_source_json,'$.kind')='model_decision'
            AND json_extract(tool.decision_source_json,'$.modelExecutionId')=execution.id
        ) END
      ) ORDER BY ordinal)
      FROM (
        SELECT CAST(call.key AS INTEGER) AS ordinal,
          CASE WHEN call.type='object' THEN json_extract(call.value,'$.id') END AS call_id,
          CASE WHEN call.type='object' THEN json_extract(call.value,'$.name') END AS tool_name
        FROM json_each(CASE
          WHEN json_type(result_json,'$.modelOutput') IS NULL
            AND json_type(result_json,'$.toolCalls')='array'
            AND json_array_length(result_json,'$.toolCalls') BETWEEN 2 AND 200
            THEN result_json -> '$.toolCalls'
          WHEN json_extract(result_json,'$.modelOutput.kind')='model_output'
            AND json_extract(result_json,'$.modelOutput.version')=1
            AND json_type(result_json,'$.modelOutput.complete')='true'
            AND json_extract(result_json,'$.modelOutput.head.scope.kind')='execution'
            AND json_extract(result_json,'$.modelOutput.head.scope.id')=execution.id
            AND json_extract(result_json,'$.modelOutput.head.sessionId')=execution.session_id
            AND json_extract(result_json,'$.modelOutput.head.storeId')=execution.origin_store_id
            AND json_type(result_json,'$.modelToolCalls')='array'
            AND json_array_length(result_json,'$.modelToolCalls') BETWEEN 2 AND 200
            AND json_array_length(result_json,'$.modelToolCalls')=
              json_extract(result_json,'$.modelOutput.toolCallCount')
            THEN result_json -> '$.modelToolCalls'
        END) call
      ) calls
    ) END AS agent_spawn_calls`;

/** Preserve the sealed call order and reveal a Tool identity only when its exact owner agrees. */
function agentSpawnBatches(value: Row[string] | undefined): AgentSpawnBatch[] | undefined {
  if (typeof value !== 'string') return;
  const calls = parse(value);
  if (!Array.isArray(calls) || calls.length < 2) return;
  const batches: AgentSpawnBatch[] = [];
  const seen = new Set<string>();
  let batch: AgentSpawnBatch = [];
  for (const call of calls) {
    if (!Array.isArray(call)) return;
    const [callId, spawn, executionId] = call;
    if (typeof callId !== 'string' || callId.includes('\0') || seen.has(callId)) return;
    seen.add(callId);
    if (spawn === 1) {
      batch.push({ callId, ...(typeof executionId === 'string' ? { executionId } : {}) });
    } else {
      if (spawn !== 0) return;
      if (batch.length > 1) batches.push(batch);
      batch = [];
    }
  }
  if (batch.length > 1) batches.push(batch);
  return batches.length ? batches : undefined;
}

export class SqliteOperations {
  private requestId: number | undefined;
  readonly db: Database;
  readonly readonly: boolean;
  private readonly statements = new Set<Statement>();
  readonly recoveryAudit: RecoveryAudit;
  readonly outputFileIndex: OutputFileIndex;
  readonly hasStartupWorktrees: boolean;
  readonly hasTurnContextEstimates: boolean;
  readonly hasPendingTurnContext: boolean;
  constructor(db: Database, readOnly: boolean) {
    this.db = this.timedDatabase(db);
    this.readonly = readOnly;
    this.hasStartupWorktrees = !!this.row(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='startup_worktree'",
    );
    this.hasTurnContextEstimates = !!this.row(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='turn_context_estimate'",
    );
    this.hasPendingTurnContext = !!this.row(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='pending_turn_context'",
    );
    this.recoveryAudit = new RecoveryAudit(this);
    this.outputFileIndex = new OutputFileIndex(this);
    if (!readOnly && this.recoveryAudit.available) this.tx(() => {});
    this.outputFileIndex.initialize();
  }
  private sqlDurationMs = 0;
  private commitMs: number | undefined;
  eventWritten = false;
  private mayWaitForWriter = false;
  private transactionFailure: Error | undefined;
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
  }
  getTiming(): { sqlDurationMs: number; commitMs?: number } {
    return {
      sqlDurationMs: this.sqlDurationMs,
      ...(this.commitMs === undefined ? {} : { commitMs: this.commitMs }),
    };
  }
  /** Worker operations return materialized values; no native statement crosses an ACK. */
  releaseStatements(): void {
    for (const statement of this.statements) {
      statement.finalize();
      this.statements.delete(statement);
    }
  }
  private timedDatabase(database: Database): Database {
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
  row(sql: string, ...args: (string | number | bigint | null)[]): Row | null {
    // Operation-owned statements are finalized before ACK; do not cache finalized wrappers.
    const query = this.db.prepare<Row, (string | number | bigint | null)[]>(sql);
    (query as typeof query & { safeIntegers(value: boolean): typeof query }).safeIntegers(true);
    return query.get(...args);
  }
  rows(sql: string, ...args: (string | number | bigint | null)[]): Row[] {
    const query = this.db.prepare<Row, (string | number | bigint | null)[]>(sql);
    (query as typeof query & { safeIntegers(value: boolean): typeof query }).safeIntegers(true);
    return query.all(...args);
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
      const run = this.row('SELECT * FROM run WHERE id=? AND session_id=?', runId, session.id!);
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
          'SELECT * FROM execution WHERE id=? AND session_id=?',
          parentId,
          session.id!,
        );
        if (!parent) throw new AgentError('invalid_operation_parent');
        if (parent.run_id !== null) {
          const run = this.row(
            'SELECT * FROM run WHERE id=? AND session_id=?',
            parent.run_id!,
            session.id!,
          );
          start = run && this.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
          break;
        }
        parentId = parent.parent_execution_id === null ? null : String(parent.parent_execution_id);
      }
      if (!start && !visited.size) {
        const run = this.row('SELECT * FROM run WHERE session_id=? AND is_active=1', session.id!);
        start = run && this.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
      }
    }
    if (!start) return null;
    if (start.kind === 'job.report' || start.kind === 'job.report.continue')
      return childReportCarrier(this, start);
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
        (deadline.deadline_at === null || BigInt(deadline.deadline_at!) <= BigInt(Date.now()))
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
        'SELECT * FROM run WHERE id=? AND session_id=?',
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
      const execution = this.row('SELECT * FROM execution WHERE id=?', current);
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
    if (
      BigInt(
        this.row('SELECT last_change_cursor FROM storage_meta WHERE singleton=1')!
          .last_change_cursor!,
      ) >= 9223372036854775807n
    )
      throw new AgentError('sequence_exhausted');
    this.run('UPDATE storage_meta SET last_change_cursor=last_change_cursor+1 WHERE singleton=1');
    const envelope = sessionLogEnvelope(this, session, object, type, payload);
    const occurredAt = (envelope as { occurredAt: number }).occurredAt;
    this.run(
      'INSERT INTO change_event(cursor,scope_session_id,object_id,revision,type,payload_json,trajectory_fact_json) SELECT last_change_cursor,?,?,0,?,?,? FROM storage_meta WHERE singleton=1',
      session,
      object,
      type,
      canonicalJson(envelope),
      recordTrajectoryFact(this, session, object, type, occurredAt, verification),
    );
    this.outputFileIndex.note(session, object, type);
    this.eventWritten = true;
  }
  metadata() {
    const selected = drizzle(this.db)
      .select()
      .from(storageMeta)
      .where(eq(storageMeta.singleton, 1))
      .get()!;
    const row = this.row('SELECT * FROM storage_meta WHERE singleton=1')!;
    if (selected.storeId !== row.store_id) throw new AgentError('metadata_conflict');
    const engine = this.row('SELECT sqlite_version() AS version,sqlite_source_id() AS source')!;
    return {
      storeId: String(row.store_id),
      formatMajor: Number(row.format_major),
      replayFloor: String(row.replay_floor),
      lastChangeCursor: String(row.last_change_cursor),
      engine: { version: String(engine.version), sourceId: String(engine.source) },
    };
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
      const runId = String(run.id);
      if (visited.size >= 64 || visited.has(runId)) return;
      visited.add(runId);
      const command = this.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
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
            ? this.row('SELECT * FROM execution WHERE id=?', request.executionId)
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
        const parent = this.row('SELECT * FROM run WHERE id=?', request.parentRunId);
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
      const carrier = this.row('SELECT * FROM execution WHERE id=?', carrierId);
      const session = this.row('SELECT * FROM session WHERE id=?', run.session_id!);
      const source = carrier
        ? this.row('SELECT * FROM command WHERE id=?', carrier.origin_command_id!)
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
          `SELECT r.* FROM run r JOIN execution p ON p.id=? AND p.child_session_id=r.session_id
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
        verifyFirstActivation(this, carrier, command);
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

  private runState(row: Row) {
    const reportPosition =
      row.agent_report_position === undefined && String(row.origin_command_id).startsWith('report-')
        ? this.row(
            `SELECT ${acceptedAgentReportPositionSql('run')} AS agent_report_position FROM run WHERE id=?`,
            row.id!,
          )?.agent_report_position
        : row.agent_report_position;
    const report = parse(reportPosition) as Record<string, Json> | null;
    return {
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
  private runModelConfiguration(value: Row[string] | undefined): Json {
    if (typeof value !== 'string') return null;
    const manifest = parse(value);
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
    const original =
      snapshot.kind === 'human_input_processing' ? snapshot.originalConfiguration : snapshot;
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
    const projected = { version: 1, digest: original.digest, configuration: { models } };
    return {
      modelId,
      snapshot:
        snapshot.kind === 'human_input_processing'
          ? { kind: 'human_input_processing', originalConfiguration: projected }
          : projected,
    };
  }
  private executionState(row: Row, projectedResult?: Json): SessionStateExecution {
    const graphicalShellReview = row.graphical_shell_review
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
      ...(graphicalShellReview
        ? { authorization: { dispatched: false, check: graphicalShellReview } }
        : row.kind === 'tool' ||
            (row.kind === 'model' && row.retry != null) ||
            (row.kind === 'job' &&
              row.parent_execution_id !== null &&
              row.adapter_id === 'builtin.mcp.sources/mcp.auth.login' &&
              row.definition_version === '1')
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
            ) as unknown as import('../types').ChildConfiguration),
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
  message(row: Row, inputPage?: HumanInputPage): MessageRecord {
    const source = parse(row.source_json) as Record<string, Json>;
    const compression = compressionDisplay(this, row, source);
    const humanInput = humanInputDisplay(this, row, source, inputPage);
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
      ...(humanInput ? { humanInput } : {}),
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
      `SELECT object_id,payload_json FROM change_event WHERE cursor IN (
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
  call(method: string, args: unknown[]): unknown {
    const input = args[0] as Input;
    switch (method) {
      case 'getModelOutputSnapshot':
        return getModelOutputSnapshot(
          this,
          args[0] as Parameters<Store['getModelOutputSnapshot']>[0],
        );
      case 'readModelOutputIndex':
        return readModelOutputIndex(this, args[0] as Parameters<Store['readModelOutputIndex']>[0]);
      case 'getModelInputSnapshot':
        return getModelInputSnapshot(
          this,
          args[0] as Parameters<Store['getModelInputSnapshot']>[0],
        );
      case 'readForkNamespacePage':
        return readForkNamespacePage(
          this,
          args[0] as Parameters<Store['readForkNamespacePage']>[0],
        );
      case 'readSessionExportText':
      case 'beginSessionExport':
      case 'readSessionExportPage':
      case 'verifySessionExport':
        return callSessionExport(
          this,
          method,
          args[0] as Parameters<Store['readSessionExportPage']>[0],
        );
      case 'listModelInputs':
        return listModelInputs(this, args[0] as Parameters<Store['listModelInputs']>[0]);
      case 'initializeRunRecord':
        return initializeRunRecord(this, args[0] as Parameters<Store['initializeRunRecord']>[0]);
      case 'verifyRunResume':
      case 'readRunResumeExecutionPage':
      case 'beginRunResume':
      case 'commitRunResume':
      case 'releaseRunResumeLease':
      case 'retireUnsentModelForContextRefresh':
      case 'beginRunRequirementsInitialization':
        return callRunResume(this, method, args[0]);
      case 'registerRunRequirements':
        return registerRunRequirements(
          this,
          args[0] as Parameters<Store['registerRunRequirements']>[0],
        );
      case 'beginHostMutation':
      case 'finishHostMutation':
      case 'readHostControl':
      case 'getHostMutation':
        return callHostMutation(this, method, args);
      case 'ensureInternalModel':
        return ensureInternalModel(this, args[0] as Parameters<Store['ensureInternalModel']>[0]);
      case 'dispatchInternalModel':
        return dispatchInternalModel(
          this,
          args[0] as Parameters<Store['dispatchInternalModel']>[0],
        );
      case 'persistInternalModelPartial':
        return persistInternalModelPartial(
          this,
          args[0] as Parameters<Store['persistInternalModelPartial']>[0],
        );
      case 'finishInternalModel':
        return finishInternalModel(this, args[0] as Parameters<Store['finishInternalModel']>[0]);
      case 'ensureAuthorizationCheck':
        return ensureAuthorizationCheck(
          this,
          args[0] as Parameters<Store['ensureAuthorizationCheck']>[0],
        );
      case 'resolveAutoAuthorization':
        return resolveAutoAuthorization(
          this,
          args[0] as Parameters<Store['resolveAutoAuthorization']>[0],
        );
      case 'resolveWorktreeAuthorization':
        return resolveWorktreeAuthorization(
          this,
          args[0] as Parameters<Store['resolveWorktreeAuthorization']>[0],
        );
      case 'resolveShellAuthorization':
        return resolveShellAuthorization(
          this,
          args[0] as Parameters<Store['resolveShellAuthorization']>[0],
        );
      case 'readExecutionEvidence':
        return readExecutionEvidence(
          this,
          args[0] as Parameters<Store['readExecutionEvidence']>[0],
        );
      case 'prepareAuthorizationCheck':
        return prepareAuthorizationCheck(
          this,
          args[0] as Parameters<Store['prepareAuthorizationCheck']>[0],
        );
      case 'dispatchAuthorizationCheck':
        return dispatchAuthorizationCheck(
          this,
          args[0] as Parameters<Store['dispatchAuthorizationCheck']>[0],
        );
      case 'persistAuthorizationCheckPartial':
        return persistAuthorizationCheckPartial(
          this,
          args[0] as Parameters<Store['persistAuthorizationCheckPartial']>[0],
        );
      case 'finishAuthorizationCheck':
        return finishAuthorizationCheck(
          this,
          args[0] as Parameters<Store['finishAuthorizationCheck']>[0],
        );
      case 'getAuthorizationCheck':
        return getAuthorizationCheck(
          this,
          args[0] as Parameters<Store['getAuthorizationCheck']>[0],
        );
      case 'invalidateAuthorizationCheck':
        return invalidateAuthorizationCheck(
          this,
          args[0] as Parameters<Store['invalidateAuthorizationCheck']>[0],
        );
      case 'inspectChildSettlement':
        return inspectChildSettlement(
          this,
          args[0] as Parameters<Store['inspectChildSettlement']>[0],
        );
      case 'activateChildRun':
        return activateChildRun(this, args[0] as Parameters<Store['activateChildRun']>[0]);
      case 'registerArtifact':
      case 'getArtifactReference':
      case 'getModelBodyParts':
      case 'listWebSearchEvidenceReferences':
      case 'getLegacyReviewArtifactReference':
        return callArtifact(this, method, args, this.requestId);
      case 'registerInputFileImport':
        return registerInputFileImport(
          this,
          args[0] as Parameters<Store['registerInputFileImport']>[0],
        );
      case 'getInputFileImport':
        return getInputFileImport(this, args[0] as Parameters<Store['getInputFileImport']>[0]);
      case 'releaseInputFileImport':
        return releaseInputFileImport(
          this,
          args[0] as Parameters<Store['releaseInputFileImport']>[0],
        );
      case 'getExtensionRecord':
      case 'listExtensionRecords':
      case 'writeExtensionRecord':
      case 'ensureOperation':
      case 'getOperation':
      case 'planAction':
      case 'acceptNestedAction':
      case 'applyExtensionAction':
      case 'stopActionPreparation':
        return callExtension(this, method, args);
      case 'reconcileSession':
        return reconcileSession(this, args[0] as Parameters<Store['reconcileSession']>[0]);
      case 'recoverSession':
        return recoverSession(this, args[0] as Parameters<Store['recoverSession']>[0]);
      case 'markRunning':
      case 'appendExecutionOutput':
      case 'listExecutionOutput':
        return callJob(this, method, args);
      case 'readRunExecutionSafety':
        return readRunExecutionSafetySnapshot(
          this,
          args[0] as Parameters<Store['readRunExecutionSafety']>[0],
        );
      case 'readExecutionGroupSafety':
        return readExecutionGroupSafetySnapshot(
          this,
          args[0] as Parameters<Store['readExecutionGroupSafety']>[0],
        );
      case 'getWorkingInput':
        return getWorkingInput(this, args[0] as Parameters<Store['getWorkingInput']>[0]);
      case 'getWorkingInputRoot':
        return getWorkingInputRoot(this, input);
      case 'registerWorkingInput':
        return registerWorkingInput(this, args[0] as Parameters<Store['registerWorkingInput']>[0]);
      case 'allocateOutputCollection':
      case 'mutateOutputCollection':
      case 'getOutputCollection':
      case 'getOutputCollectorAuthorization':
      case 'queryOutputFiles':
      case 'resolveOutputFile':
      case 'removeOutputLibraryFile':
      case 'retryOutputCollection':
        return outputCollectionOperation(this, method, input);
      case 'listOutputLibrary':
        return listOutputLibrary(this, input as Parameters<Store['listOutputLibrary']>[0]);
      case 'getMetadata':
        return this.metadata();
      case 'getWorkspace': {
        const row = this.row('SELECT * FROM workspace WHERE id=?', String(args[0]));
        return !row || workspaceRemoval(row.metadata_json)
          ? null
          : { id: String(row.id), rootUri: String(row.root_uri), name: String(row.name) };
      }
      case 'removeWorkspace':
        return removeWorkspace(this, args[0] as Parameters<Store['removeWorkspace']>[0]);
      case 'getWorkspaceRemoval':
        return readWorkspaceRemoval(this, args[0] as Parameters<Store['getWorkspaceRemoval']>[0]);
      case 'listWorkspaceDirectory':
        return readDirectory(
          this,
          'workspace',
          args[0] as Parameters<Store['listWorkspaceDirectory']>[0],
        );
      case 'listBackgroundExecutions':
        return readBackgroundExecutions(
          this,
          args[0] as Parameters<Store['listBackgroundExecutions']>[0],
        );
      case 'listSessionDirectory':
        return readDirectory(
          this,
          'session',
          args[0] as Parameters<Store['listSessionDirectory']>[0],
        );
      case 'listWorkspaces':
        return this.rows(
          "SELECT id,root_uri,name FROM workspace WHERE id>? AND json_type(metadata_json,'$.removal') IS NULL ORDER BY id LIMIT ?",
          input?.afterId ?? '',
          limit(input?.limit),
        ).map((row) => ({
          id: String(row.id),
          rootUri: String(row.root_uri),
          name: String(row.name),
        }));
      case 'createWorkspace':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          const prior = this.row('SELECT * FROM workspace WHERE id=?', input.id);
          if (prior && workspaceRemoval(prior.metadata_json))
            throw new AgentError('workspace_removed');
          if (prior && (prior.root_uri !== input.rootUri || prior.name !== input.name))
            throw new AgentError('identity_conflict');
          if (!prior) {
            this.run(
              'INSERT INTO workspace(id,root_uri,name) VALUES(?,?,?)',
              input.id,
              input.rootUri,
              input.name,
            );
            this.event(null, input.id, 'workspace.created');
          }
          return { id: input.id, rootUri: input.rootUri, name: input.name };
        });
      case 'createSession':
        return this.tx(() =>
          this.createSessionInTransaction(input, args[1] as Parameters<Store['createSession']>[1]),
        );
      case 'sessionProjectInstructions': {
        const scope = args[0] as Parameters<Store['sessionProjectInstructions']>[0];
        this.identity(scope.expectedStoreId);
        const read = (): import('../../context').ContextSource[] | null => {
          if (
            !this.row(
              'SELECT 1 FROM session WHERE id=? AND workspace_id=? AND deleted_at IS NULL AND delete_requested=0',
              scope.sessionId,
              scope.workspaceId,
            )
          )
            throw new AgentError('session_not_found');
          const row = this.row(
            'SELECT sources_json FROM session_project_instructions WHERE session_id=?',
            scope.sessionId,
          );
          return row
            ? (JSON.parse(String(row.sources_json)) as import('../../context').ContextSource[])
            : null;
        };
        const saved = read();
        if (saved) return saved;
        return this.tx(() => {
          const initialized = read();
          if (initialized) return initialized;
          const original = this.row(
            `SELECT json_extract(decision_source_json,'$.sources') AS sources
             FROM execution
             WHERE session_id=? AND kind='model' AND dispatched=1
               AND json_extract(decision_source_json,'$.kind')='model_request'
               AND json_extract(decision_source_json,'$.compressionId') IS NULL
               AND json_extract(decision_source_json,'$.imageWindow.kind') IS NOT 'observation'
               AND json_type(decision_source_json,'$.sources')='array'
             ORDER BY rowid LIMIT 1`,
            scope.sessionId,
          );
          const sources = original
            ? (JSON.parse(String(original.sources)) as import('../../context').ContextSource[])
                .filter(
                  ({ id, kind }) =>
                    kind === 'project_instruction' &&
                    (id === `project:${scope.workspaceId}:AGENTS.md` ||
                      id === `project:${scope.workspaceId}:CLAUDE.md`),
                )
                .map(({ id, kind, scope, content, digest }) => ({
                  id,
                  kind,
                  scope,
                  content,
                  digest,
                  role: 'system' as const,
                }))
            : scope.initialize;
          if (!sources) return null;
          this.run(
            'INSERT INTO session_project_instructions(session_id,sources_json) VALUES(?,?)',
            scope.sessionId,
            JSON.stringify(sources),
          );
          return sources;
        });
      }
      case 'reserveStartupWorktree':
        return reserveStartupWorktree(
          this,
          ...(args as Parameters<Store['reserveStartupWorktree']>),
        );
      case 'getStartupWorktree':
        return getStartupWorktree(this, input);
      case 'listStartupWorktrees':
        return listStartupWorktrees(this, input);
      case 'isAcceptedStartupWorktreeRoot': {
        this.db.run('BEGIN');
        try {
          const result = isAcceptedStartupWorktreeRoot(
            this,
            args[0] as Parameters<Store['isAcceptedStartupWorktreeRoot']>[0],
          );
          this.db.run('COMMIT');
          return result;
        } catch (error) {
          return this.rollback(error);
        }
      }
      case 'admitStartupWorktree':
        return admitStartupWorktree(this, args[0] as Parameters<Store['admitStartupWorktree']>[0]);
      case 'advanceStartupWorktree':
        return advanceStartupWorktree(
          this,
          args[0] as Parameters<Store['advanceStartupWorktree']>[0],
        );
      case 'commitStartupWorktree':
        return commitStartupWorktree(
          this,
          args[0] as Parameters<Store['commitStartupWorktree']>[0],
        );
      case 'cancelStartupWorktree':
        return cancelStartupWorktree(
          this,
          args[0] as Parameters<Store['cancelStartupWorktree']>[0],
        );
      case 'getStartupWorktreeWorkingInputs':
        return getStartupWorktreeWorkingInputs(
          this,
          args[0] as Parameters<Store['getStartupWorktreeWorkingInputs']>[0],
        );
      case 'recordStartupWorkingInputStaging':
        return recordStartupWorkingInputStaging(
          this,
          args[0] as Parameters<Store['recordStartupWorkingInputStaging']>[0],
        );
      case 'readDesktopShellPreference':
        return readDesktopShellPreference(this, String(args[0]));
      case 'readDesktopWorktreeDirectory':
        return readDesktopWorktreeDirectory(this, String(args[0]));
      case 'saveDesktopWorktreeDirectory':
        return saveDesktopWorktreeDirectory(
          this,
          ...(args as Parameters<Store['saveDesktopWorktreeDirectory']>),
        );
      case 'getSessionExecutionRoot':
      case 'listSessionExecutionRoots':
      case 'getSessionExecutionRootPreparation': {
        this.db.run('BEGIN');
        try {
          const result =
            method === 'listSessionExecutionRoots'
              ? listSessionExecutionRoots(
                  this,
                  args[0] as Parameters<Store['listSessionExecutionRoots']>[0],
                )
              : method === 'getSessionExecutionRoot'
                ? getSessionExecutionRoot(
                    this,
                    args[0] as Parameters<Store['getSessionExecutionRoot']>[0],
                  )
                : getSessionExecutionRootPreparation(
                    this,
                    args[0] as Parameters<Store['getSessionExecutionRootPreparation']>[0],
                  );
          this.db.run('COMMIT');
          return result;
        } catch (error) {
          return this.rollback(error);
        }
      }
      case 'prepareSessionExecutionRoot':
        return prepareSessionExecutionRoot(
          this,
          args[0] as Parameters<Store['prepareSessionExecutionRoot']>[0],
        );
      case 'saveDesktopShellPreference':
        return saveDesktopShellPreference(
          this,
          ...(args as Parameters<Store['saveDesktopShellPreference']>),
        );
      case 'readSessionDesktopShell':
        return readSessionDesktopShell(this, String(args[0]));
      case 'getSession': {
        const row = this.row('SELECT * FROM session WHERE id=?', String(args[0]));
        return row ? this.session(row) : null;
      }
      case 'listSessions':
        return this.rows(
          `SELECT s.* FROM session s WHERE s.id>? AND s.delete_requested=0 AND s.parent_id IS NULL
            AND NOT EXISTS(SELECT 1 FROM command c
              WHERE c.session_id=s.id AND c.kind='session.create' AND NOT ${publishedSessionCreation(this)})
            ORDER BY s.id LIMIT ?`,
          input?.afterId ?? '',
          limit(input?.limit),
        ).map((row) => this.session(row));
      case 'listStartupRecoveryTargets': {
        const {
          expectedStoreId,
          subjectId,
          afterId,
          limit: pageSize,
        } = args[0] as Parameters<Store['listStartupRecoveryTargets']>[0];
        this.identity(expectedStoreId);
        return this.rows(
          `WITH recoverable AS (
             SELECT r.session_id, r.id AS run_id FROM run r
             WHERE r.is_active=1 AND r.origin_store_id=?
             UNION ALL
             SELECT p.root_session_id, r.id FROM session_reconciliation p
             JOIN json_each(CASE WHEN json_valid(p.checkpoint_json) THEN p.checkpoint_json END, '$.runs') b
             JOIN run r ON r.id=json_extract(CASE WHEN b.type='object' THEN b.value END,'$.id')
               AND r.session_id=p.root_session_id
             WHERE p.store_id=? AND r.origin_store_id=p.store_id AND r.status='interrupted'
           ), queued AS (
             SELECT DISTINCT c.session_id FROM command c WHERE c.status='accepted'
               AND c.subject_id=? AND ${ordinaryOwnerInput}
           ), archives AS (
             SELECT DISTINCT child.root_id AS session_id FROM command c
             JOIN session child ON child.id=c.session_id
             WHERE c.status='accepted' AND c.cancelled=0 AND c.cancel_requested_at IS NULL
               AND c.origin_store_id=? AND c.subject_id=? AND child.delete_requested=0
               AND ${outputCollectionCandidate}
           ), targets AS (
             SELECT session_id FROM recoverable UNION SELECT session_id FROM queued
             UNION SELECT session_id FROM archives
           )
           SELECT s.id,s.owner_generation,
             (SELECT min(run_id) FROM recoverable WHERE session_id=s.id HAVING count(DISTINCT run_id)=1) AS run_id
           FROM targets t JOIN session s ON s.id=t.session_id
           JOIN command c ON c.session_id=s.id AND c.kind='session.create'
           WHERE s.id>? AND s.parent_id IS NULL AND s.root_id=s.id AND s.delete_requested=0
             AND c.subject_id=? AND c.origin_store_id=? AND (${publishedSessionCreation(this)}
               ${
                 this.hasStartupWorktrees
                   ? `OR EXISTS (
                 SELECT 1 FROM startup_worktree a JOIN command queued_input ON queued_input.session_id=a.session_id
                 WHERE a.session_id=s.id AND a.creation_command_id=c.id AND a.state='accepted'
                   AND a.origin_store_id=c.origin_store_id AND a.subject_id=c.subject_id
                   AND queued_input.origin_store_id=a.origin_store_id AND queued_input.subject_id=a.subject_id
                   AND queued_input.kind='run.start' AND queued_input.status='accepted'
               )`
                   : ''
})
           ORDER BY s.id LIMIT ?`,
          expectedStoreId,
          expectedStoreId,
          subjectId,
          expectedStoreId,
          subjectId,
          afterId,
          subjectId,
          expectedStoreId,
          limit(pageSize),
        ).map((row) => ({
          sessionId: String(row.id),
          ownerGeneration: String(row.owner_generation),
          runId: row.run_id === null ? null : String(row.run_id),
        }));
      }
      case 'ensureAgentFollowUp':
        return ensureAgent(
          this,
          args[0] as Parameters<Store['ensureAgentFollowUp']>[0],
          args[0] as Parameters<Store['ensureAgentFollowUp']>[0],
        );
      case 'getAgentSummary':
        return getAgentSummary(this, args[0] as Parameters<Store['getAgentSummary']>[0]);
      case 'confirmCancelledAgentStart':
        return confirmCancelledAgentStart(
          this,
          args[0] as Parameters<Store['confirmCancelledAgentStart']>[0],
        );
      case 'listAgentSummaries':
        return listAgentSummaries(this, args[0] as Parameters<Store['listAgentSummaries']>[0]);
      case 'listRunAgentWaitRefs':
        return listRunAgentWaitRefs(this, args[0] as Parameters<Store['listRunAgentWaitRefs']>[0]);
      case 'interruptAgent':
        return interruptAgent(this, args[0] as Parameters<Store['interruptAgent']>[0]);
      case 'acceptAgentInput':
        return acceptAgentInput(this, args[0] as Parameters<Store['acceptAgentInput']>[0]);
      case 'applyAgentCommand':
        return applyAgentCommand(this, args[0] as Parameters<Store['applyAgentCommand']>[0]);
      case 'listStableAgents':
        return listStableAgents(this, args[0] as Parameters<Store['listStableAgents']>[0]);
      case 'readAgentTargets':
        return readAgentTargets(this, args[0] as Parameters<Store['readAgentTargets']>[0]);
      case 'listAgentEvents':
        return listAgentEvents(this, args[0] as Parameters<Store['listAgentEvents']>[0]);
      case 'queueAgentMessage':
        return queueAgentMessage(this, args[0] as Parameters<Store['queueAgentMessage']>[0]);
      case 'readAgentMessageTarget':
        return readAgentMessageTarget(
          this,
          args[0] as Parameters<Store['readAgentMessageTarget']>[0],
        );
      case 'receiveAgentMessages':
        return receiveAgentMessages(this, args[0] as Parameters<Store['receiveAgentMessages']>[0]);
      case 'getAgentMessage':
        return getAgentMessage(this, args[0] as Parameters<Store['getAgentMessage']>[0]);
      case 'listAgentMessages':
        return listAgentMessages(this, args[0] as Parameters<Store['listAgentMessages']>[0]);
      case 'prepareMessageEditAttachments':
        return prepareMessageEditAttachments(this, input);
      case 'validateCommandAdmission': {
        this.db.run('BEGIN');
        try {
          this.identity(input.expectedStoreId);
          const prior = this.row('SELECT * FROM command WHERE id=?', input.commandId);
          if (prior) {
            assertFirstInputAdmission(this, input);
            if (
              prior.request_digest !== hash(input.request as unknown as Json) ||
              prior.session_id !== input.sessionId ||
              prior.subject_id !== input.subjectId
            )
              throw new AgentError('command_conflict');
          } else validateInputAdmission(this, input);
          this.db.run('COMMIT');
          return null;
        } catch (error) {
          return this.rollback(error);
        }
      }
      case 'acceptCommand':
        return this.tx(() =>
          this.acceptCommandInTransaction(input, args[1] as Parameters<Store['acceptCommand']>[1]),
        );
      case 'registerHumanInput':
        return registerHumanInput(this, args[0] as Parameters<Store['registerHumanInput']>[0]);
      case 'registerHumanCommand':
        return registerHumanCommand(this, args[0] as Parameters<Store['registerHumanCommand']>[0]);
      case 'beginHumanInputProcessing':
        return beginHumanInputProcessing(
          this,
          args[0] as Parameters<Store['beginHumanInputProcessing']>[0],
        );
      case 'handoffHumanRun':
        return handoffHumanRun(this, args[0] as Parameters<Store['handoffHumanRun']>[0]);
      case 'decideHumanInput':
        return decideHumanInput(this, args[0] as Parameters<Store['decideHumanInput']>[0]);
      case 'readHumanWorkState':
        return readHumanWorkState(this, args[0] as Parameters<Store['readHumanWorkState']>[0]);
      case 'readHumanWorkEligibility':
        return readHumanWorkEligibility(
          this,
          args[0] as Parameters<Store['readHumanWorkEligibility']>[0],
        );
      case 'getCommand': {
        const row = this.row('SELECT * FROM command WHERE id=?', String(args[0]));
        return row ? this.command(row) : null;
      }
      case 'listAcceptedCommands': {
        const sessionId = String(args[0]),
          maximum = limit(args[1]);
        const owner = args[2] as OwnerRef | undefined;
        if (owner) {
          if (owner.sessionId !== sessionId) throw new AgentError('owner_changed');
          this.owner(owner, sessionId);
        }
        if (args[3] === 'output-collections')
          return listPendingOutputCollectionCommands(this, sessionId, maximum).map((row) =>
            this.command(row),
          );
        const restricted =
          !!owner && hasUnknownOwnerEffects(this, owner.sessionId, this.metadata().storeId);
        const pendingFilter =
          args[3] === true
            ? ordinaryOwnerInput
            : args[3] === 'owner-inputs' || restricted
              ? independentOwnerInput
              : runnableCommandPredicate('c');
        const accepted = this.rows(
          `SELECT c.* FROM command c WHERE c.session_id=? AND c.status='accepted'
            AND c.kind NOT IN('job.reconcile','run.resume') AND ${pendingFilter}
            ORDER BY COALESCE(c.pending_order,c.seq),c.seq LIMIT ?`,
          sessionId,
          maximum,
        );
        if (owner && !args[3] && accepted.length < maximum) {
          accepted.push(
            ...listPendingOutputCollectionCommands(
              this,
              sessionId,
              maximum - accepted.length,
              !restricted,
            ),
          );
        }
        return accepted.map((row) => this.command(row));
      }
      case 'rejectCommand':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          const command = this.row('SELECT * FROM command WHERE id=?', input.commandId);
          if (!command) throw new AgentError('command_not_found');
          this.owner(input.owner, String(command.session_id));
          this.run(
            "UPDATE command SET status=?,receipt_json=? WHERE id=? AND session_id=? AND status='accepted'",
            input.needsReview ? 'needs_review' : 'rejected',
            canonicalJson({ reason: input.reason }),
            input.commandId,
            String(command.session_id),
          );
          recordHumanCommandRejection(this, command, input.reason, input.needsReview === true);
          this.event(
            String(command.session_id),
            input.commandId,
            input.needsReview ? 'command.needs_review' : 'command.rejected',
          );
          return this.command(this.row('SELECT * FROM command WHERE id=?', input.commandId)!);
        });
      case 'startRun':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          const command = this.active(input.owner, input.commandId);
          if (
            ['human_input_pending', 'human_input_queued', 'human_input_unresolved'].includes(
              String((parse(command.receipt_json) as Record<string, Json> | null)?.outcome),
            )
          )
            throw new AgentError('input_pending');
          if (command.status === 'applied') {
            const row = this.row('SELECT * FROM run WHERE origin_command_id=?', input.commandId);
            if (!row) throw new AgentError('command_already_applied');
            return this.runRecord(row);
          }
          assertNoExecutionGroupFence(this, String(command.session_id));
          if (
            command.input_context_selection_id !== null &&
            command.input_context_selection_id !==
              this.row(
                'SELECT context_selection_id FROM session WHERE id=?',
                String(command.session_id),
              )?.context_selection_id
          )
            throw new AgentError('context_rewound');
          if (
            !['run.start', 'context.compress', 'context.compression.reset'].includes(
              String(command.kind),
            )
          )
            throw new AgentError('command_not_startable');
          if (command.status !== 'accepted') throw new AgentError('command_not_accepted');
          if (command.kind === 'context.compress')
            assertManualCompressionHistoryReady(
              this,
              String(command.session_id),
              input.expectedStoreId,
            );
          assertCurrentChildPurpose(this, String(command.session_id));
          if (
            this.row(
              'SELECT id FROM run WHERE session_id=? AND is_active=1',
              String(command.session_id),
            )
          )
            throw new AgentError('session_busy');
          if (
            this.row(
              "SELECT id FROM command WHERE session_id=? AND kind='input.follow_up' AND status='accepted' AND cancelled=0 AND COALESCE(json_extract(receipt_json,'$.outcome'),'') NOT IN('human_input_pending','human_input_queued','human_input_unresolved') AND COALESCE(pending_order,seq)<? LIMIT 1",
              String(command.session_id),
              command.pending_order ?? command.seq!,
            )
          )
            throw new AgentError('input_order_conflict');
          const request = parse(command.request_json) as Record<string, Json>;
          const edit =
            command.kind === 'run.start'
              ? (request.edit as Parameters<typeof applyMessageEdit>[2] | undefined)
              : undefined;
          if (edit && command.input_context_selection_id === edit.expectedContextSelectionId) {
            const selectionId = applyMessageEdit(this, this.command(command), edit);
            this.run(
              'UPDATE command SET input_context_selection_id=? WHERE id=?',
              selectionId,
              input.commandId,
            );
          }
          const id = randomUUID();
          this.run(
            'INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,status,is_active,config_json,requirements_json,started_at,context_selection_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            id,
            String(command.session_id),
            input.commandId,
            command.origin_store_id,
            command.root_work_command_id,
            command.root_work_seq,
            'running',
            1,
            canonicalJson(input.configuration),
            canonicalJson((input.requirements ?? []) as unknown as Json),
            Date.now(),
            this.row('SELECT context_selection_id FROM session WHERE id=?', command.session_id!)!
              .context_selection_id,
          );
          this.run(
            "UPDATE command SET status='applied',receipt_json=? WHERE id=?",
            canonicalJson({ runId: id }),
            input.commandId,
          );
          if (!['context.compress', 'context.compression.reset'].includes(String(command.kind))) {
            const sessionId = String(command.session_id);
            const userMessage = {
              content: request.content ?? '',
              ...(request.images ? { images: request.images } : {}),
              ...(request.files ? { files: request.files } : {}),
              sourceIds: [input.commandId],
              originCommandId: input.commandId,
            };
            if (!adoptStartupWorktreeMessage(this, sessionId, input.commandId, id, userMessage))
              this.appendMessage(sessionId, id, userMessage, 'user');
          }
          this.event(String(command.session_id), id, 'run.started');
          return this.runRecord(this.row('SELECT * FROM run WHERE id=?', id)!);
        });
      case 'readLatestBusinessModelPreference':
        return readLatestBusinessModelPreference(
          this,
          args[0] as Parameters<Store['readLatestBusinessModelPreference']>[0],
        );
      case 'readFirstSessionRun':
        return readFirstSessionRun(this, args[0] as Parameters<Store['readFirstSessionRun']>[0]);
      case 'readPendingResumeModelSelection': {
        const [runId] = args as Parameters<Store['readPendingResumeModelSelection']>;
        const row = this.row(
          `SELECT * FROM command WHERE kind='run.resume' AND status='applied' AND cancelled=0
           AND json_extract(request_json,'$.runId')=? AND json_type(request_json,'$.modelSelection')='object'
           ORDER BY seq DESC LIMIT 1`,
          runId,
        );
        return row && !(parse(row.receipt_json) as Record<string, Json>).modelConfigurationApplied
          ? this.command(row)
          : null;
      }
      case 'applyResumeModelConfiguration': {
        const [input] = args as Parameters<Store['applyResumeModelConfiguration']>;
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          const run = this.row('SELECT * FROM run WHERE id=?', input.runId);
          const command = this.row('SELECT * FROM command WHERE id=?', input.commandId);
          const original =
            run && this.row('SELECT subject_id FROM command WHERE id=?', run.origin_command_id!);
          if (
            !run ||
            !command ||
            !original ||
            command.session_id !== run.session_id ||
            command.subject_id !== original.subject_id ||
            command.origin_store_id !== input.expectedStoreId ||
            run.origin_store_id !== input.expectedStoreId ||
            command.kind !== 'run.resume' ||
            command.status !== 'applied' ||
            command.cancelled ||
            (parse(command.request_json) as Record<string, Json>).runId !== run.id ||
            run.config_json !== canonicalJson(input.expected)
          )
            throw new AgentError('input_model_configuration_changed');
          this.active(input.owner, String(run.origin_command_id), input.runId);
          const receipt = parse(command.receipt_json) as Record<string, Json>;
          if (receipt.modelConfigurationApplied) return this.runRecord(run);
          if (
            this.row(
              `SELECT id FROM execution WHERE run_id=? AND kind IN ('model','tool')
             AND state IN ('planned','dispatching','running') LIMIT 1`,
              input.runId,
            )
          )
            throw new AgentError('input_tools_pending');
          const next = canonicalJson(input.resolved);
          let modelConfigurationBefore: Record<string, Json> | undefined;
          if (run.config_json !== next) {
            this.event(String(run.session_id), input.commandId, 'run.model_configuration_changed');
            modelConfigurationBefore = {
              cursor: String(
                this.row('SELECT last_change_cursor FROM storage_meta WHERE singleton=1')!
                  .last_change_cursor,
              ),
              configuration: input.expected,
            };
            this.run('UPDATE run SET config_json=? WHERE id=?', next, input.runId);
            run.config_json = next;
          }
          this.run(
            'UPDATE command SET receipt_json=? WHERE id=?',
            canonicalJson({
              ...receipt,
              modelConfigurationApplied: true,
              ...(modelConfigurationBefore ? { modelConfigurationBefore } : {}),
            }),
            input.commandId,
          );
          return this.runRecord(run);
        });
      }
      case 'getRunAtSettledExecution': {
        const [runId, executionId] = args as Parameters<Store['getRunAtSettledExecution']>;
        const run = this.row('SELECT * FROM run WHERE id=?', runId);
        const execution = this.row(
          'SELECT * FROM execution WHERE id=? AND run_id=?',
          executionId,
          runId,
        );
        if (
          !run ||
          !execution ||
          execution.session_id !== run.session_id ||
          execution.origin_store_id !== run.origin_store_id ||
          execution.origin_command_id !== run.origin_command_id ||
          !execution.completed_cursor
        )
          throw new AgentError('run_configuration_unverifiable');
        const earlier = this.row(
          `SELECT json_extract(receipt_json,'$.modelConfigurationBefore.configuration') AS configuration
           FROM command WHERE session_id=? AND origin_store_id=? AND status='applied'
           AND ((kind='input.steer' AND input_target_run_id=?) OR
             (kind='run.resume' AND json_extract(request_json,'$.runId')=?))
           AND CAST(json_extract(receipt_json,'$.modelConfigurationBefore.cursor') AS INTEGER)>?
           ORDER BY CAST(json_extract(receipt_json,'$.modelConfigurationBefore.cursor') AS INTEGER)
           LIMIT 1`,
          run.session_id!,
          run.origin_store_id!,
          runId,
          runId,
          execution.completed_cursor,
        );
        if (earlier && typeof earlier.configuration !== 'string')
          throw new AgentError('run_configuration_unverifiable');
        return this.runRecord({ ...run, config_json: earlier?.configuration ?? run.config_json! });
      }
      case 'getRun': {
        const row = this.row(
          `SELECT run.*, ${compressionResetRunSql} AS compression_reset FROM run WHERE id=?`,
          String(args[0]),
        );
        return row ? this.runRecord(row) : null;
      }
      case 'readOriginalAgentReport':
        return readOriginalAgentReport(
          this,
          args[0] as Parameters<Store['readOriginalAgentReport']>[0],
        );
      case 'splitUndispatchedFileEditBatch':
        return this.tx(() => {
          const split = args[0] as Parameters<Store['splitUndispatchedFileEditBatch']>[0];
          this.identity(split.expectedStoreId);
          const leader = this.row('SELECT * FROM execution WHERE id=?', split.executionId);
          if (
            !leader ||
            leader.state !== 'planned' ||
            leader.dispatched !== 0n ||
            leader.cancel_requested ||
            leader.interaction_binding_json !== null ||
            leader.origin_store_id !== split.expectedStoreId ||
            String(leader.owner_generation) !== split.owner.generation
          )
            throw new AgentError('file_edit_batch_binding_changed');
          this.owner(split.owner, String(leader.session_id));
          this.active(split.owner, String(leader.origin_command_id), String(leader.run_id));
          verifyHostControlReads(this, leader, split.expectedStoreId, split.controlReads);
          const batch = this.fileEditBatchRows(leader, 'dispatch');
          if (!batch || fileEditBatchSeal(batch.leader.decisionSource)?.digest !== split.digest)
            throw new AgentError('file_edit_batch_binding_changed');
          return [batch.leader, ...batch.members].map((execution) => {
            // Keep the original model proof and call identity. The journal event
            // retains the former exact group without carrying its approval forward.
            const { fileEditBatch: retired, ...source } = execution.decisionSource as Record<
              string,
              Json
            >;
            this.run(
              'UPDATE execution SET decision_source_json=? WHERE id=?',
              canonicalJson(source),
              execution.id,
            );
            this.event(
              execution.sessionId,
              execution.id,
              'execution.file_edit_batch_split',
              retired,
            );
            return this.execution(this.row('SELECT * FROM execution WHERE id=?', execution.id)!);
          });
        });
      case 'planExecution':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          this.owner(input.owner, input.sessionId);
          assertCurrentChildPurpose(this, input.sessionId);
          const command = this.active(input.owner, input.originCommandId, input.runId);
          assertNoExecutionGroupFence(this, String(command.session_id));
          if (input.sessionId !== command.session_id)
            throw new AgentError('execution_scope_mismatch');
          if (input.runId === null) {
            if (
              !['tool', 'job'].includes(input.kind) ||
              ![
                `operation.${input.kind}`,
                ...(input.kind === 'job' ? ['operation.agent'] : []),
              ].includes(String(command.kind)) ||
              !input.parentExecutionId
            )
              throw new AgentError('invalid_runless_execution');
            this.ancestors(
              input.owner,
              input.kind === 'job' ? input.executionId : input.parentExecutionId,
            );
            const request = parse(command.request_json) as Record<string, Json>;
            if (
              request.parentExecutionId !== input.parentExecutionId ||
              request.definitionId !== input.definitionId ||
              request.definitionVersion !== input.definitionVersion ||
              (request.cancellation === 'detached') !== (input.cancelWithParent === false) ||
              canonicalJson(request.input!) !== canonicalJson(input.input) ||
              canonicalJson(input.decisionSource) !==
                this.row(
                  'SELECT decision_source_json FROM execution WHERE id=?',
                  input.parentExecutionId,
                )?.decision_source_json
            )
              throw new AgentError('operation_conflict');
          } else if (input.kind === 'job') throw new AgentError('unsupported_job_plan');
          const childJob = input.runId === null ? null : this.childCarrier(command, input.runId);
          const parentId = input.parentExecutionId ?? (childJob ? String(childJob.id) : null);
          if (
            childJob &&
            input.parentExecutionId !== undefined &&
            input.parentExecutionId !== childJob.id
          )
            throw new AgentError('execution_scope_mismatch');
          const parent = parentId
            ? this.row(
                'SELECT session_id,run_id,requirements_json FROM execution WHERE id=?',
                parentId,
              )
            : null;
          if (parentId) {
            if (!parent) throw new AgentError('invalid_operation_parent');
            this.owner(input.owner, String(parent.session_id));
          }
          if (input.kind === 'model')
            verifyModelBody(this, input.input, {
              origin_command_id: input.originCommandId,
              origin_store_id: input.expectedStoreId,
              session_id: input.sessionId,
            });
          if (input.modelMetadata !== undefined) {
            if (input.kind !== 'model') throw new AgentError('model_snapshot_scope_denied');
            verifyModelBody(this, input.modelMetadata, {
              origin_command_id: input.originCommandId,
              origin_store_id: input.expectedStoreId,
              session_id: input.sessionId,
            });
          }
          verifyModelBody(this, input.decisionSource, {
            origin_command_id: input.originCommandId,
            origin_store_id: input.expectedStoreId,
            session_id: input.sessionId,
          });
          const prior = this.row('SELECT * FROM execution WHERE id=?', input.executionId);
          if (prior) {
            if (
              prior.model_snapshot_json !==
                (input.modelMetadata === undefined ? null : canonicalJson(input.modelMetadata)) ||
              prior.intent_json !== canonicalJson(input.input) ||
              prior.run_id !== input.runId ||
              prior.adapter_id !== input.definitionId ||
              prior.definition_version !== input.definitionVersion ||
              prior.origin_command_id !== input.originCommandId ||
              prior.kind !== input.kind ||
              prior.parent_execution_id !== parentId ||
              prior.decision_source_json !== canonicalJson(input.decisionSource) ||
              prior.step_id !== input.stepId ||
              prior.call_id !== input.callId ||
              Boolean(prior.cancel_with_parent) !== (input.cancelWithParent ?? true)
            )
              throw new AgentError('execution_conflict');
            return this.execution(prior);
          }
          if (input.kind === 'model') {
            verifyCompressionModel(this, input);
            if (input.runId)
              assertContextRefreshPlan(this, input.runId, input.executionId, input.decisionSource);
          }
          const inheritedRequirements =
            input.runId === null && parent
              ? parent.run_id === null
                ? parent.requirements_json
                : this.row(
                    'SELECT requirements_json FROM run WHERE id=? AND session_id=?',
                    parent.run_id!,
                    input.sessionId,
                  )?.requirements_json
              : null;
          this.run(
            'INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,intent_json,decision_source_json,owner_generation,parent_execution_id,cancel_with_parent,model_snapshot_json,requirements_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            input.executionId,
            input.sessionId,
            input.runId,
            input.kind,
            input.originCommandId,
            command.origin_store_id,
            command.root_work_command_id,
            command.root_work_seq,
            input.owner.sessionId,
            input.stepId,
            input.callId,
            1,
            input.definitionId,
            input.definitionVersion,
            'planned',
            canonicalJson(input.input),
            canonicalJson(input.decisionSource),
            input.owner.generation,
            parentId,
            input.cancelWithParent === false ? 0 : 1,
            input.modelMetadata === undefined ? null : canonicalJson(input.modelMetadata),
            inheritedRequirements ?? '[]',
          );
          if (command.kind === 'operation.tool')
            this.run(
              "UPDATE command SET status='applied',receipt_json=? WHERE id=?",
              canonicalJson({ executionId: input.executionId }),
              input.originCommandId,
            );
          this.event(input.sessionId, input.executionId, 'execution.planned');
          return this.execution(this.row('SELECT * FROM execution WHERE id=?', input.executionId)!);
        });
      case 'selectContext':
      case 'consumeJobResult':
      case 'includeResult':
      case 'getModelContext':
      case 'readRunSkillReceipts':
      case 'getExpandedContext':
      case 'readSelectedToolLocators':
      case 'getSelectedContext':
      case 'readOriginalRunSelection':
      case 'listPendingJobResults':
      case 'readPendingRunIntake':
      case 'refreshPendingRunJobResults':
        return callContextSelection(this, method, args);
      case 'getCompressionOrigin':
        return getCompressionOrigin(this, args[0] as Parameters<Store['getCompressionOrigin']>[0]);
      case 'beginCompression':
        return beginCompression(this, args[0] as Parameters<Store['beginCompression']>[0]);
      case 'resetCompression':
        return resetCompression(this, args[0] as Parameters<Store['resetCompression']>[0]);
      case 'commitCompression':
        return commitCompression(this, args[0] as Parameters<Store['commitCompression']>[0]);
      case 'renameSession':
      case 'deleteSession':
        return manageSession(this, method, args[0] as Parameters<Store['renameSession']>[0]);
      case 'claimAutomaticSessionTitle':
        return claimAutomaticSessionTitle(
          this,
          args[0] as Parameters<Store['claimAutomaticSessionTitle']>[0],
        );
      case 'bindAutomaticSessionTitle':
        return bindAutomaticSessionTitle(
          this,
          args[0] as Parameters<Store['bindAutomaticSessionTitle']>[0],
        );
      case 'publishAutomaticSessionTitle':
        return publishAutomaticSessionTitle(
          this,
          args[0] as Parameters<Store['publishAutomaticSessionTitle']>[0],
        );
      case 'readAutomaticSessionTitlePublication':
        return readAutomaticSessionTitlePublication(
          this,
          args[0] as Parameters<Store['readAutomaticSessionTitlePublication']>[0],
        );
      case 'closeAutomaticSessionTitle':
        return closeAutomaticSessionTitle(
          this,
          args[0] as Parameters<Store['closeAutomaticSessionTitle']>[0],
        );
      case 'forkSession':
        return forkSession(this, ...(args as Parameters<Store['forkSession']>));
      case 'prepareForkReadonlySources':
        return prepareForkReadonlySources(
          this,
          args[0] as Parameters<Store['prepareForkReadonlySources']>[0],
        );
      case 'readForkSourceMessage':
        return readForkSourceMessage(
          this,
          args[0] as Parameters<Store['readForkSourceMessage']>[0],
        );
      case 'readForkSourceProjection':
        return readForkSourceProjection(
          this,
          args[0] as Parameters<Store['readForkSourceProjection']>[0],
        );
      case 'readForkRecordSources':
        return readForkRecordSources(
          this,
          args[0] as Parameters<Store['readForkRecordSources']>[0],
        );
      case 'getMessageOrigin':
        return getMessageOrigin(this, args[0] as Parameters<Store['getMessageOrigin']>[0]);
      case 'applyInput':
        return applyInput(this, args[0] as Parameters<Store['applyInput']>[0]);
      case 'getPendingInputQueue':
        return getPendingInputQueue(this, args[0] as Parameters<Store['getPendingInputQueue']>[0]);
      case 'withdrawPendingInput':
      case 'reorderPendingInputs':
        return mutatePendingInputQueue(
          this,
          args[0] as
            | Parameters<Store['withdrawPendingInput']>[0]
            | Parameters<Store['reorderPendingInputs']>[0],
        );
      case 'listPendingInputs':
        return listPendingInputs(this, args[0] as Parameters<Store['listPendingInputs']>[0]);
      case 'requestInteraction':
      case 'refreshApproval':
      case 'answerInteraction':
      case 'acceptInteractionDecision':
      case 'getInteraction':
      case 'listInteractions':
        return callInteraction(this, method, args);
      case 'getPermissionGrant':
      case 'listPermissionGrants':
      case 'clearPermissionGrants':
        return callPermissionGrant(this, method, args);
      case 'markDispatching':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          const execution = this.row('SELECT * FROM execution WHERE id=?', input.executionId);
          if (!execution) throw new AgentError('execution_not_found');
          if (execution.kind === 'model' && execution.run_id === null)
            throw new AgentError('invalid_runless_execution');
          assertCurrentExecutionPurpose(this, execution);
          assertNoExecutionGroupFence(this, String(execution.session_id), String(execution.id));
          this.active(
            input.owner,
            String(execution.origin_command_id),
            execution.run_id === null ? null : String(execution.run_id),
          );
          this.ancestors(input.owner, input.executionId);
          if (execution.kind === 'model') {
            verifyModelBody(this, parse(execution.intent_json), execution);
            verifyModelBody(this, parse(execution.model_snapshot_json), execution);
          }
          const decisionSource = parse(execution.decision_source_json);
          verifyModelBody(this, decisionSource, execution);
          if (
            execution.state !== 'planned' ||
            execution.cancel_requested ||
            String(execution.owner_generation) !== input.owner.generation
          )
            throw new AgentError('execution_not_dispatchable');
          if (
            !input.authorization.allowed ||
            input.authorization.definitionVersion !== execution.definition_version ||
            input.authorization.inputDigest !== hash(parse(execution.intent_json))
          )
            throw new AgentError('permission_denied');
          if (
            !input.freshness.checked ||
            canonicalJson(input.freshness.source) !== execution.decision_source_json
          )
            throw new AgentError('context_refresh_required');
          const run =
            execution.run_id === null
              ? null
              : this.row('SELECT * FROM run WHERE id=?', String(execution.run_id));
          this.requirements(
            parse(
              run?.requirements_json ?? execution.requirements_json,
            ) as unknown as RequirementRef[],
            input.requirements,
            'dispatch',
            String(execution.id),
          );
          if (execution.run_id !== null)
            assertInputBoundary(
              this,
              String(execution.run_id),
              humanInputInterpretation(this, execution) ?? undefined,
              // A completion decision is outside the Model's foreground batch;
              // accepted input must win before this stale decision dispatches.
              execution.kind === 'tool' &&
                !(
                  decisionSource !== null &&
                  typeof decisionSource === 'object' &&
                  !Array.isArray(decisionSource) &&
                  decisionSource.kind === 'completion_decision'
                ),
            );
          assertMutationIntent(this, execution);
          verifyPermissionGrantDispatch(this, input);
          verifyInteractionDispatch(this, execution, input);
          verifyHostControlDispatch(this, execution, input);
          verifyAuthorizationCheckDispatch(this, input);
          assertDispatchReadSet(this, execution, input);
          this.fileEditBatchRows(execution, 'dispatch');
          this.run(
            "UPDATE execution SET state='dispatching',dispatched=1,dispatch_authorization_json=? WHERE id=?",
            canonicalJson({
              ...input.authorization,
              ...(execution.kind === 'tool' &&
              execution.adapter_id === 'git.worktree' &&
              input.authorization.worktreeDecisionSeal
                ? { worktreeAuthorizationContext: autoAuthorizationContext(this, execution) }
                : {}),
            } as unknown as Json),
            input.executionId,
          );
          this.event(String(execution.session_id), input.executionId, 'execution.dispatching');
          return this.execution(this.row('SELECT * FROM execution WHERE id=?', input.executionId)!);
        });
      case 'registerMutationIntent':
        return registerMutationIntent(
          this,
          args[0] as Parameters<Store['registerMutationIntent']>[0],
        );
      case 'listMutationFacts':
        return listMutationFacts(this, args[0] as Parameters<Store['listMutationFacts']>[0]);
      case 'commitMutationCheck':
        return commitMutationCheck(this, args[0] as Parameters<Store['commitMutationCheck']>[0]);
      case 'sealJobRecoveryManifest':
      case 'getJobReconciliationReceipt':
      case 'beginJobReconciliation':
      case 'markJobReconciliationDispatch':
      case 'finishJobReconciliation':
      case 'releaseJobRecoveryLease':
        return callJobReconciliation(this, method, args[0]);
      case 'applyJobReport':
        return applyJobReport(this, args[0] as Parameters<Store['applyJobReport']>[0]);
      case 'verifyJobReportRecovery':
        return verifyJobReportRecovery(
          this,
          args[0] as Parameters<Store['verifyJobReportRecovery']>[0],
        );
      case 'listPendingJobReports':
        return listPendingJobReports(
          this,
          args[0] as Parameters<Store['listPendingJobReports']>[0],
        );
      case 'finishExecution':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          this.owner(input.owner);
          const execution = this.row('SELECT * FROM execution WHERE id=?', input.executionId);
          if (execution) this.owner(input.owner, String(execution.session_id));
          if (!execution || String(execution.owner_generation) !== input.owner.generation)
            throw new AgentError('owner_changed');
          if (execution.origin_store_id !== input.expectedStoreId)
            throw new AgentError('operation_unverifiable');
          if (
            input.status === 'succeeded' &&
            !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
              String(execution.state),
            )
          ) {
            if (execution.kind === 'model' && execution.run_id === null)
              throw new AgentError('invalid_runless_execution');
            assertCurrentExecutionPurpose(this, execution);
          }
          const imageDecision = parse(execution.decision_source_json) as Record<
            string,
            Json
          > | null;
          const imageScope =
            imageDecision?.imageWindow || imageDecision?.imageAvailabilityProjection === true;
          if (input.status === 'succeeded' && imageScope && execution.state !== 'succeeded') {
            // This transaction fences local publication, not a physical retraction
            // of bytes that may already have reached the external provider.
            try {
              if (
                execution.kind !== 'model' ||
                execution.run_id === null ||
                !['dispatching', 'running'].includes(String(execution.state)) ||
                execution.cancel_requested
              )
                throw new AgentError('image_window_outcome_unknown');
              this.active(
                input.owner,
                String(execution.origin_command_id),
                String(execution.run_id),
              );
              this.ancestors(input.owner, String(execution.id));
              const run = this.row(
                'SELECT context_selection_id FROM run WHERE id=?',
                String(execution.run_id),
              );
              const session = this.row(
                'SELECT context_selection_id FROM session WHERE id=?',
                String(execution.session_id),
              );
              if (!run || !session || run.context_selection_id !== session.context_selection_id)
                throw new AgentError('image_window_outcome_unknown');
              const auth = parse(execution.dispatch_authorization_json) as Record<
                string,
                Json
              > | null;
              if (!auth || auth.allowed !== true)
                throw new AgentError('image_window_outcome_unknown');
              verifyHostControlReads(
                this,
                execution,
                input.expectedStoreId,
                auth.controlReads as unknown as
                  | import('../port').PermissionControlRead[]
                  | undefined,
              );
            } catch {
              throw new AgentError('image_window_outcome_unknown');
            }
          }
          let status = input.status;
          let result = input.result;
          let message = input.message;
          if (isImageObservation(parse(execution.decision_source_json))) {
            message = undefined;
            if (status === 'succeeded') {
              const rr = result as Record<string, Json> | null;
              const ds = parse(execution.decision_source_json) as Record<string, Json>;
              if (
                !rr ||
                rr.finishReason !== 'stop' ||
                !Array.isArray(rr.toolCalls) ||
                rr.toolCalls.length ||
                canonicalJson(rr.imageWindow ?? null) !== canonicalJson(ds.imageWindow ?? null) ||
                !rr.observation ||
                typeof rr.observation !== 'object' ||
                (rr.observation as Record<string, Json>).trust !== 'untrusted'
              )
                throw new AgentError('image_observation_incomplete');
            }
          }
          if (
            input.cancelledBeforeAdapter &&
            execution.kind === 'tool' &&
            execution.run_id !== null &&
            message?.role === 'tool' &&
            message.toolCallId === execution.call_id &&
            (parse(execution.decision_source_json) as Record<string, Json>)?.kind ===
              'model_decision' &&
            (status === 'cancelled' || status === 'failed') &&
            result &&
            typeof result === 'object' &&
            !Array.isArray(result) &&
            userStopCommand(this, String(execution.run_id))
          ) {
            const settlement = undispatchedToolSettlement(
              this,
              USER_STOPPED_UNDISPATCHED_TOOL,
              execution,
            );
            status = settlement.outcome;
            result = {
              ...result,
              ...settlement,
              details: {
                ...(result.details as Record<string, Json>),
                ...settlement.details,
              },
            };
            message = { ...message, content: settlement.content };
          }
          if (execution.child_session_id !== null && status !== 'outcome_unknown') {
            // The carrier cannot turn an attached unknown effect into a known Run failure.
            // Independent detached Jobs/children retain their separate supervision domain.
            const unsettled = this.row(
              `WITH RECURSIVE domain(id,depth) AS (
              SELECT id,0 FROM execution WHERE id=?
              UNION ALL SELECT child.id,domain.depth+1 FROM execution child JOIN domain ON child.parent_execution_id=domain.id
              WHERE child.cancel_with_parent=1 AND domain.depth<32
            ) SELECT e.*,domain.depth AS traversal_depth FROM execution e JOIN domain ON domain.id=e.id WHERE
              (domain.depth=32 AND EXISTS(SELECT 1 FROM execution child WHERE child.parent_execution_id=e.id AND child.cancel_with_parent=1)) OR
              (e.id<>? AND (e.state='outcome_unknown' OR e.origin_store_id<>? OR e.root_session_id<>? OR e.root_work_command_id<>? OR e.root_work_seq<>?)) LIMIT 1`,
              execution.id!,
              execution.id!,
              execution.origin_store_id!,
              execution.root_session_id!,
              execution.root_work_command_id!,
              execution.root_work_seq!,
            );
            if (unsettled) {
              if (
                unsettled.origin_store_id !== execution.origin_store_id ||
                unsettled.root_session_id !== execution.root_session_id ||
                unsettled.root_work_command_id !== execution.root_work_command_id ||
                unsettled.root_work_seq !== execution.root_work_seq
              )
                throw new AgentError('operation_unverifiable');
              status = 'outcome_unknown';
              const value =
                result && typeof result === 'object' && !Array.isArray(result)
                  ? (result as Record<string, Json>)
                  : {};
              const details =
                value.details && typeof value.details === 'object' && !Array.isArray(value.details)
                  ? (value.details as Record<string, Json>)
                  : {};
              result = {
                ...value,
                outcome: 'outcome_unknown',
                details: {
                  ...details,
                  originalOutcome: input.status,
                  childSettlement:
                    unsettled.state === 'outcome_unknown'
                      ? 'attached_effect_unknown'
                      : 'attached_domain_unverifiable',
                },
              };
            }
          }
          if (
            ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
              String(execution.state),
            )
          ) {
            if (execution.state !== status || execution.result_json !== canonicalJson(result))
              throw new AgentError('terminal_conflict');
            return this.execution(execution);
          }
          const outputValue = modelOutputOf(result);
          if (outputValue !== undefined) {
            const output = verifyModelOutput(this, outputValue, execution);
            if (output.complete !== (status === 'succeeded'))
              throw new AgentError('model_output_invalid');
            const partial = this.row(
              'SELECT source_json FROM message WHERE id=? AND session_id=?',
              `partial_${input.executionId}`,
              execution.session_id!,
            );
            // Tools-free observer output (including opaque provider continuation)
            // is journaled on its original execution, never in a conversation message.
            const checkpoint = isImageObservation(imageDecision)
              ? (parse(execution.result_json) as Record<string, Json> | null)
                  ?.imageObservationPartial
              : partial
                ? modelOutputOf(parse(partial.source_json))
                : undefined;
            if (
              checkpoint === undefined ||
              canonicalJson({ ...output, complete: false } as unknown as Json) !==
                canonicalJson(checkpoint as Json)
            )
              throw new AgentError('model_output_conflict');
            if (
              message &&
              canonicalJson(message.modelOutput as unknown as Json) !==
                canonicalJson(output as unknown as Json)
            )
              throw new AgentError('model_output_invalid');
          } else if (message?.modelOutput !== undefined)
            throw new AgentError('model_output_invalid');
          if (execution.kind === 'model' && status === 'succeeded') {
            const intent = parse(execution.intent_json) as Record<string, Json>;
            const body = bodyReference(intent.body);
            if (body) {
              verifyModelBody(this, intent, execution);
              if (
                !result ||
                typeof result !== 'object' ||
                Array.isArray(result) ||
                result.modelInputBodyHash !== body.reference.hash
              )
                throw new AgentError('model_body_receipt_invalid');
            }
          }
          if (execution.state === 'planned' && !['failed', 'cancelled'].includes(status))
            throw new AgentError('execution_not_dispatched');
          if (
            execution.child_session_id !== null &&
            status === 'succeeded' &&
            (execution.cancel_requested ||
              this.row(
                'SELECT id FROM run WHERE session_id=? AND is_active=1',
                execution.child_session_id!,
              ) ||
              this.row(
                // Detached Jobs retain independent supervision after their child Run completes.
                // Unsettled Models, Tools and attached Jobs still prevent a successful carrier.
                "SELECT id FROM execution WHERE session_id=? AND state IN ('planned','dispatching','running','outcome_unknown') AND NOT (kind='job' AND cancel_with_parent=0)",
                execution.child_session_id!,
              ))
          )
            throw new AgentError('child_execution_unsettled');
          if (execution.kind === 'job' && status === 'succeeded')
            this.requirements(
              parse(execution.requirements_json) as unknown as RequirementRef[],
              input.requirements ?? [],
              'completion',
              String(execution.id),
            );
          if (BigInt(execution.result_revision!) >= 9223372036854775807n)
            throw new AgentError('sequence_exhausted');
          const fileEditBatch = this.fileEditBatchRows(execution, 'settlement');
          const coveredEdits = fileEditBatch?.members.map((member) => {
            if (
              status !== 'succeeded' &&
              status !== 'failed' &&
              status !== 'cancelled' &&
              status !== 'outcome_unknown'
            )
              throw new AgentError('file_edit_batch_binding_changed');
            return {
              member,
              result: coveredFileEdit(fileEditBatch.leader, member, fileEditBatch.model, {
                status,
                result,
              }),
            };
          });
          finalizeSessionExecutionRoot(this, execution, { owner: input.owner, status, result });
          this.run(
            'UPDATE execution SET state=?,result_json=?,result_revision=result_revision+1 WHERE id=?',
            status,
            canonicalJson(result),
            input.executionId,
          );
          if (status === 'failed') closeUndispatchedApprovalAfterFailure(this, execution, result);
          registerOutputCollectionAtTerminal(this, input.executionId);
          registerTextOutputAtTerminal(this, input.executionId);
          settleMutation(this, this.row('SELECT * FROM execution WHERE id=?', input.executionId)!);
          settleAgentMessages(
            this,
            this.row('SELECT * FROM execution WHERE id=?', input.executionId)!,
          );
          if (execution.child_session_id !== null) {
            const startId = `child-start-${execution.id}`;
            const pending = this.row(
              "SELECT id FROM command WHERE id=? AND session_id=? AND status='accepted'",
              startId,
              execution.child_session_id!,
            );
            if (pending) {
              this.run(
                'UPDATE command SET status=?,receipt_json=? WHERE id=?',
                status === 'outcome_unknown' ? 'needs_review' : 'rejected',
                canonicalJson({
                  outcome: 'not_activated',
                  executionId: input.executionId,
                  reason: 'child_carrier_ended',
                }),
                startId,
              );
              this.event(String(execution.child_session_id), startId, 'command.settled');
            }
          }
          finishJobDelivery(this, execution);
          if (message) {
            const partial =
              execution.kind === 'model' && status === 'succeeded'
                ? this.row(
                    "SELECT id,source_json FROM message WHERE id=? AND session_id=? AND run_id=? AND role='assistant' AND status='incomplete'",
                    `partial_${input.executionId}`,
                    execution.session_id!,
                    execution.run_id!,
                  )
                : undefined;
            if (partial) {
              const previousSource = parse(partial.source_json) as Record<string, Json>;
              const firstOutput = modelFirstOutput(previousSource, message.firstOutput);
              const body = canonicalJson({
                ...message,
                ...(previousSource.createdAt === undefined
                  ? {}
                  : { createdAt: previousSource.createdAt }),
                ...(firstOutput === undefined ? {} : { firstOutput }),
              } as unknown as Json);
              this.run(
                "UPDATE message SET source_json=?,status='complete' WHERE id=?",
                body,
                partial.id!,
              );
              this.run(
                'UPDATE message_part SET json=?,revision=revision+1 WHERE message_id=?',
                body,
                partial.id!,
              );
              this.event(String(execution.session_id), String(partial.id), 'message.updated');
            } else
              this.appendMessage(
                String(execution.session_id),
                execution.run_id === null ? null : String(execution.run_id),
                message as unknown as Json,
                message.role,
              );
          }
          this.event(String(execution.session_id), input.executionId, 'execution.finished');
          this.run(
            'UPDATE execution SET completed_cursor=(SELECT last_change_cursor FROM storage_meta WHERE singleton=1) WHERE id=?',
            input.executionId,
          );
          for (const { member, result } of coveredEdits ?? []) {
            if (BigInt(member.resultRevision) >= 9223372036854775807n)
              throw new AgentError('sequence_exhausted');
            this.run(
              'UPDATE execution SET state=?,result_json=?,result_revision=result_revision+1 WHERE id=?',
              status,
              canonicalJson(result),
              member.id,
            );
            this.appendMessage(
              member.sessionId,
              member.runId,
              {
                role: 'tool',
                content: result.content,
                toolCallId: member.callId,
                sourceIds: [member.id],
              },
              'tool',
            );
            this.event(member.sessionId, member.id, 'execution.finished');
            this.run(
              'UPDATE execution SET completed_cursor=(SELECT last_change_cursor FROM storage_meta WHERE singleton=1) WHERE id=?',
              member.id,
            );
          }
          registerJobReport(this, input.executionId);
          const control =
            result &&
            typeof result === 'object' &&
            !Array.isArray(result) &&
            result.outcome === 'succeeded'
              ? result.control
              : undefined;
          if (
            execution.kind === 'tool' &&
            execution.run_id !== null &&
            status === 'succeeded' &&
            control &&
            typeof control === 'object' &&
            !Array.isArray(control) &&
            Object.keys(control).length === 1 &&
            control.kind === 'stop_work'
          ) {
            const origin = this.row(
              'SELECT * FROM command WHERE id=?',
              execution.origin_command_id!,
            );
            const root = this.row(
              'SELECT c.*,s.root_id,s.workspace_id FROM command c JOIN session s ON s.id=c.session_id WHERE c.id=?',
              execution.root_work_command_id!,
            );
            const current = this.row('SELECT * FROM session WHERE id=?', execution.session_id!);
            if (
              !origin ||
              !root ||
              !current ||
              origin.origin_store_id !== execution.origin_store_id ||
              root.origin_store_id !== execution.origin_store_id ||
              origin.subject_id !== root.subject_id ||
              root.root_id !== execution.root_session_id ||
              current.root_id !== root.root_id ||
              current.workspace_id !== root.workspace_id ||
              root.root_work_command_id !== execution.root_work_command_id ||
              String(root.root_work_seq) !== String(execution.root_work_seq)
            )
              throw new AgentError('operation_unverifiable');
            // Commit the original succeeded Tool/message and the exact work's
            // ordinary cancellation together: recovery cannot observe a stop
            // result without its durable cancellation or replay it into new work.
            cancelWorkBody(this, {
              expectedStoreId: input.expectedStoreId,
              sessionId: String(root.session_id),
              subjectId: String(root.subject_id),
              commandId: `tool-stop-${execution.id}`,
              targetCommandId: String(root.id),
            });
          }
          return this.execution(this.row('SELECT * FROM execution WHERE id=?', input.executionId)!);
        });
      case 'getExecution': {
        const row = this.row('SELECT * FROM execution WHERE id=?', String(args[0]));
        return row ? this.execution(row) : null;
      }
      case 'getSessionTokenUsage':
        return this.sessionTokenUsage(input.expectedStoreId, input.sessionId);
      case 'getTurnContextModel':
        return turnContextModel(this, args[0] as Parameters<Store['getTurnContextModel']>[0]);
      case 'listPendingTurnContexts':
        return listPendingTurnContexts(
          this,
          args[0] as Parameters<Store['listPendingTurnContexts']>[0],
        );
      case 'readPendingTurnContext':
        return readPendingTurnContext(
          this,
          args[0] as Parameters<Store['readPendingTurnContext']>[0],
        );
      case 'settlePendingTurnContext':
        return this.tx(() =>
          settlePendingTurnContext(
            this,
            args[0] as Parameters<Store['settlePendingTurnContext']>[0],
          ),
        );
      case 'getContextObservationRevision':
        return contextObservationRevision(
          this,
          args[0] as Parameters<Store['getContextObservationRevision']>[0],
        );
      case 'readSavedTurnContext':
        return readSavedTurnContext(this, args[0] as Parameters<Store['readSavedTurnContext']>[0]);
      case 'readForkContextSource':
        return readForkContextSource(
          this,
          args[0] as Parameters<Store['readForkContextSource']>[0],
        );
      case 'listExecutions':
        return this.rows(
          'SELECT * FROM execution WHERE session_id=? ORDER BY rowid LIMIT ?',
          String(args[0]),
          limit(args[1]),
        ).map((row) => this.execution(row));
      case 'readHistoricallyConfirmedImageMembers':
        return readHistoricallyConfirmedImageMembers(
          this,
          args[0] as Parameters<Store['readHistoricallyConfirmedImageMembers']>[0],
        );
      case 'readImageWindowFacts':
        return this.tx(() => {
          const input = args[0] as Parameters<Store['readImageWindowFacts']>[0];
          this.identity(input.expectedStoreId);
          if (
            !Array.isArray(input.executionIds) ||
            input.executionIds.length > 128 ||
            new Set(input.executionIds).size !== input.executionIds.length
          )
            throw new AgentError('image_window_scope_invalid');
          const run = this.row(
            'SELECT r.* FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.id=? AND r.session_id=? AND c.subject_id=? AND c.origin_store_id=?',
            input.runId,
            input.sessionId,
            input.subjectId,
            input.expectedStoreId,
          );
          const sess = this.row('SELECT * FROM session WHERE id=?', input.sessionId);
          if (
            !run ||
            !sess ||
            run.context_selection_id !== input.selectionId ||
            sess.context_selection_id !== input.selectionId
          )
            throw new AgentError('image_window_scope_invalid');
          const confirmed: Awaited<ReturnType<Store['readImageWindowFacts']>>['confirmed'] = [];
          const rejected: Awaited<ReturnType<Store['readImageWindowFacts']>>['rejected'] = [];
          // Bound candidate selection by session, original principal, route and requested source IDs; never recent-N history.
          for (const row of this.rows(
            `SELECT e.* FROM execution e JOIN run r ON r.id=e.run_id JOIN command c ON c.id=e.origin_command_id
            WHERE e.session_id=? AND e.kind='model' AND c.subject_id=? AND e.origin_store_id=?
            AND r.context_selection_id=? AND json_extract(e.decision_source_json,'$.imageWindow.route')=?
            AND ((e.state='succeeded' AND EXISTS (SELECT 1 FROM json_each(e.decision_source_json,'$.imageWindow.members') m JOIN json_each(?) ids ON json_extract(m.value,'$.executionId')=ids.value))
              OR (e.state='failed' AND e.run_id=? AND json_extract(e.result_json,'$.code')='model_request_body_too_large'))`,
            input.sessionId,
            input.subjectId,
            input.expectedStoreId,
            input.selectionId,
            input.route,
            JSON.stringify(input.executionIds),
            input.runId,
          )) {
            const ds = parse(row.decision_source_json) as Record<string, Json>;
            const iw = ds?.imageWindow as unknown as
              | import('../../execution/image-window').ImageWindowScope
              | undefined;
            if (
              !iw ||
              iw.version !== 1 ||
              iw.route !== input.route ||
              !Array.isArray(iw.members) ||
              !iw.members.length ||
              iw.members.length > 128
            )
              continue;
            const result = parse(row.result_json) as Record<string, Json> | null;
            if (row.state === 'failed' && result?.code === 'model_request_body_too_large') {
              if (iw.members.some((m) => input.executionIds.includes(m.executionId)))
                rejected.push({ attemptId: String(row.id), kind: iw.kind, members: iw.members });
              continue;
            }
            if (
              row.state !== 'succeeded' ||
              !result ||
              canonicalJson(result.imageWindow ?? null) !== canonicalJson(ds.imageWindow ?? null)
            )
              continue;
            const observer = iw.kind === 'observation';
            if (
              !(observer
                ? result.finishReason === 'stop' &&
                  Array.isArray(result.toolCalls) &&
                  !result.toolCalls.length
                : ['stop', 'tool_calls'].includes(String(result.finishReason)))
            )
              continue;
            const ob = result.observation as Record<string, Json> | undefined;
            const note =
              observer &&
              ob?.trust === 'untrusted' &&
              typeof ob.note === 'string' &&
              Buffer.byteLength(ob.note) <= 16384
                ? ob.note
                : undefined;
            if (observer && !note) continue;
            for (const m of iw.members)
              if (
                input.executionIds.includes(m.executionId) &&
                Number.isSafeInteger(m.ordinal) &&
                m.ordinal >= 1 &&
                Number.isSafeInteger(m.size) &&
                m.size > 0 &&
                /^[a-f0-9]{64}$/.test(m.hash)
              )
                confirmed.push({
                  ...m,
                  ...(note
                    ? {
                        note,
                        noteSources: [...new Set(iw.members.map((member) => member.executionId))],
                      }
                    : {}),
                });
          }
          return { confirmed, rejected };
        });
      case 'persistModelPartial':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          this.owner(input.owner);
          const execution = this.row(
            "SELECT * FROM execution WHERE id=? AND kind='model' AND state IN ('dispatching','running','cancelled','failed','outcome_unknown')",
            input.executionId,
          );
          if (!execution) throw new AgentError('execution_not_active');
          if (execution.run_id === null) throw new AgentError('invalid_runless_execution');
          assertCurrentExecutionPurpose(this, execution);
          this.owner(input.owner, String(execution.session_id));
          if (String(execution.owner_generation) !== input.owner.generation)
            throw new AgentError('owner_changed');
          const lane = (input as Parameters<Store['persistModelPartial']>[0]).admittedLane;
          if (lane) {
            if (
              execution.run_id !== lane.runId ||
              execution.session_id !== lane.sessionId ||
              !['dispatching', 'running'].includes(String(execution.state)) ||
              execution.cancel_requested ||
              execution.dispatched !== 1n ||
              execution.origin_store_id !== input.expectedStoreId ||
              input.modelOutput !== undefined
            )
              throw new AgentError('execution_not_active');
            this.active(input.owner, String(execution.origin_command_id), lane.runId);
          }
          if (input.modelOutput !== undefined) {
            const output = verifyModelOutput(this, input.modelOutput, execution);
            if (output.complete) throw new AgentError('model_output_invalid');
          }
          const privateObservation = isImageObservation(parse(execution.decision_source_json));
          if (privateObservation && !input.modelOutput) return;
          if (privateObservation && !['dispatching', 'running'].includes(String(execution.state)))
            throw new AgentError('execution_not_active');
          const id = `partial_${input.executionId}`;
          const priorHead = privateObservation
            ? (parse(execution.result_json) as Record<string, Json> | null)?.imageObservationPartial
            : undefined;
          const prior = privateObservation
            ? priorHead
              ? { source_json: canonicalJson({ modelOutput: priorHead }) }
              : undefined
            : this.row('SELECT * FROM message WHERE id=?', id);
          const previousSource = prior ? (parse(prior.source_json) as Record<string, Json>) : null;
          if (
            lane &&
            previousSource &&
            (previousSource.modelOutput ||
              !input.content.startsWith(String(previousSource.content ?? '')) ||
              !(input.reasoning ?? '').startsWith(String(previousSource.reasoning ?? '')))
          )
            throw new AgentError('model_output_conflict');
          const firstOutput = modelFirstOutput(previousSource, input.firstOutput);
          const messageBody = {
            content: input.content,
            ...(previousSource?.createdAt !== undefined
              ? { createdAt: previousSource.createdAt }
              : {}),
            ...(firstOutput === undefined ? {} : { firstOutput }),
            ...(input.reasoning === undefined ? {} : { reasoning: input.reasoning }),
            sourceIds: [input.executionId],
            ...(input.modelOutput === undefined ? {} : { modelOutput: input.modelOutput }),
          } as unknown as Json;
          if (input.modelOutput !== undefined && prior) {
            const oldValue = modelOutputOf(parse(prior.source_json));
            if (oldValue !== undefined) {
              const oldOutput = verifyModelOutput(this, oldValue, execution),
                next = input.modelOutput;
              if (BigInt(next.seq) === BigInt(oldOutput.seq)) {
                if (
                  canonicalJson(next as unknown as Json) !==
                  canonicalJson(oldOutput as unknown as Json)
                )
                  throw new AgentError('model_output_conflict');
              } else if (
                BigInt(next.seq) !== BigInt(oldOutput.seq) + 1n ||
                BigInt(next.contentBytes) < BigInt(oldOutput.contentBytes) ||
                BigInt(next.reasoningBytes) < BigInt(oldOutput.reasoningBytes) ||
                next.toolCallCount < oldOutput.toolCallCount ||
                next.head.id === oldOutput.head.id
              )
                throw new AgentError('model_output_conflict');
            } else if (input.modelOutput.seq !== '1') throw new AgentError('model_output_conflict');
          } else if (input.modelOutput !== undefined && input.modelOutput.seq !== '1')
            throw new AgentError('model_output_conflict');
          if (privateObservation) {
            // Only the immutable output head is persisted, after the very same
            // owner/sequence/monotonicity checks as an ordinary partial. This is
            // not a finished output, a delivery receipt or a user-visible event.
            this.run(
              'UPDATE execution SET result_json=? WHERE id=?',
              canonicalJson({ imageObservationPartial: input.modelOutput as unknown as Json }),
              execution.id!,
            );
            return;
          }
          if (!prior)
            this.appendMessage(
              String(execution.session_id),
              String(execution.run_id),
              messageBody,
              'assistant',
              'incomplete',
              id,
            );
          else {
            this.run('UPDATE message SET source_json=? WHERE id=?', canonicalJson(messageBody), id);
            this.run(
              'UPDATE message_part SET json=?,revision=revision+1 WHERE message_id=?',
              canonicalJson(messageBody),
              id,
            );
            this.event(String(execution.session_id), id, 'message.updated');
          }
        });
      case 'readConversationWindow': {
        const read = args[0] as Parameters<Store['readConversationWindow']>[0];
        this.db.run('BEGIN');
        try {
          this.identity(read.expectedStoreId);
          const session = this.row('SELECT * FROM session WHERE id=?', read.sessionId);
          if (!session) throw new AgentError('session_not_found');
          const selected = this.session(session);
          const highWaterSeq = read.upperSeq ?? selected.nextSeq;
          if (
            selected.deletedAt !== null ||
            selected.contextSelectionId !== read.contextSelectionId ||
            BigInt(highWaterSeq) > BigInt(selected.nextSeq)
          )
            throw new AgentError('conversation_window_changed');
          if (selected.parentSessionId !== null) {
            const parent = this.row(
              `SELECT e.id FROM execution e JOIN session p ON p.id=e.session_id
                WHERE e.id=? AND e.kind='job' AND e.child_session_id=?
                AND e.session_id=? AND e.root_session_id=? AND e.origin_store_id=?
                AND p.root_id=e.root_session_id AND p.workspace_id=? AND p.delete_requested=0`,
              read.childDispatchId ?? '',
              selected.id,
              read.parentSessionId ?? '',
              selected.rootSessionId,
              read.expectedStoreId,
              selected.workspaceId,
            );
            if (!parent || selected.parentSessionId !== read.parentSessionId)
              throw new AgentError('conversation_window_changed');
          } else if (read.childDispatchId !== undefined || read.parentSessionId !== undefined)
            throw new AgentError('conversation_window_changed');
          const upperSeq =
            read.beforeSeq === undefined ? highWaterSeq : String(BigInt(read.beforeSeq) - 1n);
          const { messages, hasEarlier, openingInputs } = readPublicMessageWindow(
            this,
            selected.id,
            upperSeq,
            read.limit,
            { opening: read.beforeSeq === undefined, anchor: read.anchor },
          );
          const toolIds = [
            ...new Set(
              messages.flatMap((message) =>
                message.role === 'tool' &&
                message.status === 'complete' &&
                message.sourceIds?.length === 1
                  ? message.sourceIds
                  : [],
              ),
            ),
          ];
          const toolRows = toolIds.length
            ? this.rows(
                `WITH candidates AS (
               SELECT execution.*, CASE WHEN COALESCE(length(CAST(result_json AS BLOB)), 0)
                + COALESCE(length(CAST(intent_json AS BLOB)), 0)
                 + COALESCE(length(CAST(decision_source_json AS BLOB)), 0) > ? THEN 1 END AS deferred
               FROM execution WHERE kind='tool' AND id IN (${toolIds.map(() => '?').join(',')})
               ) SELECT id, session_id, run_id, origin_command_id, origin_store_id,
                 root_work_command_id, root_work_seq, parent_execution_id, child_session_id,
                 cancel_with_parent, step_id, call_id, attempt, kind, adapter_id,
                 definition_version, state, owner_generation, cancel_requested_at, result_revision,
                 interaction_binding_json, dispatched, dispatch_authorization_json,
                 after_turn_json, child_configuration_json, reference_json, recovery_manifest_json,
                 requirements_json, delivery, delivery_reason, delivery_target_session_id,
                 context_selection_id, deferred,
                 CASE WHEN NOT deferred OR deferred IS NULL THEN intent_json ELSE 'null' END AS intent_json,
                 CASE WHEN NOT deferred OR deferred IS NULL THEN decision_source_json ELSE 'null' END AS decision_source_json,
                 CASE WHEN NOT deferred OR deferred IS NULL THEN result_json END AS result_json,
                 CASE WHEN json_type(decision_source_json,'$.modelExecutionId')='text'
                   THEN json_extract(decision_source_json,'$.modelExecutionId') END AS source_model_id
               FROM candidates`,
                96 * 1024,
                ...toolIds,
              )
            : [];
          const tools: ExecutionRecord[] = [];
          const deferredTools: ExecutionRecord[] = [];
          for (const row of toolRows) {
            (row.deferred ? deferredTools : tools).push(this.execution(row));
          }
          const assistantSources = messages.flatMap((message) =>
            message.role === 'assistant' && message.sourceIds?.length === 1
              ? message.sourceIds
              : [],
          );
          const modelIds = [
            ...new Set([
              ...assistantSources,
              ...toolRows.flatMap(({ source_model_id }) =>
                typeof source_model_id === 'string' ? [source_model_id] : [],
              ),
            ]),
          ];
          const models = modelIds.length
            ? this.rows(
                `SELECT id, session_id, run_id, origin_store_id, root_work_command_id,
                  root_work_seq, parent_execution_id, child_session_id, cancel_with_parent,
                  call_id, kind, adapter_id, definition_version, state, cancel_requested_at,
                  result_revision, delivery, delivery_reason, ${agentSpawnCalls}
              FROM execution WHERE kind='model' AND session_id=?
              AND id IN (${modelIds.map(() => '?').join(',')}) ORDER BY rowid`,
                read.expectedStoreId,
                selected.id,
                ...modelIds,
              ).flatMap((row) => {
                const batches = agentSpawnBatches(row.agent_spawn_calls);
                return batches ? [this.executionState(row, { agentSpawnBatches: batches })] : [];
              })
            : [];
          const humanInputSources = [...new Set(assistantSources)];
          const humanInputModels = humanInputSources.length
            ? this.rows(
                `SELECT * FROM execution WHERE session_id=?
                  AND id IN (${humanInputSources.map(() => '?').join(',')})
                  AND json_type(decision_source_json, '$.humanInputInterpretation') IS NOT NULL`,
                selected.id,
                ...humanInputSources,
              ).map((row) => this.execution(row))
            : [];
          const runIds = [
            ...new Set(
              [...messages, ...tools, ...deferredTools].flatMap(({ runId }) =>
                runId ? [runId] : [],
              ),
            ),
          ];
          const runs = runIds.length
            ? this.rows(
                `SELECT run.*, ${compressionResetRunSql} AS compression_reset
             FROM run WHERE id IN (${runIds.map(() => '?').join(',')}) ORDER BY rowid`,
                ...runIds,
              ).map((row) => this.runRecord(row))
            : [];
          const reviewIds = toolRows
            .filter((row) => row.adapter_id === 'planning.review' && row.definition_version === '1')
            .map((row) => row.id!);
          const reviews = reviewIds.length
            ? this.rows(
                `SELECT i.* FROM interaction i JOIN execution e ON e.id=i.execution_id
              WHERE i.execution_id IN (${reviewIds.map(() => '?').join(',')})
              AND i.session_id=? AND i.session_id=e.session_id AND i.origin_store_id=e.origin_store_id
              AND i.run_id=e.run_id AND i.attempt=e.attempt
              AND i.kind='plan_review' AND i.definition_id=e.adapter_id AND i.definition_version=e.definition_version
              AND i.state IN ('answered','cancelled') ORDER BY i.id`,
                ...reviewIds,
                selected.id,
              ).map(interactionRecord)
            : [];
          const { storeId, lastChangeCursor: snapshotCursor } = this.metadata();
          const origins =
            read.messageSubjectId === undefined
              ? undefined
              : readConversationOrigins(
                  this,
                  {
                    expectedStoreId: storeId,
                    sessionId: selected.id,
                    subjectId: read.messageSubjectId,
                  },
                  [...messages, ...openingInputs],
                );
          const outputs =
            read.outputSubjectId === undefined
              ? undefined
              : readConversationOutputs(this, selected, storeId, read.outputSubjectId, runs);
          this.db.run('COMMIT');
          return {
            storeId,
            snapshotCursor,
            highWaterSeq,
            session: selected,
            hasEarlier,
            messages,
            openingInputs,
            ...(origins === undefined ? {} : { origins }),
            runs,
            tools,
            deferredTools,
            models,
            humanInputModels,
            reviews,
            ...(outputs ? { outputs } : {}),
          };
        } catch (error) {
          return this.rollback(error);
        }
      }
      case 'listMessageChanges': {
        this.db.run('BEGIN');
        try {
          const page = readMessageChanges(
            this,
            args[0] as Parameters<Store['listMessageChanges']>[0],
          );
          this.db.run('COMMIT');
          return page;
        } catch (error) {
          return this.rollback(error);
        }
      }
      case 'listMessages': {
        const options = args[1] as Parameters<Store['listMessages']>[1];
        this.db.run('BEGIN');
        try {
          const messages = readPublicMessages(
            this,
            String(args[0]),
            options?.afterSeq ?? '0',
            options?.upperSeq ?? '9223372036854775807',
            limit(options?.limit),
            undefined,
            options?.newestFirst,
          );
          this.db.run('COMMIT');
          return messages;
        } catch (error) {
          return this.rollback(error);
        }
      }
      case 'listSessionHistoryEntries':
        return readPublicMessageEntries(this, String(args[0]), String(args[2]), String(args[1]));
      case 'getSessionState':
      case 'getView': {
        this.db.run('BEGIN');
        try {
          const id = String(args[0]);
          const session = this.row('SELECT * FROM session WHERE id=?', id);
          if (!session) throw new AgentError('session_not_found');
          const meta = this.metadata();
          const lightweight = method === 'getSessionState';
          const visibleRuns = conversationHistoryWhere(this, id, 'origin.seq');
          const visibleInputs = conversationHistoryWhere(this, id, 'm.seq');
          const active = "state IN ('planned','dispatching','running','outcome_unknown')";
          let remainingAgentSpawnBytes = agentSpawnViewBytes;
          const compressionContextUsage = publishedCompressionUsage(
            this,
            meta.storeId,
            id,
            String(session.context_selection_id),
            String(session.next_seq),
          );
          const value = {
            session: this.session(session),
            forkOrigin: readForkOrigin(this, session),
            forkModel: readForkModel(this, session),
            ...(compressionContextUsage ? { compressionContextUsage } : {}),
            // Keep the original protocol anchor as well as current work after a long
            // conversation. Union identities once in the same reading transaction.
            runs: this.rows(
              `SELECT * FROM (
              SELECT run.rowid AS allocation_order, ${
                lightweight
                  ? `
                id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,
                context_selection_id,status,is_active,cancel_requested,started_at,deadline_at,finished_at,reason,
                CASE WHEN rowid IN (
                  SELECT min(rowid) FROM run WHERE session_id=?
                  UNION SELECT max(rowid) FROM run WHERE session_id=?
                ) THEN config_json END AS model_config
              `
                  : 'run.*'
              }, CASE WHEN substr(run.origin_command_id,1,7)='report-'
                THEN ${acceptedAgentReportPositionSql('run')} END AS agent_report_position,
                ${compressionResetRunSql} AS compression_reset,
                NOT EXISTS (
                SELECT 1 FROM command origin WHERE origin.id=run.origin_command_id
                  AND ${
                    visibleInputs.args.length
                      ? `(
                    (origin.kind NOT IN ('run.start','input.follow_up') AND ${visibleRuns.sql})
                    OR (origin.kind IN ('run.start','input.follow_up') AND EXISTS (
                      SELECT 1 FROM message m WHERE m.run_id=run.id AND m.session_id=run.session_id
                        AND m.role='user' AND ${visibleInputs.sql}
                    ))
                  )`
                      : visibleRuns.sql
                  }
              ) AS transcript_excluded
              FROM run WHERE rowid IN (
                SELECT rowid FROM run WHERE session_id=? AND is_active=1
                UNION SELECT rowid FROM (
                  SELECT rowid FROM run WHERE session_id=? ORDER BY rowid LIMIT 1
                )
                UNION SELECT rowid FROM (
                  SELECT rowid FROM run WHERE session_id=? ORDER BY rowid DESC LIMIT 200
                )
              )
              ) WHERE NOT transcript_excluded OR allocation_order=(
                SELECT min(rowid) FROM run WHERE session_id=?
              ) ORDER BY allocation_order`,
              ...(lightweight ? [id, id] : []),
              ...visibleRuns.args,
              ...visibleInputs.args,
              id,
              id,
              id,
              id,
            ).map((row) =>
              lightweight
                ? {
                    ...this.runState(row),
                    configuration: this.runModelConfiguration(row.model_config),
                  }
                : this.runRecord(row),
            ),
            executions: this.rows(
              `SELECT ${
                lightweight
                  ? `
                id, session_id, run_id, origin_store_id, root_work_command_id, root_work_seq,
                parent_execution_id, child_session_id, cancel_with_parent, call_id, kind, adapter_id,
                definition_version, state, cancel_requested_at, result_revision, delivery, delivery_reason, dispatched,
                CASE WHEN kind='tool' AND ${active} AND adapter_id NOT LIKE 'shell.%'
                  AND length(CAST(intent_json AS BLOB))<=2048
                  AND (adapter_id!='task.events' OR (
                    definition_version='1'
                    AND json_extract(decision_source_json,'$.kind')='model_decision'
                    AND EXISTS (
                      SELECT 1 FROM execution model
                      JOIN json_each(model.decision_source_json,'$.toolBindings') binding
                      WHERE model.id=json_extract(execution.decision_source_json,'$.modelExecutionId')
                        AND model.kind='model' AND model.state='succeeded'
                        AND model.run_id=execution.run_id AND model.session_id=execution.session_id
                        AND model.origin_store_id=execution.origin_store_id
                        AND model.step_id=execution.step_id
                        AND json_extract(binding.value,'$.id')='task.events'
                        AND json_extract(binding.value,'$.version')='1'
                        AND json_extract(binding.value,'$.extensionId')='builtin.task'
                    )
                  )) THEN intent_json END AS display_input,
                CASE WHEN kind='model' AND json_valid(decision_source_json)
                  AND json_extract(decision_source_json,'$.kind')='model_request'
                  AND length(CAST(decision_source_json -> '$.retry' AS BLOB))<=1024
                  THEN decision_source_json -> '$.retry' END AS retry,
                CASE WHEN kind='model' AND state='failed' AND json_valid(result_json)
                  AND length(json_extract(result_json,'$.code'))<=128
                  THEN json_extract(result_json,'$.code') END AS model_failure_code,
                CASE WHEN kind='model' AND state='failed' AND json_valid(result_json)
                  THEN json_extract(result_json,'$.incomplete') END AS model_incomplete,
                CASE WHEN kind='model' AND state='failed' AND json_valid(result_json)
                  AND length(json_extract(result_json,'$.modelFailure.detail'))<=128
                  THEN json_extract(result_json,'$.modelFailure.detail') END AS model_failure_detail,
                CASE WHEN kind='model' AND state='failed' AND json_valid(result_json)
                  AND json_type(result_json,'$.modelFailure.providerMessage')='text'
                  AND length(CAST(json_extract(result_json,'$.modelFailure.providerMessage') AS BLOB))<=2048
                  THEN json_extract(result_json,'$.modelFailure.providerMessage') END AS model_provider_message,
                CASE WHEN kind='tool' AND adapter_id='planning.review' AND definition_version='1'
                  AND state='succeeded' AND dispatched AND json_valid(result_json)
                  AND json_extract(result_json,'$.details.decision')='deny'
                  AND json_extract(result_json,'$.control.kind')='stop_work'
                  THEN 1 END AS plan_review_skipped,
                CASE WHEN kind='job' AND adapter_id='shell.command' AND definition_version='1'
                  AND state='planned' AND NOT dispatched AND parent_execution_id IS NOT NULL
                  AND json_type(intent_json,'$.gui') IN ('true','text') THEN 1 END AS graphical_shell_review,
                ${agentSpawnCalls}
              `
                  : '*'
              } FROM execution WHERE rowid IN (
                SELECT rowid FROM execution WHERE session_id=? AND ${active}
                UNION SELECT rowid FROM (
                  SELECT rowid FROM execution WHERE session_id=? ORDER BY rowid DESC LIMIT 200
                )
              ) ORDER BY rowid DESC`,
              ...(lightweight ? [meta.storeId] : []),
              id,
              id,
            )
              .map((row) => {
                if (!lightweight) return this.execution(row);
                if (row.plan_review_skipped)
                  return this.executionState(row, { planReviewSkipped: true });
                if (
                  row.kind === 'tool' &&
                  row.adapter_id === 'task.events' &&
                  row.definition_version === '1' &&
                  row.display_input === '{}' &&
                  row.dispatched &&
                  row.cancel_requested_at === null &&
                  (row.state === 'dispatching' || row.state === 'running')
                ) {
                  const refs = readRunAgentWaitRefs(this, {
                    expectedStoreId: meta.storeId,
                    sessionId: id,
                    executionId: String(row.id),
                  });
                  if (refs !== undefined && refs.length <= 200) {
                    return this.executionState(row, {
                      agentWaitDispatchIds: refs.map(({ executionId }) => executionId),
                    });
                  }
                }
                // Spend the optional display budget on the newest sealed batches first.
                const batches = agentSpawnBatches(row.agent_spawn_calls);
                const bytes = batches ? Buffer.byteLength(JSON.stringify(batches)) : 0;
                if (bytes > remainingAgentSpawnBytes) return this.executionState(row);
                remainingAgentSpawnBytes -= bytes;
                return this.executionState(
                  row,
                  batches ? { agentSpawnBatches: batches } : undefined,
                );
              })
              .reverse(),
            messages: lightweight
              ? readCompressionStateMessages(this, id, String(session.next_seq))
              : (args[1] as { includeMessages?: false } | undefined)?.includeMessages === false
                ? []
                : readPublicMessages(this, id, '0', '9223372036854775807', 200),
            snapshotCursor: meta.lastChangeCursor,
            storeId: meta.storeId,
          };
          this.db.run('COMMIT');
          return value;
        } catch (error) {
          return this.rollback(error);
        }
      }
      case 'setRunResultWait':
        return this.tx(() => {
          this.identity(input.expectedStoreId);
          const ids = (args[0] as Parameters<Store['setRunResultWait']>[0]).executionIds;
          if (
            !Array.isArray(ids) ||
            new Set(ids).size !== ids.length ||
            ids.some((id) => typeof id !== 'string' || !id || id.length > 256)
          )
            throw new AgentError('invalid_wait_targets');
          const run = this.row('SELECT * FROM run WHERE id=?', input.runId);
          if (!run?.is_active) throw new AgentError('run_not_active');
          this.active(input.owner, String(run.origin_command_id), String(run.id));
          const refs = parse(run.requirements_json) as unknown as RequirementRef[];
          for (const id of ids) {
            const execution = this.row(
              'SELECT * FROM execution WHERE id=? AND session_id=?',
              id,
              run.session_id!,
            );
            const parent =
              execution?.parent_execution_id &&
              this.row('SELECT * FROM execution WHERE id=?', execution.parent_execution_id);
            let ancestor = parent;
            const seen = new Set<string>();
            while (ancestor && ancestor.run_id === null) {
              if (seen.has(String(ancestor.id)) || seen.size >= 32)
                throw new AgentError('required_result_unverifiable');
              seen.add(String(ancestor.id));
              if (
                ancestor.kind !== 'tool' ||
                ancestor.origin_store_id !== input.expectedStoreId ||
                ancestor.session_id !== run.session_id ||
                ancestor.cancel_requested ||
                ancestor.root_work_command_id !== run.root_work_command_id ||
                String(ancestor.root_work_seq) !== String(run.root_work_seq)
              )
                throw new AgentError('required_result_unverifiable');
              ancestor =
                ancestor.parent_execution_id &&
                this.row('SELECT * FROM execution WHERE id=?', ancestor.parent_execution_id);
            }
            if (
              execution?.kind !== 'job' ||
              !parent ||
              !ancestor ||
              ancestor.run_id !== run.id ||
              ancestor.kind !== 'tool' ||
              ancestor.origin_store_id !== input.expectedStoreId ||
              ancestor.session_id !== run.session_id ||
              ancestor.cancel_requested ||
              ancestor.origin_command_id !== run.origin_command_id ||
              ancestor.root_work_command_id !== run.root_work_command_id ||
              String(ancestor.root_work_seq) !== String(run.root_work_seq) ||
              execution.origin_store_id !== input.expectedStoreId ||
              execution.root_work_command_id !== run.root_work_command_id ||
              String(execution.root_work_seq) !== String(run.root_work_seq)
            )
              throw new AgentError('result_wait_changed');
            const session = this.row(
              'SELECT context_selection_id FROM session WHERE id=?',
              run.session_id!,
            );
            if (execution.context_selection_id !== session?.context_selection_id)
              throw new AgentError('context_rewound');
            const match = refs.some((ref) => {
              if (
                ref.runId !== run.id ||
                ref.phase === 'dispatch' ||
                ref.originStoreId !== input.expectedStoreId
              )
                return false;
              const record = this.row(
                "SELECT * FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
                ref.extensionId,
                ref.sessionId,
                ref.recordKey,
              );
              if (
                !record ||
                String(record.revision) !== ref.revision ||
                record.origin_store_id !== input.expectedStoreId
              )
                return false;
              const value = parse(record.json) as Record<string, Json>;
              return (
                value.executionId === id &&
                value.runId === run.id &&
                value.sessionId === run.session_id &&
                value.originStoreId === input.expectedStoreId &&
                value.originCommandId === execution.origin_command_id &&
                value.parentExecutionId === execution.parent_execution_id &&
                value.rootWorkCommandId === execution.root_work_command_id &&
                value.rootWorkSeq === String(execution.root_work_seq) &&
                this.row(
                  'SELECT extension_id FROM command WHERE id=?',
                  execution.origin_command_id!,
                )?.extension_id === ref.extensionId &&
                value.contextSelectionId === session?.context_selection_id
              );
            });
            if (!match) throw new AgentError('required_result_unverifiable');
          }
          const json = canonicalJson(ids);
          if (run.waiting_results_json !== json) {
            this.run(
              "UPDATE run SET waiting_results_json=?,status=CASE WHEN ?<>'[]' THEN 'waiting_execution' WHEN status='waiting_execution' THEN 'running' ELSE status END WHERE id=?",
              json,
              json,
              run.id!,
            );
            this.event(String(run.session_id), String(run.id), 'run.result_wait_changed');
          }
          return this.runRecord(this.row('SELECT * FROM run WHERE id=?', run.id!)!);
        });
      case 'finishRun':
        return this.tx(() => this.finishRun(input as Parameters<Store['finishRun']>[0]));
      case 'cancelCommand':
      case 'cancelWork':
        return cancel(
          this,
          args[0] as Parameters<Store['cancelCommand']>[0] | Parameters<Store['cancelWork']>[0],
        );
      case 'getSessionLogs':
        return getSessionLogs(this, args[0] as Parameters<Store['getSessionLogs']>[0]);
      case 'openTrajectory':
        return openTrajectory(this, args[0] as Parameters<Store['openTrajectory']>[0]);
      case 'readTrajectoryEvents':
        return readTrajectoryEvents(this, args[0] as Parameters<Store['readTrajectoryEvents']>[0]);
      case 'readTrajectoryBinding':
        return readTrajectoryBinding(
          this,
          args[0] as Parameters<Store['readTrajectoryBinding']>[0],
        );
      case 'getChanges': {
        this.db.run('BEGIN');
        try {
          const meta = this.metadata();
          const after = String(input.after);
          if (!/^(0|[1-9][0-9]*)$/.test(after) || BigInt(after) > 9223372036854775807n)
            throw new AgentError('invalid_cursor');
          if (BigInt(after) > BigInt(meta.lastChangeCursor)) throw new AgentError('cursor_ahead');
          if (BigInt(after) < BigInt(meta.replayFloor)) throw new AgentError('cursor_expired');
          const scopes = input.sessionIds as string[] | undefined;
          const filter = scopes
            ? ` AND scope_session_id IN (${scopes.map(() => '?').join(',') || 'NULL'})`
            : '';
          const events = this.rows(
            `SELECT * FROM change_event WHERE cursor>?${filter} ORDER BY cursor LIMIT ?`,
            after,
            ...(scopes ?? []),
            limit(input.limit),
          ).map((row) => {
            const sessionId = row.scope_session_id === null ? null : String(row.scope_session_id);
            const objectId = String(row.object_id);
            const type = String(row.type);
            const saved = parse(row.payload_json);
            let payload =
              sessionId && type === 'message.updated'
                ? messageChangePayload(saved)
                : unwrapChangePayload(saved);
            if (payload === null && sessionId && type === 'extension.record_updated') {
              const outputRunId = outputChangeRunId(this, sessionId, objectId);
              if (outputRunId) payload = { outputRunId };
            }
            return {
              cursor: String(row.cursor),
              sessionId,
              objectId,
              revision: String(row.revision),
              type,
              payload,
            };
          });
          this.db.run('COMMIT');
          return { metadata: meta, events };
        } catch (error) {
          return this.rollback(error);
        }
      }

      default:
        throw new AgentError('unsupported_store_operation');
    }
  }
  sessionTokenUsage(expectedStoreId: string, sessionId: string, throughCursor?: string) {
    this.identity(expectedStoreId);
    const rows = this.rows(
      `SELECT json_extract(result_json,'$.usage') AS usage_json FROM execution
       WHERE session_id=? AND origin_store_id=? AND kind='model'
       AND state IN ('succeeded','failed','cancelled','outcome_unknown')
       ${throughCursor === undefined ? '' : 'AND (completed_cursor IS NULL OR completed_cursor<=?)'} ORDER BY rowid`,
      sessionId,
      expectedStoreId,
      ...(throughCursor === undefined ? [] : [BigInt(throughCursor)]),
    );
    return recordedTokenUsage(
      rows.map((row) => (row.usage_json ? parse(row.usage_json) : undefined)),
    );
  }
  finishRun(input: Parameters<Store['finishRun']>[0]): RunRecord {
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
    const userStopped = status === 'cancelled' && userStopCommand(this, input.runId);
    if (status === 'cancelled' && run.cancel_requested) {
      const history = stoppedModelHistory(this, input.runId);
      if (history) {
        if (!matchesStoppedModelProof(history, input.stoppedModelOutput))
          throw new AgentError('recovery_tool_history_changed');
        recordStoppedTools(this, input.expectedStoreId, input.stoppedModelOutput);
      }
    }
    if (input.status === 'completed') {
      const handoffInputId = input.inputHandoffCommandId
        ? assertHumanRunHandoff(this, {
            expectedStoreId: input.expectedStoreId,
            owner: input.owner,
            runId: input.runId,
            inputHandoffCommandId: input.inputHandoffCommandId,
          })
        : undefined;
      assertInputBoundary(this, String(input.runId), handoffInputId);
      this.active(input.owner, String(run.origin_command_id), input.runId);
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
    this.event(String(run.session_id), String(input.runId), 'run.finished');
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
      const target = this.row('SELECT * FROM command WHERE id=?', targetId)!;
      this.run(
        "UPDATE command SET status='rejected',cancelled=1,cancel_requested_at=?,receipt_json=? WHERE id=?",
        Date.now(),
        canonicalJson({ outcome: 'steered_before_apply', steerCommandId: input.commandId }),
        targetId,
      );
      recordHumanCommandRejection(this, target, 'steered_before_apply', false);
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
    if (
      BigInt(this.row('SELECT next_seq FROM session WHERE id=?', id)!.next_seq!) >=
      9223372036854775807n
    )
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
    if (this.hasStartupWorktrees) {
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
      canonicalJson(request),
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
function parse(value: string | number | bigint | null | undefined): Json {
  return value === null || value === undefined ? null : (JSON.parse(String(value)) as Json);
}
function hash(value: Json): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
function limit(value: unknown): number {
  return Math.min(200, Math.max(1, Number(value) || 100));
}
export type StoreMethod = Exclude<
  keyof Store,
  'close' | 'acquireSessionOwner' | 'releaseSessionOwner' | 'inspectOwnerDispatch'
>;
