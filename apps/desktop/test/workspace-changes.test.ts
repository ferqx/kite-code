import { afterEach, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, type watch } from 'node:fs';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Workspace } from '@kite-ai/client';
import { NativeProcessOwner } from '../electron/native-processes';
import { NativeWorkspaceChanges } from '../electron/workspace-changes';
import type {
  NativeWorkspaceChangeEvent,
  NativeWorkspaceComparison,
} from '../src/workspace-changes-bridge';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const clean of cleanup.splice(0).reverse()) await clean();
});
async function setup(
  repository = true,
  watchOptions?: ConstructorParameters<typeof NativeWorkspaceChanges>[5],
  spawnChild?: ConstructorParameters<typeof NativeProcessOwner>[0],
) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'kite-workspace-changes-')));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'workspace');
  const home = join(directory, 'home');
  const emptyConfig = join(home, 'empty.gitconfig');
  await mkdir(root);
  await mkdir(home);
  await writeFile(emptyConfig, '');
  const fixtureHome = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home };
  const execGit = (cwd: string, args: string[], input?: string) =>
    execFileSync('git', args, {
      cwd,
      input,
      stdio: 'pipe',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...fixtureHome,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: emptyConfig,
        GIT_ATTR_NOSYSTEM: '1',
      },
    }).toString();
  const git = (...args: string[]) => execGit(root, args);
  const makeProcesses = (
    launch: ConstructorParameters<typeof NativeProcessOwner>[0] = (command, args, options) =>
      spawn(command, [...args], options),
    systemConfig?: string,
  ) => {
    const processes = new NativeProcessOwner((command, args, options) =>
      launch(command, args, {
        ...options,
        // Only direct fixture processes learn this environment. Keep explicit
        // production shadow settings as well as all repository-local config.
        env: {
          ...options.env,
          ...(options.env?.GIT_CONFIG_NOSYSTEM === undefined ? fixtureHome : {}),
          GIT_CONFIG_GLOBAL: options.env?.GIT_CONFIG_GLOBAL ?? emptyConfig,
          GIT_CONFIG_NOSYSTEM: options.env?.GIT_CONFIG_NOSYSTEM ?? (systemConfig ? undefined : '1'),
          GIT_CONFIG_SYSTEM: systemConfig,
        },
      }),
    );
    cleanup.push(() => processes.close());
    return processes;
  };
  if (repository) {
    git('init');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
  }
  let scope = {
    generation: 1,
    viewSelection: 1,
    storeId: 'store',
    sessionId: 'session',
    workspaceId: 'workspace',
  };
  const processes = makeProcesses(spawnChild);
  const events: NativeWorkspaceChangeEvent[] = [];
  const owner = new NativeWorkspaceChanges(
    () => scope,
    () => ({ rootUri: pathToFileURL(root).href }) as Workspace,
    [],
    processes,
    (event) => events.push(event),
    watchOptions,
  );
  cleanup.push(async () => owner.release());
  const list = () => owner.list({ generation: 1, viewSelection: 1, readId: 'read' });
  return {
    root,
    events,
    git,
    execGit,
    processes,
    makeProcesses,
    owner,
    list,
    review: (comparison: NativeWorkspaceComparison, historyLimit = 100) =>
      owner.list({
        generation: 1,
        viewSelection: 1,
        readId: 'review',
        review: { comparison, historyLimit },
      }),
    changeSelection: () => {
      scope = { ...scope, viewSelection: 2 };
    },
  };
}

