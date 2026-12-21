import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeBridge } from '../../src/native-bridge';
import { promptValue } from '../native-page-dom.fixture';
import { fixture, NativeDesktop } from './native-new-conversation-dom/fixture';

for (const utility of ['定时任务', '插件', '资料空间'] as const) {
  test(`returning from ${utility} resumes the actual new preparation, not a completed first send`, async () => {
    const f = fixture(true, true, 'accept_edits', {
      withoutSelection: true,
      workspaceIds: ['w', 'empty'],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      if (input.method === 'workspace.pick') {
        f.calls.push(input);
        return { kind: 'workspace.picked', workspaceId: 'empty' };
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('first A original task');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      await f.click('添加项目');
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
      await f.edit('next B original task');
      await f.click(utility);
      expect(f.input()).toBeNull();
      await f.click('新对话');
      expect(f.input()).not.toBeNull();
      expect(promptValue(f.input())).toBe('next B original task');
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
      await f.chooseModel();
      await f.click('发送首条消息');
      const sends = f.calls.filter((call) => call.method === 'conversation.send');
      expect(sends).toHaveLength(2);
      expect(sends[1]?.creation.workspaceId).toBe('empty');
      expect(sends[1]?.intent.content).toBe('next B original task');
      expect(sends[1]?.creation.sessionId).not.toBe(original.creation.sessionId);
      await f.resolve('accepted');
      expect(f.drafts.get(original.creation.sessionId) ?? '').toBe('');
    } finally {
      await f.close();
    }
  });
}

test('multiple utility pages preserve the exact genuinely suspended first-send owner', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('genuine first-send handoff');
    await f.chooseModel();
    await f.click('发送首条消息');
    await f.click('定时任务');
    await f.click('插件');
    await f.click('资料空间');
    const original = await f.resolve('accepted');
    await f.click('新对话');
    await f.until(() => !!f.input('当前会话私有草稿'));
    expect(f.selected()).toBe(original.creation.sessionId);
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('an explicit new project while a first owner is suspended revokes that old resume authority', async () => {
  const f = fixture();
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  bridge.request = async (input) => {
    if (input.method === 'workspace.pick') {
      f.calls.push(input);
      return { kind: 'workspace.picked', workspaceId: 'empty' };
    }
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('old submitted first task');
    await f.chooseModel();
    await f.click('发送首条消息');
    await f.click('定时任务');
    const original = await f.resolve('accepted');
    await f.click('添加项目');
    expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
    await f.edit('new target task');
    await f.click('定时任务');
    await f.click('新对话');
    expect(promptValue(f.input())).toBe('new target task');
    expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
    await f.chooseModel();
    await f.click('发送首条消息');
    const sends = f.calls.filter((call) => call.method === 'conversation.send');
    expect(sends).toHaveLength(2);
    expect(sends[1]?.creation.workspaceId).toBe('empty');
    expect(sends[1]?.creation.sessionId).not.toBe(original.creation.sessionId);
    expect(sends[1]?.intent.content).toBe('new target task');
    await f.resolve('accepted');
  } finally {
    await f.close();
  }
});
