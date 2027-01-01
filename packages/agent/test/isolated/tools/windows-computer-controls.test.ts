import { expect, test } from 'bun:test';
import type { Json } from '../../../src/extensions';
import { computerScriptMethods } from '../../../src/tools/browser/executor/computer-methods';
import {
  actionCommand,
  alreadySatisfied,
  checkPostState,
  checkWindowsPointerMethod,
  findControls,
  pinWindowsOwner,
  propertyName,
  propertyReceipt,
  selectedWindowsApps,
  snapshotFlags,
  windowsButton,
  windowsDisplays,
  windowsSurfaces,
  windowsTarget,
  windowsView,
  windowsWindowInfo,
} from '../../../src/tools/windows-computer-controls';
import { waitForWindowsCondition } from '../../../src/tools/windows-computer-wait';

test('unconditional clear, foreground focus and unbound system data have no Windows guest or CLI route', () => {
  const id = 'w-5';
  const view = windowsView(
    {
      window: { id },
      complete: true,
      tree: {
        ref_id: '@s:e5',
        role: 'edit',
        name: 'Draft',
        value: 'user update',
        native_id: { kind: 'automation_id', value: 'editor' },
        available_actions: ['SetValue', 'TypeText', 'Clear', 'SetFocus'],
      },
    },
    id,
  );
  expect(view.controls[0]!.actions).toEqual([]);
  for (const method of [
    'clear',
    'focus',
    'clipboardGet',
    'clipboardSet',
    'listNotifications',
    'dismissNotification',
  ]) {
    expect(computerScriptMethods).not.toContain(method);
    expect(() => actionCommand(method, '@s:e5', {})).toThrow();
    expect(() => windowsTarget(view, method, { ref: view.controls[0]!.ref })).toThrow();
  }
});

test('Windows display projection clips to the unchanged authorized window in physical pixels', async () => {
  const area = { x: -80, y: 20, width: 140, height: 100 };
  const info = windowsWindowInfo({
    bounds: area,
    visible: true,
    accessible: true,
    minimized: false,
    is_focused: false,
    native_id: 'private',
  });
  expect(info).toEqual({
    bounds: area,
    visible: true,
    accessible: true,
    minimized: false,
    focused: false,
  });
  const win = { id: 'w-5', ...info };
  const inventory = async () => [
    {
      id: 'monitor-2',
      bounds: { x: 0, y: 0, width: 1200, height: 800 },
      scale: 1.5,
      is_primary: true,
    },
    {
      id: 'monitor-1',
      bounds: { x: -800, y: -200, width: 800, height: 300 },
      scale: 1.25,
      is_primary: false,
    },
    {
      id: 'monitor-3',
      bounds: { x: 60, y: 800, width: 400, height: 300 },
      scale: 2,
      is_primary: false,
    },
  ];
  expect(await windowsDisplays(win, inventory, async () => win)).toEqual([
    { bounds: { x: -80, y: 20, width: 80, height: 80 }, scale: 1.25 },
    { bounds: { x: 0, y: 20, width: 60, height: 100 }, scale: 1.5 },
  ]);
  for (const next of [
    { ...win, id: 'w-10' },
    { ...win, bounds: { ...area, x: 20 } },
    { ...win, minimized: true },
  ]) {
    await expect(windowsDisplays(win, inventory, async () => next)).rejects.toThrow();
  }
  for (const invalid of [{ width: 0 }, { x: 0.5 }, { x: 2147483647 }, { y: Infinity }])
    expect(() => windowsWindowInfo({ bounds: { ...area, ...invalid } })).toThrow();
  await expect(
    windowsDisplays(
      win,
      async () => [{ bounds: area, scale: 0 }],
      async () => win,
    ),
  ).rejects.toThrow();
  const owners = new Map<string, { pid: number; instance: string }>();
  pinWindowsOwner(owners, win.id, 8, 'windows-proc-v1:1:1');
  for (const pid of [8, 9])
    await expect(
      windowsDisplays(win, inventory, async () => {
        pinWindowsOwner(owners, win.id, pid, 'windows-proc-v1:1:2');
        return win;
      }),
    ).rejects.toThrow('computer_target_unavailable');
});

