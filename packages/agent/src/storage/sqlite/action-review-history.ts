import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IssuingRequest } from '../../execution/review-decision';
import {
  privateHistoryText,
  type ReviewFileReceipt,
  type ReviewHistoryItem,
  safeFields,
  textHash,
} from '../../execution/review-history';
import { canonicalJson } from '../../json';
import type { Json } from '../types';
import { selectedSources } from './authorization-check-user-evidence';
import { filter, selected } from './context-ranges';
import { executionBehaviorManifest } from './execution-behavior-manifest';
import { verifyModelBody } from './model-body';
import { matchesCompactModelToolCall, verifyModelOutput } from './model-output';
import type { SqliteOperations } from './operations';
import { hash, type Row } from './operations/contracts';
import { checkpointSources } from './review-checkpoint';

const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
function json(value: Row[string] | undefined): Json {
  if (typeof value === 'string')
    try {
      return JSON.parse(value);
    } catch {
      /* No structured receipt. */
    }
  return null;
}
const proxy = /^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/;

function connection(catalogue: Json, server: string, definition: Row) {
  const list = object(catalogue)?.cached;
  if (!Array.isArray(list)) return;
  const candidates = list.map(object).filter((x) => x?.serverId === server);
  if (candidates.length !== 1) return;
  const entry = candidates[0]!;
  if (
    entry.available === false ||
    !Array.isArray(entry.definitions) ||
    entry.definitions.filter(
      (d) =>
        object(d)?.id === definition.adapter_id &&
        object(d)?.version === definition.definition_version,
    ).length !== 1
  )
    return;
  const id = entry.profileConnectionId ?? entry.connectionExecutionId;
  if (typeof id !== 'string' || !id || !entry.configDigest || entry.generation == null) return;
  return hash([
    server,
    entry.configDigest,
    entry.generation,
    entry.profileConnectionId ?? null,
    entry.connectionExecutionId ?? null,
  ]);
}

// Map native workspace receipts only through their own sealed execution root.
// External paths stay absolute, even when their suffix matches a workspace file.
function filePaths(root: string, path: string) {
  const local = isAbsolute(path) ? relative(root, path) : path;
  if (!local || isAbsolute(local) || local.split(sep).some((part) => part === '..' || part === '.'))
    return { native: path, absolute: path };
  return { native: local.split(sep).join('/'), absolute: join(root, local) };
}

function fileScope(target: Row) {
  if (!['files.write', 'files.edit', 'files.read'].includes(String(target.adapter_id))) return;
  const write = object(json(target.intent_json));
  const root = object(object(json(target.decision_source_json))?.executionRoot);
  if (
    !write ||
    typeof write.path !== 'string' ||
    write.baseRef !== undefined ||
    write.base !== undefined ||
    !root ||
    root.sessionId !== target.session_id ||
    !root.identity ||
    typeof root.effectiveRootUri !== 'string'
  )
    return;
  try {
    const directory = fileURLToPath(root.effectiveRootUri);
    return {
      directory,
      sealed: canonicalJson(root),
      read: target.adapter_id === 'files.read',
      ...filePaths(directory, write.path),
    };
  } catch {
    return;
  }
}

