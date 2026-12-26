import { afterEach, expect, test } from 'bun:test';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { watch } from 'node:fs';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Workspace } from '@kite-ai/client';
import {
  persistentWorktreeDirectory,
  worktreeFixtureHome,
} from '../../../../tests/fixtures/worktree-filesystem';
import type { ExecutionRoot } from '../../electron/git-thread-protocol';
import { NativeProcessOwner } from '../../electron/native-processes';
import { NativeWorkspaceChanges } from '../../electron/workspace-changes';
import type {
  NativeWorkspaceChangeEvent,
  NativeWorkspaceReviewRequest,
} from '../../src/workspace-changes-bridge';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(
  onGit?: (cwd: string, args: readonly string[], child: ChildProcess) => void,
  watchOptions: ConstructorParameters<typeof NativeWorkspaceChanges>[5] = {},
  startupFixture?: string,
  durableFixture?: string,
) {
  const root =
    startupFixture ??
    durableFixture ??
    (await realpath(await mkdtemp(join(tmpdir(), 'kite-current-root-'))));
  if (!startupFixture && !durableFixture)
    cleanup.push(() => rm(root, { recursive: true, force: true }));
  const protectedRoot = startupFixture && join(homedir(), '.kite-code');
  const startupRoot = protectedRoot && join(protectedRoot, 'worktrees');
  const source = join(root, 'source');
  const target = startupRoot
    ? join(startupRoot, `worktree-${'a'.repeat(64)}`)
    : join(root, 'target');
  if (startupRoot) await mkdir(startupRoot, { recursive: true });
  await mkdir(source);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: source, stdio: 'pipe' });
  git('init');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Execution root fixture');
  await writeFile(join(source, 'same.txt'), 'base\n');
  git('add', '.');
  git('commit', '-m', 'base');
  git('worktree', 'add', '--detach', target, 'HEAD');
  await writeFile(join(source, 'same.txt'), 'source content\n');
  await writeFile(join(target, 'same.txt'), 'target content\n');
  const scope = {
    generation: 1,
    viewSelection: 1,
    storeId: 'store',
    sessionId: 'session',
    workspaceId: 'workspace',
  };
  let selected = { rootUri: pathToFileURL(source).href, revision: '0' };
  let read: (signal: AbortSignal) => Promise<ExecutionRoot> = async () => selected;
  let statusReads = 0;
  let hasSelection = true;
  const processes = new NativeProcessOwner((command, args, options) => {
    if (args.includes('--porcelain=v1')) statusReads++;
    const child = spawn(command, [...args], options);
    onGit?.(String(options.cwd), args, child);
    return child;
  });
  cleanup.push(() => processes.close());
  const events: NativeWorkspaceChangeEvent[] = [];
  const owner = new NativeWorkspaceChanges(
    () => (hasSelection ? { ...scope } : undefined),
    () => ({ rootUri: pathToFileURL(source).href }) as Workspace,
    protectedRoot ? [protectedRoot] : [],
    processes,
    (event) => events.push(event),
    watchOptions,
    async (requested, signal) => {
      expect(requested).toMatchObject(scope);
      return read(signal);
    },
  );
  cleanup.push(async () => {
    owner.releaseProjects();
    owner.release();
  });
  return {
    owner,
    events,
    scope,
    source,
    target,
    startupRoot,
    head: () => git('rev-parse', 'HEAD').toString().trim(),
    current: () => selected,
    statusReads: () => statusReads,
    showSelection(value: boolean) {
      hasSelection = value;
    },
    list: (readId = 'list', review?: NativeWorkspaceReviewRequest) =>
      owner.list({ generation: 1, viewSelection: 1, readId, review }),
    select(path: string, revision: string, notify = true) {
      selected = { rootUri: pathToFileURL(path).href, revision };
      if (notify) owner.invalidateExecutionRoot();
    },
    readWith(value: typeof read) {
      read = value;
    },
  };
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 15000;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(check()).toBe(true);
}

