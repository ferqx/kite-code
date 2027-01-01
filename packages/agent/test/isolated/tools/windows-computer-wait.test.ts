import { expect, test } from 'bun:test';
import type { Json } from '../../../src/extensions';
import { windowsView } from '../../../src/tools/windows-computer-controls';
import { waitForWindowsText } from '../../../src/tools/windows-computer-wait';

const args = { windowId: 'w-21', text: 'Ready', timeoutMs: 3000 };
const owner = { pid: 10, instance: 'test' };
const view = { window: 'w-21', text: ['Ready to use'], state: 'fresh' };
test('count waits compare complete nodes, not repeated matches or matching fields', async () => {
  const signal = new AbortController().signal;
  const nodes: Json[] = [
    { name: 'Réady Ready', value: 'ready', description: 'READY' },
    { description: 'Private description: READY' },
    { name: 'Ready', states: ['secure'], children: [{ name: 'Ready' }] },
  ];
  let calls = 0;
  const receipt = await waitForWindowsText(
    { ...args, count: 2 },
    signal,
    async (id, _deadline, match) => {
      const tree = { children: ++calls === 1 ? [...nodes, { name: 'Ready' }] : nodes };
      return {
        owner,
        view: windowsView(
          { window: { id }, tree, complete: true },
          id,
          new Map(),
          'window',
          false,
          match,
        ),
      };
    },
  );
  expect(calls).toBe(2);
  expect(receipt).toMatchObject({ count: 2, complete: true, text: ['Réady Ready', 'ready'] });
  expect(JSON.stringify(receipt)).not.toContain('Private description');
});
test('zero matches need a complete fresh tree and original owner', async () => {
  const signal = new AbortController().signal;
  const zero = { ...args, count: 0 };
  const empty = { ...view, text: [], count: 0, complete: true };
  expect(await waitForWindowsText(zero, signal, async () => ({ owner, view: empty }))).toEqual(
    empty,
  );
  await expect(
    waitForWindowsText(zero, signal, async () => ({ owner, view: { ...empty, complete: false } })),
  ).rejects.toThrow('computer_snapshot_incomplete');
  await expect(
    waitForWindowsText(zero, signal, async () => ({ owner, view: empty }), {
      ...owner,
      instance: 'replaced',
    }),
  ).rejects.toThrow('computer_target_unavailable');
  await expect(
    waitForWindowsText(zero, signal, async (id, _deadline, match) => ({
      owner,
      view: windowsView(
        { window: { id }, tree: { subtree_truncated: true }, complete: true },
        id,
        new Map(),
        'window',
        false,
        match,
      ),
    })),
  ).rejects.toThrow('computer_snapshot_incomplete');
  for (const count of [-1, 0.5, '2', true, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      waitForWindowsText({ ...args, count }, signal, async () => {
        throw Error('unexpected read');
      }),
    ).rejects.toThrow('invalid_computer_arguments');
  }
});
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