// Only structured scalar identifiers from a single complete object may
// contribute a link. Remote prose and unrelated fields never enter history.
function toolItem(
  db: SqliteOperations,
  row: Row,
  after: number,
  server: string | undefined,
  binding: string | undefined,
  restore = false,
  fileRoot?: string,
): ReviewHistoryItem | undefined {
  const call = object(json(row.call_json));
  const args = object(json(row.intent_json));
  const raw = typeof call?.arguments === 'string' ? object(json(call.arguments)) : undefined;
  if (!args) return;
  const id = String(row.adapter_id);
  const remote = proxy.exec(id)?.[1];
  if (call) {
    if (!raw || canonicalJson(raw) !== canonicalJson(args)) return;
  } else {
    // The same SQL join already proved the selected issuing Model, exact
    // Step/session/run, ordering, registered tool binding, and message.
    // A compact Model has no inline arguments. Verify its actual saved
    // immutable call manifest against this same Tool intent instead.
    // Remote operations retain their original native-call alias requirement.
    if (remote || typeof row.issued_by !== 'string') return;
    const model = db.row(
      `SELECT * FROM execution WHERE id=? AND kind='model' AND state='succeeded'
       AND session_id=? AND run_id=? AND origin_store_id=?`,
      row.issued_by,
      row.session_id!,
      row.run_id!,
      row.origin_store_id!,
    );
    try {
      if (
        !model ||
        !matchesCompactModelToolCall(db, model, {
          id: row.call_id,
          name: row.adapter_id,
          intent: row.intent_json,
        })
      )
        return;
    } catch {
      return;
    }
  }
  const name = object(call?.model)?.name;
  const operation = remote && typeof name === 'string' ? name : id;
  const dispatched = !!row.dispatched;
  const success =
    dispatched && !row.cancel_requested && row.state === 'succeeded' && row.outcome === 'succeeded';
  const status = !dispatched
    ? 'not_sent'
    : success
      ? 'succeeded'
      : row.outcome === 'failed'
        ? 'failed'
        : 'unknown';
  const item: ReviewHistoryItem = {
    kind: 'tool',
    after,
    operation,
    ...(remote ? { service: remote } : {}),
    facts: safeFields(args),
    dispatched,
    status,
  };
  if (
    remote &&
    remote === server &&
    binding &&
    binding === connection(json(row.catalogue), remote, row)
  ) {
    item.origin = {
      execution: String(row.id),
      operation,
      registration: hash([id, String(row.definition_version)]),
      connection: binding,
      query: !!row.query_tag,
    };
  } else if (remote === server && remote && row.query_tag) item.unresolvedQuery = true;
  if (typeof row.content !== 'string' || !success) return item;
  // A search may load an existing catalogue or open its first connection.
  // Only attest the returned definition, never receipt prose or authorization.
  if (server && row.discovery_match) {
    const match = object(json(row.discovery_match));
    const publicName = (name: Json | undefined) =>
      typeof name === 'string' && /^[\w.-]{1,128}$/.test(name) && !privateHistoryText(name)
        ? name
        : null;
    item.service = server;
    item.discovery = {
      name: publicName(match?.modelName),
      remoteName: publicName(match?.remoteName),
    };
  }
  if (remote) {
    const receipt = object(json(row.content.slice(row.content.lastIndexOf('\n') + 1)));
    if (receipt?.isError === true) return { ...item, status: 'failed' };
    if (receipt?.isError !== false || !Array.isArray(receipt.content)) return item;
    const data = object(receipt.structuredContent);
    if (!data || Object.values(data).some((v) => v !== null && typeof v === 'object')) return item;
    // Check the original object before dropping fields. Unknown response
    // shapes and partial pages can describe progress, never uniqueness.
    const result = safeFields(data);
    // An undisclosed status cannot establish object identity. Keep a local
    // equality witness so a user-named literal can be checked without
    // forwarding arbitrary service strings or changing the query proof.
    if (
      restore &&
      !Object.hasOwn(result, 'status') &&
      typeof data.status === 'string' &&
      /^[\p{L}\p{N}._-]{1,64}$/u.test(data.status) &&
      !privateHistoryText(data.status)
    )
      item.statusDigest = textHash(data.status);
    const complete =
      data.complete === true &&
      data.count === 1 &&
      (!('truncated' in data) || data.truncated === false) &&
      Object.keys(data).every((key) => Object.hasOwn(result, key)) &&
      Object.keys(args).every(
        (key) => Object.hasOwn(item.facts, key) || key === 'operation' || key === 'query',
      );
    return {
      ...item,
      result,
      ...(item.origin?.query && !complete ? { unresolvedQuery: true } : {}),
    };
  }
  if (id === 'shell.launch') item.status = 'started';
  const data = object(json(row.content));
  if (!data) return item;
  if (
    server &&
    id === 'mcp.sources.list' &&
    data.source === 'local_mcp_metadata' &&
    Array.isArray(data.items)
  ) {
    // Keep only the public routing pair for the requested service on this page.
    const listed = data.items.map(object).find((source) => source?.id === server);
    if (listed && typeof listed.name === 'string')
      item.result = safeFields({ serverId: server, service: listed.name });
    return item;
  }
  item.result = safeFields(data);
  if (
    id === 'files.read' &&
    data.executionId === row.id &&
    data.runId === row.run_id &&
    typeof data.content === 'string' &&
    typeof data.path === 'string'
  ) {
    const inspection = object(data.observation);
    const baseline = object(data.baseline);
    const selection = object(data.selection);
    if (
      inspection?.kind === 'inspection' &&
      inspection.complete === true &&
      inspection.coverage === 'file' &&
      selection?.fromLine === 1 &&
      selection.nextOffset === null &&
      baseline?.size === Buffer.byteLength(data.content) &&
      baseline.hash === textHash(data.content)
    ) {
      item.contentHash = baseline.hash;
      if (
        restore &&
        data.path === args.path &&
        data.path === item.facts.path &&
        !privateHistoryText(data.path)
      ) {
        const parts: Record<string, string> = {};
        const source = object(json(data.content));
        // Only an unambiguous, complete canonical object has field-level proof.
        if (source && Object.keys(source).length <= 16 && canonicalJson(source) === data.content)
          for (const [key, v] of Object.entries(source))
            if (
              typeof v === 'string' &&
              v &&
              /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(key) &&
              !privateHistoryText(key) &&
              !/key|cookie|credential|token|secret|password|authorization/i.test(key)
            )
              parts[key] = textHash(v);
        item.verifiedFile = { file: data.path, body: baseline.hash, parts };
      }
    }
  }
  if (fileRoot && data.path === item.result.path) {
    const receipt = nativeFileReceipt(row, args, data, fileRoot, item.contentHash);
    if (receipt) item.fileReceipt = receipt;
  }
  return item;
}

