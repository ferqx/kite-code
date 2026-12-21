import { type AgentClient, ClientError } from '@kite-ai/client';
import type { NativeDirectory, NativeDirectoryPageAction } from '../../src/native-bridge';
import type { NativeCaller } from './core';

type DirectoryClient = Pick<
  AgentClient,
  'listWorkspaceDirectory' | 'getWorkspace' | 'listSessionDirectory'
>;
const sessionPageSize = 5;
const sessionIncrement = 10;
type WorkspacePage = Awaited<ReturnType<AgentClient['listWorkspaceDirectory']>>;
type SessionPage = Awaited<ReturnType<AgentClient['listSessionDirectory']>>;
type SessionPrefix = { sessions: NativeDirectory['sessions']; page: SessionPage };

export class SidebarPages {
  private observedCursor = 0n;
  private readonly expanded = new Map<string, number>();
  private nextAction?: NativeDirectoryPageAction;
  private readonly sessionPrefixes = new Map<string, SessionPrefix>();
  private readonly candidates = new Set<string>();

  observeSession(id: string) {
    this.candidates.add(id);
  }

  resetMembership() {
    this.observedCursor = 0n;
    this.sessionPrefixes.clear();
    this.candidates.clear();
  }

  private pendingAction = Promise.resolve<unknown>(undefined);

  queue<T>(work: () => Promise<T>) {
    const next = this.pendingAction.then(work, work);
    this.pendingAction = next.catch(() => {});
    return next;
  }

  action(action: NativeDirectoryPageAction) {
    this.nextAction = action;
    if (action.kind === 'workspaces.more') return;
    const id = action.workspaceId;
    const count = this.expanded.get(id);
    if (action.kind === 'workspace.close') {
      this.expanded.delete(id);
      this.sessionPrefixes.delete(id);
    } else if (action.kind === 'workspace.open') this.expanded.set(id, count ?? sessionPageSize);
    else if (count !== undefined)
      this.expanded.set(
        id,
        (this.sessionPrefixes.get(id)?.sessions.length ?? count) + sessionIncrement,
      );
  }

  include(id: string) {
    if (!this.expanded.has(id)) this.expanded.set(id, sessionPageSize);
  }

  async readProjectPage(client: DirectoryClient, current: NativeDirectory, signal: AbortSignal) {
    const action = this.nextAction;
    if ((action?.kind !== 'sessions.more' && action?.kind !== 'workspace.open') || !current.paging)
      return;
    const more = action.kind === 'sessions.more';
    const id = action.workspaceId;
    const prefix = this.sessionPrefixes.get(id);
    const count = this.expanded.get(id);
    if (
      !count ||
      !current.paging.workspaces.some((row) => row.workspaceId === id && (!more || row.more))
    )
      return;
    const published = new Map(current.sessions.map((row) => [row.id, row]));
    const previous = prefix?.sessions ?? current.sessions.filter((row) => row.workspaceId === id);
    const canContinue =
      more && prefix?.page.nextAfterSeq && prefix.sessions.every((row) => published.has(row.id));
    this.nextAction = undefined;
    // Only the requested project advances. Other projects keep their published rows
    // and the directory-wide observation cursor until the next background refresh.
    const next = await this.sessions(
      client,
      current.storeId,
      id,
      count,
      signal,
      canContinue
        ? {
            page: prefix.page,
            sessions: prefix.sessions.map((row) => published.get(row.id)!),
          }
        : undefined,
    );
    return {
      apply: (latest: NativeDirectory) => {
        if (
          latest.storeId !== current.storeId ||
          !latest.paging?.workspaces.some((row) => row.workspaceId === id)
        )
          throw new ClientError('directory_identity_conflict');
        const latestRows = new Map(latest.sessions.map((row) => [row.id, row]));
        const sessions = new Map(latestRows);
        for (const row of previous) sessions.delete(row.id);
        for (const row of next.sessions) {
          // A continuation carries the original objects for the already visible
          // rows. Only append its new data; a full reread supplies fresh objects.
          const value = row === published.get(row.id) ? latestRows.get(row.id) : row;
          if (value) sessions.set(row.id, value);
        }
        return {
          ...latest,
          sessions: [...sessions.values()],
          paging: {
            ...latest.paging,
            workspaces: latest.paging.workspaces.map((row) =>
              row.workspaceId === id ? { workspaceId: id, more: next.more } : row,
            ),
          },
        };
      },
    };
  }

