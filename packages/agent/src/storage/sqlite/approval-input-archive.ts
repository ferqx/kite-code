import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { canonicalJson } from '../../json';
import { AgentError, type Json } from '../types';
import type { Database } from './driver';
import type { RecordedTrajectoryFact, TrajectoryBinding } from './trajectory-facts';

const minimumBytes = 4096;
const maximumBytes = 8 * 1024 * 1024;
const digest = (body: string | Uint8Array) => createHash('sha256').update(body).digest('hex');
const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

type Fact = RecordedTrajectoryFact & { approvalInputArchive?: string };
type Material = { binding: TrajectoryBinding; value: Record<string, Json> };
type Archive = { raw_bytes: number | bigint; compressed: Uint8Array };
type Link = Archive & { hash: string; fact_hash: string };
type Candidate = { cursor: string; fact: string };

function entry(fact: Fact): Material | undefined {
  if (fact.format !== 'kite.trajectory-fact' || fact.version !== 1 || !Array.isArray(fact.bindings))
    return;
  const matches = fact.bindings.filter((binding) => binding?.kind === 'model_input');
  const binding = matches[0];
  if (
    matches.length !== 1 ||
    !binding ||
    !binding.value ||
    typeof binding.value !== 'object' ||
    Array.isArray(binding.value) ||
    !Object.hasOwn(binding.value, 'input')
  )
    return;
  return { binding, value: binding.value };
}
function inflate(hash: string, row: Archive): Buffer {
  const size = Number(row.raw_bytes);
  if (
    !Number.isSafeInteger(size) ||
    size < minimumBytes ||
    size > maximumBytes ||
    !(row.compressed instanceof Uint8Array) ||
    row.compressed.length > size
  )
    throw new AgentError('trajectory_evidence_unavailable');
  const bytes = inflateRawSync(row.compressed, { maxOutputLength: size });
  if (bytes.length !== size || digest(bytes) !== hash)
    throw new AgentError('trajectory_evidence_unavailable');
  return bytes;
}

/** Native reader: no extra lookup for ordinary historical facts. Authorization is done by the caller. */
export function readApprovalInputFact(database: Database, cursor: string, source: string): Fact {
  const fact = JSON.parse(source) as Fact;
  if (!Object.hasOwn(fact, 'approvalInputArchive')) return fact;
  try {
    const hash = fact.approvalInputArchive;
    const input = entry(fact);
    if (
      !isDigest(hash) ||
      !input ||
      input.value.input !== null ||
      fact.event.sourceEventType !== 'authorization.check.partial'
    )
      throw new AgentError('trajectory_evidence_unavailable');
    const stored = database
      .query<Link, [string]>(
        `SELECT a.raw_bytes,a.compressed,l.hash,l.fact_hash
        FROM approval_input_archive_link l JOIN approval_input_archive a ON a.hash=l.hash
        WHERE l.cursor=?`,
      )
      .get(cursor);
    if (!stored || stored.hash !== hash || !isDigest(stored.fact_hash))
      throw new AgentError('trajectory_evidence_unavailable');
    input.value.input = JSON.parse(inflate(hash, stored).toString('utf8')) as Json;
    delete fact.approvalInputArchive;
    if (
      digest(canonicalJson(input.binding.value)) !== input.binding.contentVersion ||
      digest(canonicalJson(fact as unknown as Json)) !== stored.fact_hash
    )
      throw new AgentError('trajectory_evidence_unavailable');
    return fact;
  } catch {
    throw new AgentError('trajectory_evidence_unavailable');
  }
}

function material(row: Candidate) {
  const fact = JSON.parse(row.fact) as Fact;
  if (
    Object.hasOwn(fact, 'approvalInputArchive') ||
    fact.event?.sourceEventType !== 'authorization.check.partial'
  )
    return;
  const input = entry(fact);
  if (
    !input ||
    input.value.input === null ||
    typeof input.value.input !== 'object' ||
    digest(canonicalJson(input.binding.value)) !== input.binding.contentVersion ||
    !fact.event.evidenceRefs.some(
      (ref) =>
        ref.kind === 'model_input' &&
        ref.evidenceId === input.binding.evidenceId &&
        ref.contentVersion === input.binding.contentVersion,
    )
  )
    return;
  const bytes = Buffer.from(canonicalJson(input.value.input));
  if (bytes.length < minimumBytes || bytes.length > maximumBytes) return;
  return { fact, input, bytes, hash: digest(bytes) };
}
const scan = `SELECT CAST(c.cursor AS TEXT) AS cursor,c.trajectory_fact_json AS fact
 FROM change_event c
 CROSS JOIN execution e ON e.id=c.object_id AND e.session_id=c.scope_session_id
 CROSS JOIN command cmd ON cmd.id=e.origin_command_id AND cmd.session_id=e.session_id AND cmd.origin_store_id=e.origin_store_id
 WHERE c.type='authorization.check.partial' AND c.cursor>?
 AND e.kind='model' AND e.state='succeeded' AND e.run_id IS NULL AND cmd.kind='authorization.check'
 AND c.trajectory_fact_json IS NOT NULL AND json_valid(c.trajectory_fact_json)=1
 ORDER BY c.cursor LIMIT ?`;
