import { expect, test } from 'bun:test';
import type { Run, Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { NativeOutputDisplayVersions } from '../../electron/output-display-versions';
import type {
  NativeBridge,
  NativeConversationResult,
  NativeRequest,
  NativeState,
} from '../../src/native-bridge';
import { loadNativeDesktop } from '../native-desktop.fixture';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  promptValue,
  setPromptText,
} from '../native-page-dom.fixture';

const { createRoot, NativeDesktop } = await loadNativeDesktop();

function fixture(failedResult = false, scheduledRun?: Run) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restoreLayout = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const calls: NativeRequest[] = [];
  const outputs = new NativeOutputDisplayVersions();
  const ids = ['a', 'b', 'orphan'];
  if (scheduledRun) ids.push(scheduledRun.sessionId);
  const sessions: Session[] = ids.map((id) => ({
    id,
    workspaceId: id === 'orphan' ? 'unread-workspace' : 'w',
    rootSessionId: id,
    parentSessionId: null,
    title: id === 'a' ? 'Original A' : id === 'b' ? 'Other B' : 'Unread project session',
    controlRevision: '0',
    contextSelectionId: 'context',
    nextSeq: '0',
    deletedAt: null,
  }));
  let selected = 'a',
    release!: (value: NativeConversationResult) => void;
  const creation = new Promise<NativeConversationResult>((resolve) => {
    release = resolve;
  });
  const otherDraftRequested = Promise.withResolvers<void>();
  const otherDraftAvailable = Promise.withResolvers<void>();
  const drafts = new Map([
    ['a', { revision: 1, content: 'saved original' }],
    ['b', { revision: 1, content: 'saved other' }],
    ['new-conversation', { revision: 0, content: '' }],
  ]);
  if (scheduledRun) drafts.set(scheduledRun.sessionId, { revision: 0, content: '' });
  const state = (): NativeState => ({
    generation: 1,
    outputFilesDisplay: outputs.snapshot('store', 'user', selected),
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    selection: {
      viewGeneration: 1,
      viewSelection: selected === 'a' ? 1 : 2,
      canReadModelOutput: false,
      storeId: 'store',
      session: sessions.find((session) => session.id === selected)!,
      runs: scheduledRun && selected === scheduledRun.sessionId ? [scheduledRun] : [],
      executions: [],
      interactions: [],
      interactionsAfterId: null,
    },
  });
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(input) {
      calls.push(input);
      if (input.method === 'attach' || input.method === 'state') return state();
      if (input.method === 'directory')
        return {
          storeId: 'store',
          workspaces: [
            { id: 'w', name: 'Actual Workspace', rootUri: 'file:///workspace' },
            { id: 'empty', name: 'Empty Workspace', rootUri: 'file:///empty' },
          ],
          sessions,
        };
      if (input.method === 'select') {
        if (failedResult && input.sessionId === 'missing') throw Error('session_missing');
        selected = input.sessionId;
        return state();
      }
      if (input.method === 'messages')
        return { messages: [], nextAfterSeq: null, highWaterSeq: '0' };
      if (input.method === 'background.open')
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: selected === 'a' ? 1 : 2,
          rootSessionId: selected,
          storeId: 'store',
          readId: input.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 0,
          total: 0,
          complete: true,
          entries: [],
        };
      if (input.method === 'outputs.sources')
        return { kind: 'outputs.sources', scope: input.scope, sources: [] };
      if (input.method === 'outputs.query')
        return {
          kind: 'outputs.page',
          page: {
            scope: input.scope,
            revision: '0',
            collections: [],
            items: [
              {
                ...input.scope,
                ownerRunId: 'report-run',
                fileId: 'report',
                locator: { kind: 'delivery', key: 'report' },
                name: `Report ${input.scope.sessionId}.txt`,
                size: '1',
                mediaType: 'text/plain',
                publishedAt: '2026-12-11T00:00:00Z',
              },
            ],
          },
        };
      if (input.method === 'draft.read' || input.method === 'draft.write') {
        if (input.method === 'draft.read' && input.sessionId === 'b') {
          otherDraftRequested.resolve();
          await otherDraftAvailable.promise;
        }
        let draft = drafts.get(input.sessionId);
        if (!draft) throw Error('fixture_draft_missing');
        if (input.method === 'draft.write') {
          if (input.revision !== draft.revision) throw Error('draft_revision_conflict');
          draft = { revision: draft.revision + 1, content: input.content };
          drafts.set(input.sessionId, draft);
        }
        return {
          id: input.sessionId,
          storeId: 'store',
          workspaceId: input.sessionId === 'new-conversation' ? 'new-conversation' : 'w',
          rootSessionId: input.sessionId,
          ...draft,
        };
      }
      if (input.method === 'conversation.branch' || input.method === 'scheduled.branch')
        return {
          kind: 'conversation.branch',
          storeId: 'store',
          workspaceId: input.workspaceId,
          repository: false,
          branches: [],
          label: '本地目录',
        };
      if (input.method === 'conversation.models.read' || input.method === 'input.models.read')
        return {
          kind: 'settings.models',
          storeId: 'store',
          scope: 'user',
          observationId: 1,
          canWrite: false,
          errors: [],
          defaultModelId: 'model',
          models: [
            {
              id: 'model',
              provider: 'ChatGPT / Codex（本机）',
              enabled: true,
              configured: true,
              diagnostics: [],
              reasoningEffortChoices: ['medium'],
            },
            ...(scheduledRun
              ? [
                  {
                    id: 'run-model',
                    provider: 'compatible' as const,
                    model: 'Scheduled Model',
                    enabled: true,
                    configured: true,
                    diagnostics: [],
                    reasoningEffortChoices: ['medium' as const, 'high' as const],
                  },
                ]
              : []),
          ],
        };
      if (input.method === 'scheduled.list') {
        const task = {
          id: 'task',
          name: scheduledRun ? 'Saved report' : 'Failed creation',
          prompt: 'Review',
          workspaceId: 'w',
          modelId: 'model',
          storeId: 'store',
          enabled: false,
          nextRunAt: null,
          createdAt: 1,
          updatedAt: 1,
          schedule: { frequency: 'daily' as const, time: '09:00', timeZone: 'UTC' },
        };
        return {
          kind: 'scheduled.tasks',
          tasks: failedResult || scheduledRun ? [task] : [],
          runs:
            failedResult || scheduledRun
              ? [
                  {
                    id: 'run',
                    taskId: 'task',
                    originStoreId: 'store',
                    occurrenceAt: 1,
                    sessionId: scheduledRun?.sessionId ?? 'missing',
                    createCommandId: 'create',
                    startCommandId: scheduledRun?.originCommandId ?? 'start',
                    status: scheduledRun ? 'completed' : 'failed',
                    createdAt: 1,
                    updatedAt: 1,
                  },
                ]
              : [],
        };
      }
      if (input.method === 'conversation.send') return creation;
      return null;
    },
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge });
  const host = dom.window.document;
  const root = createRoot(host.getElementById('root')!);
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find(
      (entry) => entry.textContent === name || entry.getAttribute('aria-label') === name,
    );
  return {
    dom,
    host,
    root,
    calls,
    selected: () => selected,
    otherDraftRequested: otherDraftRequested.promise,
    releaseOtherDraft: otherDraftAvailable.resolve,
    button,
    click: async (name: string) =>
      act(async () => {
        const target = button(name);
        expect(target).toBeDefined();
        target!.click();
        if (target!.classList.contains('session-row') || name === '在 Actual Workspace 中新建对话')
          await nextDesktopPresentation(dom);
      }),
    chooseModel: async () => {
      await act(async () => {
        const trigger = host.querySelector<HTMLButtonElement>('[data-model-trigger]')!;
        expect(trigger.disabled).toBe(false);
        trigger.click();
      });
      await act(async () => {
        const model = host.querySelector<HTMLElement>('[aria-label="选择模型 model"]');
        expect(model).not.toBeNull();
        model!.click();
      });
      await act(async () =>
        host
          .querySelector('[aria-label="模型与思考程度"]')!
          .dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      );
      expect(host.querySelector('[aria-label="模型与思考程度"]')).toBeNull();
    },
    edit: async (target: HTMLElement, value: string) =>
      act(async () => {
        if (target.matches('textarea[role="textbox"]')) {
          await setPromptText(target, value);
          return;
        }
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')!.set!.call(
          target,
          value,
        );
        target.dispatchEvent(
          new dom.window.Event(target.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
        );
      }),
    releaseCreation() {
      const input = calls.find((input) => input.method === 'conversation.send');
      if (input?.method !== 'conversation.send') return;
      release({
        kind: 'conversation',
        commandId: input.intent.commandId,
        phase: 'accepted',
        stage: 'input',
        creation: { phase: 'created', input: input.creation },
      });
    },
    async close() {
      otherDraftAvailable.resolve();
      await act(async () => root.unmount());
      await new Promise((resolve) => setTimeout(resolve, 0));
      restoreLayout();
      Object.assign(globalThis, prior);
      dom.window.close();
    },
  };
}

