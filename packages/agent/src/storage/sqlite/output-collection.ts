import { createHash } from 'node:crypto';
import {
  generatedImageName,
  imageGenerationExtensionId,
  imageGenerationToolId,
} from '../../generated-image';
import { canonicalJson } from '../../json';
import type {
  OutputCollection,
  OutputFileRecord,
  OutputFileSummary,
  OutputFilesPage,
  OutputFilesQuery,
  OutputLibraryPage,
  OutputLibraryQuery,
  OutputScope,
} from '../../output-files';
import { outputCollectionLimits } from '../../output-files';
import { isSessionOutputPath } from '../../tools/session-output-path';
import type { Store } from '../port';
import { AgentError, type Json } from '../types';
import { artifactReferenceInTransaction, assertArtifactSessionScope } from './artifact-operations';
import { actualRoot } from './execution-group-safety';
import { forkSourceProjection } from './fork-readonly-sources';
import { controlRevision } from './host-mutation-operations';
import type { SqliteOperations } from './operations';
import { outputProducerRun, readIndexedOutputHead, readOutputFileIndex } from './output-file-index';
import { getSessionExecutionRoot } from './session-execution-root';

const namespace = 'builtin.files';
const libraryNamespace = 'builtin.output-library';

/** The library reads immutable publications, including versions superseded in the per-session summary. */
export function listOutputLibrary(
  db: SqliteOperations,
  input: OutputLibraryQuery,
): OutputLibraryPage {
  db.identity(input.expectedStoreId);
  const search = (input.search ?? '').trim().toLowerCase();
  const category = input.category ?? 'all';
  const before = input.before ?? ['\uffff', '', ''];
  const rows = db.rows(
    `WITH RECURSIVE readable(id, root_id, workspace_id, title, depth) AS (
      SELECT s.id,s.id,s.workspace_id,s.title,0 FROM session s
      WHERE s.parent_id IS NULL AND s.root_id=s.id AND s.delete_requested=0 AND s.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM command c WHERE c.session_id=s.id AND c.kind='session.create' AND c.subject_id=?)
      UNION ALL
      SELECT child.id,parent.root_id,parent.workspace_id,parent.title,parent.depth+1
      FROM readable parent JOIN session child ON child.parent_id=parent.id
      WHERE parent.depth<32 AND child.root_id=parent.root_id AND child.workspace_id=parent.workspace_id
        AND child.delete_requested=0 AND child.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM command start
          JOIN execution carrier ON carrier.child_session_id=child.id AND carrier.session_id=parent.id
          JOIN command origin ON origin.id=carrier.origin_command_id
          WHERE start.session_id=child.id AND start.kind='child.start' AND start.subject_id=?
            AND carrier.root_session_id=parent.root_id AND origin.subject_id=start.subject_id
            AND start.origin_store_id=carrier.origin_store_id AND origin.origin_store_id=carrier.origin_store_id)
    ), candidates AS (
      SELECT r.scope_id AS session_id,r.key,r.json,s.root_id,s.title,
        COALESCE(json_extract(r.json,'$.publishedAt'),'') AS published_at,
        CAST(json_extract(r.json,'$.name') AS TEXT) AS name,
        lower(COALESCE(json_extract(r.json,'$.mediaType'),json_extract(r.json,'$.snapshot.mediaType'),'')) AS mime
      FROM readable s JOIN extension_record r ON r.scope_id=s.id
      WHERE r.extension_id='builtin.files' AND r.scope_kind='session' AND (
        (r.key>='delivery/' AND r.key<'delivery0' AND r.content_type='builtin.files.delivery' AND r.fork_provenance_json IS NULL)
        OR (r.key>='output-operation/' AND r.key<'output-operation0' AND json_extract(r.json,'$.state')='saved'
          AND NOT EXISTS (
            SELECT 1 FROM execution e JOIN run run ON run.id=e.run_id JOIN command c ON c.id=run.origin_command_id
            JOIN extension_record d ON d.extension_id=r.extension_id AND d.scope_kind=r.scope_kind
              AND d.scope_id=r.scope_id AND d.key GLOB 'delivery/' || printf('%020d', c.seq) || '/' || e.id || '/*'
            WHERE e.id=json_extract(r.json,'$.executionId') AND e.session_id=s.id
          ))
        OR (r.key>='output-inherited/' AND r.key<'output-inherited0' AND r.fork_provenance_json IS NOT NULL))
        AND NOT EXISTS (
          SELECT 1 FROM extension_record hidden
          WHERE hidden.extension_id=? AND hidden.scope_kind='library'
            AND hidden.scope_id=? AND hidden.key=s.id||'/'||r.key
        )
    ), classified AS (
      SELECT *, CASE
        WHEN mime LIKE 'image/%' OR lower(name) LIKE '%.png' OR lower(name) LIKE '%.jpg' OR lower(name) LIKE '%.jpeg'
          OR lower(name) LIKE '%.webp' OR lower(name) LIKE '%.gif' OR lower(name) LIKE '%.svg'
          OR lower(name) LIKE '%.avif' OR lower(name) LIKE '%.bmp' OR lower(name) LIKE '%.tiff'
          OR lower(name) LIKE '%.tif' OR lower(name) LIKE '%.heic' THEN 'images'
        WHEN mime LIKE '%spreadsheet%' OR mime LIKE '%excel%' OR mime='text/csv'
          OR lower(name) LIKE '%.xls' OR lower(name) LIKE '%.xls_' OR lower(name) LIKE '%.ods'
          OR lower(name) LIKE '%.csv' OR lower(name) LIKE '%.tsv' THEN 'spreadsheets'
        WHEN mime LIKE '%presentation%' OR mime LIKE '%powerpoint%' OR lower(name) LIKE '%.ppt'
          OR lower(name) LIKE '%.ppt_' OR lower(name) LIKE '%.odp' THEN 'presentations'
        WHEN mime='application/pdf' OR mime LIKE '%word%' OR mime LIKE '%opendocument.text%' OR mime LIKE 'text/%'
          OR lower(name) LIKE '%.doc' OR lower(name) LIKE '%.doc_' OR lower(name) LIKE '%.pdf'
          OR lower(name) LIKE '%.odt' OR lower(name) LIKE '%.rtf' THEN 'documents'
        ELSE 'other' END AS category
      FROM candidates WHERE (?='' OR instr(lower(name),?)>0 OR instr(lower(title),?)>0)
    )
    SELECT * FROM classified WHERE (?='all' OR category=?) AND (published_at,session_id,key)<(?,?,?)
    ORDER BY published_at DESC,session_id DESC,key DESC LIMIT 51`,
    input.subjectId,
    input.subjectId,
    libraryNamespace,
    input.subjectId,
    search,
    search,
    search,
    category,
    category,
    ...before,
  );
  const items: OutputLibraryPage['items'] = [];
  for (const row of rows.slice(0, 50)) {
    const sessionId = String(row.session_id);
    const key = String(row.key);
    const scoped = { ...input, sessionId };
    const value = JSON.parse(String(row.json));
    const inherited = key.startsWith('output-inherited/');
    const delivery = key.startsWith('delivery/');
    const record: OutputFileRecord | null = delivery
      ? value
      : inherited
        ? legacyInherited(db, scoped, key)
        : legacyOutput(db, scoped, value.executionId);
    if (!record?.sourceRunId) continue;
    items.push({
      storeId: input.expectedStoreId,
      sessionId,
      rootSessionId: String(row.root_id),
      sessionTitle: String(row.title),
      fileId: record.fileId,
      locator: delivery
        ? { kind: 'delivery', key }
        : inherited
          ? { kind: 'legacy-inherited', key }
          : { kind: 'legacy-operation', executionId: record.sourceExecutionId },
      ownerRunId: record.sourceRunId,
      name: record.name,
      mediaType: record.mediaType,
      size: record.size,
      publishedAt: record.publishedAt,
    });
  }
  const last = rows.length > 50 ? rows[49] : undefined;
  return {
    storeId: input.expectedStoreId,
    items,
    ...(last
      ? { next: [String(last.published_at), String(last.session_id), String(last.key)] }
      : {}),
  };
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const json = (value: unknown) => canonicalJson(value as Json);
const seq = (value: string) => {
  if (!/^[0-9]+$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new AgentError('output_source_invalid');
  return BigInt(value).toString().padStart(20, '0');
};
function scope(db: SqliteOperations, input: OutputScope) {
  db.identity(input.expectedStoreId);
  try {
    assertArtifactSessionScope(db, input);
  } catch (error) {
    if (error instanceof AgentError && error.code === 'artifact_scope_denied')
      throw new AgentError('output_scope_denied');
    throw error;
  }
}
function get(db: SqliteOperations, sessionId: string, key: string) {
  return db.row(
    "SELECT * FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
    namespace,
    sessionId,
    key,
  );
}
function outputPathKey(
  db: SqliteOperations,
  input: OutputFilesQuery,
  output: OutputFileRecord,
  inheritedKey?: string,
): Pick<OutputFileSummary, 'pathKey'> {
  if (!input.includePathKey) return {};
  const scope = [input.expectedStoreId, input.sessionId];
  if ((output.collectionId || output.finalMessageId) && output.relativePath) {
    // Keep the established key for a root file across older and newer Jobs.
    const source = output.replyKeys?.[0];
    if (source && source !== hash([...scope, output.relativePath]))
      return { pathKey: hash([...scope, 'workspace-source', source]) };
    return { pathKey: hash([...scope, 'collection', output.relativePath]) };
  }

  const row = get(
    db,
    input.sessionId,
    inheritedKey ?? `output-operation/${output.sourceExecutionId}`,
  );
  if (!row) return {};
  const record = JSON.parse(String(row.json));
  if (
    record.state !== (inheritedKey ? 'inherited' : 'saved') ||
    record.executionId !== output.sourceExecutionId ||
    record.snapshot?.id !== output.reference.id ||
    !isSessionOutputPath(record.path) ||
    record.path.split('/').at(-1) !== output.name
  )
    return {};
  return { pathKey: hash([...scope, 'managed-file', record.path]) };
}
function outputDisplayKeys(
  db: SqliteOperations,
  input: OutputFilesQuery,
  output: OutputFileRecord,
  inheritedKey?: string,
): Pick<OutputFileSummary, 'pathKey' | 'contentHash'> {
  const contentHash = output.reference?.hash;
  return {
    ...outputPathKey(db, input, output, inheritedKey),
    ...(input.includeContentHash && contentHash && /^[a-f0-9]{64}$/.test(contentHash)
      ? { contentHash }
      : {}),
  };
}
function readCollection(
  db: SqliteOperations,
  sessionId: string,
  id: string,
): OutputCollection | null {
  if (!/^collection\/[0-9]{20}\/[A-Za-z0-9_.:-]+$/.test(id))
    throw new AgentError('output_collection_invalid');
  const row = get(db, sessionId, id);
  if (!row) return null;
  if (row.fork_provenance_json) throw new AgentError('output_collection_inherited');
  return { ...JSON.parse(String(row.json)), revision: String(row.revision) };
}
function write(
  db: SqliteOperations,
  sessionId: string,
  key: string,
  type: string,
  value: unknown,
  storeId: string,
) {
  const prior = get(db, sessionId, key);
  const revision = prior ? BigInt(prior.revision!) + 1n : 1n;
  db.run(
    "INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json) VALUES(?,'session',?,?,?,?,1,?,?) ON CONFLICT(extension_id,scope_kind,scope_id,key) DO UPDATE SET revision=excluded.revision,json=excluded.json",
    namespace,
    sessionId,
    key,
    revision,
    type,
    storeId,
    json(value),
  );
  db.event(sessionId, `${namespace}/${key}`, 'extension.record_updated');
  return String(revision);
}
function save(db: SqliteOperations, value: OutputCollection) {
  value.revision = write(
    db,
    value.source.sessionId,
    value.key,
    'builtin.files.collection',
    value,
    value.source.storeId,
  );
  return value;
}
function start(db: SqliteOperations, c: OutputCollection) {
  c.startCommandId = `output-collect-${hash([c.source.storeId, c.id, c.attempt])}`;
  const request = {
    kind: 'extension.invoke',
    extensionId: namespace,
    actionId: 'collect-outputs',
    definitionVersion: '1',
    input: { collectionId: c.id, attempt: c.attempt },
  };
  db.insertCommand(
    {
      expectedStoreId: c.source.storeId,
      commandId: c.startCommandId,
      sessionId: c.source.sessionId,
      subjectId: c.source.subjectId,
    },
    request as Json,
    createHash('sha256').update(json(request)).digest('hex'),
    'accepted',
    { commandId: c.startCommandId },
  );
  db.event(c.source.sessionId, c.startCommandId, 'command.accepted');
}
export function registerOutputCollectionAtTerminal(db: SqliteOperations, executionId: string) {
  const e = db.row('SELECT * FROM execution WHERE id=?', executionId);
  if (e?.kind !== 'job') return;
  if (settleUndispatchedCollector(db, e)) return;
  if (settleFailedOutputAction(db, e)) return;
  // Exact allocation key is attached before process launch, never accepted from stdout.
  const mapping = get(db, String(e.session_id), `allocation/${executionId}`);
  if (!mapping) return;
  const c = readCollection(db, String(e.session_id), JSON.parse(String(mapping.json)).collectionId);
  if (c?.state !== 'allocated') return;
  if (e.origin_store_id !== c.source.storeId) throw new AgentError('output_source_invalid');
  c.source.producerResultRevision = String(e.result_revision);
  if (e.state === 'succeeded') {
    c.state = 'pending';
    start(db, c);
  } else {
    c.state = 'failed';
    c.errorCode = e.state === 'outcome_unknown' ? 'producer_stop_unknown' : 'producer_failed';
    c.retryUntil = null;
  }
  save(db, c);
}
/** Known terminal Action failures never become owner-loss retries. */
function settleFailedOutputAction(
  db: SqliteOperations,
  e: Record<string, string | number | bigint | null>,
): boolean {
  if (
    e.adapter_id !== 'builtin.files/collect-outputs' ||
    !['failed', 'cancelled'].includes(String(e.state))
  )
    return false;
  const collection = outputCollectionActionEffect(db, e);
  if (
    collection?.state === 'pending' &&
    currentCollectorAttempt(collection, e) &&
    collection.collectorExecutionId === null &&
    !db.row(
      "SELECT id FROM execution WHERE parent_execution_id=? AND adapter_id='builtin.files/collect'",
      e.id!,
    )
  ) {
    collection.state = 'failed';
    const result = JSON.parse(String(e.result_json));
    const denied =
      result?.details?.adapterAttempted === false && result.details.code === 'permission_denied';
    collection.errorCode = denied
      ? 'output_collection_permission_denied'
      : e.state === 'cancelled'
        ? 'output_collection_cancelled'
        : 'output_collection_start_failed';
    collection.cleanupAfter = new Date(Date.now() + 7 * 86400000).toISOString();
    collection.retryUntil = denied ? null : collection.cleanupAfter;
    save(db, collection);
  }
  return true;
}

function resolveOutputRecord(
  db: SqliteOperations,
  input: Parameters<Store['resolveOutputFile']>[0],
): OutputFileRecord {
  const t = input.target;
  if (t.locator?.kind === 'legacy-inherited') {
    if (t.storeId !== input.expectedStoreId || t.sessionId !== input.sessionId)
      throw new AgentError('output_target_invalid');
    const legacy = legacyInherited(db, input, t.locator.key);
    if (!legacy || legacy.fileId !== t.fileId) throw new AgentError('output_target_invalid');
    return legacy;
  }
  if (t.locator?.kind === 'legacy-operation') {
    if (t.storeId !== input.expectedStoreId || t.sessionId !== input.sessionId)
      throw new AgentError('output_target_invalid');
    const legacy = legacyOutput(db, input, t.locator.executionId);
    if (!legacy || legacy.fileId !== t.fileId) throw new AgentError('output_target_invalid');
    return legacy;
  }
  if (
    t.storeId !== input.expectedStoreId ||
    t.sessionId !== input.sessionId ||
    t.locator.kind !== 'delivery' ||
    !/^delivery\/[0-9]{20}\/[A-Za-z0-9_.:-]+\/[a-f0-9]{64}$/.test(t.locator.key)
  )
    throw new AgentError('output_target_invalid');
  const row = get(db, input.sessionId, t.locator.key);
  if (!row) throw new AgentError('output_file_not_found');
  const record = JSON.parse(String(row.json)) as OutputFileRecord;
  if (record.fileId !== t.fileId) throw new AgentError('output_target_invalid');
  if (row.fork_provenance_json) {
    const proof = forkSourceProjection(db, {
      ...input,
      extensionId: namespace,
      localKey: t.locator.key,
    });
    if (
      !proof.proof.sources.some(
        (source) =>
          source.executionId === record.sourceExecutionId &&
          source.artifactRefs.some((ref) => json(ref) === json(record.reference)),
      )
    )
      throw new AgentError('output_reference_invalid');
    return record;
  }
  const reference = artifactReferenceInTransaction(db, {
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    refId: record.reference.id,
    scope: record.reference.scope,
  });
  if (!reference || json(reference) !== json(record.reference))
    throw new AgentError('output_reference_invalid');
  return record;
}

// The shell directory can be gone long before a historical message is clicked.
// Derive the link from the collector's own allocation, never from stdout or a basename.
function stagingLinkKey(db: SqliteOperations, input: OutputFilesQuery, record: OutputFileRecord) {
  if (!input.includeStagingKey || !record.collectionId || input.runId !== record.sourceRunId)
    return;
  const row = db.row(
    `SELECT json_extract(json,'$.allocation.outputIdentity.path') AS directory
       FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=?
        AND key=? AND origin_store_id=? AND fork_provenance_json IS NULL
        AND json_extract(json,'$.source.producerExecutionId')=?
        AND json_extract(json,'$.source.runId')=? AND json_extract(json,'$.source.subjectId')=?
        AND json_extract(json,'$.source.sessionId')=scope_id
        AND json_extract(json,'$.source.storeId')=origin_store_id`,
    namespace,
    input.sessionId,
    record.collectionId,
    input.expectedStoreId,
    record.sourceExecutionId,
    record.sourceRunId,
    input.subjectId,
  );
  if (typeof row?.directory !== 'string' || !row.directory) return;
  const folder = row.directory.replaceAll('\\', '/');
  return hash([input.expectedStoreId, input.sessionId, `${folder}/${record.relativePath}`]);
}

function deliverySummary(
  db: SqliteOperations,
  input: OutputFilesQuery,
  key: string,
  record: OutputFileRecord,
): OutputFileSummary {
  const stagingKey = stagingLinkKey(db, input, record);
  return {
    storeId: input.expectedStoreId,
    sessionId: input.sessionId,
    fileId: record.fileId,
    locator: { kind: 'delivery', key },
    ownerRunId: record.sourceRunId,
    name: record.name,
    mediaType: record.mediaType,
    size: record.size,
    publishedAt: record.publishedAt,
    ...(stagingKey ? { stagingKey } : {}),
    ...(input.includeReplyKeys && input.runId === record.sourceRunId && record.replyTargetKeys
      ? { replyTargetKeys: record.replyTargetKeys }
      : {}),
    ...(input.includeReplyKeys && input.runId === record.sourceRunId && record.replyKeys
      ? { replyKeys: record.replyKeys }
      : {}),
    ...outputDisplayKeys(db, input, record),
  };
}

function appendLegacyRunOutputs(
  db: SqliteOperations,
  input: OutputFilesQuery & { runId: string },
  prefix: string,
  after: string,
  limit: number,
  items: OutputFileSummary[],
) {
  const executions = db.rows(
    "SELECT e.id FROM execution e WHERE e.session_id=? AND e.run_id=? AND e.id>? AND e.kind='tool' AND e.state='succeeded' AND e.adapter_id IN('files.write','files.edit') ORDER BY e.id LIMIT 51",
    input.sessionId,
    input.runId,
    after,
  );
  const cursor = (id: string) => `legacy-run/${input.runId}/${id}`;
  let last = after;
  for (const execution of executions.slice(0, 50)) {
    if (items.length >= limit) return cursor(last);
    last = String(execution.id);
    const record = legacyOutput(db, input, last);
    if (
      !record ||
      get(db, input.sessionId, `${prefix}${record.sourceExecutionId}/${record.fileId}`) ||
      items.some((item) => item.fileId === record.fileId)
    )
      continue;
    items.push({
      ...deliverySummary(db, input, '', record),
      locator: { kind: 'legacy-operation', executionId: last },
    });
  }
  if (executions.length > 50) return cursor(last);
  return undefined;
}

/** File metadata in the caller's transaction. Collection controls and bytes use their own routes. */
export function readOpeningOutputPage(
  db: SqliteOperations,
  input: OutputScope & { runId: string; includeReplyKeys?: boolean },
  limit: number,
): Pick<OutputFilesPage, 'items' | 'nextCursor'> | undefined {
  scope(db, input);
  const run = db.row(
    'SELECT c.seq FROM run r JOIN command c ON c.id=r.origin_command_id AND c.session_id=r.session_id AND c.origin_store_id=r.origin_store_id WHERE r.id=? AND r.session_id=? AND c.subject_id=?',
    input.runId,
    input.sessionId,
    input.subjectId,
  );
  if (!run) return;
  const prefix = `delivery/${seq(String(run.seq))}/`;
  const rows = readIndexedOutputHead(db, input.sessionId, prefix, limit + 1);
  if (!rows) return;
  const query = { ...input, includePathKey: true, includeContentHash: true };
  const items: OutputFileSummary[] = [];
  for (const row of rows.slice(0, limit)) {
    const key = String(row.key);
    const { fileId } = JSON.parse(String(row.json)) as OutputFileRecord;
    const record = resolveOutputRecord(db, {
      ...input,
      target: {
        storeId: input.expectedStoreId,
        sessionId: input.sessionId,
        fileId,
        locator: { kind: 'delivery', key },
      },
    });
    if (record.sourceRunId !== input.runId) return;
    items.push(deliverySummary(db, query, key, record));
  }
  let nextCursor = rows.length > limit ? String(rows[limit - 1]!.key) : undefined;
  if (
    !nextCursor &&
    db.row(
      "SELECT 1 FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key>='output-operation/' AND key<'output-operation0' LIMIT 1",
      namespace,
      input.sessionId,
    )
  )
    nextCursor = appendLegacyRunOutputs(db, query, prefix, '', limit, items);
  return { items, ...(nextCursor ? { nextCursor } : {}) };
}

export function outputCollectionOperation(
  db: SqliteOperations,
  method: string,
  raw: unknown,
): unknown {
  // Private Store dispatch has already selected one method; use its combined host-only shape.
  const input = raw as Parameters<Store['allocateOutputCollection']>[0] &
    Parameters<Store['requiredProjectRevision']>[0] &
    Parameters<Store['mutateOutputCollection']>[0] &
    Parameters<Store['queryOutputFiles']>[0] &
    Parameters<Store['resolveOutputFile']>[0] &
    Parameters<Store['retryOutputCollection']>[0] &
    Parameters<Store['getOutputCollectorAuthorization']>[0];
  const work = () => {
    scope(db, input);
    if (method === 'allocateOutputCollection' || method === 'requiredProjectRevision') {
      if (method === 'allocateOutputCollection') db.owner(input.owner, input.sessionId);
      const e = db.row(
        'SELECT e.*,c.subject_id FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE e.id=?',
        input.producerExecutionId,
      );
      if (
        e?.kind !== 'job' ||
        e.adapter_id !== 'shell.command' ||
        e.session_id !== input.sessionId ||
        e.origin_store_id !== input.expectedStoreId ||
        e.subject_id !== input.subjectId ||
        !['dispatching', 'running'].includes(String(e.state))
      )
        throw new AgentError('output_producer_invalid');
      const source = outputProducerRun(db, e);
      if (!source) throw new AgentError('output_source_invalid');
      const { run, toolId } = source;
      if (method === 'requiredProjectRevision') {
        // Only a host observation from a stopped project copy in the same Run
        // can constrain this source. stdout, receipts and file names cannot.
        if (!/^[a-f0-9]{64}$/.test(input.source)) throw new AgentError('output_source_invalid');
        const key = `$.details.projectRevisions."${input.source}"`;
        const prior = db.row(
          `SELECT j.state,json_extract(j.result_json,?) AS revision
             FROM execution t JOIN execution j ON j.parent_execution_id=t.id
            WHERE t.run_id=? AND t.kind='tool' AND t.adapter_id='shell.execute'
              AND t.session_id=? AND t.origin_store_id=?
              AND j.kind='job' AND j.adapter_id='shell.command'
              AND j.session_id=t.session_id AND j.origin_store_id=t.origin_store_id
              AND j.completed_cursor IS NOT NULL AND json_type(j.result_json,?)='text'
            ORDER BY j.completed_cursor DESC LIMIT 1`,
          key,
          run.id!,
          input.sessionId,
          input.expectedStoreId,
          key,
        );
        return prior && prior.state !== 'succeeded' ? String(prior.revision) : null;
      }
      const key = `collection/${seq(String(run.origin_seq))}/${e.id}`;
      const prior = readCollection(db, input.sessionId, key);
      if (prior) {
        if (
          json(prior.allocation.identity) !== json(input.identity) ||
          json(prior.allocation.outputIdentity) !== json(input.outputIdentity)
        )
          throw new AgentError('output_allocation_conflict');
        return prior;
      }
      const c: OutputCollection = {
        id: key,
        key,
        revision: '0',
        source: {
          storeId: input.expectedStoreId,
          sessionId: input.sessionId,
          subjectId: input.subjectId,
          runId: String(run.id),
          runOriginSeq: String(run.origin_seq),
          producerExecutionId: String(e.id),
          producerToolExecutionId: toolId,
          producerResultRevision: null,
        },
        allocation: {
          identity: input.identity,
          outputIdentity: input.outputIdentity,
          outputRelativePath: 'out',
        },
        state: 'allocated',
        attempt: 1,
        dispatchRootWorkSeq: String(e.root_work_seq),
        startCommandId: null,
        collectorExecutionId: null,
        expectedFiles: null,
        publishedCount: 0,
        errorCode: null,
        errors: [],
        retryUntil: null,
      };
      write(
        db,
        input.sessionId,
        `allocation/${e.id}`,
        'builtin.files.allocation',
        { collectionId: key },
        input.expectedStoreId,
      );
      return save(db, c);
    }
    if (method === 'getOutputCollectorAuthorization') {
      const e = db.row('SELECT * FROM execution WHERE id=?', input.executionId);
      if (
        !e ||
        e.session_id !== input.sessionId ||
        e.origin_store_id !== input.expectedStoreId ||
        !['planned', 'dispatching', 'running'].includes(String(e.state)) ||
        e.cancel_requested
      )
        return null;
      const c = outputCollectorEffect(db, e);
      if (
        !c ||
        c.source.subjectId !== input.subjectId ||
        !currentCollectorAttempt(c, e) ||
        json(input.input) !== json(JSON.parse(String(e.intent_json)))
      )
        return null;
      return {
        revision: hash([
          c.source,
          c.id,
          c.revision,
          c.attempt,
          c.startCommandId,
          e.id,
          e.origin_command_id,
          e.parent_execution_id,
          e.intent_json,
          e.decision_source_json,
          e.root_work_command_id,
          String(e.root_work_seq),
        ]),
      };
    }
    if (method === 'getOutputCollection')
      return readCollection(db, input.sessionId, input.collectionId);
    if (method === 'retryOutputCollection') {
      const c = readCollection(db, input.sessionId, input.collectionId);
      if (!c || c.revision !== input.expectedRevision)
        throw new AgentError('record_revision_conflict');
      if (c.state !== 'failed' || !c.retryUntil || Date.parse(c.retryUntil) < Date.now())
        throw new AgentError('output_retry_unavailable');
      if (c.collectorExecutionId) {
        const prior = db.row('SELECT state FROM execution WHERE id=?', c.collectorExecutionId);
        if (prior && !['failed', 'succeeded', 'cancelled'].includes(String(prior.state)))
          throw new AgentError('output_collector_unsettled');
      }
      // This explicit scoped retry creates new collection work after any prior
      // Stop. Cold automatic recovery never advances this root boundary.
      const { root } = actualRoot(db, input.sessionId);
      db.allocateSessionSequence(String(root.id));
      c.dispatchRootWorkSeq = String(
        db.row('SELECT next_seq FROM session WHERE id=?', root.id!)!.next_seq,
      );
      c.attempt++;
      c.state = 'pending';
      c.collectorExecutionId = null;
      c.errorCode = null;
      c.errors = [];
      delete c.cleanupAfter;
      start(db, c);
      return save(db, c);
    }
    if (method === 'mutateOutputCollection') {
      db.owner(input.owner, input.sessionId);
      const m = input.mutation;
      const c = readCollection(db, input.sessionId, m.collectionId);
      if (!c || c.source.storeId !== input.expectedStoreId)
        throw new AgentError('output_collection_invalid');
      const e = db.row('SELECT * FROM execution WHERE id=?', input.collectorExecutionId);
      const command = e && db.row('SELECT * FROM command WHERE id=?', e.origin_command_id!);
      const parent = e?.parent_execution_id
        ? db.row('SELECT * FROM execution WHERE id=?', e.parent_execution_id)
        : null;
      const root = parent
        ? db.row('SELECT * FROM command WHERE id=?', parent.origin_command_id!)
        : null;
      const request = root && JSON.parse(String(root.request_json));
      if (
        e?.kind !== 'job' ||
        e.adapter_id !== 'builtin.files/collect' ||
        e.session_id !== input.sessionId ||
        e.origin_store_id !== input.expectedStoreId ||
        !['dispatching', 'running'].includes(String(e.state)) ||
        !command ||
        command.operation_key !== `collect/${c.id}/${c.attempt}` ||
        root?.id !== c.startCommandId ||
        request?.extensionId !== namespace ||
        request?.actionId !== 'collect-outputs' ||
        request?.input?.collectionId !== c.id ||
        request?.input?.attempt !== c.attempt
      )
        throw new AgentError('output_collector_invalid');
      if (m.kind === 'bind') {
        if (
          c.state !== 'pending' ||
          m.attempt !== c.attempt ||
          (c.collectorExecutionId && c.collectorExecutionId !== e.id)
        )
          throw new AgentError('output_collector_conflict');
        c.collectorExecutionId = String(e.id);
        return save(db, c);
      }
      if (c.collectorExecutionId !== e.id || c.state !== 'pending')
        throw new AgentError('output_collector_conflict');
      if ('expectedRevision' in m && m.expectedRevision !== c.revision)
        throw new AgentError('record_revision_conflict');
      if (m.kind === 'freeze') {
        if (c.expectedFiles !== null) {
          if (json(c.expectedFiles) !== json(m.entries))
            throw new AgentError('output_set_conflict');
          return c;
        }
        const seen = new Set<string>();
        let total = 0n;
        if (m.entries.length > outputCollectionLimits.files)
          throw new AgentError('output_file_limit');
        for (const entry of m.entries) {
          const p = entry.relativePath;
          if (
            typeof p !== 'string' ||
            !p ||
            p.includes('\\') ||
            p.startsWith('/') ||
            p.split('/').some((s: string) => !s || s === '.' || s === '..') ||
            p.split('/').length > outputCollectionLimits.depth ||
            seen.has(p)
          )
            throw new AgentError('output_path_invalid');
          seen.add(p);
          const size = BigInt(entry.sourceIdentity.size);
          if (size < 0n || size > BigInt(outputCollectionLimits.fileBytes))
            throw new AgentError('output_size_limit');
          total += size;
        }
        if (total > BigInt(outputCollectionLimits.batchBytes))
          throw new AgentError('output_batch_limit');
        c.expectedFiles = m.entries;
        return save(db, c);
      }
      if (m.kind === 'commit') {
        if (
          c.expectedFiles?.find((entry) => entry.relativePath === m.relativePath)?.sourceIdentity
            .size !== m.reference.size
        )
          throw new AgentError('output_size_conflict');
        if (!c.expectedFiles?.some((f) => f.relativePath === m.relativePath))
          throw new AgentError('output_file_unexpected');
        const fileId = hash([c.source.storeId, c.source.sessionId, c.id, m.relativePath]);
        const reference = artifactReferenceInTransaction(db, {
          expectedStoreId: input.expectedStoreId,
          sessionId: input.sessionId,
          subjectId: input.subjectId,
          refId: `output-file-${fileId}`,
          scope: { kind: 'session', id: input.sessionId },
        });
        if (!reference || json(reference) !== json(m.reference))
          throw new AgentError('output_reference_invalid');
        const key = `delivery/${seq(c.source.runOriginSeq)}/${c.source.producerExecutionId}/${fileId}`;
        const prior = get(db, input.sessionId, key);
        if (prior) {
          if (json(JSON.parse(String(prior.json)).reference) !== json(reference))
            throw new AgentError('output_file_conflict');
          return c;
        }
        const ref = m.reference;
        const replyKeys =
          c.expectedFiles.length === 1 && !m.relativePath.includes('/')
            ? documentReplyKeys(db, c, m.relativePath)
            : undefined;
        const record: OutputFileRecord = {
          fileId,
          ...(replyKeys ? { replyKeys } : {}),
          collectionId: c.id,
          sourceRunId: c.source.runId,
          sourceExecutionId: c.source.producerExecutionId,
          name: m.relativePath.split('/').at(-1)!,
          relativePath: m.relativePath,
          mediaType: ref.mediaType,
          size: ref.size,
          reference: ref,
          publishedAt: new Date().toISOString(),
        };
        write(db, input.sessionId, key, 'builtin.files.delivery', record, input.expectedStoreId);
        c.publishedCount++;
        return save(db, c);
      }
      if (m.kind === 'settle') {
        c.errors = m.errors;
        c.state =
          c.expectedFiles !== null &&
          c.publishedCount === c.expectedFiles.length &&
          m.errors.length === 0
            ? 'ready'
            : 'failed';
        c.errorCode =
          c.state === 'failed' ? (m.errors[0]?.code ?? 'output_collection_incomplete') : null;
        c.retryUntil =
          c.state === 'failed' ? new Date(Date.now() + 7 * 86400000).toISOString() : null;
        return save(db, c);
      }
    }
    if (method === 'removeOutputLibraryFile') {
      const { root } = actualRoot(db, input.sessionId);
      scope(db, { ...input, sessionId: String(root.id) });
      resolveOutputRecord(db, input);
      const { locator } = input.target;
      const recordKey =
        locator.kind === 'legacy-operation'
          ? `output-operation/${locator.executionId}`
          : locator.key;
      const key = `${input.sessionId}/${recordKey}`;
      if (
        !db.row(
          "SELECT 1 FROM extension_record WHERE extension_id=? AND scope_kind='library' AND scope_id=? AND key=?",
          libraryNamespace,
          input.subjectId,
          key,
        )
      ) {
        db.run(
          `INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json)
           VALUES(?,'library',?,?,1,'builtin.output-library.hidden',1,?,'{}')`,
          libraryNamespace,
          input.subjectId,
          key,
          input.expectedStoreId,
        );
        db.event(
          input.sessionId,
          `${libraryNamespace}/${input.target.fileId}`,
          'extension.record_updated',
        );
      }
      return input.target;
    }
    if (method === 'resolveOutputFile') return resolveOutputRecord(db, input);
    if (method === 'queryOutputFiles') {
      let suffix = '';
      if (input.runId) {
        const run = db.row(
          'SELECT r.*,c.seq AS origin_seq FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.id=? AND r.session_id=?',
          input.runId,
          input.sessionId,
        );
        if (!run) throw new AgentError('output_run_invalid');
        suffix = `${seq(String(run.origin_seq))}/`;
      }
      const prefix = `delivery/${suffix}`;
      const limit = input.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw new AgentError('output_page_invalid');
      const runLegacyPrefix = `legacy-run/${input.runId}/`;
      const legacyRunPage = !!input.beforeKey?.startsWith('legacy-run/');
      if (
        legacyRunPage &&
        (!input.runId ||
          !input.beforeKey!.startsWith(runLegacyPrefix) ||
          !/^[A-Za-z0-9_.:-]*$/.test(input.beforeKey!.slice(runLegacyPrefix.length)))
      )
        throw new AgentError('output_cursor_invalid');
      const legacyPage = !!input.beforeKey?.startsWith('legacy/');
      if (input.generatedImagesOnly && (legacyPage || legacyRunPage || input.collectionBeforeKey))
        throw new AgentError('output_cursor_invalid');
      if (
        legacyPage &&
        (input.runId ||
          !/^legacy\/(?:output(?:-inherited)?\/[a-f0-9]{64})?$/.test(input.beforeKey!))
      )
        throw new AgentError('output_cursor_invalid');
      if (input.beforeKey && !legacyPage && !legacyRunPage && !input.beforeKey.startsWith(prefix))
        throw new AgentError('output_cursor_invalid');
      if (
        input.beforeKey &&
        !legacyPage &&
        !legacyRunPage &&
        !get(db, input.sessionId, input.beforeKey)
      )
        throw new AgentError('output_cursor_invalid');
      // Only after the owning turn ends, collapse a proven serial successor. A later plan alone is not a version:
      // overlapping producers remain independent, and collector completion order is irrelevant.
      // Filter before pagination; immutable delivery targets still resolve their original bytes.
      const rows =
        legacyPage || legacyRunPage
          ? []
          : readOutputFileIndex(
              db,
              input.sessionId,
              prefix,
              input.beforeKey,
              limit + 1,
              input.generatedImagesOnly,
            );
      const items = rows
        .slice(0, limit)
        .map((row) => deliverySummary(db, input, String(row.key), JSON.parse(String(row.json))));
      let nextCursor = rows.length > limit ? String(rows[limit - 1]!.key) : undefined;
      if (input.generatedImagesOnly) {
        return {
          scope: { storeId: input.expectedStoreId, sessionId: input.sessionId },
          revision: db.metadata().lastChangeCursor,
          items,
          collections: [],
          ...(nextCursor ? { nextCursor } : {}),
        } satisfies OutputFilesPage;
      }
      if (input.runId && !nextCursor) {
        const after = legacyRunPage ? input.beforeKey!.slice(runLegacyPrefix.length) : '';
        nextCursor = appendLegacyRunOutputs(
          db,
          { ...input, runId: input.runId },
          prefix,
          after,
          limit,
          items,
        );
      }
      if (!input.runId && !nextCursor) {
        const after = legacyPage ? input.beforeKey!.slice('legacy/'.length) : '';
        const heads = db.rows(
          "SELECT key,json FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key>? AND ((key>='output/' AND key<'output0') OR (key>='output-inherited/' AND key<'output-inherited0')) ORDER BY key LIMIT 51",
          namespace,
          input.sessionId,
          after,
        );
        let last = after;
        for (const row of heads.slice(0, 50)) {
          if (items.length >= limit) {
            nextCursor = `legacy/${last}`;
            break;
          }
          last = String(row.key);
          const inherited = String(row.key).startsWith('output-inherited/');
          const v = JSON.parse(String(row.json));
          const r = inherited
            ? legacyInherited(db, input, String(row.key))
            : legacyOutput(db, input, v.executionId);
          if (!r || items.some((item) => item.fileId === r.fileId)) continue;
          if (!inherited) {
            const run = db.row(
              'SELECT c.seq FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.id=?',
              r.sourceRunId,
            );
            if (
              run &&
              get(
                db,
                input.sessionId,
                `delivery/${seq(String(run.seq))}/${r.sourceExecutionId}/${r.fileId}`,
              )
            )
              continue;
          }
          (items as OutputFileSummary[]).push({
            storeId: input.expectedStoreId,
            sessionId: input.sessionId,
            fileId: r.fileId,
            locator: inherited
              ? { kind: 'legacy-inherited', key: String(row.key) }
              : { kind: 'legacy-operation', executionId: r.sourceExecutionId },
            ...outputDisplayKeys(db, input, r, inherited ? String(row.key) : undefined),
            ownerRunId: r.sourceRunId,
            name: r.name,
            mediaType: r.mediaType,
            size: r.size,
            publishedAt: r.publishedAt,
          });
        }
        if (!nextCursor && heads.length > 50) nextCursor = `legacy/${last}`;
      }
      const cp = `collection/${suffix}`;
      if (
        input.collectionBeforeKey &&
        (!input.collectionBeforeKey.startsWith(cp) ||
          !get(db, input.sessionId, input.collectionBeforeKey))
      )
        throw new AgentError('output_cursor_invalid');
      const collectionRows = db.rows(
        "SELECT key,json,revision FROM extension_record WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key>=? AND key<? AND key<? AND json_extract(json,'$.state')<>'allocated' AND (json_extract(json,'$.errorCode') IS NOT NULL OR json_array_length(json_extract(json,'$.expectedFiles'))>0) ORDER BY key DESC LIMIT 51",
        namespace,
        input.sessionId,
        cp,
        `${cp}\uffff`,
        input.collectionBeforeKey ?? `${cp}\uffff`,
      );
      const collections = collectionRows.slice(0, 50).flatMap((row) => {
        const c = JSON.parse(String(row.json)) as OutputCollection;
        return c.state === 'allocated' || (!c.errorCode && !c.expectedFiles?.length)
          ? []
          : [
              {
                collectionId: c.id,
                revision: String(row.revision),
                ownerRunId: c.source.runId,
                state: c.state,
                expectedCount: c.expectedFiles?.length ?? null,
                publishedCount: c.publishedCount,
                ...(c.errorCode
                  ? {
                      errorCode:
                        c.retryUntil && Date.parse(c.retryUntil) <= Date.now()
                          ? 'output_staging_expired'
                          : c.errorCode,
                    }
                  : {}),
                ...(c.retryUntil ? { retryUntil: c.retryUntil } : {}),
              },
            ];
      });
      return {
        scope: { storeId: input.expectedStoreId, sessionId: input.sessionId },
        revision: db.metadata().lastChangeCursor,
        items,
        collections,
        ...(nextCursor ? { nextCursor } : {}),
        ...(collectionRows.length > 50
          ? { nextCollectionCursor: String(collectionRows[49]!.key) }
          : {}),
      } satisfies OutputFilesPage;
    }
    throw new AgentError('output_operation_invalid');
  };
  if (
    [
      'queryOutputFiles',
      'resolveOutputFile',
      'getOutputCollection',
      'requiredProjectRevision',
      'getOutputCollectorAuthorization',
    ].includes(method)
  ) {
    db.db.run('BEGIN');
    try {
      const result = work();
      db.db.run('COMMIT');
      return result;
    } catch (error) {
      return db.rollback(error);
    }
  }
  return db.tx(work);
}

function documentReplyKeys(db: SqliteOperations, collection: OutputCollection, name: string) {
  const source = collection.source;
  const row = db.row(
    `SELECT json_extract(reference_json,'$.documentOrigin') AS origin
       FROM execution WHERE id=? AND session_id=? AND origin_store_id=?
       AND kind='job' AND adapter_id='shell.command' AND state='succeeded' AND result_revision=?
       AND json_type(reference_json,'$.documentOrigin')='object'`,
    source.producerExecutionId,
    source.sessionId,
    source.storeId,
    source.producerResultRevision,
  );
  if (!row?.origin) return;
  const origin = JSON.parse(String(row.origin));
  if (
    typeof origin?.path !== 'string' ||
    origin.path.split(/[/\\]/).at(-1) !== name ||
    !Array.isArray(origin.replyKeys) ||
    origin.replyKeys.length !== 2 ||
    !origin.replyKeys.every((key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))
  )
    return;
  return origin.replyKeys as string[];
}

/** Full original command/operation/allocation proof, not a Job-name exemption. */
export function outputCollectorEffect(
  db: SqliteOperations,
  e: Record<string, string | number | bigint | null>,
): OutputCollection | null {
  if (
    e.kind !== 'job' ||
    e.adapter_id !== 'builtin.files/collect' ||
    e.definition_version !== '1' ||
    e.run_id !== null ||
    e.cancel_with_parent ||
    e.child_session_id !== null ||
    e.requirements_json !== '[]'
  )
    return null;
  const operation = db.row('SELECT * FROM command WHERE id=?', e.origin_command_id!);
  const action = e.parent_execution_id
    ? db.row('SELECT * FROM execution WHERE id=?', e.parent_execution_id)
    : null;
  const command = action
    ? db.row('SELECT * FROM command WHERE id=?', action.origin_command_id!)
    : null;
  if (
    !operation ||
    !action ||
    !command ||
    action.adapter_id !== 'builtin.files/collect-outputs' ||
    action.kind !== 'job' ||
    action.definition_version !== '1' ||
    action.parent_execution_id !== null ||
    !outputCollectionActionEffect(db, action) ||
    command.kind !== 'extension.invoke' ||
    operation.kind !== 'operation.job' ||
    operation.extension_id !== namespace ||
    operation.scope_id !== e.session_id ||
    operation.scope_kind !== 'session' ||
    operation.status !== 'applied'
  )
    return null;
  const request = JSON.parse(String(command.request_json));
  if (
    request.extensionId !== namespace ||
    request.actionId !== 'collect-outputs' ||
    request.definitionVersion !== '1' ||
    typeof request.input?.collectionId !== 'string' ||
    !Number.isSafeInteger(request.input.attempt) ||
    request.input.attempt < 1
  )
    return null;
  let c: OutputCollection | null;
  try {
    c = readCollection(db, String(e.session_id), request.input.collectionId);
  } catch {
    return null;
  }
  if (!c) return null;
  const operationRequest = JSON.parse(String(operation.request_json));
  if (
    json(JSON.parse(String(e.intent_json))) !== json(request.input) ||
    json(JSON.parse(String(e.decision_source_json))) !==
      json(JSON.parse(String(action.decision_source_json))) ||
    json(operationRequest) !==
      json({
        kind: 'operation.job',
        extensionId: namespace,
        operationKey: `collect/${c.id}/${request.input.attempt}`,
        parentExecutionId: action.id,
        cancellation: 'detached',
        definitionId: 'builtin.files/collect',
        definitionVersion: '1',
        input: request.input,
      })
  )
    return null;
  if (
    command.id !== `output-collect-${hash([c.source.storeId, c.id, request.input.attempt])}` ||
    operation.operation_key !== `collect/${c.id}/${request.input.attempt}` ||
    [e, action, operation, command].some(
      (row) => row.origin_store_id !== c!.source.storeId || row.session_id !== c!.source.sessionId,
    ) ||
    operation.subject_id !== c.source.subjectId ||
    command.subject_id !== c.source.subjectId ||
    e.root_work_command_id !== command.id ||
    e.root_work_seq !== command.seq ||
    action.root_work_command_id !== command.id ||
    operation.root_work_command_id !== command.id ||
    action.root_work_seq !== command.seq ||
    operation.root_work_seq !== command.seq
  )
    return null;
  const producer = db.row('SELECT * FROM execution WHERE id=?', c.source.producerExecutionId);
  const allocation = get(db, c.source.sessionId, `allocation/${c.source.producerExecutionId}`);
  if (
    producer?.state !== 'succeeded' ||
    String(producer.result_revision) !== c.source.producerResultRevision ||
    producer.origin_store_id !== c.source.storeId ||
    producer.session_id !== c.source.sessionId ||
    !allocation ||
    JSON.parse(String(allocation.json)).collectionId !== c.id
  )
    return null;
  if (
    JSON.parse(String(operation.receipt_json)).executionId !== e.id ||
    JSON.parse(String(command.receipt_json)).executionId !== action.id
  )
    return null;
  return c;
}
/** Historical proofs remain valid, but only the current attempt may authorize or settle. */
function currentCollectorAttempt(
  c: OutputCollection,
  e: Record<string, string | number | bigint | null>,
) {
  const input = JSON.parse(String(e.intent_json));
  return (
    c.state === 'pending' &&
    c.attempt === input.attempt &&
    c.id === input.collectionId &&
    c.startCommandId === e.root_work_command_id &&
    (c.collectorExecutionId === null || c.collectorExecutionId === e.id)
  );
}
/** Known zero-adapter failures only: preserve the denial and never schedule replacement work. */
function settleUndispatchedCollector(
  db: SqliteOperations,
  e: Record<string, string | number | bigint | null>,
): boolean {
  if (!['failed', 'cancelled'].includes(String(e.state)) || e.dispatched !== 0n) return false;
  const result = JSON.parse(String(e.result_json));
  if (result?.details?.adapterAttempted !== false) return false;
  const c = outputCollectorEffect(db, e);
  if (!c || !currentCollectorAttempt(c, e)) return false;
  c.collectorExecutionId = String(e.id);
  c.state = 'failed';
  c.errorCode =
    result.details.code === 'permission_denied'
      ? 'output_collection_permission_denied'
      : e.state === 'cancelled'
        ? 'output_collection_cancelled'
        : 'output_collection_start_failed';
  c.errors = [{ code: c.errorCode }];
  // A policy refusal is not a retryable I/O failure. Neither the UI nor the Store
  // may offer a normal retry that repeats this rejected invocation.
  c.cleanupAfter = new Date(Date.now() + 7 * 86400000).toISOString();
  c.retryUntil = result.details.code === 'permission_denied' ? null : c.cleanupAfter;
  save(db, c);
  return true;
}
/** Only invoked after the physical owner lock excludes the former process. */
export function recoverOutputCollections(db: SqliteOperations, rootId: string): void {
  let after = '';
  for (;;) {
    const rows = db.rows(
      "SELECT e.* FROM execution e WHERE e.root_session_id=? AND e.id>? AND e.adapter_id='builtin.files/collect' AND e.state IN('planned','dispatching','running','outcome_unknown','failed','cancelled') ORDER BY e.id LIMIT 50",
      rootId,
      after,
    );
    if (!rows.length) break;
    for (const e of rows) {
      if (['failed', 'cancelled'].includes(String(e.state))) {
        settleUndispatchedCollector(db, e);
        continue;
      }
      const c = outputCollectorEffect(db, e);
      if (!c) continue;
      if (c.collectorExecutionId !== e.id && c.collectorExecutionId !== null) continue;
      // Host-only collector has no external process. Its former owner cannot still publish.
      const cancelled =
        !!e.cancel_requested ||
        !!db.row('SELECT cancelled FROM command WHERE id=?', e.origin_command_id!)?.cancelled;
      db.run(
        "UPDATE execution SET state='cancelled',result_json=?,result_revision=result_revision+1 WHERE id=?",
        json({ outcome: 'cancelled', content: 'output_collector_owner_lost' }),
        e.id!,
      );
      db.event(String(e.session_id), String(e.id), 'execution.completed');
      if (c.state === 'pending') {
        if (cancelled) {
          c.state = 'failed';
          c.errorCode = 'output_collection_cancelled';
          c.retryUntil = new Date(Date.now() + 7 * 86400000).toISOString();
        } else {
          c.attempt++;
          c.collectorExecutionId = null;
          start(db, c);
        }
        save(db, c);
      }
    }
    after = String(rows.at(-1)!.id);
    if (rows.length < 50) break;
  }
  let afterKey = '';
  for (;;) {
    const rows = db.rows(
      "SELECT r.key,r.scope_id,r.json FROM extension_record r JOIN session s ON s.id=r.scope_id WHERE r.extension_id='builtin.files' AND r.scope_kind='session' AND r.content_type='builtin.files.collection' AND r.fork_provenance_json IS NULL AND s.root_id=? AND r.key>? ORDER BY r.key LIMIT 50",
      rootId,
      afterKey,
    );
    for (const row of rows) {
      const c = readCollection(db, String(row.scope_id), String(row.key))!;
      const producer = db.row('SELECT * FROM execution WHERE id=?', c.source.producerExecutionId);
      if (
        c.state === 'allocated' &&
        producer &&
        ['failed', 'cancelled'].includes(String(producer.state))
      ) {
        c.state = 'failed';
        c.errorCode = 'producer_failed';
        save(db, c);
        continue;
      }
      if (
        c.state !== 'pending' ||
        c.collectorExecutionId !== null ||
        !producer ||
        producer.state !== 'succeeded' ||
        String(producer.result_revision) !== c.source.producerResultRevision ||
        producer.session_id !== c.source.sessionId ||
        producer.origin_store_id !== c.source.storeId
      )
        continue;
      const command = db.row('SELECT * FROM command WHERE id=?', c.startCommandId!);
      if (
        !command ||
        command.id !== `output-collect-${hash([c.source.storeId, c.id, c.attempt])}` ||
        command.session_id !== c.source.sessionId ||
        command.subject_id !== c.source.subjectId ||
        command.origin_store_id !== c.source.storeId
      )
        continue;
      if (command.cancelled || command.status === 'rejected') {
        c.state = 'failed';
        c.errorCode = 'output_collection_cancelled';
        c.retryUntil = new Date(Date.now() + 7 * 86400000).toISOString();
        save(db, c);
        continue;
      }
      if (command.status === 'accepted') continue;
      const request = JSON.parse(String(command.request_json));
      if (
        request.extensionId !== namespace ||
        request.actionId !== 'collect-outputs' ||
        request.input?.collectionId !== c.id ||
        request.input?.attempt !== c.attempt
      )
        continue;
      const receipt = JSON.parse(String(command.receipt_json));
      const action = receipt.executionId
        ? db.row('SELECT * FROM execution WHERE id=?', receipt.executionId)
        : null;
      if (
        !action ||
        action.origin_command_id !== command.id ||
        action.adapter_id !== 'builtin.files/collect-outputs' ||
        action.parent_execution_id !== null ||
        action.origin_store_id !== c.source.storeId ||
        action.session_id !== c.source.sessionId ||
        !['planned', 'dispatching', 'running', 'outcome_unknown', 'failed', 'cancelled'].includes(
          String(action.state),
        )
      )
        continue;
      if (settleFailedOutputAction(db, action)) continue;
      db.run(
        "UPDATE execution SET state='cancelled',result_json=?,result_revision=result_revision+1 WHERE id=?",
        json({ outcome: 'cancelled', content: 'output_action_owner_lost' }),
        action.id!,
      );
      if (
        action.cancel_requested ||
        command.cancelled ||
        ['failed', 'cancelled'].includes(String(action.state))
      ) {
        c.state = 'failed';
        c.errorCode = 'output_collection_cancelled';
        c.retryUntil = new Date(Date.now() + 7 * 86400000).toISOString();
      } else {
        c.attempt++;
        start(db, c);
      }
      save(db, c);
    }
    if (rows.length < 50) break;
    afterKey = String(rows.at(-1)!.key);
  }
}

/** Admit only a published Shell delivery's original session ref to the existing Fork proof. */
export function outputArtifactForExecution(
  db: SqliteOperations,
  sessionId: string,
  executionId: string,
  refId: string,
): boolean {
  if (!/^output-file-[a-f0-9]{64}$/.test(refId)) return false;
  const allocation = get(db, sessionId, `allocation/${executionId}`);
  if (!allocation) return false;
  let c: OutputCollection | null;
  try {
    c = readCollection(db, sessionId, JSON.parse(String(allocation.json)).collectionId);
  } catch {
    return false;
  }
  if (!c || c.source.producerExecutionId !== executionId) return false;
  const row = get(
    db,
    sessionId,
    `delivery/${seq(c.source.runOriginSeq)}/${executionId}/${refId.slice('output-file-'.length)}`,
  );
  if (!row) return false;
  const r = JSON.parse(String(row.json)) as OutputFileRecord;
  return (
    r.reference.id === refId &&
    r.sourceExecutionId === executionId &&
    r.collectionId === c.id &&
    r.reference.scope.kind === 'session' &&
    r.reference.scope.id === sessionId
  );
}

function legacyOutput(
  db: SqliteOperations,
  input: OutputScope,
  executionId: string,
): OutputFileRecord | null {
  const row = get(db, input.sessionId, `output-operation/${executionId}`);
  if (!row || row.fork_provenance_json) return null;
  const value = JSON.parse(String(row.json));
  const e = db.row(
    'SELECT * FROM execution WHERE id=? AND session_id=?',
    executionId,
    input.sessionId,
  );
  if (
    e?.kind !== 'tool' ||
    e.state !== 'succeeded' ||
    !['files.write', 'files.edit'].includes(String(e.adapter_id)) ||
    value.state !== 'saved' ||
    value.executionId !== e.id
  )
    return null;
  const result = JSON.parse(String(e.result_json));
  const ref = value.snapshot;
  if (ref?.scope?.kind !== 'execution' || ref.scope.id !== executionId) return null;
  if (
    !ref ||
    json(result.details?.fileOutput?.snapshot) !== json(ref) ||
    !result.artifactRefs?.some((r: unknown) => json(r) === json(ref))
  )
    return null;
  const actual = artifactReferenceInTransaction(db, { ...input, refId: ref.id, scope: ref.scope });
  // Tool results carry the compact ArtifactRef, not the storage-only identity/hash.
  // Resolve that reference under the original scope and verify every supplied field.
  if (
    !actual ||
    json({ id: actual.id, scope: actual.scope, mediaType: actual.mediaType, size: actual.size }) !==
      json({ id: ref.id, scope: ref.scope, mediaType: ref.mediaType, size: ref.size }) ||
    json({ ...actual, ...ref }) !== json(actual)
  )
    return null;
  const fileId = hash([input.expectedStoreId, input.sessionId, executionId, ref.id]);
  return {
    fileId,
    collectionId: null,
    sourceRunId: String(e.run_id),
    sourceExecutionId: executionId,
    name: value.name,
    relativePath: value.name,
    mediaType: ref.mediaType,
    size: ref.size,
    reference: actual,
    publishedAt: '',
  };
}
function generatedImageOutput(
  db: SqliteOperations,
  input: OutputScope,
  executionId: string,
): OutputFileRecord | null {
  // Check the model decision's exact binding. A third party tool with the same name
  // or an arbitrary image artifact cannot publish a conversation delivery.
  const row = db.row(
    `SELECT tool.result_json,tool.run_id FROM execution tool
     JOIN execution model ON model.id=json_extract(tool.decision_source_json,'$.modelExecutionId')
     WHERE tool.id=? AND tool.session_id=? AND tool.origin_store_id=?
       AND tool.adapter_id=? AND tool.definition_version='1' AND tool.dispatched=1
       AND json_extract(tool.decision_source_json,'$.kind')='model_decision'
       AND model.kind='model' AND model.state='succeeded' AND model.dispatched=1
       AND model.run_id=tool.run_id AND model.session_id=tool.session_id
       AND model.origin_store_id=tool.origin_store_id AND model.step_id=tool.step_id
       AND json_extract(model.decision_source_json,'$.kind')='model_request'
       AND EXISTS (SELECT 1 FROM json_each(model.decision_source_json,'$.toolBindings') b
         WHERE json_extract(b.value,'$.id')=tool.adapter_id
           AND json_extract(b.value,'$.extensionId')=? AND json_extract(b.value,'$.version')='1')`,
    executionId,
    input.sessionId,
    input.expectedStoreId,
    imageGenerationToolId,
    imageGenerationExtensionId,
  );
  if (!row) return null;
  const result = JSON.parse(String(row.result_json));
  const ref = result.artifactRefs?.[0];
  if (
    result.outcome !== 'succeeded' ||
    !Array.isArray(result.artifactRefs) ||
    result.artifactRefs.length !== 1 ||
    ref?.scope?.kind !== 'execution' ||
    ref.scope.id !== executionId ||
    ref.mediaType !== 'image/png'
  )
    throw new AgentError('output_reference_invalid');
  const reference = artifactReferenceInTransaction(db, {
    ...input,
    refId: ref.id,
    scope: ref.scope,
  });
  if (
    !reference ||
    reference.mediaType !== ref.mediaType ||
    reference.size !== ref.size ||
    json({ ...reference, ...ref }) !== json(reference)
  )
    throw new AgentError('output_reference_invalid');
  const name = generatedImageName(executionId);
  return {
    fileId: hash([input.expectedStoreId, input.sessionId, executionId, reference.id]),
    generatedImage: true,
    collectionId: null,
    sourceRunId: String(row.run_id),
    sourceExecutionId: executionId,
    name,
    relativePath: name,
    mediaType: reference.mediaType,
    size: reference.size,
    reference,
    publishedAt: '',
  };
}
export function registerToolOutputAtTerminal(db: SqliteOperations, executionId: string): void {
  const e = db.row(
    'SELECT e.*,c.subject_id FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE e.id=?',
    executionId,
  );
  if (
    e?.kind !== 'tool' ||
    e.state !== 'succeeded' ||
    e.run_id === null ||
    !['files.write', 'files.edit', imageGenerationToolId].includes(String(e.adapter_id))
  )
    return;
  const input = {
    expectedStoreId: String(e.origin_store_id),
    sessionId: String(e.session_id),
    subjectId: String(e.subject_id),
  };
  const r =
    e.adapter_id === imageGenerationToolId
      ? generatedImageOutput(db, input, executionId)
      : legacyOutput(db, input, executionId);
  if (!r) return;
  const run = db.row(
    'SELECT c.seq FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.id=?',
    e.run_id!,
  );
  if (!run) return;
  const key = `delivery/${seq(String(run.seq))}/${executionId}/${r.fileId}`;
  if (!get(db, input.sessionId, key))
    write(
      db,
      input.sessionId,
      key,
      'builtin.files.delivery',
      { ...r, publishedAt: new Date().toISOString() },
      input.expectedStoreId,
    );
}

function legacyInherited(
  db: SqliteOperations,
  input: OutputScope,
  key: string,
): OutputFileRecord | null {
  if (!/^output-inherited\/[a-f0-9]{64}$/.test(key)) throw new AgentError('output_target_invalid');
  const row = get(db, input.sessionId, key);
  if (!row?.fork_provenance_json) return null;
  const value = JSON.parse(String(row.json));
  if (value.state !== 'inherited') return null;
  const proof = forkSourceProjection(db, { ...input, extensionId: namespace, localKey: key });
  const source = proof.proof.sources.find(
    (source) =>
      source.executionId === value.executionId &&
      source.artifactRefs.some((ref) => json(ref) === json(value.snapshot)),
  );
  if (!source) return null;
  const ref = value.snapshot;
  return {
    fileId: hash([input.expectedStoreId, input.sessionId, value.executionId, ref.id]),
    collectionId: null,
    sourceRunId: source.runId ?? '',
    sourceExecutionId: value.executionId,
    name: value.name,
    relativePath: value.name,
    mediaType: ref.mediaType,
    size: ref.size,
    reference: ref,
    publishedAt: '',
  };
}

/** Exact host collection intake, valid before the short Action is planned.
 * It carries no business child liveness: its successful producer is immutable.
 * Current-attempt authorization and ordinary owner/cancellation checks still apply.
 */
export function outputCollectionCommandEffect(
  db: SqliteOperations,
  command: Record<string, string | number | bigint | null>,
): OutputCollection | null {
  if (
    command.kind !== 'extension.invoke' ||
    command.root_work_command_id !== command.id ||
    command.root_work_seq !== command.seq
  )
    return null;
  const request = JSON.parse(String(command.request_json));
  if (
    request.extensionId !== namespace ||
    request.actionId !== 'collect-outputs' ||
    request.definitionVersion !== '1' ||
    typeof request.input?.collectionId !== 'string' ||
    !Number.isSafeInteger(request.input.attempt) ||
    request.input.attempt < 1
  )
    return null;
  let c: OutputCollection | null;
  try {
    c = readCollection(db, String(command.session_id), request.input.collectionId);
  } catch {
    return null;
  }
  if (
    !c ||
    c.source.sessionId !== command.session_id ||
    c.source.storeId !== command.origin_store_id ||
    c.source.subjectId !== command.subject_id ||
    c.startCommandId !== command.id ||
    c.attempt !== request.input.attempt ||
    command.id !== `output-collect-${hash([c.source.storeId, c.id, request.input.attempt])}` ||
    json(request) !==
      json({
        kind: 'extension.invoke',
        extensionId: namespace,
        actionId: 'collect-outputs',
        definitionVersion: '1',
        input: { collectionId: c.id, attempt: request.input.attempt },
      })
  )
    return null;
  const producer = db.row('SELECT * FROM execution WHERE id=?', c.source.producerExecutionId);
  const allocation = get(db, c.source.sessionId, `allocation/${c.source.producerExecutionId}`);
  if (
    producer?.kind !== 'job' ||
    producer.adapter_id !== 'shell.command' ||
    producer.state !== 'succeeded' ||
    producer.origin_store_id !== c.source.storeId ||
    producer.session_id !== c.source.sessionId ||
    String(producer.result_revision) !== c.source.producerResultRevision ||
    !allocation ||
    JSON.parse(String(allocation.json)).collectionId !== c.id
  )
    return null;
  return c;
}

/** Host-only maintenance, never a Job-name exemption or child permission grant. */
function collectionForCommand(
  db: SqliteOperations,
  command: Record<string, string | number | bigint | null>,
): OutputCollection | null {
  const action = outputCollectionCommandEffect(db, command);
  if (action) return action;
  if (command.kind !== 'operation.job') return null;
  const execution = db.row('SELECT * FROM execution WHERE origin_command_id=?', command.id!);
  const c = execution && outputCollectorEffect(db, execution);
  return c &&
    c.startCommandId === execution!.root_work_command_id &&
    c.attempt === JSON.parse(String(execution!.intent_json)).attempt
    ? c
    : null;
}
export function isOutputCollectionCommand(
  db: SqliteOperations,
  command: Record<string, string | number | bigint | null>,
): boolean {
  return collectionForCommand(db, command) !== null;
}
/** Cancellation compares the producer's root work, never a child's local command sequence. */
export function outputCollectionWorkSequence(
  db: SqliteOperations,
  command: Record<string, string | number | bigint | null>,
): string | null {
  const c = collectionForCommand(db, command);
  if (!c) return null;
  const producer = db.row(
    'SELECT root_work_seq FROM execution WHERE id=?',
    c.source.producerExecutionId,
  )!;
  const sequence = c.dispatchRootWorkSeq ?? String(producer.root_work_seq);
  if (!/^[0-9]+$/.test(sequence) || BigInt(sequence) < BigInt(producer.root_work_seq!)) return null;
  const root = db.row(
    'SELECT root.next_seq FROM session child JOIN session root ON root.id=child.root_id WHERE child.id=?',
    c.source.sessionId,
  );
  return root && BigInt(sequence) <= BigInt(root.next_seq!) ? sequence : null;
}

export function outputCollectionActionEffect(
  db: SqliteOperations,
  e: Record<string, string | number | bigint | null>,
): OutputCollection | null {
  if (
    e.kind !== 'job' ||
    e.adapter_id !== 'builtin.files/collect-outputs' ||
    e.definition_version !== '1' ||
    e.run_id !== null ||
    e.parent_execution_id !== null ||
    e.child_session_id !== null
  )
    return null;
  const command = db.row('SELECT * FROM command WHERE id=?', e.origin_command_id!);
  if (
    command?.kind !== 'extension.invoke' ||
    command.session_id !== e.session_id ||
    command.origin_store_id !== e.origin_store_id ||
    command.root_work_command_id !== command.id ||
    command.root_work_seq !== command.seq ||
    e.root_work_command_id !== command.id ||
    e.root_work_seq !== command.seq
  )
    return null;
  const request = JSON.parse(String(command.request_json));
  if (
    request.extensionId !== namespace ||
    request.actionId !== 'collect-outputs' ||
    request.definitionVersion !== '1' ||
    typeof request.input?.collectionId !== 'string' ||
    !Number.isSafeInteger(request.input.attempt)
  )
    return null;
  let c: OutputCollection | null;
  try {
    c = readCollection(db, String(e.session_id), request.input.collectionId);
  } catch {
    return null;
  }
  if (
    !c ||
    c.source.storeId !== e.origin_store_id ||
    c.source.subjectId !== command.subject_id ||
    command.id !== `output-collect-${hash([c.source.storeId, c.id, request.input.attempt])}` ||
    json(JSON.parse(String(e.intent_json))) !== json(request.input) ||
    JSON.parse(String(command.receipt_json)).executionId !== e.id
  )
    return null;
  const source = JSON.parse(String(e.decision_source_json));
  if (
    source.kind !== 'action_decision' ||
    source.commandId !== command.id ||
    source.extensionId !== namespace ||
    source.actionId !== 'collect-outputs' ||
    source.definitionVersion !== '1' ||
    source.preparedDigest !== createHash('sha256').update(json(request.input)).digest('hex')
  )
    return null;
  const producer = db.row('SELECT * FROM execution WHERE id=?', c.source.producerExecutionId);
  const allocation = get(db, c.source.sessionId, `allocation/${c.source.producerExecutionId}`);
  if (
    producer?.state !== 'succeeded' ||
    producer.origin_store_id !== c.source.storeId ||
    producer.session_id !== c.source.sessionId ||
    String(producer.result_revision) !== c.source.producerResultRevision ||
    !allocation ||
    JSON.parse(String(allocation.json)).collectionId !== c.id
  )
    return null;
  return c;
}

/** Called in the existing command cancellation transaction; never starts replacement work. */
export function cancelOutputCollectionCommand(db: SqliteOperations, commandId: string): void {
  const command = db.row('SELECT * FROM command WHERE id=?', commandId);
  if (command?.kind !== 'extension.invoke') return;
  const request = JSON.parse(String(command.request_json));
  if (
    request.extensionId !== namespace ||
    request.actionId !== 'collect-outputs' ||
    typeof request.input?.collectionId !== 'string'
  )
    return;
  let c: OutputCollection | null;
  try {
    c = readCollection(db, String(command.session_id), request.input.collectionId);
  } catch {
    return;
  }
  if (
    c?.state !== 'pending' ||
    c.collectorExecutionId !== null ||
    c.startCommandId !== command.id ||
    command.id !== `output-collect-${hash([c.source.storeId, c.id, c.attempt])}` ||
    command.origin_store_id !== c.source.storeId ||
    command.subject_id !== c.source.subjectId
  )
    return;
  if (
    db.row(
      "SELECT e.id FROM execution e JOIN execution parent ON parent.id=e.parent_execution_id WHERE parent.origin_command_id=? AND e.adapter_id='builtin.files/collect'",
      commandId,
    )
  )
    return;
  c.state = 'failed';
  c.errorCode = 'output_collection_cancelled';
  c.retryUntil = new Date(Date.now() + 7 * 86400000).toISOString();
  save(db, c);
}

// Check the live control revisions inside the same write transaction as the refs.
// A revoked batch is discarded; the original assistant message remains readable.
export function canCommitFinalFiles(
  db: SqliteOperations,
  input: Parameters<Store['finishRun']>[0],
) {
  const batch = input.finalFiles;
  const first = batch?.records[0];
  if (!batch || !first) return false;
  const { guard } = batch;
  const sessionId = input.owner.sessionId;
  const root = getSessionExecutionRoot(db, { sessionId });
  if (root.workspaceId !== guard.workspaceId || root.epoch !== guard.epoch) return false;
  const owner = { expectedStoreId: input.expectedStoreId, subjectId: first.reference.subjectId };
  const current = (kind: 'permission.mode' | 'workspace.trust', scope: string) =>
    controlRevision(db, { ...owner, kind, scope });
  return (
    guard.trust !== '0' &&
    current('workspace.trust', `workspace:${root.workspaceId}`) === guard.trust &&
    current('permission.mode', `session:${sessionId}`) === guard.revision &&
    (guard.revision !== '0' || current('permission.mode', 'user') === guard.defaultRevision)
  );
}

export function registerFinalFiles(
  db: SqliteOperations,
  input: Parameters<Store['finishRun']>[0],
  register?: (index: number) => void,
) {
  const final = db.row(
    `SELECT m.id,m.session_id,e.id AS producer,c.subject_id,c.seq FROM message m
 JOIN run r ON r.id=m.run_id JOIN command c ON c.id=r.origin_command_id
 JOIN execution e ON e.id=json_extract(m.source_json,'$.sourceIds[0]') AND e.run_id=r.id
 WHERE m.run_id=? AND m.status='complete' AND m.role='assistant' AND e.kind='model' AND e.state='succeeded'
 AND m.seq=(SELECT MAX(seq) FROM message WHERE run_id=?)`,
    input.runId,
    input.runId,
  );
  if (!final) throw new AgentError('output_reference_invalid');
  const sessionId = String(final.session_id);
  // An unsuccessful private project write must not turn the old workspace
  // contents into a new revision. Later successful corrections take precedence.
  const observed = new Map<string, string | null>();
  for (const row of db.rows(
    `SELECT j.state, rev.key, rev.value
     FROM execution t JOIN execution j ON j.parent_execution_id=t.id
     JOIN json_each(j.result_json,'$.details.projectRevisions') rev
     WHERE t.run_id=? AND t.kind='tool' AND t.adapter_id='shell.execute'
       AND t.session_id=? AND t.origin_store_id=? AND j.kind='job' AND j.adapter_id='shell.command'
       AND j.session_id=t.session_id AND j.origin_store_id=t.origin_store_id
       AND j.completed_cursor IS NOT NULL AND rev.type='text'
       AND rev.key IN (SELECT value FROM json_each(?))
     ORDER BY j.completed_cursor DESC`,
    input.runId,
    sessionId,
    input.expectedStoreId,
    JSON.stringify(input.finalFiles!.records.map((x) => x.revisionKey)),
  )) {
    const key = String(row.key);
    if (!observed.has(key)) observed.set(key, row.state === 'succeeded' ? null : String(row.value));
  }
  for (const [index, { revisionKey, ...record }] of input.finalFiles!.records.entries()) {
    if (observed.get(revisionKey) === record.reference.hash) continue;
    register?.(index);
    const ref = artifactReferenceInTransaction(db, {
      expectedStoreId: input.expectedStoreId,
      sessionId,
      subjectId: String(final.subject_id),
      scope: { kind: 'session', id: sessionId },
      refId: record.reference.id,
    });
    if (
      !ref ||
      json(ref) !== json(record.reference) ||
      record.sourceRunId !== input.runId ||
      record.finalMessageId !== final.id ||
      record.sourceExecutionId !== final.producer ||
      record.collectionId !== null ||
      record.name !== record.relativePath.split('/').at(-1) ||
      ref.size !== record.size ||
      ref.mediaType !== record.mediaType ||
      !/^[a-f0-9]{64}$/.test(record.fileId) ||
      ref.id !== `reply-${record.fileId}`
    )
      throw new AgentError('output_reference_invalid');
    const key = `delivery/${seq(String(final.seq))}/${record.sourceExecutionId}/${record.fileId}`;
    if (!get(db, sessionId, key))
      write(db, sessionId, key, 'builtin.files.delivery', record, input.expectedStoreId);
  }
}