type Result = { events: number; uniqueInputs: number; rawBytes: number; packedBytes: number };

/** Offline transformation for an exclusively held Store or a disposable copy, never startup. */
export function archiveApprovalInputs(database: Database, signal?: AbortSignal): Result {
  const foreignKeys = database.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get();
  if (
    database.inTransaction ||
    foreignKeys?.foreign_keys !== 1 ||
    !database
      .query(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='approval_input_archive_link'",
      )
      .get()
  )
    throw new AgentError('approval_archive_unavailable');
  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(
      'CREATE TEMP TABLE approval_archive_candidates(hash TEXT PRIMARY KEY,count INTEGER NOT NULL)',
    );
    const count = database.query(
      'INSERT INTO approval_archive_candidates VALUES(?,1) ON CONFLICT(hash) DO UPDATE SET count=count+1',
    );
    const counted = database.query<{ count: number }, [string]>(
      'SELECT count FROM approval_archive_candidates WHERE hash=?',
    );
    const stored = database.query<Archive, [string]>(
      'SELECT raw_bytes,compressed FROM approval_input_archive WHERE hash=?',
    );
    const insert = database.query('INSERT INTO approval_input_archive VALUES(?,?,?)');
    const link = database.query('INSERT INTO approval_input_archive_link VALUES(?,?,?)');
    const update = database.query('UPDATE change_event SET trajectory_fact_json=? WHERE cursor=?');
    const page = database.query<Candidate, [string, number]>(scan);
    const walk = (visit: (row: Candidate) => void) => {
      let cursor = '0';
      for (;;) {
        signal?.throwIfAborted();
        const rows = page.all(cursor, 32);
        if (!rows.length) break;
        for (const row of rows) {
          signal?.throwIfAborted();
          visit(row);
        }
        cursor = rows.at(-1)!.cursor;
      }
    };
    walk((row) => {
      const v = material(row);
      if (v) count.run(v.hash);
    });
    const result: Result = { events: 0, uniqueInputs: 0, rawBytes: 0, packedBytes: 0 };
    walk((row) => {
      const v = material(row);
      if (!v || canonicalJson(v.fact as unknown as Json) !== row.fact) return;
      const previous = stored.get(v.hash);
      if (previous) {
        if (!inflate(v.hash, previous).equals(v.bytes))
          throw new AgentError('approval_archive_roundtrip_failed');
      } else {
        if (Number(counted.get(v.hash)?.count ?? 0) < 2) return;
        const compressed = deflateRawSync(v.bytes, { level: 3 });
        if (compressed.length + 256 >= v.bytes.length) return;
        insert.run(v.hash, v.bytes.length, compressed);
        result.uniqueInputs++;
        result.packedBytes += compressed.length;
      }
      v.fact.approvalInputArchive = v.hash;
      v.input.value.input = null;
      const compact = canonicalJson(v.fact as unknown as Json);
      link.run(row.cursor, v.hash, digest(row.fact));
      if (
        canonicalJson(readApprovalInputFact(database, row.cursor, compact) as unknown as Json) !==
        row.fact
      )
        throw new AgentError('approval_archive_roundtrip_failed');
      update.run(compact, row.cursor);
      result.events++;
      result.rawBytes += v.bytes.length;
    });
    signal?.throwIfAborted();
    database.exec('DROP TABLE approval_archive_candidates; COMMIT');
    return result;
  } catch (error) {
    if (database.inTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

/** Restore the exact original inline facts before an explicitly managed rollback. */
export function expandApprovalInputs(database: Database, signal?: AbortSignal): number {
  if (
    database.inTransaction ||
    database.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get()?.foreign_keys !== 1
  )
    throw new AgentError('approval_archive_unavailable');
  database.exec('BEGIN IMMEDIATE');
  try {
    const page = database.query<Candidate, [string]>(
      `SELECT CAST(l.cursor AS TEXT) AS cursor,c.trajectory_fact_json AS fact
        FROM approval_input_archive_link l JOIN change_event c USING(cursor)
        WHERE l.cursor>? ORDER BY l.cursor LIMIT 32`,
    );
    const update = database.query('UPDATE change_event SET trajectory_fact_json=? WHERE cursor=?');
    const remove = database.query('DELETE FROM approval_input_archive_link WHERE cursor=?');
    let cursor = '0',
      events = 0;
    for (;;) {
      signal?.throwIfAborted();
      const rows = page.all(cursor);
      if (!rows.length) break;
      for (const row of rows) {
        if (!Object.hasOwn(JSON.parse(row.fact) as Fact, 'approvalInputArchive'))
          throw new AgentError('approval_archive_roundtrip_failed');
        const expanded = readApprovalInputFact(database, row.cursor, row.fact);
        update.run(canonicalJson(expanded as unknown as Json), row.cursor);
        remove.run(row.cursor);
        events++;
      }
      cursor = rows.at(-1)!.cursor;
    }
    signal?.throwIfAborted();
    database.exec('COMMIT');
    return events;
  } catch (error) {
    if (database.inTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
