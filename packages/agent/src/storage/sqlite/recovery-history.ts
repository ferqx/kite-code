import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { Store } from '../port';
import type {
  RecoveryToolHistory,
  StoppedModelHistory,
  StoppedModelProof,
} from '../recovery-history';
import { AgentError, type Json, type ToolCall } from '../types';
import { recordStoppedTools, userStopCommand } from './cancel-operations';
import { appendRecoveredFileEdits, recoveredFileEdits } from './file-edit-batch-recovery';
import { verifyModelOutput } from './model-output';
import {
  markRolledBackModelStep,
  modelStepTools,
  uncommittedModelStep,
} from './model-step-rollback';
import type { SqliteOperations } from './operations';
import { unpublishedRootSwitch } from './session-execution-root';
import { withReconciledFrontier } from './session-reconciliation';

type Row = Record<string, string | number | bigint | null>;
const parse = (value: Row[string] | undefined) => JSON.parse(String(value)) as Record<string, Json>;
const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');
function unavailable(): never {
  throw new AgentError('recovery_tool_history_unverifiable');
}

function recoveryToolHistory(
  db: SqliteOperations,
  tool: Row,
  includeAttempted: boolean,
): RecoveryToolHistory | null {
  if (
    tool.kind !== 'tool' ||
    tool.run_id === null ||
    (!(tool.state === 'planned' && tool.dispatched === 0n) &&
      !(includeAttempted && ['dispatching', 'running'].includes(String(tool.state)))) ||
    tool.origin_store_id !== db.metadata().storeId
  )
    return null;
  const source = parse(tool.decision_source_json);
  if (source.kind !== 'model_decision') return null;
  if (typeof source.modelExecutionId !== 'string') return unavailable();
  const messages = db.rows(
    "SELECT * FROM message WHERE session_id=? AND run_id=? AND role='assistant' AND status='complete' AND json_array_length(json_extract(source_json,'$.sourceIds'))=1 AND json_extract(source_json,'$.sourceIds[0]')=? LIMIT 2",
    tool.session_id!,
    tool.run_id!,
    source.modelExecutionId,
  );
  // A historical attempted tool with no saved assistant call has nothing to pair.
  if (includeAttempted && tool.state !== 'planned' && messages.length === 0) return null;
  const model = db.row('SELECT * FROM execution WHERE id=?', source.modelExecutionId);
  const run = db.row('SELECT * FROM run WHERE id=?', tool.run_id!);
  if (
    !model ||
    !run ||
    model.kind !== 'model' ||
    model.state !== 'succeeded' ||
    model.session_id !== tool.session_id ||
    model.run_id !== tool.run_id ||
    model.origin_store_id !== tool.origin_store_id ||
    model.origin_command_id !== tool.origin_command_id ||
    model.root_session_id !== tool.root_session_id ||
    model.root_work_command_id !== tool.root_work_command_id ||
    model.root_work_seq !== tool.root_work_seq ||
    run.session_id !== tool.session_id ||
    run.origin_store_id !== tool.origin_store_id ||
    run.origin_command_id !== tool.origin_command_id
  )
    return unavailable();
  if (messages.length !== 1) return unavailable();
  const assistant = messages[0]!,
    value = parse(assistant.source_json),
    result = parse(model.result_json);
  if (
    value.content !== result.content ||
    canonicalJson(value.toolCalls ?? []) !== canonicalJson(result.toolCalls ?? []) ||
    canonicalJson(value.modelOutput ?? null) !== canonicalJson(result.modelOutput ?? null)
  )
    return unavailable();
  const inputDigest = hash(JSON.parse(String(tool.intent_json)) as Json);
  let output: RecoveryToolHistory['modelOutput'] = null;
  if (result.modelOutput !== undefined) {
    output = verifyModelOutput(db, result.modelOutput, model);
    if (!output.complete || output.toolCallCount < 1) return unavailable();
  } else {
    const calls = result.toolCalls as unknown as ToolCall[];
    if (!Array.isArray(calls)) return unavailable();
    const matches = calls.filter((call) => call.id === tool.call_id);
    if (matches.length !== 1 || matches[0]!.name !== tool.adapter_id) return unavailable();
    try {
      if (hash(JSON.parse(matches[0]!.arguments) as Json) !== inputDigest) return unavailable();
    } catch {
      return unavailable();
    }
  }
  if (
    db.row(
      "SELECT id FROM message WHERE session_id=? AND run_id=? AND role='tool' AND EXISTS(SELECT 1 FROM json_each(json_extract(source_json,'$.sourceIds')) ids WHERE ids.value=?) LIMIT 1",
      tool.session_id!,
      tool.run_id!,
      tool.id!,
    )
  )
    return unavailable();
  return {
    executionId: String(tool.id),
    sessionId: String(tool.session_id),
    runId: String(tool.run_id),
    modelExecutionId: String(model.id),
    callId: String(tool.call_id),
    definitionId: String(tool.adapter_id),
    inputDigest,
    modelOutput: output,
    bindingDigest: hash({
      tool: {
        id: String(tool.id),
        state: String(tool.state),
        resultRevision: String(tool.result_revision),
        ownerGeneration: String(tool.owner_generation),
        source: JSON.parse(String(tool.decision_source_json)) as Json,
        inputDigest,
        callId: String(tool.call_id),
        definitionId: String(tool.adapter_id),
        definitionVersion: String(tool.definition_version),
        originStoreId: String(tool.origin_store_id),
        originCommandId: String(tool.origin_command_id),
        rootSessionId: String(tool.root_session_id),
        rootWorkCommandId: String(tool.root_work_command_id),
        rootWorkSeq: String(tool.root_work_seq),
      },
      model: {
        id: String(model.id),
        resultRevision: String(model.result_revision),
        ownerGeneration: String(model.owner_generation),
        originStoreId: String(model.origin_store_id),
        originCommandId: String(model.origin_command_id),
        rootSessionId: String(model.root_session_id),
        rootWorkCommandId: String(model.root_work_command_id),
        rootWorkSeq: String(model.root_work_seq),
        result: JSON.parse(String(model.result_json)) as Json,
      },
      run: {
        id: String(run.id),
        originStoreId: String(run.origin_store_id),
        originCommandId: String(run.origin_command_id),
        state: String(run.status),
        active: String(run.is_active),
      },
      assistant: { id: String(assistant.id), seq: String(assistant.seq), source: value },
      sessionId: String(tool.session_id),
      runId: String(tool.run_id),
    }),
  };
}

