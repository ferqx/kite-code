import { dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  NativeWorkspaceChangeDetail,
  NativeWorkspaceChangeEvent,
  NativeWorkspaceChangeLineStats,
  NativeWorkspaceChangePage,
  NativeWorkspaceChangeRequest,
  NativeWorkspaceChangeScope,
  NativeWorkspaceChangeTarget,
  NativeWorkspaceGitStatus,
} from '../src/workspace-changes-bridge';
import type { BranchListing, BranchSnapshot } from './git';
import {
  type ExecutionRoot,
  type GitCommand,
  type GitResult,
  type GitWorkerInput,
  type GitWorkerOutput,
  type GitWorkspace,
  gitScopeKey,
} from './git-thread-protocol';

export class NativeGitThread {
  private worker?: Worker;
  private closed = false;
  private nextId = 0;
  private rootObservation = 0;
  private workspaces: readonly GitWorkspace[] = [];
  private warmProjects = false;
  private lastScope?: string;
  private overview?: NativeWorkspaceGitStatus;
  private revision?: string;
  private readonly pending = new Map<number, ReturnType<typeof Promise.withResolvers<GitResult>>>();
  private readonly rootReads = new Map<number, AbortController>();
  private readonly current: () => NativeWorkspaceChangeScope | undefined;
  private readonly protectedRoots: readonly string[];
  private readonly executionRoot: (
    scope: NativeWorkspaceChangeScope,
    signal: AbortSignal,
  ) => Promise<ExecutionRoot>;
  private readonly changed: (event: NativeWorkspaceChangeEvent) => void;
  private readonly overviewChanged: () => void;
  private readonly workerPath: string;
  private readonly relatedRoot?: (
    scope: NativeWorkspaceChangeScope,
    side: NativeWorkspaceChangeTarget,
    signal: AbortSignal,
  ) => Promise<ExecutionRoot>;
  private readonly relatedScope?: NativeGitThread['current'];

  constructor(
    current: NativeGitThread['current'],
    protectedRoots: NativeGitThread['protectedRoots'],
    executionRoot: NativeGitThread['executionRoot'],
    changed: NativeGitThread['changed'],
    overviewChanged: NativeGitThread['overviewChanged'],
    workerPath?: string,
    relatedRoot?: NativeGitThread['relatedRoot'],
    relatedScope?: NativeGitThread['current'],
  ) {
    this.current = current;
    this.protectedRoots = protectedRoots;
    this.executionRoot = executionRoot;
    this.changed = changed;
    this.overviewChanged = overviewChanged;
    this.relatedRoot = relatedRoot;
    this.relatedScope = relatedScope;
    this.workerPath =
      workerPath ??
      (process.versions.bun
        ? join(__dirname, 'git-worker.ts')
        : resolve(dirname(process.argv[1] ?? ''), 'git-worker.cjs'));
  }

  private start() {
    if (this.closed) throw Error('native_git_worker_closed');
    if (this.worker) return this.worker;
    const worker = new Worker(this.workerPath, {
      workerData: { protectedRoots: this.protectedRoots },
      env: { ...process.env, PATH: process.env.PATH ?? process.env.Path ?? '/usr/bin:/bin' },
    });
    this.worker = worker;
    worker.on('message', (message: GitWorkerOutput) => {
      if (this.worker === worker) this.receive(worker, message);
    });
    const exit = (cause?: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.overview = undefined;
      this.revision = undefined;
      this.lastScope = undefined;
      for (const pending of this.pending.values())
        pending.reject(Error('native_git_worker_unavailable', { cause }));
      this.pending.clear();
      for (const read of this.rootReads.values()) read.abort();
      this.rootReads.clear();
      if (!this.closed) this.overviewChanged();
    };
    worker.on('error', exit);
    worker.on('exit', () => exit());
    worker.unref();
    this.post(worker, {
      kind: 'command',
      rootObservation: this.rootObservation,
      scope: this.current(),
      relatedScope: this.relatedScope?.(),
      command: { method: 'projects', workspaces: this.workspaces, warm: this.warmProjects },
    });
    return worker;
  }

  private post(worker: Worker, input: GitWorkerInput) {
    worker.postMessage(input);
  }

  private receive(worker: Worker, message: GitWorkerOutput) {
    switch (message.kind) {
      case 'result': {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (!this.pending.size && !this.closed) worker.unref();
        if (message.error) pending?.reject(Error(message.error));
        else pending?.resolve(message.result);
        return;
      }
      case 'event':
        if (
          gitScopeKey(message.event.scope) === gitScopeKey(this.current()) ||
          gitScopeKey(message.event.scope) === gitScopeKey(this.relatedScope?.())
        )
          this.changed(message.event);
        return;
      case 'overview': {
        const scope = gitScopeKey(message.scope);
        if (
          message.rootObservation !== this.rootObservation ||
          scope !== gitScopeKey(this.current())
        )
          return;
        const revision = JSON.stringify(message.overview);
        if (this.revision === revision && this.lastScope === scope) return;
        this.lastScope = scope;
        this.revision = revision;
        this.overview = message.overview;
        this.overviewChanged();
        return;
      }
      case 'cancelExecutionRoot':
        this.rootReads.get(message.id)?.abort();
        return;
      case 'executionRoot':
        void this.readRoot(worker, message);
    }
  }

