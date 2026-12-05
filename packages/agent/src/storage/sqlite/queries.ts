import { SQLiteBunSession } from 'drizzle-orm/bun-sqlite/session';
import { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core/db';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core/dialect';
import type { Database } from './driver';

/** Bind Drizzle to the already-admitted Store connection. */
export function drizzle(database: Database) {
  const dialect = new SQLiteSyncDialect();
  const session = new SQLiteBunSession(database, dialect, undefined);
  return new BaseSQLiteDatabase('sync', dialect, session, undefined);
}
