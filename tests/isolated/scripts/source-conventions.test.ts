import { afterEach, describe, expect, it, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { commitMessageIssue } from '../../../scripts/check-commit-message';
import { checkSourceSize, countLines, maxFileLines } from '../../../scripts/check-source-size';

let temporary: string | undefined;
afterEach(() => {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
  temporary = undefined;
});

test('Biome rejects mixed file and local names but preserves public wire keys', () => {
  const root = resolve(import.meta.dir, '../../..');
  const dir = mkdtempSync(join(tmpdir(), 'kite-naming-'));
  temporary = dir;
  function lint(path: string, source: string) {
    writeFileSync(join(dir, path), source);
    return Bun.spawnSync(
      [
        process.execPath,
        'node_modules/@biomejs/biome/bin/biome',
        'lint',
        '--config-path=biome.json',
        '--only=style/useNamingConvention',
        '--only=style/useFilenamingConvention',
        join(dir, path),
      ],
      { cwd: root, stderr: 'pipe' },
    );
  }
  const invalid = lint(
    'badModule.ts',
    'export function bad_name(local_value: string) {return local_value}',
  );
  expect(invalid.exitCode).toBe(1);
  expect(invalid.stderr.toString()).toContain('useFilenamingConvention');
  expect(invalid.stderr.toString()).toContain('useNamingConvention');
  expect(
    lint('model-event.ts', 'export const modelEvent = { finish_reason: "stop" };').exitCode,
  ).toBe(0);
  expect(lint('SessionView.tsx', 'export function SessionView() {return null}').exitCode).toBe(0);
});

describe('English commit messages', () => {
  const script = resolve(import.meta.dir, '../../../scripts/check-commit-message.ts');

  it('checks the subject and body without changing author names or requiring a prefix', () => {
    expect(commitMessageIssue('Restore the café menu — handle empty labels')).toBeUndefined();
    expect(
      commitMessageIssue('fix(ui): restore menus\r\n\r\nCo-authored-by: 李明 <li@example.org>'),
    ).toBeUndefined();
    for (const message of [
      '修复桌面',
      'fix(ui): 修复菜单',
      'fix(菜单): restore labels',
      'fix: 123',
      '',
    ])
      expect(commitMessageIssue(message)).toContain('subject');
    expect(commitMessageIssue('Update menus\n\n说明原因')).toContain('line 3');
  });

  it('ignores editor instructions and verbose diffs but checks literal message lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kite-commit-'));
    temporary = dir;
    const path = join(dir, 'commit message');
    const check = (editor: string) =>
      Bun.spawnSync([process.execPath, script, '--file', path], {
        cwd: dir,
        env: { ...process.env, GIT_EDITOR: editor },
        stderr: 'pipe',
      });
    writeFileSync(
      path,
      'Fix menu\n\n# 请输入提交说明\n# ------------------------ >8 ------------------------\n+菜单\n',
    );
    expect(check('editor').exitCode).toBe(0);
    expect(check(':').exitCode).toBe(1);
    writeFileSync(path, 'fix(ui): 修复菜单');
    expect(check(':').stderr.toString()).toContain('subject');
  });

  it('reports every invalid new commit, excluding inherited history and commits after the head', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'kite-commit-range-'));
    temporary = cwd;
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git('init', '-q');
    const commit = (message: string) => {
      git(
        '-c',
        'user.name=Kite',
        '-c',
        'user.email=kite@example.invalid',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        message,
      );
      return git('rev-parse', 'HEAD');
    };
    const base = commit('旧历史');
    const badTitle = commit('新增功能');
    const badBody = commit('Fix menu\n\n更新说明');
    const head = commit('Update labels');
    const later = commit('范围之外');
    const check = (from: string) =>
      Bun.spawnSync([process.execPath, script, '--range'], {
        cwd,
        env: { ...process.env, COMMIT_BASE: from, COMMIT_HEAD: head },
        stderr: 'pipe',
      });
    const result = check(base);
    expect(result.exitCode).toBe(1);
    const errors = result.stderr.toString();
    expect(errors).toContain(badTitle);
    expect(errors).toContain(badBody);
    expect(errors).not.toContain(base);
    expect(errors).not.toContain(later);
    expect(check(badBody).exitCode).toBe(0);
    expect(check('0'.repeat(base.length)).exitCode).toBe(0);
    expect(check('').exitCode).not.toBe(0);
  });
});

describe('source size Git scopes', () => {
  it('counts physical lines without an extra line after a terminator', () => {
    for (const [content, lines] of [
      ['', 0],
      ['one', 1],
      ['one\n', 1],
      ['\r\n\r\n', 2],
      ['a\rb\r\nc\nd', 4],
    ] as const)
      expect(countLines(Buffer.from(content))).toBe(lines);
  });

  it('accepts exactly 2000 lines and checks the staged snapshot separately from working files', () => {
    const repository = mkdtempSync(join(tmpdir(), 'kite-source-size-'));
    execFileSync('git', ['init', '-q'], { cwd: repository });
    temporary = repository;
    const write = (path: string, text: string) => writeFileSync(join(repository, path), text);
    const limit = 'x\r\n'.repeat(2000);
    expect(maxFileLines).toBe(2000);
    write('entry.ts', limit);
    write('bun.lock', limit + 'lock');
    write('binary.dat', '\0' + limit + 'data');
    expect(checkSourceSize(repository)).toEqual({ checked: 1, failures: [] });
    write('entry.ts', limit + 'extra');
    execFileSync('git', ['add', '.'], { cwd: repository });
    write('entry.ts', 'short');
    write('untracked notes.md', limit + 'untracked');
    expect(checkSourceSize(repository, true)).toEqual({
      checked: 1,
      failures: ['entry.ts has 2001 lines (limit 2000)'],
    });
    expect(checkSourceSize(repository)).toEqual({
      checked: 2,
      failures: ['untracked notes.md has 2001 lines (limit 2000)'],
    });
  });
});