test('review compares the selected branch from its common base and pins each historical diff', async () => {
  const f = await setup();
  f.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  await writeFile(join(f.root, 'shared.txt'), 'common base\n');
  f.git('add', '.');
  f.git('commit', '-m', 'Root commit');
  const root = f.git('rev-parse', 'HEAD').trim();
  f.git('checkout', '-b', 'feature');
  await writeFile(join(f.root, 'shared.txt'), 'feature commit\n');
  f.git('commit', '-am', 'Feature change');
  const feature = f.git('rev-parse', 'HEAD').trim();
  f.git('checkout', 'main');
  await writeFile(join(f.root, 'base-only.txt'), 'main only\n');
  f.git('add', '.');
  f.git('commit', '-m', 'Main moved');
  f.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  f.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  f.git('checkout', 'feature');
  await writeFile(join(f.root, 'shared.txt'), 'current working copy\n');
  await writeFile(join(f.root, 'scratch.txt'), 'untracked\n');

  const working = await f.review({ kind: 'worktree' });
  expect(working.lineTotals).toEqual({ added: 2, removed: 1 });
  expect(working.review?.branches.map(({ ref }) => ref)).toEqual([
    'refs/heads/feature',
    'refs/heads/main',
    'refs/remotes/origin/main',
  ]);
  expect(working.review?.commits.map(({ id, subject }) => [id, subject])).toEqual([
    [feature, 'Feature change'],
    [root, 'Root commit'],
  ]);
  const branch = await f.review({ kind: 'branch', ref: 'refs/remotes/origin/main' });
  expect(branch.lineTotals).toEqual({ added: 2, removed: 1 });
  expect(branch.entries.map(({ path, comparisonStatus }) => [path, comparisonStatus])).toEqual([
    ['shared.txt', 'M'],
    ['scratch.txt', 'A'],
  ]);
  expect(branch.entries.map(({ lineCounts }) => lineCounts)).toEqual([
    { added: 1, removed: 1 },
    { added: 1, removed: 0 },
  ]);
  const branchDiff = await f.owner.detail('branch-detail', branch.entries[0]!.changeId);
  expect(branchDiff.text).toContain('-common base');
  expect(branchDiff.text).toContain('+current working copy');
  expect((await f.owner.detail('new-file', branch.entries[1]!.changeId)).text).toContain(
    '+untracked',
  );

  const committed = await f.review({ kind: 'commit', id: feature });
  expect(committed.lineTotals).toEqual({ added: 1, removed: 1 });
  expect(committed.entries.map(({ path }) => path)).toEqual(['shared.txt']);
  expect(committed.entries[0]?.lineCounts).toEqual({ added: 1, removed: 1 });
  const commitDiff = await f.owner.detail('commit-detail', committed.entries[0]!.changeId);
  expect(commitDiff.text).toContain('-common base');
  expect(commitDiff.text).toContain('+feature commit');
  expect(commitDiff.text).not.toContain('current working copy');
  await expect(f.owner.detail('old-branch', branch.entries[0]!.changeId)).rejects.toThrow('stale');

  const first = await f.review({ kind: 'commit', id: root });
  expect(first.lineTotals).toEqual({ added: 1, removed: 0 });
  expect(first.entries[0]?.comparisonStatus).toBe('A');
  expect((await f.owner.detail('root-detail', first.entries[0]!.changeId)).text).toContain(
    '+common base',
  );
  const missingBranch = await f.review({ kind: 'branch', ref: 'refs/heads/missing' });
  expect(missingBranch.review?.error).toBe('branch_unavailable');
  expect(missingBranch.entries).toEqual([]);
  expect(missingBranch.lineTotals).toBeUndefined();
  expect((await f.review({ kind: 'commit', id: 'f'.repeat(40) })).review?.error).toBe(
    'commit_unavailable',
  );
}, 45_000);

test('large comparisons return the file list before exact line stats and cancel with the lease', async () => {
  const statsStarted = Promise.withResolvers<void>();
  const statsClosed: Promise<void>[] = [];
  let observeCancellation = false;
  const f = await setup(true, undefined, (command, args, options) => {
    const child = spawn(command, [...args], options);
    if (observeCancellation && args.includes('--numstat')) {
      statsClosed.push(new Promise<void>((resolve) => child.once('close', () => resolve())));
      statsStarted.resolve();
    }
    return child;
  });
  f.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  await writeFile(join(f.root, 'deleted.txt'), 'old line\nanother old line\n');
  const original = 'first\nsecond\nthird\nfourth\nfifth\nsixth\n';
  await writeFile(join(f.root, 'rename-before.txt'), original);
  f.git('add', '.');
  f.git('commit', '-m', 'Base');
  f.git('checkout', '-b', 'feature');
  const paths = Array.from(
    { length: 1_002 },
    (_, index) => `${index}-${'long name '.repeat(14)}.txt`,
  );
  await Promise.all(
    paths.map((path) => writeFile(join(f.root, path), 'first line\nsecond line\n')),
  );
  await unlink(join(f.root, 'deleted.txt'));
  await unlink(join(f.root, 'rename-before.txt'));
  await writeFile(join(f.root, 'rename-after.txt'), original.replace('sixth', 'changed'));
  f.git('add', '.');
  f.git('commit', '-m', 'Add many paths');
  await writeFile(join(f.root, 'untracked.txt'), 'one\ntwo\nthree\n');

  const input = {
    generation: 1,
    viewSelection: 1,
    readId: 'large',
    review: {
      comparison: { kind: 'branch', ref: 'refs/heads/main' } as const,
      historyLimit: 100,
    },
  };
  const page = await f.owner.list(input, true);
  expect(page.entries).toHaveLength(paths.length + 3);
  expect(page.totalCount).toBe(paths.length + 3);
  expect(page.truncated).toBe(false);
  expect(page.lineStatsPending).toBe(true);
  expect(page.lineTotals).toBeUndefined();
  expect(page.entries.every(({ lineCounts }) => lineCounts === undefined)).toBe(true);

  const pending = f.owner.lineStats(page.readId);
  expect(f.owner.lineStats(page.readId)).toBe(pending);
  const stats = await pending;
  expect(stats.lineTotals).toEqual({ added: paths.length * 2 + 4, removed: 3 });
  expect(Object.keys(stats.lineCounts)).toHaveLength(page.entries.length);
  expect(stats.lineCounts[page.entries[0]!.changeId]).toEqual({ added: 2, removed: 0 });
  const renamed = page.entries.find(({ oldPath }) => oldPath === 'rename-before.txt');
  expect(renamed?.path).toBe('rename-after.txt');
  expect(stats.lineCounts[renamed!.changeId]).toEqual({ added: 1, removed: 1 });

  const successor = await f.owner.list({ ...input, readId: 'successor' }, true);
  expect(() => f.owner.lineStats(page.readId)).toThrow('stale');
  observeCancellation = true;
  const cancelled = f.owner.lineStats(successor.readId);
  await statsStarted.promise;
  const batchesAtClose = statsClosed.length;
  f.owner.close(successor.readId);
  await expect(cancelled).rejects.toThrow('stale');
  await Promise.all(statsClosed);
  expect(statsClosed).toHaveLength(batchesAtClose);
}, 45_000);