/** Route undispatched calls in a stopped model batch to that batch's identity proof. */
export function partitionRecoveryHistory(
  db: SqliteOperations,
  rootSessionId: string,
  executions: Row[],
  includeAttempted = false,
) {
  const stoppedBatches = reconciledStoppedModelHistories(db, rootSessionId);
  const stoppedByRun = new Map(stoppedBatches.map((batch) => [batch.runId, batch]));
  const fileEdits = recoveredFileEdits(db, executions);
  const histories: RecoveryToolHistory[] = [];
  for (const tool of executions) {
    const batch = stoppedByRun.get(String(tool.run_id));
    // Check every original edit, including the one attempted leader. A shared
    // decision must not be split across the stopped-call and ordinary paths.
    const edit = fileEdits.has(String(tool.id));
    if (
      !edit &&
      batch &&
      tool.kind === 'tool' &&
      tool.state === 'planned' &&
      tool.dispatched === 0n &&
      tool.session_id === batch.sessionId
    ) {
      const source = parse(tool.decision_source_json);
      if (source.kind === 'model_decision' && source.modelExecutionId === batch.executionId)
        continue;
    }
    const history = recoveryToolHistory(
      db,
      tool,
      edit || includeAttempted || unpublishedRootSwitch(db, tool),
    );
    if (edit && !history) return unavailable();
    if (history) histories.push(history);
  }
  return { histories, stoppedBatches, fileEdits };
}

/** Capture the affected model identities while the original runs are still active. */
export function incompleteRecoverySteps(db: SqliteOperations, runs: readonly Row[]) {
  const models = new Map<string, Row>();
  for (const { id } of runs) {
    if (userStopCommand(db, String(id))) continue;
    const model = uncommittedModelStep(db, String(id));
    if (model) models.set(String(model.id), model);
  }
  return models;
}

// A verified unpublished switch has a real cancellation receipt even when
// the incomplete call group is rolled back from the next model request.
export function shouldRecordToolReceipt(
  history: RecoveryToolHistory,
  incomplete: ReadonlyMap<string, Row>,
  code: string,
) {
  return code === 'recovery_switch_not_activated' || !incomplete.has(history.modelExecutionId);
}