test('an unchanged reopen reuses the page and one changed file is the only line-count input', async () => {
  const listeners = new Map<string, Set<(event: string, name: string) => void>>();
  const fakeWatch = ((
    path: string,
    _options: unknown,
    listen: (event: string, name: string) => void,
  ) => {
    const active = listeners.get(path) ?? new Set<typeof listen>();
    active.add(listen);
    listeners.set(path, active);
    return Object.assign(new EventEmitter(), { close: () => active.delete(listen) });
  }) as unknown as typeof watch;
  const commands: string[][] = [];
  const f = await fixture((_cwd, args) => commands.push([...args]), {
    watch: fakeWatch,
    recursive: true,
    debounceMs: 30000,
    maxWaitMs: 30000,
  });
  await writeFile(join(f.source, 'untouched.txt'), 'kept\n');
  f.owner.initializeProjects([{ id: f.scope.workspaceId, rootUri: pathToFileURL(f.source).href }]);
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 2);
  const first = await f.list('first');
  expect(first.lineTotals).toEqual({ added: 2, removed: 1 });
  f.owner.close('first');
  const before = commands.length;
  const reopened = await f.owner.list({
    generation: 1,
    viewSelection: 1,
    readId: 'reopened',
    knownReadId: 'first',
  });
  expect(reopened).toMatchObject({
    observationBinding: true,
    reusedReadId: 'first',
    entries: [],
    lineTotals: { added: 2, removed: 1 },
  });
  expect(commands).toHaveLength(before);
  await expect(f.owner.detail('late', first.entries[0]!.changeId, 'first')).rejects.toThrow(
    'stale',
  );
  await expect(f.owner.detail('missing-origin', first.entries[0]!.changeId)).rejects.toThrow(
    'stale',
  );
  f.owner.close('reopened');

  await writeFile(join(f.source, 'same.txt'), 'one\ntwo\nthree\n');
  for (const listen of listeners.get(f.source) ?? []) listen('change', 'same.txt');
  const changed = await f.list('changed');
  expect(changed.lineTotals).toEqual({ added: 4, removed: 1 });
  expect(changed.entries.find(({ path }) => path === 'untouched.txt')?.lineCounts).toEqual({
    added: 1,
    removed: 0,
  });
  expect(
    commands
      .slice(before)
      .filter((args) => args.includes('--numstat'))
      .map((args) => args.slice(args.indexOf('--') + 1)),
  ).toEqual([['same.txt']]);
}, 45_000);

test('switching between sessions in the same watched directory reuses its verified summary', async () => {
  let gitStarts = 0;
  const f = await fixture(() => gitStarts++);
  const rootUri = pathToFileURL(f.source).href;
  f.owner.initializeProjects([{ id: f.scope.workspaceId, rootUri }]);
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 1);
  await new Promise((resolve) => setTimeout(resolve, 1050));
  const before = gitStarts;

  f.owner.releaseSelection(true);
  f.scope.sessionId = 'other-session';
  f.scope.viewSelection++;
  await f.owner.prepareSelectedBranch();
  expect(f.owner.selectedOverview()).toMatchObject({
    executionRootUri: rootUri,
    lineTotals: { added: 1, removed: 1 },
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(gitStarts).toBe(before);
}, 45_000);

test('switching sessions aborts old Git totals and rechecks only the verified target directory', async () => {
  const started = Promise.withResolvers<string>();
  const killed: string[] = [];
  const readsDuringSwitch: string[] = [];
  let switching = false;
  const f = await fixture((cwd, args, child) => {
    if (switching) readsDuringSwitch.push(cwd);
    if (!args.includes('--numstat')) return;
    const kill = child.kill.bind(child);
    child.kill = (signal) => {
      killed.push(cwd);
      return kill(signal);
    };
    started.resolve(cwd);
  });
  await writeFile(join(f.target, 'same.txt'), 'target one\ntarget two\ntarget three\n');
  f.owner.initializeProjects([{ id: f.scope.workspaceId, rootUri: pathToFileURL(f.source).href }]);
  await f.owner.prepareSelectedBranch();
  expect(await started.promise).toBe(f.source);

  switching = true;
  f.owner.releaseSelection();
  f.scope.sessionId = 'target-session';
  f.scope.viewSelection++;
  f.select(f.target, '1', false);
  expect(f.owner.selectedOverview()).toBeUndefined();
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 3);
  expect(killed).toEqual([f.source]);
  expect(new Set(readsDuringSwitch)).toEqual(new Set([f.target]));
  expect(f.owner.selectedOverview()).toMatchObject({
    executionRootUri: pathToFileURL(f.target).href,
    executionRootRevision: '1',
    lineTotals: { added: 3, removed: 1 },
  });

  switching = false;
  f.owner.releaseSelection();
  f.scope.sessionId = 'session';
  f.scope.viewSelection++;
  f.select(f.source, '0', false);
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 1);
  expect(f.owner.selectedOverview()).toMatchObject({
    executionRootUri: pathToFileURL(f.source).href,
    executionRootRevision: '0',
    lineTotals: { added: 1, removed: 1 },
  });
}, 45_000);

