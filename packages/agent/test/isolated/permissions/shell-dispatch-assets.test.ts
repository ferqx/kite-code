import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  launchIdentityAsync,
  verifyLaunchIdentitiesAsync,
} from '../../../src/jobs/launch-identity';
import {
  asset,
  createWorktreePowerShellReader,
  inspectShellAssets,
  prepareNativeGitBash,
  shellDispatchAssets,
  warmNativeGitBash,
} from '../../../src/permissions/shell-assets';
import { readOnlySearchCommand, windowsBashRead } from '../../../src/permissions/shell-search';
import { readUsesRipgrep } from '../../../src/permissions/workspace-shell-read';

test('warm Git Bash shares one installed runtime across concurrent and sequential bindings', async () => {
  const root = fs.realpathSync(await mkdtemp(join(tmpdir(), 'kite-warm-bash-')));
  try {
    for (const name of [
      'usr/bin/bash.exe',
      'usr/bin/msys-2.0.dll',
      'mingw64/bin/git.exe',
      'mingw64/libexec/git-core/helper.exe',
    ]) {
      const file = join(root, name);
      fs.mkdirSync(join(file, '..'), { recursive: true });
      await writeFile(file, 'fixture');
    }
    const shell = join(root, 'usr/bin/bash.exe');
    const windows = {
      kind: 'native-git-bash' as const,
      stateRoot: root,
      fullShellExecutable: shell,
    };
    let workers = 0;
    warmNativeGitBash(windows, shell, async () => {
      workers++;
      return undefined;
    });
    const bind = () => prepareNativeGitBash(windows, shell, false);
    const [a, b] = await Promise.all([bind(), bind()]);
    expect(a.runtime).toBe(b.runtime);
    expect((await bind()).runtime).toBe(a.runtime);
    expect(workers).toBe(0);
    await writeFile(shell, 'changed');
    await expect(a.runtime.verifyLaunch(new AbortController().signal)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worktree PowerShell discovery retries failures and shares parallel and later bindings', async () => {
  let probes = 0;
  const read = createWorktreePowerShellReader(async () => {
    if (++probes === 1) throw Error('unavailable');
    return { version: 'fixture' } as Awaited<
      ReturnType<
        typeof import('../../../src/jobs/windows-powershell').discoverPreferredWindowsPowerShell
      >
    >;
  });
  await expect(read()).rejects.toThrow('unavailable');
  const [a, b] = await Promise.all([read(), read()]);
  expect(a).toBe(b);
  expect(await read()).toBe(a);
  expect(probes).toBe(2);
});

test('installed assets reuse the captured digest and reject a mismatched identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shell-dispatch-assets-'));
  const path = join(root, 'git.exe');
  try {
    await writeFile(path, 'fixture', { mode: 0o700 });
    const identity = await launchIdentityAsync(path, true);
    const digest = '0'.repeat(64);
    expect(await asset(path, true, undefined, [{ ...identity, digest }])).toEqual({
      path: identity.canonical,
      digest,
    });
    await expect(asset(path, true, undefined, [{ ...identity, inode: '-1' }])).rejects.toThrow(
      'shell_asset_changed',
    );
    await expect(asset(path, true, undefined, [{ ...identity, mode: '-1' }])).rejects.toThrow(
      'shell_asset_changed',
    );
  } finally {
    await rm(path, { force: true });
    await rmdir(root);
  }
});

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'PowerShell assembly reuses captured content while standalone inspection reads current bytes',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'shell-powershell-assets-'));
    const executable = join(root, 'shell.exe');
    const engine = join(root, 'engine.dll');
    try {
      await writeFile(executable, 'fixture');
      await writeFile(engine, 'before!');
      const shellIdentity = await launchIdentityAsync(executable, true);
      const engineIdentity = await launchIdentityAsync(engine, true);
      const options = {
        platform: 'win32' as const,
        configurationId: 'test.powershell',
        supervisorPath: executable,
        bunExecutable: executable,
        shellExecutable: shellIdentity.canonical,
        env: {},
        windows: {
          kind: 'powershell' as const,
          stateRoot: root,
          powerShell: {
            systemDirectory: root,
            version: '7.0.0',
            executable: shellIdentity,
            engine: engineIdentity,
          },
        },
        host: {
          controlBase: root,
          protectedRoots: [],
          readonlyAssets: [],
          runtimeReadOnlyRoots: [],
        },
      };
      await writeFile(engine, 'changed');
      const assets = await inspectShellAssets(options, undefined, [shellIdentity, engineIdentity]);
      expect(assets[3]?.digest).toBe(engineIdentity.digest!);
      await expect(inspectShellAssets(options)).rejects.toThrow('shell_asset_changed');
      await expect(verifyLaunchIdentitiesAsync([shellIdentity, engineIdentity])).rejects.toThrow(
        'confined_launch_changed',
      );
    } finally {
      await rm(executable, { force: true });
      await rm(engine, { force: true });
      await rmdir(root);
    }
  },
);