  private async readRoot(
    worker: Worker,
    { id, scope, side }: Extract<GitWorkerOutput, { kind: 'executionRoot' }>,
  ) {
    const abort = new AbortController();
    this.rootReads.set(id, abort);
    const rootObservation = this.rootObservation;
    const check = () => {
      abort.signal.throwIfAborted();
      if (
        rootObservation !== this.rootObservation ||
        gitScopeKey(scope) !== gitScopeKey(side ? this.relatedScope?.() : this.current())
      )
        throw Error('workspace_changes_stale');
    };
    try {
      check();
      const root = side
        ? await this.relatedRoot?.(scope, side, abort.signal)
        : await this.executionRoot(scope, abort.signal);
      if (!root) throw Error('workspace_changes_related_unavailable');
      check();
      if (this.worker === worker) this.post(worker, { kind: 'executionRoot', id, root });
    } catch (error) {
      if (this.worker === worker)
        this.post(worker, {
          kind: 'executionRoot',
          id,
          error: error instanceof Error ? error.message : String(error),
        });
    } finally {
      // A restarted worker can reuse a request ID before this read settles.
      if (this.rootReads.get(id) === abort) this.rootReads.delete(id);
    }
  }

  private async request<T extends GitResult>(command: GitCommand): Promise<T> {
    const worker = this.start();
    const id = ++this.nextId;
    const scope = this.current();
    const relatedScope = this.relatedScope?.();
    const related = 'side' in command && !!command.side;
    const rootObservation = this.rootObservation;
    const pending = Promise.withResolvers<GitResult>();
    this.pending.set(id, pending);
    worker.ref();
    try {
      this.post(worker, { kind: 'command', rootObservation, id, scope, relatedScope, command });
      const result = await pending.promise;
      if (
        command.method.startsWith('workspaceChanges.') &&
        (rootObservation !== this.rootObservation ||
          gitScopeKey(related ? relatedScope : scope) !==
            gitScopeKey(related ? this.relatedScope?.() : this.current()))
      )
        throw Error('workspace_changes_stale');
      return result as T;
    } finally {
      this.pending.delete(id);
      if (!this.pending.size && !this.closed) worker.unref();
    }
  }

  private notify(command: GitCommand) {
    if (this.worker && !this.closed)
      this.post(this.worker, {
        kind: 'command',
        rootObservation: this.rootObservation,
        scope: this.current(),
        relatedScope: this.relatedScope?.(),
        command,
      });
  }

  initializeProjects(workspaces: readonly GitWorkspace[], warm = true) {
    this.workspaces = workspaces;
    this.warmProjects = warm;
    const ready = this.worker;
    if (ready) this.notify({ method: 'projects', workspaces, warm });
    else if (warm && workspaces.length && !this.closed) {
      try {
        this.start();
      } catch {
        /* Selection remains usable if Git is unavailable. */
      }
    }
  }
  releaseProjects() {
    this.initializeProjects([]);
  }
  releaseSelection(keepWatch = false) {
    this.lastScope = undefined;
    this.overview = undefined;
    this.revision = undefined;
    this.notify({ method: 'selection.release', keepWatch });
  }
  async invalidateExecutionRoot() {
    this.rootObservation++;
    for (const read of this.rootReads.values()) read.abort();
    this.overview = undefined;
    this.revision = undefined;
    if (this.worker) await this.request<undefined>({ method: 'selection.invalidate' });
  }
  selectedOverview() {
    const scope = gitScopeKey(this.current());
    if (this.lastScope !== scope) {
      this.lastScope = scope;
      this.overview = undefined;
      this.revision = undefined;
      this.notify({ method: 'selection.observe' });
    }
    return this.overview;
  }
  prepareSelectedBranch() {
    return this.request<undefined>({ method: 'selection.prepare' });
  }
  list(input: Extract<NativeWorkspaceChangeRequest, { method: 'workspaceChanges.list' }>) {
    return this.request<NativeWorkspaceChangePage>(input);
  }
  lineStats(generation: number, readId: string, side?: NativeWorkspaceChangeTarget) {
    return this.request<NativeWorkspaceChangeLineStats>({
      method: 'workspaceChanges.lineStats',
      generation,
      readId,
      side,
    });
  }
  detail(
    generation: number,
    readId: string,
    changeId: string,
    observationId?: string,
    side?: NativeWorkspaceChangeTarget,
  ) {
    return this.request<NativeWorkspaceChangeDetail>({
      method: 'workspaceChanges.detail',
      generation,
      readId,
      changeId,
      listReadId: observationId,
      side,
    });
  }
  closeRead(generation: number, readId: string, side?: NativeWorkspaceChangeTarget) {
    this.notify({ method: 'workspaceChanges.close', generation, readId, side });
  }
  listBranches(path: string) {
    return this.request<BranchListing>({ method: 'branch.list', path });
  }
  queryBranch(path: string) {
    return this.request<BranchSnapshot>({ method: 'branch.query', path });
  }
  switchBranch(path: string, target: string, expected: BranchSnapshot) {
    return this.request<BranchSnapshot>({ method: 'branch.switch', path, target, expected });
  }
  githubUrl(path: string) {
    return this.request<string | undefined>({ method: 'github.url', path });
  }
  async close() {
    const worker = this.worker;
    const exited = worker && new Promise<void>((resolve) => worker.once('exit', () => resolve()));
    const stopped = worker ? this.request<undefined>({ method: 'shutdown' }) : undefined;
    this.closed = true;
    await stopped;
    await exited;
  }
}
