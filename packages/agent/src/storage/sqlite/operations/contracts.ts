import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../json';
import type {
  AcceptCommandInput,
  CancelCommandInput,
  DispatchInput,
  FinishExecutionInput,
  OwnedWrite,
  PlanExecutionInput,
  Store,
} from '../../port';
import type {
  ExecutionRecord,
  Json,
  RequirementEvaluation,
  RequirementRef,
  RunRecord,
} from '../../types';

export type Input = {
  modelOutput?: import('../../../model-output').ModelOutputReference;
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
    hostRevocation?: true;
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
export type Row = Record<string, string | number | bigint | null>;

type AgentSpawnBatch = { callId: string; executionId?: string }[];
export const agentSpawnViewBytes = 256 * 1024;
export const compressionResetRunSql = `EXISTS(
  SELECT 1 FROM command
  WHERE command.id=run.origin_command_id AND command.session_id=run.session_id
    AND command.origin_store_id=run.origin_store_id AND command.kind='context.compression.reset'
)`;

export const agentSpawnCalls = `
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
export function agentSpawnBatches(value: Row[string] | undefined): AgentSpawnBatch[] | undefined {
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
export function parse(value: string | number | bigint | null | undefined): Json {
  return value === null || value === undefined ? null : (JSON.parse(String(value)) as Json);
}
export function hash(value: Json): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
export function limit(value: unknown): number {
  return Math.min(200, Math.max(1, Number(value) || 100));
}
export type StoreMethod = Exclude<
  keyof Store,
  'close' | 'acquireSessionOwner' | 'releaseSessionOwner' | 'inspectOwnerDispatch'
>;
