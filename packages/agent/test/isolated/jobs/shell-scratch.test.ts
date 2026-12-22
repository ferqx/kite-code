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