test('review compares merge commits with their first parent', async () => {
  const f = await setup();
  f.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  f.git('commit', '--allow-empty', '-m', 'Root');
  f.git('checkout', '-b', 'side');
  await writeFile(join(f.root, 'side.txt'), 'from second parent\n');
  f.git('add', '.');
  f.git('commit', '-m', 'Side');
  f.git('checkout', 'main');
  await writeFile(join(f.root, 'main.txt'), 'already in first parent\n');
  f.git('add', '.');
  f.git('commit', '-m', 'Main');
  f.git('merge', '--no-ff', '-m', 'Merge', 'side');
  const commit = f.git('rev-parse', 'HEAD').trim();
  const page = await f.review({ kind: 'commit', id: commit });
  expect(page.entries.map(({ path }) => path)).toEqual(['side.txt']);
  expect((await f.owner.detail('merge-detail', page.entries[0]!.changeId)).text).toContain(
    '+from second parent',
  );
}, 30_000);
test('HEAD to final workspace includes staged, unstaged, untracked, deletion and rename', async () => {
  const f = await setup();
  for (const name of ['mixed', 'deleted', 'renamed', 'cancelled'])
    await writeFile(join(f.root, name), 'original\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  await writeFile(join(f.root, 'mixed'), 'staged\n');
  await writeFile(join(f.root, 'cancelled'), 'staged\n');
  f.git('add', '.');
  await writeFile(join(f.root, 'mixed'), 'final\n');
  await writeFile(join(f.root, 'cancelled'), 'original\n');
  await rm(join(f.root, 'deleted'));
  await rename(join(f.root, 'renamed'), join(f.root, 'new-name'));
  f.git('add', 'renamed', 'new-name');
  const oddName = process.platform === 'win32' ? 'odd # 文件.txt' : 'odd\nname\t.txt';
  await writeFile(join(f.root, oddName), 'untracked\n');
  const staged = f.git('diff', '--cached', '--raw');
  const originalObjects = f.git('count-objects');
  const page = await f.list();
  expect(page.lineTotals).toEqual({ added: 2, removed: 2 });
  expect(f.git('diff', '--cached', '--raw')).toBe(staged);
  expect(f.git('count-objects')).toBe(originalObjects);
  expect(page.repository).toBe(true);
  expect(page.branch).toBe(f.git('symbolic-ref', '--short', 'HEAD').trim());
  expect(page.truncated).toBe(false);
  const mixed = page.entries.find((e) => e.path === 'mixed')!;
  expect(mixed.lineCounts).toEqual({ added: 1, removed: 1 });
  expect(mixed.indexStatus).toBe('M');
  expect(mixed.worktreeStatus).toBe('M');
  const patch = await f.owner.detail('read', mixed.changeId);
  expect(patch.text).toContain('-original');
  expect(patch.text).toContain('+final');
  expect(patch.text).not.toContain('+staged');
  const cancelled = page.entries.find((e) => e.path === 'cancelled')!;
  expect(cancelled.lineCounts).toEqual({ added: 0, removed: 0 });
  expect((await f.owner.detail('read', cancelled.changeId)).text).toBe('');
  expect(
    (await f.owner.detail('read', page.entries.find((e) => e.path === 'deleted')!.changeId)).text,
  ).toContain('-original');
  const renamed = page.entries.find((e) => e.path === 'new-name')!;
  expect(renamed.oldPath).toBe('renamed');
  expect(renamed.lineCounts).toEqual({ added: 0, removed: 0 });
  expect(page.entries.find((e) => e.path === 'deleted')?.lineCounts).toEqual({
    added: 0,
    removed: 1,
  });
  expect((await f.owner.detail('read', renamed.changeId)).text).toContain('+original');
  const odd = page.entries.find((e) => e.untracked)!;
  expect(odd.path).toBe(oddName);
  expect(odd.lineCounts).toEqual({ added: 1, removed: 0 });
  expect((await f.owner.detail('read', odd.changeId)).text).toContain('+untracked');
});
test('bounded content, binary and linked parents are explicit; closed and changed selection reject', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'large'), 'a'.repeat(1048577));
  await writeFile(join(f.root, 'binary'), Buffer.from([0, 1]));
  const parent = join(f.root, 'parent');
  const moved = join(f.root, 'moved');
  await mkdir(parent);
  await writeFile(join(parent, 'file'), 'before parent moved');
  f.git('add', '--', 'parent/file');
  if (process.platform !== 'win32') await symlink(join(f.root, 'binary'), join(f.root, 'link'));
  const page = await f.list();
  expect(page.entries.find(({ path }) => path === 'large')?.lineCounts).toEqual({
    added: 1,
    removed: 0,
  });
  expect(page.entries.find(({ path }) => path === 'binary')?.lineCounts).toBeUndefined();
  await rename(parent, moved);
  await symlink(moved, parent, process.platform === 'win32' ? 'junction' : 'dir');
  cleanup.push(() => unlink(parent));
  for (const [path, reason] of [
    ['large', 'too_large'],
    ['binary', 'binary'],
    ['parent/file', 'unsupported'],
    ...(process.platform !== 'win32' ? ([['link', 'unsupported']] as const) : []),
  ] as const)
    expect(
      (await f.owner.detail('read', page.entries.find((e) => e.path === path)!.changeId)).reason,
    ).toBe(reason);
  const refreshed = await f.list();
  const displaced = refreshed.entries.find(({ path }) => path === 'parent/file');
  expect(displaced).toBeDefined();
  expect(displaced?.lineCounts).toBeUndefined();
  expect(refreshed.lineTotals).toBeUndefined();
  f.changeSelection();
  await expect(f.owner.detail('read', page.entries[0]!.changeId)).rejects.toThrow(
    'workspace_changes_stale',
  );
  f.owner.close('read');
  await expect(f.owner.detail('read', page.entries[0]!.changeId)).rejects.toThrow();
});
test('unborn repository shows additions', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'new'), 'hello\n');
  f.git('add', '.');
  await writeFile(join(f.root, 'new'), 'hello\nworking copy\n');
  await writeFile(join(f.root, 'untracked'), 'without a final newline');
  await writeFile(join(f.root, 'binary'), Buffer.from([0, 1]));
  const page = await f.list();
  expect(page.lineTotals).toEqual({ added: 3, removed: 0 });
  expect((await f.owner.detail('read', page.entries[0]!.changeId)).text).toContain('+hello');
});