function fixture() {
  const refs = new Map<string, string>();
  const checkbox = {
    role: 'checkbox',
    name: 'Auto',
    available_actions: ['Toggle'],
    states: ['checked'],
    ref_id: '@s1:e1',
  };
  const tree: Json = {
    children: [
      checkbox,
      { ...checkbox, ref_id: '@s1:e2' },
      { ...checkbox, states: ['disabled'], ref_id: '@s1:e3' },
      { ...checkbox, states: ['secure'], value: 'never expose', ref_id: '@s1:e4' },
      {
        name: 'Editor',
        role: 'edit',
        available_actions: ['TypeText', 'SetValue'],
        ref_id: '@s1:e5',
        value: '',
      },
      {
        name: 'Choose',
        role: 'combobox',
        available_actions: ['Expand', 'Collapse', 'Select', 'Scroll', 'ScrollTo'],
        ref_id: '@s1:e6',
      },
    ],
  };
  const snapshot = { window: { id: 'w-1' }, tree, complete: true };
  const view = windowsView(snapshot, 'w-1', refs);
  return { view, refs, snapshot };
}
test('controls keep the same observation private, count duplicates before limiting and reject stale or disabled targets', () => {
  const { view, refs, snapshot } = fixture();
  expect(JSON.stringify(view)).not.toContain('never expose');
  const result = findControls(view, {
    windowId: 'w-1',
    role: 'checkbox',
    name: 'Auto',
    exact: true,
    limit: 1,
  });
  expect(result).toMatchObject({ totalMatches: 3, truncated: true });
  expect(result.matches[0]).not.toHaveProperty('ref');
  expect(result.matches[0]?.actions).toEqual([]);
  const full = findControls(view, { windowId: 'w-1', role: 'checkbox' });
  expect(full.truncated).toBe(false);
  const ref = view.controls[0]!.ref;
  expect(full.matches[0]).toMatchObject({ ref });
  expect(refs.get(ref)).toBe('@s1:e1');
  expect(windowsTarget(view, 'check', { ref }).name).toBe('Auto');
  expect(windowsTarget(view, 'uncheck', { ref }).role).toBe('checkbox');
  expect(() => windowsTarget(view, 'toggle', { ref: view.controls[2]!.ref })).toThrow();
  expect(() =>
    windowsTarget(view, 'toggle', { windowId: view.window, state: view.state, name: 'Auto' }),
  ).toThrow();
  expect(() => windowsTarget(fixture().view, 'check', { ref })).toThrow();
  expect(() => windowsView({ ...snapshot, complete: false }, view.window)).toThrow();
  const skeleton = windowsView(
    { ...snapshot, complete: false },
    view.window,
    new Map(),
    'window',
    true,
  );
  expect(skeleton.controls.every((c) => !c.actions.length)).toBe(true);
  expect(() => snapshotFlags({ surface: 'desktop' })).toThrow();
  expect(() => snapshotFlags({ maxDepth: 51 })).toThrow();
  expect(
    snapshotFlags({ compact: false, interactiveOnly: true, includeBounds: true }, '@s1:e1'),
  ).toEqual(['--max-depth', '25', '--interactive-only', '--include-bounds', '--root', '@s1:e1']);
});

test('listApps restricts the native inventory to validated instances of the resolved application', () => {
  const expected = {
    name: 'Editor.exe',
    pid: 20,
    process_instance: 'windows-proc-v1:12:34',
    bundle_id: 'private',
  };
  const other = { ...expected, pid: 21, process_instance: 'windows-proc-v1:13:45' };
  const verified: number[] = [];
  const select = (apps: Json[]) =>
    selectedWindowsApps(
      { apps, skipped: [{ name: 'unrelated' }], complete: false },
      'editor',
      expected.process_instance,
      (pid) => {
        verified.push(pid);
      },
    );
  expect(select([expected, other])).toEqual({
    apps: [{ name: expected.name, pid: 20, processInstance: expected.process_instance }],
    complete: false,
  });
  expect(verified).toEqual([20]);
  for (const invalid of [
    { ...expected, process_instance: null },
    { ...expected, pid: 0 },
    { ...expected, name: 'AnotherProgram' },
  ])
    expect(() => select([invalid])).toThrow('computer_target_unavailable');
  expect(() =>
    selectedWindowsApps({ apps: [expected] }, 'editor', undefined, () => {
      throw Error('changed image');
    }),
  ).toThrow('changed image');
});

test('contradictory readback preserves the delivery fact and fails closed', () => {
  expect(() => checkPostState('check', { post_state: { states: ['checked'] } })).not.toThrow();
  for (const [method, states] of [
    ['check', []],
    ['uncheck', ['indeterminate']],
    ['expand', ['collapsed']],
    ['collapse', ['expanded']],
  ] as const) {
    expect(() => checkPostState(method, { post_state: { states: [...states] } })).toThrow(
      'computer_native_delivered_state_conflict',
    );
  }
});

