import type { Database } from './driver';

export const startupForeignKeyIndexMigration = '0011-startup-foreign-key-indexes';
const coveredIndexes = {
  execution: 'execution_startup_foreign_keys',
  command: 'command_startup_foreign_keys',
} as const;

type CoveredTable = keyof typeof coveredIndexes;
type ForeignKeyColumn = { id: number; parent: string; childColumn: string; parentColumn: string };
const identifier = /^[a-z_][a-z0-9_]*$/u;
const quoted = (name: string) => `"${name}"`;

/** Undefined means SQLite must use its normal verifier for this table. */
function checkCoveredTable(database: Database, table: CoveredTable): boolean | undefined {
  const index = coveredIndexes[table];
  if (
    !database
      .query('SELECT 1 FROM pragma_index_list(?) WHERE name=? AND partial=0')
      .get(table, index)
  )
    return;
  const columns = new Set(
    database
      .query<{ name: string | null }, [string]>('SELECT name FROM pragma_index_info(?)')
      .all(index)
      .map((column) => column.name),
  );
  const keys = database
    .query<ForeignKeyColumn, [string]>(
      'SELECT id, [table] AS parent, [from] AS childColumn, [to] AS parentColumn FROM pragma_foreign_key_list(?) ORDER BY id,seq',
    )
    .all(table);
  if (!keys.length) return;
  const textColumn = database.query(
    "SELECT 1 FROM pragma_table_info(?) WHERE name=? AND upper(type)='TEXT'",
  );
  const groups = new Map<number, ForeignKeyColumn[]>();
  for (const key of keys) {
    if (
      !identifier.test(key.parent) ||
      !identifier.test(key.childColumn) ||
      !key.parentColumn ||
      !identifier.test(key.parentColumn) ||
      !columns.has(key.childColumn) ||
      !textColumn.get(table, key.childColumn) ||
      !textColumn.get(key.parent, key.parentColumn)
    )
      return;
    const group = groups.get(key.id);
    if (group) {
      if (group[0]!.parent !== key.parent) return;
      group.push(key);
    } else groups.set(key.id, [key]);
  }
  const orphans = [...groups.values()].map((group) => {
    const child = (key: ForeignKeyColumn) => `child.${quoted(key.childColumn)}`;
    const nonNull = group.map((key) => `${child(key)} IS NOT NULL`).join(' AND ');
    // SQLite ignores a composite key with any NULL and uses the parent's
    // affinity/collation. Only matching TEXT affinities are admitted above.
    const matches = group
      .map((key) => `parent.${quoted(key.parentColumn)}=${child(key)}`)
      .join(' AND ');
    return `(${nonNull} AND NOT EXISTS (SELECT 1 FROM ${quoted(group[0]!.parent)} AS parent WHERE ${matches}))`;
  });
  return !!database
    .query(
      `SELECT 1 FROM ${table} AS child INDEXED BY ${index} WHERE ${orphans.join(' OR ')} LIMIT 1`,
    )
    .get();
}

/** Startup has already matched a supported schema and still holds the writer. */
export function hasStartupForeignKeyViolations(database: Database): boolean {
  const standard = () => !!database.query('PRAGMA foreign_key_check').get();
  const relations = database
    .query<{ seq: number; parent: string; childColumn: string; parentColumn: string }, []>(
      "SELECT seq, [table] AS parent, [from] AS childColumn, [to] AS parentColumn FROM pragma_foreign_key_list('change_event')",
    )
    .all();
  const relation = relations[0];
  if (
    relations.length !== 1 ||
    Number(relation?.seq) !== 0 ||
    relation?.parent !== 'session' ||
    relation.childColumn !== 'scope_session_id' ||
    relation.parentColumn !== 'id'
  )
    return standard();
  const knownSchema = database
    .query(
      `SELECT 1
       WHERE EXISTS (
         SELECT 1 FROM pragma_table_info('change_event')
         WHERE name='scope_session_id' AND upper(type)='TEXT'
       )
       AND EXISTS (
         SELECT 1 FROM pragma_table_info('session')
         WHERE name='id' AND upper(type)='TEXT' AND pk=1
       )
       AND NOT EXISTS (SELECT 1 FROM pragma_table_info('session') WHERE pk>1)
       AND EXISTS (
         SELECT 1 FROM pragma_index_list('change_event')
         WHERE name='change_event_session_cursor' AND partial=0
       )
       AND EXISTS (
         SELECT 1 FROM pragma_index_info('change_event_session_cursor')
         WHERE seqno=0 AND name='scope_session_id'
       )`,
    )
    .get();
  if (!knownSchema) return standard();

  // The sole association is nullable. Parent id on the left preserves
  // SQLite's parent collation, and both columns have TEXT affinity.
  // The existing index covers the complete child key without reading history JSON.
  if (
    database
      .query(
        `SELECT 1
         FROM change_event AS event INDEXED BY change_event_session_cursor
         WHERE event.scope_session_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM session AS owner WHERE owner.id=event.scope_session_id)
         LIMIT 1`,
      )
      .get()
  )
    return true;

  // Preserve SQLite's native semantics (including compound and nullable keys)
  // for every other table. The table identifier is a bound pragma argument.
  const tables = database
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name <> 'change_event'",
    )
    .all();
  const violation = database.query('SELECT 1 FROM pragma_foreign_key_check(?) LIMIT 1');
  return tables.some(({ name }) => {
    if (name === 'execution' || name === 'command')
      return checkCoveredTable(database, name) ?? !!violation.get(name);
    return !!violation.get(name);
  });
}
