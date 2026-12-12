import { and, eq } from 'drizzle-orm';
import { AgentError, type ContextSelection } from '../types';
import type { SqliteOperations } from './operations';
import { drizzle } from './queries';
import { contextSnapshots } from './schema';

type Row = Record<string, string | number | bigint | null>;

export function decimal(value: string): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new AgentError('invalid_context_cursor');
  return BigInt(value);
}
export function selected(db: SqliteOperations, row: Row): ContextSelection {
  const snapshot = drizzle(db.db)
    .select({ request_json: contextSnapshots.requestJson })
    .from(contextSnapshots)
    .where(
      and(
        eq(contextSnapshots.id, String(row.context_selection_id)),
        eq(contextSnapshots.sessionId, String(row.id)),
        eq(contextSnapshots.kind, 'selection'),
      ),
    )
    .get();
  return snapshot
    ? (JSON.parse(snapshot.request_json) as ContextSelection)
    : {
        id: String(row.context_selection_id),
        sessionId: String(row.id),
        previousSelectionId: null,
        boundaryMessageId: null,
        boundarySeq: '0',
        tailFromSeq: '0',
        ranges: [],
      };
}
export function has(selection: ContextSelection, seq: string): boolean {
  const value = decimal(seq);
  return (
    value > decimal(selection.tailFromSeq) ||
    selection.ranges.some(
      (range) => value > decimal(range.afterSeq) && value <= decimal(range.throughSeq),
    )
  );
}
export function filter(
  selection: ContextSelection,
  column: string,
): { sql: string; args: string[] } {
  return {
    sql: `(${column}>?${selection.ranges.map(() => ` OR (${column}>? AND ${column}<=?)`).join('')})`,
    args: [
      selection.tailFromSeq,
      ...selection.ranges.flatMap((range) => [range.afterSeq, range.throughSeq]),
    ],
  };
}
