import { assertContextSource, type ContextSource, instructionSnapshotKeys } from '../../context';
import type { Store } from '../port';
import { AgentError } from '../types';
import type { SqliteOperations } from './operations/core';

interface Snapshot {
  key: string;
  at: string;
  /** Read only for interrupted runs from the earlier scoped format. */
  active?: string[];
  sources: ContextSource[];
}

function read(db: SqliteOperations, id: string) {
  const row = db.row(
    'SELECT sources_json FROM session_project_instructions WHERE session_id=?',
    id,
  );
  if (!row) return null;
  const entries = JSON.parse(String(row.sources_json)) as Snapshot[] | ContextSource[];
  // Old rows are flat arrays, including [] for a workspace without files.
  if (!entries.length || !('key' in entries[0]!)) return { legacy: entries as ContextSource[] };
  return { snapshots: entries as Snapshot[] };
}

export function projectSnapshots(
  db: SqliteOperations,
  input: Parameters<Store['sessionProjectInstructions']>[0],
  hasHistory: () => boolean,
) {
  const { sessionId, snapshotKey, initialize } = input;
  const apply = () => {
    const row = read(db, sessionId);
    if (row?.legacy || (!row && hasHistory())) {
      // Old system anchors belong to the original workspace only. As before,
      // capture an alternate checkout independently, never into that anchor.
      if (snapshotKey?.startsWith('checkout:')) {
        if (!initialize) return null;
        return initialize.map(({ placement: _, ...source }) => ({
          ...source,
          role: 'system' as const,
        }));
      }
      return snapshotKey?.startsWith('root:') || !snapshotKey ? (row?.legacy ?? []) : [];
    }
    // The checkout marker only selects legacy handling. Keep the original
    // scoped key so upgrading cannot silently resample a frozen checkout.
    const key = snapshotKey?.replace(/^checkout:/, 'root:') ?? 'base';
    const snapshots = row?.snapshots ?? [];
    const run = input.instructionRun;
    if (run) {
      const token = JSON.stringify([run.id, run.epoch]);
      const dirs = snapshots.filter(
        (item) => instructionSnapshotKeys.directoryRoot(item.key) === run.rootKey,
      );
      const references = new Map(run.restore?.map((item) => [item.id, item]));
      const selected = new Set(run.directories);
      const sources: ContextSource[] = [];
      for (const dir of dirs) {
        for (const source of dir.sources) {
          const ref = references.get(source.id);
          if (!ref && !selected.has(dir.key) && !dir.active?.includes(token)) continue;
          assertContextSource(source);
          if (ref && (ref.scope !== source.scope || ref.digest !== source.digest))
            throw new AgentError('context_refresh_required');
          references.delete(source.id);
          sources.push(source);
        }
      }
      if (
        [...references.keys()].some(
          (id) =>
            id.startsWith('project:' + input.workspaceId + ':') &&
            id.slice(('project:' + input.workspaceId + ':').length).includes('/'),
        )
      )
        throw new AgentError('context_refresh_required');
      return sources;
    }
    const saved = snapshots.find((item) => item.key === key);
    if (saved) {
      for (const source of saved.sources) assertContextSource(source);
      return saved.sources;
    }
    if (!initialize) return null;
    const session = db.row('SELECT next_seq FROM session WHERE id=?', sessionId);
    if (!session) throw new AgentError('session_not_found');
    const entry = { key, at: String(session.next_seq), sources: initialize };
    db.run(
      `INSERT INTO session_project_instructions(session_id,sources_json) VALUES(?,?)
      ON CONFLICT(session_id) DO UPDATE SET sources_json=json_insert(sources_json,'$[#]',json(?))`,
      sessionId,
      JSON.stringify([entry]),
      JSON.stringify(entry),
    );
    return initialize;
  };
  return initialize ? db.tx(apply) : apply();
}

export function inheritInstructions(
  db: SqliteOperations,
  from: string,
  to: string,
  upper?: bigint,
) {
  const row = read(db, from);
  if (!row?.snapshots) return;
  const entries =
    upper === undefined ? row.snapshots : row.snapshots.filter((item) => BigInt(item.at) <= upper);
  if (!entries.length) return;
  db.run(
    'INSERT INTO session_project_instructions(session_id,sources_json) VALUES(?,?)',
    to,
    JSON.stringify(
      entries.map(({ active: _, ...item }) => ({
        ...item,
        at: upper === undefined ? '0' : item.at,
      })),
    ),
  );
}
