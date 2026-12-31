import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { canonicalJson } from '../../json';
import { AgentError, type Json } from '../types';
import type { Database } from './driver';
import type { Row } from './operations/contracts';

const maximum = 8 * 1024 * 1024;
const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Only immutable JSON material. SQL metadata and authorization remain with the owner.
export function saveBody(db: Database, value: Json) {
  return saveBytes(db, Buffer.from(canonicalJson(value)));
}
export function saveBytes(db: Database, bytes: Buffer) {
  if (bytes.length < 2048 || bytes.length > maximum) return;
  const digest = digestOf(bytes);
  if (!db.query('SELECT 1 FROM history_body WHERE digest=?').get(digest)) {
    const packed = deflateRawSync(bytes, { level: 1 });
    db.run('INSERT INTO history_body(digest,raw_bytes,content) VALUES(?,?,?)', [
      digest,
      bytes.length,
      packed.length < bytes.length ? packed : bytes,
    ]);
  }
  return digest;
}
export type HistoryBody = { digest: string; raw_bytes: number | bigint; content: Uint8Array };
function decode(row: HistoryBody) {
  const size = Number(row.raw_bytes);
  if (!Number.isSafeInteger(size) || size < 2048 || size > maximum || row.content.length > size)
    throw new AgentError('history_body_invalid');
  const bytes =
    row.content.length === size
      ? Buffer.from(row.content)
      : inflateRawSync(row.content, { maxOutputLength: size });
  if (bytes.length !== size || digestOf(bytes) !== row.digest)
    throw new AgentError('history_body_invalid');
  return bytes;
}
// Store large fields independently of status, cursor, and result revision.
// Fixed byte boundaries let successive streaming prefixes share completed blocks.
type SharedField = [number, string, number[]];
export function shareEvidence(db: Database, material: Json[], links: Map<string, number>) {
  const fields: SharedField[] = [];
  for (const [index, value] of material.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    for (const [key, field] of Object.entries(value)) {
      if (!field || (typeof field !== 'object' && typeof field !== 'string')) continue;
      const bytes = Buffer.from(canonicalJson(field));
      if (bytes.length < 2048 || bytes.length > maximum) continue;
      const ordinals: number[] = [];
      // Fixed execution inputs share the exact request digest, even above 16 KiB.
      const block = key === 'input' ? maximum : 16 * 1024;
      for (let offset = 0; offset < bytes.length; ) {
        const end = bytes.length - offset < block + 2048 ? bytes.length : offset + block;
        const digest = saveBytes(db, bytes.subarray(offset, end))!;
        if (!links.has(digest)) links.set(digest, links.size);
        ordinals.push(links.get(digest)!);
        offset = end;
      }
      fields.push([index, key, ordinals]);
      if (material[index] === value) material[index] = { ...value };
      (material[index] as Record<string, Json>)[key] = null;
    }
  }
  return fields;
}
export function restoreEvidence(db: Database, cursor: string, fields: unknown, material: Json[]) {
  try {
    if (!Array.isArray(fields) || !fields.length) throw Error();
    const rows = db
      .query<HistoryBody, [string]>(
        'SELECT b.* FROM history_link l JOIN history_body b USING(digest) WHERE l.cursor=? ORDER BY l.id',
      )
      .all(cursor);
    const values = rows.map(decode);
    for (const [i, key, ordinals] of fields) {
      const obj = material[i];
      if (
        !Number.isSafeInteger(i) ||
        !obj ||
        typeof obj !== 'object' ||
        Array.isArray(obj) ||
        typeof key !== 'string' ||
        !Object.hasOwn(obj, key) ||
        obj[key] !== null ||
        !Array.isArray(ordinals) ||
        !ordinals.length ||
        ordinals.length > 512
      )
        throw Error();
      const chunks = ordinals.map((i: number) => {
        if (!Number.isSafeInteger(i) || !values[i]) throw Error();
        return values[i];
      });
      if (chunks.reduce((total: number, buf: Buffer) => total + buf.length, 0) > maximum)
        throw Error();
      obj[key] = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
  } catch {
    throw new AgentError('trajectory_evidence_unavailable');
  }
}

// A private prefix outside canonical JSON distinguishes these envelopes from ordinary JSON values.
// Whitespace keeps the other fields directly queryable with json_extract.
const prefix = ' {"$kiteChild":';
export function childEnvelope(digest: string, fields: Record<string, Json>) {
  return ' ' + JSON.stringify({ $kiteChild: digest, ...fields });
}
export function restoreChildFields(db: Database, row: Row) {
  let digest: string | undefined, ownerId: string | undefined, configuration: Json | undefined;
  for (const key of ['request_json', 'child_configuration_json', 'after_turn_json']) {
    const text = row[key];
    if (typeof text !== 'string' || !text.startsWith(prefix)) continue;
    const { $kiteChild, ...fields } = JSON.parse(text);
    const owner = key === 'request_json' ? row.id : row.origin_command_id;
    if (typeof owner !== 'string' || typeof $kiteChild !== 'string')
      throw new AgentError('history_body_invalid');
    if (ownerId !== owner || digest !== $kiteChild || !configuration) {
      const body = db
        .query<HistoryBody, [string, string]>(
          'SELECT b.* FROM history_link l JOIN history_body b USING(digest) WHERE l.command_id=? AND b.digest=?',
        )
        .get(owner, $kiteChild);
      if (!body) throw new AgentError('history_body_invalid');
      configuration = JSON.parse(decode(body).toString('utf8')) as Json;
      digest = $kiteChild;
      ownerId = owner;
    }
    if (key === 'child_configuration_json') row[key] = canonicalJson(configuration);
    else if (key === 'after_turn_json') row[key] = canonicalJson({ ...fields, configuration });
    else
      row[key] = canonicalJson({
        ...fields,
        childConfiguration: configuration,
        afterTurn: fields.afterTurn ? { ...fields.afterTurn, configuration } : fields.afterTurn,
      });
  }
  return row;
}

export function readLinkedBody(
  db: Database,
  column: 'command_id' | 'execution_id',
  owner: string,
  digest: string,
  row = db
    .query<HistoryBody, [string, string]>(
      'SELECT b.* FROM request_link l JOIN history_body b USING(digest) WHERE l.' +
        column +
        '=? AND b.digest=?',
    )
    .get(owner, digest),
) {
  if (!row || row.digest !== digest) throw new AgentError('history_body_invalid');
  return JSON.parse(decode(row).toString('utf8')) as Json;
}
