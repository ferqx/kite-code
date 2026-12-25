import { expect, spyOn, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesStagedGitBash } from '../../../src/jobs/windows-git-bash';
import { windowsGitBashPreparation } from '../../../src/jobs/windows-git-bash-preparation';
import { createWindowsShellJob } from '../../../src/jobs/windows-shell';

const fixture = fileURLToPath(new URL('./windows-git-bash-race.fixture.ts', import.meta.url));
function installation() {
  const root = mkdtempSync(join(tmpdir(), 'kite-staging-race-'));
  const write = (name: string, bytes: string | Buffer) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  };
  const pe = Buffer.alloc(1024);
  pe.writeUInt32LE(128, 0x3c);
  pe.write('PE\0\0', 128);
  pe.writeUInt16LE(0x8664, 132);
  pe.writeUInt16LE(1, 134);
  pe.writeUInt16LE(240, 148);
  pe.writeUInt16LE(0x20b, 152);
  pe.writeUInt32LE(0x1000, 272);
  pe.writeUInt32LE(40, 276);
  pe.writeUInt32LE(0x1000, 404);
  pe.writeUInt32LE(512, 408);
  pe.writeUInt32LE(512, 412);
  pe.writeUInt32LE(0x1100, 524);
  pe.write('ntdll.dll\0', 768);
  write('git/cmd/git.exe', 'git');
  write('git/mingw64/bin/git.exe', 'git');
  write('git/mingw64/libexec/git-core/git-remote-http.exe', 'helper');
  write('git/usr/bin/bash.exe', 'bash');
  write('git/usr/bin/ls.exe', 'ls');
  write('git/usr/bin/unused.dll', 'unused');
  write('git/mingw64/bin/unused.dll', 'unused');
  write('git/usr/bin/msys-2.0.dll', pe);
  write('ktipc.dll', 'compatibility');
  return root;
}
test.skipIf(process.platform !== 'win32')(
  'background warmup publishes one verified runtime for concurrent and later commands',
  async () => {
    const root = realpathSync.native(installation());
    const state = join(root, 'state');
    try {
      const args = [state, join(root, 'ktipc.dll'), join(root, 'git/usr/bin/bash.exe')] as const;
      const wait = windowsGitBashPreparation.start(...args);
      const [first, second] = await Promise.all([
        wait(),
        windowsGitBashPreparation.start(...args)(),
      ]);
      expect(second).toBe(first);
      expect(
        matchesStagedGitBash(first.runtime, first.shell, first.fullShell, first.manifestDigest),
      ).toBeTrue();
      expect(
        matchesStagedGitBash(
          { ...first.runtime },
          first.shell,
          first.fullShell,
          first.manifestDigest,
        ),
      ).toBeFalse();
      expect(first.runtime.interpreter).toEqual({
        canonical: first.shell,
        digest: createHash('sha256').update(readFileSync(first.shell)).digest('hex'),
      });
      expect(await wait()).toBe(first);
      expect(readdirSync(join(state, 'runtime'))).toHaveLength(1);
    } finally {
      await windowsGitBashPreparation.drain(state);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'confined dispatch reuses warmed files and rejects a changed supervisor before spawn',
  async () => {
    const root = realpathSync.native(installation());
    const state = join(root, 'state');
    const source = join(root, 'git/usr/bin/bash.exe');
    const signal = new AbortController().signal;
    try {
      const staged = await windowsGitBashPreparation.start(
        state,
        join(root, 'ktipc.dll'),
        source,
      )();
      const runner = join(root, 'runner.exe');
      writeFileSync(runner, 'runner');
      // The installed interpreter and rg are unavailable. Neither is used by pwd.
      rmSync(source);
      let usesRipgrep = false;
      const job = await createWindowsShellJob(
        {
          kind: 'bash',
          confinedOnly: true,
          cwd: root,
          stateRoot: state,
          controlBase: root,
          env: {},
          supervisorPath: runner,
          expectedSupervisorDigest: createHash('sha256').update('runner').digest('hex'),
          shellExecutable: staged.shell,
          fullShellExecutable: staged.fullShell,
          expectedStagedManifestDigest: staged.manifestDigest,
          expectedRipgrep: { path: join(root, 'missing-rg.exe'), digest: '0'.repeat(64) },
          executionScope: () => ({ filesystem: 'read_only', network: 'none' }),
          readOnlyLaunch: () => ({ usesRipgrep }),
          trustedWorkerLaunch: () => {
            throw Error('fixture_before_spawn');
          },
        },
        signal,
        undefined,
        staged.runtime,
      );
      const start = () =>
        job.start(
          { command: usesRipgrep ? 'rg --files' : 'pwd' },
          { signal, sessionId: 'fixture', executionId: 'fixture' },
        );
      const opened = spyOn(fsPromises, 'open');
      try {
        const calls = await Promise.allSettled([start(), start()]);
        for (const result of calls) {
          expect(result.status).toBe('rejected');
          if (result.status === 'rejected')
            expect(result.reason.message).toBe('fixture_before_spawn');
        }
        await expect(start()).rejects.toThrow('fixture_before_spawn');
        expect(opened.mock.calls).toHaveLength(0);
      } finally {
        opened.mockRestore();
      }
      usesRipgrep = true;
      // Missing tools are reported by the Shell, with no extra host-side probe.
      await expect(start()).rejects.toThrow('fixture_before_spawn');
      usesRipgrep = false;
      writeFileSync(runner, 'tampered');
      await expect(start()).rejects.toThrow('shell_asset_changed');
    } finally {
      await windowsGitBashPreparation.drain(state);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

function start(root: string, role: string, target = '', failure = '') {
  const child = spawn(process.execPath, [fixture, root, role, target, failure], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const wait = async (line: string) => {
    const deadline = Date.now() + 10000;
    while (!output.includes(`${line}\n`)) {
      if (child.exitCode !== null || Date.now() >= deadline)
        throw Error(`Waiting for ${line}: ${output} ${stderr}`);
      await Bun.sleep(5);
    }
  };
  return { child, exited, wait, output: () => output, stderr: () => stderr };
}

for (const target of ['/usr/bin/bash.exe', '/usr/bin/msys-2.0.dll', '/manifest.json']) {
  test(`same-directory preparations wait for the complete ${target} publication`, async () => {
    const root = installation();
    const owner = start(root, 'owner', target);
    let waiter: ReturnType<typeof start> | undefined;
    try {
      await owner.wait('paused');
      waiter = start(root, 'waiter');
      await waiter.wait('busy');
      expect(waiter.output()).not.toContain('result:');
      expect(waiter.output()).not.toContain('error:');
      owner.child.stdin.end('go');
      expect(await owner.exited).toBe(0);
      expect(await waiter.exited).toBe(0);
      expect(owner.stderr()).toBe('');
      expect(waiter.stderr()).toBe('');
      expect(waiter.output().split('result:')[1]).toBe(owner.output().split('result:')[1]);
      const runtime = join(root, 'state/runtime', readdirSync(join(root, 'state/runtime'))[0]!);
      expect(readFileSync(join(runtime, 'usr/bin/bash.exe'), 'utf8')).toBe('bash');
      expect(existsSync(join(runtime, 'full'))).toBe(false);
      expect(readFileSync(join(root, 'git/usr/bin/bash.exe'), 'utf8')).toBe('bash');
      const manifest = JSON.parse(readFileSync(join(runtime, 'manifest.json'), 'utf8'));
      expect(manifest.files.map((file: { name: string }) => file.name).sort()).toEqual([
        'mingw64/bin/git.exe',
        'mingw64/bin/unused.dll',
        'mingw64/libexec/git-core/git-remote-http.exe',
        'usr/bin/bash.exe',
        'usr/bin/ktipc.dll',
        'usr/bin/ls.exe',
        'usr/bin/msys-2.0.dll',
        'usr/bin/unused.dll',
      ]);
    } finally {
      owner.child.kill();
      waiter?.child.kill();
      await Promise.all([owner.exited, waiter?.exited]);
      rmSync(root, { recursive: true, force: true });
    }
  }, 25000);
}

test('failed preparation releases its lock, preserves partial bytes, and permits explicit missing-file repair', async () => {
  const root = installation();
  const owner = start(root, 'owner', '/usr/bin/bash.exe', 'settle');
  let waiter: ReturnType<typeof start> | undefined;
  let retry: ReturnType<typeof start> | undefined;
  try {
    await owner.wait('paused');
    waiter = start(root, 'waiter');
    await waiter.wait('busy');
    expect(owner.output()).not.toContain('error:');
    expect(waiter.output()).not.toContain('error:');
    owner.child.stdin.end('go');
    expect(await owner.exited).toBe(1);
    expect(await waiter.exited).toBe(1);
    expect(owner.output()).toContain('error:injected_write_failure');
    expect(waiter.output()).toContain('error:windows_git_bash_asset_changed');
    const runtime = join(root, 'state/runtime', readdirSync(join(root, 'state/runtime'))[0]!);
    const partial = join(runtime, 'usr/bin/msys-2.0.dll');
    expect(readFileSync(partial, 'utf8')).toBe('partial');
    expect(readdirSync(runtime)).not.toContain('manifest.json');
    rmSync(partial);
    retry = start(root, 'retry');
    expect(await retry.exited).toBe(0);
    expect(retry.output()).toContain('result:');
  } finally {
    owner.child.kill();
    waiter?.child.kill();
    retry?.child.kill();
    await Promise.all([owner.exited, waiter?.exited, retry?.exited]);
    rmSync(root, { recursive: true, force: true });
  }
}, 25000);

test('two preparations in one process share the same publication lock', async () => {
  const root = installation();
  const owner = start(root, 'owner', '/usr/bin/msys-2.0.dll', 'same-process');
  try {
    await owner.wait('paused');
    await owner.wait('busy');
    expect(owner.output()).not.toContain('result:');
    owner.child.stdin.end('go');
    expect(await owner.exited).toBe(0);
    expect(owner.stderr()).toBe('');
  } finally {
    owner.child.kill();
    await owner.exited;
    rmSync(root, { recursive: true, force: true });
  }
}, 25000);

test('a killed preparation releases its OS lock without accepting its partial file', async () => {
  const root = installation();
  const owner = start(root, 'owner', '/usr/bin/msys-2.0.dll');
  let waiter: ReturnType<typeof start> | undefined;
  let retry: ReturnType<typeof start> | undefined;
  try {
    await owner.wait('paused');
    waiter = start(root, 'waiter');
    await waiter.wait('busy');
    owner.child.kill('SIGKILL');
    await owner.exited;
    expect(await waiter.exited).toBe(1);
    expect(waiter.output()).toContain('error:windows_git_bash_asset_changed');
    const runtime = join(root, 'state/runtime', readdirSync(join(root, 'state/runtime'))[0]!);
    const partial = join(runtime, 'usr/bin/msys-2.0.dll');
    expect(readFileSync(partial, 'utf8')).toBe('partial');
    expect(readdirSync(runtime)).not.toContain('manifest.json');
    rmSync(partial);
    retry = start(root, 'retry');
    expect(await retry.exited).toBe(0);
  } finally {
    owner.child.kill();
    waiter?.child.kill();
    retry?.child.kill();
    await Promise.all([owner.exited, waiter?.exited, retry?.exited]);
    rmSync(root, { recursive: true, force: true });
  }
}, 25000);