// Keep only the metadata of a complete native inspection or publication.
// The source and the copy must each be tied to their own successful call.
function nativeFileReceipt(
  row: Row,
  args: Record<string, Json>,
  data: Record<string, Json>,
  fileRoot: string,
  inspected?: string,
): ReviewFileReceipt | undefined {
  const id = row.adapter_id;
  const paths = typeof args.path === 'string' ? filePaths(fileRoot, args.path) : undefined;
  const baseline = object(data.baseline);
  const content =
    id === 'files.read' && inspected
      ? data.content
      : id === 'files.write'
        ? args.content
        : undefined;
  if (
    !paths ||
    data.executionId !== row.id ||
    data.runId !== row.run_id ||
    data.path !== paths.native ||
    !baseline ||
    typeof content !== 'string' ||
    typeof baseline.device !== 'string' ||
    typeof baseline.inode !== 'string' ||
    baseline.size !== Buffer.byteLength(content) ||
    baseline.hash !== textHash(content)
  )
    return;
  const { hash, size, device, inode } = baseline;
  const change = object(data.fileChange);
  const created =
    id === 'files.write' &&
    row.definition_version === '3' &&
    args.base === undefined &&
    args.baseRef === undefined &&
    change?.before === null &&
    change.path === data.path &&
    canonicalJson(change.after ?? null) === canonicalJson(baseline);
  return {
    path: data.path,
    absolute: paths.absolute,
    hash,
    size,
    device,
    inode,
    ...(created ? { created: true as const } : {}),
  };
}