  async read(
    client: DirectoryClient,
    storeId: string,
    selected: Pick<NativeDirectory['sessions'][number], 'workspaceId' | 'id'> | undefined,
    signal: AbortSignal,
    namedIds: readonly string[] = [],
  ) {
    const action = this.nextAction;
    this.nextAction = undefined;
    const before = new Map(this.sessionPrefixes);
    const [{ workspaces, page: workspacePage }, { named, candidates, cursor }] = await Promise.all([
      this.readWorkspaces(client, storeId, signal),
      this.readBadges(client, storeId, signal, namedIds),
    ]);
    const byId = new Map(named.map((row) => [row.id, row]));
    this.observeCursor(workspacePage.snapshotCursor);
    if (cursor) this.observeCursor(cursor);
    for (const id of candidates) {
      this.candidates.delete(id);
      const row = byId.get(id);
      if (!row) continue;
      const prefix = this.sessionPrefixes.get(row.workspaceId);
      if (prefix?.page.nextAfterSeq && !row.activity?.run && row.activity?.updatedAt === null)
        continue;
      if (prefix && !prefix.sessions.some((s) => s.id === id))
        this.sessionPrefixes.delete(row.workspaceId);
    }
    const pinned = named.filter((row) => namedIds.includes(row.id));
    // The remembered selection is a direct read, not membership in page one.
    const extras = new Set([
      ...pinned.map((s) => s.workspaceId),
      ...(selected ? [selected.workspaceId] : []),
    ]);
    for (const workspaceId of extras) {
      if (workspaces.some(({ id }) => id === workspaceId)) continue;
      const workspace = await client.getWorkspace(workspaceId, { signal }).catch((error) => {
        if (error instanceof ClientError && error.code === 'workspace_not_found') return undefined;
        throw error;
      });
      if (workspace) workspaces.push(workspace);
    }
    const registered = new Set(workspaces.map((row) => row.id));
    for (const id of this.expanded.keys()) {
      if (registered.has(id)) continue;
      this.expanded.delete(id);
      this.sessionPrefixes.delete(id);
    }
    for (const id of registered) this.include(id);
    const scoped = [];
    // Limit request pressure on the same Store Worker when several groups are visible.
    for (let i = 0; i < workspaces.length; i += 3) {
      scoped.push(
        ...(await Promise.all(
          workspaces.slice(i, i + 3).map(({ id }) => {
            const prefix = this.sessionPrefixes.get(id);
            if (prefix && prefix.page !== before.get(id)?.page) {
              return {
                workspaceId: id,
                sessions: prefix.sessions,
                more: prefix.page.nextAfterSeq !== null,
                cursor: prefix.page.snapshotCursor,
              };
            }
            const more = action?.kind === 'sessions.more' && action.workspaceId === id;
            const reopening = action?.kind === 'workspace.open' && action.workspaceId === id;
            if (
              prefix &&
              !more &&
              !reopening &&
              prefix.sessions.every((s) => byId.get(s.id)?.workspaceId === id)
            ) {
              const sessions = prefix.sessions.map((s) => byId.get(s.id)!);
              this.sessionPrefixes.set(id, { sessions, page: prefix.page });
              return {
                workspaceId: id,
                sessions,
                more: prefix.page.nextAfterSeq !== null,
                cursor: cursor ?? workspacePage.snapshotCursor,
              };
            }
            return this.sessions(
              client,
              storeId,
              id,
              this.expanded.get(id)!,
              signal,
              more ? prefix : undefined,
            );
          }),
        )),
      );
    }
    const sessions = [
      ...new Map(
        [...pinned, ...scoped.flatMap((scope) => scope.sessions)].map((session) => [
          session.id,
          session,
        ]),
      ).values(),
    ];
    return {
      workspaces,
      sessions,
      snapshotCursor: scoped
        .map((scope) => scope.cursor)
        .reduce<string | undefined>(
          (min, n) => (min === undefined || BigInt(n) < BigInt(min) ? n : min),
          undefined,
        ),
      paging: {
        workspacesMore: workspacePage.nextAfterSeq !== null,
        workspaces: scoped.map(({ workspaceId, more }) => ({ workspaceId, more })),
      },
    };
  }

  private async readWorkspaces(client: DirectoryClient, storeId: string, signal: AbortSignal) {
    const workspaces: NativeDirectory['workspaces'] = [];
    let workspacePage: WorkspacePage | undefined;
    do {
      workspacePage = await client.listWorkspaceDirectory(
        {
          storeId,
          limit: 200,
          ...(workspacePage?.nextAfterSeq
            ? { afterSeq: workspacePage.nextAfterSeq, upperSeq: workspacePage.upperSeq }
            : {}),
        },
        { signal },
      );
      workspaces.push(...workspacePage.items.map((item) => item.workspace));
    } while (workspacePage.nextAfterSeq);
    return { workspaces, page: workspacePage };
  }

