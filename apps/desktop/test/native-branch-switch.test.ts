import { expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queryBranch, switchBranch } from '../electron/git';
import { NativeProcessOwner } from '../electron/native-processes';

test('confirmed switch replaces an untracked collision but preserves ignored files and restores files on refusal', async () => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-switch-')));
  const processes = new NativeProcessOwner();
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd: path,
    });
  const write = (name: string, value: string) => writeFileSync(join(path, name), value);
  const read = (name: string) => readFileSync(join(path, name), 'utf8');
  const apply = async (target: string) =>
    switchBranch(
      path,
      target,
      { ...(await queryBranch(path, processes)), discardConfirmed: true },
      processes,
    );
  try {
    git('init', '-qb', 'main');
    write('.gitignore', 'ignored.txt\n');
    git('add', '.gitignore');
    git('commit', '-qm', 'main');
    git('switch', '-qc', 'topic');
    write('collision.txt', 'target');
    git('add', 'collision.txt');
    git('commit', '-qm', 'topic');
    git('switch', '-qc', 'blocked');
    write('ignored.txt', 'tracked');
    git('add', '-f', 'ignored.txt');
    git('commit', '-qm', 'blocked');
    git('switch', '-q', 'main');
    write('collision.txt', 'local');
    write('ignored.txt', 'preserve');
    await expect(apply('blocked')).rejects.toThrow();
    expect(read('ignored.txt')).toBe('preserve');
    expect(read('collision.txt')).toBe('local');
    expect((await apply('topic')).current).toBe('topic');
    expect(read('collision.txt')).toBe('target');
    expect(read('ignored.txt')).toBe('preserve');
    expect(readdirSync(path).some((item) => item.startsWith('.kite-discard-'))).toBe(false);
  } finally {
    await processes.close();
    rmSync(path, { recursive: true, force: true });
  }
});

test('a write through an open file during checkout survives cleanup and blocks a second discard', async () => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-switch-write-')));
  const file = join(path, 'draft.txt');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd: path,
    });
  const fd = openSync(file, 'w');
  const processes = new NativeProcessOwner((command, args, options) => {
    if (args.includes('switch')) writeFileSync(fd, 'written during checkout');
    return spawn(command, [...args], options);
  });
  try {
    git('init', '-qb', 'main');
    git('commit', '--allow-empty', '-qm', 'main');
    git('branch', 'topic');
    const expected = await queryBranch(path, processes);
    await expect(
      switchBranch(path, 'topic', { ...expected, discardConfirmed: true }, processes),
    ).rejects.toThrow('branch_cleanup_incomplete');
    expect(git('branch', '--show-current').toString().trim()).toBe('topic');
    const folder = readdirSync(path).find((item) => item.startsWith('.kite-discard-'));
    expect(folder).toBeDefined();
    expect(readFileSync(join(path, folder!, 'draft.txt'), 'utf8')).toBe('written during checkout');
    await expect(queryBranch(path, processes)).rejects.toThrow('branch_cleanup_incomplete');
  } finally {
    closeSync(fd);
    await processes.close();
    rmSync(path, { recursive: true, force: true });
  }
});
