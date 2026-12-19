import { AgentError } from '../types';
import type { Database } from './driver';
import { verifiedJobProofPredicate } from './job-reconcile-operations';

/** Volatile authority from an exact local lifecycle reservation. Never accepted from the wire. */
export interface StorePublicationIdleMcpCarrier {
  readonly originStoreId: string;
  readonly sessionId: string;
  readonly executionId: string;
  readonly commandId: string;
  readonly serverId: string;
  readonly configDigest: string;
}

function activeWork(): never {
  throw new AgentError('store_publication_active_work', 'Store has active work.', true);
}

export function assertStorePublicationIdentity(database: Database, expectedStoreId: string) {
  const identity = database
    .query<{ store_id: string }, []>('SELECT store_id FROM storage_meta WHERE singleton=1')
    .get();
  if (identity?.store_id !== expectedStoreId) throw new AgentError('store_identity_mismatch');
}

/** Called under an existing writer transaction, so another connection cannot admit work. */
export function assertStorePublicationIdle(
  database: Database,
  expectedStoreId: string,
  idleMcpCarriers: readonly StorePublicationIdleMcpCarrier[] = [],
) {
  assertStorePublicationIdentity(database, expectedStoreId);
  if (!Array.isArray(idleMcpCarriers) || idleMcpCarriers.length > 512) activeWork();
  const exempt = new Set<string>();
  if (idleMcpCarriers.length) {
    const carrier = database.query(`
      SELECT 1 FROM execution e
      JOIN session s ON s.id=e.session_id AND s.owner_generation=e.owner_generation
      JOIN command c ON c.id=e.origin_command_id AND c.session_id=e.session_id
      WHERE e.id=? AND e.session_id=? AND e.origin_store_id=? AND c.id=?
        AND s.deleted_at IS NULL AND s.delete_requested=0
        AND e.state='running' AND e.kind='job' AND e.run_id IS NULL AND e.dispatched=1
        AND e.adapter_id='mcp.source.connection' AND e.definition_version='1'
        AND e.cancel_with_parent=0 AND e.cancel_requested=0 AND e.cancel_requested_at IS NULL
        AND c.kind='operation.job' AND c.status='applied' AND c.origin_store_id=e.origin_store_id
        AND c.cancelled=0 AND c.cancel_requested_at IS NULL
        AND json_extract(CASE WHEN json_valid(c.receipt_json) THEN c.receipt_json END, '$.executionId')=e.id
        AND EXISTS (
          SELECT 1 FROM (SELECT CASE WHEN json_valid(e.reference_json) THEN e.reference_json END AS value) r
          WHERE json_extract(r.value, '$.executionId')=e.id AND json_extract(r.value, '$.serverId')=?
            AND json_extract(r.value, '$.scopeId')=? AND json_extract(r.value, '$.configDigest')=?
        )
    `);
    for (const proof of idleMcpCarriers) {
      if (
        !proof ||
        proof.originStoreId !== expectedStoreId ||
        exempt.has(proof.executionId) ||
        [proof.executionId, proof.sessionId, proof.commandId, proof.serverId].some(
          (value) => typeof value !== 'string' || value.length < 1 || value.length > 256,
        ) ||
        typeof proof.configDigest !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(proof.configDigest)
      )
        activeWork();
      if (
        !carrier.get(
          proof.executionId,
          proof.sessionId,
          proof.originStoreId,
          proof.commandId,
          proof.serverId,
          JSON.stringify([proof.originStoreId, proof.sessionId, proof.serverId]),
          proof.configDigest,
        )
      )
        activeWork();
      exempt.add(proof.executionId);
    }
  }
  const active = database
    .query(`
    SELECT 1 WHERE EXISTS(SELECT 1 FROM run WHERE is_active=1)
      OR EXISTS(
        SELECT 1 FROM execution e
        WHERE e.state IN ('planned','dispatching','running','outcome_unknown')
          AND e.id NOT IN (SELECT value FROM json_each(?))
          AND ${verifiedJobProofPredicate('e')}
      )
      OR EXISTS(
        SELECT 1 FROM session s WHERE EXISTS(
          SELECT 1 FROM command c
          WHERE c.session_id=s.id AND c.status IN ('accepted','needs_review')
        )
      )
  `)
    .get(JSON.stringify([...exempt]));
  if (active) activeWork();
}