test('Native reuses the scheduled page and editor with real projects, model validation, and original conversation drafts', async () => {
  const f = fixture();
  const input = () =>
    f.host.querySelector<HTMLTextAreaElement>('[role="textbox"][aria-label="当前会话私有草稿"]');
  const expectOtherDraftPending = () => {
    const pending = input();
    expect(pending?.value ?? '').toBe('');
    expect(pending?.readOnly ?? true).toBe(true);
  };
  f.dom.window.localStorage.setItem('kite.desktop.summary-visibility', 'closed');
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const outputQueries = () => f.calls.filter(({ method }) => method === 'outputs.query');
    expect(outputQueries()).toEqual([]);
    await f.edit(input()!, 'unsaved original\n雪🙂');
    const baseline = f.calls.length;
    const expectResumedReads = (count: number) => {
      const calls = f.calls
        .slice(baseline)
        .filter(
          (call) =>
            !['scheduled.list', 'conversation.models.read', 'scheduled.branch'].includes(
              call.method,
            ),
        );
      const writes = calls.filter(({ method }) => method === 'draft.write');
      expect(writes).toEqual([
        expect.objectContaining({
          sessionId: 'a',
          generation: 1,
          revision: 1,
          content: 'unsaved original\n雪🙂',
        }),
      ]);
      const reads = calls.filter(({ method }) => method !== 'draft.write');
      expect(
        reads.filter(
          ({ method }) =>
            ![
              'select',
              'input.models.read',
              'messages',
              'draft.read',
              'messages.close',
              'outputs.sources',
              'background.open',
              'background.close',
            ].includes(method),
        ),
      ).toEqual([]);
      const pages = reads.filter((call) => call.method === 'messages');
      expect(pages).toHaveLength(count);
      for (const page of pages) {
        const readId = page.readId;
        if (!readId) throw Error('expected_history_calibration');
        expect(page).toMatchObject({
          method: 'messages',
          generation: 1,
          sessionId: 'a',
          expectedStoreId: 'store',
          afterSeq: '0',
          upperSeq: '0',
          limit: 200,
        });
        expect(
          reads.filter((call) => call.method === 'messages.close' && call.readId === readId),
        ).toEqual([{ method: 'messages.close', generation: 1, readId }]);
      }
      expect(reads.filter((call) => call.method === 'input.models.read')).toHaveLength(count);
      for (const read of reads.filter((call) => call.method === 'background.open')) {
        expect(read).toMatchObject({ generation: 1, surface: 'environment' });
        expect(
          reads.filter((call) => call.method === 'background.close' && call.readId === read.readId),
        ).toEqual([{ ...read, method: 'background.close' }]);
      }
      expect(
        reads
          .filter((call) => call.method === 'select')
          .every(({ sessionId }) => sessionId === 'a'),
      ).toBe(true);
      expect(
        reads
          .filter((call) => call.method === 'outputs.sources')
          .every(({ scope }) => scope.storeId === 'store' && scope.sessionId === 'a'),
      ).toBe(true);
    };
    await f.click('定时任务');
    expect(f.host.querySelector('.primary-navigation [aria-current="page"]')?.textContent).toBe(
      '定时任务',
    );
    expect(f.host.querySelector('[aria-label="工作台"]')).toBeNull();
    expect(input()).toBeNull();
    expect(f.host.querySelector('#native-session-tools')).toBeNull();
    expect(f.selected()).toBe('a');
    await f.click('新建');
    const editor = f.host.querySelector<HTMLFormElement>('.scheduled-editor')!;
    expect(editor).not.toBeNull();
    expect(f.host.querySelector('.scheduled-tasks-page')).not.toBeNull();
    expect(editor.closest('[role="dialog"]')?.querySelector('h2')?.textContent).toBe(
      '新建定时任务',
    );
    await f.edit(editor.querySelector<HTMLInputElement>('[name="name"]')!, '原页面草稿');
    await f.edit(editor.querySelector<HTMLTextAreaElement>('[name="prompt"]')!, '检查提交\n🙂');
    await act(async () => editor.querySelector<HTMLButtonElement>('[aria-label="项目"]')!.click());
    const menu = f.host.querySelector('.project-search-menu')!;
    expect(
      [...menu.querySelectorAll('.project-search-option')].map((item) => item.textContent),
    ).toEqual(['Actual Workspace', 'Empty Workspace']);
    await f.edit(menu.querySelector('input')!, 'empty');
    expect(menu.querySelectorAll('.project-search-option')).toHaveLength(1);
    expect(menu.textContent).not.toContain('添加项目');
    await act(async () =>
      menu.querySelector<HTMLButtonElement>('[title="Empty Workspace"]')!.click(),
    );
    expect(editor.querySelector('[aria-label="项目"]')!.textContent).toBe('Empty Workspace');
    expect(editor.querySelector('[aria-label="更多设置"]')).toBeNull();
    expect(editor.querySelector('[aria-label="运行位置"]')).toBeNull();
    expect(editor.querySelector('[data-model-trigger]')!.textContent).toBe('选择模型');
    expect(f.button('创建')!.disabled).toBe(true);
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    await act(async () => editor.querySelector<HTMLElement>('[data-model-trigger]')!.click());
    await act(async () =>
      [...f.host.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent === 'model')!
        .click(),
    );
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    expect(editor.querySelector('[data-model-trigger]')!.getAttribute('aria-label')).toBe(
      '模型：model，思考程度：中',
    );
    expect(f.host.querySelector('.model-group-heading .provider-symbol-codex svg')).not.toBeNull();
    expect(f.host.querySelector('.model-effort-panel')).not.toBeNull();
    await act(async () => {
      f.host
        .querySelector('.model-effort-popover')!
        .dispatchEvent(new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(() => nextDesktopPresentation(f.dom));
    expect(editor.querySelector('select')).toBeNull();
    await act(async () =>
      editor
        .querySelector('[aria-label="重复频率"]')!
        .dispatchEvent(
          new f.dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }),
        ),
    );
    await act(async () =>
      [...f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
        .find((item) => item.textContent === '每周')!
        .click(),
    );
    expect(editor.querySelector('button[aria-label="运行星期：星期一"]')?.textContent).toBe(
      '星期一',
    );
    expect(editor.querySelector<HTMLInputElement>('[name="name"]')?.defaultValue).toBe(
      '原页面草稿',
    );
    expect(editor.querySelector<HTMLTextAreaElement>('[name="prompt"]')?.defaultValue).toBe(
      '检查提交\n🙂',
    );
    expect(f.button('创建')!.disabled).toBe(false);
    expect(
      editor.querySelector('.scheduled-time-controls button[aria-label="时区"]')?.textContent,
    ).toBe('跟随系统');
    expect(editor.querySelector('button[aria-label="错过运行时"]')).toBeNull();
    expect(f.host.querySelector('.scheduled-page')!.textContent).not.toContain(
      '仅在应用运行时执行',
    );
    expect(f.calls.slice(baseline).map((call) => call.method)).toEqual([
      'scheduled.list',
      'conversation.models.read',
      'scheduled.branch',
      'scheduled.branch',
    ]);
    expect(
      Array.from(document.querySelectorAll('button')).some((button) =>
        /返回新对话|返回会话/.test(button.textContent ?? ''),
      ),
    ).toBe(false);
    await f.click('Original A');
    expect(promptValue(input())).toBe('unsaved original\n雪🙂');
    expectResumedReads(1);
    await f.click('定时任务');
    await f.click('Original A');
    expect(promptValue(input())).toBe('unsaved original\n雪🙂');
    expectResumedReads(2);
    await f.click('定时任务');
    await f.click('Other B');
    expectOtherDraftPending();
    await act(async () => f.otherDraftRequested);
    expect(f.selected()).toBe('b');
    expectOtherDraftPending();
    await act(async () => f.releaseOtherDraft());
    expect(promptValue(input())).toBe('saved other');
    expect(
      f.calls.filter((call) => call.method === 'draft.read' && call.sessionId === 'b'),
    ).toEqual([{ method: 'draft.read', generation: 1, sessionId: 'b' }]);
    expect(
      f.calls
        .filter((call) => call.method === 'select')
        .map((call) => ('sessionId' in call ? call.sessionId : '')),
    ).toEqual(['a', 'a', 'b']);
    expect(outputQueries()).toEqual([]);
    await f.click('显示会话摘要');
    expect(f.host.querySelector('[aria-label="输出"]')?.textContent).toContain('Report b.txt');
    expect(outputQueries()).toEqual([
      expect.objectContaining({ generation: 1, scope: { storeId: 'store', sessionId: 'b' } }),
    ]);
    await f.click('隐藏会话摘要');
    await f.click('定时任务');
    await f.click('Other B');
    expect(promptValue(input())).toBe('saved other');
    if (f.button('显示会话摘要')) await f.click('显示会话摘要');
    expect(f.host.querySelector('[aria-label="输出"]')?.textContent).toContain('Report b.txt');
    expect(outputQueries()).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a late creation receipt cannot replace the scheduled page or the original selected draft', async () => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const originalSelections = f.calls.filter((call) => call.method === 'select').length;
    await f.click('在 Actual Workspace 中新建对话');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
    await f.edit(
      f.host.querySelector<HTMLTextAreaElement>('[aria-label="新对话草稿"]')!,
      'first new input',
    );
    expect(f.button('发送首条消息')!.disabled).toBe(true);
    await f.chooseModel();
    await f.click('发送首条消息');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    await f.click('定时任务');
    await act(async () => f.releaseCreation());
    expect(f.host.querySelector('.scheduled-tasks-page')).not.toBeNull();
    expect(f.selected()).toBe('a');
    expect(f.calls.filter((call) => call.method === 'select')).toHaveLength(originalSelections);
    await f.click('Original A');
    expect(
      promptValue(
        f.host.querySelector<HTMLElement>('[role="textbox"][aria-label="当前会话私有草稿"]'),
      ),
    ).toBe('saved original');
    expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    expect(f.calls.filter((call) => call.method === 'createSession')).toHaveLength(0);
  } finally {
    f.releaseCreation();
    await f.close();
  }
});

test('opening a scheduled result selects its original Run model and effort even after editing the task', async () => {
  const scheduledId = 'a'.repeat(64);
  const sessionId = `st_s_${scheduledId}`;
  const f = fixture(false, {
    id: 'true-run',
    sessionId,
    originStoreId: 'store',
    originCommandId: `st_r_${scheduledId}`,
    status: 'completed',
    isActive: false,
    createdAt: 1,
    finishedAt: 2,
    reason: null,
    configuration: {
      modelId: 'run-model',
      snapshot: {
        version: 1,
        digest: 'd'.repeat(64),
        configuration: {
          models: [
            { id: 'run-model', provider: 'compatible', options: { reasoningEffort: 'high' } },
          ],
        },
      },
    },
  });
  f.dom.window.localStorage.setItem('kite.desktop.summary-visibility', 'closed');
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    expect(f.host.querySelector('[data-model-trigger]')?.textContent).toBe('选择模型');
    await f.click('定时任务');
    await act(async () => f.host.querySelector<HTMLButtonElement>('.scheduled-card-open')!.click());
    await f.click('打开会话');
    expect(f.selected()).toBe(sessionId);
    expect(f.host.querySelector('[data-model-trigger]')?.textContent).toContain('Scheduled Model');
    expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('高');
    expect(f.calls.filter((call) => call.method === 'outputs.query')).toEqual([]);
    await f.chooseModel();
    expect(f.host.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toBe(
      '模型：model，思考程度：中',
    );
  } finally {
    await f.close();
  }
});

test('a missing scheduled result keeps the task page and exposes the navigation error', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('定时任务');
    const entry = f.host.querySelector<HTMLButtonElement>('.scheduled-card-open')!;
    await act(async () => entry.click());
    await f.click('打开会话');
    expect(f.host.querySelector('.scheduled-tasks-page')).not.toBeNull();
    expect(f.host.querySelector('.scheduled-history-row [role="alert"]')?.textContent).toContain(
      '暂时无法打开这次运行的会话，请重试。',
    );
    expect(f.host.querySelector('.scheduled-card [role="alert"]')).toBeNull();
    expect(f.button('打开会话')?.disabled).toBe(false);
    expect(
      f.calls.filter((call) => call.method === 'select' && call.sessionId === 'missing'),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});
