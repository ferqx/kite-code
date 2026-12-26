import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve, win32 } from 'node:path';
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
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { launchPairedService } from '../../src/paired';
import { windowsAccountPaths } from '../../src/windows-account-paths';
import {
  desktopAccountEnvironment,
  optionalDiscovery,
  profileLocations,
  withWindowsProfile,
} from '../../src/windows-desktop-paths';

test('desktop paths retain precedence and skip aliases, remote and relative additions', () => {
  expect(
    desktopAccountEnvironment(
      { Path: 'D:/existing', PathExt: '.EXE;.CMD;.ABC' },
      { PATH: 'd:\\EXISTING;C:/SDK;.;\\\\other\\share', PATHEXT: '.EXE' },
    ),
  ).toEqual({ PATH: 'D:/existing;C:\\SDK', PATHEXT: '.EXE;.CMD;.ABC' });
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
    for (const name of ['bash', 'ps']) {
      const bin = dir(join(dir(join(home, name + ' kit')), 'bin'));
      copyFileSync(join(system, 'hostname.exe'), join(bin, 'kiteprobe.exe'));
    }
    createPrivateText(
      join(home, '.bashrc'),
      'echo sourced > "$HOME/sourced.txt"\nexport KIT_ROOT="$HOME/bash kit"\nexport PATH="$KIT_ROOT/bin:$PATH"\n',
    );
    for (const edition of ['PowerShell', 'WindowsPowerShell']) {
      createPrivateText(
        join(dir(join(docs, edition)), 'Microsoft.PowerShell_profile.ps1'),
        '$env:KIT_ROOT = "$env:USERPROFILE\\ps kit"\n$env:Path = "$env:KIT_ROOT\\bin;$env:Path"\n[IO.File]::WriteAllText(\'' +
          marker.replaceAll("'", "''") +
          '\', "sourced")\n',
      );
    }
    const env = desktopAccountEnvironment({
      SystemRoot: win32.dirname(system),
      HOME: home,
      USERPROFILE: home,
      PATH: system,
      PATHEXT: '.EXE;.CMD;.CUSTOM',
      BASH_ENV: join(home, '.bashrc'),
    });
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
        { command: ps ? '$env:PATHEXT; kiteprobe.exe' : 'kiteprobe.exe' },
        { executionId: name, sessionId: 'desktop', signal: new AbortController().signal },
      );
      let output = '';
      try {
        for await (const e of job.observe(handle))
          if (e.type === 'output' && 'content' in e) output += e.content;
      } finally {
        await job.dispose(handle);
      }
      expect(output.toLowerCase()).toContain(hostname().toLowerCase());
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
    expect(paths()).toEqual(['d:\\acme kit\\bin', 'c:\\old', 'c:\\tail']);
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
  'default desktop Service restores Git and runs a profile tool from an inherited SDK',
  async () => {
    requireUnelevatedWindowsUser();
    const home = temporaryDirectory('kite-desktop-start-');
    const system = windowsSystemDirectory();
    const kit = join(home, 'fixture SDK');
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
            Array.from({ length: 130 }, (_, i) => ['DISCOVERY_NOISE_' + i, 'unused']),
          ),
          HOME: home,
          USERPROFILE: home,
          PATH: system,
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

test('expired discovery still bounds the desktop dispatch environment', async () => {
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
  expect(config?.env).toEqual({ PATH: 'C:/Windows' });
});