test('project initialization reads Git before a session exists and shares status across sessions', async () => {
  const f = await fixture();
  const rootUri = pathToFileURL(f.source).href;
  f.showSelection(false);
  f.owner.initializeProjects([{ id: f.scope.workspaceId, rootUri }]);
  await until(() => f.statusReads() === 1);
  expect(f.owner.selectedOverview()).toBeUndefined();

  f.showSelection(true);
  await until(() => f.owner.selectedOverview()?.count === 1);
  expect(f.owner.selectedOverview()).toMatchObject({
    repository: true,
    executionRootUri: rootUri,
    lineTotals: { added: 1, removed: 1 },
  });
  f.scope.sessionId = 'another-session';
  f.scope.viewSelection++;
  await until(() => f.owner.selectedOverview()?.count === 1);
  expect(f.statusReads()).toBe(1);

  await writeFile(join(f.source, 'second-source.txt'), 'source\n');
  await until(() => f.owner.selectedOverview()?.count === 2);
  expect(f.owner.selectedOverview()?.lineTotals).toEqual({ added: 2, removed: 1 });
  await writeFile(join(f.target, 'only-in-linked.txt'), 'linked\nsecond linked line\n');
  f.select(f.target, '1');
  expect(f.owner.selectedOverview()).toBeUndefined();
  await until(() => {
    const status = f.owner.selectedOverview();
    return status?.executionRootUri === pathToFileURL(f.target).href && status.count === 2;
  });
  expect(f.owner.selectedOverview()).toMatchObject({
    repository: true,
    count: 2,
    detached: true,
    lineTotals: { added: 3, removed: 1 },
  });
  expect(f.statusReads()).toBeGreaterThanOrEqual(3);
  f.owner.releaseProjects();
  expect(f.owner.selectedOverview()).toBeUndefined();
}, 30000);

test('a deferred worktree refresh preserves the last verified project totals', async () => {
  const f = await fixture();
  await Promise.all(
    Array.from({ length: 100 }, (_, index) => writeFile(join(f.source, `new-${index}`), 'new\n')),
  );
  f.owner.initializeProjects([{ id: f.scope.workspaceId, rootUri: f.current().rootUri }]);
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 101);
  await writeFile(join(f.source, 'same.txt'), 'edited\nsecond line\n');

  const page = await f.owner.list({ generation: 1, viewSelection: 1, readId: 'deferred' }, true);
  expect(page.lineStatsPending).toBe(true);
  expect(f.owner.selectedOverview()?.lineTotals).toEqual({ added: 101, removed: 1 });
  const stats = await f.owner.lineStats(page.readId);
  expect(stats.lineTotals).toEqual({ added: 102, removed: 1 });
  expect(f.owner.selectedOverview()?.lineTotals).toEqual(stats.lineTotals);
}, 30000);