/** Both retirement paths commit original receipts before projecting the next
 * request. A complete, refused batch may now be a valid protocol group. */
export function finishRecoveryHistory(
  db: SqliteOperations,
  command: { expectedStoreId: string; commandId: string },
  history: ReturnType<typeof partitionRecoveryHistory>,
  incomplete: ReadonlyMap<string, Row>,
  proofs?: StoppedModelProof[],
) {
  const stopped = validateStoppedModelProofs(history.stoppedBatches, proofs);
  appendRecoveredFileEdits(db, history.fileEdits, history.histories);
  const denials = new Set<string>();
  for (const batch of stopped.values()) {
    const userStopped = Boolean(userStopCommand(db, batch.runId));
    const denied = recordStoppedTools(
      db,
      command.expectedStoreId,
      batch,
      userStopped,
      command.commandId,
    );
    for (const id of denied) denials.add(id);
  }
  for (const model of incomplete.values()) {
    if (uncommittedModelStep(db, String(model.run_id))?.id === model.id)
      markRolledBackModelStep(db, model, modelStepTools(db, model));
  }
  return denials;
}

/** Shared candidate set for the original explicit interrupt observation and transaction. */
export function activeRecoveryExecutions(db: SqliteOperations, rootSessionId: string) {
  return db.rows(
    "SELECT * FROM execution WHERE root_session_id=? AND state IN ('planned','dispatching','running') ORDER BY id LIMIT 4097",
    rootSessionId,
  );
}

export function readReconciledInputHistory(
  db: SqliteOperations,
  input: { sessionId: string; expectedStoreId: string },
) {
  const tools = db.rows(
    `SELECT e.* FROM execution e WHERE e.root_session_id=? AND e.kind='tool'
       AND e.run_id IS NOT NULL AND e.origin_store_id=?
       AND ((e.state='planned' AND e.dispatched=0) OR e.state IN('dispatching','running'))
       AND NOT EXISTS(SELECT 1 FROM message m WHERE m.session_id=e.session_id AND m.run_id=e.run_id
         AND m.role='tool' AND EXISTS(SELECT 1 FROM json_each(json_extract(m.source_json,'$.sourceIds')) ids WHERE ids.value=e.id))
       ORDER BY e.id LIMIT 4097`,
    input.sessionId,
    input.expectedStoreId,
  );
  if (tools.length > 4096) throw new AgentError('recovery_too_large');
  return partitionRecoveryHistory(db, input.sessionId, tools, true);
}

function readRootHistory<T>(
  db: SqliteOperations,
  input: Parameters<Store['readRecoveryToolHistory']>[0],
  read: () => T,
): T | undefined {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    if (
      input.reconciledOnly &&
      !db.row(
        'SELECT root_session_id FROM session_reconciliation WHERE root_session_id=?',
        input.sessionId,
      )
    ) {
      db.db.run('COMMIT');
      return undefined;
    }
    const root = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
    if (!root || root.delete_requested) throw new AgentError('session_not_found');
    if (root.parent_id !== null) throw new AgentError('group_root_required');
    if (
      db.row(
        "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
        input.sessionId,
      )?.subject_id !== input.subjectId
    )
      throw new AgentError('permission_denied');
    if (String(root.owner_generation) !== input.expectedOwnerGeneration)
      throw new AgentError('owner_changed');
    const result = withReconciledFrontier(db, input, read);
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}

export function readRecoveryHistory(
  db: SqliteOperations,
  input: Parameters<Store['readRecoveryToolHistory']>[0],
) {
  const result = readRootHistory(db, input, () => {
    if (input.reconciledOnly) return readReconciledInputHistory(db, input);
    // Only a verified shared edit needs the attempted leader's original call
    // proof here. Other attempted effects keep their existing unknown boundary.
    const executions = activeRecoveryExecutions(db, input.sessionId);
    if (executions.length > 4096) throw new AgentError('recovery_too_large');
    return partitionRecoveryHistory(db, input.sessionId, executions);
  });
  if (!result) return { histories: [], stoppedBatches: [] };
  return { histories: result.histories, stoppedBatches: result.stoppedBatches };
}

