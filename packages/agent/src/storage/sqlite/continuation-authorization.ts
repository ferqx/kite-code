import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { Json } from '../types';
import { originalCompressionInput } from './compression-inputs';
import { has, selected } from './context-ranges';
import type { SqliteOperations } from './operations';
import type { Row } from './operations/contracts';

type Evidence = {
  inputs: { commandId: string; content: string; sequence: string }[];
  priorWork: [string, string][];
};
const object = (value: unknown): Record<string, Json> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : undefined;
const decode = (value: unknown) => object(JSON.parse(String(value)));

/** Read the accepted, immutable continuation lineage. A button press authorizes
 * continuing the exact prior human task, not a new arbitrary user instruction. */
export function continuationAuthorization(
  db: SqliteOperations,
  command: Row,
): Evidence | undefined {
  const request = decode(command.request_json);
  if (command.kind !== 'run.start' || request?.continuation === undefined) return;
  const session = db.row('SELECT * FROM session WHERE id=?', command.session_id!);
  if (!session || session.parent_id !== null) return;
  const selection = selected(db, session);
  const priorWork: [string, string][] = [];
  const inputs: Evidence['inputs'] = [];
  let current = command;
  while (true) {
    const value = decode(current.request_json),
      receipt = decode(current.receipt_json);
    if (
      !value ||
      !receipt ||
      typeof receipt.runId !== 'string' ||
      current.kind !== value.kind ||
      current.status !== 'applied' ||
      current.session_id !== command.session_id ||
      current.subject_id !== command.subject_id ||
      current.origin_store_id !== command.origin_store_id ||
      current.root_work_command_id !== current.id ||
      createHash('sha256').update(canonicalJson(value)).digest('hex') !== current.request_digest
    )
      return;
    const run = db.row('SELECT * FROM run WHERE id=?', receipt.runId);
    if (
      !run ||
      run.origin_command_id !== current.id ||
      run.session_id !== session.id ||
      run.origin_store_id !== command.origin_store_id ||
      run.root_work_command_id !== current.id ||
      run.root_work_seq !== current.root_work_seq ||
      run.context_selection_id !== selection.id
    )
      return;
    if (current.id !== command.id) {
      if (run.is_active || !['cancelled', 'interrupted'].includes(String(run.status))) return;
      priorWork.push([String(current.id), String(current.root_work_seq)]);
      for (const row of db.rows(
        "SELECT * FROM message WHERE session_id=? AND run_id=? AND role='user' AND status='complete' ORDER BY seq",
        String(session.id),
        String(run.id),
      )) {
        if (
          !has(selection, String(row.seq)) ||
          !originalCompressionInput(db, row, String(command.subject_id))
        )
          continue;
        const body = decode(row.source_json);
        const id = body?.sourceIds;
        if (typeof body?.content !== 'string' || !Array.isArray(id) || typeof id[0] !== 'string')
          continue;
        inputs.push({ commandId: id[0], content: body.content, sequence: String(row.seq) });
      }
    }
    const link = object(value.continuation);
    if (!link) {
      if (
        !['run.start', 'input.follow_up'].includes(String(current.kind)) ||
        !inputs.some((item) => item.commandId === current.id)
      )
        return;
      break;
    }
    if (
      value.content !== '' ||
      typeof link.runId !== 'string' ||
      link.contextSelectionId !== selection.id ||
      receipt.previousRunId !== link.runId
    )
      return;
    const previous = db.row('SELECT * FROM run WHERE id=?', link.runId);
    if (
      !previous ||
      previous.session_id !== session.id ||
      previous.origin_store_id !== command.origin_store_id ||
      previous.is_active ||
      previous.context_selection_id !== selection.id ||
      BigInt(previous.root_work_seq!) >= BigInt(current.root_work_seq!)
    )
      return;
    const next = db.row('SELECT * FROM command WHERE id=?', previous.origin_command_id!);
    if (!next || next.root_work_seq !== previous.root_work_seq) return;
    current = next;
  }
  inputs.sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : 1));
  return { inputs, priorWork };
}
