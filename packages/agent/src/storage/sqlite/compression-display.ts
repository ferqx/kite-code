import { compressionAccountingSchema } from '@kite-ai/trajectory';
import type { CompressionRecord, Json, MessageRecord } from '../types';
import { conversationHistoryWhere } from './context-selection-operations';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;

function compressionFailureCode(reason: unknown): string | undefined {
  return typeof reason === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(reason) ? reason : undefined;
}

/** Model success alone is not publication. Derive display facts only from exact SQL ownership. */
export function compressionDisplay(
  db: SqliteOperations,
  row: Row,
  source: Record<string, Json>,
): MessageRecord['compression'] {
  if (
    row.role !== 'assistant' ||
    row.run_id === null ||
    !Array.isArray(source.sourceIds) ||
    source.sourceIds.length !== 1 ||
    typeof source.sourceIds[0] !== 'string'
  )
    return;
  const execution = db.row(
    "SELECT id,origin_store_id,state,decision_source_json FROM execution WHERE id=? AND session_id=? AND run_id=? AND kind='model'",
    source.sourceIds[0],
    row.session_id!,
    row.run_id!,
  );
  if (!execution) return;
  const decision = JSON.parse(String(execution.decision_source_json)) as { compressionId?: string };
  if (typeof decision?.compressionId !== 'string') return;
  const snapshot = db.row(
    "SELECT kind,request_json FROM context_snapshot WHERE id=? AND session_id=? AND kind IN('compression_pending','compression')",
    decision.compressionId,
    row.session_id!,
  );
  if (!snapshot) return;
  const record = JSON.parse(String(snapshot.request_json)) as CompressionRecord;
  if (
    record.id !== decision.compressionId ||
    record.modelExecutionId !== execution.id ||
    record.sessionId !== row.session_id ||
    record.runId !== row.run_id ||
    record.originStoreId !== execution.origin_store_id ||
    !['manual', 'automatic'].includes(record.trigger)
  )
    return;
  const published = snapshot.kind === 'compression';
  const accounting =
    published && record.compression?.adopted === true && record.compression.accounting !== undefined
      ? compressionAccountingSchema.safeParse(record.compression.accounting)
      : undefined;
  // Preserve the sealed local comparison for diagnostics. Conversation rows
  // prefer the verified forecast that actually drove this compression.
  const observation = record.compression;
  const trigger = observation?.triggerTokens;
  const measured = observation?.measuredInputTokens;
  const added = observation?.estimatedInputTokens;
  const verified =
    (observation?.triggerBasis === 'reported_baseline' ||
      (observation?.triggerBasis === 'local_estimate' && measured === 0)) &&
    trigger !== undefined &&
    Number.isSafeInteger(trigger) &&
    measured !== undefined &&
    Number.isSafeInteger(measured) &&
    measured >= 0 &&
    added !== undefined &&
    Number.isSafeInteger(added) &&
    added >= 0 &&
    trigger === measured + added;
  const reason =
    !published && record.trigger === 'manual'
      ? compressionFailureCode(
          db.row(
            'SELECT reason FROM run WHERE id=? AND session_id=? AND origin_store_id=? AND is_active=0',
            record.runId,
            record.sessionId,
            record.originStoreId,
          )?.reason,
        )
      : undefined;
  return {
    id: record.id,
    trigger: record.trigger,
    ...(reason ? { reason } : {}),
    ...(accounting?.success
      ? { accounting: verified ? { ...accounting.data, beforeTokens: trigger } : accounting.data }
      : {}),
    status: published
      ? 'completed'
      : execution.state === 'failed'
        ? 'failed'
        : execution.state === 'cancelled'
          ? 'cancelled'
          : ['planned', 'dispatching', 'running'].includes(String(execution.state))
            ? 'running'
            : 'unpublished',
  };
}

/** A terminal compression Run can have no assistant Message, even after Model dispatch. */
export const manualCompressionFailurePositionsSql = `
  SELECT 'manual-compression-'||r.id AS id,c.seq,r.session_id,r.id AS run_id,
    r.status AS run_status,r.reason AS reason,c.id AS origin_command_id
  FROM command c
  JOIN run r ON r.origin_command_id=c.id AND r.session_id=c.session_id
    AND r.origin_store_id=c.origin_store_id AND r.root_work_command_id=c.root_work_command_id
    AND r.root_work_seq=c.root_work_seq
  WHERE c.session_id=? AND c.seq>? AND c.seq<=?
    AND c.kind='context.compress' AND c.status='applied'
    AND r.is_active=0 AND r.finished_at IS NOT NULL
    AND r.status IN('failed','cancelled','interrupted')
    AND CASE WHEN json_valid(c.receipt_json)
      THEN json_extract(c.receipt_json,'$.runId') END=r.id
    AND NOT EXISTS (
      SELECT 1 FROM execution e
      JOIN context_snapshot x ON x.id=CASE WHEN json_valid(e.decision_source_json)
          THEN json_extract(e.decision_source_json,'$.compressionId') END
        AND x.session_id=e.session_id AND x.kind IN('compression_pending','compression')
      JOIN message m ON m.session_id=e.session_id AND m.run_id=e.run_id
        AND m.role='assistant' AND m.status<>'startup_withdrawn'
        AND CASE WHEN json_valid(m.source_json) THEN CASE
          WHEN json_array_length(m.source_json,'$.sourceIds')=1
          THEN json_extract(m.source_json,'$.sourceIds[0]') END END=e.id
      WHERE e.run_id=r.id AND e.session_id=r.session_id AND e.kind='model'
        AND e.origin_command_id=c.id AND e.origin_store_id=r.origin_store_id
        AND CASE WHEN json_valid(x.request_json) THEN
          json_extract(x.request_json,'$.modelExecutionId')=e.id
          AND json_extract(x.request_json,'$.id')=x.id
          AND json_extract(x.request_json,'$.trigger')='manual'
          AND json_extract(x.request_json,'$.sessionId')=r.session_id
          AND json_extract(x.request_json,'$.runId')=r.id
          AND json_extract(x.request_json,'$.originStoreId')=r.origin_store_id
        END
    )`;