// Callers have verified cancel_requested in this transaction.
export function stoppedModelHistory(
  db: SqliteOperations,
  runId: string,
  stop: string | null,
): StoppedModelHistory | null {
  const assistant = db.row(
    `SELECT m.id,m.seq,m.source_json,e.id AS model_id,e.result_json,e.result_revision,e.session_id
     FROM execution e JOIN run r ON r.id=e.run_id JOIN message m ON m.run_id=r.id
       AND m.session_id=e.session_id AND m.role='assistant' AND m.status='complete'
       AND json_array_length(json_extract(m.source_json,'$.sourceIds'))=1
       AND json_extract(m.source_json,'$.sourceIds[0]')=e.id
     WHERE r.id=? AND e.kind='model' AND e.state='succeeded' AND e.session_id=r.session_id
       AND e.origin_command_id=r.origin_command_id AND e.origin_store_id=r.origin_store_id
     ORDER BY m.seq DESC LIMIT 1`,
    runId,
  );
  if (!assistant) return null;
  const result = parse(assistant.result_json);
  const message = parse(assistant.source_json);
  if (
    result.content !== message.content ||
    canonicalJson(result.toolCalls ?? []) !== canonicalJson(message.toolCalls ?? []) ||
    canonicalJson(result.modelOutput ?? null) !== canonicalJson(message.modelOutput ?? null)
  )
    return unavailable();
  const count =
    result.modelOutput === undefined
      ? Array.isArray(result.toolCalls)
        ? result.toolCalls.length
        : 0
      : verifyModelOutput(
          db,
          result.modelOutput,
          db.row('SELECT * FROM execution WHERE id=?', assistant.model_id!)!,
        ).toolCallCount;
  if (!count) return null;
  return {
    executionId: String(assistant.model_id),
    sessionId: String(assistant.session_id),
    runId,
    bindingDigest: hash({
      stop,
      model: String(assistant.model_id),
      revision: String(assistant.result_revision),
      result,
      assistant: String(assistant.id),
      seq: String(assistant.seq),
      message,
    }),
  };
}

function reconciledStoppedModelHistories(db: SqliteOperations, rootSessionId: string) {
  const runs = db.rows(
    'SELECT r.id FROM run r JOIN session s ON s.id=r.session_id WHERE s.root_id=? AND r.is_active=1 AND r.cancel_requested=1 ORDER BY r.id LIMIT 4097',
    rootSessionId,
  );
  if (runs.length > 4096) throw new AgentError('recovery_too_large');
  return runs
    .map((run) => {
      const runId = String(run.id);
      return stoppedModelHistory(db, runId, userStopCommand(db, runId)?.id ?? null);
    })
    .filter((history) => history !== null);
}

export function matchesStoppedModelProof(
  history: StoppedModelHistory,
  proof: StoppedModelProof | undefined,
): proof is StoppedModelProof {
  return (
    proof?.executionId === history.executionId &&
    proof.runId === history.runId &&
    proof.sessionId === history.sessionId &&
    proof.bindingDigest === history.bindingDigest
  );
}

function validateStoppedModelProofs(
  histories: StoppedModelHistory[],
  proofs: StoppedModelProof[] = [],
) {
  const byModel = new Map(proofs.map((proof) => [proof.executionId, proof]));
  if (
    proofs.length !== histories.length ||
    histories.some(
      (history) => !matchesStoppedModelProof(history, byModel.get(history.executionId)),
    )
  )
    throw new AgentError('recovery_tool_history_changed');
  return byModel;
}

export function readStoppedModelHistory(
  db: SqliteOperations,
  input: Parameters<Store['readStoppedModelHistory']>[0],
): StoppedModelHistory[] {
  if (!('runId' in input))
    return (
      readRootHistory(db, input, () => reconciledStoppedModelHistories(db, input.sessionId)) ?? []
    );
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const run = db.row(
      'SELECT r.cancel_requested FROM run r JOIN command c ON r.origin_command_id=c.id WHERE r.id=? AND r.session_id=? AND r.origin_store_id=? AND c.subject_id=?',
      input.runId,
      input.sessionId,
      input.expectedStoreId,
      input.subjectId,
    );
    if (!run) throw new AgentError('operation_unverifiable');
    const history =
      Number(run.cancel_requested) === 1
        ? stoppedModelHistory(db, input.runId, userStopCommand(db, input.runId)?.id ?? null)
        : null;
    db.db.run('COMMIT');
    return history ? [history] : [];
  } catch (error) {
    return db.rollback(error);
  }
}
