import { browserMarkerDigests } from '../../execution/browser-review-markers';
import { canonicalJson } from '../../json';
import { dispatchScopeLeaves } from '../../permissions/dispatch-scope';
import type { Json } from '../types';
import type { SqliteOperations } from './operations';
import { hash, type Row } from './operations/contracts';

const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
function parse(value: Row[string] | undefined): Json {
  return typeof value === 'string' ? JSON.parse(value) : null;
}
function nativeCapability(row: Row, id: string) {
  const auth = object(parse(row.dispatch_authorization_json));
  if (
    !auth ||
    auth.authority !== 'host' ||
    auth.allowed !== true ||
    auth.inputDigest !== hash(parse(row.intent_json))
  )
    return false;
  for (const scope of dispatchScopeLeaves(
    auth.snapshot as Parameters<typeof dispatchScopeLeaves>[0],
    'browser_review_observation_invalid',
  )) {
    const cap = object(scope.data.capability);
    if (
      scope.namespace === 'builtin.permissions' &&
      cap?.kind === 'tool' &&
      cap.definitionId === id &&
      cap.definitionVersion === '1' &&
      cap.hardAllowed === true &&
      cap.approvalExempt === 'builtin.browser'
    )
      return true;
  }
  return false;
}

/** A script can return arbitrary text. Trust only the current native snapshot
 * receipt, from the same script, page/control generation and root work. */
export function browserReviewObservation(db: SqliteOperations, target: Row) {
  try {
    if (
      target.kind !== 'tool' ||
      target.definition_version !== '1' ||
      !['browser.fill', 'browser.click', 'browser.control'].includes(String(target.adapter_id)) ||
      !target.parent_execution_id
    )
      return;
    const args = object(parse(target.intent_json)),
      operation = object(args?.operation) ?? args;
    if (
      !args ||
      !operation ||
      typeof args.browserId !== 'string' ||
      typeof args.generation !== 'string' ||
      typeof operation.seq !== 'string' ||
      typeof operation.ref !== 'string'
    )
      return;
    // Tools stay dispatching after commitDispatch; markRunning is Job-only.
    const parent = db.row(
      `SELECT * FROM execution WHERE id=? AND kind='tool' AND adapter_id='browser.execute'
       AND definition_version='1' AND state IN ('dispatching','running') AND dispatched=1 AND cancel_requested=0
       AND session_id=? AND origin_store_id=? AND root_work_command_id=? AND root_work_seq=?
       AND root_session_id=? AND owner_generation=? AND run_id IS NOT NULL`,
      target.parent_execution_id,
      target.session_id!,
      target.origin_store_id!,
      target.root_work_command_id!,
      target.root_work_seq!,
      target.root_session_id!,
      target.owner_generation!,
    );
    const model = object(parse(target.decision_source_json))?.modelExecutionId;
    if (
      !parent ||
      typeof model !== 'string' ||
      object(parse(parent.decision_source_json))?.modelExecutionId !== model ||
      !nativeCapability(parent, 'browser.execute')
    )
      return;
    const snapshot = db.row(
      `SELECT * FROM execution WHERE parent_execution_id=? AND kind='tool' AND adapter_id='browser.snapshot'
       AND definition_version='1' AND session_id=? AND origin_store_id=?
       AND root_work_command_id=? AND root_work_seq=? AND root_session_id=? AND owner_generation=?
       AND step_id=? AND json_extract(intent_json,'$.browserId')=? AND json_extract(intent_json,'$.generation')=?
       ORDER BY completed_cursor DESC LIMIT 1`,
      parent.id!,
      target.session_id!,
      target.origin_store_id!,
      target.root_work_command_id!,
      target.root_work_seq!,
      target.root_session_id!,
      target.owner_generation!,
      target.step_id!,
      args.browserId,
      args.generation,
    );
    if (
      !snapshot ||
      snapshot.state !== 'succeeded' ||
      !snapshot.dispatched ||
      snapshot.cancel_requested ||
      object(parse(snapshot.decision_source_json))?.modelExecutionId !== model ||
      !nativeCapability(snapshot, 'browser.snapshot')
    )
      return;
    const result = object(parse(snapshot.result_json)),
      details = object(result?.details);
    if (
      !result ||
      !details ||
      result.outcome !== 'succeeded' ||
      result.content !== canonicalJson(details) ||
      details.state !== 'agent' ||
      details.truncated !== false ||
      details.browserId !== args.browserId ||
      details.generation !== args.generation ||
      details.seq !== operation.seq ||
      typeof details.snapshot !== 'string' ||
      !Array.isArray(details.elements) ||
      details.elements.filter((element) => object(element)?.ref === operation.ref).length !== 1
    )
      return;
    const digests = browserMarkerDigests(details.snapshot);
    if (!digests.length) return;
    return {
      digests,
      witness: hash([String(snapshot.id), String(snapshot.result_revision), result]),
    };
  } catch {
    // Invalid evidence never becomes a statement that the marker was observed.
    return;
  }
}
