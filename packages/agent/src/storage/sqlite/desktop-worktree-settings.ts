import { AgentError } from '../types';
import type { SqliteOperations } from './operations';

export function readDesktopWorktreeDirectory(db: SqliteOperations, storeId: string): string | null {
  db.identity(storeId);
  const row = db.row(
    `SELECT json FROM extension_record
     WHERE extension_id='host.desktop-worktree' AND scope_kind='host' AND scope_id=?
     AND key='directory'`,
    storeId,
  );
  if (!row) return null;
  const value: unknown = JSON.parse(String(row.json));
  if (value === null || typeof value === 'string') return value;
  throw new AgentError('desktop_worktree_settings_unavailable');
}

export function saveDesktopWorktreeDirectory(
  db: SqliteOperations,
  storeId: string,
  directory: string | null,
) {
  db.tx(() => {
    db.identity(storeId);
    db.run(
      `INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json)
       VALUES('host.desktop-worktree','host',?,'directory',1,'application/json',1,NULL,?)
       ON CONFLICT(extension_id,scope_kind,scope_id,key) DO UPDATE SET
         revision=revision+1,json=excluded.json WHERE json<>excluded.json`,
      storeId,
      JSON.stringify(directory),
    );
  });
}
