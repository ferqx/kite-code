import { pathToFileURL } from 'node:url';
import type { Store } from '../port';
import type { SqliteOperations } from './operations';

// Match the physical checkout to a completed operation in this workspace, even
// after changing the default directory. A pathname alone conveys no authority.
export function hasWorktreeCreation(
  db: SqliteOperations,
  input: Parameters<Store['hasWorktreeCreation']>[0],
) {
  // This proves a completed prerequisite for an inspection in the same task.
  // Never count Shell checkouts as managed creations (including for removal).
  if ('shellInspection' in input) {
    const { rootWorkCommandId, repositoryRevision } = input.shellInspection;
    return !!db.row(
      `SELECT 1 FROM execution e JOIN interaction i
         ON i.id=json_extract(e.dispatch_authorization_json,'$.interactionId')
        AND i.origin_store_id=e.origin_store_id AND i.session_id=e.session_id
        AND i.run_id IS e.run_id AND i.execution_id=e.id AND i.attempt=e.attempt
       WHERE e.origin_store_id=? AND e.session_id=? AND e.root_work_command_id=?
         AND e.kind='job' AND e.adapter_id='shell.command' AND e.definition_version='1'
         AND e.state='succeeded' AND e.dispatched=1 AND e.cancel_requested=0
         AND json_extract(e.result_json,'$.details.shellCheckoutRevision')=?
         AND json_extract(e.dispatch_authorization_json,'$.allowed')=1
         AND i.input_digest=json_extract(e.dispatch_authorization_json,'$.inputDigest')
         AND i.policy_revision=json_extract(e.dispatch_authorization_json,'$.revision')
         AND json_extract(e.dispatch_authorization_json,'$.decisionRevision')=CAST(i.accepted_decision_revision AS TEXT)
         AND i.kind='approval' AND i.state='answered'
         AND json_extract(i.request_json,'$.policy.shellWorktreeTarget.action')='create'
         AND json_extract(i.request_json,'$.policy.shellWorktreeTarget.path')=?
         AND json_extract(i.answer_json,'$.decision')='approve'
         AND json_extract(i.answer_json,'$.optionId')='once' LIMIT 1`,
      db.metadata().storeId,
      input.sessionId,
      rootWorkCommandId,
      repositoryRevision,
      input.path,
    );
  }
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