// A sibling was not in the issuing Model's input. Its committed publication
// can corroborate the frozen read, but must never become a history event.
function precedingCreation(
  db: SqliteOperations,
  target: Row,
  model: Row,
  anchor: Row,
  selection: ReturnType<typeof filter>,
  scope: NonNullable<ReturnType<typeof fileScope>>,
) {
  if (
    target.state !== 'planned' ||
    target.dispatched ||
    target.cancel_requested ||
    target.definition_version !== '5' ||
    object(json(target.decision_source_json))?.kind !== 'model_decision' ||
    !model.dispatched ||
    model.cancel_requested
  )
    return;
  // Look up only this Step and path. Don't select an older creation through
  // a later ambiguous mutation, or use arrival time to infer call order.
  const rows = db.rows(
    `SELECT e.*,m.id AS message_id,m.seq FROM execution e
     JOIN run r ON r.id=e.run_id AND r.session_id=e.session_id AND r.origin_store_id=e.origin_store_id
       AND r.root_work_command_id=e.root_work_command_id AND r.root_work_seq=e.root_work_seq
       AND r.origin_command_id=e.origin_command_id
     JOIN command c ON c.id=e.origin_command_id AND c.session_id=e.session_id
       AND c.origin_store_id=e.origin_store_id AND c.subject_id=? AND c.cancelled=0
     JOIN execution p ON p.id=? AND p.completed_cursor<e.completed_cursor
     JOIN message a ON a.id=? AND json_type(a.source_json,'$.modelStepRollback') IS NULL
       AND json_extract(a.source_json,'$.toolCalls') IS json_extract(p.result_json,'$.toolCalls')
       AND json_extract(a.source_json,'$.modelOutput') IS json_extract(p.result_json,'$.modelOutput')
     JOIN message m ON m.session_id=e.session_id AND m.run_id=e.run_id AND m.role='tool'
       AND m.status='complete' AND m.fork_source_message_id IS NULL AND m.seq>? AND ${selection.sql}
       AND json_type(m.source_json,'$.modelStepRollback') IS NULL
       AND json_extract(m.source_json,'$.sourceIds')=json_array(e.id)
       AND json_extract(m.source_json,'$.toolCallId')=e.call_id
       AND json_extract(m.source_json,'$.content')=json_extract(e.result_json,'$.content')
       AND length(CAST(m.source_json AS BLOB))<=131072
     WHERE e.run_id=? AND e.step_id=? AND e.session_id=? AND e.root_session_id=? AND e.origin_store_id=?
       AND e.root_work_command_id=? AND e.root_work_seq=? AND e.origin_command_id=? AND e.kind='tool'
       AND e.adapter_id IN ('files.write','files.edit') AND json_extract(e.intent_json,'$.path') IN (?,?)
       AND e.completed_cursor<=(SELECT last_change_cursor FROM storage_meta WHERE singleton=1)
       AND e.result_revision>0 AND e.cancel_requested_at IS NULL
       AND length(CAST(e.intent_json AS BLOB))<=65536 LIMIT 2`,
    model.subject_id!,
    model.id!,
    anchor.id!,
    anchor.seq!,
    ...selection.args,
    model.run_id!,
    model.step_id!,
    model.session_id!,
    model.root_session_id!,
    model.origin_store_id!,
    model.root_work_command_id!,
    model.root_work_seq!,
    model.origin_command_id!,
    scope.native,
    scope.absolute,
  );
  if (rows.length !== 1) return;
  const write = rows[0]!;
  const source = object(json(write.decision_source_json));
  const args = object(json(write.intent_json));
  const auth = object(json(write.dispatch_authorization_json));
  const result = object(json(write.result_json));
  const data = typeof result?.content === 'string' && object(json(result.content));
  if (
    write.adapter_id !== 'files.write' ||
    write.definition_version !== '3' ||
    !write.dispatched ||
    write.cancel_requested ||
    write.state !== 'succeeded' ||
    result?.outcome !== 'succeeded' ||
    result.modelContent !== undefined ||
    source?.kind !== 'model_decision' ||
    source.modelExecutionId !== model.id ||
    auth?.authority !== 'host' ||
    auth.allowed !== true ||
    auth.definitionVersion !== write.definition_version ||
    !args ||
    auth.inputDigest !== hash(args) ||
    !data
  )
    return;
  const receipt = nativeFileReceipt(write, args, data, scope.directory);
  if (!receipt?.created || receipt.absolute !== scope.absolute) return;
  const output = object(json(model.result_json));
  const calls = output?.modelOutput ? output.modelToolCalls : output?.toolCalls;
  const bindings = object(json(model.decision_source_json))?.toolBindings;
  if (!Array.isArray(calls) || !Array.isArray(bindings)) return;
  const creation = calls.findIndex((call) => object(call)?.id === write.call_id);
  const read = calls.findIndex((call) => object(call)?.id === target.call_id);
  if (creation < 0 || creation >= read) return;
  for (const tool of [write, target]) {
    const binding = bindings.map(object).filter((b) => b?.id === tool.adapter_id);
    if (
      binding.length !== 1 ||
      binding[0]?.extensionId !== 'builtin.files' ||
      binding[0].version !== tool.definition_version
    )
      return;
    try {
      // Verifies unique original calls and arguments (including compact
      // manifests), the retained execution root and its capability snapshot.
      executionBehaviorManifest(db, tool);
    } catch {
      return;
    }
  }
  return {
    receipt,
    witness: hash([
      ...[
        model.result_revision,
        model.completed_cursor,
        write.completed_cursor,
        write.message_id,
        write.seq,
        write.id,
        write.call_id,
        write.attempt,
        write.result_revision,
        target.call_id,
      ].map(String),
      creation,
      read,
      receipt,
    ]),
  };
}

