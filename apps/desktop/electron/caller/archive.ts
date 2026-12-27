import { ClientError } from '@kite-ai/client';
import type { NativeArchivePage, NativeRequest } from '../../src/native-bridge';
import type { NativeCaller } from './core';

async function lookupArchivedSessions(
  caller: NativeCaller,
  request: Extract<NativeRequest, { method: 'settings.archive.read' | 'settings.archive.restore' }>,
  ids: Set<string>,
) {
  const { expectedStoreId: storeId } = request;
  const directory = caller.requireSidebarDirectory(request);
  let sessions = directory.sessions;
  if (
    ids.size &&
    (directory.paging ||
      caller.client.serverInfo?.capabilities.includes('session_directory_activity'))
  ) {
    const page = await caller.client.listSessionDirectory(
      { storeId, sessionIds: [...ids].join(','), limit: ids.size },
      { signal: AbortSignal.timeout(15_000) },
    );
    if (page.storeId !== storeId || page.nextAfterSeq)
      throw new ClientError('session_scope_unavailable');
    sessions = page.items.map(({ session, activity }) => ({ ...session, activity }));
  }

  return sessions;
}

// The sidebar is paged. Only look up archived IDs and expose their display metadata.
export async function readArchive(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'settings.archive.read' }>,
): Promise<NativeArchivePage> {
  const { expectedStoreId: storeId, offset } = request;
  this.requireSidebarDirectory(request);
  const layout = this.sessionSidebar?.read(storeId);
  if (layout?.revision === undefined) throw new ClientError('session_sidebar_unavailable');
  const { revision } = layout;
  if (request.revision !== undefined && request.revision !== revision)
    throw new ClientError('session_sidebar_changed');
  const archived = layout.entries.filter((entry) => entry.archived).reverse();
  const ids = new Set(archived.slice(offset, offset + 50).map((entry) => entry.sessionId));
  const sessions = await lookupArchivedSessions(this, request, ids);
  const directory = this.requireSidebarDirectory(request);
  if (this.sessionSidebar?.read(storeId).revision !== revision)
    throw new ClientError('session_sidebar_changed');
  const projects = new Map(directory.workspaces.map(({ id, name }) => [id, name]));
  const rows: NativeArchivePage['rows'] = [];
  for (const { id, workspaceId, deletedAt, parentSessionId, title, activity } of sessions) {
    if (
      !ids.delete(id) ||
      deletedAt !== null ||
      parentSessionId !== null ||
      !projects.has(workspaceId)
    )
      continue;
    rows.push({
      id,
      workspaceId,
      project: (projects.get(workspaceId) || workspaceId).slice(0, 4096),
      title: title.slice(0, 4096),
      ...(activity?.updatedAt != null ? { updatedAt: activity.updatedAt } : {}),
    });
  }
  return {
    kind: 'settings.archive',
    storeId,
    revision,
    canDelete: !!directory.canManageSessions,
    rows,
    ...(offset + 50 < archived.length ? { nextOffset: offset + 50 } : {}),
  };
}

function requireArchivedChat(
  caller: NativeCaller,
  request: Extract<
    NativeRequest,
    { method: 'settings.archive.delete' | 'settings.archive.restore' }
  >,
) {
  const directory = caller.requireSidebarDirectory(request);
  const layout = caller.sessionSidebar?.read(request.expectedStoreId);
  if (
    layout?.revision !== request.revision ||
    !layout.entries.some((entry) => entry.sessionId === request.sessionId && entry.archived)
  )
    throw new ClientError('session_sidebar_changed');
  return directory;
}

export async function restoreArchivedChat(
  caller: NativeCaller,
  request: Extract<NativeRequest, { method: 'settings.archive.restore' }>,
) {
  const { expectedStoreId: storeId, sessionId } = request;
  if (!caller.sessionSidebar) throw new ClientError('session_sidebar_unavailable');
  requireArchivedChat(caller, request);
  const sessions = await lookupArchivedSessions(caller, request, new Set([sessionId]));
  const directory = requireArchivedChat(caller, request);
  const row = sessions.find((session) => session.id === sessionId);
  if (
    !row ||
    row.deletedAt !== null ||
    row.parentSessionId !== null ||
    !directory.workspaces.some((workspace) => workspace.id === row.workspaceId)
  )
    throw new ClientError('session_scope_unavailable');
  const { revision } = caller.sessionSidebar.change(storeId, sessionId, {
    kind: 'archive',
    archived: false,
  });
  return { kind: 'settings.archive.restored' as const, storeId, sessionId, revision };
}

export async function deleteArchivedChat(
  caller: NativeCaller,
  request: Extract<NativeRequest, { method: 'settings.archive.delete' }>,
  confirm: (title: string) => Promise<boolean>,
) {
  const { generation, expectedStoreId: storeId, sessionId } = request;
  const result = { kind: 'settings.archive.deletion', storeId, sessionId } as const;
  if (caller.archiveDeletion) throw new ClientError('session_mutation_pending');
  if (!requireArchivedChat(caller, request).canManageSessions)
    throw new ClientError('capability_unavailable');
  caller.archiveDeletion = request;
  try {
    if (!caller.directorySessionIndexes.has(sessionId)) {
      await caller.directoryRead?.promise;
      requireArchivedChat(caller, request);
      await caller.readDirectory();
    }
    requireArchivedChat(caller, request);
    caller.requireSidebarSession(request);
    const { session, observationId } = await caller.sessions.observe(sessionId, 'directory');
    requireArchivedChat(caller, request);
    const title = session.title.trim() || session.id;
    const label = title.length > 256 ? `${title.slice(0, 255)}…` : title;
    if (!(await confirm(label))) return { ...result, phase: 'cancelled' as const };
    requireArchivedChat(caller, request);
    const submission = await caller.sessions.submitDirectory(observationId, 'delete');
    caller.assertGeneration(generation);
    caller.acceptDirectorySessionMutation(submission);
    if (submission.phase === 'failed')
      throw new ClientError(submission.error ?? 'session_delete_failed');
    return {
      ...result,
      phase: submission.phase === 'applied' ? ('applied' as const) : ('unknown' as const),
    };
  } finally {
    caller.archiveDeletion = undefined;
  }
}
