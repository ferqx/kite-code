import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShellScratch } from '../../../src/jobs/shell-scratch';

test('scratch follows command, session and workspace and waits for every stop proof', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'shell-scratch-test-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const owner = new ShellScratch();
  const other = new ShellScratch();
  try {
    const first = owner.directory('one', workspace, root);
    const path = first.root.canonical;
    const second = owner.directory('one', workspace, root);
    expect(second.root.canonical).toBe(path);
    const others = [
      owner.directory('two', workspace, root),
      owner.directory('one', join(root, 'other'), root),
      other.directory('one', workspace, root),
    ];
    expect(new Set([path, ...others.map((item) => item.root.canonical)]).size).toBe(4);
    const release = first.acquire();
    const late = second.acquire();
    const source = join(workspace, 'original');
    writeFileSync(source, 'original');
    if (process.platform !== 'win32') symlinkSync(workspace, join(path, 'linked'));
    await owner.dispose();
    expect(existsSync(path)).toBeTrue();
    expect(existsSync(others[0]!.root.canonical)).toBeFalse();
    expect(existsSync(others[2]!.root.canonical)).toBeTrue();
    expect(() => first.acquire()).toThrow('shell_scratch_closed');
    release();
    release();
    expect(existsSync(path)).toBeTrue();
    late();
    expect(existsSync(path)).toBeFalse();
    expect(existsSync(source)).toBeTrue();
  } finally {
    await other.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test('scratch refuses to reuse or remove a substituted root', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'shell-scratch-test-')));
  try {
    const owner = new ShellScratch();
    const get = () => owner.directory('one', join(root, 'workspace'), root);
    const {
      root: { canonical },
      acquire,
    } = get();
    renameSync(canonical, join(root, 'old'));
    mkdirSync(canonical);
    const original = join(canonical, 'original');
    writeFileSync(original, 'keep');
    expect(get).toThrow();
    expect(acquire).toThrow();
    await expect(owner.dispose()).rejects.toThrow('confined_runtime_changed');
    expect(existsSync(original)).toBeTrue();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cold cleanup requires the original stopped execution, including after the recovery window', async () => {
  const { recoverShellScratch } = await import('../../../src/jobs/scratch-recovery');
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'scratch-cold-')));
  const staging = process.platform === 'win32' ? root : join(root, 'shell-staging');
  if (staging !== root) mkdirSync(staging, { mode: 0o700 });
  try {
    const module = join(import.meta.dir, '../../../src/jobs/shell-scratch.ts');
    const child = Bun.spawnSync([
      process.execPath,
      '-e',
      `
      import {ShellScratch} from ${JSON.stringify(module)};
      const owner=new ShellScratch({coordinationPath:${JSON.stringify(root)},store:'st',task:'t'});
      const allocation=owner.directory('s',${JSON.stringify(join(root, 'workspace'))},${JSON.stringify(staging)});
      allocation.acquire('j');
      console.log(allocation.root.canonical);
    `,
    ]);
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    const draft = child.stdout.toString().trim();
    expect(existsSync(draft)).toBeTrue();
    const job = {
      rootWorkCommandId: 't',
      sessionId: 's',
      originStoreId: 'st',
      definitionId: 'shell.command',
      status: 'succeeded',
      result: { details: { processTreeStopped: true } },
    };
    const later = Date.now() + 2 * 86400000;
    expect((await recoverShellScratch(root, async () => job)).removed).toBe(0);
    for (const proof of [
      null,
      { ...job, status: 'outcome_unknown' },
      { ...job, sessionId: 'other' },
      { ...job, result: {} },
    ]) {
      expect((await recoverShellScratch(root, async () => proof, later)).retained).toBe(1);
      expect(existsSync(draft)).toBeTrue();
    }
    expect(
      (await recoverShellScratch(root, async (id) => (id === 'j' ? job : null), later)).removed,
    ).toBe(1);
    expect(existsSync(draft)).toBeFalse();
    expect((await recoverShellScratch(root, async () => null, later)).removed).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scratch admission counts only owned regular files and never removes a live allocation under pressure', async () => {
  const { truncate, unlink } = await import('node:fs/promises');
  const { scratchLimits } = await import('../../../src/jobs/scratch-capacity');
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'scratch-quota-')));
  const staging = process.platform === 'win32' ? base : join(base, 'shell-staging');
  if (staging !== base) mkdirSync(staging, { mode: 0o700 });
  const owner = new ShellScratch({
    coordinationPath: base,
    task: 'current',
    store: 'store',
    readJob: async () => null,
  });
  try {
    const current = owner.directory('session', join(base, 'workspace'), staging);
    const path = join(current.root.canonical, 'draft');
    const signal = AbortSignal.timeout(5000);
    if (process.platform !== 'win32') symlinkSync(base, join(current.root.canonical, 'outside'));
    writeFileSync(path, 'x');
    await current.check!(signal);
    await truncate(path, scratchLimits.task);
    await expect(current.check!(signal)).rejects.toThrow('shell_scratch_capacity_exceeded');
    expect(existsSync(path)).toBeTrue();
    await unlink(path);
    await current.check!(signal);
  } finally {
    await owner.dispose();
    rmSync(base, { recursive: true, force: true });
  }
});