// The primary context and the supplemental events have different cutoffs.
// Keep the former current, and use only original records visible to the
// issuing model for the latter. A computer action belongs to its script.
export function actionReviewHistory(
  db: SqliteOperations,
  job: Row,
  origins: string[],
  effect?: string,
  reuse = false,
  restore = false,
) {
  const target =
    job.kind === 'job'
      ? db.row(
          `SELECT * FROM execution WHERE id=? AND kind='tool' AND adapter_id='computer.execute'
      AND session_id=? AND origin_store_id=? AND run_id=? AND root_work_command_id=?`,
          job.parent_execution_id!,
          job.session_id!,
          job.origin_store_id!,
          job.run_id!,
          job.root_work_command_id!,
        )
      : job;
  if (!target || !origins.length) return;
  const issuing = selectedSources(db, target);
  if (!issuing) return;
  const { model, sources } = issuing;
  const session = db.row(
    `SELECT s.id,s.context_selection_id FROM session s JOIN run r ON r.session_id=s.id
    AND r.context_selection_id=s.context_selection_id WHERE s.id=? AND r.id=?`,
    model.session_id!,
    model.run_id!,
  );
  if (!session) return;
  const selection = filter(selected(db, session), 'm.seq');
  const anchor = db.row(
    `SELECT m.id,m.seq FROM message m WHERE session_id=? AND run_id=? AND role='assistant'
    AND status='complete' AND fork_source_message_id IS NULL AND ${selection.sql}
    AND json_extract(m.source_json,'$.sourceIds')=json_array(?)`,
    model.session_id!,
    model.run_id!,
    ...selection.args,
    model.id!,
  );
  if (!anchor) return;
  const checkpoints = restore
    ? checkpointSources(
        db,
        model,
        String(session.context_selection_id),
        String(anchor.seq),
        sources,
      )
    : undefined;
  const visible = checkpoints?.all ?? sources;
  // implicitFileBaseline scans the issuing request newest-first. An omitted
  // or partial later receipt must not let an older full read stand in for it.
  const scope = fileScope(target);
  const creation = scope?.read
    ? precedingCreation(db, target, model, anchor, selection, scope)
    : undefined;
  const baselineSource = scope
    ? db.row(
        `SELECT e.id FROM json_each(?) source JOIN execution e ON e.id=source.value
           WHERE e.session_id=? AND e.origin_store_id=? AND e.kind='tool'
             AND e.adapter_id IN ('files.read','files.write','files.edit')
             ${scope.read ? "AND e.run_id=? AND e.root_work_command_id=? AND e.root_work_seq=? AND e.adapter_id='files.write'" : ''}
             AND e.state='succeeded' AND e.dispatched=1 AND json_extract(e.intent_json,'$.path') IN (?,?)
           ORDER BY source.key DESC LIMIT 1`,
        sources,
        target.session_id!,
        target.origin_store_id!,
        ...(scope.read
          ? [target.run_id!, target.root_work_command_id!, target.root_work_seq!]
          : []),
        scope.native,
        scope.absolute,
      )?.id
    : undefined;
  // Only an original instruction from this session can anchor an earlier
  // event. A reused session may also contain an unrelated branch.
  const admitted = JSON.stringify(origins);
  const server = proxy.exec(String(target.adapter_id))?.[1];
  const snapshot = object(object(json(model.decision_source_json))?.capabilitySnapshot);
  const binding = server ? connection(snapshot?.catalogue ?? null, server, target) : undefined;
  // The order of a selected answer is the order of its actual delivery.
  // Only a command already validated by the authority reader has an index.
  const userPositions = db.rows(
    `SELECT m.seq,coalesce(a.id,json_extract(m.source_json,'$.originCommandId'),
     json_extract(m.source_json,'$.sourceIds[0]')) AS origin,json_extract(m.source_json,'$.sourceIds[0]') AS original
     FROM message m LEFT JOIN interaction i ON m.role='tool' AND i.session_id=m.session_id AND i.run_id=m.run_id
       AND i.kind='question' AND i.state='answered' AND i.definition_id='ask_user'
       AND json_extract(m.source_json,'$.sourceIds')=json_array(i.execution_id)
     LEFT JOIN command a ON a.kind='interaction.answer' AND a.origin_store_id=i.origin_store_id
       AND a.session_id=i.presentation_session_id AND a.subject_id=i.subject_id AND a.status='applied'
       AND a.cancelled=0 AND json_extract(a.receipt_json,'$.interactionId')=i.id
       AND json_extract(a.receipt_json,'$.deliveryCommandId') IS NULL
     WHERE m.session_id=? AND m.seq<? AND (m.role='user' OR a.id IS NOT NULL) AND m.status='complete'
     AND m.fork_source_message_id IS NULL AND ${selection.sql} ORDER BY m.seq DESC LIMIT 513`,
    model.session_id!,
    anchor.seq!,
    ...selection.args,
  );
  const indices = new Map(origins.map((id, i) => [id, i + 1]));
  // Page backwards using the indexed message position, never past the
  // issuing Model. An incomplete prefix cannot prove a unique query.
  const rows: Row[] = [];
  let before = anchor.seq!;
  let gap = false;
  let fileGap = false;
  for (let page = 0; page < 4; page++) {
    const chunk = db.rows(
      `SELECT m.id AS message_id,m.seq,m.role,e.id,e.kind,e.run_id,e.origin_command_id,e.origin_store_id,e.session_id,
    e.adapter_id,e.definition_version,e.call_id,e.attempt,e.result_revision,e.state,e.dispatched,e.cancel_requested,p.id AS issued_by,
    CASE WHEN e.adapter_id IN ('files.read','files.write') THEN json_extract(e.decision_source_json,'$.executionRoot') END AS file_root,
    json_extract(e.result_json,'$.outcome') AS outcome,
    json_extract(e.result_json,'$.modelOutput') AS archive,
    json_extract(e.result_json,'$.content') AS content,
    EXISTS (SELECT 1 FROM shell_review seen WHERE seen.execution_id=e.id AND seen.attempt=e.attempt
      AND seen.action_effect=? AND seen.state='approve_once'
      AND seen.binding=json_extract(e.dispatch_authorization_json,'$.actionReviewBinding')) AS same_effect,
    EXISTS (SELECT 1 FROM shell_review prior WHERE prior.execution_id=e.id
      AND prior.action_domain='mcp' AND prior.attempt=e.attempt AND prior.state='approve_once'
      AND prior.context_digest GLOB 'history:query:*'
      AND prior.binding=json_extract(e.dispatch_authorization_json,'$.actionReviewBinding')) AS query_tag,
    CASE WHEN ? IS NOT NULL AND e.adapter_id IN ('mcp.connect','mcp.tools.search') THEN
      (SELECT json_object('modelName',json_extract(hit.value,'$.modelName'),
                          'remoteName',json_extract(hit.value,'$.remoteName'))
        FROM json_each(e.result_json,CASE e.adapter_id WHEN 'mcp.connect'
          THEN '$.details.discovery.items' ELSE '$.details.items' END) hit
        WHERE hit.type='object' AND json_extract(hit.value,'$.serverId')=?
          AND json_extract(hit.value,'$.definitionId')=?
          AND json_extract(hit.value,'$.definitionVersion')=?)
    END AS discovery_match,
    CASE WHEN e.kind='tool' THEN e.intent_json END AS intent_json,
    CASE WHEN e.adapter_id GLOB 'mcp.*' THEN json_extract(p.decision_source_json,'$.capabilitySnapshot.catalogue') END AS catalogue,
    (SELECT value FROM json_each(p.result_json,'$.toolCalls') WHERE json_extract(value,'$.id')=e.call_id
      AND json_extract(value,'$.name')=e.adapter_id) AS call_json
    FROM message m JOIN execution e ON e.id=json_extract(m.source_json,'$.sourceIds[0]')
      AND json_extract(m.source_json,'$.sourceIds')=json_array(e.id)
      AND e.session_id=m.session_id AND e.run_id=m.run_id
    JOIN run r ON r.id=e.run_id AND r.origin_store_id=e.origin_store_id AND r.session_id=e.session_id
      AND r.root_work_command_id=e.root_work_command_id AND r.root_work_seq=e.root_work_seq
      AND r.context_selection_id=?
    JOIN command c ON c.id=e.origin_command_id AND c.id=r.origin_command_id
      AND c.session_id=e.session_id AND c.origin_store_id=e.origin_store_id AND c.subject_id=? AND c.cancelled=0
    LEFT JOIN execution p ON e.kind='tool' AND p.id=json_extract(e.decision_source_json,'$.modelExecutionId')
      AND p.kind='model' AND p.state='succeeded' AND p.session_id=m.session_id AND p.run_id=m.run_id
      AND p.origin_store_id=e.origin_store_id AND p.step_id=e.step_id AND p.origin_command_id=e.origin_command_id
      AND p.completed_cursor<e.completed_cursor AND p.id IN (SELECT value FROM json_each(?))
    WHERE m.session_id=? AND e.root_session_id=? AND e.origin_store_id=? AND e.completed_cursor<?
      AND (e.run_id=? OR r.origin_command_id IN (SELECT value FROM json_each(?)))
      AND m.seq<? AND m.status='complete' AND m.fork_source_message_id IS NULL AND ${selection.sql}
      AND e.id IN (SELECT value FROM json_each(?) WHERE type='text')
      AND length(CAST(m.source_json AS BLOB))<=131072
      AND json_extract(m.source_json,'$.content') IS json_extract(e.result_json,'$.content')
      AND ((m.role='assistant' AND e.kind='model' AND e.state='succeeded' AND e.cancel_requested=0
        ${restore ? "AND json_type(e.decision_source_json,'$.compressionId') IS NULL" : ''}
        AND json_extract(e.decision_source_json,'$.kind')='model_request'
        AND json_extract(e.result_json,'$.finishReason') IN ('stop','tool_calls')
        AND json_extract(m.source_json,'$.modelOutput') IS json_extract(e.result_json,'$.modelOutput'))
      OR (m.role='tool' AND e.kind='tool' AND p.id IS NOT NULL AND e.adapter_id NOT IN ('ask_user','user.ask','interaction.ask_user')
        AND length(CAST(e.intent_json AS BLOB))<=65536 AND json_extract(m.source_json,'$.toolCallId')=e.call_id
        AND json_type(e.result_json,'$.modelContent') IS NULL
        AND EXISTS (SELECT 1 FROM json_each(p.decision_source_json,'$.toolBindings') b
           WHERE json_extract(b.value,'$.id')=e.adapter_id AND json_extract(b.value,'$.version')=e.definition_version
             AND CASE e.adapter_id
               WHEN 'mcp.sources.list' THEN json_extract(b.value,'$.extensionId')='builtin.mcp.sources'
               WHEN 'mcp.tools.search' THEN json_extract(b.value,'$.extensionId')='builtin.mcp.discovery'
               WHEN 'mcp.connect' THEN json_extract(b.value,'$.extensionId')='builtin.mcp'
               WHEN 'files.read' THEN json_extract(b.value,'$.extensionId')='builtin.files'
               WHEN 'files.write' THEN json_extract(b.value,'$.extensionId')='builtin.files'
               ELSE 1 END)))
    ORDER BY m.seq DESC LIMIT 49`,
      effect ?? null,
      server ?? null,
      server ?? null,
      target.adapter_id!,
      target.definition_version!,
      session.context_selection_id!,
      model.subject_id!,
      visible,
      model.session_id!,
      model.root_session_id!,
      model.origin_store_id!,
      model.completed_cursor!,
      model.run_id!,
      admitted,
      before,
      ...selection.args,
      visible,
    );
    rows.push(...chunk.slice(0, 48));
    if (chunk.length <= 48) break;
    if (page === 3) {
      gap = true;
      fileGap = chunk[48]?.run_id === target.run_id;
    }
    before = chunk[47]!.seq!;
  }
  const items: ReviewHistoryItem[] = [];
  const versions: Json[] = [];
  const events: IssuingRequest['events'] = [];
  const issued = new Map<string, { after: number; position: number }>();
  for (const [position, row] of rows.reverse().entries()) {
    const prev = userPositions.find((o) => BigInt(o.seq!) < BigInt(row.seq!));
    if (!prev) {
      gap = true;
      if (row.run_id === target.run_id) fileGap = true;
      continue;
    }
    const after = indices.get(String(prev.origin)) ?? indices.get(String(prev.original));
    if (!after) {
      gap = true;
      if (row.run_id === target.run_id) fileGap = true;
      continue;
    }
    if (row.kind === 'model') issued.set(String(row.id), { after, position });
    let item: ReviewHistoryItem | undefined;
    if (row.kind === 'tool') {
      item = toolItem(
        db,
        row,
        after,
        server,
        binding,
        restore,
        baselineSource &&
          scope &&
          row.run_id === target.run_id &&
          canonicalJson(json(row.file_root)) === scope.sealed
          ? scope.directory
          : undefined,
      );
      if (
        item?.kind === 'tool' &&
        item.fileReceipt &&
        item.fileReceipt.path === scope?.native &&
        row.id !== baselineSource
      )
        delete item.fileReceipt;
      const issuance = issued.get(String(row.issued_by));
      if (!item || !issuance) {
        gap = true;
        if (row.run_id === target.run_id) fileGap = true;
      }
      if (item?.kind === 'tool') {
        if (issuance) item.callPosition = issuance;
        else item.callTimeUnknown = true;
        if (row.same_effect) item.sameEffect = true;
      }
    } else if (row.archive) {
      try {
        const archive = verifyModelOutput(db, json(row.archive), row);
        if (archive.complete && archive.contentBytes !== '0')
          item = { kind: 'assistant', after, text: '', archive };
      } catch {
        item = { kind: 'assistant', after, text: '', partial: true };
      }
    } else if (typeof row.content === 'string' && row.content.length)
      item =
        row.content.length <= 65536
          ? { kind: 'assistant', after, text: row.content }
          : { kind: 'assistant', after, text: '', partial: true };
    if (!item) continue;
    items.push({ ...item, position });
    if (reuse)
      events.push({
        id: String(row.id),
        ...(checkpoints?.recovered.has(String(row.id)) ? { covered: true } : {}),
        ...(row.kind === 'tool'
          ? { call: String(row.call_id), issuer: String(row.issued_by) }
          : {}),
      });
    versions.push(
      [
        row.message_id,
        row.id,
        row.adapter_id,
        row.definition_version,
        row.call_id,
        row.attempt,
        row.result_revision,
        row.seq,
      ].map(String),
    );
  }
  if (gap && items.length) items[0]!.historyGap = true;
  // The copy comparison is run-local. Older missing context still matters
  // to the multi-turn reviewer, but does not invalidate current receipts.
  if (fileGap) for (const item of items) if (item.kind === 'tool') delete item.fileReceipt;
  let decision: IssuingRequest | undefined;
  if (reuse) {
    const input = verifyModelBody(db, json(model.intent_json), model);
    const result = object(json(model.result_json));
    const summaryRows = db.rows(
      `SELECT id FROM context_snapshot WHERE session_id=? AND selection_id=?
      AND json_extract(request_json,'$.compression.adopted')=1
      AND json_extract(request_json,'$.originSessionId')=session_id
      AND json_extract(request_json,'$.originStoreId')=?
      AND json_extract(request_json,'$.publishedSeq')=CAST(seq AS TEXT)
      AND kind='compression' AND id IN (SELECT value FROM json_each(?) WHERE type='text')
      AND NOT EXISTS (SELECT 1 FROM run r JOIN message m ON m.session_id=r.session_id AND m.run_id=r.id
        WHERE r.session_id=context_snapshot.session_id AND r.context_selection_id=context_snapshot.selection_id
         AND m.seq<context_snapshot.seq AND r.id<>? AND r.origin_command_id NOT IN (SELECT value FROM json_each(?)))
      AND seq<? ORDER BY seq`,
      model.session_id!,
      session.context_selection_id!,
      model.origin_store_id!,
      sources,
      model.run_id!,
      admitted,
      anchor.seq!,
    );
    const reply: ReviewHistoryItem = { kind: 'assistant', after: origins.length, text: '' };
    if (result?.modelOutput) reply.archive = verifyModelOutput(db, result.modelOutput, model);
    else if (typeof result?.content === 'string' && result.content.length <= 4096)
      reply.text = result.content;
    decision = {
      id: String(model.id),
      model: String(model.adapter_id),
      input,
      sources: JSON.parse(sources),
      events,
      origins,
      summaries: summaryRows.map((r) => String(r.id)),
      ...(checkpoints
        ? { checkpoint: checkpoints.witness, checkpointInputs: checkpoints.inputs }
        : {}),
      ...(reply.archive || reply.text ? { reply } : {}),
    };
  }
  return {
    items,
    decision,
    precedingFileCreation: creation?.receipt,
    witness: hash([
      String(session.context_selection_id),
      String(model.id),
      String(anchor.id),
      String(anchor.seq),
      hash(JSON.parse(sources)),
      binding ?? null,
      gap,
      versions,
      items as unknown as Json,
      ...(creation ? [creation.witness] : []),
      ...(decision ? [decision as unknown as Json] : []),
    ]),
  };
}
