import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { desktopToolPaths, discoverMacToolPaths } from '../../src/desktop-tool-paths';
import { macInstallationPaths } from '../../src/macos-tool-directories';
import {
  workspaceShellEnvironment,
  workspaceShellRoots,
} from '../../src/workspace-shell-environment';

test('macOS keeps arbitrary host variables but not Git, package and library paths from another checkout', async () => {
  const first = '/Users/dev/Project One';
  const second = '/Users/dev/Project Two';
  const roots = await workspaceShellRoots('darwin', {
    async listWorkspaces() {
      return [{ id: 'A', name: 'A', rootUri: 'file:///Users/dev/Project%20One' }];
    },
  });
  expect(roots.has(first)).toBeTrue();
  const host = {
    ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['tool.' + i, '中'.repeat(200)])),
    'not an identifier': 'ä'.repeat(22000),
    ['__proto__']: 'preserved',
    EMPTY: '',
    path: 'case-sensitive',
    git_dir: 'case-sensitive',
    HOME: '/Users/dev',
  };
  const env = {
    ...host,
    GIT_DIR: first + '/.git',
    GIT_WORK_TREE: first,
    GIT_INDEX_FILE: first + '/.git/index',
    npm_package_json: first + '/package.json',
    PATH: first + '/node_modules/.bin:/usr/bin:/opt/homebrew/bin',
    VIRTUAL_ENV: first + '/any environment',
    CPATH: first + '/include:/opt/include',
    LIBRARY_PATH: first + '/lib:/opt/lib',
    PERSONAL_SDK: first + '/toolchain',
  };
  expect(workspaceShellEnvironment('darwin', env, second, roots)).toEqual({
    ...host,
    PATH: '/usr/bin:/opt/homebrew/bin',
    CPATH: '/opt/include',
    LIBRARY_PATH: '/opt/lib',
  });
  const restored = workspaceShellEnvironment('darwin', env, first, roots);
  expect(restored.PATH).toBe(env.PATH);
  expect(restored.VIRTUAL_ENV).toBe(env.VIRTUAL_ENV);
  expect(restored).not.toHaveProperty('GIT_DIR');
});

function discoverProfile(
  files: Record<string, string>,
  inherited: string,
  shell = 'zsh',
  environment: Record<string, string> = {},
) {
  return discoverMacToolPaths(
    '/Users/dev',
    `/bin/${shell}`,
    inherited,
    new AbortController().signal,
    environment,
    async (path) => files[path],
    async () => true,
  );
}

test('macOS preserves mixed host ordering and extends a Finder PATH in profile order', async () => {
  const mixed = '/usr/bin:/opt/custom:/bin:/opt/second';
  const finder = '/usr/bin:/bin:/usr/sbin:/sbin';
  expect(await discoverProfile({ '/Users/dev/.zshrc': '# only a comment' }, mixed)).toEqual({});
  const files = { '/Users/dev/.zprofile': 'export PATH="/opt/extra:$PATH:/opt/last"' };
  expect(await discoverProfile(files, mixed)).toEqual({ PATH: `${mixed}:/opt/extra:/opt/last` });
  expect(await discoverProfile(files, finder)).toEqual({
    PATH: `/opt/extra:${finder}:/opt/last`,
  });
});

test('macOS expands static directory references without importing secrets or loader variables', async () => {
  const files = {
    '/Users/dev/.zshrc': [
      'export BUN_INSTALL="$HOME/.bun"',
      'GOPATH="$HOME/go"',
      'localKit="$HOME/my tools"',
      'export PATH="$BUN_INSTALL/bin:$GOPATH/bin:$localKit/bin:$chosen/bin:$PATH"',
      'export DYLD_LIBRARY_PATH=/unsafe',
      'export PATH="$DYLD_LIBRARY_PATH/bin:$PATH"',
      'export PATH="$API_SECRET_ROOT/bin:$PATH"',
      'export PATH="$BUN_OPTIONS/bin:$PATH"',
      'export PATH="$BASH_ENV/bin:$PATH"',
    ].join('\n'),
  };
  const result = await discoverProfile(files, '/bin', 'zsh', {
    chosen: '/host',
    API_SECRET_ROOT: '/secret',
    BUN_OPTIONS: '/options',
    BASH_ENV: '/loader',
  });
  expect(result.PATH).toBe(
    '/Users/dev/.bun/bin:/Users/dev/go/bin:/Users/dev/my tools/bin:/host/bin:/bin',
  );
  expect(result).not.toHaveProperty('localKit');
  expect(result).not.toHaveProperty('chosen');
});

