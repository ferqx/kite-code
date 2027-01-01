import { expect, test } from 'bun:test';
import { windowsView } from '../../../src/tools/windows-computer-controls';
import { windowPlacement } from '../../../src/tools/windows-computer-placement';

const view = windowsView({ window: { id: 'w-2' }, tree: {}, complete: true }, 'w-2');
const owner = { pid: 42, instance: 'windows-proc-v1:12:34' };
const snapshot = {
  id: view.window,
  title: 'Fixture',
  focused: false,
  visible: true,
  accessible: true,
  minimized: false,
  bounds: { x: -700, y: 30, width: 300, height: 240 },
};
const area = () => ({ x: -1000, y: 0, width: 1000, height: 800 });
const move = { windowId: view.window, state: view.state, x: -560, y: 120 };

test('Windows placement requires the latest whole view and a background window within one working area', () => {
  const plan = windowPlacement('moveWindow', move, view, snapshot, owner);
  expect(plan.argv).toEqual(['--window-id', 'w-2', '--x=-560', '--y=120']);
  plan.verify(snapshot, false, area);
  plan.verify({ ...snapshot, bounds: plan.to }, true, area);
  for (const changed of [
    { ...snapshot, focused: true },
    { ...snapshot, minimized: true },
    { ...snapshot, title: 'Different' },
    { ...snapshot, bounds: plan.to },
  ]) {
    expect(() => plan.verify(changed, false, area)).toThrow('computer_target_unavailable');
  }
  expect(() => plan.verify(snapshot, true, area)).toThrow();
  expect(() => plan.verify(snapshot, false, () => ({ ...area(), width: 700 }))).toThrow(
    'computer_geometry_unavailable',
  );
  for (const invalid of [
    { ...move, windowId: 'w-3' },
    { ...move, state: 'prior' },
    { ...move, x: 3.5 },
    { ...move, headed: true },
  ]) {
    expect(() => windowPlacement('moveWindow', invalid, view, snapshot, owner)).toThrow();
  }
  expect(() => windowPlacement('moveWindow', move, view, undefined, owner)).toThrow();
  expect(() =>
    windowPlacement('moveWindow', move, { ...view, complete: false }, snapshot, owner),
  ).toThrow();
  expect(() =>
    windowPlacement('moveWindow', move, { ...view, surface: 'menu' }, snapshot, owner),
  ).toThrow();
  for (const method of ['minimize', 'maximize', 'restore', 'closeApp'])
    expect(() => windowPlacement(method, move, view, snapshot, owner)).toThrow();
});

test('window state changes require a nonactivating target, native state and stable placement', () => {
  for (const method of ['maximize', 'minimize'] as const) {
    const args = { windowId: view.window, state: view.state };
    const evidence = { ...area(), normal: snapshot.bounds, foreground: 9n, nonactivating: true };
    const plan = windowPlacement(method, args, view, snapshot, owner, () => evidence);
    expect(plan.unchanged).toBe(false);
    expect(plan.argv).toEqual(['--window-id', view.window]);
    expect(() =>
      windowPlacement(method, args, view, snapshot, owner, () => ({
        ...evidence,
        nonactivating: false,
      })),
    ).toThrow('computer_geometry_unavailable');
    expect(() =>
      windowPlacement(method, args, view, { ...snapshot, focused: true }, owner, () => evidence),
    ).toThrow();
    expect(() => plan.verify(snapshot, false, () => ({ ...evidence, foreground: 10n }))).toThrow();
    expect(() =>
      plan.verify(snapshot, false, () => ({ ...evidence, nonactivating: false })),
    ).toThrow();
    expect(() =>
      plan.verify(snapshot, false, () => ({
        ...evidence,
        normal: { ...snapshot.bounds, x: -635 },
      })),
    ).toThrow();
    const maximized = method === 'maximize';
    const after = maximized
      ? { ...snapshot, bounds: { x: -1008, y: -8, width: 1016, height: 816 } }
      : { ...snapshot, minimized: true };
    plan.verify(after, true, (_id, _owner, _expected, zoomed, iconic, readNormal) => {
      expect(zoomed).toBe(maximized);
      expect(iconic).toBe(!maximized);
      expect(readNormal).toBe(true);
      return evidence;
    });
    expect(() => plan.verify(snapshot, true)).toThrow();
    expect(() => plan.verify(after, true, () => ({ ...evidence, foreground: 8n }))).toThrow();
    const receipt = {
      action: method,
      target: { id: view.window, title: snapshot.title, kind: 'window', process: owner },
      disposition: { delivery: 'delivered_verified' },
    };
    plan.receipt(receipt);
    expect(() => plan.receipt({ ...receipt, details: { focus_returned: true } })).toThrow();
    expect(() =>
      plan.receipt({ ...receipt, disposition: { delivery: 'delivered_unverified' } }),
    ).toThrow();
  }
});

test('Windows placement verifies echoed dimensions, action, delivery and process generation', () => {
  const args = { windowId: view.window, state: view.state, width: 360, height: 280 };
  const plan = windowPlacement('resizeWindow', args, view, snapshot, owner);
  expect(plan.argv).toEqual(['--window-id', 'w-2', '--width', '360', '--height', '280']);
  plan.verify(snapshot, false, area);
  plan.verify({ ...snapshot, bounds: plan.to }, true, area);
  const target = { kind: 'window', id: view.window, process: owner };
  const receipt = {
    target,
    width: 360,
    height: 280,
    action: 'resize-window',
    disposition: { delivery: 'delivered_verified' },
  };
  plan.receipt(receipt);
  for (const changed of [
    { ...receipt, width: 359 },
    { ...receipt, action: 'move-window' },
    { ...receipt, target: { ...target, id: 'w-3' } },
    { ...receipt, target: { ...target, process: { ...owner, instance: 'windows-proc-v1:99:1' } } },
    { ...receipt, disposition: { delivery: 'delivered_unverified' } },
  ])
    expect(() => plan.receipt(changed)).toThrow();
  expect(
    windowPlacement('resizeWindow', { ...args, width: 300, height: 240 }, view, snapshot, owner)
      .unchanged,
  ).toBe(true);
});
