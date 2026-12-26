import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { desktopToolPaths } from '../../src/desktop-tool-paths';

const mac = test.skipIf(process.platform !== 'darwin');
mac(
  'desktop discovery reads literal paths and the installed default version, never evaluates code',
  async () => {
    const home = temporaryDirectory('desktop-tools-');
    try {
      const make = (p: string) => mkdirSync(join(home, p), { recursive: true });
      for (const path of ['sdk folder/launchers', 'unused/bin', 'versions/alias', 'runtime/bin'])
        make(path);
      for (const version of ['v20.18.1', 'v22.9.1', 'v22.21.1', 'v23.1.1']) {
        make('versions/versions/node/' + version + '/bin');
        writeFileSync(join(home, 'versions/versions/node', version, 'bin/node'), 'fixture', {
          mode: 0o755,
        });
      }
      const sentinel = join(home, 'executed');
      writeFileSync(join(home, 'versions/alias/default'), '22\n');
      writeFileSync(join(home, '.zprofile'), 'export NVM_DIR="$HOME/versions"\n');
      writeFileSync(join(home, 'runtime/bin/activate'), 'touch ' + sentinel + '\n');
      writeFileSync(
        join(home, '.zshrc'),
        [
          `export DEMO_ROOT="\${HOME}/sdk folder"`,
          'export PATH="$DEMO_ROOT/launchers:$PATH"',
          'export DEMO_TOKEN_ROOT="$DEMO_ROOT"',
          'export API_KEY=secret',
          'export BASH_ENV="$DEMO_ROOT"',
          'source "$HOME/runtime/bin/activate"',
          'touch ' + sentinel,
          'export PATH="$(touch ' + sentinel + '):$HOME/unused/bin:$PATH"',
          'if false; then export PATH="$HOME/unused/bin:$PATH"; fi',
          'function never() { export PATH="$HOME/unused/bin:$PATH"; }',
          "cat <<'EOF'",
          'export PATH="$HOME/unused/bin:$PATH"',
          'EOF',
        ].join('\n'),
      );
      const selected = await desktopToolPaths(home, '/bin/zsh', '/usr/bin:/bin');
      expect(selected).toEqual({
        VIRTUAL_ENV: join(home, 'runtime'),
        DEMO_ROOT: join(home, 'sdk folder'),
        PATH: [
          join(home, 'runtime/bin'),
          join(home, 'sdk folder/launchers'),
          join(home, 'versions/versions/node/v22.21.1/bin'),
          '/usr/bin',
          '/bin',
        ].join(':'),
      });
      expect(existsSync(sentinel)).toBeFalse();
      writeFileSync(join(home, 'versions/alias/default'), '42');
      expect((await desktopToolPaths(home, '/bin/zsh', '/usr/bin:/bin')).PATH).not.toContain(
        'versions/node',
      );
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);
mac(
  'use the first Bash login file, ignore dynamic and relative path entries and leave unsupported shells alone',
  async () => {
    const home = temporaryDirectory('desktop-shell-');
    try {
      mkdirSync(join(home, 'launchers'));
      writeFileSync(
        join(home, '.bash_profile'),
        'export PATH="$HOME/launchers:.:relative:$PATH"\n',
      );
      writeFileSync(join(home, '.profile'), 'export PATH=/sbin\n');
      expect(await desktopToolPaths(home, '/bin/bash', '/bin')).toEqual({
        PATH: join(home, 'launchers') + ':/bin',
      });
      expect(await desktopToolPaths(home, '/opt/unknown', '/bin')).toEqual({});
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);

mac(
  'desktop discovery resolves inherited installation paths without exporting arbitrary variables',
  async () => {
    const home = temporaryDirectory('inherited-tools-');
    try {
      mkdirSync(join(home, 'kit/bin'), { recursive: true });
      mkdirSync(join(home, 'other/bin'), { recursive: true });
      writeFileSync(
        join(home, '.zshrc'),
        'export PATH="$ACME_SDK_ROOT/bin:$PATH"\nexport PATH="$API_SECRET_ROOT/bin:$PATH"\n',
      );
      const result = await desktopToolPaths(home, '/bin/zsh', '/usr/bin', {
        ACME_SDK_ROOT: join(home, 'kit'),
        API_SECRET_ROOT: join(home, 'other'),
      });
      expect(result.PATH).toBe(join(home, 'kit/bin') + ':/usr/bin');
      expect(result.API_SECRET_ROOT).toBeUndefined();
      symlinkSync('/bin/echo', join(home, 'kit/bin/kite-probe'));
      const probe = Bun.spawnSync(['/bin/sh', '-c', 'kite-probe SDK_OK'], {
        env: { PATH: result.PATH, HOME: home },
      });
      expect(probe.exitCode).toBe(0);
      expect(probe.stdout.toString().trim()).toBe('SDK_OK');
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);
