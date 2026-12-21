import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeBridge } from '../../src/native-bridge';
import { promptValue } from '../native-page-dom.fixture';
import { fixture, NativeDesktop } from './native-new-conversation-dom/fixture';

for (const entry of [
  'add',
  'add-with-old-draft',
  'new-same',
  'new-other',
  'pending-add',
] as const) {
  test(`first-send handoff cannot write next preparation into the previous session: ${entry}`, async () => {
    const f = fixture(true, true, 'accept_edits', {
      withoutSelection: true,
      workspaceIds: entry === 'new-other' ? ['w', 'empty'] : ['w'],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      if (input.method === 'workspace.pick') {
        f.calls.push(input);
        f.setWorkspaceOrder(['w', 'empty']);
        return { kind: 'workspace.picked', workspaceId: 'empty' };
      }
      return request(input);
    };
    const old = entry === 'add-with-old-draft' ? 'existing A follow-up draft' : '';
    const destination = entry === 'new-same' ? 'w' : 'empty';
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('first A original task');
      await f.chooseModel();
      await f.click('发送首条消息');
      if (entry === 'pending-add') {
        await f.click('添加项目');
        expect(f.calls.filter((call) => call.method === 'workspace.pick')).toHaveLength(0);
      }
      const original = await f.resolve('accepted');
      const oldSession = original.creation.sessionId;
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      if (old) {
        await f.edit(old, '当前会话私有草稿');
        await act(async () => f.flushDrafts());
      }
      expect(f.drafts.get(oldSession) ?? '').toBe(old);
      if (entry === 'new-same' || entry === 'new-other') {
        await f.click(
          entry === 'new-same' ? '在 Workspace 中新建对话' : '在 Ordinary directory 中新建对话',
        );
      } else {
        await f.click('添加项目');
      }
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe(
        destination === 'w' ? 'Workspace' : 'Ordinary directory',
      );
      expect(f.input()).not.toBeNull();
      const task = 'next B original task';
      await f.edit(task);
      await act(async () => f.flushDrafts());
      expect(promptValue(f.input())).toBe(task);
      expect(f.drafts.get(oldSession) ?? '').toBe(old);
      expect(
        f.calls.some(
          (call) =>
            call.method === 'draft.write' && call.sessionId === oldSession && call.content === task,
        ),
      ).toBe(false);
      await f.chooseModel();
      await f.click('发送首条消息');
      const sends = f.calls.filter((call) => call.method === 'conversation.send');
      expect(sends).toHaveLength(2);
      expect(sends[1]?.creation.workspaceId).toBe(destination);
      expect(sends[1]?.creation.sessionId).not.toBe(oldSession);
      expect(sends[1]?.intent.content).toBe(task);
      await f.resolve('accepted');
      expect(f.drafts.get(oldSession) ?? '').toBe(old);
    } finally {
      await f.close();
    }
  });
}
