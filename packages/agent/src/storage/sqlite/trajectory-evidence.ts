import { deflateSync, inflateSync } from 'node:zlib';
import { canonicalJson } from '../../json';
import { AgentError, type Json } from '../types';
import type { Database } from './driver';
import { compactEvent, indexedEvent } from './event-storage';
import { restoreEvidence, shareEvidence } from './history-bodies';
import type { RecordedTrajectoryFact, TrajectoryBinding } from './trajectory-facts';

// Keep small facts inline. The offline approval archiver owns its own partial records.
const minimumBytes = 1024;
const maximumBytes = 8 * 1024 * 1024;

export function encodeTrajectoryFact(
  fact: RecordedTrajectoryFact | null,
  compact = false,
  storage?: { db: Database; links: Map<string, number>; indexed?: boolean },
) {
  if (!fact) return { json: null };
  const archivalInput =
    fact.event.sourceEventType === 'authorization.check.partial' &&
    fact.bindings.some((binding) => binding.kind === 'model_input');
  // The immutable event already owns each evidence id, digest, kind and Job output watermark.
  // Keep only the ordered private values. No later business record is needed to replay them.
  const valuesOnly = compact && !archivalInput && fact.bindings.length > 0;
  const material = valuesOnly
    ? fact.bindings
        .filter((binding) => binding.kind !== 'job_output')
        .map((binding) => binding.value)
    : fact.bindings;
  const shared =
    valuesOnly && storage ? shareEvidence(storage.db, material as Json[], storage.links) : [];
  const indexed = compact && !archivalInput && storage?.indexed === true;
  const stored =
    compact && !archivalInput
      ? {
          ...(indexed ? {} : { format: fact.format, version: fact.version }),
          event: indexed ? indexedEvent(fact.event) : compactEvent(fact.event),
          bindings: material,
          ...(valuesOnly ? { valuesOnly: true } : {}),
          ...(shared.length ? { shared } : {}),
        }
      : fact;
  if (material.length && !archivalInput) {
    const body = canonicalJson(material as unknown as Json);
    const length = Buffer.byteLength(body);
    if (length >= minimumBytes && length <= maximumBytes) {
      const compressed = deflateSync(body, { level: 1 });
      if (compressed.length <= length * 0.75) {
        const json = canonicalJson({
          ...stored,
          bindings: [],
          packedBindings: true,
        } as unknown as Json);
        return { json, compressed, length, indexed };
      }
    }
  }
  return { json: canonicalJson(stored as unknown as Json), indexed };
}

/** Only an authorized evidence read reaches this path. The caller checks the event and content hashes. */
export function trajectoryBindings(
  database: Database,
  cursor: string,
  fact: RecordedTrajectoryFact,
): TrajectoryBinding[] {
  const material = storedMaterial(database, cursor, fact);
  if (!Object.hasOwn(fact, 'valuesOnly')) return material as unknown as TrajectoryBinding[];
  if (
    (fact as RecordedTrajectoryFact & { valuesOnly?: unknown }).valuesOnly !== true ||
    !Array.isArray(material)
  )
    throw new AgentError('trajectory_evidence_unavailable');
  const { evidenceRefs } = fact.event;
  if ('shared' in fact) restoreEvidence(database, cursor, fact.shared, material);
  const attributes = fact.event.attributes as Record<string, Json>;
  let offset = 0;
  const bindings = evidenceRefs
    .filter((ref) => ref.availability !== 'redacted')
    .map(({ kind, evidenceId, contentVersion }) => {
      const value =
        kind === 'job_output'
          ? ({
              upperOutputSeq: attributes.upperOutputSeq,
              gaps: attributes.gaps,
              truncated: attributes.truncated,
            } as Json)
          : material[offset++];
      return { kind, evidenceId, contentVersion, value: value! };
    });
  if (offset !== material.length) throw new AgentError('trajectory_evidence_unavailable');
  return bindings;
}

function storedMaterial(database: Database, cursor: string, fact: RecordedTrajectoryFact): Json[] {
  if (!Object.hasOwn(fact, 'packedBindings')) return fact.bindings as unknown as Json[];
  try {
    if (
      (fact as RecordedTrajectoryFact & { packedBindings?: unknown }).packedBindings !== true ||
      !Array.isArray(fact.bindings) ||
      fact.bindings.length !== 0 ||
      Object.hasOwn(fact, 'approvalInputArchive')
    )
      throw new AgentError('trajectory_evidence_unavailable');
    const row = database
      .query<{ raw_bytes: number | bigint; compressed: Uint8Array }, [string]>(
        'SELECT raw_bytes,compressed FROM trajectory_evidence WHERE cursor=?',
      )
      .get(cursor);
    const size = Number(row?.raw_bytes);
    if (
      !row ||
      !Number.isSafeInteger(size) ||
      size < minimumBytes ||
      size > maximumBytes ||
      !(row.compressed instanceof Uint8Array) ||
      row.compressed.length > size
    )
      throw new AgentError('trajectory_evidence_unavailable');
    const bytes = inflateSync(row.compressed, { maxOutputLength: size });
    if (bytes.length !== size) throw new AgentError('trajectory_evidence_unavailable');
    const bindings = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(bindings)) throw new AgentError('trajectory_evidence_unavailable');
    return bindings;
  } catch {
    throw new AgentError('trajectory_evidence_unavailable');
  }
}