  private async readBadges(
    client: DirectoryClient,
    storeId: string,
    signal: AbortSignal,
    namedIds: readonly string[],
  ) {
    const named: NativeDirectory['sessions'] = [];
    // Refresh badges by id. A new or off-page root can change one project's membership.
    const candidates = [...this.candidates];
    const visibleIds = [...this.sessionPrefixes.values()].flatMap((p) =>
      p.sessions.map((s) => s.id),
    );
    const ids = [
      ...new Set(
        [...namedIds, ...visibleIds, ...candidates].filter((id) =>
          /^[A-Za-z0-9_-]{1,128}$/.test(id),
        ),
      ),
    ];
    let cursor: string | undefined;
    for (let i = 0; i < ids.length; i += 50) {
      const scope = ids.slice(i, i + 50);
      const response = await client.listSessionDirectory(
        {
          storeId,
          sessionIds: scope.join(','),
          limit: scope.length,
        },
        { signal },
      );
      if (cursor === undefined || BigInt(response.snapshotCursor) < BigInt(cursor))
        cursor = response.snapshotCursor;
      named.push(
        ...response.items.map((item) => ({
          ...item.session,
          activity: item.activity,
          ...(item.worktreeSource ? { worktreeSource: item.worktreeSource } : {}),
        })),
      );
    }
    return { named, candidates, cursor };
  }

  private async sessions(
    client: DirectoryClient,
    storeId: string,
    workspaceId: string,
    count: number,
    signal: AbortSignal,
    prefix?: SessionPrefix,
  ) {
    const original = this.sessionPrefixes.get(workspaceId);
    const { sessions, page } = await this.loadSessions(
      client,
      storeId,
      workspaceId,
      count,
      signal,
      prefix,
    );
    signal.throwIfAborted();
    if (prefix && this.sessionPrefixes.get(workspaceId)?.page !== original?.page)
      throw new ClientError('directory_observation_changed');
    if (
      this.expanded.has(workspaceId) &&
      this.sessionPrefixes.get(workspaceId)?.page === original?.page
    )
      this.sessionPrefixes.set(workspaceId, { sessions, page });
    return { workspaceId, sessions, more: page.nextAfterSeq !== null, cursor: page.snapshotCursor };
  }

  observeCursor(cursor: string) {
    const value = BigInt(cursor);
    if (value > this.observedCursor) this.observedCursor = value;
  }

  private async loadSessions(
    client: DirectoryClient,
    storeId: string,
    workspaceId: string,
    count: number,
    signal: AbortSignal,
    prefix?: SessionPrefix,
  ): Promise<SessionPrefix> {
    for (let attempt = 0; ; attempt++) {
      // SQLite rejects a continuation after any Store write. Skip that round trip
      // if a newer snapshot is already known, without mixing rows from two reads.
      const seed =
        attempt === 0 &&
        prefix?.page.nextAfterSeq &&
        BigInt(prefix.page.snapshotCursor) >= this.observedCursor
          ? prefix
          : undefined;
      let page = seed?.page;
      const sessions: NativeDirectory['sessions'] = seed?.sessions.slice() ?? [];
      try {
        do {
          page = await client.listSessionDirectory(
            {
              storeId,
              workspaceId,
              order: 'recent',
              limit: Math.min(200, count - sessions.length),
              ...(page?.nextAfterSeq
                ? {
                    afterSeq: page.nextAfterSeq,
                    upperSeq: page.upperSeq,
                    snapshotCursor: page.snapshotCursor,
                  }
                : {}),
            },
            { signal },
          );
          this.observeCursor(page.snapshotCursor);
          sessions.push(
            ...page.items.map((item) => ({
              ...item.session,
              activity: item.activity,
              ...(item.worktreeSource ? { worktreeSource: item.worktreeSource } : {}),
            })),
          );
        } while (page.nextAfterSeq && sessions.length < count);
        return { sessions, page };
      } catch (error) {
        if (attempt > 0 || !(error instanceof ClientError) || error.code !== 'directory_changed')
          throw error;
      }
    }
  }
}

const pagers = new WeakMap<NativeCaller, SidebarPages>();
export function sidebarPages(caller: NativeCaller, enable?: boolean): SidebarPages | undefined {
  if (enable !== undefined) {
    if (!enable) pagers.delete(caller);
    else pagers.set(caller, new SidebarPages());
  }
  return pagers.get(caller);
}