test('an empty Bash login file stops selection before the next fallback', async () => {
  const files = { '/Users/dev/.profile': 'export PATH="/fallback:$PATH"' };
  expect(await discoverProfile(files, '/bin', 'bash')).toEqual({ PATH: '/fallback:/bin' });
  for (const name of ['.bash_profile', '.bash_login']) {
    expect(await discoverProfile({ ...files, [`/Users/dev/${name}`]: '' }, '/bin', 'bash')).toEqual(
      {},
    );
  }
});

test('macOS detects declared installations without PATH assignments or a product allowlist', async () => {
  const home = '/Users/dev';
  const sdk = home + '/unusual sdk';
  const launcher = sdk + '/commands-here';
  const visited: string[] = [];
  const files = new Map([
    [sdk, { commands: new Set<string>(), folders: ['commands-here'] }],
    [launcher, { commands: new Set(['CUSTOM']), folders: [] }],
    [home + '/other', { commands: new Set(['CUSTOM']), folders: [] }],
  ]);
  const probe: typeof macInstallationPaths = (user, vars, explicit, signal) =>
    macInstallationPaths(user, vars, explicit, signal, {
      async realpath(path) {
        return path;
      },
      async list(path) {
        visited.push(path);
        return files.get(path);
      },
    });
  const discover = (source: string | undefined, env: Record<string, string>) =>
    discoverMacToolPaths(
      home,
      '/bin/zsh',
      '/usr/bin:/bin',
      new AbortController().signal,
      env,
      async (file) => (file.endsWith('.zshrc') ? source : undefined),
      async () => true,
      probe,
    );
  expect(
    (
      await discover(undefined, {
        ALPHA_TOOLCHAIN: sdk,
        SECRET_ROOT: home + '/secret',
        PROJECT_ROOT: home + '/project',
        BAD_HOME: home,
      })
    ).PATH,
  ).toBe('/usr/bin:/bin:' + launcher);
  expect(visited).toEqual([sdk, launcher]);
  expect((await discover('export ALPHA_HOME="$HOME/unusual sdk"', {})).PATH).toBe(
    '/usr/bin:/bin:' + launcher,
  );
  expect(await discover(undefined, { ALPHA_SDK: sdk, OTHER_INSTALL: home + '/other' })).toEqual({});
  const reset = await discover('PATH="$ALPHA_SDK/commands-here:$PATH"\nPATH="/opt/selected"', {
    ALPHA_SDK: sdk,
  });
  expect(reset.PATH).not.toContain(launcher);
});

test('a macOS installation alias cannot carry tools across projects', async () => {
  const home = '/Users/dev';
  const alias = home + '/active';
  const actual = '/projects/A/sdk';
  const discovery = { aliases: new Map<string, string>(), conflicts: [] };
  const dirs = await macInstallationPaths(
    home,
    new Map([['SDK_HOME', alias]]),
    new Set(),
    new AbortController().signal,
    {
      async realpath() {
        return actual;
      },
      async list(path) {
        if (path === actual) return { commands: new Set<string>(), folders: ['bin'] };
        return { commands: new Set(['compiler']), folders: [] };
      },
    },
    discovery,
  );
  expect(dirs).toEqual([alias + '/bin']);
  const env = { SDK_HOME: alias, PATH: dirs[0] + ':/usr/bin' };
  const roots = new Set(['/projects/A', '/projects/B']);
  expect(
    workspaceShellEnvironment('darwin', env, '/projects/A', roots, undefined, discovery),
  ).toEqual(env);
  expect(
    workspaceShellEnvironment('darwin', env, '/projects/B', roots, undefined, discovery),
  ).toEqual({ PATH: '/usr/bin' });
});

