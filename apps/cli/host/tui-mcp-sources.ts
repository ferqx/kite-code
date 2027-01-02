import { lstatSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AgentClient, QueryResponse } from '@kite-ai/client';
import type {
  TuiMcpSourceItem,
  TuiMcpSourcePort,
  TuiMcpSourceReadSet,
  TuiMcpSourceSnapshot,
} from '@kite-ai/ui/tui';
import { mcpCanonical } from './mcp-selection-intents';
import {
  parseMcpSourceIdentity,
  parseMcpSourceReadSet,
  sourceClosed,
  sourceId,
  sourceServerId,
  sourceSha,
} from './mcp-source-read-set';

const invalid = () => Error('mcp_source_fact_invalid');
const code = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,127}$/.test(value);
const text = (value: unknown, maximum: number) =>
  typeof value === 'string' && value.length > 0 && value.length <= maximum;
function envelope(result: QueryResponse, contentType: string, maximum: number) {
  if (
    !Array.isArray(result) ||
    result.length !== 1 ||
    Buffer.byteLength(JSON.stringify(result)) > maximum
  )
    throw invalid();
  const display = sourceClosed(result[0], [
    'extensionId',
    'contentType',
    'contentVersion',
    'summary',
    'payload',
    'actions',
    'artifactRefs',
  ]);
  if (
    display.extensionId !== 'builtin.mcp.sources' ||
    display.contentType !== contentType ||
    display.contentVersion !== 1 ||
    !text(display.summary, 512) ||
    !Array.isArray(display.actions) ||
    display.actions.length !== 0 ||
    !Array.isArray(display.artifactRefs) ||
    display.artifactRefs.length !== 0
  )
    throw invalid();
  return display.payload;
}
export function decodeMcpSourcePage(result: QueryResponse) {
  const row = sourceClosed(envelope(result, 'builtin.mcp.sources', 64 * 1024), [
    'items',
    'nextAfterId',
    'readSet',
    'registryRevision',
    'errors',
  ]);
  if (
    !Array.isArray(row.items) ||
    row.items.length > 25 ||
    (row.nextAfterId !== null && !sourceServerId(row.nextAfterId))
  )
    throw invalid();
  if (row.readSet === null) {
    if (
      row.registryRevision !== null ||
      row.items.length ||
      row.nextAfterId !== null ||
      !Array.isArray(row.errors) ||
      !row.errors.length ||
      !row.errors.every(code)
    )
      throw invalid();
  } else {
    parseMcpSourceReadSet(row.readSet);
    if (!sourceSha(row.registryRevision)) throw invalid();
    const errors = sourceClosed(row.errors, ['user', 'workspace', 'approval', 'binding']);
    if (!Object.values(errors).every((value) => value === null || code(value))) throw invalid();
  }
  let previous: string | undefined;
  for (const raw of row.items) {
    const item = sourceClosed(raw, [
      'id',
      'name',
      'source',
      'rawEntryDigest',
      'transportDigest',
      'transport',
      'enabled',
      'admitted',
      'reason',
      'configDigest',
    ]);
    parseMcpSourceIdentity(item.source);
    if (
      !sourceServerId(item.id) ||
      !text(item.name, 128) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(item.name as string) ||
      !sourceSha(item.rawEntryDigest) ||
      (item.transportDigest !== null && !sourceSha(item.transportDigest)) ||
      (item.configDigest !== null && !sourceSha(item.configDigest)) ||
      ![null, 'http', 'stdio'].includes(item.transport as string | null) ||
      typeof item.enabled !== 'boolean' ||
      typeof item.admitted !== 'boolean' ||
      (item.reason !== null && !code(item.reason)) ||
      (previous !== undefined && item.id <= previous)
    )
      throw invalid();
    previous = item.id;
  }
  if (row.nextAfterId !== null && row.nextAfterId !== previous) throw invalid();
  return structuredClone(row) as {
    items: TuiMcpSourceItem[];
    nextAfterId: string | null;
    readSet: TuiMcpSourceReadSet | null;
    registryRevision: string | null;
    errors: TuiMcpSourceSnapshot['errors'];
  };
}
/** The Service validates private original Question and mutation records; only this finite projection is exposed. */
type SourceClient = Pick<
  AgentClient,
  | 'queryExtension'
  | 'invokeExtension'
  | 'getCommand'
  | 'serverInfo'
  | 'getView'
  | 'listAllWorkspaces'
