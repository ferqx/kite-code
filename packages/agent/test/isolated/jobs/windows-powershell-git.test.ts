import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { discoverWindowsPowerShellGit } from '../../../src/jobs/windows-git-bash';
import { findExecutable } from '../../../src/platform/runtime';

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'PowerShell pins a complete Git installation before standalone Git without reordering PATH',
  () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-powershell-git-')));
    const write = (name: string) => {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, name);
      return path;
    };
    try {
      const search = [join(root, 'shim'), join(root, 'Git/cmd')].join(';');
      expect(discoverWindowsPowerShellGit(search)).toBeUndefined();
      const shim = write('shim/git.exe');
      expect(discoverWindowsPowerShellGit(search)).toBe(shim);
      write('Git/cmd/git.exe');
      write('Git/usr/bin/bash.exe');
      const program = write('Git/mingw64/bin/git.exe');
      write('Git/mingw64/libexec/git-core/git-remote-http.exe');
      expect(discoverWindowsPowerShellGit(search)).toBe(shim);
      write('Git/usr/bin/msys-2.0.dll');
      expect(discoverWindowsPowerShellGit(search)).toBe(program);
      expect(findExecutable('git.exe', search)).toBe(shim);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
