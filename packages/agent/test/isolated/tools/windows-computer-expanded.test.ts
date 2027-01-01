import { expect, test } from 'bun:test';
import type { Json } from '../../../src/extensions';
import {
  actionCommand,
  findControls,
  mutations,
  verifyIntervalInput,
  windowsTarget,
  windowsView,
} from '../../../src/tools/windows-computer-controls';
import { windowPlacement } from '../../../src/tools/windows-computer-placement';
import { waitForWindowsCondition } from '../../../src/tools/windows-computer-wait';

const windowId = 'w-8';
const field = {
  name: 'Entry',
  role: 'edit',
  available_actions: ['SetValue', 'TypeText'],
  value: '',
  ref_id: '@s:e1',
};
const view = windowsView({ window: { id: windowId }, complete: true, tree: field }, windowId);
test('find compares approved attributes without serializing identifiers or descriptions', () => {
  const item = {
    ...field,
    value: 'Visible note',
    description: 'Account label',
    native_id: { kind: 'automation_id', value: 'Field42' },
  };
  const children: Json[] = [
    item,
    { ...item, ref_id: '@s:e2', states: ['secure'] },
    { ...item, ref_id: '@s:e3', states: ['offscreen'] },
    { states: ['hidden'], children: [{ ...item, ref_id: '@s:e4' }] },
    {
      ...field,
      name: 'Other',
      ref_id: '@s:e5',
      description: 'password=example',
      value: 'secret=fixture',
    },
  ];
  const snapshot = windowsView(
    { window: { id: windowId }, complete: true, tree: { children } },
    windowId,
  );
  const find = (args: Record<string, Json>) => findControls(snapshot, { windowId, ...args });
  const result = find({
    value: 'VISIBLE',
    description: 'label',
    nativeId: 'Field42',
    text: 'note',
  });
  expect(result.totalMatches).toBe(1);
  expect(result.matches[0]).toEqual(snapshot.controls[0]!);
  expect(JSON.stringify(result)).not.toMatch(/Field42|Account label|Visible note|@s:e1/);
  expect(JSON.stringify(snapshot)).not.toMatch(/Field42|Account label/);
  for (const text of ['account label', 'VISIBLE NOTE', 'entry'])
    expect(find({ text, exact: true }).totalMatches).toBe(1);
  for (const args of [
    { nativeId: 'field42' },
    { nativeId: 'Field' },
    { description: 'example' },
    { value: 'fixture' },
    { description: 'label', exact: true },
  ] as Record<string, Json>[])
    expect(find(args).totalMatches).toBe(0);
  expect(() => find({ native_id: 'Field42' })).toThrow();
  expect(() => find({ value: 'password=demo' })).toThrow('computer_user_action_required');
  expect(() => find({ text: ' ' })).toThrow();
});

test('paced text uses one bounded native call, stdin only and a verified final value', () => {
  const ref = view.controls[0]!.ref;
  const args = { ref, text: 'abc', intervalMs: 50 };
  expect(windowsTarget(view, 'type', args).ref).toBe(ref);
  expect(actionCommand('type', '@s:e1', args)).toEqual({
    command: 'type',
    argv: ['@s:e1', '--stdin', '--interval-ms', '50'],
  });
  for (const intervalMs of [0, 1.2, 2001, '50'])
    expect(() => windowsTarget(view, 'type', { ...args, intervalMs })).toThrow();
  expect(() => windowsTarget(view, 'type', { ...args, text: 'a'.repeat(302) })).toThrow();
  expect(() => windowsTarget(view, 'setValue', args)).toThrow();
  const receipt = { keystrokes: 3, interval_ms: 50, post_state: { value: 'abc' } };
  verifyIntervalInput(receipt, 'abc', 50);
  const joined = 'e\u0301👩‍💻\r\n';
  verifyIntervalInput({ ...receipt, post_state: { value: joined } }, joined, 50);
  expect(() => verifyIntervalInput({ ...receipt, keystrokes: 2 }, 'abc', 50)).toThrow();
  for (const invalid of [
    { ...receipt, keystrokes: 0 },
    { ...receipt, interval_ms: 55 },
    { ...receipt, post_state: { value: 'ab' } },
  ])
    expect(() => verifyIntervalInput(invalid, 'abc', 50)).toThrow(
      'computer_native_delivered_state_conflict',
    );
});