test('line totals remain exact for changes beyond the file preview limit', async () => {
  const f = await setup();
  const path = join(f.root, 'large.txt');
  await writeFile(path, 'a\n'.repeat(433759));
  f.git('add', 'large.txt');
  f.git('commit', '-m', 'Large original');
  await writeFile(path, 'b\n'.repeat(1836349));
  const page = await f.list();
  expect(page.lineTotals).toEqual({ added: 1836349, removed: 433759 });
  expect(page.entries[0]?.lineCounts).toEqual(page.lineTotals!);
  expect(await f.owner.detail('large', page.entries[0]!.changeId)).toMatchObject({
    reason: 'too_large',
  });
});
test('subdirectory selection covers repository; broad protected root rejected', async () => {
  const f = await setup();
  await mkdir(join(f.root, 'project'));
  await writeFile(join(f.root, 'outside-project'), 'yes');
  const scope = { generation: 1, viewSelection: 1, storeId: 's', sessionId: 's', workspaceId: 'w' };
  const workspace = () => ({ rootUri: pathToFileURL(join(f.root, 'project')).href }) as Workspace;
  const owner = new NativeWorkspaceChanges(() => scope, workspace, [], f.processes);
  cleanup.push(async () => owner.release());
  expect(
    (await owner.list({ generation: 1, viewSelection: 1, readId: 'r' })).entries[0]?.path,
  ).toBe('outside-project');
  const protectedOwner = new NativeWorkspaceChanges(
    () => scope,
    workspace,
    [join(f.root, 'private')],
    f.processes,
  );
  await expect(
    protectedOwner.list({ generation: 1, viewSelection: 1, readId: 'r' }),
  ).rejects.toThrow('workspace_changes_protected_root');
});

test('refresh revokes old IDs and explicit close cancels pending metadata', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'a'), 'one');
  const first = await f.list();
  const oldId = first.entries[0]!.changeId;
  await f.list();
  await expect(f.owner.detail('read', oldId)).rejects.toThrow('workspace_changes_stale');
  const pending = f.list();
  f.owner.close('read');
  await expect(pending).rejects.toThrow('workspace_changes_stale');
});

test('file lists include more than a thousand paths while a large diff preview stays bounded', async () => {
  const f = await setup();
  await Promise.all(
    Array.from({ length: 1002 }, (_, i) => writeFile(join(f.root, `file-${i}`), 'x')),
  );
  const page = await f.list();
  expect(page.entries.length).toBe(1002);
  expect(page.totalCount).toBe(1002);
  expect(page.truncated).toBe(false);
  expect(page.lineTotals).toEqual({ added: 1002, removed: 0 });
  await writeFile(join(f.root, 'file-0'), 'line\n'.repeat(20000));
  const detail = await f.owner.detail(
    'read',
    page.entries.find((e) => e.path === 'file-0')!.changeId,
  );
  expect(detail.truncated).toBe(true);
  expect(detail.text!.length).toBeLessThanOrEqual(65536);
});

test('broken repository is an error, never an empty clean result', async () => {
  const f = await setup(false);
  await mkdir(join(f.root, '.git'));
  await expect(f.list()).rejects.toThrow('workspace_changes_unavailable');
});

