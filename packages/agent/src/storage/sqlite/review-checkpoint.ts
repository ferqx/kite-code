import { canonicalJson } from '../../json';
import { AgentError, type Json } from '../types';
import { compressionAt } from './compression-operations';
import { verifyModelBody } from './model-body';
import type { SqliteOperations } from './operations';
import { hash, type Row } from './operations/contracts';

// Reconstruct the inputs of an adopted checkpoint, never the text generated
// for the checkpoint. Only ids visible in that request AND in its coverage
// interval may enter the normal, subject-checked action history query.
export function checkpointSources(
  db: SqliteOperations,
  model: Row,
  selection: string,
  before: string,
  sources: string,
) {
  const session = String(model.session_id);
  const direct = new Set<string>(JSON.parse(sources));
  const recovered = new Set<string>();
  const chain: Json[] = [];
  const inputs: { input: Json; model: string; id: string; sources: string[] }[] = [];
  let point = compressionAt(db, session, selection, String(BigInt(before) - 1n));
  if (!point || !direct.has(point.id)) return;
  function invalid(): never {
    throw new AgentError('action_review_context_unverifiable');
  }
  for (let depth = 0; point; depth++) {
    if (
      depth >= 32 ||
      point.sessionId !== session ||
      point.originSessionId !== session ||
      point.originCompressionId !== point.id ||
      point.originStoreId !== model.origin_store_id ||
      point.contextSelectionId !== selection ||
      !point.compression?.adopted ||
      BigInt(point.coveredThroughSeq) >
        BigInt(point.inputHighWaterSeq ?? point.coveredThroughSeq) ||
      BigInt(point.inputHighWaterSeq ?? point.coveredThroughSeq) >= BigInt(point.publishedSeq) ||
      BigInt(point.publishedSeq) >= BigInt(before)
    )
      return invalid();
    const start = String(BigInt(point.publishedSeq) - 1n);
    const prior: typeof point | null | undefined = compressionAt(db, session, selection, start);
    if ((prior?.id ?? null) !== point.previousCompressionId) return invalid();
    const lower = prior?.coveredThroughSeq ?? '0';
    if (BigInt(lower) >= BigInt(point.coveredThroughSeq)) return invalid();
    const owner = db.row(
      `SELECT e.* FROM execution e JOIN run r ON r.id=e.run_id AND r.session_id=e.session_id
    JOIN command c ON c.id=e.origin_command_id AND c.session_id=e.session_id AND c.origin_store_id=e.origin_store_id
    JOIN context_snapshot s ON s.session_id=e.session_id AND s.selection_id=r.context_selection_id
    WHERE e.id=? AND e.kind='model' AND e.state='succeeded' AND e.cancel_requested=0 AND e.session_id=? AND e.origin_store_id=?
    AND e.run_id=? AND r.context_selection_id=? AND c.subject_id=? AND c.cancelled=0 AND e.completed_cursor<?
    AND s.id=? AND s.kind='compression' AND s.seq=? AND json_extract(e.decision_source_json,'$.compressionId')=s.id`,
      point.modelExecutionId,
      session,
      model.origin_store_id!,
      point.runId,
      selection,
      model.subject_id!,
      model.completed_cursor!,
      point.id,
      BigInt(point.publishedSeq),
    );
    if (!owner) return invalid();
    const body = verifyModelBody(db, JSON.parse(String(owner.intent_json)), owner) as Record<
      string,
      Json
    >;
    const source = JSON.parse(String(owner.decision_source_json));
    if (
      body.requestId !== owner.id ||
      body.modelId !== owner.adapter_id ||
      !Array.isArray(source.sourceIds) ||
      !source.sourceIds.every((v: unknown) => typeof v === 'string') ||
      source.sourceIds.length > 16384
    )
      return invalid();
    if (
      !body.body &&
      (!Array.isArray(body.messages) ||
        canonicalJson(
          body.messages.flatMap((m) => (m as Record<string, string[]>).sourceIds ?? []),
        ) !== canonicalJson(source.sourceIds))
    )
      return invalid();
    inputs.push({
      input: body,
      id: String(owner.id),
      model: String(owner.adapter_id),
      sources: source.sourceIds,
    });
    chain.push([point as unknown as Json, hash(body), hash(source), String(owner.result_revision)]);
    const ids = db.rows(
      `SELECT DISTINCT json_extract(m.source_json,'$.sourceIds[0]') AS id
     FROM message m WHERE m.session_id=? AND m.seq>? AND m.seq<=? AND m.status='complete'
     AND m.fork_source_message_id IS NULL AND m.role IN ('assistant','tool')
     AND json_array_length(m.source_json,'$.sourceIds')=1 AND json_extract(m.source_json,'$.sourceIds[0]') IN
     (SELECT value FROM json_each(?) WHERE type='text') ORDER BY m.seq DESC LIMIT 193`,
      session,
      BigInt(lower),
      BigInt(point.coveredThroughSeq),
      JSON.stringify(source.sourceIds),
    );
    for (const row of ids) if (!direct.has(String(row.id))) recovered.add(String(row.id));
    if (!prior || !source.sourceIds.includes(prior.id)) break;
    before = point.publishedSeq;
    point = prior;
  }
  return { all: canonicalJson([...direct, ...recovered]), recovered, inputs, witness: hash(chain) };
}