test('restore requires a maximized background window with the same normal position, generation and foreground', () => {
  const args = { windowId, state: view.state };
  const owner = { pid: 42, instance: 'windows-proc-v1:3:4' };
  const normal = { x: 30, y: 40, width: 500, height: 450 };
  const area = { x: 0, y: 0, width: 1300, height: 880, foreground: 7n };
  const before = {
    title: 'Doc',
    id: windowId,
    focused: false,
    visible: true,
    minimized: false,
    accessible: true,
    bounds: { x: -8, y: -8, width: 1316, height: 896 },
  };
  const read = () => ({ ...area, normal });
  const plan = windowPlacement('restore', args, view, before, owner, read);
  expect(mutations.has(plan.command)).toBe(true);
  expect(plan.argv).toEqual(['--window-id', windowId]);
  plan.verify(before);
  const after = { ...before, bounds: normal };
  plan.verify(after, true, () => area);
  expect(() => plan.verify(before, true)).toThrow();
  expect(() =>
    plan.verify(before, false, () => ({ ...area, normal: { ...normal, x: 45 } })),
  ).toThrow();
  expect(() => plan.verify(after, true, () => ({ ...area, foreground: 8n }))).toThrow();
  expect(() => windowPlacement('restore', args, view, before, owner, () => area)).toThrow();
  expect(() =>
    windowPlacement('restore', args, view, { ...before, minimized: true }, owner, read),
  ).toThrow();
  expect(() =>
    windowPlacement('restore', args, view, before, owner, () => ({
      ...area,
      normal: { ...normal, x: -60 },
    })),
  ).toThrow();
  const receipt = {
    action: 'restore',
    target: { kind: 'window', title: 'Doc', id: windowId, process: owner },
    disposition: { delivery: 'delivered_verified' },
  };
  plan.receipt(receipt);
  expect(() => plan.receipt({ ...receipt, details: { focus_returned: true } })).toThrow();
});

test('event waits require a real edge on the original target and reject incomplete absence', async () => {
  const anchor = { id: windowId, type: 'window' };
  const menu = { id: windowId, type: 'menu' };
  const first = { id: windowId, focused: false };
  const run = (args: Record<string, Json>, ...responses: Json[]) =>
    waitForWindowsCondition(
      { windowId, ...args },
      new AbortController().signal,
      view,
      () => {
        throw Error('unexpected ref');
      },
      async () => {
        throw Error('unexpected native action');
      },
      async () => {
        const result = responses.shift();
        if (!result) throw Error('unexpected poll');
        return result;
      },
      () => {},
      (_, id) => id !== 'foreign',
    );
  expect(
    await run(
      { event: 'surface-appeared', surface: 'menu' },
      { surfaces: [anchor] },
      { surfaces: [anchor, menu] },
    ),
  ).toMatchObject({ event: 'surface-appeared', found: true });
  expect(
    await run(
      { event: 'surface-dismissed', surface: 'menu' },
      { surfaces: [anchor, menu] },
      { surfaces: [anchor] },
    ),
  ).toMatchObject({ event: 'surface-dismissed', found: true });
  expect(
    await run(
      { event: 'focus-changed' },
      { windows: [first] },
      { windows: [{ ...first, focused: true }] },
    ),
  ).toMatchObject({ focused: true });
  expect(
    await run(
      { event: 'window-opened' },
      { windows: [first] },
      { windows: [first, { id: 'foreign' }, { id: 'new' }] },
    ),
  ).toEqual({ found: true, event: 'window-opened', windows: [{ id: 'new' }] });
  await expect(
    run(
      { event: 'surface-dismissed', surface: 'menu' },
      { surfaces: [{ ...anchor, unclassified: ['menu'] }] },
    ),
  ).rejects.toThrow('computer_snapshot_incomplete');
  await expect(run({ event: 'focus-changed' }, { windows: [] })).rejects.toThrow(
    'computer_target_unavailable',
  );
});
