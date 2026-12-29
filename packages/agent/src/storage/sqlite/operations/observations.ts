import { canonicalJson } from '../../../json';
import type { Store } from '../../port';
import { AgentError, type ExecutionRecord, type Json, type RequirementRef } from '../../types';
import {
  acceptedAgentReportPositionSql,
  readPublicMessageEntries,
  readPublicMessages,
  readPublicMessageWindow,
} from '../agent-result-display';
import { prepareFinalRegistrations } from '../artifact-operations';
import { cancel } from '../cancel-operations';
import { readRunAgentWaitRefs } from '../child-query-operations';
import { readCompressionStateMessages } from '../compression-display';
import { publishedCompressionUsage } from '../compression-operations';
import { readForkModel, readForkOrigin } from '../context-lineage';
import { conversationHistoryWhere } from '../context-selection-operations';
import { readConversationOutputs } from '../conversation-outputs';
import { readConversationOrigins } from '../fork-operations';
import { interactionRecord } from '../interaction-operations';
import { mcpLabelSql, projectMcpDisplay } from '../mcp-display';
import { readMessageChanges } from '../message-changes';
import { steeredRunPredicate } from '../pending-input-queue';
import { type ReadPlan, runReadPlan } from '../read-plan';
import { intentBytesSql } from '../request-bodies';
import { getSessionLogs } from '../session-logs';
import { openTrajectory, readTrajectoryBinding, readTrajectoryEvents } from '../trajectory-reader';
import {
  agentSpawnBatches,
  agentSpawnCalls,
  agentSpawnViewBytes,
  compressionResetRunSql,
  type Input,
  limit,
  parse,
} from './contracts';
import type { SqliteOperations } from './core';
import { eventCursor, eventFromRow, eventQuery } from './event-page';