test('HEAD change invalidates a previously listed detail', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'a'), 'original');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  await writeFile(join(f.root, 'a'), 'changed');
  const page = await f.list();
  f.git('add', '.');
  f.git('commit', '-m', 'next');
  await expect(f.owner.detail('read', page.entries[0]!.changeId)).rejects.toThrow(
    'workspace_changes_stale',
  );
});

test('independent detail IDs close and switch without retiring the list', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'a'), 'hello');
  const page = await f.list();
  const id = page.entries[0]!.changeId;
  expect((await f.owner.detail('detail-1', id)).text).toContain('+hello');
  f.owner.close('detail-1');
  const pending = f.owner.detail('detail-2', id);
  f.owner.close('detail-2');
  await expect(pending).rejects.toThrow('workspace_changes_stale');
  expect((await f.owner.detail('detail-3', id)).text).toContain('+hello');
  const stale = f.owner.detail('detail-4', id);
  const fresh = f.list();
  await expect(stale).rejects.toThrow('workspace_changes_stale');
  await fresh;
  await expect(f.owner.detail('detail-5', id)).rejects.toThrow('workspace_changes_stale');
});

test('untracked empty files and missing final newline retain exact line facts', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'empty'), '');
  await writeFile(join(f.root, 'no-newline'), 'text');
  const page = await f.list();
  const empty = await f.owner.detail(
    'empty',
    page.entries.find((e) => e.path === 'empty')!.changeId,
  );
  expect(empty.text).toBe('--- /dev/null\n+++ "b/empty"\n');
  const text = await f.owner.detail(
    'text',
    page.entries.find((e) => e.path === 'no-newline')!.changeId,
  );
  expect(text.text).toContain('@@ -0,0 +1,1 @@\n+text\n\\ No newline at end of file\n');
});

test('untracked Unicode previews drop incomplete UTF-8 at every cap boundary', async () => {
  const f = await setup();
  const header = '--- /dev/null\n+++ "b/unicode"\n@@ -0,0 +1,1 @@\n+';
  for (const char of ['界', '🙂']) {
    for (let bytes = 1; bytes < Buffer.byteLength(char); bytes++) {
      const prefix = 'a'.repeat(65536 - Buffer.byteLength(header) - bytes);
      await writeFile(join(f.root, 'unicode'), `${prefix}${char}tail`);
      const page = await f.list();
      const detail = await f.owner.detail('unicode', page.entries[0]!.changeId);
      expect(detail.truncated).toBe(true);
      expect(detail.text).toBe(header + prefix);
      expect(Buffer.byteLength(detail.text!)).toBeLessThanOrEqual(65536);
    }
  }
});

test('Git diff Unicode truncation never adds a replacement character', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'unicode'), 'base\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  for (let padding = 0; padding < 4; padding++) {
    await writeFile(join(f.root, 'unicode'), `${'a'.repeat(padding)}${'🙂'.repeat(20000)}\n`);
    const full = f.git(
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-color',
      '--unified=3',
      'HEAD',
      '--',
      'unicode',
    );
    const page = await f.list();
    const detail = await f.owner.detail('unicode', page.entries[0]!.changeId);
    expect(detail.truncated).toBe(true);
    expect(detail.text).not.toContain('\uFFFD');
    expect(full.startsWith(detail.text!)).toBe(true);
    expect(Buffer.byteLength(detail.text!)).toBeLessThanOrEqual(65536);
    expect(Buffer.byteLength(detail.text!)).toBeGreaterThanOrEqual(65533);
  }
});

test('AA and DD unmerged index states have explicitly unsupported previews', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'conflict'), 'base\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  const blob = f.git('rev-parse', 'HEAD:conflict').trim();
  for (const stages of [[2, 3], [1]]) {
    f.git('update-index', '--force-remove', 'conflict');
    f.execGit(
      f.root,
      ['update-index', '--index-info'],
      stages.map((stage) => `100644 ${blob} ${stage}\tconflict\n`).join(''),
    );
    const page = await f.list();
    const entry = page.entries.find((e) => e.path === 'conflict')!;
    expect(entry.indexStatus + entry.worktreeStatus).toBe(stages.length === 2 ? 'AA' : 'DD');
    expect((await f.owner.detail('conflict', entry.changeId)).reason).toBe('unsupported');
  }
});

test('intent-to-add is a workspace addition with an absent HEAD path', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'base'), 'base');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  await writeFile(join(f.root, 'intent'), 'not staged\n');
  f.git('add', '-N', 'intent');
  const page = await f.list();
  const entry = page.entries.find((e) => e.path === 'intent')!;
  expect(entry.indexStatus).toBe(' ');
  expect(entry.worktreeStatus).toBe('A');
  expect((await f.owner.detail('intent', entry.changeId)).text).toContain('+not staged');
});

