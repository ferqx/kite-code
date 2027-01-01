import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { ToolContext } from '../../../src/extensions';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import {
  createWindowsComputerTool,
  invokesWindowsDesktop,
  windowsComputerCapability,
  windowsTarget,
  windowsView,
} from '../../../src/tools/windows-computer';

test('Windows control uses only fresh controls on the selected window', () => {
  const button = { name: 'Test', role: 'button', available_actions: ['Click'], ref_id: '@s12:e1' };
  const field = {
    name: 'Input',
    role: 'textbox',
    available_actions: ['SetValue'],
    ref_id: '@s12:e2',
  };
  const snapshot = {
    window: { id: '1' },
    complete: true,
    tree: {
      children: [
        button,
        field,
        { ...button, name: 'Close' },
        { ...field, ref_id: '@s12:e3', value: 'existing' },
        { ...field, states: ['protected'], value: 'private' },
      ],
    },
  };
  const view = windowsView(snapshot, '1');
  expect(view.controls).toHaveLength(3);
  expect(view.controls[2]!.actions).toEqual([]);
  expect(JSON.stringify(view)).not.toContain('@s12:');
  const buttonRef = view.controls[0]!.ref;
  const fieldRef = view.controls[1]!.ref;
  expect(() => windowsTarget(view, 'click', { ref: button.ref_id })).toThrow();
  expect(view.text).not.toContain('private');
  const guarded = { ref: buttonRef, windowId: view.window, state: view.state };
  expect(windowsTarget(view, 'click', guarded).name).toBe('Test');
  for (const invalid of [
    { ...guarded, state: 'old' },
    { ...guarded, windowId: 'another' },
    { ref: buttonRef, windowId: view.window },
    { ...guarded, name: 'Test' },
  ])
    expect(() => windowsTarget(view, 'click', invalid)).toThrow();
  expect(windowsTarget(view, 'click', { ref: buttonRef }).name).toBe('Test');
  expect(
    windowsTarget(view, 'setValue', {
      windowId: '1',
      state: view.state,
      name: 'Input',
      text: 'a\nb',
    }).ref,
  ).toBe(fieldRef);
  expect(() => windowsView(snapshot, '2')).toThrow();
  expect(() => windowsTarget(undefined, 'click', { ref: buttonRef })).toThrow();
  expect(() => windowsTarget(view, 'click', { ref: buttonRef, app: 'other' })).toThrow();
  expect(() => windowsTarget(view, 'click', { ref: '@x:e1' })).toThrow();
  expect(() =>
    windowsTarget(view, 'click', { windowId: '1', state: 'old', name: 'Test' }),
  ).toThrow();
  expect(() => windowsTarget(view, 'setValue', { ref: buttonRef, text: 'no' })).toThrow();
});

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows program runs directly and fails closed on digest mismatch, cancellation or unverified cleanup',
  async () => {
    const path = Bun.resolveSync(
      'agent-desktop/bin/agent-desktop-win32-x64.exe',
      join(import.meta.dir, '../../../../../apps/service'),
    );
    const digest = launchIdentity(path, true).digest!;
    const input = { app: 'bun', code: 'await computer.status()' };
    const cap = windowsComputerCapability(input, digest);
    if (!cap.guiTarget) throw Error('fixture_target_unavailable');
    const grant = {
      contractId: 'builtin.gui.session',
      scope: { tool: 'computer.execute', ...cap.guiTarget },
    };
    async function run(
      hash: string,
      confirmed = true,
      aborted = false,
      method = 'status',
      acceptedGrant: typeof grant | null = grant,
    ) {
      const controller = new AbortController();
      if (aborted) controller.abort();
      const tool = createWindowsComputerTool(
        async () => ({
          execute: async ({ call }) => ({ value: await call(method, {}), output: '' }),
          close: async () => ({ confirmed }),
        }),
        {},
        path,
        hash,
      );
      return tool.execute(input, {
        signal: controller.signal,
        executionId: 'fixture',
        dispatchAuthorization: { revision: 'test', acceptedGrant },
      } as ToolContext);
    }
    expect((await run(digest, true, false, 'status', null)).outcome).toBe('failed');
    expect(
      (
        await run(digest, true, false, 'status', {
          ...grant,
          scope: { ...grant.scope, identity: '0'.repeat(64) },
        })
      ).outcome,
    ).toBe('failed');
    expect((await run('different')).outcome).toBe('failed');
    expect((await run(digest, true, true)).outcome).toBe('cancelled');
    expect((await run(digest, false)).outcome).toBe('outcome_unknown');
    const result = await run(digest);
    expect(result.outcome).toBe('succeeded');
    expect(result.content).toContain('accessibility');
    for (const method of ['version', 'permissions', 'listWindows', 'listApps']) {
      const query = await run(digest, true, false, method);
      expect(query.outcome).toBe('succeeded');
      expect(query.content).not.toContain('state_root');
      if (method === 'listApps')
        expect(JSON.parse(query.content).value).toEqual({ apps: [], complete: true });
    }
    const absent = await run(digest, true, false, 'snapshot');
    expect(absent.outcome).toBe('succeeded');
    expect(absent.content).toContain('windows');
    expect((await run(digest, true, false, 'click')).outcome).toBe('failed');
  },
);

test('Windows blocks helper invocation without blocking searches for its name', () => {
  for (const cmd of [
    'agent-desktop status',
    '& "C:\\Program Files\\agent-desktop.exe" status',
    'echo ok; ./agent-desktop.exe snapshot',
    'Start-Process agent-desktop.exe',
  ])
    expect(invokesWindowsDesktop(cmd)).toBe(true);
  for (const cmd of [
    'rg agent-desktop package.json',
    'git log --grep=agent-desktop',
    'cat agent-desktop.test.ts',
  ])
    expect(invokesWindowsDesktop(cmd)).toBe(false);
});

test('only a collapsed menu button with expand support is a disclosure candidate', () => {
  const node = {
    name: 'Details',
    role: 'menubutton',
    states: ['collapsed'],
    available_actions: ['Expand', 'Click'],
    ref_id: '@s:e1',
  };
  const snapshot = {
    window: { id: 'w-1' },
    complete: true,
    tree: {
      children: [
        node,
        { ...node, role: 'button', ref_id: '@s:e2' },
        { ...node, states: ['expanded'], ref_id: '@s:e3' },
      ],
    },
  };
  expect(windowsView(snapshot, 'w-1').controls.map((c) => c.expanded)).toEqual([
    false,
    undefined,
    true,
  ]);
  expect(invokesWindowsDesktop('& "C:\\Tools\\kite-disclosure.exe"')).toBe(true);
});