export function callObservations(this: SqliteOperations, method: string, args: unknown[]): unknown {
  return runReadPlan(observe.call(this, method, args));
}
function* observe(this: SqliteOperations, method: string, args: unknown[]): ReadPlan<unknown> {
  const input = args[0] as Input;
  switch (method) {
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
        const { messages, hasEarlier, openingInputs } = yield* readPublicMessageWindow(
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
          ? yield* this.batch(
              `WITH candidates AS (
               SELECT execution.*, CASE WHEN COALESCE(length(CAST(result_json AS BLOB)), 0)
                + COALESCE(${intentBytesSql('intent_json')}, 0)
                 + COALESCE(length(CAST(decision_source_json AS BLOB)), 0) > ? THEN 1 END AS deferred
               FROM execution WHERE kind='tool' AND id IN (${toolIds.map(() => '?').join(',')})
               ) SELECT id, session_id, run_id, origin_command_id, origin_store_id,
                 root_work_command_id, root_work_seq, parent_execution_id, child_session_id,
                 cancel_with_parent, step_id, call_id, attempt, kind, adapter_id,
                 definition_version, state, owner_generation, cancel_requested_at, result_revision,
                 interaction_binding_json, dispatched, dispatch_authorization_json,
                 after_turn_json, child_configuration_json, reference_json, recovery_manifest_json,
                 requirements_json, delivery, delivery_reason, delivery_target_session_id,
                 context_selection_id, deferred, ${mcpLabelSql},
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
        const boundLabels = new Map<string, string>();
        for (const row of toolRows) {
          if (typeof row.mcp_label === 'string') boundLabels.set(String(row.id), row.mcp_label);
          (row.deferred ? deferredTools : tools).push(this.execution(row));
        }
        const assistantSources = messages.flatMap((message) =>
          message.role === 'assistant' && message.sourceIds?.length === 1 ? message.sourceIds : [],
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
          ? (yield* this.batch(
              `SELECT id, session_id, run_id, origin_store_id, root_work_command_id,
                  root_work_seq, parent_execution_id, child_session_id, cancel_with_parent,
                  call_id, kind, adapter_id, definition_version, state, cancel_requested_at,
                  result_revision, delivery, delivery_reason, ${agentSpawnCalls}
              FROM execution WHERE kind='model' AND session_id=?
              AND id IN (${modelIds.map(() => '?').join(',')}) ORDER BY rowid`,
              read.expectedStoreId,
              selected.id,
              ...modelIds,
            )).flatMap((row) => {
              const batches = agentSpawnBatches(row.agent_spawn_calls);
              return batches ? [this.executionState(row, { agentSpawnBatches: batches })] : [];
            })
          : [];
        const humanInputSources = [...new Set(assistantSources)];
        const humanInputModels = humanInputSources.length
          ? (yield* this.batch(
              `SELECT * FROM execution WHERE session_id=?
                  AND id IN (${humanInputSources.map(() => '?').join(',')})
                  AND json_type(decision_source_json, '$.humanInputInterpretation') IS NOT NULL`,
              selected.id,
              ...humanInputSources,
            )).map((row) => this.execution(row))
          : [];
        const runIds = [
          ...new Set(
            [...messages, ...tools, ...deferredTools].flatMap(({ runId }) =>
              runId ? [runId] : [],
            ),
          ),
        ];
        const runs = runIds.length
          ? (yield* this.batch(
              `SELECT run.*, ${compressionResetRunSql} AS compression_reset
             FROM run WHERE id IN (${runIds.map(() => '?').join(',')}) ORDER BY rowid`,
              ...runIds,
            )).map((row) => this.runRecord(row))
          : [];
        projectMcpDisplay([...tools, ...deferredTools], runs, boundLabels);
        const reviewIds = toolRows
          .filter((row) => row.adapter_id === 'planning.review' && row.definition_version === '1')
          .map((row) => row.id!);
        const reviews = reviewIds.length
          ? (yield* this.batch(
              `SELECT i.* FROM interaction i JOIN execution e ON e.id=i.execution_id
              WHERE i.execution_id IN (${reviewIds.map(() => '?').join(',')})
              AND i.session_id=? AND i.session_id=e.session_id AND i.origin_store_id=e.origin_store_id
              AND i.run_id=e.run_id AND i.attempt=e.attempt
              AND i.kind='plan_review' AND i.definition_id=e.adapter_id AND i.definition_version=e.definition_version
              AND i.state IN ('answered','cancelled') ORDER BY i.id`,
              ...reviewIds,
              selected.id,
            )).map(interactionRecord)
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
            : readConversationOutputs(
                this,
                selected,
                storeId,
                read.outputSubjectId,
                runs,
                read.includeReplyKeys,
              );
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
        const page = yield* readMessageChanges(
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
        const messages = yield* readPublicMessages(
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
      return yield* readPublicMessageEntries(
        this,
        String(args[0]),
        String(args[2]),
        String(args[1]),
      );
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
        const boundLabels = new Map<string, string>();
        const displayRuns: {
          id: string;
          sessionId: string;
          originStoreId: string;
          configuration: Json;
        }[] = [];
        const value = {
          session: this.session(session),
          sessionUsage: this.observedSessionTokenUsage(meta.storeId, id, meta.lastChangeCursor),
          forkOrigin: readForkOrigin(this, session),
          forkModel: readForkModel(this, session),
          ...(compressionContextUsage ? { compressionContextUsage } : {}),
          // Keep the original protocol anchor as well as current work after a long
          // conversation. Union identities once in the same reading transaction.
          runs: (yield* this.batch(
            `SELECT * FROM (
              SELECT run.rowid AS allocation_order, ${
                lightweight
                  ? `
                id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,
                context_selection_id,status,is_active,cancel_requested,started_at,deadline_at,finished_at,reason,
                CASE WHEN is_active=1 OR rowid IN (
                  SELECT min(rowid) FROM run WHERE session_id=?
                  UNION SELECT max(rowid) FROM run WHERE session_id=?
                ) THEN config_json END AS model_config,
                CASE WHEN is_active=1 THEN (
                  SELECT json_group_array(DISTINCT i.definition_id) FROM interaction i
                  JOIN execution e ON e.id=i.execution_id
                  WHERE i.run_id=run.id AND i.session_id=run.session_id AND i.origin_store_id=run.origin_store_id
                    AND i.state IN ('pending','answered') AND i.state='pending' AND i.kind='approval'
                    AND i.definition_id IN ('web_fetch','web.search') AND i.definition_version='1'
                    AND e.run_id=i.run_id AND e.session_id=i.session_id AND e.origin_store_id=i.origin_store_id
                    AND e.adapter_id=i.definition_id AND e.definition_version=i.definition_version
                    AND e.attempt=i.attempt AND e.kind='tool' AND e.state='planned' AND e.dispatched=0
                ) END AS pending_web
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
          )).map((row) => {
            if (!lightweight) return this.runRecord(row);
            const run = this.runState(row);
            const configuration =
              typeof row.model_config === 'string' ? parse(row.model_config) : null;
            if (configuration) displayRuns.push({ ...run, configuration });
            return {
              ...run,
              configuration: this.runModelConfiguration(configuration, parse(row.pending_web)),
            };
          }),
          executions: (yield* this.batch(
            `SELECT ${
              lightweight
                ? `
                id, session_id, run_id, origin_store_id, root_work_command_id, root_work_seq,
                parent_execution_id, child_session_id, cancel_with_parent, call_id, attempt, kind, adapter_id,
                definition_version, state, cancel_requested_at, result_revision, delivery, delivery_reason, dispatched,
                CASE WHEN kind='tool' AND ${active} AND adapter_id NOT LIKE 'shell.%'
                  AND ${intentBytesSql('intent_json')}<=2048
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
                  AND json_type(intent_json,'$.gui') IN ('true','text') THEN 1
                WHEN (kind='tool' OR adapter_id='computer.action') AND state='planned' AND NOT dispatched
                  AND EXISTS(SELECT 1 FROM shell_review ar WHERE ar.execution_id=execution.id AND ar.action_domain IS NOT NULL)
                  THEN 1 END AS pending_review,
                ${agentSpawnCalls}, ${mcpLabelSql}
              `
                : `*, ${mcpLabelSql}`
            } FROM execution WHERE rowid IN (
                SELECT rowid FROM execution WHERE session_id=? AND ${active}
                UNION SELECT rowid FROM (
                  SELECT rowid FROM execution WHERE session_id=? ORDER BY rowid DESC LIMIT 200
                )
              ) ORDER BY rowid DESC`,
            ...(lightweight ? [meta.storeId] : []),
            id,
            id,
          ))
            .map((row) => {
              if (typeof row.mcp_label === 'string') boundLabels.set(String(row.id), row.mcp_label);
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
              return this.executionState(row, batches ? { agentSpawnBatches: batches } : undefined);
            })
            .reverse(),
          messages: lightweight
            ? readCompressionStateMessages(this, id, String(session.next_seq))
            : (args[1] as { includeMessages?: false } | undefined)?.includeMessages === false
              ? []
              : yield* readPublicMessages(this, id, '0', '9223372036854775807', 200),
          snapshotCursor: meta.lastChangeCursor,
          storeId: meta.storeId,
        };
        projectMcpDisplay(value.executions, lightweight ? displayRuns : value.runs, boundLabels);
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
              this.row('SELECT extension_id FROM command WHERE id=?', execution.origin_command_id!)
                ?.extension_id === ref.extensionId &&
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
    case 'finishRun': {
      const finish = input as Parameters<Store['finishRun']>[0];
      const register = prepareFinalRegistrations(this, finish);
      return this.tx(() => this.finishRun(finish, register));
    }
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
      return readTrajectoryBinding(this, args[0] as Parameters<Store['readTrajectoryBinding']>[0]);
    case 'readCancellationRequests': {
      const { commands, executions, steerableRuns } = args[0] as Parameters<
        Store['readCancellationRequests']
      >[0];
      // A single SQLite snapshot for the owned handles. Payloads and receipts never cross the worker.
      const hits = this.rows(
        `SELECT 'command' AS kind,c.id FROM json_each(?) i CROSS JOIN command c ON c.id=i.value
         WHERE c.cancel_requested_at IS NOT NULL
         UNION ALL
         SELECT 'execution',e.id FROM json_each(?) i CROSS JOIN execution e ON e.id=i.value
         WHERE e.cancel_requested_at IS NOT NULL
         UNION ALL
         SELECT 'steer',r.id FROM json_each(?) i CROSS JOIN run r ON r.id=i.value
         WHERE ${steeredRunPredicate}`,
        JSON.stringify(commands),
        JSON.stringify(executions),
        JSON.stringify(steerableRuns ?? []),
      );
      return {
        commands: hits.filter((row) => row.kind === 'command').map((row) => String(row.id)),
        executions: hits.filter((row) => row.kind === 'execution').map((row) => String(row.id)),
        ...(steerableRuns
          ? { steeredRuns: hits.filter((row) => row.kind === 'steer').map((row) => String(row.id)) }
          : {}),
      };
    }
    case 'readControlEvents':
    case 'getChanges': {
      this.db.run('BEGIN');
      try {
        const meta = this.metadata();
        const request = input as Parameters<Store['getChanges']>[0];
        const after = eventCursor(meta, request);
        if (method === 'readControlEvents') {
          const events = this.rows(
            'SELECT type FROM change_event WHERE cursor>? ORDER BY cursor LIMIT ?',
            after,
            limit(input.limit),
          );
          this.db.run('COMMIT');
          return { metadata: meta, events };
        }
        const [sql, ...params] = eventQuery(this.recordedEvents, after, request);
        const events = this.rows(sql, ...params).map((row) => eventFromRow(this, row));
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
