import { expect, test } from 'bun:test';
import { verificationConcurrency } from '../../../src/jobs/launch-identity';
import { createWindowsGitBashPreparation } from '../../../src/jobs/windows-git-bash-preparation';

test('verification and warmup share the available processor budget', () => {
  for (const [processors, total, warmup] of [
    [1, 2, 1],
    [2, 2, 1],
    [4, 2, 1],
    [7, 3, 2],
    [8, 4, 3],
    [12, 6, 4],
    [16, 8, 6],
    [24, 12, 9],
    [32, 16, 12],
    [64, 32, 24],
  ] as const) {
    expect(verificationConcurrency(processors)).toEqual({ total, warmup });
  }
});

test('early commands wait for one background copy, cancellation only releases its caller', async () => {
  const staged = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  const preparation = createWindowsGitBashPreparation(async () => {
    calls++;
    started.resolve();
    return staged.promise;
  });
  const wait = preparation.start('profile', 'compatibility', 'installed');
  await started.promise;
  expect(calls).toBe(1);
  const cancelled = new AbortController();
  const cancelledConsumer = wait(cancelled.signal);
  let launched = 0;
  const consumers = Array.from({ length: 10 }, async () => {
    const result = await preparation.start('profile', 'compatibility', 'installed')();
    launched++;
    return result;
  });
  cancelled.abort(new Error('cancelled consumer'));
  await expect(cancelledConsumer).rejects.toThrow('cancelled consumer');
  let drained = false;
  const closing = preparation.drain('profile').then(() => {
    drained = true;
  });
  await preparation.drain('unrelated');
  expect(drained).toBeFalse();
  expect(launched).toBe(0);
  staged.resolve('ready');
  await closing;
  expect(drained).toBeTrue();
  expect(await Promise.all(consumers)).toEqual(Array(10).fill('ready'));
  expect(launched).toBe(10);
  for (let i = 0; i < 10; i++) expect(await wait()).toBe('ready');
  await expect(wait(cancelled.signal)).rejects.toThrow('cancelled consumer');
  expect(calls).toBe(1);
});

test('failed warmup cannot launch or cause command retries; a fresh binding can recover', async () => {
  let calls = 0;
  const preparation = createWindowsGitBashPreparation(async (root) => {
    if (++calls === 1) throw Error('no runtime');
    return root;
  });
  const wait = preparation.start('alpha', 'compatibility', 'installed');
  await expect(wait()).rejects.toThrow('no runtime');
  await expect(wait()).rejects.toThrow('no runtime');
  expect(calls).toBe(1);
  expect(await preparation.start('alpha', 'compatibility', 'installed')()).toBe('alpha');
  expect(await preparation.start('beta', 'compatibility', 'installed')()).toBe('beta');
  expect(calls).toBe(3);
});

test('an in-place upgrade refreshes once for new bindings and never swaps existing commands', async () => {
  let version = 1,
    calls = 0;
  const prep = createWindowsGitBashPreparation(async () => {
    calls++;
    return version;
  });
  const old = prep.start('profile', 'dll', 'bash');
  expect(await old()).toBe(1);
  version = 2;
  const bind = () => prep.start('profile', 'dll', 'bash', (value) => value === version);
  expect(await Promise.all([bind()(), bind()(), bind()()])).toEqual([2, 2, 2]);
  expect(await old()).toBe(1);
  expect(await bind()()).toBe(2);
  expect(calls).toBe(2);
});

test('drain waits for an upgrade queued behind the active generation', async () => {
  const first = Promise.withResolvers<number>();
  const next = Promise.withResolvers<number>();
  const nextStarted = Promise.withResolvers<void>();
  let calls = 0;
  const preparation = createWindowsGitBashPreparation(async () => {
    if (++calls === 1) return first.promise;
    nextStarted.resolve();
    return next.promise;
  });
  const old = preparation.start('profile', 'dll', 'bash');
  const upgraded = preparation.start('profile', 'dll', 'bash', (value) => value === 2);
  let drained = false;
  const closing = preparation.drain('profile').then(() => {
    drained = true;
  });

  first.resolve(1);
  await nextStarted.promise;
  const drainedBeforeUpgradeCompleted = drained;
  next.resolve(2);
  await closing;

  expect(drainedBeforeUpgradeCompleted).toBeFalse();
  expect(await old()).toBe(1);
  expect(await upgraded()).toBe(2);
  expect(calls).toBe(2);
});

test('drain waits for a refresh queued against a completed generation', async () => {
  const next = Promise.withResolvers<number>();
  const nextStarted = Promise.withResolvers<void>();
  let calls = 0;
  const preparation = createWindowsGitBashPreparation(async () => {
    if (++calls === 1) return 1;
    nextStarted.resolve();
    return next.promise;
  });
  expect(await preparation.start('profile', 'dll', 'bash')()).toBe(1);

  const upgraded = preparation.start('profile', 'dll', 'bash', (value) => value === 2);
  let drained = false;
  const closing = preparation.drain('profile').then(() => {
    drained = true;
  });
  await nextStarted.promise;
  const drainedBeforeRefreshCompleted = drained;
  next.resolve(2);
  await closing;

  expect(drainedBeforeRefreshCompleted).toBeFalse();
  expect(await upgraded()).toBe(2);
  expect(calls).toBe(2);
});