test('Git branch publishes before status and a visible list supplies the project count', async () => {
  const f = await fixture();
  f.owner.initializeProjects([{ id: f.scope.workspaceId, rootUri: f.current().rootUri }]);
  await f.owner.prepareSelectedBranch();
  expect(f.owner.selectedOverview()?.branch).toBeDefined();
  expect(f.owner.selectedOverview()?.count).toBeUndefined();
  expect(f.statusReads()).toBe(0);
  await until(() => f.owner.selectedOverview()?.count === 1);

  const initial = await f.list('visible');
  expect(initial.entries).toHaveLength(1);
  const reads = f.statusReads();
  await writeFile(join(f.source, 'visible-tree-update.txt'), 'new\n');
  await until(() => f.events.some((event) => event.readId === 'visible' && !event.reset));
  const refreshed = await f.list('visible-refresh');
  expect(refreshed.entries).toHaveLength(2);
  expect(f.owner.selectedOverview()).toMatchObject({
    count: 2,
    executionRootRevision: '0',
    lineTotals: { added: 2, removed: 1 },
  });
  expect(f.statusReads()).toBe(reads + 1);
  const commit = await f.list('visible-commit', {
    comparison: { kind: 'commit', id: f.head() },
    historyLimit: 100,
  });
  expect(commit.lineTotals).toEqual({ added: 1, removed: 0 });
  expect(f.owner.selectedOverview()).toMatchObject({
    count: 2,
    lineTotals: { added: 2, removed: 1 },
  });
}, 30000);

const startupRootSummary =
  'startup worktree keeps Git summary and details on its exact private checkout';
test(startupRootSummary, async () => {
  const isolated = process.env.KITE_TEST_STARTUP_SUMMARY_ROOT;
  if (!isolated) {
    const root = persistentWorktreeDirectory('desktop-startup-worktree-summary-');
    const { env } = worktreeFixtureHome(root);
    const child = Bun.spawn(
      [
        process.execPath,
        'test',
        import.meta.path,
        '--test-name-pattern',
        `^${startupRootSummary}$`,
      ],
      {
        env: { ...env, KITE_TEST_STARTUP_SUMMARY_ROOT: root },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(status, `${stdout}\n${stderr}`).toBe(0);
    expect(stderr).toMatch(/\b1 pass\b/);
    return;
  }

  expect(await realpath(homedir())).toBe(join(isolated, 'home'));
  const f = await fixture(undefined, {}, isolated);
  const sourceUri = pathToFileURL(f.source).href;
  const targetUri = pathToFileURL(f.target).href;
  await writeFile(join(f.target, 'worktree-only.txt'), 'target note\ntarget line two\n');
  f.select(f.target, '1');
  f.owner.initializeProjects([{ id: f.scope.workspaceId, rootUri: sourceUri }]);
  await f.owner.prepareSelectedBranch();
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 3);
  expect(f.owner.selectedOverview()).toMatchObject({
    executionRootUri: targetUri,
    executionRootRevision: '1',
    repository: true,
    detached: true,
    count: 2,
    lineTotals: { added: 3, removed: 1 },
  });
  await writeFile(join(f.target, 'later.txt'), 'later edit\n');
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 4);
  expect(f.owner.selectedOverview()?.count).toBe(3);

  const page = await f.list('startup');
  expect(page.executionRootUri).toBe(targetUri);
  expect(page.entries.map(({ path }) => path).sort()).toEqual([
    'later.txt',
    'same.txt',
    'worktree-only.txt',
  ]);
  const entry = page.entries.find(({ path }) => path === 'same.txt')!;
  const diff = await f.owner.detail('startup-detail', entry.changeId, 'startup');
  expect(diff.text).toContain('+target content');
  expect(diff.text).not.toContain('source content');

  f.select(f.source, '2');
  await expect(f.owner.detail('expired-startup-detail', entry.changeId, 'startup')).rejects.toThrow(
    'workspace_changes_stale',
  );
  const sourcePage = await f.list('source');
  await until(() => f.owner.selectedOverview()?.lineTotals?.added === 1);
  expect(f.owner.selectedOverview()).toMatchObject({
    executionRootUri: sourceUri,
    executionRootRevision: '2',
    repository: true,
    count: 1,
    lineTotals: { added: 1, removed: 1 },
  });
  expect(f.owner.selectedOverview()?.detached).toBeUndefined();
  expect(sourcePage.entries.map(({ path }) => path)).toEqual(['same.txt']);

  if (process.platform === 'win32') {
    const legacy = join(f.startupRoot!, 'new-conversation', `worktree-${'d'.repeat(64)}`);
    await mkdir(dirname(legacy));
    execFileSync('git', ['worktree', 'add', '--detach', legacy, 'HEAD'], {
      cwd: f.source,
      stdio: 'pipe',
    });
    await writeFile(join(legacy, 'legacy-edit.txt'), 'old checkout edit\n');
    f.select(legacy, '3');
    const legacyPage = await f.list('legacy-startup');
    expect(legacyPage.executionRootUri).toBe(pathToFileURL(legacy).href);
    expect(legacyPage.entries.map(({ path }) => path)).toEqual(['legacy-edit.txt']);
  }

  // An ordinary Git repository with a matching directory name has no managed checkout access.
  const privateRepo = join(f.startupRoot!, `worktree-${'b'.repeat(64)}`);
  await mkdir(privateRepo);
  execFileSync('git', ['init'], { cwd: privateRepo, stdio: 'pipe' });
  f.select(privateRepo, '4');
  await expect(f.list('private-repo')).rejects.toThrow(/workspace_changes_(protected|unsafe)_root/);

  const foreignSource = join(isolated, 'foreign-source');
  const foreignWorktree = join(f.startupRoot!, `worktree-${'c'.repeat(64)}`);
  execFileSync('git', ['clone', '--local', '--no-hardlinks', f.source, foreignSource], {
    stdio: 'pipe',
  });
  execFileSync('git', ['worktree', 'add', '--detach', foreignWorktree, 'HEAD'], {
    cwd: foreignSource,
    stdio: 'pipe',
  });
  f.select(foreignWorktree, '5');
  await expect(f.list('foreign-checkout')).rejects.toThrow(
    /workspace_changes_(protected|unsafe)_root/,
  );
}, 45000);