test('configured clean/process filters are refused without executing repository programs', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'file'), 'base\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  await writeFile(join(f.root, '.gitattributes'), 'file filter=malicious\n');
  const marker = join(f.root, 'filter-ran');
  expect((await f.list()).entries.map(({ path }) => path)).toEqual(['.gitattributes']);
  for (const type of ['clean', 'process']) {
    f.git('config', `filter.malicious.${type}`, `echo unsafe > '${marker}'; cat`);
    await writeFile(join(f.root, 'file'), `${type}\n`);
    await expect(f.list()).rejects.toThrow('workspace_changes_filters_unsupported');
    expect(existsSync(marker)).toBe(false);
    f.git('config', '--unset', `filter.malicious.${type}`);
    expect((await f.list()).entries.map(({ path }) => path).sort()).toEqual([
      '.gitattributes',
      'file',
    ]);
    expect(existsSync(marker)).toBe(false);
  }
});

test.skipIf(process.platform !== 'win32')(
  'Git for Windows system LFS allows ordinary changes, blocks applied attributes and recovers',
  async () => {
    const f = await setup();
    const systemConfig = join(f.root, '.git', 'git-for-windows.conf');
    const marker = join(f.root, 'filter-ran');
    await writeFile(
      systemConfig,
      `[filter "lfs"]\nclean = "echo unsafe > '${marker.replaceAll('\\', '/')}'"\n`,
    );
    const processes = f.makeProcesses(undefined, systemConfig);
    const scope = {
      generation: 1,
      viewSelection: 1,
      storeId: 's',
      sessionId: 's',
      workspaceId: 'w',
    };
    const owner = new NativeWorkspaceChanges(
      () => scope,
      () => ({ rootUri: pathToFileURL(f.root).href }) as Workspace,
      [],
      processes,
    );
    cleanup.push(async () => owner.release());
    const list = (readId: string) => owner.list({ generation: 1, viewSelection: 1, readId });

    const target = join(f.root, 'ordinary.txt');
    await writeFile(target, 'base\n');
    f.git('add', 'ordinary.txt');
    f.git('commit', '-m', 'base');
    await writeFile(target, 'edited\n');
    const ordinary = await list('ordinary');
    const change = ordinary.entries.find((entry) => entry.path === 'ordinary.txt')!;
    expect((await owner.detail('detail', change.changeId)).text).toContain('+edited');
    const attributes = join(f.root, '.gitattributes');
    await writeFile(attributes, '*.txt filter=lfs\n');
    await expect(owner.detail('filtered-detail', change.changeId)).rejects.toThrow(
      'workspace_changes_filters_unsupported',
    );
    await expect(list('filtered')).rejects.toThrow('workspace_changes_filters_unsupported');
    expect(existsSync(marker)).toBe(false);

    await unlink(attributes);
    f.git('config', 'filter.lfs.clean', 'cat');
    await expect(list('local-filter')).rejects.toThrow('workspace_changes_filters_unsupported');
    f.git('config', '--unset', 'filter.lfs.clean');
    const recovered = await list('recovered');
    expect(recovered.entries.map((entry) => entry.path)).toEqual(['ordinary.txt']);
  },
  20000,
);

test('filter configuration introduced after a list cannot execute during detail', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'file'), 'base\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  await writeFile(join(f.root, 'file'), 'changed\n');
  const page = await f.list();
  await writeFile(join(f.root, '.gitattributes'), 'file filter=malicious\n');
  const marker = join(f.root, 'filter-ran');
  f.git('config', 'filter.malicious.clean', `echo unsafe > '${marker}'; cat`);
  await expect(f.owner.detail('detail', page.entries[0]!.changeId)).rejects.toThrow(
    'workspace_changes_filters_unsupported',
  );
  expect(
    await import('node:fs/promises').then((fs) =>
      fs.stat(marker).then(
        () => true,
        () => false,
      ),
    ),
  ).toBe(false);
});

test('split index is explicitly unsupported rather than an incorrect clean result', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'file'), 'base');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  f.git('update-index', '--split-index');
  await expect(f.list()).rejects.toThrow('workspace_changes_split_index_unsupported');
});

test('shadow Git blocks filters introduced after preflight, and retired snapshots are removed', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'file'), 'base\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  await writeFile(join(f.root, '.gitattributes'), 'file filter=malicious\n');
  await writeFile(join(f.root, 'file'), 'changed\n');
  const marker = join(f.root, 'filter-ran');
  const snapshots = new Set<string>();
  let inject = 'status';
  const processes = f.makeProcesses((command, args, options) => {
    if (options.env?.GIT_DIR) snapshots.add(options.env.GIT_DIR);
    if (args.includes(inject))
      f.git('config', 'filter.malicious.clean', `echo unsafe > '${marker}'; cat`);
    return spawn(command, [...args], options);
  });
  const scope = { generation: 1, viewSelection: 1, storeId: 's', sessionId: 's', workspaceId: 'w' };
  const owner = new NativeWorkspaceChanges(
    () => scope,
    () => ({ rootUri: pathToFileURL(f.root).href }) as Workspace,
    [],
    processes,
  );
  cleanup.push(async () => owner.release());
  await expect(owner.list({ generation: 1, viewSelection: 1, readId: 'list' })).rejects.toThrow(
    'workspace_changes_filters_unsupported',
  );
  expect(existsSync(marker)).toBe(false);
  expect(snapshots.size).toBe(1);
  f.git('config', '--unset', 'filter.malicious.clean');
  inject = 'none';
  const page = await owner.list({ generation: 1, viewSelection: 1, readId: 'list2' });
  inject = 'diff';
  const detail = await owner.detail(
    'detail',
    page.entries.find((e) => e.path === 'file')!.changeId,
  );
  expect(detail.text).toContain('+changed');
  expect(existsSync(marker)).toBe(false);
  owner.release();
  for (let i = 0; i < 100 && [...snapshots].some(existsSync); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect([...snapshots].some(existsSync)).toBe(false);
});

