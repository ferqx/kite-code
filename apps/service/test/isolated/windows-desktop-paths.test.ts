import { expect, spyOn, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, symlinkSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import type { ToolResult } from '@kite-ai/agent/extensions';
import { createWindowsShellJob, windowsSystemDirectory } from '@kite-ai/agent/jobs/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import {
  captureInstalledWindowsGitBashRuntime,
  discoverInstalledWindowsGitBash,
} from '../../../../packages/agent/src/jobs/windows-git-bash';
import { discoverPreferredWindowsPowerShell } from '../../../../packages/agent/src/jobs/windows-powershell';
import { requireUnelevatedWindowsUser } from '../../../../packages/agent/src/jobs/windows-shell';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { launchPairedService } from '../../src/paired';
import { fixedDrivePaths, windowsAccountPaths } from '../../src/windows-account-paths';
import {
  desktopAccountEnvironment,
  desktopGitSearchPath,
  optionalDiscovery,
  profileLocations,
  withWindowsProfile,
} from '../../src/windows-desktop-paths';
import { discoverWindowsToolDirectories } from '../../src/windows-tool-directories';
import {
  workspaceShellEnvironment,
  workspaceShellRoots,
} from '../../src/workspace-shell-environment';

const localDrive =
  process.platform === 'win32' ? win32.parse(process.execPath).root.slice(0, 2) : 'C:';

test('desktop paths retain precedence and skip aliases, remote and relative additions', () => {
  expect(
    desktopAccountEnvironment(
      { Path: 'D:/existing', PathExt: '.EXE;.CMD;.ABC' },
      { PATH: 'd:\\EXISTING;' + localDrive + '/SDK;.;\\\\other\\share', PATHEXT: '.EXE' },
    ),
  ).toEqual({ PATH: 'D:/existing;' + localDrive + '\\SDK', PATHEXT: '.EXE;.CMD;.ABC' });
  const home = 'D:\\User Name';
  for (const ps of [true, false]) {
    const result = profileLocations(
      ps
        ? [
            '$env:SDK_ROOT = "$env:USERPROFILE\\Tools"',
            '$env:Path = "$env:SDK_ROOT\\bin;$env:Path"',
            '$env:Path += ";$(Get-Location)"',
            '$env:Path = "$env:PRIVATE_KEY\\bin"',
          ]
        : [
            'export SDK_ROOT="$HOME/Tools"',
            'export PATH="$SDK_ROOT/bin:$PATH"',
            'export PATH="$(pwd):$PATH"',
            'export PATH="$PRIVATE_KEY/bin:$PATH"',
          ],
      home,
      ps,
    );
    expect(result.selectors).toEqual({ SDK_ROOT: win32.join(home, 'Tools') });
    expect(result.additions.map((p) => win32.normalize(p))).toEqual([
      win32.join(home, 'Tools', 'bin'),
    ]);
  }
});

const windows = process.platform === 'win32' && process.arch === 'x64';
test('checkout bindings isolate package, Git and virtual environment state without mutating the desktop', () => {
  const active = 'D:\\Code\\项目 A';
  const other = 'D:\\Code\\项目 AB';
  const prefix = win32.join(active, 'custom-env');
  const machines = '"C:\\Tools Home";E:\\shared\\bin';
  const env = Object.freeze({
    Path: '"' + active + '\\node_modules\\.bin";' + prefix + '\\Scripts;' + machines,
    Git_Dir: active + '\\.git',
    GIT_WORK_TREE: active.toLowerCase(),
    GIT_INDEX_FILE: active + '\\.git\\index',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'fixture',
    GIT_CONFIG_VALUE_0: 'old-value',
    GIT_SSH: 'C:\\system\\ssh.exe',
    npm_config_local_prefix: active,
    npm_package_json: active + '\\package.json',
    npm_config_registry: 'https://registry.invalid',
    INIT_CWD: active,
    VIRTUAL_ENV: prefix,
    VIRTUAL_ENV_PROMPT: 'project-a',
    NODE_PATH: active + '\\node_modules;E:\\libraries',
    KITE_SHELL_TOOL_DIRS: active + '\\scripts;C:\\portable',
    TOOLCHAIN_HOME: 'E:\\shared',
  });
  const first = workspaceShellEnvironment('win32', env, active + '\\packages\\one');
  expect(first.Path).toBe(env.Path);
  expect(first.VIRTUAL_ENV).toBe(prefix);
  expect(first).not.toHaveProperty('GIT_INDEX_FILE');
  expect(workspaceShellEnvironment('win32', env, other)).toEqual({
    Path: machines,
    GIT_SSH: env.GIT_SSH,
    npm_config_registry: env.npm_config_registry,
    NODE_PATH: 'E:\\libraries',
    KITE_SHELL_TOOL_DIRS: 'C:\\portable',
    TOOLCHAIN_HOME: env.TOOLCHAIN_HOME,
  });
  expect(workspaceShellEnvironment('win32', env, active)).toEqual(first);
});

test('an external shared environment survives switching workspaces without a launch project', () => {
  const env = {
    PATH: 'C:\\Tools\\venv\\Scripts;C:\\SDK\\bin',
    VIRTUAL_ENV: 'C:\\Tools\\venv',
    USERPROFILE: 'C:\\Users\\tester',
  };
  expect(workspaceShellEnvironment('win32', env, 'D:\\checkout')).toEqual(env);
});

