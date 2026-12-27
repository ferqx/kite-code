import { expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitTreeVerifier } from '../../../src/jobs/git-tree-verification';
import {
  captureInstalledWindowsGitBashRuntime,
  captureWindowsGitBashRuntime,
} from '../../../src/jobs/windows-git-bash';

test('concurrent Git tree checks share only unopened batches and retain no proof', async () => {
  const verify = createGitTreeVerifier();
  const offsets: number[] = [];
  const read = async (offset: number) => {
    offsets.push(offset);
  };
  await Promise.all([verify('a', 1139, read), verify('a', 1139, read), verify('a', 1139, read)]);
  expect(offsets).toEqual(Array.from({ length: 12 }, (_, i) => i * 100));
  await verify('a', 1139, read);
  expect(offsets.length).toBe(24);
});

test('late joins wrap around and different identities never share', async () => {
  const verify = createGitTreeVerifier();
  const offsets: number[] = [];
  const read = async (offset: number) => {
    offsets.push(offset);
  };
  const first = verify('a', 201, read);
  await Promise.resolve();
  const late = verify('a', 201, read);
  let other = 0;
  await Promise.all([
    first,
    late,
    verify('b', 201, async () => {
      other++;
    }),
  ]);
  expect(offsets).toEqual([0, 100, 200, 0]);
  expect(other).toBe(3);
});

test('a stalled batch keeps its own handles while late readers complete a fresh full pass', async () => {
  const verify = createGitTreeVerifier();
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const offsets: number[] = [];
  let closed = false;
  const controller = new AbortController();
  const first = verify(
    'same',
    201,
    async () => {
      started.resolve();
      await held.promise;
      closed = true;
    },
    controller.signal,
  );
  await started.promise;
  try {
    const read = async (offset: number) => {
      offsets.push(offset);
    };
    await Promise.all([verify('same', 201, read), verify('same', 201, read)]);
    expect(offsets).toEqual([0, 100, 200]);
    expect(closed).toBeFalse();
    controller.abort(Error('cancel original'));
    expect(closed).toBeFalse();
  } finally {
    held.resolve();
  }
  await expect(first).rejects.toThrow('cancel original');
  expect(closed).toBeTrue();
});

test('one cancellation does not cancel peers, failures reject all and allow fresh checks', async () => {
  const verify = createGitTreeVerifier();
  const controller = new AbortController();
  const read = async (_start: number, _end: number, signal: AbortSignal) => {
    controller.abort(new Error('cancel'));
    signal.throwIfAborted();
  };
  const results = await Promise.allSettled([
    verify('a', 101, read, controller.signal),
    verify('a', 101, read),
  ]);
  expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
  const fail = async () => {
    throw Error('changed');
  };
  expect(
    (await Promise.allSettled([verify('a', 101, fail), verify('a', 101, fail)])).map(
      (r) => r.status,
    ),
  ).toEqual(['rejected', 'rejected']);
  await verify('a', 101, async () => {});
});

test('last cancellation drains the active reader before returning', async () => {
  const verify = createGitTreeVerifier();
  const controller = new AbortController();
  let closed = false;
  const task = verify(
    'a',
    101,
    async (_, __, signal) => {
      controller.abort(new Error('stop'));
      expect(signal.aborted).toBeTrue();
      await Promise.resolve();
      closed = true;
    },
    controller.signal,
  );
  await expect(task).rejects.toThrow('stop');
  expect(closed).toBeTrue();
});

test('native Git capture binds launch files independently of unrelated helpers', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-git-tree-')));
  try {
    for (const folder of ['usr/bin', 'ucrt64/bin', 'ucrt64/libexec/git-core'])
      mkdirSync(join(root, folder), { recursive: true });
    const shell = join(root, 'usr/bin/bash.exe');
    const helper = join(root, 'ucrt64/libexec/git-core/git-help.exe');
    for (const file of [
      shell,
      helper,
      join(root, 'usr/bin/msys-2.0.dll'),
      join(root, 'ucrt64/bin/git.exe'),
    ])
      writeFileSync(file, 'original');
    const opened = spyOn(fs, 'open');
    const a = await captureInstalledWindowsGitBashRuntime(shell).finally(() => {
      const paths = opened.mock.calls.map(([path]) => path);
      opened.mockRestore();
      expect(paths.sort()).toEqual(
        [shell, join(root, 'usr/bin/msys-2.0.dll'), join(root, 'ucrt64/bin/git.exe')].sort(),
      );
    });
    writeFileSync(helper, 'modified');
    const b = await captureInstalledWindowsGitBashRuntime(shell);
    expect(b.identity).toBe(a.identity);
    const signal = new AbortController().signal;
    await a.verifyLaunch(signal);
    writeFileSync(a.git, 'modified');
    await expect(a.verifyLaunch(signal)).rejects.toThrow('confined_launch_changed');
    expect((await captureInstalledWindowsGitBashRuntime(shell)).identity).not.toBe(a.identity);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('staged Shell binds the manifest digest for Runner pinning and retains explicit tree validation', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-git-start-')));
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  try {
    for (const folder of ['usr/bin', 'ucrt64/bin', 'ucrt64/libexec/git-core', 'original/usr/bin'])
      mkdirSync(join(root, folder), { recursive: true });
    const files = [
      'usr/bin/bash.exe',
      'usr/bin/msys-2.0.dll',
      'usr/bin/ktipc.dll',
      'usr/bin/ls.exe',
      'ucrt64/bin/git.exe',
      'ucrt64/libexec/git-core/git-help.exe',
    ].map((name) => {
      writeFileSync(join(root, name), 'original');
      return {
        name,
        source: join(root, 'original', name),
        sha256: hash('original'),
        sourceSha256: hash('original'),
      };
    });
    const manifest = JSON.stringify({ files, identity: hash(JSON.stringify(files)) });
    writeFileSync(join(root, 'manifest.json'), manifest);
    const runtime = await captureWindowsGitBashRuntime(
      join(root, 'usr/bin/bash.exe'),
      join(root, 'original/usr/bin/bash.exe'),
      undefined,
      hash(manifest),
    );
    expect(runtime.interpreter).toEqual({
      canonical: join(root, 'usr/bin/bash.exe'),
      digest: hash('original'),
    });
    writeFileSync(join(root, 'usr/bin/bash.exe'), 'modified');
    expect(runtime.interpreter.digest).toBe(hash('original'));
    await expect(runtime.verify(false)).rejects.toThrow('windows_git_bash_asset_changed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