test('source info attributes are explicitly unsupported instead of silently ignored', async () => {
  const f = await setup();
  await writeFile(join(f.root, '.git', 'info', 'attributes'), '*.txt text\n');
  await expect(f.list()).rejects.toThrow('workspace_changes_attributes_unsupported');
});

test('shadow status preserves source info exclude and configured global excludes', async () => {
  const f = await setup();
  await writeFile(join(f.root, '.git', 'info', 'exclude'), 'local-hidden\n');
  const excludes = join(f.root, '.git', 'custom-excludes');
  await writeFile(excludes, 'global-hidden\n');
  f.git('config', 'core.excludesfile', excludes);
  for (const name of ['local-hidden', 'global-hidden', 'visible'])
    await writeFile(join(f.root, name), 'x');
  const page = await f.list();
  expect(page.entries.map((e) => e.path)).toEqual(['visible']);
});

async function until(predicate: () => boolean, timeout = 2000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw Error('notification timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
test('watch invalidates worktree creation, rename, deletion and Git index with current lease only', async () => {
  const f = await setup();
  await f.list();
  for (const change of [
    () => writeFile(join(f.root, 'new-file'), 'new'),
    () => rename(join(f.root, 'new-file'), join(f.root, 'renamed')),
    () => rm(join(f.root, 'renamed')),
    async () => {
      f.git('read-tree', '--empty');
    },
  ]) {
    const count = f.events.length;
    await change();
    await until(() => f.events.length > count);
    expect(f.events.at(-1)).toEqual({
      kind: 'workspaceChanges.changed',
      generation: 1,
      readId: 'read',
      scope: {
        generation: 1,
        viewSelection: 1,
        storeId: 'store',
        sessionId: 'session',
        workspaceId: 'workspace',
      },
    });
  }
  f.owner.close('read');
  const count = f.events.length;
  await writeFile(join(f.root, 'closed'), 'closed');
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(f.events.length).toBe(count);
});
test('linked worktree reads its own HEAD, index and current content', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'file'), 'source base\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  const linked = join(f.root, 'linked');
  f.git('worktree', 'add', '-b', 'linked-detail', linked);
  const linkedGit = (...args: string[]) => f.execGit(linked, args);
  await writeFile(join(linked, 'file'), 'linked base\n');
  linkedGit('add', 'file');
  linkedGit('commit', '-m', 'linked base');
  await writeFile(join(f.root, 'file'), 'source current\n');
  await writeFile(join(linked, 'file'), 'linked staged\n');
  linkedGit('add', 'file');
  await writeFile(join(linked, 'file'), 'linked current\n');
  await writeFile(join(linked, 'untracked'), 'linked untracked\n');
  const scope = {
    generation: 1,
    viewSelection: 1,
    storeId: 'store',
    sessionId: 'session',
    workspaceId: 'workspace',
  };
  const owner = new NativeWorkspaceChanges(
    () => scope,
    () => ({ rootUri: pathToFileURL(linked).href }) as Workspace,
    [],
    f.processes,
  );
  cleanup.push(async () => owner.release());
  const page = await owner.list({ generation: 1, viewSelection: 1, readId: 'linked' });
  const entry = page.entries.find((value) => value.path === 'file')!;
  expect(entry.indexStatus + entry.worktreeStatus).toBe('MM');
  const detail = await owner.detail('linked-detail', entry.changeId);
  expect(detail.text).toContain('-linked base');
  expect(detail.text).toContain('+linked current');
  expect(detail.text).not.toContain('source');
  expect(detail.text).not.toContain('linked staged');
  const untracked = page.entries.find((value) => value.path === 'untracked')!;
  expect(untracked.untracked).toBe(true);
  expect((await owner.detail('linked-untracked', untracked.changeId)).text).toContain(
    '+linked untracked',
  );
  expect(linkedGit('show', ':file')).toBe('linked staged\n');
  expect(f.git('show', ':file')).toBe('source base\n');
});
test('linked worktree observes its own index and common HEAD refs', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'file'), 'base');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  const linked = join(f.root, 'linked');
  f.git('worktree', 'add', '-b', 'linked-branch', linked);
  const events: NativeWorkspaceChangeEvent[] = [];
  const scope = {
    generation: 1,
    viewSelection: 1,
    storeId: 'store',
    sessionId: 'session',
    workspaceId: 'workspace',
  };
  const owner = new NativeWorkspaceChanges(
    () => scope,
    () => ({ rootUri: pathToFileURL(linked).href }) as Workspace,
    [],
    f.processes,
    (event) => events.push(event),
  );
  cleanup.push(async () => owner.release());
  await owner.list({ generation: 1, viewSelection: 1, readId: 'linked' });
  f.execGit(linked, ['read-tree', '--empty']);
  await until(() => events.length > 0);
  const count = events.length;
  f.git('update-ref', 'refs/heads/linked-branch', f.git('rev-parse', 'HEAD').trim());
  await until(() => events.length > count);
  expect(events.every((event) => event.readId === 'linked')).toBe(true);
});
test('the active Git overview publishes a file revision when a rename leaves the count unchanged', async () => {
  const f = await setup();
  const rootUri = pathToFileURL(f.root).href;
  const original = join(f.root, 'before.txt');
  await writeFile(original, 'workspace file');
  f.owner.initializeProjects([{ id: 'workspace', rootUri }]);
  cleanup.push(async () => f.owner.releaseProjects());
  await f.owner.prepareSelectedBranch();
  await until(() => f.owner.selectedOverview()?.count === 1);
  const initial = f.owner.selectedOverview()?.filesRevision ?? 0;

  await rename(original, join(f.root, 'after.txt'));
  await until(() => (f.owner.selectedOverview()?.filesRevision ?? 0) > initial);
  expect(f.owner.selectedOverview()?.count).toBe(1);
});

