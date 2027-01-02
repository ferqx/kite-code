import { isImageObservation } from '../../../execution/image-window';
import { canonicalJson } from '../../../json';
import { bodyReference } from '../../../model-body';
import { coveredFileEdit } from '../../file-edit-batch';
import type { Store } from '../../port';
import {
  AgentError,
  type Json,
  type RequirementRef,
  USER_STOPPED_UNDISPATCHED_TOOL,
} from '../../types';
import { settleAgentMessages } from '../agent-mail-operations';
import { closeOutstandingAsyncQuestions } from '../async-questions';
import { cancelWorkBody, undispatchedToolSettlement, userStopCommand } from '../cancel-operations';
import { spawnDisplay } from '../child-display';
import { assertCurrentExecutionPurpose } from '../child-operations';
import { learnAtSettlement, readCalibration } from '../context-calibration';
import { readHistoricallyConfirmedImageMembers } from '../historical-image-members';
import { verifyHostControlReads } from '../host-control-dispatch';
import { closeUndispatchedApproval, savedApprovalDenial } from '../interaction-operations';
import { finishJobDelivery } from '../job-operations';
import { registerJobReport } from '../job-report-operations';
import { mcpLabelSql, projectMcpDisplay } from '../mcp-display';
import { verifyModelBody } from '../model-body';
import { modelFirstOutput } from '../model-first-output';
import { modelOutputOf, verifyModelOutput } from '../model-output';
import { settleMutation } from '../mutation-operations';
import {
  registerOutputCollectionAtTerminal,
  registerToolOutputAtTerminal,
} from '../output-collection';
import { steeredRunPredicate } from '../pending-input-queue';
import { finalizeSessionExecutionRoot } from '../session-execution-root';
import {
  contextObservationRevision,
  listPendingTurnContexts,
  readForkContextSource,
  readPendingTurnContext,
  readSavedTurnContext,
  settlePendingTurnContext,
  turnContextModel,
} from '../turn-context-estimates';
import { type Input, limit, parse } from './contracts';
import type { SqliteOperations } from './core';
import { callObservations } from './observations';