test('a Git installation selector remains usable while repository state cannot add tools', () => {
  const env = {
    GIT_HOME: 'C:\\Installed Tools',
    GIT_DIR: 'D:\\project\\.git',
    GIT_COMMON_DIR: 'D:\\project\\.git',
    npm_config_local_prefix: 'D:\\project',
  };
  const profile = profileLocations(
    [
      'PATH="$GIT_HOME/cmd:$PATH"',
      'PATH="$GIT_DIR/hooks:$PATH"',
      'PATH="$GIT_COMMON_DIR/tools:$PATH"',
      'PATH="$npm_config_local_prefix/scripts:$PATH"',
    ],
    'C:\\home',
    false,
    env,
  );
  expect(profile.additions).toEqual(['C:/Installed Tools/cmd']);
  expect(workspaceShellEnvironment('win32', env, 'D:\\other')).toEqual({ GIT_HOME: env.GIT_HOME });
});

test('an explicit PATH may reference a custom local variable without exporting it as an SDK', () => {
  const env = {
    'Dev.Store': 'D:/Custom Tool Store',
    DEVSTORE: 'D:/Custom Tool Store',
    NODE_OPTIONS: 'C:/ignored',
    BUN_OPTIONS: 'C:/ignored',
    API_TOKEN: 'C:/private',
  };
  const docs = [
    profileLocations(
      [
        `\${env:Local-Kit} = "\${env:Dev.Store}\\tools"`,
        `\${eNv:pAtH} = "\${env:Local-Kit}\\bin;\${ENV:PATH}"`,
        `\${env:PaTh} += ";C:\\more"`,
        '$env:Path = "$env:NODE_OPTIONS\\bin;$env:Path"',
        '$env:Path = "$env:API_TOKEN\\bin;$env:Path"',
      ],
      'C:/home',
      true,
      env,
    ),
    profileLocations(
      [
        'export LOCAL_KIT="$DEVSTORE/tools"',
        'PATH="$LOCAL_KIT/bin:$PATH"',
        'PATH+=:/c/more',
        'PATH="$BUN_OPTIONS/bin:$PATH"',
        'PATH="$API_TOKEN/bin:$PATH"',
      ],
      'C:/home',
      false,
      env,
    ),
  ];
  for (const doc of docs) {
    expect(doc.additions.map((path) => win32.normalize(path).toLowerCase())).toEqual([
      'd:\\custom tool store\\tools\\bin',
      'c:\\more',
    ]);
    expect(doc.selectors).toEqual({});
  }
});

test('registered roots isolate arbitrary tool names and nested worktrees across pages', async () => {
  const page = Array.from({ length: 200 }, (_, index) => ({
    name: 'other',
    rootUri: 'not-a-file-url',
    id: String(index).padStart(3, '0'),
  }));
  const calls: string[] = [];
  const roots = await workspaceShellRoots('win32', {
    async listWorkspaces(options) {
      calls.push(options?.afterId ?? '');
      return options?.afterId
        ? [{ id: '300', name: 'original', rootUri: 'file:///D:/Code/Launch%20Project' }]
        : page;
    },
  });
  expect(calls).toEqual(['', '199']);
  const project = 'D:\\code\\launch project';
  const custom = join(project, 'env-' + randomUUID());
  const current = win32.join(project, 'worktrees', 'new');
  const env = {
    VIRTUAL_ENV: custom,
    PATH: win32.join(custom, 'Scripts') + ';C:\\SDK',
    PERSONAL_TOOLCHAIN: win32.join(project, 'compiler'),
  };
  expect(workspaceShellEnvironment('win32', env, project, roots)).toEqual(env);
  for (const root of ['D:\\other', current]) {
    expect(workspaceShellEnvironment('win32', env, root, roots, project)).toEqual({
      PATH: 'C:\\SDK',
    });
  }
  expect(workspaceShellEnvironment('win32', env, 'D:\\other', roots)).toEqual({ PATH: 'C:\\SDK' });
  const controller = new AbortController();
  await expect(
    workspaceShellRoots(
      'win32',
      {
        async listWorkspaces() {
          controller.abort(Error('cancelled'));
          return page;
        },
      },
      controller.signal,
    ),
  ).rejects.toThrow('cancelled');
});
test.skipIf(!windows)('account paths cannot introduce a disconnected or mapped drive', () => {
  const paths = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (drive) => drive + ':/tools');
  const fixed = new Set(fixedDrivePaths(paths));
  const inherited = 'C:/inherited';
  expect(
    desktopAccountEnvironment(
      { Path: inherited },
      { PATH: paths.filter((path) => !fixed.has(path)).join(';') },
    ).PATH,
  ).toBe(inherited);
});

function bashOptions(home: string, extra: Record<string, string> = {}) {
  return {
    platform: 'win32' as const,
    configurationId: 'fixture',
    env: { HOME: home, PATH: 'C:/inherited', ...extra },
    supervisorPath: 'fixture',
    bunExecutable: 'fixture',
    shellExecutable: 'fixture',
    windows: {
      kind: 'native-git-bash' as const,
      stateRoot: 'fixture',
      fullShellExecutable: 'fixture',
    },
  };
}

