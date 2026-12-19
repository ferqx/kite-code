import { expect, test } from 'bun:test';
import { waitForWindowsText } from '../../../src/tools/windows-computer-wait';

const args = { windowId: 'w-21', text: 'Ready', timeoutMs: 3000 };
const owner = { pid: 10, instance: 'test' };
const view = { window: 'w-21', text: ['Ready to use'], state: 'fresh' };
test('wait returns the matching fresh window, never an earlier observation', async () => {
  let reads = 0;
  const observed = await waitForWindowsText(
    args,
    new AbortController().signal,
    async (id, deadline) => {
      expect(id).toBe(view.window);
      expect(deadline).toBeGreaterThan(performance.now());
      return { owner, view: ++reads === 1 ? { ...view, text: ['Loading'] } : view };
    },
  );
  expect(observed).toBe(view);
  expect(reads).toBe(2);
});
test('wait rejects unbound targets, stale process identity and unsupported predicates', async () => {
  const signal = new AbortController().signal;
  const read = async () => ({ owner, view });
  for (const input of [
    { ...args, windowId: '' },
    { ...args, text: '  ' },
    { ...args, timeoutMs: 0 },
    { ...args, timeoutMs: 15001 },
    { ...args, timeoutMs: 1.2 },
    { ...args, app: 'other' },
  ]) {
    await expect(waitForWindowsText(input, signal, read)).rejects.toThrow(
      'invalid_computer_arguments',
    );
  }
  await expect(
    waitForWindowsText(args, signal, read, { ...owner, instance: 'other' }),
  ).rejects.toThrow('computer_target_unavailable');
  await expect(waitForWindowsText({ ...args, windowId: 'w-31' }, signal, read)).rejects.toThrow(
    'computer_target_unavailable',
  );
});
test('wait observes deadline and cancellation without replay', async () => {
  const controller = new AbortController();
  let reads = 0;
  await expect(
    waitForWindowsText({ ...args, timeoutMs: 10 }, controller.signal, async () => {
      reads++;
      await Bun.sleep(20);
      return { owner, view };
    }),
  ).rejects.toThrow('computer_wait_timeout');
  expect(reads).toBe(1);
  await expect(
    waitForWindowsText(args, controller.signal, async () => {
      reads++;
      controller.abort();
      return { owner, view };
    }),
  ).rejects.toThrow();
  expect(reads).toBe(2);
});
