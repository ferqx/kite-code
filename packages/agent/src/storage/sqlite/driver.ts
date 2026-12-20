import type * as BunSqlite from 'bun:sqlite';
import { createRequire } from 'node:module';
import { NativeSqliteDatabase, openFlags } from './node-database';

export type { SQLQueryBindings, Statement } from 'bun:sqlite';
export type Database = BunSqlite.Database;

const require = createRequire(import.meta.url);
const bun = process.versions.bun ? (require('bun:sqlite') as typeof BunSqlite) : undefined;
// This is the synchronous connection surface used by the Store and trace stores.
export const Database =
  bun?.Database ?? (NativeSqliteDatabase as unknown as typeof BunSqlite.Database);
export const constants = bun?.constants ?? openFlags;