test('only a worktree worker rechecks the desktop interpreter and extra assets remain bound', () => {
  const assets = ['runner', 'electron.exe', 'pwsh.exe', 'engine.dll', 'extra'].map((path) => ({
    path,
    digest: '0'.repeat(64),
  }));
  const paths = (desktop: string | undefined, count: number, worker: boolean) =>
    shellDispatchAssets(assets, desktop, count, worker).map((item) => item.path);
  expect(paths('Electron.exe', 2, false)).toEqual(['runner', 'extra']);
  expect(paths('electron.exe', 2, true)).toEqual(['runner', 'electron.exe', 'extra']);
  expect(paths('other.exe', 2, false)).toEqual(['runner', 'electron.exe', 'extra']);
  expect(paths(undefined, 0, false)).toEqual(assets.map((item) => item.path));
  expect(paths('electron.exe', 0, false)).toEqual(['runner', 'pwsh.exe', 'engine.dll', 'extra']);
  expect(shellDispatchAssets(assets, 'electron.exe', 2, false, 'powershell')).toEqual([assets[4]!]);
  expect(shellDispatchAssets(assets, 'electron.exe', 0, false, 'native-git-bash')).toEqual([
    assets[4]!,
  ]);
  expect(
    shellDispatchAssets(assets, 'electron.exe', 0, false, 'native-git-bash', assets[4]!.path),
  ).toEqual([]);
  expect(shellDispatchAssets(assets, 'electron.exe', 0, true, 'native-git-bash')).toEqual(assets);
});

test('non-search Windows reads do not synchronously read the bundled rg executable', () => {
  const read = spyOn(fs, 'readFileSync');
  try {
    for (const argv of [['pwd'], ['ls', '-la'], ['cat', 'file.txt']])
      expect(windowsBashRead({ argv }, 'C:/fixture/bash.exe', undefined)).toBeDefined();
    expect(read.mock.calls).toHaveLength(0);
    const rg = 'C:/fixture/rg.exe';
    expect(
      windowsBashRead({ argv: ['rg', 'needle', '.'] }, 'C:/fixture/bash.exe', undefined, rg),
    ).toEqual({ command: "'C:/fixture/rg.exe' --no-config 'needle' '.'" });
    expect(
      readOnlySearchCommand(
        {
          readOnlyCommands: [
            ['rg', 'needle', '.'],
            ['rg', '--files'],
          ],
        },
        'C:/fixture/bash.exe',
        rg,
      ),
    ).toEqual(
      "'C:/fixture/rg.exe' --no-config 'needle' '.' && 'C:/fixture/rg.exe' --no-config '--files'",
    );
    expect(read.mock.calls).toHaveLength(0);
    expect(
      windowsBashRead({ argv: ['rg', 'needle', '.'] }, 'C:/fixture/bash.exe', undefined),
    ).toBeDefined();
    expect(read.mock.calls.some(([file]) => /[\\/]rg(?:\.exe)?$/i.test(String(file)))).toBeTrue();
  } finally {
    read.mockRestore();
  }
});

test('only executable positions in a verified read plan select ripgrep', () => {
  const left = { argv: ['cat', 'rg'] };
  expect(readUsesRipgrep(left)).toBeFalse();
  for (const name of ['rg', 'rg.exe', 'C:/tools/rg.exe']) {
    expect(
      readUsesRipgrep({ left, operator: '&&', right: { argv: [name, '--files'] } }),
    ).toBeTrue();
  }
});
