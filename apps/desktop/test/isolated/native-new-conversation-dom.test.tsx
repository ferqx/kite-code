import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeBridge, NativeResult } from '../../src/native-bridge';
import { sharedProjectlessWorkspaceId } from '../../src/native-projectless';
import { captureQueuedPromptChange, promptValue } from '../native-page-dom.fixture';
import { registerAttachmentsTests } from './native-new-conversation-dom/attachments.cases';
import { registerFirstSendTests } from './native-new-conversation-dom/first-send.cases';
import { fixture, NativeDesktop } from './native-new-conversation-dom/fixture';
import { registerHandoffTests } from './native-new-conversation-dom/handoff.cases';
import { registerNavigationTests } from './native-new-conversation-dom/navigation.cases';
import { registerSettingsTests } from './native-new-conversation-dom/settings.cases';
import { registerWorkspaceTests } from './native-new-conversation-dom/workspace.cases';
import { registerWorktreeTests } from './native-new-conversation-dom/worktree.cases';

registerNavigationTests();
registerFirstSendTests();
registerSettingsTests();
registerWorkspaceTests();
registerHandoffTests();
registerWorktreeTests();
registerAttachmentsTests();

for (const hidden of [false, true]) {
  test(`Native quit waits for ${hidden ? 'hidden workspace persistence' : 'file preparation and Composer adoption'} before confirming its latest draft`, async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const saved = new Map<
      string,
      import('../../src/input-images-bridge').NativePendingAttachments
    >();
    let releaseFinish: (() => void) | undefined;
    let releaseWrite: (() => void) | undefined;
    let quit: Promise<void> | undefined;
    let done = false;
    bridge.fileReferences = (files) =>
      files.map((file) => ({ name: file.name, uri: `file:///chosen/${file.name}` }));
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.attachments.read')
        return structuredClone(
          saved.get(input.workspaceId!) ?? {
            kind: 'input.attachments',
            revision: 0,
            attachments: [],
          },
        );
      if (input.method === 'input.files.finish' && !hidden)
        await new Promise<void>((resolve) => {
          releaseFinish = resolve;
        });
      if (input.method === 'input.attachments.write') {
        const old = saved.get(input.workspaceId!) ?? {
          kind: 'input.attachments' as const,
          revision: 0,
          attachments: [],
        };
        expect(input.revision).toBe(old.revision);
        const next = {
          kind: 'input.attachments' as const,
          revision: old.revision + 1,
          attachments: input.attachments.map((item) => ({
            ...item,
            state: 'ready' as const,
            size: 8,
            mediaType: 'text/plain',
          })),
        };
        saved.set(input.workspaceId!, next);
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
        return structuredClone(next);
      }
      if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('initial preparation text');
      const queuedChange = captureQueuedPromptChange(f.input()!);
      await act(async () =>
        f.host.querySelector('[aria-label="添加附件"]')!.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await act(async () => f.host.querySelector<HTMLElement>('[aria-label="添加文件"]')!.click());
      const picker = f.host.querySelector<HTMLInputElement>('input[aria-label="选择文件"]')!;
      Object.defineProperty(picker, 'files', {
        value: [new f.dom.window.File(['complete'], 'chosen.txt', { type: 'text/plain' })],
      });
      await act(async () =>
        picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
      );
      await f.until(() => (hidden ? !!releaseWrite : !!releaseFinish));
      if (hidden) {
        await f.until(
          () => f.host.querySelector('.composer-attachment-name')?.textContent === 'chosen.txt',
        );
        await f.click('在 Ordinary directory 中新建对话');
        expect(f.host.querySelector('.composer-attachment-name') === null).toBe(true);
      }
      await act(async () => {
        quit = f.flushDrafts().then(() => {
          done = true;
        });
      });
      expect(done).toBe(false);
      await act(async () => queuedChange('latest queued preparation 雪🙂'));
      if (!hidden) {
        await act(async () => releaseFinish!());
        await f.until(() => !!releaseWrite);
        expect(done).toBe(false);
      }
      await act(async () => {
        releaseWrite!();
        await quit;
      });
      expect(done).toBe(true);
      expect(f.drafts.get('new-conversation')).toBe('latest queued preparation 雪🙂');
      expect(saved.get('w')?.attachments.map((item) => item.name)).toEqual(['chosen.txt']);
      expect(saved.get('empty')?.attachments ?? []).toEqual([]);
      await f.remount();
      await f.until(() => promptValue(f.input()) === 'latest queued preparation 雪🙂');
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'chosen.txt',
      );
      expect(f.calls.filter((input) => input.method === 'input.attachments.write')).toHaveLength(1);
      expect(
        f.calls.some((input) => input.method === 'submit' || input.method === 'conversation.send'),
      ).toBe(false);
    } finally {
      releaseFinish?.();
      releaseWrite?.();
      await quit?.catch(() => {});
      await f.close();
    }
  });
}

