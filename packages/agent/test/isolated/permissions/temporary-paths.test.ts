import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createShellCommandPolicy } from '../../../src/permissions/shell-command-policy';
import {
  captureSystemTemporaryRoots,
  systemTemporaryCandidates,
  temporaryPath,
  temporaryTarget,
} from '../../../src/permissions/temporary-paths';
import { temporaryShellScope } from '../../../src/permissions/temporary-shell';

test('system directories follow Win32 drive components and POSIX case and component boundaries', () => {
  const win = systemTemporaryCandidates('win32', 'C:\\Local\\Temp', {
    tEmP: 'D:\\Scratch',
    TMP: 'C:\\',
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Local',
  });
  expect(win).toEqual(['C:\\Local\\Temp', 'D:\\Scratch', 'C:\\Windows\\Temp']);
  for (const path of ['c:/local/TEMP/a.txt', 'D:\\SCRATCH\\work\\b', 'C:\\Windows\\Temp\\x'])
    expect(temporaryTarget(path, win, 'win32')).toBe(true);
  for (const path of [
    'C:\\Local\\Temp\\..\\outside',
    'D:\\Scratch\\..',
    'C:\\Local\\Temp2\\x',
    'C:\\Local\\Temp',
    '\\\\server\\Temp\\f.txt',
  ])
    expect(temporaryTarget(path, win, 'win32')).toBe(false);
  for (const platform of ['linux', 'darwin'] as const) {
    const roots = systemTemporaryCandidates(platform, '/var/folders/example/T/', {});
    for (const path of ['/tmp/file', '/var/tmp/file', '/var/folders/example/T/a'])
      expect(temporaryTarget(path, roots, platform)).toBe(true);
    for (const path of [
      '/tmp',
      '/tmp-data/file',
      '/Tmp/other',
      '/var/folders/example/C/a',
      '/tmp/../home/f.txt',
    ])
      expect(temporaryTarget(path, roots, platform)).toBe(false);
  }
});
test.skipIf(process.platform === 'win32')(
  'only resolved temporary operands receive the native offline scope',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-temp-ops-')));
    const dir = join(root, 'only'),
      target = join(dir, 'ok'),
      outside = join(root, 'outside');
    try {
      mkdirSync(dir);
      mkdirSync(outside);
      writeFileSync(target, 'example');
      symlinkSync(outside, join(dir, 'exit'));
      symlinkSync(join(outside, 'uncreated'), join(dir, 'dangling'));
      expect(temporaryTarget(target, captureSystemTemporaryRoots())).toBe(true);
      expect(temporaryPath(join(dir, 'dangling', 'x'), [dir])).toBeUndefined();
      expect(temporaryPath(join(dir, 'exit', 'new'), [dir])).toBeUndefined();
      const policy = await createShellCommandPolicy({ cwd: root, shellExecutable: '/bin/sh' });
      const plan = async (command: string) => {
        const c = await policy.classify(command);
        return temporaryShellScope([dir], root, c.fileOperands, c.hazards);
      };
      for (const command of [
        'cat ' + target,
        'printf a > ' + target,
        'mkdir -p ' + dir + '/new/deep',
        'mv ' + target + ' ' + dir + '/new',
        'rm -f ' + target,
        'wc -l ' + target,
      ]) {
        expect(await plan(command)).toBeDefined();
      }
      for (const command of [
        'rm -f ' + target + ' ' + outside + '/x',
        'printf x > ' + dir + '/exit/x',
        'printf x > ' + target + ' && curl https://invalid.test',
        'cat ' + target + ' > ' + outside + '/out',
        'cat ' + target + ' && echo $(cat ' + outside + '/x)',
        'cat ' + dir + '/*',
        'sh ' + target,
        'TMPDIR=' + dir + ' cat ' + outside + '/x',
      ]) {
        expect(await plan(command)).toBeUndefined();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('workspace targets under TEMP keep normal Shell risk checks', () => {
  expect(
    temporaryShellScope([tmpdir()], tmpdir(), [{ path: 'tracked.txt', write: true }], [], tmpdir()),
  ).toBeUndefined();
});