test('macOS decides conflicts between two SDKs only after choosing the project', async () => {
  const discovery = { aliases: new Map<string, string>(), conflicts: [] };
  const env = { PATH: '/usr/bin' };
  const roots = new Set(['/projects/A', '/projects/B']);
  const result = await macInstallationPaths(
    '/Users/dev',
    new Map([
      ['ALPHA_INSTALL', '/projects/A/sdk'],
      ['BETA_INSTALL', '/projects/B/sdk'],
    ]),
    new Set(),
    new AbortController().signal,
    {
      async realpath(path) {
        return path;
      },
      async list(path) {
        if (path.endsWith('/sdk')) return { commands: new Set<string>(), folders: ['launchers'] };
        return { commands: new Set(['probe']), folders: [] };
      },
    },
    discovery,
  );
  expect(result).toEqual([]);
  expect(
    workspaceShellEnvironment('darwin', env, '/projects/A', roots, undefined, discovery),
  ).toEqual({
    PATH: '/usr/bin:/projects/A/sdk/launchers',
    ALPHA_INSTALL: '/projects/A/sdk',
  });
  expect(
    workspaceShellEnvironment('darwin', env, '/projects/B', roots, undefined, discovery),
  ).toEqual({
    PATH: '/usr/bin:/projects/B/sdk/launchers',
    BETA_INSTALL: '/projects/B/sdk',
  });
});

const mac = test.skipIf(process.platform !== 'darwin');
mac(
  'macOS detects only executable files in declared local SDKs without executing them',
  async () => {
    const home = temporaryDirectory('kite-declared-sdk-');
    try {
      const sdk = join(home, 'arbitrary kit');
      const bin = join(sdk, 'commands');
      mkdirSync(bin, { recursive: true });
      const marker = join(home, 'executed');
      writeFileSync(join(sdk, 'notes'), 'not executable', { mode: 0o600 });
      writeFileSync(join(bin, 'probe'), '#!/bin/sh\ntouch "' + marker + '"\n', { mode: 0o700 });
      const result = await desktopToolPaths(home, '/bin/zsh', '/usr/bin:/bin', {
        CUSTOM_INSTALL: sdk,
      });
      expect(result.PATH).toBe('/usr/bin:/bin:' + bin);
      expect(existsSync(marker)).toBeFalse();
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);
mac('static tool discovery extends an inherited PATH longer than 16 KiB', async () => {
  const home = temporaryDirectory('long-desktop-path-');
  try {
    mkdirSync(join(home, 'bin'));
    const inherited = Array.from({ length: 200 }, (_, i) =>
      join(home, 'x'.repeat(96), String(i)),
    ).join(':');
    writeFileSync(join(home, '.zshrc'), 'export PATH="$HOME/bin:$PATH"\n');
    expect((await desktopToolPaths(home, '/bin/zsh', inherited)).PATH).toBe(
      inherited + ':' + join(home, 'bin'),
    );
  } finally {
    removeTemporaryDirectory(home);
  }
});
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
      writeFileSync(join(home, '.bash_profile'), '');
      expect(await desktopToolPaths(home, '/bin/bash', '/bin')).toEqual({});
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
        [
          'export localKit="$ACME_SDK_ROOT"',
          'export PATH="$localKit/bin:$PATH"',
          'export PATH="$API_SECRET_ROOT/bin:$PATH"',
        ].join('\n'),
      );
      const result = await desktopToolPaths(home, '/bin/zsh', '/usr/bin', {
        ACME_SDK_ROOT: join(home, 'kit'),
        API_SECRET_ROOT: join(home, 'other'),
      });
      expect(result.PATH).toBe(join(home, 'kit/bin') + ':/usr/bin');
      expect(result.API_SECRET_ROOT).toBeUndefined();
      expect(result.localKit).toBeUndefined();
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