test('session use and exit read the selected worktree while workspace membership stays fixed', async () => {
  const f = await fixture();
  const initial = await f.list();
  const entry = initial.entries[0]!;
  expect((await f.owner.detail('source-detail', entry.changeId)).text).toContain('+source content');
  f.select(f.target, '1');
  expect(f.events.at(-1)).toMatchObject({ reset: true, readId: 'list', scope: f.scope });
  await expect(f.owner.detail('stale-source', entry.changeId)).rejects.toThrow(
    'workspace_changes_stale',
  );
  const worktree = await f.list('worktree-list');
  expect(worktree.scope).toEqual(initial.scope);
  expect(initial.executionRootUri).toBe(pathToFileURL(f.source).href);
  expect(worktree.executionRootUri).toBe(pathToFileURL(f.target).href);
  const targetText = (await f.owner.detail('target-detail', worktree.entries[0]!.changeId)).text;
  expect(targetText).toContain('+target content');
  expect(targetText).not.toContain('+source content');
  f.select(f.source, '2');
  await expect(f.owner.detail('stale-target', worktree.entries[0]!.changeId)).rejects.toThrow(
    'workspace_changes_stale',
  );
  const returned = await f.list('returned-list');
  expect(returned.scope).toEqual(initial.scope);
  expect((await f.owner.detail('returned-detail', returned.entries[0]!.changeId)).text).toContain(
    '+source content',
  );
});