export function manualCompressionFailureMessage(row: Row): MessageRecord {
  const id = String(row.id);
  const reason = compressionFailureCode(row.reason);
  const status =
    row.run_status === 'cancelled'
      ? 'cancelled'
      : row.run_status === 'interrupted'
        ? 'unpublished'
        : 'failed';
  const content = {
    cancelled: 'Context compression cancelled.',
    unpublished: 'Context compression interrupted.',
    failed: 'Context compression failed.',
  }[status];
  return {
    id,
    sessionId: String(row.session_id),
    runId: String(row.run_id),
    seq: String(row.seq),
    role: 'system',
    status: 'complete',
    content,
    originCommandId: String(row.origin_command_id),
    compression: { id, trigger: 'manual', status, ...(reason ? { reason } : {}) },
  };
}

/** Bounded metadata for the lightweight View while the paged history catches up. */
export function readCompressionStateMessages(
  db: SqliteOperations,
  sessionId: string,
  upperSeq: string,
): MessageRecord[] {
  const limit = 32;
  const visible = conversationHistoryWhere(db, sessionId, 'm.seq');
  const messages = db
    .rows(
      `SELECT m.id,m.session_id,m.run_id,m.seq,m.role,m.status,e.id AS execution_id,
        json_extract(e.decision_source_json,'$.toolHistoryOptimization') AS optimization
      FROM execution e CROSS JOIN message m
      WHERE e.session_id=? AND e.kind='model'
        AND e.run_id=m.run_id
        AND CASE WHEN json_valid(e.decision_source_json) THEN
          json_extract(e.decision_source_json,'$.compressionId') IS NOT NULL OR
          (e.state='succeeded' AND e.dispatched=1 AND
            json_type(e.decision_source_json,'$.toolHistoryOptimization')='object') END
        AND m.session_id=e.session_id AND m.role='assistant' AND m.status<>'startup_withdrawn'
        AND m.seq<=? AND ${visible.sql}
        AND CASE WHEN json_valid(m.source_json) THEN CASE
          WHEN json_array_length(m.source_json,'$.sourceIds')=1
          THEN json_extract(m.source_json,'$.sourceIds[0]') END END=e.id
      ORDER BY m.seq DESC LIMIT ?`,
      sessionId,
      upperSeq,
      ...visible.args,
      limit,
    )
    .flatMap((row): MessageRecord[] => {
      if (typeof row.optimization === 'string') {
        if (row.status !== 'complete') return [];
        const accounting = compressionAccountingSchema.safeParse(JSON.parse(row.optimization));
        if (!accounting.success || accounting.data.beforeTokens <= accounting.data.afterTokens)
          return [];
        const id = 'optimization-' + row.execution_id;
        return [
          {
            id,
            sessionId,
            runId: String(row.run_id),
            seq: String(row.seq),
            role: 'system',
            status: 'complete',
            content: '',
            compression: {
              id,
              trigger: 'automatic',
              status: 'completed',
              accounting: accounting.data,
            },
          },
        ];
      }
      const sourceIds = [String(row.execution_id)];
      const compression = compressionDisplay(db, row, { sourceIds });
      return compression
        ? [
            {
              id: String(row.id),
              sessionId,
              runId: String(row.run_id),
              seq: String(row.seq),
              role: 'assistant',
              status: row.status as MessageRecord['status'],
              content: '',
              sourceIds,
              compression,
            },
          ]
        : [];
    });
  const failures = db
    .rows(
      `SELECT * FROM (${manualCompressionFailurePositionsSql}) m WHERE ${visible.sql}
        ORDER BY m.seq DESC LIMIT ?`,
      sessionId,
      '0',
      upperSeq,
      ...visible.args,
      limit,
    )
    .map(manualCompressionFailureMessage);
  return [...messages, ...failures]
    .sort((left, right) => {
      const a = BigInt(left.seq);
      const b = BigInt(right.seq);
      return a < b ? 1 : a > b ? -1 : 0;
    })
    .slice(0, limit)
    .reverse();
}