test('watch bursts have max wait, failures fall back, and stale selection tears down', async () => {
  const callbacks: (() => void)[] = [];
  const watchers: (EventEmitter & { close: () => void })[] = [];
  let closed = 0;
  const fakeWatch = ((_path: string, _options: unknown, callback: () => void) => {
    callbacks.push(callback);
    const watcher = Object.assign(new EventEmitter(), {
      close: () => {
        closed++;
      },
    });
    watchers.push(watcher);
    return watcher;
  }) as unknown as typeof watch;
  const f = await setup(true, {
    watch: fakeWatch,
    recursive: true,
    debounceMs: 50,
    maxWaitMs: 90,
    fallbackMs: 100,
  });
  await f.list();
  const burst = setInterval(() => callbacks[0]!(), 10);
  try {
    await until(() => f.events.length > 0);
  } finally {
    clearInterval(burst);
  }
  expect(f.events.length).toBeGreaterThan(0);
  const count = f.events.length;
  watchers[0]!.emit('error', Error('watch unavailable'));
  await until(() => f.events.length > count + 1);
  f.changeSelection();
  await until(() => closed >= watchers.length);
  const stale = f.events.length;
  callbacks[0]!();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(f.events.length).toBe(stale);
});
test('unsupported watcher fallback retires on list replacement and release', async () => {
  const f = await setup(true, {
    watch: (() => {
      throw Error('unsupported');
    }) as unknown as typeof watch,
    recursive: true,
    fallbackMs: 30,
    debounceMs: 5,
    maxWaitMs: 20,
  });
  await f.list();
  await until(() => f.events.length > 0);
  await f.owner.list({ generation: 1, viewSelection: 1, readId: 'replacement' });
  const start = f.events.length;
  await until(() => f.events.length > start);
  expect(f.events.slice(start).every((event) => event.readId === 'replacement')).toBe(true);
  f.owner.release();
  const count = f.events.length;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(f.events.length).toBe(count);
});
test('index removal plus untracked same path is one HEAD-to-current entry', async () => {
  const f = await setup();
  await writeFile(join(f.root, 'file'), 'original\n');
  f.git('add', '.');
  f.git('commit', '-m', 'base');
  f.git('rm', '--cached', 'file');
  let page = await f.list();
  expect(page.entries).toHaveLength(1);
  expect(page.lineTotals).toEqual({ added: 0, removed: 0 });
  expect(page.entries[0]).toMatchObject({ path: 'file', indexStatus: 'D', untracked: true });
  expect((await f.owner.detail('same', page.entries[0]!.changeId)).text).toBe('');
  await writeFile(join(f.root, 'file'), 'current\n');
  page = await f.list();
  expect(page.lineTotals).toEqual({ added: 1, removed: 1 });
  const detail = await f.owner.detail('changed', page.entries[0]!.changeId);
  expect(detail.text).toContain('-original');
  expect(detail.text).toContain('+current');
  expect(f.git('status', '--porcelain')).toBe('D  file\n?? file\n');
});
test('watch changes during initial read are delivered after readiness; healthy idle does not poll', async () => {
  let callback: ((_event: string, filename: string) => void) | undefined;
  const fakeWatch = ((_path: string, _options: unknown, changed: typeof callback) => {
    callback ??= changed;
    return Object.assign(new EventEmitter(), { close() {} });
  }) as unknown as typeof watch;
  const f = await setup(true, {
    watch: fakeWatch,
    recursive: true,
    debounceMs: 5,
    maxWaitMs: 10,
    fallbackMs: 20,
  });
  const listing = f.list();
  await until(() => callback !== undefined);
  callback!('change', 'file');
  expect(f.events).toHaveLength(0);
  await listing;
  await until(() => f.events.length === 1);
  callback!('change', '.git/objects/aa/bb');
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(f.events).toHaveLength(1);
});
