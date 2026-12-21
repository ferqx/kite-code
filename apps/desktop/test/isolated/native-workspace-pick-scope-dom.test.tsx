import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeBridge } from '../../src/native-bridge';
import { promptValue } from '../native-page-dom.fixture';
import { fixture, NativeDesktop } from './native-new-conversation-dom/fixture';

for (const firstRead of ['stale', 'failed', 'twice-failed'] as const) {
  test(`registered project owns the first send after ${firstRead} directory observation`, async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true, workspaceIds: ['w'] });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let pending = 0;
    let staleReads = 0;
    bridge.request = async (input) => {
      if (input.method === 'workspace.pick') {
        f.calls.push(input);
        pending = firstRead === 'twice-failed' ? 2 : 1;
        return { kind: 'workspace.picked', workspaceId: 'empty' };
      }
      if (input.method === 'directory' && pending) {
        pending--;
        staleReads++;
        const before = await request(input);
        if (!pending) f.setWorkspaceOrder(['w', 'empty']);
        if (firstRead !== 'stale') throw Error('network_outcome_unknown');
        return before;
      }
      return request(input);
    };
    const project = () => f.host.querySelector('[aria-label="项目"]')?.textContent;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      expect(project()).toBe('Workspace');
      await f.edit('keep existing draft');
      await f.click('添加项目');
      await f.until(
        () => !!f.host.querySelector('[aria-label="在 Ordinary directory 中新建对话"]'),
      );
      expect(staleReads).toBe(firstRead === 'twice-failed' ? 2 : 1);
      expect(project()).toBe('Ordinary directory');
      expect(promptValue(f.input())).toBe('keep existing draft');
      await f.refreshWhileSelecting();
      await f.until(
        () => f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled === false,
      );
      await f.chooseModel();
      await f.click('发送首条消息');
      const send = f.calls.find((call) => call.method === 'conversation.send');
      expect(send?.creation.workspaceId).toBe('empty');
      expect(send?.intent.content).toBe('keep existing draft');
      await f.resolve('accepted');
      expect(f.calls.filter((call) => call.method === 'workspace.pick')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });
}

for (const held of ['pick', 'directory'] as const) {
  test(`explicit project navigation supersedes a late ${held} response`, async () => {
    const f = fixture(false, true, 'accept_edits', {
      withoutSelection: true,
      workspaceIds: ['w', 'empty'],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const release = Promise.withResolvers<void>();
    let waiting = false;
    let afterPick = false;
    bridge.request = async (input) => {
      if (input.method === 'workspace.pick') {
        f.calls.push(input);
        if (held === 'pick') {
          waiting = true;
          await release.promise;
        }
        afterPick = true;
        return { kind: 'workspace.picked', workspaceId: 'empty' };
      }
      if (input.method === 'directory' && afterPick && held === 'directory' && !waiting) {
        waiting = true;
        await release.promise;
      }
      return request(input);
    };
    const project = () => f.host.querySelector('[aria-label="项目"]')?.textContent;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('original draft');
      await f.click('添加项目');
      await f.until(() => waiting);
      await f.click('添加项目');
      expect(f.calls.filter((call) => call.method === 'workspace.pick')).toHaveLength(1);
      // Existing session navigation stays available while registration is pending.
      await f.click('Other B');
      await f.until(() => f.selected() === 'b');
      await act(async () => release.resolve());
      expect(f.selected()).toBe('b');
      expect(f.input()).toBeNull();
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
      // Explicitly reopen A after the registration finishes; its draft is intact.
      await f.until(
        () =>
          f.host.querySelector<HTMLButtonElement>('[aria-label="在 Workspace 中新建对话"]')
            ?.disabled === false,
      );
      await f.click('在 Workspace 中新建对话');
      expect(project()).toBe('Workspace');
      expect(promptValue(f.input())).toBe('original draft');
      await f.refreshWhileSelecting();
      await f.until(
        () => f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled === false,
      );
      await f.chooseModel();
      await f.click('发送首条消息');
      const send = f.calls.find((call) => call.method === 'conversation.send');
      expect(send?.creation.workspaceId).toBe('w');
      await f.resolve('accepted');
    } finally {
      release.resolve();
      await f.close();
    }
  });
}

test('a picked but not yet observed project never permits sending to the previous draft target', async () => {
  const f = fixture(false, true, 'accept_edits', { withoutSelection: true, workspaceIds: ['w'] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let picked = false;
  let reads = 0;
  bridge.request = async (input) => {
    if (input.method === 'workspace.pick') {
      f.calls.push(input);
      picked = true;
      return { kind: 'workspace.picked', workspaceId: 'empty' };
    }
    if (input.method === 'directory' && picked) reads++;
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('preserved work');
    await f.chooseModel();
    await f.click('添加项目');
    await f.until(() => reads >= 2);
    expect(f.host.querySelector('[aria-label="项目"]')?.textContent).not.toBe('Workspace');
    expect(promptValue(f.input())).toBe('preserved work');
    const send = f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')!;
    expect(send.disabled).toBe(true);
    await act(async () => send.click());
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
    f.setWorkspaceOrder(['w', 'empty']);
    await f.refreshWhileSelecting();
    await f.until(
      () => f.host.querySelector('[aria-label="项目"]')?.textContent === 'Ordinary directory',
    );
    await f.until(
      () => f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled === false,
    );
    await f.chooseModel();
    await f.click('发送首条消息');
    const admitted = f.calls.find((call) => call.method === 'conversation.send');
    expect(admitted?.creation.workspaceId).toBe('empty');
    expect(admitted?.intent.content).toBe('preserved work');
    await f.resolve('accepted');
  } finally {
    await f.close();
  }
});