>;
export function createTuiMcpSourcePort(client: SourceClient, storeId: string): TuiMcpSourcePort {
  const subject = () => client.serverInfo?.subjectId;
  const admission = (sessionId: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!sourceId(sessionId) || client.serverInfo?.storeId !== storeId || !subject())
      throw Error('mcp_source_scope_unavailable');
  };
  async function physical(sessionId: string, signal?: AbortSignal) {
    admission(sessionId, signal);
    const view = await client.getView(sessionId, { signal });
    admission(sessionId, signal);
    if (
      view.storeId !== storeId ||
      view.session.id !== sessionId ||
      view.session.deletedAt !== null
    )
      throw Error('mcp_source_scope_unavailable');
    const workspace = (await client.listAllWorkspaces({ signal })).find(
      (row) => row.id === view.session.workspaceId,
    );
    admission(sessionId, signal);
    if (!workspace) throw Error('mcp_source_scope_unavailable');
    const uri = new URL(workspace.rootUri);
    if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost'))
      throw Error('mcp_source_scope_unavailable');
    const path = fileURLToPath(uri),
      before = lstatSync(path, { bigint: true }),
      root = realpathSync(path),
      after = lstatSync(path, { bigint: true });
    if (
      !before.isDirectory() ||
      before.isSymbolicLink() ||
      !after.isDirectory() ||
      after.isSymbolicLink() ||
      before.dev !== after.dev ||
      before.ino !== after.ino
    )
      throw Error('mcp_source_workspace_changed');
    return {
      workspaceId: workspace.id,
      workspaceIdentity: mcpCanonical({ root, dev: String(before.dev), ino: String(before.ino) }),
    };
  }
  async function read(sessionId: string, signal: AbortSignal): Promise<TuiMcpSourceSnapshot> {
    const scope = await physical(sessionId, signal);
    let afterId: string | undefined,
      version: string | undefined,
      items: TuiMcpSourceItem[] = [],
      first: ReturnType<typeof decodeMcpSourcePage> | undefined;
    for (;;) {
      admission(sessionId, signal);
      const page = decodeMcpSourcePage(
        await client.queryExtension(
          sessionId,
          'builtin.mcp.sources',
          'mcp.sources',
          { limit: 25, ...(afterId ? { afterId } : {}) },
          { signal },
        ),
      );
      admission(sessionId, signal);
      const currentVersion = mcpCanonical({
        readSet: page.readSet,
        registryRevision: page.registryRevision,
        errors: page.errors,
      });
      if (version !== undefined && version !== currentVersion)
        throw Error('mcp_source_directory_changed');
      first ??= page;
      version ??= currentVersion;
      if (afterId !== undefined && (page.items.length === 0 || page.items[0]!.id <= afterId))
        throw invalid();
      items = [...items, ...page.items];
      if (
        items.length > 8192 ||
        Buffer.byteLength(
          JSON.stringify({
            ...scope,
            storeId,
            sessionId,
            items,
            readSet: first.readSet,
            registryRevision: first.registryRevision,
            errors: first.errors,
          }),
        ) >
          16 * 1024 * 1024
      )
        throw Error('mcp_source_directory_limit');
      if (page.nextAfterId === null) break;
      if (afterId !== undefined && page.nextAfterId <= afterId) throw invalid();
      afterId = page.nextAfterId;
    }
    const after = await physical(sessionId, signal);
    if (mcpCanonical(after) !== mcpCanonical(scope)) throw Error('mcp_source_workspace_changed');
    return {
      ...scope,
      storeId,
      sessionId,
      items,
      readSet: first!.readSet,
      registryRevision: first!.registryRevision,
      errors: first!.errors,
    };
  }
  return { read };
}