test('scoped waits distinguish incomplete surface evidence, ambiguous windows and cancellation', async () => {
  const { view } = fixture();
  const controller = new AbortController();
  const invoke = (args: Record<string, Json>, data: Json) =>
    waitForWindowsCondition(
      args,
      controller.signal,
      view,
      () => {
        throw Error('unexpected ref');
      },
      async () => {
        throw Error('unexpected command');
      },
      async () => data,
      () => {},
    );
  const menu = { windowId: 'w-1', menu: 'closed' };
  await expect(
    invoke(menu, { surfaces: [{ id: 'w-1', type: 'window', unclassified: ['menu'] }] }),
  ).rejects.toThrow('computer_snapshot_incomplete');
  expect(await invoke(menu, { surfaces: [{ id: 'w-1', type: 'window' }] })).toEqual({
    found: true,
    menu: 'closed',
  });
  const inventory = {
    pid: 7,
    surfaces: [
      { type: 'window', id: 'w-1', title: 'Document' },
      { type: 'window', id: 'w-2', title: 'Sibling' },
      { type: 'menu', id: 'w-3', title: 'Context' },
      { type: 'popover', id: 'w-4', title: 'Options' },
    ],
  };
  const all = windowsSurfaces(inventory, 'w-1', 7);
  expect(all.surfaces.map((s) => s.scope)).toEqual([
    'window',
    'application',
    'application',
    'application',
  ]);
  for (const state of ['open', 'closed'])
    await expect(invoke({ ...menu, menu: state }, all)).rejects.toThrow(
      'computer_target_unavailable',
    );
  await expect(invoke({ windowId: 'w-1', surface: 'popover' }, all)).rejects.toThrow(
    'computer_target_unavailable',
  );
  const limited = windowsSurfaces(inventory, 'w-1', 7, true);
  expect(limited.surfaces).toHaveLength(1);
  expect(JSON.stringify(limited)).not.toContain('Sibling');
  await expect(invoke(menu, limited)).rejects.toThrow('computer_snapshot_incomplete');
  const local = windowsSurfaces(
    {
      ...inventory,
      surfaces: [...inventory.surfaces, { type: 'menu', id: 'w-1', title: 'Local' }],
    },
    'w-1',
    7,
  );
  expect(await invoke({ ...menu, menu: 'open' }, local)).toEqual({
    found: true,
    surfaces: [{ type: 'menu', id: 'w-1', title: 'Local', scope: 'window' }],
  });
  expect(() => windowsSurfaces(inventory, 'w-1', 8)).toThrow('computer_target_unavailable');
  await expect(
    invoke(
      { window: 'Document' },
      {
        windows: [
          { id: 'w-1', title: 'Document' },
          { id: 'w-2', title: 'Document' },
        ],
      },
    ),
  ).rejects.toThrow('computer_target_unavailable');
  expect(await invoke({ windowId: 'w-1', event: 'window-closed' }, { windows: [] })).toEqual({
    found: true,
    event: 'window-closed',
  });
  await expect(
    invoke({ windowId: 'w-1', event: 'window-closed', timeoutMs: 5 }, { windows: [{ id: 'w-1' }] }),
  ).rejects.toThrow('computer_wait_timeout');
  const waiting = invoke({ ms: 10000 }, null);
  controller.abort();
  await expect(waiting).rejects.toThrow();
});

