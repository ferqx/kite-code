import { randomUUID } from 'node:crypto';
import { canonicalJson } from '../../../json';
import { isOrdinaryContextRefreshRequest } from '../../../model-request-identity';
import { fileEditBatchSeal } from '../../file-edit-batch';
import type { ExecutionAdmission, Store } from '../../port';
import { AgentError, type Json, type OwnerRef, type RequirementRef } from '../../types';
import { readOriginalAgentReport } from '../agent-result-display';
import { hasAnsweredAsyncQuestion, receiveAsyncQuestions } from '../async-questions';
import { verifyAuthorizationCheckDispatch } from '../authorization-check';
import { autoAuthorizationContext } from '../authorization-policy-evidence';
import { assertCurrentChildPurpose, assertCurrentExecutionPurpose } from '../child-operations';
import {
  beginCompression,
  commitCompression,
  getCompressionOrigin,
  resetCompression,
  resetCompressionBody,
  verifyCompressionModel,
} from '../compression-operations';
import { applyMessageEdit, callContextSelection } from '../context-selection-operations';
import { assertDispatchReadSet } from '../dispatch-read-set';
import { assertNoExecutionGroupFence } from '../execution-group-safety';
import { forkSession, getMessageOrigin } from '../fork-operations';
import {
  prepareForkReadonlySources,
  readForkSourceMessage,
  readForkSourceProjection,
} from '../fork-readonly-sources';
import { readForkRecordSources } from '../fork-record-sources';
import { verifyHostControlDispatch, verifyHostControlReads } from '../host-control-dispatch';
import { readHumanWorkEligibility, readHumanWorkState } from '../human-work-control';
import {
  applyInput,
  assertInputBoundary,
  assertRunContinuation,
  listPendingInputs,
} from '../input-operations';
import { callInteraction, verifyInteractionDispatch } from '../interaction-operations';
import { callJobReconciliation } from '../job-reconcile-operations';
import {
  applyJobReport,
  listPendingJobReports,
  runnableCommandPredicate,
  verifyJobReportRecovery,
} from '../job-report-operations';
import { verifyMcpBorrow } from '../mcp-borrow';
import { verifyModelBody } from '../model-body';
import {
  assertMutationIntent,
  commitMutationCheck,
  listMutationFacts,
  registerMutationIntent,
} from '../mutation-operations';
import {
  assertManualCompressionHistoryReady,
  blockedOwnerAction,
  hasUnknownOwnerEffects,
  independentOwnerInput,
  listPendingOutputCollectionCommands,
  ordinaryOwnerInput,
  verifyLifecycleOrigin,
} from '../owner-dispatch';
import { getPendingInputQueue, mutatePendingInputQueue } from '../pending-input-queue';
import { callPermissionGrant, verifyPermissionGrantDispatch } from '../permission-grants';
import { assertContextRefreshPlan } from '../recovery-audit-validation';
import { intentText } from '../request-bodies';
import { readFirstSessionRun } from '../session-first-run';
import { manageSession } from '../session-management-operations';
import { readLatestBusinessModelPreference } from '../session-model-preference';
import { claimAutomaticSessionTitle } from '../session-title-operations';
import {
  bindAutomaticSessionTitle,
  closeAutomaticSessionTitle,
  publishAutomaticSessionTitle,
  readAutomaticSessionTitlePublication,
} from '../session-title-publication';
import { verifyShellReview } from '../shell-review';
import { adoptStartupWorktreeMessage } from '../startup-worktree';
import { compressionResetRunSql, hash, type Input, limit, parse } from './contracts';
import type { SqliteOperations } from './core';
import { callExecution } from './execution';