export function callExecution(this: SqliteOperations, method: string, args: unknown[]): unknown {
  const input = args[0] as Input;
  switch (method) {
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
          !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(String(execution.state))
        ) {
          if (execution.kind === 'model' && execution.run_id === null)
            throw new AgentError('invalid_runless_execution');
          assertCurrentExecutionPurpose(this, execution);
          if (
            input.yieldToSteer &&
            execution.kind === 'model' &&
            this.row(
              `SELECT 1 FROM run r WHERE r.id=? AND ${steeredRunPredicate}`,
              execution.run_id!,
            )
          )
            throw new AgentError('model_interrupted_by_steer');
        }
        const imageDecision = parse(execution.decision_source_json) as Record<string, Json> | null;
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
            this.active(input.owner, String(execution.origin_command_id), String(execution.run_id));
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
                | import('../../port').PermissionControlRead[]
                | undefined,
            );
          } catch {
            throw new AgentError('image_window_outcome_unknown');
          }
        }
        let status = input.status;
        let result = input.result;
        let message = input.message;
        if (
          execution.kind === 'job' &&
          status === 'cancelled' &&
          savedApprovalDenial(this, execution)
        ) {
          status = 'failed';
          result = {
            ...(result as Record<string, Json>),
            outcome: status,
            content: 'approval_denied',
          };
        }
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
        const cancelledModelTool =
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
          !Array.isArray(result);
        const userStop = cancelledModelTool && userStopCommand(this, String(execution.run_id));
        const details = cancelledModelTool ? (result as Record<string, Json>).details : undefined;
        const rollbackUndispatchedShutdown =
          cancelledModelTool &&
          !userStop &&
          status === 'cancelled' &&
          execution.dispatched === 0n &&
          details &&
          typeof details === 'object' &&
          !Array.isArray(details) &&
          details.code === 'service_shutdown' &&
          details.dispatchCommitted === false &&
          details.adapterAttempted === false;
        if (userStop && result && typeof result === 'object' && !Array.isArray(result) && message) {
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
        } else if (rollbackUndispatchedShutdown) {
          // Keep the real execution settlement but do not manufacture protocol
          // output for an untouched call on host shutdown.
          message = undefined;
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
          ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(String(execution.state))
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
            ? (parse(execution.result_json) as Record<string, Json> | null)?.imageObservationPartial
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
        } else if (message?.modelOutput !== undefined) throw new AgentError('model_output_invalid');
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
        const rooted = finalizeSessionExecutionRoot(this, execution, {
          owner: input.owner,
          status,
          result,
        });
        if (rooted) {
          result = rooted.result;
          if (message?.role === 'tool') message = { ...message, content: rooted.content };
        }
        this.run(
          'UPDATE execution SET state=?,result_json=?,result_revision=result_revision+1 WHERE id=?',
          status,
          canonicalJson(result),
          input.executionId,
        );
        if (status === 'failed' || status === 'cancelled')
          closeUndispatchedApproval(this, execution, status, result);
        if (
          status !== 'succeeded' &&
          execution.adapter_id === 'ask_user' &&
          execution.kind === 'tool' &&
          execution.run_id !== null
        )
          closeOutstandingAsyncQuestions(
            this,
            input.expectedStoreId,
            String(execution.session_id),
            String(execution.run_id),
            input.executionId,
          );
        registerOutputCollectionAtTerminal(this, input.executionId);
        registerToolOutputAtTerminal(this, input.executionId);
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
        // Keep the original partial for output/audit reads. The public message
        // projection retires it atomically, including for incremental readers.
        if (
          execution.kind === 'model' &&
          status === 'cancelled' &&
          result &&
          typeof result === 'object' &&
          !Array.isArray(result) &&
          result.code === 'model_interrupted_by_steer'
        ) {
          const id = `partial_${input.executionId}`;
          if (
            this.row('SELECT 1 FROM message WHERE id=? AND session_id=?', id, execution.session_id!)
          )
            this.event(String(execution.session_id), id, 'message.updated');
        }
        this.event(String(execution.session_id), input.executionId, 'execution.finished');
        this.run(
          'UPDATE execution SET completed_cursor=(SELECT last_change_cursor FROM storage_meta WHERE singleton=1) WHERE id=?',
          input.executionId,
        );
        if (
          input.calibrationSample &&
          execution.kind === 'model' &&
          status === 'succeeded' &&
          execution.run_id !== null &&
          !imageScope
        )
          learnAtSettlement(this, input.calibrationSample, result);
        for (const { member, result } of coveredEdits ?? []) {
          if (BigInt(member.resultRevision) >= 9223372036854775807n)
            throw new AgentError('sequence_exhausted');
          this.run(
            'UPDATE execution SET state=?,result_json=?,result_revision=result_revision+1 WHERE id=?',
            status,
            canonicalJson(result),
            member.id,
          );
          if (!rollbackUndispatchedShutdown)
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
          const origin = this.row('SELECT * FROM command WHERE id=?', execution.origin_command_id!);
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
      const row = this.row(
        `SELECT execution.*, ${mcpLabelSql},
         CASE WHEN kind='tool' AND adapter_id GLOB 'mcp.*.*' THEN (
           SELECT config_json FROM run WHERE run.id=execution.run_id
           AND run.session_id=execution.session_id AND run.origin_store_id=execution.origin_store_id
         ) END AS display_config FROM execution WHERE id=?`,
        String(args[0]),
      );
      if (!row) return null;
      const execution = this.execution(row);
      if (
        execution.kind === 'tool' &&
        execution.definitionId === 'task.spawn' &&
        execution.definitionVersion === '1' &&
        execution.status === 'succeeded'
      ) {
        const display = spawnDisplay(this, execution);
        if (display) execution.agentSpawnDisplay = display;
      }
      if (execution.runId && typeof row.display_config === 'string') {
        projectMcpDisplay(
          [execution],
          [
            {
              id: execution.runId,
              sessionId: execution.sessionId,
              originStoreId: execution.originStoreId,
              configuration: JSON.parse(row.display_config),
            },
          ],
          typeof row.mcp_label === 'string' ? new Map([[execution.id, row.mcp_label]]) : new Map(),
        );
      }
      return execution;
    }
    case 'readContextCalibration': {
      this.identity(input.expectedStoreId);
      return readCalibration(this, (args[0] as { key: string }).key);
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
        settlePendingTurnContext(this, args[0] as Parameters<Store['settlePendingTurnContext']>[0]),
      );
    case 'getContextObservationRevision':
      return contextObservationRevision(
        this,
        args[0] as Parameters<Store['getContextObservationRevision']>[0],
      );
    case 'readSavedTurnContext':
      return readSavedTurnContext(this, args[0] as Parameters<Store['readSavedTurnContext']>[0]);
    case 'readForkContextSource':
      return readForkContextSource(this, args[0] as Parameters<Store['readForkContextSource']>[0]);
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
              OR (e.state='failed' AND json_extract(e.result_json,'$.code')='model_request_body_too_large'
                AND (e.run_id=? OR (json_extract(e.decision_source_json,'$.imageWindow.kind')='observation'
                  AND json_array_length(e.decision_source_json,'$.imageWindow.members')=1
                  AND json_extract(e.decision_source_json,'$.imageWindow.members[0].executionId') IN (SELECT value FROM json_each(?))))))`,
          input.sessionId,
          input.subjectId,
          input.expectedStoreId,
          input.selectionId,
          input.route,
          JSON.stringify(input.executionIds),
          input.runId,
          JSON.stringify(input.executionIds),
        )) {
          const ds = parse(row.decision_source_json) as Record<string, Json>;
          const iw = ds?.imageWindow as unknown as
            | import('../../../execution/image-window').ImageWindowScope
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
          const encoded = canonicalJson(messageBody);
          // An acknowledged checkpoint may be submitted again. Validate ownership,
          // lane and head above, but don't create a new revision for identical bytes.
          if (
            prior.source_json === encoded &&
            prior.status === 'incomplete' &&
            !execution.cancel_requested &&
            (execution.state === 'dispatching' || execution.state === 'running') &&
            this.row('SELECT json FROM message_part WHERE message_id=?', id)?.json === encoded
          )
            return;
          this.run('UPDATE message SET source_json=? WHERE id=?', encoded, id);
          this.run(
            'UPDATE message_part SET json=?,revision=revision+1 WHERE message_id=?',
            encoded,
            id,
          );
          this.event(String(execution.session_id), id, 'message.updated');
        }
      });
    default:
      return callObservations.call(this, method, args);
  }
}
