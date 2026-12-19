import { pathToFileURL } from 'node:url';
import type { Store } from '../port';
import type { SqliteOperations } from './operations';

// Match the physical checkout to a completed operation in this workspace, even
// after changing the default directory. A pathname alone conveys no authority.
export function hasWorktreeCreation(
  db: SqliteOperations,
  input: Parameters<Store['hasWorktreeCreation']>[0],
) {
  const { sessionId, path, identity, managedOnly } = input;
  const session = db.row('SELECT workspace_id FROM session WHERE id=?', sessionId);
  if (!session?.workspace_id) return false;
  const storeId = db.metadata().storeId;
  if (
    db.hasStartupWorktrees &&
    db.row(
      `SELECT 1 FROM startup_worktree WHERE origin_store_id=? AND workspace_id=? AND state='accepted' AND target_uri=?
   AND json_extract(target_identity_json,'$.dev')=? AND json_extract(target_identity_json,'$.ino')=? LIMIT 1`,
      storeId,
      session.workspace_id,
      pathToFileURL(path).href,
      identity.dev,
      identity.ino,
    )
  )
    return true;
  return !!db.row(
    `SELECT 1 FROM execution e JOIN session s ON s.id=e.session_id
    WHERE e.origin_store_id=? AND s.workspace_id=? AND e.kind='tool' AND e.adapter_id='git.worktree' AND e.definition_version='1'
    AND e.state='succeeded' AND e.dispatched=1 AND json_extract(e.intent_json,'$.action')='create'
    AND (?=0 OR json_extract(e.intent_json,'$.path') IS NULL)
    AND json_extract(e.result_json,'$.details.mutation')='completed'
    AND json_extract(e.result_json,'$.details.path')=?
    AND json_extract(e.result_json,'$.details.checkoutIdentity.dev')=?
    AND json_extract(e.result_json,'$.details.checkoutIdentity.ino')=?
    AND (? IS NULL OR json_extract(e.result_json,'$.details.checkoutIdentity.birthtimeNs')=?) LIMIT 1`,
    storeId,
    session.workspace_id,
    Number(managedOnly),
    path,
    identity.dev,
    identity.ino,
    identity.birthtimeNs ?? null,
    identity.birthtimeNs ?? null,
  );
}