test('PowerShell distinguishes automatic HOME from the inherited environment and Bash respects quoted tildes', () => {
  expect(profileLocations(['$env:Path = "$env:HOME/tools"'], 'C:/profile', true).additions).toEqual(
    [],
  );
  expect(
    profileLocations(['$env:Path = "$env:HOME/tools;$HOME/bin"'], 'C:/profile', true, {
      HOME: 'D:/custom',
    }).additions,
  ).toEqual(['D:/custom/tools', 'C:/profile/bin']);
  expect(profileLocations(['PATH=~/real:"~/literal":$PATH'], 'D:/custom', false).additions).toEqual(
    ['D:/custom/real'],
  );
});

test('a quoted installation variable works in both static profile dialects', () => {
  for (const ps of [false, true]) {
    const profile = ps
      ? '$env:Path = "$env:ENGINE_ROOT/tools;$env:Path"'
      : 'export PATH="$ENGINE_ROOT/tools:$PATH"';
    const { additions } = profileLocations([profile], 'C:/home', ps, {
      ENGINE_ROOT: '"D:/Custom Engine"',
    });
    expect(additions.map((dir) => win32.normalize(dir))).toEqual(['D:\\Custom Engine\\tools']);
  }
});

test.skipIf(!windows)(
  'stale selectors cannot hide a valid installation or override the process',
  async () => {
    const home = temporaryDirectory('kite-sdk-priority-');
    try {
      const dir = join(home, 'active');
      const previous = join(home, 'old');
      for (const folder of [dir, previous]) {
        privateDirectory(folder);
        createPrivateText(join(folder, 'tool.exe'), 'never run');
      }
      const account = {
        ...Object.fromEntries(
          Array.from({ length: 32 }, (_, i) => ['SDK_' + i + '_ROOT', join(home, 'missing' + i)]),
        ),
        OLD_ROOT: previous,
        CURRENT_HOME: dir,
      };
      const result = await withWindowsProfile(
        bashOptions(home, { Old_Root: '' }),
        undefined,
        AbortSignal.timeout(2500),
        account,
      );
      expect(result?.env.PATH).toBe('C:/inherited;' + dir);
      expect(result?.env).not.toHaveProperty('OLD_ROOT');
      expect(result?.env.Old_Root).toBe('');
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);

test.skipIf(!windows)(
  'an explicit PATH replacement cannot be undone by inferred SDK directories',
  async () => {
    const home = temporaryDirectory('kite-path-replace-');
    try {
      const old = join(home, 'old', 'commands');
      const current = join(home, 'current');
      for (const dir of [old, current]) privateDirectory(dir);
      createPrivateText(join(old, 'obsolete.exe'), 'not launched');
      createPrivateText(
        join(home, '.bashrc'),
        'export PATH="$OLD_SDK/commands:$PATH"\nexport PATH="$HOME/current"',
      );
      const result = await withWindowsProfile(bashOptions(home, { OLD_SDK: dirname(old) }));
      expect(result?.env.PATH).toBe(`C:/inherited;${current}`);
      const link = join(home, 'linked');
      symlinkSync(dirname(old), link, 'junction');
      const viaAlias = await withWindowsProfile(
        bashOptions(home, { PHYSICAL_ROOT: dirname(old), OLD_SDK: link }),
      );
      expect(viaAlias?.env.PATH).toBe(`C:/inherited;${current}`);
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);

test.skipIf(!windows)(
  'installation probes cover every batch of valid directory variables',
  async () => {
    const home = temporaryDirectory('kite-many-sdks-');
    try {
      const roots = Array.from({ length: 40 }, (_, index) => {
        const path = join(home, 'tool-' + index);
        privateDirectory(path);
        createPrivateText(join(path, 'tool-' + index + '.exe'), 'never run');
        return path;
      });
      const env = Object.fromEntries(roots.map((root, i) => ['SDK_' + i + '_ROOT', root]));
      const tools = await discoverWindowsToolDirectories(
        { HOME: home, ...env },
        false,
        AbortSignal.timeout(5000),
      );
      expect(tools.map((tool) => tool.dir)).toEqual(roots);
    } finally {
      removeTemporaryDirectory(home);
    }
  },
  15000,
);

test.skipIf(!windows)(
  'two local names for one installation do not hide the selected version',
  async () => {
    const home = temporaryDirectory('kite-linked-sdk-');
    try {
      const release = join(home, 'v3.1.0');
      const link = join(home, 'active');
      privateDirectory(join(release, 'commands'));
      createPrivateText(join(release, 'commands', 'custom.exe'), 'not launched');
      symlinkSync(release, link, 'junction');
      const result = await discoverWindowsToolDirectories(
        { HOME: home, SELECTED_HOME: link, RELEASE_ROOT: release },
        false,
        AbortSignal.timeout(2500),
      );
      expect(result).toHaveLength(1);
      expect(await fs.realpath(result[0]!.dir)).toBe(join(release, 'commands'));
      const config = await withWindowsProfile(
        bashOptions(home, {
          SELECTED_HOME: link,
          PATH: join(link, 'commands') + ';C:/inherited',
        }),
      );
      const registered = new Set([release.toUpperCase()]);
      const other = workspaceShellEnvironment(
        'win32',
        config!.env,
        join(home, 'other'),
        registered,
      );
      expect(other.PATH).toBe('C:/inherited');
      expect(other).not.toHaveProperty('SELECTED_HOME');
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);

test.skipIf(!windows)(
  'a stale later PATH entry cannot erase an already verified Git directory',
  async () => {
    const home = temporaryDirectory('kite-path-deadline-');
    const first = join(home, 'first');
    const late = join(home, 'late');
    privateDirectory(first);
    privateDirectory(late);
    createPrivateText(join(first, 'git.exe'), 'not launched');
    const controller = new AbortController();
    const complete = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    const stat = fs.stat;
    const probe = spyOn(fs, 'stat').mockImplementation((async (path: string) => {
      if (path === join(late, 'git.exe')) await pending.promise;
      const result = await stat(path);
      if (path === join(first, 'git.exe')) complete.resolve();
      return result;
    }) as typeof stat);
    try {
      const search = desktopGitSearchPath(first + ';' + late, controller.signal);
      await complete.promise;
      await Bun.sleep(0);
      controller.abort();
      expect(await search).toBe(first);
    } finally {
      controller.abort();
      pending.resolve();
      probe.mockRestore();
      removeTemporaryDirectory(home);
    }
  },
);

test('Windows search paths preserve quoted tool directories, direct selectors and SDK root aliases', () => {
  const pnpm = localDrive + '/pnpm home';
  const sdk = localDrive.toLowerCase() + '/sdk/';
  const env = desktopAccountEnvironment(
    { Path: '"D:/First Kit/bin";D:/Go/bin/', GoRoot: 'D:/Go/' },
    {
      PATH:
        'd:/first kit/BIN/;"' + pnpm + '";"' + localDrive + '/SDK/bin/";relative;\\\\server\\share',
      PNPM_HOME: pnpm,
      SDK_ROOT: sdk,
      GOROOT: 'C:/other',
      SECRET_ROOT: sdk,
    },
  );
  expect(env.PATH?.split(';').map((p) => win32.resolve(p).toLowerCase())).toEqual([
    'd:\\first kit\\bin',
    'd:\\go\\bin',
    win32.normalize(pnpm).toLowerCase(),
    win32.join(sdk, 'bin'),
  ]);
  expect(env).toMatchObject({ GoRoot: 'D:/Go/', PNPM_HOME: pnpm, SDK_ROOT: sdk });
  expect(env.SECRET_ROOT).toBe(sdk);
  expect(env).not.toHaveProperty('GOROOT');
});

test('Windows preserves every representable host variable and fills missing account values', () => {
  const env = {
    PATH: 'C:/bin',
    'ProgramFiles(x86)': 'C:/Programs',
    'npm_config_custom-option': 'keep',
    'a variable with spaces': 'keep',
    ['__proto__']: 'own value',
    '工具.目录': 'D:/安装',
    TOOL_FLAG: '',
    OTHER: 'x'.repeat(17000),
    ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['custom.' + i, '中'.repeat(60)])),
  };
  const result = desktopAccountEnvironment(env, {
    tool_flag: 'must not replace an empty selection',
    'account custom': 'from account',
  });
  expect(result).toEqual({ ...env, 'account custom': 'from account' });
  expect(Object.hasOwn(result, '__proto__')).toBeTrue();
});

test('long PATH additions remain eligible and quoted compiler lists stay workspace-scoped', () => {
  const locations = Array.from({ length: 1200 }, (_, i) => 'C:/long directory/' + i);
  const appended = desktopAccountEnvironment(
    { PATH: locations.join(';') },
    { PATH: localDrive + '/extra' },
  );
  expect(appended.PATH?.split(';')).toHaveLength(locations.length + 1);
  const profile = profileLocations(['$env:PATH = "' + locations.join(';') + '"'], 'C:/home', true);
  expect(profile.additions).toEqual(locations);

  const env = {
    PROJECT_CWD: 'D:/old',
    INCLUDE: '"D:/old/include";C:/SDK/include',
    Lib: 'D:/old/lib',
    LIBPATH: 'D:/old/lib;C:/SDK/lib',
    CLASSPATH: '"D:/old/classes";C:/shared',
    PATH: 'D:/old/sdk/bin;C:/Windows',
    ACME_HOME: 'D:/old/sdk',
    ...Object.fromEntries(Array.from({ length: 150 }, (_, i) => ['CUSTOM_' + i, String(i)])),
  };
  const current = workspaceShellEnvironment('win32', desktopAccountEnvironment(env, {}), 'D:/new');
  expect(current).toMatchObject({
    PATH: 'C:/Windows',
    INCLUDE: 'C:/SDK/include',
    LIBPATH: 'C:/SDK/lib',
    CLASSPATH: 'C:/shared',
    CUSTOM_149: '149',
  });
  for (const key of ['ACME_HOME', 'PROJECT_CWD', 'Lib']) expect(current).not.toHaveProperty(key);
  const nested = workspaceShellEnvironment(
    'win32',
    {
      npm_package_json: 'D:/repo/package.json',
      INIT_CWD: 'D:/repo/packages/ui',
      ACME_HOME: 'D:/repo/packages/ui/sdk',
      PATH: 'D:/repo/packages/ui/sdk/bin',
    },
    'D:/repo',
  );
  expect(nested).toEqual({
    ACME_HOME: 'D:/repo/packages/ui/sdk',
    PATH: 'D:/repo/packages/ui/sdk/bin',
  });
});

test.skipIf(!windows)(
  'a same-name tool in a different checkout does not mask the active installation',
  async () => {
    const home = temporaryDirectory('kite-tool-scopes-');
    try {
      const projects = [join(home, 'first'), join(home, 'second')];
      const dirs = projects.map((root) => join(root, 'sdk', 'custom'));
      for (const dir of dirs) {
        privateDirectory(dir);
        createPrivateText(join(dir, 'compiler.exe'), 'not launched');
      }
      const config = await withWindowsProfile(
        bashOptions(home),
        undefined,
        AbortSignal.timeout(2500),
        {
          ALPHA_SDK: dirname(dirs[0]!),
          BETA_SDK: dirname(dirs[1]!),
        },
      );
      expect(config!.env.PATH).toBe('C:/inherited');
      const roots = new Set(projects.map((dir) => dir.toUpperCase()));
      for (const i of [0, 1, 0]) {
        const scoped = workspaceShellEnvironment('win32', config!.env, projects[i]!, roots);
        expect(scoped.PATH).toBe('C:/inherited;' + dirs[i]);
        expect(scoped[i === 0 ? 'ALPHA_SDK' : 'BETA_SDK']).toBe(dirname(dirs[i]!));
        expect(scoped).not.toHaveProperty(i === 0 ? 'BETA_SDK' : 'ALPHA_SDK');
      }
      expect(config!.env.PATH).toBe('C:/inherited');
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);
test('static profile words resolve local roots and concatenations without evaluating expressions', () => {
  const env = { LocalAppData: 'C:/App Data', USERPROFILE: 'C:/account', ProgramFiles: 'D:/Apps' };
  for (const ps of [false, true]) {
    const lines = ps
      ? [
          '$env:GOROOT = "$env:ProgramFiles\\Go"',
          '$env:Path = "$env:GoRoot\\bin;" + $env:Path',
          '$env:Path += \';\' + "$env:LOCALAPPDATA\\Apps"',
          '$env:Path = "C:\\unsafe;" + (Get-Location)',
          '$env:Path = "C:\\unsafe;$($env:Path)"',
        ]
      : [
          'export GOROOT="$ProgramFiles/Go"',
          'export PATH="$GOROOT/bin":$PATH',
          'PATH+=:"$LOCALAPPDATA/Apps"',
          'export PATH="/c/unsafe":$(pwd)',
          'export PATH=/c/unsafe:$UNKNOWN',
        ];
    const result = profileLocations(lines, 'D:/home', ps, env);
    expect(result.additions.map((p) => win32.normalize(p))).toEqual([
      'D:\\Apps\\Go\\bin',
      'C:\\App Data\\Apps',
    ]);
    expect(result.selectors).toEqual({ GOROOT: 'D:\\Apps\\Go' });
  }
  expect(
    profileLocations(['PATH="$USERPROFILE/bin:$HOME/bin"'], 'D:/home', false, env).additions,
  ).toEqual(['C:/account/bin', 'D:/home/bin']);
});

test.skipIf(!windows)(
  'a standalone Git shim does not hide a later complete quoted installation',
  async () => {
    const shim = temporaryDirectory('kite-git-shim-');
    try {
      const installed = discoverInstalledWindowsGitBash();
      const cmd = resolve(dirname(installed.shell), '../../cmd');
      copyFileSync(join(windowsSystemDirectory(), 'hostname.exe'), join(shim, 'git.exe'));
      const search = await desktopGitSearchPath(`${shim};"${cmd}"`, AbortSignal.timeout(2500));
      expect(discoverInstalledWindowsGitBash(search)).toEqual(installed);
      expect(() => discoverInstalledWindowsGitBash(shim)).toThrow('windows_git_bash_unavailable');
      expect(await desktopGitSearchPath(cmd, AbortSignal.abort())).toBe('');
    } finally {
      removeTemporaryDirectory(shim);
    }
  },
);

test.skipIf(!windows)(
  'local SDKs need executable files and never displace an inherited tool',
  async () => {
    const home = temporaryDirectory('kite-sdk-paths-');
    try {
      const selected = [
        ['CONDA_PREFIX', 'python.exe'],
        ['JAVA_HOME', 'bin/java.exe'],
        ['GOROOT', 'bin/go.exe'],
        ['CARGO_HOME', 'bin/cargo.exe'],
        ['DOTNET_ROOT', 'dotnet.exe'],
        ['BUN_INSTALL', 'bin/bun.exe'],
        ['NVM_SYMLINK', 'node.exe'],
        ['PNPM_HOME', 'pnpm.cmd'],
        ['GRADLE_HOME', 'bin/gradle.bat'],
        ['ANDROID_SDK_ROOT', 'platform-tools/adb.exe'],
        ['CUSTOM_TOOLCHAIN_INSTALL', `自定义 ${randomUUID()}/${randomUUID()}.EXE`],
        ['FUTURE_SDK', `commands-${randomUUID()}/${randomUUID()}.cmd`],
        ['ACME_BIN', `${randomUUID()}.custom`],
      ] as const;
      const account: Record<string, string> = {};
      const dirs = [join(home, 'inherited tools')];
      privateDirectory(dirs[0]!);
      createPrivateText(join(dirs[0]!, 'node.exe'), 'first');
      for (const [key, filename] of selected) {
        const root = join(home, `${key} 工具`);
        const file = join(root, filename);
        privateDirectory(dirname(file));
        createPrivateText(file, 'never execute this fixture');
        account[key] = root;
        dirs.push(dirname(file));
      }
      for (const key of ['DOCS_ROOT', 'SECRET_HOME', 'TEMP_DIR', 'WORKSPACE_ROOT']) {
        const root = join(home, key);
        privateDirectory(root);
        createPrivateText(join(root, key === 'DOCS_ROOT' ? 'manual.txt' : `${key}.exe`), 'unused');
        account[key] = root;
      }
      const versions = join(home, 'versions');
      for (const version of ['old', 'new']) {
        const folder = join(versions, version);
        privateDirectory(folder);
        createPrivateText(join(folder, 'ambiguous.exe'), 'unused');
      }
      account.COMPILER_HOME = versions;
      const versioned = join(versions, 'v1.2.3');
      privateDirectory(versioned);
      createPrivateText(join(versioned, 'unselected.exe'), 'unused');
      for (const [key, file] of [
        ['FIRST_SDK', 'conflict.exe'],
        ['SECOND_SDK', 'Conflict.cmd'],
      ] as const) {
        const root = join(home, key);
        privateDirectory(root);
        createPrivateText(join(root, file), 'unused');
        account[key] = root;
      }
      account.CUSTOM_ALIAS_ROOT = account.FUTURE_SDK!;
      const snapshot = await withWindowsProfile(
        {
          platform: 'win32',
          configurationId: 'sdk',
          env: {
            HOME: home,
            PATH: dirs[0]!,
            PATHEXT: '.EXE;.CMD;.BAT;.CUSTOM',
            DENO_INSTALL: home,
          },
          supervisorPath: 'fixture',
          bunExecutable: 'fixture',
          shellExecutable: 'fixture',
          windows: {
            kind: 'native-git-bash',
            stateRoot: 'fixture',
            fullShellExecutable: 'fixture',
          },
        },
        undefined,
        AbortSignal.timeout(2500),
        account,
      );
      expect(snapshot!.env.PATH?.split(';')).toEqual(dirs);
      for (const [key] of selected) expect(snapshot!.env[key]).toBe(account[key]);
      for (const key of ['DOCS_ROOT', 'SECRET_HOME', 'TEMP_DIR', 'WORKSPACE_ROOT', 'COMPILER_HOME'])
        expect(snapshot!.env).not.toHaveProperty(key);
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);

test.skipIf(!windows)(
  'desktop paired child inherits the current process and account discovery restores missing system paths',
  async () => {
    const root = temporaryDirectory('kite-pair-path-');
    const report = join(root, 'report.json');
    const account = windowsAccountPaths();
    const system = windowsSystemDirectory();
    expect(
      desktopAccountEnvironment({ Path: root }, account).PATH?.toLowerCase().split(';'),
    ).toContain(system.toLowerCase());
    const previous = process.env.KITE_PAIRED_SECRET;
    process.env.KITE_PAIRED_SECRET = root;
    try {
      const service = await launchPairedService({
        entrypoint: join(import.meta.dir, '../fixtures/paired-proxy-child.ts'),
        profile: selectProfile({ dataRoot: join(root, 'data'), profile: 'disposable' }),
        instanceId: 'desktop-path',
        buildId: 'fixture-env',
        apiMajor: 1,
        requiredCapabilities: ['commands'],
        windowsDesktop: true,
        hostConfiguration: { report, requests: [] },
      });
      try {
        expect(JSON.parse(readFileSync(report, 'utf8')).desktopEnvironment.custom).toBe(
          createHash('sha256').update(root).digest('hex'),
        );
      } finally {
        await service.close();
      }
    } finally {
      if (previous === undefined) delete process.env.KITE_PAIRED_SECRET;
      else process.env.KITE_PAIRED_SECRET = previous;
    }
  },
  30000,
);

test.skipIf(!windows)(
  'original Bash and PowerShell run only their profile tool, without running startup code',
  async () => {
    try {
      requireUnelevatedWindowsUser();
    } catch (error) {
      if (process.env.KITE_TEST_STANDARD_USER === '1') throw error;
      expect(error).toMatchObject({ message: 'windows_native_shell_elevated' });
      return;
    }
    const home = temporaryDirectory('kite-desktop-path-');
    const dir = (path: string) => {
      privateDirectory(path);
      return path;
    };
    const docs = dir(join(home, 'Documents'));
    const cwd = dir(join(home, 'workspace'));
    const controlBase = dir(join(home, 'control'));
    const system = windowsSystemDirectory();
    const marker = join(home, 'sourced.txt');
    const variable = `CUSTOM_${randomUUID().replaceAll('-', '').toUpperCase()}_INSTALL`;
    const tool = `probe-${randomUUID()}.exe`;
    const folder = `命令 ${randomUUID()}`;
    const venv = dir(join(home, '虚拟 环境'));
    const scripts = dir(join(venv, 'Scripts'));
    copyFileSync(join(system, 'hostname.exe'), join(scripts, 'python.exe'));
    const empty = dir(join(home, 'empty'));
    dir(join(empty, 'bin'));
    for (const name of ['bash', 'ps']) {
      const bin = dir(join(dir(join(home, name + ' kit')), 'bin'));
      copyFileSync(join(system, 'hostname.exe'), join(bin, 'kiteprobe.exe'));
      const directory = dir(join(dir(join(home, name + ' extras')), folder));
      copyFileSync(join(system, 'hostname.exe'), join(directory, tool));
    }
    createPrivateText(
      join(home, '.bashrc'),
      'echo sourced > "$HOME/sourced.txt"\nexport KIT_ROOT="$HOME/bash kit"\nexport PATH="$KIT_ROOT/bin":$PATH\n' +
        `export ${variable}="$HOME/bash extras"\n`,
    );
    for (const edition of ['PowerShell', 'WindowsPowerShell']) {
      createPrivateText(
        join(dir(join(docs, edition)), 'Microsoft.PowerShell_profile.ps1'),
        `$env:${variable} = "$env:USERPROFILE\\ps extras"\n` +
          `\${env:工具.目录} = "$env:USERPROFILE\\ps kit"\n\${env:KIT_ROOT} = \${env:工具.目录}\n\${env:Path} = "$env:KIT_ROOT\\bin;" + $env:Path\n[IO.File]::WriteAllText('` +
          marker.replaceAll("'", "''") +
          '\', "sourced")\n',
      );
    }
    const env = desktopAccountEnvironment(
      {
        SystemRoot: win32.dirname(system),
        HOME: home,
        USERPROFILE: home,
        Virtual_Env: venv,
        JAVA_HOME: empty,
        PATH: system,
        PATHEXT: '.EXE;.CMD;.CUSTOM',
        BASH_ENV: join(home, '.bashrc'),
      },
      {},
    );
    const supervisorPath = resolve(
      import.meta.dir,
      '../../../../packages/agent/dist/platform/process/windows-shell/kite-windows-runner.exe',
    );
    const bash = discoverInstalledWindowsGitBash();
    const installed = await captureInstalledWindowsGitBashRuntime(bash.shell);
    const powerShell = await discoverPreferredWindowsPowerShell();
    for (const ps of [false, true]) {
      const name = ps ? 'ps' : 'bash';
      const stateRoot = dir(join(home, name));
      const backend = ps
        ? { kind: 'powershell' as const, powerShell, stateRoot }
        : { kind: 'native-git-bash' as const, fullShellExecutable: bash.fullShell, stateRoot };
      const shellExecutable = ps ? powerShell.executable.canonical : bash.shell;
      const config = await withWindowsProfile(
        {
          platform: 'win32',
          windows: backend,
          configurationId: name,
          bunExecutable: process.execPath,
          env,
          shellExecutable,
          supervisorPath,
        },
        docs,
      );
      expect(config!.env.KIT_ROOT).toBe(join(home, name + ' kit'));
      expect(config!.env.PATH).not.toContain(join(home, (ps ? 'bash' : 'ps') + ' kit'));
      expect(config!.env[variable]).toBe(join(home, name + ' extras'));
      expect(config!.env.PATH?.split(';').slice(0, 2)).toEqual([
        system,
        join(home, name + ' kit', 'bin'),
      ]);
      expect(config!.env.PATH?.split(';').slice(2).sort()).toEqual(
        [join(home, name + ' extras', folder), scripts].sort(),
      );
      const job = await createWindowsShellJob(
        {
          ...backend,
          env: config!.env,
          supervisorPath,
          shellExecutable,
          controlBase,
          cwd,
          expectedNativeRuntimeIdentity: ps ? undefined : installed.identity,
          executionScope: () => ({ filesystem: 'full_access', network: 'internet' }),
        },
        undefined,
        ps ? undefined : installed,
      );
      const handle = await job.start(
        {
          command: ps
            ? `$env:PATHEXT; kiteprobe.exe; python.exe; ${tool}`
            : `kiteprobe.exe && python.exe && ${tool}`,
        },
        { executionId: name, sessionId: 'desktop', signal: new AbortController().signal },
      );
      let output = '';
      let terminal: ToolResult | undefined;
      try {
        for await (const e of job.observe(handle)) {
          if (e.type === 'output' && 'content' in e) output += e.content;
          if (e.type === 'terminal') terminal = e.result;
        }
      } finally {
        await job.dispose(handle);
      }
      expect(terminal).toMatchObject({
        outcome: 'succeeded',
        details: { exitCode: 0, cleanupConfirmed: true },
      });
      expect(
        output
          .toLowerCase()
          .split(/\r?\n/)
          .filter((line) => line === hostname().toLowerCase()),
      ).toHaveLength(3);
      if (ps) expect(output).toContain('.CUSTOM');
      expect(existsSync(marker)).toBe(false);
    }
  },
  120000,
);

test('later PATH declarations prepend, append or replace the previous search list', () => {
  const env = {
    ACME_SDK_ROOT: 'D:\\Acme Kit',
    SECRET_ROOT: 'D:\\private',
    NODE_HOME: 'D:\\node',
    REMOTE_ROOT: '\\\\host\\share',
  };
  for (const ps of [false, true]) {
    const lines = ps
      ? [
          '$env:Path = "C:\\old;$env:Path"',
          '$env:Path = "$env:acme_sdk_root\\bin;$env:Path"',
          '$env:Path += ";C:\\tail"',
          '$env:Path = "$env:SECRET_ROOT\\bin;$env:Path"',
          '$env:Path = "$env:NODE_HOME\\bin;$env:Path"',
          '$env:Path = "$env:REMOTE_ROOT\\bin;$env:Path"',
        ]
      : [
          'export PATH="/c/old:$PATH"',
          'export PATH="$ACME_SDK_ROOT/bin:$PATH"',
          'PATH+=":/c/tail"',
          'PATH="$SECRET_ROOT/bin:$PATH"',
          'PATH="$NODE_HOME/bin:$PATH"',
          'PATH="$REMOTE_ROOT/bin:$PATH"',
        ];
    const paths = () =>
      profileLocations(lines, 'C:/user', ps, env).additions.map((p) =>
        win32.normalize(p).toLowerCase(),
      );
    expect(paths()).toEqual(['d:\\node\\bin', 'd:\\acme kit\\bin', 'c:\\old', 'c:\\tail']);
    lines.push(ps ? '$env:Path = "C:\\only"' : 'PATH=/c/only');
    expect(paths()).toEqual(['c:\\only']);
  }
});

test('optional desktop discovery stops waiting and ignores a late completion', async () => {
  const controller = new AbortController();
  const slow = Promise.withResolvers<string>();
  const result = optionalDiscovery(controller.signal, () => slow.promise, 'inherited');
  controller.abort();
  expect(await result).toBe('inherited');
  slow.resolve('late');
  expect(
    await optionalDiscovery(
      controller.signal,
      async () => {
        throw Error('unexpected read');
      },
      'base',
    ),
  ).toBe('base');
});

test.skipIf(!windows || process.env.KITE_TEST_STANDARD_USER !== '1')(
  'default desktop Service restores Git and an SDK and keeps launch tools in their own project',
  async () => {
    requireUnelevatedWindowsUser();
    const home = temporaryDirectory('kite-desktop-start-');
    const system = windowsSystemDirectory();
    const kit = join(home, 'fixture SDK');
    const launch = join(home, 'launch project');
    const dependencies = join(launch, 'node_modules', '.bin');
    const virtual = join(launch, '环境 ' + randomUUID());
    privateDirectory(dependencies);
    privateDirectory(join(virtual, 'Scripts'));
    createPrivateText(join(launch, 'package.json'), '{}');
    createPrivateText(join(virtual, 'pyvenv.cfg'), 'home = ' + home);
    copyFileSync(join(system, 'hostname.exe'), join(dependencies, 'kiteprojectprobe.exe'));
    const local = join(home, 'workspace', 'node_modules', '.bin');
    privateDirectory(local);
    const firstSdk = join(launch, 'sdk');
    const secondSdk = join(home, 'workspace', 'sdk');
    for (const sdk of [firstSdk, secondSdk]) {
      privateDirectory(join(sdk, 'commands'));
      copyFileSync(join(system, 'hostname.exe'), join(sdk, 'commands', 'kite-scoped.exe'));
    }
    createPrivateText(join(home, 'workspace', 'package.json'), '{}');
    copyFileSync(join(system, 'hostname.exe'), join(local, 'kiteprojectprobe.exe'));
    for (const dir of [join(home, 'workspace'), kit, join(kit, 'bin')]) privateDirectory(dir);
    copyFileSync(join(system, 'hostname.exe'), join(kit, 'bin', 'kiteprobe.exe'));
    createPrivateText(
      join(home, '.bashrc'),
      'export PATH="$ACME_SDK_ROOT/bin:$PATH"\necho sourced > "$HOME/sourced.txt"\n',
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !['PATH', 'USERPROFILE', 'HOME', 'BASH_ENV', 'ENV'].includes(key.toUpperCase()),
      ),
    );
    const child = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, '../fixtures/windows-desktop-startup.ts')],
      {
        env: {
          ...env,
          ...Object.fromEntries(
            Array.from({ length: 260 }, (_, i) => ['DISCOVERY_NOISE_' + i, 'unused']),
          ),
          HOME: home,
          USERPROFILE: home,
          PATH: [dependencies, join(virtual, 'Scripts'), system].join(';'),
          VIRTUAL_ENV: virtual,
          FIRST_SDK: firstSdk,
          SECOND_SDK: secondSdk,
          LARGE_VALUE: 'x'.repeat(22000),
          MULTIBYTE: '中'.repeat(16000),
          'custom.application-name': 'supplied',
          ACME_SDK_ROOT: kit,
        },
        timeout: 70000,
      },
    );
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(existsSync(join(home, 'sourced.txt'))).toBe(false);
  },
  80000,
);

test('expired discovery keeps the complete desktop dispatch environment', async () => {
  const config = await withWindowsProfile(
    {
      platform: 'win32',
      configurationId: 'expired',
      env: { PATH: 'C:/Windows', payload: 'x'.repeat(17000) },
      supervisorPath: 'fixture',
      bunExecutable: 'bun',
      shellExecutable: 'bash',
      windows: { kind: 'native-git-bash', stateRoot: 'fixture', fullShellExecutable: 'bash' },
    },
    undefined,
    AbortSignal.abort(),
  );
  expect(config?.env).toEqual({ PATH: 'C:/Windows', payload: 'x'.repeat(17000) });
});
