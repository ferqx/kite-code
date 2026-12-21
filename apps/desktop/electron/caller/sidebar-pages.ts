import { type AgentClient, ClientError } from '@kite-ai/client';
import type { NativeDirectory, NativeDirectoryPageAction } from '../../src/native-bridge';
import type { NativeCaller } from './core';

type DirectoryClient = Pick<
  AgentClient,
  'listWorkspaceDirectory' | 'getWorkspace' | 'listSessionDirectory'
>;
const workspacePageSize = 16;
const sessionPageSize = 5;
const sessionIncrement = 10;
type WorkspacePage = Awaited<ReturnType<AgentClient['listWorkspaceDirectory']>>;
type SessionPage = Awaited<ReturnType<AgentClient['listSessionDirectory']>>;
type SessionPrefix = { sessions: NativeDirectory['sessions']; page: SessionPage };
type WorkspacePrefix = { workspaces: NativeDirectory['workspaces']; page: WorkspacePage };

export class SidebarPages {
  private workspaceLimit = workspacePageSize;
  private readonly expanded = new Map<string, number>();
  private initial = false;
  private selectedWorkspace?: string;
  private nextAction?: NativeDirectoryPageAction;
  private workspacePrefix?: WorkspacePrefix;
  private readonly sessionPrefixes = new Map<string, SessionPrefix>();
  private readonly candidates = new Set<string>();

  observeSession(id: string) {
    this.candidates.add(id);
  }

  resetMembership() {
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
    if (action.kind === 'workspaces.more') {
      this.workspaceLimit += workspacePageSize;
      return;
    }
    const id = action.workspaceId;
    const count = this.expanded.get(id);
    if (action.kind === 'workspace.close') {
      this.expanded.delete(id);
      this.sessionPrefixes.delete(id);
    } else if (action.kind === 'workspace.open') this.expanded.set(id, count ?? sessionPageSize);
    else if (count !== undefined) this.expanded.set(id, count + sessionIncrement);
  }

  include(id: string) {
    if (!this.expanded.has(id)) this.expanded.set(id, sessionPageSize);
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
    const [{ workspaces, page: workspacePage }, { named, candidates, cursor }] = await Promise.all([
      this.readWorkspaces(client, storeId, signal, action),
      this.readBadges(client, storeId, signal, namedIds),
    ]);
    this.workspacePrefix = { workspaces: workspaces.slice(), page: workspacePage };
    const byId = new Map(named.map((row) => [row.id, row]));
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
      ...this.expanded.keys(),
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
    if (!this.initial) {
      this.initial = true;
      const first = selected?.workspaceId ?? workspaces[0]?.id;
      if (first) this.include(first);
    }
    if (selected?.workspaceId !== this.selectedWorkspace) {
      this.selectedWorkspace = selected?.workspaceId;
      if (this.selectedWorkspace) this.include(this.selectedWorkspace);
    }
    const visible = workspaces.filter(({ id }) => this.expanded.has(id));
    const scoped = [];
    // Limit request pressure on the same Store Worker when several groups are visible.
    for (let i = 0; i < visible.length; i += 3) {
      scoped.push(
        ...(await Promise.all(
          visible.slice(i, i + 3).map(({ id }) => {
            const prefix = this.sessionPrefixes.get(id);
            const more = action?.kind === 'sessions.more' && action.workspaceId === id;
            if (
              prefix &&
              !more &&
              prefix.sessions.every((s) => byId.get(s.id)?.workspaceId === id)
            ) {
              const sessions = prefix.sessions.map((s) => byId.get(s.id)!);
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

  private async readWorkspaces(
    client: DirectoryClient,
    storeId: string,
    signal: AbortSignal,
    action?: NativeDirectoryPageAction,
  ) {
    const seed =
      action?.kind === 'workspaces.more' && this.workspacePrefix?.page.nextAfterSeq
        ? this.workspacePrefix
        : undefined;
    const workspaces: NativeDirectory['workspaces'] = seed?.workspaces.slice() ?? [];
    let workspacePage = seed?.page;
    do {
      workspacePage = await client.listWorkspaceDirectory(
        {
          storeId,
          limit: Math.min(200, this.workspaceLimit - workspaces.length),
          ...(workspacePage?.nextAfterSeq
            ? { afterSeq: workspacePage.nextAfterSeq, upperSeq: workspacePage.upperSeq }
            : {}),
        },
        { signal },
      );
      workspaces.push(...workspacePage.items.map((item) => item.workspace));
    } while (workspacePage.nextAfterSeq && workspaces.length < this.workspaceLimit);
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
    for (let attempt = 0; ; attempt++) {
      const seed = attempt === 0 && prefix?.page.nextAfterSeq ? prefix : undefined;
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
          sessions.push(
            ...page.items.map((item) => ({
              ...item.session,
              activity: item.activity,
              ...(item.worktreeSource ? { worktreeSource: item.worktreeSource } : {}),
            })),
          );
        } while (page.nextAfterSeq && sessions.length < count);
        if (this.expanded.has(workspaceId))
          this.sessionPrefixes.set(workspaceId, { sessions, page });
        return {
          workspaceId,
          sessions,
          more: page.nextAfterSeq !== null,
          cursor: page.snapshotCursor,
        };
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
