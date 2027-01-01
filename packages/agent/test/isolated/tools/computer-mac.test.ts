import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { Json, ToolContext } from '../../../src/extensions';
import { parseDesktopCommand } from '../../../src/jobs/desktop-application';
import { createComputerTool } from '../../../src/tools/computer';

const worker = readFileSync(
  new URL('../../../src/jobs/desktop-app-worker.mjs', import.meta.url),
  'utf8',
).replace(/^import [^;]*;$/gm, '');
const windowId = 'w-42';
const command = (method: string, args: unknown) =>
  `computer_execute ${method} --app 'App' --ax ${JSON.stringify(args)}`;
function simulate(method: string, args: Json, mode = '') {
  const parsed = parseDesktopCommand(
    method === 'snapshot'
      ? "computer_execute snapshot --app 'App' --window-id w-42"
      : command(method, args),
  );
  if (!parsed) throw Error('invalid fixture command');
  const input = { ...parsed, computer: true, cli: 'cli', identity: '1:2:3', bundle: '/App' };
  const win = {
    id: windowId,
    title: 'App',
    visible: mode !== 'hidden',
    accessible: mode !== 'inaccessible',
    minimized: mode === 'minimized',
    is_focused:
      mode === 'focused' || mode === 'front' || mode === 'lostFront' || mode === 'switched',
    bounds:
      mode === 'noBounds'
        ? undefined
        : {
            x: ['snapshot', 'moveWindow', 'resizeWindow', 'minimize'].includes(method) ? 5 : -20,
            y: 5,
            width: 80,
            height: 60,
            extra: 'private',
          },
    pid: 42,
    process_instance: mode === 'new' ? 'new' : 'first',
  };
  const calls: string[][] = [];
  let reply!: {
    windowProof: string;
    state: string;
    matches: { proof: string }[];
    windows: { owner: string }[];
    found: boolean;
    totalMatches: number;
    truncated: boolean;
    reason?: string;
    attempted?: boolean;
    delivery?: string;
  };
  const check = (id: string, n: number) => ({
    role: 'checkbox',
    name: 'Apply',
    native_id: mode === 'noId' ? undefined : { kind: 'ax_identifier', value: id },
    bounds: { x: 1, y: 2, width: 40, height: 20 },
    ref_id: `@${method === 'find' ? 'old' : 'new'}:e${mode === 'duplicateRef' ? 1 : n}`,
    states: mode === 'changed' ? ['checked'] : [],
    available_actions:
      mode === 'blocked'
        ? []
        : ['Click', 'Toggle', 'Expand', 'Collapse', 'Select', 'Scroll', 'ScrollTo'],
  });
  function execFileSync(program: string, argv: string[], options: { input?: string }) {
    if (program === '/bin/ps')
      return mode === 'foreign' ? '/Other/Contents/MacOS/App' : '/App/Contents/MacOS/App';
    if (program === '/usr/bin/osascript')
      return mode === 'lostFront' && argv.at(-2) === 'front' ? 'window_changed' : 'ready';
    calls.push(argv);
    const [op, ref] = argv;
    const success = (data: unknown) => JSON.stringify({ ok: true, command: op, data });
    if (op === 'set-value') expect(options.input).toBe('ordinary text');
    if (op === 'status')
      return success({
        version: '1.4.1',
        permissions: {
          accessibility: { state: mode === 'denied' ? 'denied' : 'granted' },
          screen_recording: { state: 'denied' },
        },
      });
    if (op === 'list-apps')
      return success({
        apps:
          mode === 'closed'
            ? []
            : [
                {
                  name: mode === 'wrong' ? 'Other' : 'App',
                  pid: 42,
                  process_instance:
                    mode === 'restart' && calls.length > 2
                      ? 'macos-proc-v1:22:1'
                      : 'macos-proc-v1:21:1',
                  presentation: 'foreground',
                  bundle_id: 'private',
                },
              ],
        ...(mode === 'partial' ? { skipped: ['private'] } : {}),
      });
    if (op === 'list-windows') {
      const poll = calls.filter(([c]) => c === op).length;
      if (mode === 'opened') return success(poll === 1 ? [win] : [win, { ...win, id: 'w-43' }]);
      if (mode === 'truncatedWindow') return success([{ ...win, truncated: true }]);
      if (mode === 'foreignWindow')
        return success(
          poll === 1 ? [win] : [win, { ...win, pid: 77, id: 'w-77', process_instance: 'other' }],
        );
      if (mode === 'eventRestart' && poll > 1)
        return success([{ ...win, process_instance: 'other' }]);
      if (mode === 'focusEvent')
        return success([
          { ...win, is_focused: poll > 1 },
          { ...win, id: 'w-43', is_focused: poll === 1 },
        ]);
      if (mode === 'missingFocus') return success([{ ...win, is_focused: undefined }]);
      if (mode === 'existingWindow') return success([win, { ...win, id: 'w-43' }]);
      if (mode === 'switched' && calls.some(([c]) => c === 'is'))
        return success([{ ...win, is_focused: false }]);
      if (mode !== 'held' && calls.some(([c]) => c === 'move-window'))
        return success([{ ...win, bounds: { ...win.bounds, x: -90, y: 10 } }]);
      if (calls.some(([c]) => c === 'resize-window'))
        return success([{ ...win, bounds: { ...win.bounds, width: 110, height: 70 } }]);
      if (calls.some(([c]) => c === 'minimize'))
        return success([{ ...win, minimized: true, visible: false }]);
      if (calls.some(([c]) => c === 'list-displays')) {
        if (mode === 'moved') return success([{ ...win, bounds: { ...win.bounds, x: 1 } }]);
        if (mode === 'replaced') return success([{ ...win, process_instance: 'replacement' }]);
      }
      return success(mode === 'closed' ? [] : [win]);
    }
    if (op === 'move-window' || op === 'resize-window' || op === 'minimize')
      return success({
        action: op,
        ...(op === 'move-window'
          ? { x: -90, y: 10 }
          : op === 'resize-window'
            ? { width: 110, height: 70 }
            : {}),
        target: {
          kind: 'window',
          id: windowId,
          title: 'App',
          process: { pid: 42, instance: mode === 'wrongTarget' ? 'other' : 'first' },
        },
        disposition: {
          delivery: mode === 'unverified' ? 'delivered_unverified' : 'delivered_verified',
        },
        details: {
          verification_scope:
            op === 'move-window'
              ? 'window_position'
              : op === 'resize-window'
                ? 'window_size'
                : 'window_minimized_state',
          units: 'points',
          tolerance: 2,
        },
      });
    if (op === 'list-displays')
      return success([
        {
          id: 'private',
          name: 'private',
          bounds: { x: -100, y: 0, width: 100, height: 100 },
          scale: 2,
        },
        {
          id: 'other',
          bounds: { x: 0, y: 0, width: 150, height: 90 },
          scale: mode === 'badScale' ? 0 : 1,
        },
        { id: 'outside', bounds: { x: 150, y: 0, width: 200, height: 100 }, scale: 3 },
      ]);
    if (op === 'list-surfaces' && mode.startsWith('event')) {
      const poll = calls.filter(([c]) => c === op).length;
      const present = mode === 'eventDismiss' ? poll === 1 : mode === 'eventPresent' || poll > 1;
      return success({
        pid: 42,
        truncated: mode === 'eventTruncated',
        surfaces:
          mode === 'eventUnread'
            ? [{ id: windowId, type: 'window', unclassified: ['sheet'] }]
            : present
              ? [{ id: mode === 'eventForeign' ? 'w-77/sheet/0' : 'w-42/sheet/0', type: 'sheet' }]
              : [],
      });
    }
    if (op === 'list-surfaces' && mode === 'sheets')
      return success({
        pid: 42,
        surfaces: [
          { id: 'w-17/sheet/1', type: 'sheet' },
          { id: 'w-42/sheet/0', type: 'sheet' },
        ],
      });
    if (op === 'list-surfaces')
      return success({ pid: 42, surfaces: [{ id: 'menu', type: 'menu', extra: 'private' }] });
    if (op === 'snapshot' && ['branch', 'branchChanged', 'branchSwapped'].includes(mode)) {
      const branch = {
        ...check('parent', 3),
        role: 'group',
        name: 'Section',
        children: [
          {
            ...check('child', 4),
            name: 'Status',
            value: 'Complete',
            description: 'Delivery progress',
          },
          {
            ...check('edit', 5),
            role: 'textbox',
            name: 'Editor',
            value: 'Existing private text',
            available_actions: ['SetValue'],
          },
          { ...check('hidden', 6), name: 'Hidden', states: ['hidden'], value: 'unpublished' },
        ],
      };
      const drill = argv.includes('--root');
      return success({
        window: { id: windowId, title: 'App' },
        snapshot_id: method === 'find' ? 'old' : 'new',
        complete: true,
        tree: drill
          ? { ...branch, name: mode === 'branchSwapped' ? 'Swapped' : 'Section' }
          : {
              role: 'window',
              children_count: argv.includes('--skeleton') ? 7 : 2,
              children: [
                branch,
                { ...check('sibling', 7), name: mode === 'branchChanged' ? 'Updated' : 'Status' },
              ],
            },
      });
    }
    if (op === 'snapshot')
      return success({
        window: { id: win.id, title: win.title },
        snapshot_id: mode === 'staleRef' ? 'stale' : method === 'find' ? 'old' : 'new',
        app: 'App',
        complete: mode !== 'incomplete',
        tree: {
          role: 'window',
          children: [
            check('a', 1),
            check(mode === 'duplicate' ? 'a' : 'b', 2),
            ...(mode === 'states'
              ? [
                  { role: 'button', name: 'ordinary', available_actions: ['Click'] },
                  {
                    role: 'checkbox',
                    name: 'mixed',
                    value: '0',
                    states: ['indeterminate'],
                    available_actions: ['Toggle'],
                  },
                  {
                    role: 'checkbox',
                    name: 'unchecked',
                    value: '0',
                    available_actions: ['Toggle'],
                  },
                  { role: 'checkbox', name: 'checked', value: '1', states: ['checked'] },
                  { role: 'treeitem', name: 'collapsed', states: ['collapsed'] },
                  { role: 'treeitem', name: 'unknown', available_actions: ['Expand', 'Collapse'] },
                ]
              : []),
            ...(mode === 'count'
              ? [
                  { role: 'statictext', name: 'Café', value: 'cafe', description: 'CAFE' },
                  {
                    role: 'securetextfield',
                    value: 'CAFE',
                    children: [{ role: 'statictext', name: 'cafe' }],
                  },
                ]
              : []),
            ...(mode.startsWith('field') ||
            mode === 'front' ||
            mode === 'lostFront' ||
            mode === 'switched'
              ? [
                  {
                    ...check('field', 3),
                    role: 'textfield',
                    name: 'Search',
                    value: mode === 'fieldFull' ? 'existing' : '',
                    available_actions: ['SetValue', 'SetFocus'],
                  },
                ]
              : []),
            ...(mode === 'many'
              ? Array.from({ length: 180 }, (_, i) => check(`extra${i}`, i + 3))
              : []),
            ...(mode === 'secure' ? [{ role: 'securetextfield', value: 'secret' }] : []),
          ],
        },
      });
    if (op === 'is' && argv[3] !== 'checked')
      return success({ ref, property: argv[3], applicable: true, result: true });
    if (op === 'get' && mode.startsWith('field'))
      return success({
        ref,
        property: 'value',
        value:
          mode === 'fieldChanged'
            ? 'existing'
            : calls.some(([c]) => c === 'set-value')
              ? mode === 'fieldMismatch'
                ? 'different'
                : 'ordinary text'
              : '',
      });
    if (op === 'get' && argv[3] === 'value')
      return success({ ref, property: 'value', value: 'private' });
    if (op === 'get')
      return success({ ref, property: 'role', value: 'checkbox', extra: 'private' });
    if (op === 'is') return success({ ref, property: 'checked', applicable: false, result: false });
    if (op === 'wait')
      return mode === 'timeout'
        ? JSON.stringify({ ok: false, command: op, error: { code: 'TIMEOUT' } })
        : success({
            ref: argv[2],
            found: true,
            predicate: argv[4],
            observed: { actionable: true, extra: 'private' },
          });
    if (mode === 'contradiction')
      return JSON.stringify({
        ok: false,
        command: op,
        error: {
          code: 'ACTION_FAILED',
          disposition: { delivery: 'delivered_unverified', retry: 'unsafe' },
          details: { kind: 'post_action_verification', post_state: { value: 'private' } },
        },
      });
    return success({
      action: op,
      disposition: {
        delivery:
          mode === 'already'
            ? 'not_delivered'
            : mode === 'unverified'
              ? 'delivered_unverified'
              : 'delivered_verified',
      },
      steps:
        mode === 'already' ? [{ label: 'AlreadyInState', outcome: 'skipped', verified: true }] : [],
      ...(mode === 'unverified' ? { details: { verification_scope: 'unavailable' } } : {}),
    });
  }
  runInNewContext(worker, {
    Buffer,
    createHash,
    execFileSync,
    join,
    performance,
    process: { argv: ['', JSON.stringify(input)], cwd: () => '/tmp' },
    statSync: () => ({ dev: 1, ino: 2, ctimeNs: 3 }),
    realpathSync: (x: string) => x,
    console: {
      log: (s: string) => {
        reply = JSON.parse(s);
      },
    },
  });
  return { reply, calls };
}
const find = { windowId, role: 'checkbox', name: 'Apply' };
test('macOS lifecycle waits require a witnessed transition tied to the original owner', () => {
  const { owner } = simulate('listWindows', {}).reply.windows[0]!;
  const wait = (event: string, mode: string, timeoutMs = 1000) =>
    simulate(
      'waitFor',
      {
        windowId,
        owner,
        event,
        timeoutMs,
        ...(event.startsWith('surface-') ? { surface: 'sheet' } : {}),
      },
      mode,
    ).reply;
  expect(wait('window-opened', 'opened')).toMatchObject({ found: true, windows: [{ id: 'w-43' }] });
  expect(wait('window-opened', 'existingWindow', 50).reason).toBe('computer_wait_timeout');
  expect(wait('window-opened', 'foreignWindow', 50).reason).toBe('computer_wait_timeout');
  expect(wait('window-opened', 'truncatedWindow').reason).toBe('incomplete_snapshot');
  expect(wait('focus-changed', 'focusEvent')).toMatchObject({ found: true, focused: true });
  expect(wait('focus-changed', 'missingFocus').reason).toBe('incomplete_snapshot');
  expect(wait('focus-changed', '').reason).toBe('incomplete_snapshot');
  expect(wait('surface-appeared', 'eventAppear')).toMatchObject({ found: true, surface: 'sheet' });
  expect(wait('surface-dismissed', 'eventDismiss')).toMatchObject({ found: true, surfaces: [] });
  expect(wait('surface-appeared', 'eventPresent', 50).reason).toBe('computer_wait_timeout');
  expect(wait('surface-dismissed', 'eventRestart').reason).toBe('window_changed');
  for (const mode of ['eventTruncated', 'eventUnread', 'eventForeign'])
    expect(wait('surface-appeared', mode).reason).toBe('incomplete_snapshot');
  for (const args of [
    { windowId, event: 'window-opened' },
    { windowId, owner, event: 'surface-dismissed' },
    { windowId, owner, event: 'focus-changed', surface: 'menu' },
  ])
    expect(parseDesktopCommand(command('waitFor', args))).toBeUndefined();
});
test('macOS AX command grammar denies shell, raw refs, extra scope and ambiguous waits', () => {
  const target = { windowId, proof: 'a'.repeat(64) };
  for (const [op, args] of [
    ['check', { windowId, ref: '@new:e1' }],
    ['check', { ...target, cli: 'x' }],
    ['find', { ...find, stateRoot: 'x' }],
    ['listWindows', { windowId }],
    ['waitFor', { ...target, predicate: 'actionable' }],
    ['waitFor', { ...target, predicate: 'enabled', action: 'click' }],
    ['waitFor', { ...target, predicate: 'visible', timeoutMs: 15001 }],
    ['scroll', { ...target, direction: 'up', amount: 0 }],
    ['select', { ...target, value: '--help' }],
    ['get', { ...target, property: 'native_id' }],
  ] as const)
    expect(parseDesktopCommand(command(op, args))).toBeUndefined();
  expect(
    parseDesktopCommand(
      command('check', target).replace('computer_execute', '"$KITE_AGENT_DESKTOP"'),
    ),
  ).toBeUndefined();
});
test('macOS display reads expose only intersections with the same verified visible window', () => {
  const row = simulate('listWindows', {}).reply.windows[0]!;
  expect<unknown>(row).toMatchObject({
    focused: false,
    visible: true,
    accessible: true,
    minimized: false,
    bounds: { x: -20, y: 5, width: 80, height: 60 },
  });
  expect(JSON.stringify(row)).not.toContain('private');
  const { reply, calls } = simulate('listDisplays', { windowId, owner: row.owner });
  expect<unknown>(reply).toEqual({
    windowId,
    displays: [
      { bounds: { x: -20, y: 5, width: 20, height: 60 }, scale: 2 },
      { bounds: { x: 0, y: 5, width: 60, height: 60 }, scale: 1 },
    ],
  });
  expect(calls.map((c) => c[0])).toEqual([
    'status',
    'list-windows',
    'list-displays',
    'list-windows',
  ]);
  for (const mode of [
    'hidden',
    'inaccessible',
    'minimized',
    'noBounds',
    'foreign',
    'denied',
    'closed',
  ]) {
    const refused = simulate('listDisplays', { windowId }, mode);
    expect(refused.reply.reason).toBeDefined();
    expect(refused.calls.some((c) => c[0] === 'list-displays')).toBe(false);
  }
  for (const mode of ['moved', 'replaced', 'badScale'])
    expect(simulate('listDisplays', { windowId }, mode).reply.reason).toBeDefined();
  expect(parseDesktopCommand(command('listDisplays', {}))).toBeUndefined();
  expect(parseDesktopCommand(command('listDisplays', { windowId, app: 'Other' }))).toBeUndefined();
});
test('macOS inventory stays scoped to the authorized app and rechecks its process', () => {
  const { calls, reply } = simulate('listApps', {}, 'partial');
  expect(calls).toEqual([['status'], ['list-apps', '--app', 'App'], ['list-apps', '--app', 'App']]);
  expect<unknown>(reply).toEqual({
    apps: [
      { name: 'App', pid: 42, processInstance: 'macos-proc-v1:21:1', presentation: 'foreground' },
    ],
    complete: false,
  });
  expect<unknown>(simulate('listApps', {}, 'closed').reply).toEqual({ apps: [], complete: true });
  for (const mode of ['wrong', 'restart', 'foreign', 'denied'])
    expect(simulate('listApps', {}, mode).reply.reason).toBeDefined();
  expect(parseDesktopCommand(command('listApps', { app: 'Other' }))).toBeUndefined();
  for (const action of ['doubleClick', 'tripleClick', 'rightClick', 'hover'])
    expect(
      parseDesktopCommand(command(action, { windowId, proof: 'a'.repeat(64) })),
    ).toBeUndefined();
});
test('AX enumeration and queries filter private metadata and only use a fresh Job ref', () => {
  const { owner } = simulate('listWindows', {}).reply.windows[0]!;
  expect(owner).toHaveLength(64);
  expect(simulate('find', { ...find, owner }, 'new').reply.reason).toBe('window_changed');
  expect(simulate('waitFor', { window: 'App' }).reply.found).toBe(true);
  expect(simulate('waitFor', { windowId, menu: 'open' }).reply.found).toBe(true);
  expect(
    simulate('waitFor', { windowId, owner, event: 'window-closed' }, 'closed').reply.found,
  ).toBe(true);
  expect(simulate('waitFor', { windowId, owner, event: 'window-closed' }, 'new').reply.reason).toBe(
    'window_changed',
  );
  expect<unknown>(simulate('listSurfaces', { windowId }).reply).toEqual({
    surfaces: [{ id: 'menu', type: 'menu' }],
  });
  expect<unknown>(simulate('permissions', {}).reply).toEqual({
    accessibility: 'granted',
    screenRecording: 'denied',
  });
  expect<unknown>(simulate('version', {}).reply).toEqual({ version: '1.4.1' });
  const { matches, totalMatches, truncated } = simulate('find', { ...find, limit: 1 }).reply;
  expect([totalMatches, truncated]).toEqual([2, true]);
  expect(matches[0]!.proof).toBeUndefined();
  expect<unknown>(matches[0]).toMatchObject({ actions: [] });
  const target = { windowId, proof: simulate('find', find).reply.matches[0]!.proof };
  const read = simulate('waitFor', {
    ...target,
    predicate: 'value',
    expected: createHash('sha256').update('private').digest('hex'),
  });
  expect(read.reply.found).toBe(true);
  expect(JSON.stringify(read)).not.toContain('private');
  const get = simulate('get', { ...target, property: 'role' });
  expect<unknown>(get.reply).toEqual({ property: 'role', value: 'checkbox' });
  expect(get.calls).toContainEqual(['get', '@new:e1', '--property', 'role']);
  expect<unknown>(simulate('is', { ...target, property: 'checked' }).reply).toEqual({
    property: 'checked',
    applicable: false,
    result: false,
  });
  const wait = { ...target, predicate: 'actionable', action: 'click' };
  expect<unknown>(simulate('waitFor', wait).reply).toEqual({
    found: true,
    predicate: 'actionable',
    action: 'click',
  });
  expect(simulate('waitFor', wait, 'timeout').reply.reason).toBe('computer_wait_timeout');
  expect(simulate('find', find, 'duplicate').reply.matches[0]!.proof).toBeUndefined();
  expect(simulate('find', find, 'noId').reply.matches[0]!.proof).toBeUndefined();
  expect(simulate('find', find, 'staleRef').reply.reason).toBe('incomplete_snapshot');
  const clipped = simulate('find', { ...find, limit: 200 }, 'many').reply;
  expect(clipped.totalMatches).toBe(182);
  expect(clipped.truncated).toBe(true);
  expect(clipped.matches.length).toBeLessThan(182);
  expect(clipped.matches.every((row) => row.proof === undefined)).toBe(true);
});
test('macOS filtered snapshots narrow the read without issuing state, proofs or native refs', () => {
  const options = {
    windowId,
    maxDepth: 4,
    interactiveOnly: true,
    includeBounds: true,
    compact: false,
  };
  const { calls, reply } = simulate('inspect', options, 'incomplete');
  expect(calls).toContainEqual([
    'snapshot',
    '--app',
    'App',
    '--window-id',
    windowId,
    '--interactive-only',
    '--include-bounds',
    '--max-depth',
    '4',
  ]);
  expect<unknown>(reply).toMatchObject({ window: windowId, complete: false, truncated: true });
  const result = JSON.stringify(reply);
  expect(result).toContain('"bounds"');
  for (const key of ['"ref"', '@new', '"proof"', '"state"', 'native_id'])
    expect(result).not.toContain(key);
  for (const invalid of [
    { maxDepth: 0 },
    { maxDepth: 51 },
    { compact: 'yes' },
    { includeBounds: 1 },
    { interactiveOnly: null },
    { root: '@old:e1' },
  ] as const)
    expect(parseDesktopCommand(command('inspect', { windowId, ...invalid }))).toBeUndefined();
});
test('AX actions stop on revoked permission, ambiguity, stale identity or incomplete observation', () => {
  const { matches } = simulate('find', find).reply;
  expect(matches[0]!.proof).not.toBe(matches[1]!.proof);
  const target = { windowId, proof: matches[1]!.proof };
  const failed = simulate('check', target, 'contradiction');
  expect<unknown>(failed.reply).toMatchObject({
    attempted: true,
    delivery: 'delivered_unverified',
    verificationFailed: true,
  });
  expect(JSON.stringify(failed.reply)).not.toContain('private');
  expect(failed.calls.filter((a) => a[0] === 'check')).toHaveLength(1);
  expect<unknown>(simulate('check', target, 'unverified').reply).toMatchObject({
    delivery: 'delivered_unverified',
    verificationScope: 'unavailable',
  });
  for (const mode of [
    'new',
    'duplicate',
    'duplicateRef',
    'incomplete',
    'secure',
    'denied',
    'changed',
    'blocked',
  ]) {
    const { reply, calls } = simulate('check', target, mode);
    expect(reply.attempted).toBe(false);
    expect(JSON.stringify(reply)).not.toContain('secret');
    expect(calls.some(([op]) => op === 'check')).toBe(false);
  }
  for (const action of [
    'check',
    'uncheck',
    'toggle',
    'expand',
    'collapse',
    'scrollTo',
    'scroll',
    'select',
  ]) {
    const { reply, calls } = simulate(action, {
      ...target,
      ...(action === 'select' ? { value: 'one' } : action === 'scroll' ? { direction: 'up' } : {}),
    });
    expect(reply.delivery).toBe('delivered_verified');
    expect(calls.filter((a) => a[1] === '@new:e2')).toHaveLength(1);
  }
  expect<unknown>(simulate('check', target, 'already').reply).toEqual({
    action: 'check',
    alreadyInState: true,
    delivery: 'not_delivered',
  });
});