test('related checkout rejects an expired comparison and recovers after its current branch ref returns', async () => {
  const f = await fixture(
    undefined,
    {},
    undefined,
    persistentWorktreeDirectory('related-git-changes-'),
  );
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const identity = async (path: string) => {
    const stat = await lstat(path, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  };
  const commonDir = join(f.source, '.git');
  const checkout = {
    identity: await identity(f.target),
    commonDir,
    commonIdentity: await identity(commonDir),
  };
  f.readWith(async () => ({
    rootUri: pathToFileURL(f.target).href,
    revision: 'worktree',
    checkout,
  }));
  const list = (readId: string, comparison: NativeWorkspaceReviewRequest['comparison']) =>
    f.owner.list({
      side: 'worktree',
      generation: 1,
      viewSelection: 1,
      readId,
      review: { comparison, historyLimit: 100 },
    });
  const compare = { kind: 'branch', ref: 'refs/heads/compare' } as const;
  const uncommitted = { kind: 'worktree' } as const;
  git(f.source, 'branch', 'compare', 'HEAD');
  const old = await list('compare', compare);
  expect(old).toMatchObject({ side: 'worktree', detached: true, totalCount: 1 });
  expect((await f.owner.detail('old-detail', old.entries[0]!.changeId)).text).toContain(
    '+target content',
  );
  git(f.source, 'branch', '-D', 'compare');
  await expect(f.owner.detail('deleted-ref-detail', old.entries[0]!.changeId)).rejects.toThrow(
    'workspace_changes_stale',
  );
  const missing = await list('comparison-missing', compare);
  expect(missing.review?.error).toBe('branch_unavailable');
  expect(missing.entries).toEqual([]);
  expect(missing.totalCount).toBeUndefined();
  expect(await list('uncommitted', uncommitted)).toMatchObject({ detached: true, totalCount: 1 });

  git(f.target, 'symbolic-ref', 'HEAD', 'refs/heads/recovered');
  const unresolved = await list('unresolved', uncommitted);
  expect(unresolved).toMatchObject({
    repository: true,
    branch: 'recovered',
    headUnavailable: true,
    entries: [],
  });
  expect(unresolved.totalCount).toBeUndefined();
  git(f.source, 'branch', 'recovered', 'HEAD');
  const recovered = await list('recovered', uncommitted);
  expect(recovered).toMatchObject({ branch: 'recovered', totalCount: 1 });
  expect(recovered.headUnavailable).toBeUndefined();
  expect((await f.owner.detail('new-detail', recovered.entries[0]!.changeId)).text).toContain(
    '+target content',
  );
});

test('A to B to A while detail is reading rejects the old epoch even before the event arrives', async () => {
  const f = await fixture();
  const page = await f.list();
  let reads = 0;
  f.readWith(async () => {
    if (++reads === 2) {
      f.select(f.target, '1', false);
      f.select(f.source, '2', false);
    }
    return f.current();
  });
  await expect(f.owner.detail('detail', page.entries[0]!.changeId)).rejects.toThrow(
    'workspace_changes_stale',
  );
  expect(f.events.at(-1)).toMatchObject({ reset: true, readId: 'list' });
  await expect(f.owner.detail('old-entry', page.entries[0]!.changeId)).rejects.toThrow(
    'workspace_changes_stale',
  );
});

test('root invalidation aborts an in-flight list and cannot publish its late result', async () => {
  const f = await fixture();
  const original = f.current();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let first = true;
  let signal!: AbortSignal;
  f.readWith(async (abort) => {
    if (first) {
      first = false;
      signal = abort;
      entered();
      await gate;
      return original;
    }
    return f.current();
  });
  const pending = f.list('old-list');
  await started;
  f.select(f.target, '1');
  expect(signal.aborted).toBe(true);
  const fresh = await f.list('new-list');
  release();
  await expect(pending).rejects.toThrow('workspace_changes_stale');
  expect((await f.owner.detail('new-detail', fresh.entries[0]!.changeId)).text).toContain(
    '+target content',
  );
});

test('an unavailable trusted execution root never falls back to the source workspace', async () => {
  const f = await fixture();
  f.readWith(async () => {
    throw Error('execution_root_changed');
  });
  await expect(f.list()).rejects.toThrow('execution_root_changed');
  f.readWith(async () => f.current());
  const page = await f.list('recovered');
  expect((await f.owner.detail('detail', page.entries[0]!.changeId)).text).toContain(
    '+source content',
  );
});

test('a refreshed list that first discovers a new root resets same-path cached content', async () => {
  const f = await fixture();
  await f.list();
  f.owner.release();
  f.select(f.target, '1', false);
  await expect(f.list('refresh')).rejects.toThrow('workspace_changes_stale');
  expect(f.events.at(-1)).toMatchObject({ reset: true, readId: 'refresh' });
  const page = await f.list('after-reset');
  expect((await f.owner.detail('detail', page.entries[0]!.changeId)).text).toContain(
    '+target content',
  );
});

test('a root change replayed after disconnect still resets the previous displayed root', async () => {
  const f = await fixture();
  await f.list();
  f.owner.release();
  f.select(f.target, '1', false);
  await expect(f.list('reconnected')).rejects.toThrow('workspace_changes_stale');
  expect(f.events.at(-1)).toMatchObject({ reset: true, readId: 'reconnected' });
  const page = await f.list('after-reset');
  expect((await f.owner.detail('detail', page.entries[0]!.changeId)).text).toContain(
    '+target content',
  );
});
