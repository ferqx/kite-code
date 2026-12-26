import { expect, test } from 'bun:test';
import type { Run } from '@kite-ai/client';
import { act } from 'react';
import type { NativePendingAttachments } from '../../../src/input-images-bridge';
import type { NativeBridge, NativeCallerMetadata, NativeRequest } from '../../../src/native-bridge';
import type { NativeModelPreferenceBridge } from '../../../src/native-model-preference-bridge';
import { promptValue } from '../../native-page-dom.fixture';
import { chatRunConfiguration, fixture, joinPromptReferences, NativeDesktop } from './fixture';

export function registerAttachmentsTests() {
  test('Native restores an animated image as a labeled first-frame derivative without rewriting its saved source', async () => {
    const f = fixture(true);
    const previousBlob = globalThis.Blob;
    const createObjectURL = URL.createObjectURL,
      revokeObjectURL = URL.revokeObjectURL;
    const previews: Blob[] = [];
    globalThis.Blob = f.dom.window.Blob;
    URL.createObjectURL = (blob) => {
      previews.push(blob as Blob);
      return `blob:restored-animation-${previews.length}`;
    };
    URL.revokeObjectURL = () => {};
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const bytes = new Uint8Array([71, 73, 70, 56, 57, 97, 1, 2, 3]);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    const saved = {
      kind: 'input.attachments' as const,
      revision: 3,
      attachments: [
        {
          id: 'pending-animation',
          kind: 'image' as const,
          name: 'animation.gif',
          state: 'ready' as const,
          size: bytes.length,
          mediaType: 'image/gif',
          hash,
        },
      ],
    };
    const display = f.dom.window.kiteNativeImageDisplay!;
    const render = display.render;
    const displayedSources: Uint8Array[] = [];
    display.render = async (input) => {
      displayedSources.push(input.bytes.slice());
      const result = await render(input);
      return result.ok
        ? { ok: true, value: { ...result.value, animated: true, frame: 'first' } }
        : result;
    };
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.attachments.read')
        return input.sessionId === 'a'
          ? structuredClone(saved)
          : { kind: 'input.attachments', revision: 0, attachments: [] };
      if (input.method === 'input.attachments.preview') {
        expect(input.sessionId).toBe('a');
        expect(input.id).toBe('pending-animation');
        expect(input.offset).toBe(0);
        return {
          kind: 'input.image.chunk',
          readId: input.id,
          offset: 0,
          nextOffset: bytes.length,
          data: btoa(String.fromCharCode(...bytes)),
          done: true,
        };
      }
      if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(() => !!f.host.querySelector('form .composer-attachments img'));
      expect(f.host.querySelector('form .composer-attachments')?.textContent).toContain('动画首帧');
      expect(displayedSources.map((source) => [...source])).toEqual([[...bytes]]);
      expect(new TextDecoder().decode(await previews[0]!.arrayBuffer())).toBe('derived');
      await f.click('Other B');
      await f.until(() => f.host.querySelector('form .composer-attachments') === null);
      await f.click('Original A');
      await f.until(() => !!f.host.querySelector('form .composer-attachments img'));
      expect(f.host.querySelector('form .composer-attachments')?.textContent).toContain('动画首帧');
      expect(
        f.calls.filter((call) =>
          [
            'submit',
            'conversation.send',
            'input.images.begin',
            'input.images.append',
            'input.attachments.write',
          ].includes(call.method),
        ),
      ).toEqual([]);
      expect(saved.attachments[0]).toMatchObject({
        size: bytes.length,
        hash,
        mediaType: 'image/gif',
      });

      expect([...bytes]).toEqual([71, 73, 70, 56, 57, 97, 1, 2, 3]);
    } finally {
      await f.close();
      globalThis.Blob = previousBlob;
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
    }
  });

  test('Native restores persisted attachments by Session, never auto-sends, and sends the confirmed attachment revision', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const saved = new Map([
      [
        'a',
        {
          revision: 3,
          attachments: [
            {
              id: 'pending-a',
              kind: 'reference' as const,
              name: 'draft-a.pdf',
              uri: 'file:///original/draft-a.pdf',
              state: 'ready' as const,
            },
          ],
        },
      ],
      [
        'b',
        {
          revision: 7,
          attachments: [
            {
              id: 'pending-b',
              kind: 'reference' as const,
              name: 'draft-b.pdf',
              uri: 'file:///original/draft-b.pdf',
              state: 'ready' as const,
            },
          ],
        },
      ],
    ]);
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.attachments.read')
        return {
          kind: 'input.attachments',
          ...(saved.get(input.sessionId) ?? { revision: 0, attachments: [] }),
        };
      if (input.method === 'input.attachments.write') {
        const previous = saved.get(input.sessionId) ?? { revision: 0, attachments: [] };
        expect(input.revision).toBe(previous.revision);
        const next = {
          revision: input.revision + 1,
          attachments: input.attachments.map((item) => ({ ...item, state: 'ready' as const })),
        };
        saved.set(input.sessionId, next as typeof previous);
        return { kind: 'input.attachments', ...next };
      }
      if (input.method === 'submit') {
        expect(input.attachmentRevision).toBe(saved.get(input.sessionId)!.revision);
        saved.set(input.sessionId, { revision: input.attachmentRevision! + 1, attachments: [] });
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      }
      if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-a.pdf',
      );
      expect(
        f.calls.some((call) => call.method === 'submit' || call.method === 'conversation.send'),
      ).toBe(false);
      await f.click('Other B');
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-b.pdf',
      );
      expect(f.host.querySelector('.composer-attachments')?.textContent).not.toContain(
        'draft-a.pdf',
      );
      await f.click('Original A');
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-a.pdf',
      );
      await f.edit('Send this original reference', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(() => f.calls.some((call) => call.method === 'submit'));
      expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
        attachmentRevision: 3,
        sessionId: 'a',
        intent: { files: [{ name: 'draft-a.pdf', uri: 'file:///original/draft-a.pdf' }] },
      });
      await f.until(() => f.host.querySelector('form .composer-attachments') === null);
      expect(saved.get('b')!.attachments).toHaveLength(1);
      await f.click('Other B');
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'draft-b.pdf',
      );
      await f.click('移除附件 draft-b.pdf');
      await f.until(() => saved.get('b')!.attachments.length === 0);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  for (const preparing of [false, true])
    test(`stale prompt references in a cold ${preparing ? 'first message' : 'Session'} preserve text and attachments`, async () => {
      const f = fixture(true, true, 'accept_edits', { withoutSelection: preparing });
      const bridge = f.dom.window.kiteNative! as NativeBridge &
        Partial<NativeModelPreferenceBridge>;
      const request = bridge.request;
      const sessionId = preparing ? 'new-conversation' : 'a';
      const editor = preparing ? '新对话草稿' : '当前会话私有草稿';
      const sendLabel = preparing ? '发送首条消息' : '发送明确的新轮次';
      const body =
        '  雪🙂 @review @archive 手写文字  \n\n然后 @review、@archive、@xlsx、@xlsx 和 @context.md  ';
      const ready = [
        { kind: 'skill', id: 'office.xlsx', name: 'xlsx' },
        { kind: 'skill', id: 'user-skill.xlsx', name: 'xlsx' },
      ] as const;
      const draft = joinPromptReferences(body, [
        { kind: 'skill', id: 'old-skill', name: 'review' },
        ...ready,
        { kind: 'plugin', id: 'old-plugin', name: 'archive' },
      ]);
      const expected = joinPromptReferences(body, ready);
      const files = [
        { name: 'context.md', uri: 'file:///workspace/context.md' },
        { name: 'support.pdf', uri: 'file:///workspace/support.pdf' },
      ];
      const attachments: NativePendingAttachments = {
        kind: 'input.attachments',
        revision: 4,
        attachments: [
          { id: 'mention-12345678-1234-1234-1234-123456789012', ...files[0]! },
          { id: 'pending-support', ...files[1]! },
        ].map((file) => ({ ...file, kind: 'reference', state: 'ready' })),
      };
      let catalogue: 'ready' | 'stale' | 'unavailable' = 'ready';
      f.drafts.set(sessionId, draft);
      bridge.readRecommendedModel = async () => ({ modelId: 'model' });
      bridge.request = async (input) => {
        const value = await request(input);
        if (input.method === 'input.references.resolve') {
          if (catalogue === 'unavailable') throw Error('prompt_references_unavailable');
          return {
            kind: 'input.references.resolve',
            unavailableIds: catalogue === 'stale' ? ['skill:old-skill', 'plugin:old-plugin'] : [],
          };
        }
        if (input.method === 'input.attachments.read')
          return input.sessionId === sessionId
            ? attachments
            : { kind: 'input.attachments', revision: 0, attachments: [] };
        if (input.method === 'submit')
          return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
        if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
        return value;
      };
      const sends = () =>
        f.calls.filter((call) => call.method === 'submit' || call.method === 'conversation.send');
      const mentions = () =>
        [...f.host.querySelectorAll('.prompt-editor-ink [data-prompt-mention]')].map(
          (element) => element.textContent,
        );
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.until(() => mentions().includes('@review') && mentions().includes('@archive'));
        await f.until(
          () =>
            f.host.querySelector<HTMLButtonElement>(`[aria-label="${sendLabel}"]`)?.disabled ===
            false,
        );
        expect(promptValue(f.input(editor))).toBe(body);
        expect(f.host.querySelector('.composer-attachment-name')?.textContent).toBe('support.pdf');
        expect(f.host.querySelector('.prompt-editor-ink .prompt-inline-file')?.textContent).toBe(
          '@context.md',
        );
        expect(sends()).toHaveLength(0);

        catalogue = 'stale';
        await act(async () => f.dom.window.dispatchEvent(new f.dom.window.Event('focus')));
        await f.until(() => mentions().join(',') === '@xlsx,@xlsx');
        expect(promptValue(f.input(editor))).toBe(body);
        expect(f.drafts.get(sessionId)).toBe(draft);

        catalogue = 'unavailable';
        await f.click(sendLabel);
        await f.until(
          () =>
            f.host
              .querySelector('.native-toast')
              ?.textContent?.includes('暂时无法确认草稿里的技能或插件') === true,
        );
        expect(sends()).toHaveLength(0);
        expect(f.calls.some((call) => call.method === 'draft.write')).toBe(false);
        expect(promptValue(f.input(editor))).toBe(body);
        expect(f.drafts.get(sessionId)).toBe(draft);
        expect(f.host.querySelector('.composer-attachment-name')?.textContent).toBe('support.pdf');

        catalogue = 'stale';
        const retryStart = f.calls.length;
        await f.click(sendLabel);
        await f.until(() => sends().length === 1);
        const validation = f.calls
          .slice(retryStart)
          .find((call) => call.method === 'input.references.resolve');
        const save = f.calls.slice(retryStart).find((call) => call.method === 'draft.write');
        const [send] = sends();
        expect(validation).toEqual({
          method: 'input.references.resolve',
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: 'w',
          sessionId,
          ids: [
            'skill:old-skill',
            'skill:office.xlsx',
            'skill:user-skill.xlsx',
            'plugin:old-plugin',
          ],
        });
        expect(save).toMatchObject({ sessionId, content: expected, revision: 1 });
        expect(f.calls.indexOf(validation!)).toBeLessThan(f.calls.indexOf(save!));
        expect(f.calls.indexOf(save!)).toBeLessThan(f.calls.indexOf(send!));
        expect(send).toMatchObject({
          attachmentRevision: 4,
          intent: { expectedStoreId: 'store', content: expected, files },
          ...(preparing
            ? {
                method: 'conversation.send',
                creation: { workspaceId: 'w', expectedStoreId: 'store' },
              }
            : { method: 'submit', sessionId }),
        });
        if (preparing) {
          const first = await f.resolve('accepted');
          await f.until(() => f.selected() === first.creation.sessionId);
        }
        expect(sends()).toHaveLength(1);
      } finally {
        await f.close();
      }
    });

  test('a created first-send failure retries attachments from that Session, not a different preparation draft', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    const saved = new Map<
      string,
      import('../../../src/input-images-bridge').NativePendingAttachments
    >([
      [
        'new-conversation',
        {
          kind: 'input.attachments',
          revision: 2,
          attachments: [
            {
              id: 'first-pending',
              kind: 'reference',
              name: 'first.pdf',
              uri: 'file:///original/first.pdf',
              state: 'ready',
            },
          ],
        },
      ],
    ]);
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.attachments.read')
        return (
          saved.get(input.sessionId) ?? { kind: 'input.attachments', revision: 0, attachments: [] }
        );
      if (input.method === 'input.attachments.move') {
        const source = saved.get('new-conversation')!;
        const target = saved.get(input.sessionId) ?? {
          kind: 'input.attachments' as const,
          revision: 0,
          attachments: [],
        };
        expect(input.revision).toBe(source.revision);
        expect(input.targetRevision).toBe(target.revision);
        const next = {
          ...target,
          revision: target.revision + 1,
          attachments: [...target.attachments, ...source.attachments],
        };
        saved.set(input.sessionId, next);
        saved.set('new-conversation', {
          ...source,
          revision: source.revision + 1,
          attachments: [],
        });
        return { ...next, sourceRevision: source.revision + 1 };
      }
      if (input.method === 'input.attachments.write') {
        expect(input.revision).toBe(saved.get(input.sessionId)?.revision ?? 0);
        const next = {
          kind: 'input.attachments' as const,
          revision: input.revision + 1,
          attachments: input.attachments.map((item) => ({
            ...item,
            state: item.state ?? ('ready' as const),
          })),
        };
        saved.set(input.sessionId, next);
        return next;
      }
      if (
        input.method === 'conversation.send' &&
        value &&
        'phase' in value &&
        value.phase === 'accepted'
      ) {
        const key = input.attachmentSessionId ?? 'new-conversation',
          previous = saved.get(key)!;
        expect(input.attachmentRevision).toBe(previous.revision);
        saved.set(key, { ...previous, revision: previous.revision + 1, attachments: [] });
      }
      if (value && 'generation' in value) return { ...value, pendingAttachmentDrafts: true };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.until(
        () => f.host.querySelector('form .composer-attachment-name')?.textContent === 'first.pdf',
      );
      await f.chooseModel();
      await f.edit('First request');
      await f.click('发送首条消息');
      await f.until(() => f.calls.some((call) => call.method === 'conversation.send'));
      const first = f.calls.find((call) => call.method === 'conversation.send')!;
      if (first.method !== 'conversation.send') throw Error('missing_first_send');
      expect(first.attachmentRevision).toBe(2);
      expect(first.attachmentSessionId).toBeUndefined();
      expect(f.host.querySelector('.message.user.sending')?.textContent).toContain('first.pdf');
      expect(f.host.querySelector('form .composer-attachments')?.textContent).toBeUndefined();
      await f.resolve('failed');
      await f.until(() => !!f.input('当前会话私有草稿'));
      await f.until(() => (saved.get(first.creation.sessionId)?.attachments.length ?? 0) === 1);
      expect(f.host.querySelector('form .composer-attachment-name')?.textContent).toBe('first.pdf');
      await f.edit('Explicit retry', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(
        () => f.calls.filter((call) => call.method === 'conversation.send').length === 2,
      );
      const retry = f.calls.filter((call) => call.method === 'conversation.send').at(-1)!;
      expect(retry).toMatchObject({
        attachmentSessionId: first.creation.sessionId,
        attachmentRevision: saved.get(first.creation.sessionId)!.revision,
        intent: { files: [{ name: 'first.pdf', uri: 'file:///original/first.pdf' }] },
      });
      expect(f.host.querySelector('.message.user.sending')?.textContent).toContain('first.pdf');
      expect(f.host.querySelector('form .composer-attachments')?.textContent).toBeUndefined();
      await f.resolve('accepted');
      await f.until(() => f.host.querySelector('form .composer-attachments') === null);
      expect(saved.get(first.creation.sessionId)?.attachments).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('a failed attachment autosave does not prevent sending the prepared attachment', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let rejectSave!: (error: Error) => void;
    bridge.fileReferences = () => [{ name: 'new.txt', uri: 'file:///original/new.txt' }];
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.attachments.read')
        return { kind: 'input.attachments', revision: 0, attachments: [] };
      if (input.method === 'input.attachments.write')
        return await new Promise((_, reject) => {
          rejectSave = reject;
        });
      if (value && 'generation' in value)
        return { ...value, pendingAttachmentDrafts: true, localFileReferences: true };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.chooseModel();
      await f.edit('Keep my unsent request');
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
        value: [new f.dom.window.File(['text'], 'new.txt', { type: 'text/plain' })],
      });
      await act(async () =>
        picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
      );
      await f.until(() => !!rejectSave);
      await f.click('发送首条消息');
      await act(async () => rejectSave(Error('disk_full')));
      await f.until(() => f.calls.some((c) => c.method === 'conversation.send'));
      const sends = f.calls.filter((c) => c.method === 'conversation.send');
      expect(sends).toHaveLength(1);
      expect(sends[0]!.intent.content).toBe('Keep my unsent request');
      expect(sends[0]!.intent.files?.[0]?.name).toBe('new.txt');
      expect(sends[0]!.attachmentRevision).toBeUndefined();
      expect(f.host.body.textContent).not.toContain('发送结果待确认');
      await f.edit('Still editable after save failure');
      expect(promptValue(f.input()!)).toBe('Still editable after save failure');
    } finally {
      await f.close();
    }
  });

  for (const prior of ['submitting', 'unknown', 'accepted'] as const)
    test(`a definite unsent receipt removes its bubble despite an older ${prior} metadata snapshot and preserves a later draft`, async () => {
      const f = fixture(true),
        bridge = f.dom.window.kiteNative! as NativeBridge,
        request = bridge.request;
      let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
      let release!: () => void;
      bridge.request = async (input) => {
        if (input.method === 'input.attachments.read')
          return {
            kind: 'input.attachments',
            revision: 1,
            attachments: [
              {
                id: 'original-pdf',
                kind: 'file',
                name: 'original.pdf',
                state: 'ready',
                size: 3,
                mediaType: 'application/pdf',
                hash: 'a'.repeat(64),
              },
            ],
          };
        const value = await request(input);
        if (input.method === 'submit') {
          submitted = input;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return {
            sessionId: input.sessionId,
            intent: input.intent,
            phase: 'failed',
            error: 'file_native_unavailable',
          };
        }
        if (value && 'generation' in value)
          return {
            ...value,
            pendingAttachmentDrafts: true,
            ...(submitted
              ? {
                  inputSubmissions: [
                    { sessionId: submitted.sessionId, intent: submitted.intent, phase: prior },
                  ],
                }
              : {}),
          };
        return value;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.until(
          () =>
            f.host.querySelector('form .composer-attachment-name')?.textContent === 'original.pdf',
        );
        await f.edit('Definitely unsent attachment message', '当前会话私有草稿');
        await f.click('发送明确的新轮次');
        await f.until(() => !!submitted);
        expect(f.host.querySelector('.message.user.sending')?.textContent).toContain(
          'original.pdf',
        );
        expect(f.host.querySelector('form .composer-attachments')?.textContent).toBeUndefined();
        await f.refreshFacts();
        await f.edit('Later draft must stay', '当前会话私有草稿');
        await act(async () => release());
        await f.until(
          () => f.host.querySelector('.composer-action')?.getAttribute('aria-busy') !== 'true',
        );
        expect(
          [...f.host.querySelectorAll('.message.user')].some((node) =>
            node.textContent?.includes('Definitely unsent attachment message'),
          ),
        ).toBe(false);
        const toast = f.host.querySelector('.native-toast-card');
        expect(toast?.textContent).toContain('本地文件处理组件不可用，消息未发送');
        expect(toast?.textContent).toContain('保留草稿和附件，待文件处理恢复后重试');
        expect(toast?.textContent).not.toContain('检查模型');
        expect(toast?.textContent).not.toContain('file_native_unavailable');
        expect(f.host.querySelector('form .composer-attachment-name')?.textContent).toBe(
          'original.pdf',
        );
        expect(f.host.querySelector('.turn-failure')).toBeNull();
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('Later draft must stay');
        expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      } finally {
        await act(async () => release?.());
        await f.close();
      }
    });

  for (const source of ['input', 'caller'] as const)
    for (const later of [undefined, '', 'Newer edited input'])
      test(`a later ${source} rejection removes an accepted placeholder, while persisted failed-Run history remains (${later ?? 'untouched draft'})`, async () => {
        const f = fixture(true),
          bridge = f.dom.window.kiteNative! as NativeBridge,
          request = bridge.request;
        let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined,
          rejected = false;
        bridge.request = async (input) => {
          const value = await request(input);
          if (input.method === 'submit') {
            submitted = input;
            return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
          }
          if (value && 'generation' in value && submitted && rejected) {
            if (source === 'input')
              return {
                ...value,
                inputSubmissions: [
                  { sessionId: submitted.sessionId, intent: submitted.intent, phase: 'rejected' },
                ],
              };
            return {
              ...value,
              callerSubmissions: [
                {
                  scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
                  request: submitted.intent,
                  subjectId: 'owner',
                  target: { kind: 'session', id: 'a' },
                  bodyDigest: 'digest',
                  requestDigest: 'digest',
                  phase: 'rejected',
                },
              ],
            };
          }
          return value;
        };
        try {
          await act(async () => f.root.render(<NativeDesktop />));
          await f.edit('Accepted but not applied yet', '当前会话私有草稿');
          await f.click('发送明确的新轮次');
          expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
          if (later === '') await f.edit('A later draft to clear', '当前会话私有草稿');
          if (later !== undefined) await f.edit(later, '当前会话私有草稿');
          rejected = true;
          await f.refreshFacts();
          expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
          expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('发送失败');
          expect(promptValue(f.input('当前会话私有草稿'))).toBe(
            later ?? 'Accepted but not applied yet',
          );
          const commandId = submitted!.intent.commandId;
          await f.publishMessages(
            [
              {
                id: 'proven-input',
                sessionId: 'a',
                runId: 'proven-run',
                seq: '1',
                role: 'user',
                status: 'complete',
                content: 'Persisted actual input',
                originCommandId: commandId,
                sourceIds: [commandId],
              },
            ],
            [
              {
                id: 'proven-run',
                sessionId: 'a',
                originStoreId: 'store',
                originCommandId: commandId,
                configuration: chatRunConfiguration(),
                status: 'failed',
                isActive: false,
                createdAt: 1,
                finishedAt: 2,
                reason: 'model_failed',
              } as Run,
            ],
          );
          expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
          expect(f.host.querySelector('.message.user')?.textContent).toContain(
            'Persisted actual input',
          );
          expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
        } finally {
          await f.close();
        }
      });

  test('an unknown ordinary send blocks a new command until its exact caller receipt is confirmed', async () => {
    const f = fixture(true),
      bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined,
      confirmed = false;
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'submit') {
        submitted = input;
        return { sessionId: input.sessionId, intent: input.intent, phase: 'unknown' };
      }
      if (value && 'generation' in value && submitted && confirmed)
        return {
          ...value,
          callerSubmissions: [
            {
              scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
              request: submitted.intent,
              subjectId: 'owner',
              target: { kind: 'session', id: 'a' },
              bodyDigest: 'digest',
              requestDigest: 'digest',
              phase: 'accepted',
            },
          ],
        };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('Unknown original must not be duplicated', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('发送结果尚未确认');
      expect(
        f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
      ).toBe(true);
      await f.click('发送明确的新轮次');
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      await f.edit('Newer text while original is unknown', '当前会话私有草稿');
      confirmed = true;
      await f.refreshFacts();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('Newer text while original is unknown');
      expect(
        f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
      ).toBe(false);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a rejected attachment recovery remains blocked with a reachable read-only retry and preserves the current draft', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let restored = false;
    const caller: NativeCallerMetadata = {
      scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
      request: { kind: 'run.start', expectedStoreId: 'store', commandId: 'rejected-recovery' },
      subjectId: 'owner',
      target: { kind: 'session', id: 'a' },
      bodyDigest: 'digest',
      requestDigest: 'digest',
      phase: 'rejected',
    };
    bridge.request = async (input) => {
      if (input.method === 'caller.lookup') {
        expect(input.commandId).toBe('rejected-recovery');
        restored = true;
        f.calls.push(input);
        return {
          ...caller,
          attachmentRecovery: {
            phase: 'restored',
            sessionId: 'a',
            workspaceId: 'w',
            revision: 1,
            ids: ['retry-file'],
          },
        };
      }
      if (input.method === 'input.attachments.read') {
        f.calls.push(input);
        return {
          kind: 'input.attachments',
          revision: restored ? 1 : 0,
          attachments: restored
            ? [
                {
                  id: 'retry-file',
                  kind: 'file',
                  name: 'restored-rejected.txt',
                  state: 'ready',
                  size: 3,
                  mediaType: 'text/plain',
                  hash: 'a'.repeat(64),
                },
              ]
            : [],
        };
      }
      const value = await request(input);
      if (value && 'generation' in value)
        return {
          ...value,
          pendingAttachmentDrafts: true,
          callerSubmissions: [
            {
              ...caller,
              attachmentRecovery: {
                phase: restored ? 'restored' : 'unavailable',
                sessionId: 'a',
                workspaceId: 'w',
                ...(restored
                  ? { revision: 1, ids: ['retry-file'] }
                  : { error: 'artifact_unavailable' }),
              },
            },
          ],
        };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('Later text remains mine', '当前会话私有草稿');
      await f.until(
        () =>
          !![...f.host.querySelectorAll('button')].find(
            (node) => node.textContent === '重新恢复附件',
          ),
      );
      expect(f.host.body.textContent).toContain('原附件尚未恢复');
      expect(
        f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
      ).toBe(true);
      await f.click('重新恢复附件');
      await f.until(
        () =>
          !!f.host
            .querySelector('.composer-attachment-name')
            ?.textContent?.includes('restored-rejected.txt'),
      );
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('Later text remains mine');
      expect(f.host.body.textContent).not.toContain('原附件尚未恢复');
      expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
      expect(
        f.calls.some((input) =>
          ['submit', 'conversation.send', 'caller.submit'].includes(input.method),
        ),
      ).toBe(false);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('ordinary private text automatically survives renderer cold restoration and clearing, without a diagnostic save or submission', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('冷恢复 plain text 雪🙂\n  keep indentation', '当前会话私有草稿');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 650));
      });
      expect(f.drafts.get('a')).toBe('冷恢复 plain text 雪🙂\n  keep indentation');
      await f.remount();
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(
        '冷恢复 plain text 雪🙂\n  keep indentation',
      );
      await f.edit('', '当前会话私有草稿');
      await act(async () => f.flushDrafts());
      await f.remount();
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(
        f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('quit flush saves the latest synchronous text before debounce, while session switches preserve distinct drafts', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('latest A before debounce', '当前会话私有草稿');
      await f.click('Other B');
      expect(f.drafts.get('a')).toBe('latest A before debounce');
      await f.edit('latest B before quit', '当前会话私有草稿');
      await act(async () => f.flushDrafts());
      expect(f.drafts.get('b')).toBe('latest B before quit');
      await f.remount();
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('latest A before debounce');
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('latest B before quit');
    } finally {
      await f.close();
    }
  });

  test('quit cannot report saved after a departed Session write failed, and reopening can recover without resending', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let fail = true;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === 'a' && fail)
        throw Error('draft_storage_unavailable');
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('A must not disappear', '当前会话私有草稿');
      await f.click('Other B');
      let error: unknown;
      await act(async () => {
        try {
          await f.flushDrafts();
        } catch (cause) {
          error = cause;
        }
      });
      expect(error).toBeDefined();
      expect(f.drafts.get('a')).toBe('saved A');
      fail = false;
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('A must not disappear');
      await act(async () => f.flushDrafts());
      expect(f.drafts.get('a')).toBe('A must not disappear');
      expect(
        f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('preparation text cold-restores as one private draft across workspace changes, including no workspace', async () => {
    for (const workspaceIds of [['w', 'empty'], []] as const) {
      const f = fixture(false, true, 'accept_edits', { withoutSelection: true, workspaceIds });
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.edit('one preparation 雪🙂');
        if (workspaceIds.length) await f.click('在 Ordinary directory 中新建对话');
        expect(promptValue(f.input())).toBe('one preparation 雪🙂');
        await act(async () => f.flushDrafts());
        expect(f.drafts.get('new-conversation')).toBe('one preparation 雪🙂');
        await f.remount();
        expect(promptValue(f.input())).toBe('one preparation 雪🙂');
        expect(
          f.calls.filter((call) =>
            ['submit', 'conversation.send', 'createSession'].includes(call.method),
          ),
        ).toHaveLength(0);
      } finally {
        await f.close();
      }
    }
  });

  for (const editing of ['append', 'replace'] as const)
    test(`a pending autosave allows dispatch and preserves a concurrent ${editing}`, async () => {
      const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
      const bridge = f.dom.window.kiteNative! as NativeBridge,
        request = bridge.request;
      let releaseSave: (() => void) | undefined;
      let held = false;
      bridge.request = async (input) => {
        if (input.method === 'draft.write' && input.sessionId === 'new-conversation' && !held) {
          held = true;
          await new Promise<void>((resolve) => {
            releaseSave = resolve;
          });
        }
        return request(input);
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.chooseModel();
        const original = 'Original first request 雪🙂';
        await f.edit(original);
        const editor = f.input()!;
        await act(async () => editor.focus());
        await f.click('发送首条消息');
        await f.until(() => !!releaseSave);
        expect(f.input()).toBe(editor);
        expect(f.host.activeElement).toBe(editor);
        await f.until(() => f.calls.some((c) => c.method === 'conversation.send'));
        expect(promptValue(f.input())).toBe('');
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
        const edited = editing === 'append' ? `${original}\nAdditional detail` : 'Replacement 雪🙂';
        await f.edit(edited);
        await act(async () => releaseSave!());
        expect(promptValue(f.input())).toBe(edited);
        expect(f.input()).toBe(editor);
        expect(f.host.activeElement).toBe(editor);
        expect(f.host.querySelector('.native-toast-card')).toBeNull();
        const sends = f.calls.filter((call) => call.method === 'conversation.send');
        expect(sends).toHaveLength(1);
        expect(sends[0]!.intent.content).toBe(original);
        await f.resolve('accepted');
        await f.until(() => !!f.input('当前会话私有草稿'));
        await act(async () => f.flushDrafts());
        expect(f.drafts.get(sends[0]!.creation.sessionId)).toBe(edited);
        await f.remount();
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(edited);
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      } finally {
        releaseSave?.();
        await f.close();
      }
    });

  test('first-send local preparation clears once at dispatch and then preserves the next editable draft', async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    let releaseSave: (() => void) | undefined;
    let held = false;
    bridge.request = async (input) => {
      if (input.method === 'draft.write' && input.sessionId === 'new-conversation' && !held) {
        held = true;
        await new Promise<void>((resolve) => {
          releaseSave = resolve;
        });
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.chooseModel();
      await f.edit('Exact first message');
      await f.click('发送首条消息');
      await f.until(() => !!releaseSave);
      await f.until(() => f.calls.some((c) => c.method === 'conversation.send'));
      expect(promptValue(f.input())).toBe('');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      await act(async () => releaseSave!());
      await f.until(() => f.calls.some((call) => call.method === 'conversation.send'));
      expect(promptValue(f.input())).toBe('');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      const send = f.calls.find((call) => call.method === 'conversation.send')!;
      expect(send.intent.content).toBe('Exact first message');
      expect(send.preparationRevision).toBeUndefined();
      await f.edit('Next draft after real dispatch');
      await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('Next draft after real dispatch');
      await act(async () => f.flushDrafts());
      expect(f.drafts.get(send.creation.sessionId)).toBe('Next draft after real dispatch');
      await f.remount();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('Next draft after real dispatch');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      releaseSave?.();
      await f.close();
    }
  });

  for (const failure of ['changed', 'storage'] as const)
    test(`a first-send retry delivers once despite a late ${failure} autosave result`, async () => {
      const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
      const bridge = f.dom.window.kiteNative! as NativeBridge,
        request = bridge.request;
      let saveRetry = false;
      let finishSave: (() => void) | undefined;
      bridge.request = async (input) => {
        if (input.method === 'draft.write' && input.sessionId === 'new-conversation' && saveRetry) {
          saveRetry = false;
          await new Promise<void>((resolve, reject) => {
            finishSave = () =>
              failure === 'storage' ? reject(Error('draft_storage_unavailable')) : resolve();
          });
        }
        return request(input);
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.chooseModel();
        await f.edit('First rejected request');
        await f.click('发送首条消息');
        await f.resolve('failed', false, 'model_selection_unavailable');
        await f.edit('Explicit retry still in editor');
        saveRetry = true;
        await f.click('发送首条消息');
        await f.until(() => !!finishSave);
        await f.until(() => f.calls.filter((c) => c.method === 'conversation.send').length === 2);
        await f.edit('New detail');
        await act(async () => finishSave!());
        expect(promptValue(f.input())).toBe('New detail');
        const sends = f.calls.filter((c) => c.method === 'conversation.send');
        expect(sends).toHaveLength(2);
        expect(sends[1]!.intent.content).toBe('Explicit retry still in editor');
        expect(f.host.body.textContent).not.toContain('消息没有发送');
        expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(0);
      } finally {
        finishSave?.();
        await f.close();
      }
    });

  test('first-send handoff durably moves only the newer preparation edit and does not restore the sent text', async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('original first message');
      await f.chooseModel();
      await f.click('发送首条消息');
      const send = f.calls.find((call) => call.method === 'conversation.send');
      expect(send?.preparationRevision).toBeGreaterThan(1);
      await f.edit('newer draft while first receipt is pending');
      await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(
        'newer draft while first receipt is pending',
      );
      expect(f.drafts.get(send!.creation.sessionId)).toBe(
        'newer draft while first receipt is pending',
      );
      expect(f.drafts.get('new-conversation')).toBe('');
      await act(async () => f.flushDrafts());
      await f.remount();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(
        'newer draft while first receipt is pending',
      );
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      await f.click('新对话');
      expect(promptValue(f.input())).toBe('');
    } finally {
      await f.close();
    }
  });

  for (const editing of [
    'before selection',
    'during selection',
    'after handoff',
    'failed save',
  ] as const)
    test(`quit reconciles a delayed first-session draft transfer (${editing})`, async () => {
      const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      let release: (() => void) | undefined;
      bridge.request = async (input) => {
        if (input.method === 'draft.write' && input.sessionId !== 'new-conversation' && !release) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          if (editing === 'failed save') throw Error('draft_storage_unavailable');
        }
        return request(input);
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.edit('first input');
        await f.chooseModel();
        await f.click('发送首条消息');
        f.holdSelection();
        if (editing !== 'during selection') await f.edit('draft during first send');
        const sent = await f.resolve('accepted');
        await f.until(() => f.selected() === sent.creation.sessionId);
        if (editing === 'during selection') await f.edit('draft during first send');
        await f.releaseSelection();
        await f.until(() => !!release && !!f.input('当前会话私有草稿'));
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('draft during first send');
        if (editing === 'after handoff') await f.edit('later private edit', '当前会话私有草稿');
        await act(async () => release?.());
        if (editing === 'failed save')
          expect(f.drafts.get('new-conversation')).toBe('draft during first send');
        await act(async () => f.flushDrafts());
        expect(f.drafts.get(sent.creation.sessionId)).toBe(
          editing === 'after handoff' ? 'later private edit' : 'draft during first send',
        );
        expect(f.drafts.get('new-conversation')).toBe('');
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      } finally {
        release?.();
        await f.releaseSelection();
        await f.close();
      }
    });

  test('clearing a newly typed empty-baseline draft before debounce does not permanently block quit', async () => {
    const f = fixture(true);
    f.drafts.set('a', '');
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('temporary input', '当前会话私有草稿');
      await f.edit('', '当前会话私有草稿');
      await act(async () => f.flushDrafts());
      expect(f.drafts.get('a')).toBe('');
      expect(f.calls.filter((call) => call.method === 'draft.write')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('same-Store generation reconnect rehydrates preparation ownership without hiding or dropping its unsaved text', async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('keep through connection generation');
      await f.reconnect();
      await f.until(() =>
        f.calls.some(
          (call) =>
            call.method === 'draft.read' &&
            call.sessionId === 'new-conversation' &&
            call.generation === 2,
        ),
      );
      expect(promptValue(f.input())).toBe('keep through connection generation');
      await f.edit('editable after reconnect');
      await act(async () => f.flushDrafts());
      expect(f.drafts.get('new-conversation')).toBe('editable after reconnect');
      expect(
        f.calls.filter((call) => ['submit', 'conversation.send'].includes(call.method)),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('an observed attachment receipt before a held submit response reconciles the current owner and permits quit', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const saved: import('../../../src/input-images-bridge').NativePendingAttachments = {
      kind: 'input.attachments',
      revision: 1,
      attachments: [{ id: 'sent-file', kind: 'file', name: 'sent.txt', state: 'ready', size: 4 }],
    };
    let caller: NativeCallerMetadata | undefined;
    let release: (() => void) | undefined;
    let sends = 0;
    const conflicts: NativeRequest[] = [];
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'input.attachments.read')
        return input.sessionId === 'a'
          ? structuredClone(saved)
          : { kind: 'input.attachments', revision: 0, attachments: [] };
      if (input.method === 'input.attachments.write') {
        if (input.revision !== saved.revision) {
          conflicts.push(input);
          throw Error('attachment_revision_conflict');
        }
        saved.revision++;
        saved.attachments = input.attachments.map((item) => ({ ...item, state: 'ready' }));
        return structuredClone(saved);
      }
      if (input.method === 'submit') {
        sends++;
        expect(input.attachmentRevision).toBe(1);
        if (sends === 1)
          return {
            sessionId: 'a',
            intent: input.intent,
            phase: 'failed',
            error: 'input_preparation_failed',
          };
        saved.revision++;
        saved.attachments = [];
        caller = {
          scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
          request: {
            kind: 'run.start',
            expectedStoreId: 'store',
            commandId: input.intent.commandId,
          },
          subjectId: 'owner',
          target: { kind: 'session', id: 'a' },
          bodyDigest: 'digest',
          requestDigest: 'digest',
          phase: 'accepted',
          attachmentDraft: { sessionId: 'a', workspaceId: 'w', revision: 1, ids: ['sent-file'] },
        };
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { sessionId: 'a', intent: input.intent, phase: 'accepted' };
      }
      if (value && 'generation' in value)
        return {
          ...value,
          pendingAttachmentDrafts: true,
          callerSubmissions: caller ? [caller] : [],
        };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'sent.txt',
      );
      await f.edit('first attempt', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(() => sends === 1);
      expect(saved.revision).toBe(1);
      await f.click('发送明确的新轮次');
      await f.until(() => !!release);
      await f.refreshWhileSelecting();
      await f.until(() => f.host.querySelector('form .composer-attachments') === null);
      await f.edit('NEW EDIT while original receipt pending 雪🙂', '当前会话私有草稿');
      await act(async () => release!());
      await act(async () => f.flushDrafts());
      expect(conflicts).toEqual([]);
      expect(f.host.body.textContent).not.toContain('附件草稿尚未确认保存');
      expect(saved).toEqual({ kind: 'input.attachments', revision: 2, attachments: [] });
      expect(promptValue(f.input('当前会话私有草稿')!)).toBe(
        'NEW EDIT while original receipt pending 雪🙂',
      );
      expect(f.drafts.get('a')).toBe('NEW EDIT while original receipt pending 雪🙂');
      expect(sends).toBe(2);
      await f.remount();
      await f.until(
        () =>
          promptValue(f.input('当前会话私有草稿')!) ===
          'NEW EDIT while original receipt pending 雪🙂',
      );
      expect(f.host.querySelector('form .composer-attachments') === null).toBe(true);
      expect(sends).toBe(2);
    } finally {
      release?.();
      await f.close();
    }
  });
}