test('window writes require matching complete background snapshots, usable displays and verified readback', () => {
  const proof = simulate('snapshot', {}).reply.windowProof;
  expect(proof).toHaveLength(64);
  const args = { windowId, proof, x: -90, y: 10 };
  for (const mode of [
    'new',
    'focused',
    'incomplete',
    'secure',
    'moved',
    'changed',
    'denied',
    'hidden',
  ]) {
    const result = simulate('moveWindow', args, mode);
    expect(result.reply.reason).toBeDefined();
    expect(result.calls.some(([op]) => op === 'move-window')).toBe(false);
  }
  expect(simulate('moveWindow', { ...args, x: -500 }).reply.reason).toBe('window_outside_display');
  expect(
    simulate('moveWindow', { ...args, preview: true }).calls.some(([op]) => op === 'move-window'),
  ).toBe(false);
  const moved = simulate('moveWindow', args);
  expect(moved.calls).toContainEqual([
    'move-window',
    '--app',
    'App',
    '--window-id',
    windowId,
    '--x=-90',
    '--y=10',
  ]);
  expect(moved.reply.delivery).toBe('delivered_verified');
  expect(simulate('resizeWindow', { windowId, proof, width: 110, height: 70 }).reply.delivery).toBe(
    'delivered_verified',
  );
  expect(simulate('minimize', { windowId, proof }).reply.delivery).toBe('delivered_verified');
  for (const mode of ['wrongTarget', 'unverified', 'held']) {
    const refused = simulate('moveWindow', args, mode);
    expect(refused.reply.reason).toBe('window_unconfirmed');
    expect(refused.calls.filter(([op]) => op === 'move-window')).toHaveLength(1);
  }
});
test('macOS exact text waits count matching public nodes once and reject incomplete disappearance', () => {
  const query = { windowId, text: 'CAFE', count: 1 };
  const result = simulate('waitFor', query, 'count');
  expect<unknown>(result.reply).toEqual({
    window: windowId,
    complete: true,
    found: true,
    count: 1,
  });
  expect(JSON.stringify(result.calls)).not.toContain('CAFE');
  expect(simulate('waitFor', { ...query, count: 0 }).reply.found).toBe(true);
  expect(simulate('waitFor', { ...query, count: 0 }, 'incomplete').reply.reason).toBe(
    'incomplete_snapshot',
  );
  expect(parseDesktopCommand(command('waitFor', { ...query, count: -1 }))).toBeUndefined();
});
test('macOS plain type uses semantic stdin only on a rechecked empty field; focus never raises a window', () => {
  const field = (mode: string) =>
    simulate('find', { windowId, role: 'textfield' }, mode).reply.matches[0]!.proof;
  for (const mode of ['field', 'fieldChanged', 'fieldFull', 'fieldMismatch']) {
    const result = simulate('type', { windowId, proof: field(mode), text: 'ordinary text' }, mode);
    const writes = result.calls.filter(([op]) => op === 'set-value');
    expect(writes).toHaveLength(mode === 'field' || mode === 'fieldMismatch' ? 1 : 0);
    if (mode === 'field') {
      expect(writes[0]).toEqual(['set-value', '@new:e3', '--stdin']);
      expect<unknown>(result.reply).toMatchObject({
        action: 'type',
        mechanism: 'set-value',
        delivery: 'delivered_verified',
      });
    } else expect(result.reply.reason).toBeDefined();
    expect(JSON.stringify(result.calls)).not.toContain('ordinary text');
  }
  for (const mode of ['front', 'lostFront', 'field', 'switched']) {
    const result = simulate('focus', { windowId, proof: field(mode) }, mode);
    expect(result.calls.filter(([op]) => op === 'focus')).toHaveLength(mode === 'front' ? 1 : 0);
    expect(
      result.calls.some((argv) => argv.includes('--headed') || argv.includes('focus-window')),
    ).toBe(false);
    if (mode === 'front') expect(result.reply.delivery).toBe('delivered_verified');
  }
  for (const action of ['listNotifications', 'clear'])
    expect(parseDesktopCommand(command(action, {}))).toBeUndefined();
});
test('find state, action and position filters preserve total count and reject mixed selectors', () => {
  const query = { windowId, states: ['disabled=false'], actions: ['check'] };
  const all = simulate('find', query).reply;
  expect(all.totalMatches).toBe(2);
  expect(simulate('find', { ...query, first: true }).reply.matches[0]!.proof).toBe(
    all.matches[0]!.proof,
  );
  expect(simulate('find', { ...query, last: true }).reply.matches[0]!.proof).toBe(
    all.matches[1]!.proof,
  );
  expect(simulate('find', { ...query, nth: 1 }).reply.matches[0]!.proof).toBe(
    all.matches[1]!.proof,
  );
  expect<unknown>(simulate('find', { ...query, count: true }).reply).toEqual({
    matches: [],
    totalMatches: 2,
    truncated: false,
  });
  expect(parseDesktopCommand(command('find', { ...query, nth: 0, limit: 1 }))).toBeUndefined();
});
test('macOS scoped reads bind the surface and subtree and never return native identifiers or private attributes', () => {
  const query = { windowId, sourceSurface: 'sheet' };
  const branch = simulate('find', { ...query, role: 'group' }, 'branch');
  const rootProof = branch.reply.matches[0]!.proof;
  expect(rootProof).toHaveLength(64);
  expect(branch.calls.find((c) => c[0] === 'snapshot')).toContain('--surface');
  const sub = simulate('find', { ...query, rootProof, name: 'Status' }, 'branch');
  expect(sub.reply.totalMatches).toBe(1);
  expect(simulate('find', { ...query, name: 'Status' }, 'branch').reply.totalMatches).toBe(2);
  const view = simulate('inspect', { ...query, rootProof }, 'branch');
  expect(view.calls.filter((c) => c[0] === 'snapshot').at(-1)).toEqual([
    'snapshot',
    '--root',
    '@new:e3',
    '--compact',
    '--max-depth',
    '25',
  ]);
  expect<unknown>(view.reply).toMatchObject({ window: windowId, surface: 'sheet', complete: true });
  for (const mode of ['branchChanged', 'branchSwapped'])
    expect(simulate('inspect', { ...query, rootProof }, mode).reply.reason).toBe(
      'interface_changed',
    );
  expect(simulate('inspect', { windowId, rootProof }, 'branch').reply.reason).toBe(
    'interface_changed',
  );
  for (const surface of ['menu', 'menubar', 'dock', 'focused'])
    expect(
      parseDesktopCommand(command('inspect', { windowId, sourceSurface: surface })),
    ).toBeUndefined();
  const skeleton = simulate('inspect', { windowId, skeleton: true }, 'branch');
  expect(skeleton.calls.find((c) => c[0] === 'snapshot')).toContain('--skeleton');
  expect(skeleton.reply.truncated).toBe(true);
  expect(JSON.stringify(skeleton.reply)).toContain('"childrenCount":7');
  for (const attr of ['Delivery progress', 'Existing private text', '@new', 'native_id', 'proof'])
    expect(JSON.stringify(view.reply)).not.toContain(attr);
  const filters: Record<string, string | boolean>[] = [
    { text: 'PROGRESS' },
    { description: 'delivery progress', exact: true },
    { value: 'complete', exact: true },
    { nativeId: 'child' },
  ];
  for (const filter of filters) {
    const result = simulate('find', { ...query, ...filter }, 'branch').reply;
    expect(result.totalMatches).toBe(1);
    expect(JSON.stringify(result)).not.toContain('Delivery progress');
    expect(JSON.stringify(result)).not.toContain('child');
  }
  expect(simulate('find', { ...query, nativeId: 'chi' }, 'branch').reply.totalMatches).toBe(0);
  expect(simulate('find', { ...query, text: 'Existing' }, 'branch').reply.totalMatches).toBe(0);
  expect(simulate('find', { ...query, value: 'unpublished' }, 'branch').reply.totalMatches).toBe(0);
  const waiting = simulate('waitFor', { windowId, surface: 'sheet' }, 'sheets');
  expect<unknown>(waiting.reply).toEqual({
    found: true,
    surfaces: [{ id: 'w-42/sheet/0', type: 'sheet' }],
  });
});
test('macOS type waiting preflights semantic insertion without typing', () => {
  const proof = simulate('find', { windowId, role: 'textfield' }, 'field').reply.matches[0]!.proof;
  const wait = simulate(
    'waitFor',
    { windowId, proof, predicate: 'actionable', action: 'type' },
    'field',
  );
  expect(wait.reply.found).toBe(true);
  expect(wait.calls.find((c) => c[0] === 'wait')).toContain('set-value');
  expect(wait.calls.some((c) => c[0] === 'set-value' || c[0] === 'type')).toBe(false);
});
test('negative AX state filters exclude unrelated, mixed and unknown controls', () => {
  for (const [filter, name] of [
    ['checked=false', 'unchecked'],
    ['checked', 'checked'],
    ['expanded=false', 'collapsed'],
  ] as const) {
    const result = simulate('find', { windowId, states: [filter] }, 'states').reply;
    expect(result.totalMatches).toBe(1);
    expect<unknown>(result.matches[0]).toMatchObject({ name });
  }
});
async function runScript(
  mode:
    | 'reuse'
    | 'subtree'
    | 'unverified'
    | 'select'
    | 'truncated'
    | 'window'
    | 'focus'
    | 'cancelledWrite'
    | 'unknownWrite'
    | 'verifiedWrite',
) {
  const cancellation = new AbortController();
  const race = mode.endsWith('Write');
  let jobs = 0;
  let commandReply: unknown;
  const reviews: string[] = [];
  const context = {
    signal: cancellation.signal,
    sessionId: 's',
    executionId: 'tool',
    dispatchAuthorization: {
      snapshot: { namespace: 'builtin.permissions', version: '1', data: { mode: 'full' } },
    },
    operations: {
      ensure: async ({
        request,
      }: {
        request: { definitionId: string; input: { target: string; command: string } };
      }) => {
        if (request.definitionId === 'computer.action') {
          reviews.push(request.input.target);
          if (race) return { executionId: 'review', sessionId: 's', originStoreId: 'o' };
          throw Error('review_denied');
        }
        jobs++;
        if (mode === 'subtree') {
          const native = parseDesktopCommand(request.input.command);
          if (!native || !('ax' in native)) throw Error('invalid test request');
          commandReply = simulate(
            native.action,
            JSON.parse(request.input.command.split(' --ax ')[1]!),
            'branch',
          ).reply;
        }
        return { executionId: 'job', sessionId: 's', originStoreId: 'o' };
      },
      wait: async () => ({
        status: 'succeeded',
        parentExecutionId: 'tool',
        definitionId: 'computer.action',
        sessionId: 's',
        authorization: { dispatched: true },
      }),
      get: async () => ({
        kind: 'job',
        definitionId: 'shell.command',
        id: 'job',
        sessionId: 's',
        originStoreId: 'o',
        status:
          jobs === 3 && mode === 'unknownWrite'
            ? 'outcome_unknown'
            : jobs === 3 && mode === 'cancelledWrite'
              ? 'cancelled'
              : 'succeeded',
        authorization: { dispatched: true },
      }),
      readOutput: async () => {
        if (race && jobs === 3) cancellation.abort();
        return {
          highWaterSeq: '1',
          items: [
            {
              executionId: 'job',
              seq: '1',
              throughSeq: '1',
              stream: 'stdout',
              droppedBytes: '0',
              content: JSON.stringify(
                mode === 'subtree'
                  ? commandReply
                  : race && jobs === 3
                    ? mode === 'verifiedWrite'
                      ? {
                          action: 'moveWindow',
                          windowId,
                          delivery: 'delivered_verified',
                          minimized: false,
                          verificationScope: 'window_position',
                        }
                      : { attempted: mode === 'cancelledWrite', delivery: 'delivery_uncertain' }
                    : mode === 'window' || race
                      ? jobs === 1
                        ? simulate('snapshot', {}).reply
                        : { ready: true, windowId }
                      : jobs === 1
                        ? mode === 'focus'
                          ? simulate('find', { windowId, role: 'textfield' }, 'front').reply
                          : simulate('find', mode === 'truncated' ? { ...find, limit: 1 } : find)
                              .reply
                        : {
                            action: 'check',
                            delivery:
                              mode === 'unverified' ? 'delivered_unverified' : 'delivered_verified',
                            alreadyInState: false,
                          },
              ),
            },
          ],
        };
      },
    },
  } as unknown as ToolContext;
  let seen = '';
  const tool = createComputerTool(
    async () => ({
      execute: async ({ call }) => {
        if (mode === 'subtree') {
          const groups = (await call('find', { windowId, surface: 'sheet', role: 'group' })) as {
            matches: { ref: string }[];
          };
          const root = groups.matches[0]!.ref;
          const view = await call('snapshot', { windowId, root });
          seen = JSON.stringify({ groups, view });
          await call('snapshot', { windowId, root });
          return { value: null, output: '' };
        }
        if (mode === 'window' || race) {
          const view = (await call('snapshot', { windowId })) as { state: string };
          seen = JSON.stringify(view);
          await call('moveWindow', { windowId, state: view.state, x: -90, y: 10 });
          return { value: null, output: '' };
        }
        const row = (
          (await call('find', mode === 'focus' ? { windowId, role: 'textfield' } : find)) as {
            matches: { ref: string }[];
          }
        ).matches[0]!;
        seen = JSON.stringify(row);
        if (mode === 'focus') await call('focus', { ref: row.ref });
        else if (mode === 'select') await call('select', { ref: row.ref, value: '删除' });
        else {
          try {
            await call('check', { ref: row.ref });
          } catch {}
          if (mode === 'unverified') {
            try {
              await call('launch', {});
            } catch {}
          } else await call('check', { ref: row.ref });
        }
        return { value: null, output: '' };
      },
      close: async () => ({ confirmed: true }),
    }),
    { reviewComputer: mode === 'select' },
  );
  const result = await tool.execute({ app: 'App', code: 'test' }, context);
  return { result, jobs, reviews, seen };
}
test('a script uses a scoped sheet ref once, without receiving a native token or proof', async () => {
  const { seen, jobs, result } = await runScript('subtree');
  expect(jobs).toBe(2);
  expect(seen).toContain('"surface":"sheet"');
  expect(seen).toContain('"name":"Section"');
  expect(seen).not.toContain('proof');
  expect(seen).not.toContain('@old');
  expect(result.content).toContain('invalid_computer_reference');
});
test('an abort during window delivery cannot hide an attempted or unconfirmed operation', async () => {
  for (const mode of ['cancelledWrite', 'unknownWrite', 'verifiedWrite'] as const) {
    const { result, jobs, reviews } = await runScript(mode);
    expect(jobs).toBe(3);
    expect(reviews).toHaveLength(1);
    expect(result.outcome).toBe(mode === 'verifiedWrite' ? 'cancelled' : 'outcome_unknown');
    expect(result.content).toContain(
      mode === 'verifiedWrite' ? 'delivered_verified' : 'delivery_uncertain',
    );
  }
});
test('focus requires review even for a Search control in full mode and stops before native delivery', async () => {
  const { jobs, reviews, result } = await runScript('focus');
  expect(reviews).toEqual(['Search']);
  expect(jobs).toBe(1);
  expect(result.content).toContain('review_denied');
});
test('window writes always require explicit review even in full mode with ordinary review off', async () => {
  const { jobs, reviews, seen, result } = await runScript('window');
  expect(seen).not.toContain('windowProof');
  expect(jobs).toBe(2);
  expect(reviews).toEqual(['moveWindow -90,10 App']);
  expect(result.content).toContain('review_denied');
});
test('the computer script never receives a native ref or proof and cannot reuse a consumed reference', async () => {
  const { result, jobs, seen } = await runScript('reuse');
  expect(seen).toContain('"ref"');
  expect(seen).toContain('"check"');
  expect(seen).not.toContain('proof');
  expect(seen).not.toContain('@old');
  expect(jobs).toBe(2);
  expect(result.content).toContain('invalid_computer_reference');
});
test('an unverified macOS write stops the script even after catch and cannot be hidden by a successful return', async () => {
  const { result, jobs } = await runScript('unverified');
  expect(jobs).toBe(2);
  expect(result.outcome).toBe('outcome_unknown');
  expect(result.content).toContain('computer_native_delivered_unverified');
  expect(result.details).toMatchObject({ action: 'check', delivery: 'delivered_unverified' });
});
test('macOS select reviews the option alongside the control before native dispatch in full mode', async () => {
  const { result, jobs, reviews } = await runScript('select');
  expect(reviews).toEqual(['Apply 删除']);
  expect(jobs).toBe(1);
  expect(result.content).toContain('review_denied');
});
test('a truncated macOS find cannot supply a reference for another action in the script', async () => {
  const { result, jobs, seen } = await runScript('truncated');
  expect(seen).not.toContain('"ref"');
  expect(seen).toContain('"actions":[]');
  expect(jobs).toBe(1);
  expect(result.content).toContain('invalid_computer_reference');
});