for (const preparation of [false, true])
  test(`draft feedback reports ${preparation ? 'preparation' : 'Session'} autosave failure once without inline errors, and resets only after durable recovery`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: preparation });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    const scope = preparation ? 'new-conversation' : 'a';
    const label = preparation ? '新对话草稿' : '当前会话私有草稿';
    let fail = true;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === scope && fail)
        throw Error('draft_storage_unavailable');
      return request(input);
    };
    const debounce = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 650));
      });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('unsaved first 雪🙂', label);
      await debounce();
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
      expect(f.host.querySelector('.composer-input-error')).toBeNull();
      expect(f.host.querySelector('.browser-note-context [role="alert"]')).toBeNull();
      await f.click('关闭提示');
      await f.edit('unsaved latest 雪🙂', label);
      await debounce();
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(promptValue(f.input(label))).toBe('unsaved latest 雪🙂');
      fail = false;
      await f.click(preparation ? 'Original A' : 'Other B');
      await f.click(preparation ? '新对话' : 'Original A');
      await f.until(() => !!f.input(label) && !(f.input(label) as HTMLTextAreaElement).readOnly);
      await act(async () => f.flushDrafts());
      expect(f.drafts.get(scope)).toBe('unsaved latest 雪🙂');
      fail = true;
      await f.edit('a new failure after recovery', label);
      await debounce();
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
      expect(f.host.querySelector('.composer-input-error')).toBeNull();
      expect(
        f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

test('draft feedback leaves quit failure to Main and restores future background notifications after cancellation', async () => {
  const f = fixture(true),
    bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let fail = true;
  bridge.request = async (input) => {
    if (input.method === 'draft.write' && fail) throw Error('draft_storage_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('quit must preserve this draft', '当前会话私有草稿');
    let rejected = false;
    await act(async () => {
      f.draftFlushState(true);
      try {
        await f.flushDrafts();
      } catch {
        rejected = true;
      }
      f.draftFlushState(false);
    });
    expect(rejected).toBe(true);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('quit must preserve this draft');
    expect((f.input('当前会话私有草稿') as HTMLTextAreaElement).readOnly).toBe(false);
    await f.edit('still editable after failed quit', '当前会话私有草稿');
    fail = false;
    await f.click('Other B');
    await f.click('Original A');
    await f.until(
      () => f.selected() === 'a' && !(f.input('当前会话私有草稿') as HTMLTextAreaElement)?.readOnly,
    );
    await act(async () => f.flushDrafts());
    expect(f.drafts.get('a')).toBe('still editable after failed quit');
    fail = true;
    await f.edit('later distinct failure', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
  } finally {
    await f.close();
  }
});

test('draft feedback retires a held autosave notice when quit starts, even after timeout cancellation and late failure', async () => {
  const f = fixture(true),
    bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let rejectA: (() => void) | undefined;
  bridge.request = async (input) => {
    if (input.method === 'draft.write' && input.sessionId === 'a')
      await new Promise<void>((_resolve, reject) => {
        rejectA = () => reject(Error('draft_storage_unavailable'));
      });
    if (input.method === 'draft.write' && input.sessionId === 'b')
      throw Error('draft_storage_unavailable');
    return request(input);
  };
  let quit: Promise<void> | undefined;
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('held A', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(rejectA).toBeDefined();
    await act(async () => {
      f.draftFlushState(true);
      quit = f.flushDrafts().catch(() => {});
    });
    await act(async () => f.draftFlushState(false));
    await act(async () => {
      rejectA!();
      await quit;
    });
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    await f.click('Other B');
    await f.until(
      () => f.selected() === 'b' && !(f.input('当前会话私有草稿') as HTMLTextAreaElement)?.readOnly,
    );
    await f.edit('new B failure must not be muted', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
  } finally {
    rejectA?.();
    await quit;
    await f.close();
  }
});

for (const leave of [false, true])
  test(`draft feedback for a delayed first-send local save rejection ${leave ? 'cannot retarget a later page' : 'does not block or repeat delivery'}`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let rejectSave: (() => void) | undefined;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === 'new-conversation')
        await new Promise<void>((_resolve, reject) => {
          rejectSave = () => reject(Error('draft_storage_unavailable'));
        });
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('first send remains unsent 雪🙂');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.until(() => !!rejectSave);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      if (leave) await f.click('Original A');
      await act(async () => {
        rejectSave!();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(f.host.querySelector('.composer-input-error')).toBeNull();
      const sends = f.calls.filter((c) => c.method === 'conversation.send');
      expect(sends).toHaveLength(1);
      expect(sends[0]!.intent.content).toBe('first send remains unsent 雪🙂');
      expect(
        f.calls.filter((c) => c.method === 'submit' || c.method === 'conversation.lookup'),
      ).toHaveLength(0);
    } finally {
      rejectSave?.();
      await f.close();
    }
  });

test('default preparation waits for its current Main observation without starting either reader or a write', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true, workspaceIds: [] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let offline = true;
  let prematureReads = 0;
  f.drafts.set('new-conversation', 'saved while closed');
  bridge.request = async (input) => {
    if (input.method === 'attach' || input.method === 'state') {
      const value = await request(input);
      if (value && 'generation' in value) return { ...value, backgroundUnavailable: offline };
      return value;
    }
    if (
      offline &&
      (input.method === 'conversation.models.read' ||
        (input.method === 'draft.read' && input.sessionId === 'new-conversation'))
    ) {
      prematureReads++;
      throw Error('native_generation_changed');
    }
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect((f.input() as HTMLTextAreaElement | null)?.readOnly).toBe(true);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(
      f.calls.filter((call) => ['draft.read', 'conversation.models.read'].includes(call.method)),
    ).toHaveLength(0);
    expect(prematureReads).toBe(0);
    offline = false;
    await f.refreshFacts();
    await f.until(
      () =>
        promptValue(f.input()) === 'saved while closed' &&
        (f.input() as HTMLTextAreaElement | null)?.readOnly === false,
    );
    expect(f.calls.filter((call) => call.method === 'conversation.models.read')).toHaveLength(1);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(
      f.calls.filter((call) =>
        ['conversation.send', 'submit', 'draft.write'].includes(call.method),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

for (const outcome of ['recovers', 'scope stays unavailable', 'other read failure'] as const)
  test(`startup attachment read stays quiet (${outcome}) without moving or clearing the draft`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const reads: {
      resolve: (result: NativeResult) => void;
      reject: (cause: Error) => void;
    }[] = [];
    let directoryUnavailable = true;
    f.drafts.set('new-conversation', 'saved draft');
    f.dom.window.localStorage.setItem(
      'kite.desktop.recommended-model.store',
      '{"modelId":"model"}',
    );
    bridge.request = async (input) => {
      if (input.method === 'input.attachments.read') {
        expect(input.sessionId).toBe('new-conversation');
        if (input.workspaceId === 'empty')
          return { kind: 'input.attachments', revision: 0, attachments: [] };
        expect(input.workspaceId).toBe('w');
        return new Promise<NativeResult>((resolve, reject) => reads.push({ resolve, reject }));
      }
      const result = await request(input);
      return result && 'generation' in result
        ? {
            ...result,
            pendingAttachmentDrafts: true,
            backgroundUnavailable: directoryUnavailable,
            callerSubmissions: [],
          }
        : result;
    };
    const flashes: string[] = [];
    const observer = new f.dom.window.MutationObserver(() => {
      const feedback = f.host.querySelector(
        '.composer-input-error,.native-toast-card',
      )?.textContent;
      if (feedback) flashes.push(feedback);
    });
    observer.observe(f.host.body, { childList: true, subtree: true, characterData: true });
    const toast = () => f.host.querySelector('.native-toast-card');
    const send = () => f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')!;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(() => !!f.host.querySelector('[aria-label="项目"]'));
      expect(reads).toHaveLength(0);
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();
      directoryUnavailable = false;
      await f.refreshFacts();
      await f.until(() => !!f.host.querySelector('[data-model-trigger]'));
      expect(send().disabled).toBeTrue();
      await f.chooseModel();
      // Finish focus restoration from the model menu before testing draft read retries.
      await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
      await f.until(
        () =>
          reads.length === 1 &&
          promptValue(f.input()) === 'saved draft' &&
          !!f.host.querySelector('[data-model-trigger][aria-label^="模型：Model"]'),
      );
      const editor = f.input()!;
      await act(async () => editor.focus());
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();

      const retryable = outcome !== 'other read failure';
      await act(async () =>
        reads[0]!.reject(
          Error(retryable ? 'attachment_scope_unavailable' : 'attachment_storage_unavailable'),
        ),
      );
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();
      if (retryable) await f.until(() => reads.length === 2);
      expect(f.host.activeElement === editor).toBe(true);
      expect(send().disabled).toBe(true);
      expect(toast()).toBeNull();

      if (outcome !== 'recovers') {
        if (retryable)
          await act(async () => reads[1]!.reject(Error('attachment_scope_unavailable')));
        expect(toast()).toBeNull();
        expect(send().disabled).toBe(true);
        const failedReads = retryable ? 2 : 1;
        for (const unavailable of [false, true, false]) {
          directoryUnavailable = unavailable;
          await f.refreshFacts();
          expect(reads).toHaveLength(failedReads);
          expect(toast()).toBeNull();
          expect(send().disabled).toBe(true);
        }
        if (outcome === 'scope stays unavailable') {
          await f.click('在 Ordinary directory 中新建对话');
          expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe(
            'Ordinary directory',
          );
          expect(reads).toHaveLength(failedReads);
          await f.click('在 Workspace 中新建对话');
        } else await f.click('新对话');
        await f.until(() => reads.length === failedReads + 1);
        // The user explicitly opened a different preparation.
        expect(f.host.querySelector('[data-model-trigger]')?.textContent).toBe('选择模型');
        await f.chooseModel();
        expect(toast()).toBeNull();
        expect(send().disabled).toBe(true);
      }

      await act(async () =>
        reads.at(-1)!.resolve({
          kind: 'input.attachments',
          revision: 1,
          attachments: [
            {
              kind: 'reference',
              id: 'saved-file',
              name: 'saved.txt',
              uri: 'file:///saved.txt',
              state: 'ready',
            },
          ],
        }),
      );
      await f.until(() => !send().disabled);
      expect(f.input() === editor).toBe(true);
      expect(promptValue(f.input())).toBe('saved draft');
      expect(f.host.querySelector('.composer-attachments')?.textContent).toContain('saved.txt');
      expect(toast()).toBeNull();
      expect(flashes).toEqual([]);
      expect(
        f.calls.filter((call) =>
          ['conversation.send', 'submit', 'draft.write', 'input.attachments.write'].includes(
            call.method,
          ),
        ),
      ).toHaveLength(0);
    } finally {
      observer.disconnect();
      await f.close();
    }
  });

test('a temporary preparation association miss waits and keeps the cold draft even with no project', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true, workspaceIds: [] });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  let attempts = 0;
  f.drafts.set('new-conversation', 'keep saved text');
  bridge.request = async (input) => {
    if (input.method === 'draft.read' && input.sessionId === 'new-conversation' && ++attempts === 1)
      throw Error('draft_association_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(attempts).toBe(1);
    expect((f.input() as HTMLTextAreaElement | null)?.readOnly).toBe(true);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    await f.until(
      () =>
        promptValue(f.input()) === 'keep saved text' &&
        (f.input() as HTMLTextAreaElement | null)?.readOnly === false,
    );
    expect(attempts).toBe(2);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(f.drafts.get('new-conversation')).toBe('keep saved text');
    expect(
      f.calls.filter((call) =>
        ['conversation.send', 'submit', 'draft.write'].includes(call.method),
      ),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

for (const replaceGeneration of [false, true])
  test(`dirty preparation retains both copies across ${replaceGeneration ? 'replacement generation' : 'observation recovery'} instead of rebasing onto a competing save`, async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let offline = false;
    f.drafts.set('new-conversation', 'original at r1');
    const outsideWrite = (revision: number, content: string) =>
      request({
        method: 'draft.write',
        generation: 1,
        sessionId: 'new-conversation',
        revision,
        content,
      });
    let ownWrites = 0;
    bridge.request = async (input) => {
      if (input.method === 'draft.write') ownWrites++;
      const reply = await request(input);
      if ((input.method === 'attach' || input.method === 'state') && reply && 'generation' in reply)
        return { ...reply, backgroundUnavailable: offline };
      return reply;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.chooseModel();
      await f.edit('my pending edit');
      offline = true;
      await f.refreshFacts();
      expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
      await outsideWrite(1, 'different saved revision');
      offline = false;
      if (replaceGeneration) await f.reconnect();
      else await f.refreshFacts();
      const conflict = () =>
        f.host.querySelector('.native-toast-card')?.textContent?.includes('未覆盖任何内容');
      await f.until(() => !!conflict());
      expect(promptValue(f.input())).toBe('my pending edit');
      expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
      await f.click('发送首条消息');
      await expect(f.flushDrafts()).rejects.toThrow();
      await f.click('新对话');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 550));
      });
      expect(ownWrites).toBe(0);
      expect(f.drafts.get('new-conversation')).toBe('different saved revision');
      expect(promptValue(f.input())).toBe('my pending edit');
      expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
      expect(
        f.calls.filter((call) => ['conversation.send', 'submit'].includes(call.method)),
      ).toHaveLength(0);
      // A matching, confirmed durable copy (e.g. a lost save ACK) safely resolves
      // the conflict. Re-opening the *same* new page must retry the actual read.
      await outsideWrite(2, 'my pending edit');
      await f.click('新对话');
      await f.until(() => !(f.input() as HTMLTextAreaElement).readOnly);
      expect(promptValue(f.input())).toBe('my pending edit');
      await act(async () => f.flushDrafts());
      expect(ownWrites).toBe(0);
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
    } finally {
      await f.close();
    }
  });

test('draft feedback reports preparation read failure as a Toast without an inline placeholder and clears after confirmed recovery', async () => {
  const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
  const bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  let fail = true;
  bridge.request = async (input) => {
    if (input.method === 'draft.read' && input.sessionId === 'new-conversation' && fail)
      throw Error('draft_storage_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认读取');
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    expect((f.input() as HTMLTextAreaElement).readOnly).toBe(true);
    fail = false;
    await f.click('新对话');
    await f.until(() => !!f.input() && !(f.input() as HTMLTextAreaElement).readOnly);
    expect(f.host.querySelector('.native-toast-card')).toBeNull();
    expect(
      f.calls.filter((call) => ['conversation.send', 'submit'].includes(call.method)),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('draft feedback preserves existing annotation validation recovery after a confirmed save', async () => {
  const { BrowserAnnotationDrafts } = await import('../../src/browser-annotation-drafts');
  const capture = BrowserAnnotationDrafts.prototype.capture;
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('validation does not remove this text', '当前会话私有草稿');
    BrowserAnnotationDrafts.prototype.capture = () => {
      throw Error('browser_notes_not_ready');
    };
    await f.click('发送明确的新轮次');
    expect(f.host.querySelector('.composer-input-error')?.textContent).toContain(
      '注释快照尚未就绪',
    );
    const warning = f.host.querySelector('.composer-input-error');
    const draft = f.input('当前会话私有草稿');
    for (const [locale, text] of [
      ['en-US', 'Annotation snapshot not ready'],
      ['zh-CN', '注释快照尚未就绪'],
    ] as const) {
      await act(() => {
        Object.defineProperty(f.dom.window.navigator, 'language', {
          configurable: true,
          value: locale,
        });
        f.dom.window.dispatchEvent(new f.dom.window.Event('languagechange'));
      });
      expect(f.host.querySelector('.composer-input-error')).toBe(warning);
      expect(warning?.textContent).toContain(text);
      expect(promptValue(draft)).toBe('validation does not remove this text');
    }
    expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
    BrowserAnnotationDrafts.prototype.capture = capture;
    await act(async () => f.flushDrafts());
    expect(f.host.querySelector('.composer-input-error')).toBeNull();
    expect(promptValue(f.input('当前会话私有草稿'))).toBe('validation does not remove this text');
    expect(f.drafts.get('a')).toBe('validation does not remove this text');
  } finally {
    BrowserAnnotationDrafts.prototype.capture = capture;
    await f.close();
  }
});

test('an earlier autosave error never blocks or duplicates an explicit send', async () => {
  const f = fixture(true),
    bridge = f.dom.window.kiteNative! as NativeBridge,
    request = bridge.request;
  bridge.request = async (input) => {
    if (input.method === 'draft.write') throw Error('draft_storage_unavailable');
    return request(input);
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.edit('unsaved text remains', '当前会话私有草稿');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('草稿尚未确认保存');
    await f.click('发送明确的新轮次');
    await f.until(() => f.calls.some((c) => c.method === 'submit'));
    expect(f.host.body.textContent).not.toContain('消息没有发送');
    const sends = f.calls.filter((c) => c.method === 'submit');
    expect(sends).toHaveLength(1);
    expect(sends[0]!.intent.content).toBe('unsaved text remains');
  } finally {
    await f.close();
  }
});

test('projectless selection preserves the draft, retries its original first conversation and opens the ungrouped history', async () => {
  const f = fixture(true, true, 'accept_edits', { projectless: true });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('在 Workspace 中新建对话');
    await f.edit('独立工作目录里的首条消息');
    await f.chooseModel();
    await f.until(
      () =>
        f.host.activeElement === f.input() ||
        f.host.activeElement?.getAttribute('data-model-trigger') === 'true',
    );
    const project = () => f.host.querySelector('button[aria-label="项目"]');
    const paths = (icon?: Element | null) =>
      Array.from(icon?.querySelectorAll('path') ?? [], (path) => path.getAttribute('d'));
    const leading = () => paths(project()?.querySelector('.pill-select-leading svg'));
    const folder = leading();
    expect(folder.length).toBeGreaterThan(0);
    await f.click('项目');
    const option = [...f.host.querySelectorAll('.project-search-option')].find(
      (item) => item.textContent === '不关联项目',
    );
    const computer = paths(option?.querySelector('svg'));
    expect(computer.length).toBeGreaterThan(0);
    expect(computer).not.toEqual(folder);
    await f.click('不关联项目');
    expect(project()?.textContent).toBe('不关联项目');
    expect(leading()).toEqual(computer);
    expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
    expect(promptValue(f.input())).toBe('独立工作目录里的首条消息');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);

    const pendingRow = () => f.host.querySelector('.session-row[aria-current="page"]:disabled');
    await f.click('发送首条消息');
    expect(pendingRow()?.getAttribute('aria-label')).toBe('独立工作目录里的首条');
    const failed = await f.resolve('failed', false, 'projectless_workspace_unavailable');
    expect(pendingRow() === null).toBe(true);
    expect(failed.creation.workspaceId).toBe(sharedProjectlessWorkspaceId);
    expect(promptValue(f.input())).toBe('独立工作目录里的首条消息');
    await f.click('发送首条消息');
    const pending = pendingRow();
    expect(pending).not.toBeNull();
    const accepted = await f.resolve('accepted');
    expect(accepted.creation).toEqual(failed.creation);
    expect(accepted.intent.commandId).not.toBe(failed.intent.commandId);
    await f.until(() => f.selected() === accepted.creation.sessionId);
    const sessionRows = '[aria-label="不关联项目的会话"] .session-row';
    await f.until(() => !!f.host.querySelector(sessionRows));
    expect(f.host.querySelectorAll(`${sessionRows}.selected`).length).toBe(1);
    const group = f.host.querySelector('[data-workspace-id="projectless"]')!;
    const projects = f.host.querySelector('.sidebar-project-list')!.closest('section')!;
    expect(group.parentElement).toBe(projects.parentElement);
    const toggle = group.querySelector<HTMLButtonElement>('.session-section-toggle')!;
    const projectToggle = projects.querySelector<HTMLButtonElement>('.session-section-toggle')!;
    expect(toggle.textContent).toBe('不关联项目');
    expect(group.querySelector('.space-new-session')).not.toBeNull();
    expect(group.querySelector('.space-more')).toBeNull();
    const row = group.querySelector('.session-row')!;
    expect(row === pending).toBe(true);
    await act(async () => projectToggle.click());
    expect(projectToggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(row.closest('[inert]')).toBeNull();
    await act(async () => toggle.click());
    await act(async () => projectToggle.click());
    expect(projectToggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggle.click());
    expect(group.querySelector('.session-row')).toBe(row);
    expect(f.host.body.textContent).toContain('独立工作目录里的首条消息');

    await f.reconnect();
    await f.until(
      () => f.selected() === accepted.creation.sessionId && !!f.host.querySelector(sessionRows),
    );
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('an empty desktop project list makes projectless preparation the default', async () => {
  const f = fixture(false, true, 'accept_edits', {
    projectless: true,
    workspaceIds: [],
    withoutSelection: true,
  });
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(f.host.querySelector('button[aria-label="项目"]')?.textContent).toBe('不关联项目');
    expect(f.host.querySelector('.new-conversation-welcome h1')?.textContent).toBe(
      '今天想完成什么？',
    );
    await f.edit('空项目列表也能直接发消息');
    await f.chooseModel();
    expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
      false,
    );
    expect(
      f.calls.some(
        (call) => call.method === 'conversation.branch' || call.method === 'conversation.send',
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});
