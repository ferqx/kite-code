import { afterEach, describe, expect, it, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
