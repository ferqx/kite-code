import { expect, test } from 'bun:test';
import { createWindowsGitBashPreparation } from '../../../src/jobs/windows-git-bash-preparation';

function receipt(generation: string, stateRoot = 'profile') {
  return {
    shell: 'staged',
    fullShell: 'installed',
    stateRoot,
    manifestDigest: 'fixture',
    sourceDigests: new Map([['installed', generation]]),
  };
}

test('background preparation and ten consumers share a single staged candidate', async () => {
  const staged = Promise.withResolvers<ReturnType<typeof receipt>>();
  let calls = 0;
  const preparation = createWindowsGitBashPreparation(async () => {
    calls++;
    return staged.promise;
  });
  const warm = preparation.prepare('profile', 'compatibility', 'installed');
  const cancelled = new AbortController();
  const cancelledConsumer = preparation.prepare(
    'profile',
    'compatibility',
    'installed',
    undefined,
    cancelled.signal,
  );
  const consumers = Array.from({ length: 10 }, () =>
    preparation.prepare('profile', 'compatibility', 'installed', (candidate) => {
      expect(candidate.sourceDigests.get('installed')).toBe('v1');
    }),
  );
  cancelled.abort(new Error('cancelled consumer'));
  await expect(cancelledConsumer).rejects.toThrow('cancelled consumer');
  expect(calls).toBe(1);
  const candidate = receipt('v1');
  staged.resolve(candidate);
  expect(await warm).toBe(candidate);
  for (const result of await Promise.all(consumers)) expect(result).toBe(candidate);
  expect(await preparation.prepare('profile', 'compatibility', 'installed')).toBe(candidate);
  expect(calls).toBe(1);
});

test('a changed installation is restaged once and must still match each authorization', async () => {
  let generation = 'v1';
  let calls = 0;
  let checks = 0;
  const preparation = createWindowsGitBashPreparation(async () => {
    calls++;
    return receipt(generation);
  });
  await preparation.prepare('profile', 'compatibility', 'installed');
  generation = 'v2';
  await Promise.all(
    Array.from({ length: 10 }, () =>
      preparation.prepare('profile', 'compatibility', 'installed', (candidate) => {
        checks++;
        if (candidate.sourceDigests.get('installed') !== 'v2') throw Error('changed');
      }),
    ),
  );
  expect(calls).toBe(2);
  expect(checks).toBe(20);
  await expect(
    preparation.prepare('profile', 'compatibility', 'installed', () => {
      throw Error('changed again');
    }),
  ).rejects.toThrow('changed again');
  expect(calls).toBe(3);
});

test('unsuccessful warmup is not cached and different profiles never reuse it', async () => {
  let fail = true;
  const preparation = createWindowsGitBashPreparation(async (scope) => {
    if (fail) throw Error('no runtime');
    return receipt('v1', scope);
  });
  await expect(preparation.prepare('alpha', 'compatibility', 'installed')).rejects.toThrow(
    'no runtime',
  );
  fail = false;
  expect((await preparation.prepare('alpha', 'compatibility', 'installed')).stateRoot).toBe(
    'alpha',
  );
  expect((await preparation.prepare('beta', 'compatibility', 'installed')).stateRoot).toBe('beta');
});