export function callCommands(this: SqliteOperations, method: string, args: unknown[]): unknown {
  const input = args[0] as Input;
  switch (method) {
    case 'acceptCommand':
      return this.tx(() =>
        this.acceptCommandInTransaction(input, args[1] as Parameters<Store['acceptCommand']>[1]),
      );
    case 'readHumanWorkState':
      return readHumanWorkState(this, args[0] as Parameters<Store['readHumanWorkState']>[0]);
    case 'readHumanWorkEligibility':
      return readHumanWorkEligibility(
        this,
        args[0] as Parameters<Store['readHumanWorkEligibility']>[0],
      );
    case 'getCommand': {
      const row = this.row('SELECT * FROM command WHERE id=?', String(args[0]));
      if (args[1] === 'wait' && row && blockedOwnerAction(this, row))
        throw new AgentError('recovery_required');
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
        if (
          command.status !== 'accepted' ||
          (!input.hostRevocation && blockedOwnerAction(this, command))
        )
          return this.command(command);
        this.run(
          "UPDATE command SET status=?,receipt_json=? WHERE id=? AND session_id=? AND status='accepted'",
          input.needsReview ? 'needs_review' : 'rejected',
          canonicalJson({ reason: input.reason }),
          input.commandId,
          String(command.session_id),
        );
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
        if (command.target_command_id !== null) throw new AgentError('input_processing_removed');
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
            "SELECT id FROM command WHERE session_id=? AND kind='input.follow_up' AND status='accepted' AND cancelled=0 AND COALESCE(pending_order,seq)<? LIMIT 1",
            String(command.session_id),
            command.pending_order ?? command.seq!,
          )
        )
          throw new AgentError('input_order_conflict');
        const request = parse(command.request_json) as Record<string, Json>;
        const predecessor =
          command.kind === 'run.start' && request.continuation !== undefined
            ? assertRunContinuation(
                this,
                {
                  sessionId: String(command.session_id),
                  subjectId: String(command.subject_id),
                  expectedStoreId: input.expectedStoreId,
                  commandId: input.commandId,
                },
                request as unknown as Extract<
                  import('../../types').CommandRequest,
                  { kind: 'run.start' }
                >,
              )
            : undefined;
        const conversationTurnId = predecessor
          ? (this.runState(predecessor).conversationTurnId ?? String(predecessor.id))
          : undefined;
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
          canonicalJson({
            runId: id,
            ...(predecessor ? { previousRunId: String(predecessor.id), conversationTurnId } : {}),
          }),
          input.commandId,
        );
        if (
          !predecessor &&
          !['context.compress', 'context.compression.reset'].includes(String(command.kind))
        ) {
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
        if (
          command.kind === 'context.compression.reset' &&
          request.expectedCompressionId === null
        ) {
          resetCompressionBody(this, {
            expectedStoreId: input.expectedStoreId,
            owner: input.owner,
            runId: id,
            expectedContextSelectionId: String(request.expectedContextSelectionId),
            expectedCompressionId: null,
          });
        }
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
    case 'readRunRequirements': {
      const row = this.row('SELECT requirements_json FROM run WHERE id=?', String(args[0]));
      return row ? parse(row.requirements_json) : null;
    }
    case 'readExecutionAdmission': {
      const row = this.row(
        `SELECT id,attempt,call_id,kind,adapter_id,definition_version,session_id,run_id,
          origin_store_id,origin_command_id,root_work_command_id,root_work_seq,
          interaction_binding_json,parent_execution_id,cancel_with_parent,
          EXISTS (SELECT 1 FROM execution parent WHERE parent.id=execution.parent_execution_id AND parent.interaction_binding_json IS NOT NULL) AS parent_interaction
          FROM execution WHERE id=?`,
        String(args[0]),
      );
      if (!row) return null;
      return {
        id: String(row.id),
        attempt: Number(row.attempt),
        callId: String(row.call_id),
        kind: row.kind as ExecutionAdmission['kind'],
        definitionId: String(row.adapter_id),
        definitionVersion: String(row.definition_version),
        sessionId: String(row.session_id),
        runId: row.run_id === null ? null : String(row.run_id),
        originStoreId: String(row.origin_store_id),
        originCommandId: String(row.origin_command_id),
        rootWorkCommandId: String(row.root_work_command_id),
        rootWorkSeq: String(row.root_work_seq),
        interactionBinding: parse(
          row.interaction_binding_json,
        ) as ExecutionAdmission['interactionBinding'],
        parentExecutionId:
          row.parent_execution_id === null ? null : String(row.parent_execution_id),
        cancelWithParent: Boolean(row.cancel_with_parent),
        parentHasInteraction: Boolean(row.parent_interaction),
      } satisfies ExecutionAdmission;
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
          this.event(execution.sessionId, execution.id, 'execution.file_edit_batch_split', retired);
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
          intentText(this, input.executionId, input.input, input.definitionId),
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
    case 'readCoveredShellReceipts':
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
      return readForkSourceMessage(this, args[0] as Parameters<Store['readForkSourceMessage']>[0]);
    case 'readForkSourceProjection':
      return readForkSourceProjection(
        this,
        args[0] as Parameters<Store['readForkSourceProjection']>[0],
      );
    case 'readForkRecordSources':
      return readForkRecordSources(this, args[0] as Parameters<Store['readForkRecordSources']>[0]);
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
    case 'receiveAsyncQuestions':
      return receiveAsyncQuestions(this, args[0] as Parameters<Store['receiveAsyncQuestions']>[0]);
    case 'requestQuestionBatch':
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
    case 'verifyDispatchedTool':
      // A Tool may have waited for a shared transport after Core dispatched it.
      // Recheck mutable authority from the original receipt without reissuing it.
      return this.tx(() => {
        this.identity(input.expectedStoreId);
        const check = args[0] as Parameters<Store['verifyDispatchedTool']>[0];
        const execution = this.row('SELECT * FROM execution WHERE id=?', check.executionId);
        if (
          execution?.state !== 'dispatching' ||
          execution.kind !== 'tool' ||
          execution.cancel_requested ||
          execution.run_id !== check.runId ||
          execution.session_id !== check.sessionId ||
          execution.adapter_id !== check.definitionId ||
          execution.definition_version !== check.definitionVersion
        )
          throw new AgentError('execution_not_dispatchable');
        this.active(check.owner, String(execution.origin_command_id), check.runId);
        this.ancestors(check.owner, check.executionId);
        assertCurrentExecutionPurpose(this, execution);
        const authorization = parse(
          execution.dispatch_authorization_json,
        ) as unknown as Input['authorization'];
        if (!authorization?.allowed || authorization.inputDigest !== check.inputDigest)
          throw new AgentError('permission_denied');
        const dispatch = { ...input, authorization };
        // An independent host may still depend on the original connection grant.
        // Clearing it while queued must affect only its actual borrowers.
        verifyMcpBorrow(this, dispatch);
        verifyPermissionGrantDispatch(this, dispatch);
        verifyInteractionDispatch(this, execution, dispatch);
        verifyHostControlDispatch(this, execution, dispatch);
        verifyShellReview(this, execution, dispatch);
        return null;
      });
    case 'markDispatching':
      return this.tx(() => {
        this.identity(input.expectedStoreId);
        const execution = this.row('SELECT * FROM execution WHERE id=?', input.executionId);
        if (!execution) throw new AgentError('execution_not_found');
        if (execution.kind === 'model' && execution.run_id === null)
          throw new AgentError('invalid_runless_execution');
        assertCurrentExecutionPurpose(this, execution);
        assertNoExecutionGroupFence(this, String(execution.session_id), String(execution.id));
        const originalCommand = this.active(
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
        if (
          execution.kind === 'model' &&
          run &&
          decisionSource &&
          typeof decisionSource === 'object' &&
          !Array.isArray(decisionSource) &&
          isOrdinaryContextRefreshRequest(decisionSource, execution.id) &&
          hasAnsweredAsyncQuestion(this, input.expectedStoreId, String(run.id))
        )
          throw new AgentError('input_pending');
        assertMutationIntent(this, execution);
        if (execution.kind === 'tool' && String(execution.adapter_id).startsWith('mcp.'))
          verifyMcpBorrow(this, input);
        verifyPermissionGrantDispatch(this, input);
        verifyInteractionDispatch(this, execution, input);
        verifyHostControlDispatch(this, execution, input);
        // A previously planned action can still be blocked while awaiting authorization.
        if (
          execution.kind === 'job' &&
          execution.run_id === null &&
          decisionSource &&
          typeof decisionSource === 'object' &&
          !Array.isArray(decisionSource) &&
          decisionSource.kind === 'action_decision' &&
          // Direct child Actions inherit their carrier, unlike private nested Tool Actions.
          (execution.parent_execution_id === null ||
            this.childCarrier(originalCommand)?.id === execution.parent_execution_id) &&
          !verifyLifecycleOrigin(this, input.owner, originalCommand, decisionSource) &&
          !(
            decisionSource.hostRevocation === true &&
            input.authorization.snapshot?.namespace === 'agent.host-revocation' &&
            input.authorization.revision === 'builtin-browser-host-revocation'
          ) &&
          blockedOwnerAction(this, originalCommand, true)
        )
          throw new AgentError('recovery_required');
        verifyAuthorizationCheckDispatch(this, input);
        const shellPolicy = verifyShellReview(this, execution, input);
        assertDispatchReadSet(this, execution, input);
        this.fileEditBatchRows(execution, 'dispatch');
        this.run(
          "UPDATE execution SET state='dispatching',dispatched=1,dispatch_authorization_json=? WHERE id=?",
          canonicalJson({
            ...input.authorization,
            ...(execution.kind === 'tool' || execution.adapter_id === 'computer.action'
              ? { toolPolicy: 'classified' }
              : {}),
            ...(shellPolicy ? { shellPolicy } : {}),
            ...(execution.kind === 'tool' || execution.kind === 'job' ? { authority: 'host' } : {}),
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
      return listPendingJobReports(this, args[0] as Parameters<Store['listPendingJobReports']>[0]);
    default:
      return callExecution.call(this, method, args);
  }
}