test('only a unique visible native push button from the unmodified host view can request review', () => {
  const button = {
    ref_id: '@s:e1',
    role: 'button',
    name: 'Probe',
    native_id: { kind: 'automation_id', value: '42' },
    available_actions: ['Click'],
    bounds: { x: -4, y: 60, width: 75, height: 26 },
  };
  const make = (extra: Record<string, Json> = {}, duplicate = false) =>
    windowsView(
      {
        window: { id: 'w-1' },
        complete: true,
        tree: {
          children: [
            { ...button, ...extra },
            ...(duplicate ? [{ ...button, ref_id: '@s:e2' }] : []),
          ],
        },
      },
      'w-1',
    );
  const view = make();
  const ref = view.controls[0]!.ref;
  const result = windowsButton(view, { ref });
  expect(result.coords).toEqual([-4, 60, 75, 26]);
  expect(result.buttonHash).toMatch(/^[a-f0-9]{64}$/);
  expect(result.name).toBe('Probe');
  expect(() => windowsButton(structuredClone(view), { ref })).toThrow();
  expect(() => windowsButton(view, { ref, x: 1 })).toThrow();
  expect(() => windowsButton(view, { ref: 'missing' })).toThrow();
  for (const bad of [
    make({}, true),
    make({ states: ['hidden'] }),
    make({ states: ['disabled'] }),
    make({ role: 'edit' }),
    make({ native_id: { kind: 'automation_id', value: 'abc' } }),
    make({ bounds: null }),
    make({ states: ['offscreen'] }),
    make({ available_actions: [] }),
    { ...view, surface: 'menu' },
    { ...view, complete: false },
  ])
    expect(() => windowsButton(bad, { ref: bad.controls[0]!.ref })).toThrow();
});
test('Windows never upgrades a semantic pointer request to physical input', () => {
  for (const method of ['doubleClick', 'tripleClick', 'rightClick', 'hover']) {
    expect(() => checkWindowsPointerMethod(method, { ref: 'token' })).toThrow(
      'computer_native_ACTION_NOT_SUPPORTED',
    );
    expect(() => checkWindowsPointerMethod(method, { ref: 'token', imageRef: 'other' })).toThrow(
      'computer_native_ACTION_NOT_SUPPORTED',
    );
    expect(() => actionCommand(method, '@s1:e1', {})).toThrow();
  }
  for (const method of ['doubleClick', 'rightClick'])
    expect(() =>
      checkWindowsPointerMethod(method, { imageRef: 'token', x: 3, y: 5 }),
    ).not.toThrow();
});
test('native arguments and projected receipts have closed shapes and cannot widen effects', () => {
  const { view } = fixture();
  const ref = view.controls[4]!.ref;
  for (const method of ['expand', 'collapse', 'scrollTo'])
    expect(windowsTarget(view, method, { ref }).ref).toBe(ref);
  expect(() => windowsTarget(view, 'select', { ref, value: '--headed' })).toThrow();
  expect(() => windowsTarget(view, 'scroll', { ref, direction: 'down', amount: 101 })).toThrow();
  expect(() => windowsTarget(view, 'expand', { ref, headed: true })).toThrow();
  expect(() => windowsTarget(view, 'clear', { ref })).toThrow();
  expect(actionCommand('scroll', '@s1:e6', { direction: 'left', amount: 2 })).toEqual({
    command: 'scroll',
    argv: ['@s1:e6', '--direction', 'left', '--amount', '2'],
  });
  const field = view.controls[3]!.ref;
  expect(windowsTarget(view, 'type', { ref: field, text: 'abc' }).role).toBe('edit');
  expect(actionCommand('type', '@s1:e5', { text: 'abc' }).argv).toEqual(['@s1:e5', '--stdin']);
  expect(() => propertyName('get', { ref, property: 'native_id' })).toThrow();
  const answer = { ref: '@s1:e1', property: 'checked', applicable: false, result: false };
  expect(propertyReceipt('is', answer.ref, 'checked', answer)).toEqual({
    property: 'checked',
    applicable: false,
    result: false,
  });
  expect(() => propertyReceipt('is', '@s1:e2', 'checked', answer)).toThrow();
  const receipt = {
    disposition: { delivery: 'not_delivered' },
    steps: [{ label: 'AlreadyInState', outcome: 'skipped', verified: true }],
  };
  expect(alreadySatisfied(receipt)).toBe(true);
  expect(alreadySatisfied({ ...receipt, steps: [] })).toBe(false);
  expect(alreadySatisfied({ ...receipt, disposition: { delivery: 'delivery_uncertain' } })).toBe(
    false,
  );
});
test('element waits keep the same ref, never send expected values via argv and stop on contradictory evidence', async () => {
  const { view, refs } = fixture();
  const element = view.controls[3]!.ref;
  const calls: string[][] = [];
  const controller = new AbortController();
  const invoke = (args: Record<string, Json>, response: Json) =>
    waitForWindowsCondition(
      args,
      controller.signal,
      view,
      (token) => refs.get(String(token))!,
      async (command, argv) => {
        calls.push([command, ...argv]);
        return response;
      },
      async () => {
        throw Error('unexpected observation');
      },
      () => {},
    );
  const args = { element, predicate: 'actionable', action: 'type' };
  const native = {
    found: true,
    predicate: 'actionable',
    ref: '@s1:e5',
    observed: { actionable: true },
  };
  expect(await invoke(args, native)).toEqual({
    found: true,
    predicate: 'actionable',
    action: 'type',
  });
  expect(calls[0]!.slice(0, 7)).toEqual([
    'wait',
    '--element',
    '@s1:e5',
    '--predicate',
    'actionable',
    '--action',
    'type',
  ]);
  await expect(invoke(args, { ...native, ref: '@s1:e6' })).rejects.toThrow();
  await expect(invoke({ ...args, action: 'clear' }, native)).rejects.toThrow();
  await expect(invoke({ ...args, ms: 100 }, native)).rejects.toThrow();
  expect(
    await invoke(
      { element, predicate: 'value', value: 'private text' },
      { ref: '@s1:e5', property: 'value', value: 'private text' },
    ),
  ).toEqual({ found: true, predicate: 'value' });
  expect(JSON.stringify(calls)).not.toContain('private text');
  controller.abort();
  await expect(invoke(args, native)).rejects.toThrow();
});
test('Windows find applies state and action filters before exact selection or counting', () => {
  const { view } = fixture();
  const input = { windowId: view.window, role: 'checkbox' };
  expect(
    findControls(view, { ...input, states: ['checked=true', 'disabled=false'], count: true }),
  ).toEqual({ totalMatches: 2, matches: [], truncated: false });
  expect(
    findControls(view, { windowId: view.window, actions: ['toggle', 'check'], last: true }),
  ).toEqual({ totalMatches: 2, matches: [view.controls[1]!], truncated: false });
  expect(findControls(view, { ...input, first: true }).matches).toEqual([view.controls[0]!]);
  expect(findControls(view, { ...input, nth: 2 }).matches).toEqual([view.controls[2]!]);
  expect(findControls(view, { ...input, nth: 4 }).matches).toEqual([]);
  const invalid: Json[] = [
    { first: true, last: true },
    { count: true, limit: 1 },
    { last: true, nth: 0 },
    { nth: -1 },
    { states: ['checked', 'checked=false'] },
    { states: ['unknown=false'] },
    { actions: ['moveWindow'] },
  ];
  for (const params of invalid)
    expect(() => findControls(view, { ...input, ...(params as Record<string, Json>) })).toThrow();
});
test('negative UIA predicates skip inapplicable and indeterminate controls before choosing first', () => {
  const rows: [string, string, string[], string[]][] = [
    ['button', 'Ordinary button', ['Click'], []],
    ['checkbox', 'Mixed', ['Toggle'], ['indeterminate']],
    ['checkbox', 'Missing pattern', [], []],
    ['checkbox', 'Conflicting', ['Toggle'], ['checked', 'indeterminate']],
    ['checkbox', 'Checked', ['Toggle'], ['checked']],
    ['checkbox', 'Off', ['Toggle'], []],
    ['treeitem', 'Leaf', ['Expand', 'Collapse'], []],
    ['treeitem', 'Conflict', ['Expand', 'Collapse'], ['expanded', 'collapsed']],
    ['treeitem', 'Closed', ['Expand'], ['collapsed']],
    ['treeitem', 'Open', ['Collapse'], ['expanded']],
    ['list', 'Container', ['Select'], []],
    ['option', 'Unknown option', [], []],
    ['option', 'Selected', ['Select'], ['selected']],
    ['option', 'Other option', ['Select'], []],
    ['button', 'Disabled', ['Click'], ['disabled']],
  ];
  const children = rows.map(([role, name, availableActions, states], index) => ({
    role,
    name,
    available_actions: availableActions,
    states,
    ref_id: `@s:e${index}`,
  }));
  const view = windowsView({ window: { id: 'w-1' }, tree: { children }, complete: true }, 'w-1');
  const names = (state: string, first = false) =>
    findControls(view, { windowId: view.window, states: [state], first }).matches.map(
      (c) => c.name,
    );
  expect(names('checked=false', true)).toEqual(['Off']);
  expect(names('checked=false')).toEqual(['Off']);
  expect(names('checked')).toEqual(['Checked']);
  expect(names('indeterminate')).toEqual(['Mixed']);
  expect(names('expanded=false')).toEqual(['Closed']);
  expect(names('collapsed=false')).toEqual(['Open']);
  expect(names('selected=false', true)).toEqual(['Other option']);
  expect(names('selected')).toEqual(['Selected']);
  expect(names('disabled')).toEqual(['Disabled']);
  expect(names('disabled=false')).not.toContain('Disabled');
  for (const state of ['invalid', 'pressed', 'readonly', 'modal', 'multiselectable'])
    expect(names(`${state}=false`)).toEqual([]);
});
