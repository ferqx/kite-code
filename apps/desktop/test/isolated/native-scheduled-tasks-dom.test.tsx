import { expect, test } from 'bun:test';
import type { Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBridge,
  NativeConversationResult,
  NativeRequest,
  NativeState,
} from '../../src/native-bridge';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  promptValue,
  setPromptText,
} from '../native-page-dom.fixture';

const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const priorBootstrap = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
const { NativeDesktop } = await import('../../src/native');
Object.assign(globalThis, priorBootstrap);
bootstrap.window.close();

function fixture(failedResult = false) {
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
  const sessions: Session[] = ['a', 'b', 'orphan'].map((id) => ({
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
  const state = (): NativeState => ({
    generation: 1,
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    selection: {
      viewGeneration: 1,
      canReadModelOutput: false,
      storeId: 'store',
      session: sessions.find((session) => session.id === selected)!,
      runs: [],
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
      if (input.method === 'conversation.branch')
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
              enabled: true,
              configured: true,
              diagnostics: [],
              reasoningEffortChoices: ['medium'],
            },
          ],
        };
      // The ordinary conversation owns these reads before opening Scheduled Tasks.
      // Return a valid empty catalogue so missing fixture data cannot schedule retries.
      if (input.method === 'outputs.sources')
        return { kind: 'outputs.sources', scope: input.scope, sources: [] };
      if (input.method === 'outputs.query')
        return {
          kind: 'outputs.page',
          page: { scope: input.scope, revision: '0', items: [], collections: [] },
        };
      if (input.method === 'scheduled.list') {
        const task = {
          id: 'task',
          name: 'Failed creation',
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
          tasks: failedResult ? [task] : [],
          runs: failedResult
            ? [
                {
                  id: 'run',
                  taskId: 'task',
                  occurrenceAt: 1,
                  sessionId: 'missing',
                  createCommandId: 'create',
                  startCommandId: 'start',
                  status: 'failed',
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
        host.querySelector<HTMLButtonElement>('[aria-label^="选择模型，当前 "]')!.click();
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
    f.host.querySelector<HTMLElement>('[role="textbox"][aria-label="当前会话私有草稿"]');
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.edit(input()!, 'unsaved original\n雪🙂');
    const baseline = f.calls.length;
    const expectResumedReads = (count: number) => {
      const calls = f.calls
        .slice(baseline)
        .filter((call) => !['scheduled.list', 'conversation.models.read'].includes(call.method));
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
              'outputs.query',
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
      expect(
        reads
          .filter((call) => call.method === 'select')
          .every(({ sessionId }) => sessionId === 'a'),
      ).toBe(true);
      const outputReads = reads.filter(
        (call) => call.method === 'outputs.sources' || call.method === 'outputs.query',
      );
      expect(
        outputReads.every(
          ({ scope, generation }) =>
            scope.storeId === 'store' && scope.sessionId === 'a' && generation === 1,
        ),
      ).toBe(true);
      for (const method of ['outputs.sources', 'outputs.query'])
        expect(outputReads.filter((call) => call.method === method).length).toBeLessThanOrEqual(
          count,
        );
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
    expect(editor.closest('aside')?.getAttribute('aria-label')).toBe('新建定时任务');
    await f.edit(editor.querySelector<HTMLInputElement>('[aria-label="名称"]')!, '原页面草稿');
    await f.edit(
      editor.querySelector<HTMLTextAreaElement>('[aria-label="定时任务说明"]')!,
      '检查提交\n🙂',
    );
    await act(async () =>
      editor
        .querySelector('[aria-label="项目"]')!
        .dispatchEvent(
          new f.dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }),
        ),
    );
    expect(
      [...editor.querySelectorAll('[role="menuitemradio"]')].map((item) => item.textContent),
    ).toEqual(['Actual Workspace', 'Empty Workspace']);
    await act(async () =>
      [...editor.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
        .find((item) => item.textContent === 'Empty Workspace')!
        .click(),
    );
    expect(editor.querySelector('[aria-label="项目"]')!.textContent).toBe('Empty Workspace');
    expect(editor.querySelector('[data-model-trigger]')!.textContent).toBe('model');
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
    expect(editor.querySelector<HTMLInputElement>('[aria-label="星期一"]')?.checked).toBe(true);
    expect(editor.querySelector<HTMLInputElement>('[aria-label="名称"]')?.defaultValue).toBe(
      '原页面草稿',
    );
    expect(
      editor.querySelector<HTMLTextAreaElement>('[aria-label="定时任务说明"]')?.defaultValue,
    ).toBe('检查提交\n🙂');
    expect(f.button('创建')!.disabled).toBe(false);
    expect(editor.querySelector('[aria-label="时区"]')).toBeNull();
    expect(f.host.querySelector('.scheduled-page')!.textContent).not.toContain(
      '仅在应用运行时执行',
    );
    const duringEditor = f.calls.slice(baseline);
    // Saving the original draft can finish while the scheduled editor is open.
    // The resumed-read assertions still require one exact, original-session write.
    expect(duringEditor.filter((call) => call.method === 'draft.write').length).toBeLessThanOrEqual(
      1,
    );
    expect(
      duringEditor.filter((call) => call.method !== 'draft.write').map((call) => call.method),
    ).toEqual(['scheduled.list', 'conversation.models.read']);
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
    expect(input()).toBeNull();
    await act(async () => f.otherDraftRequested);
    expect(f.selected()).toBe('b');
    expect(input()).toBeNull();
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

test('a missing scheduled result keeps the task page and exposes the navigation error', async () => {
  const f = fixture(true);
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('定时任务');
    await f.click('打开会话');
    expect(f.host.querySelector('.scheduled-tasks-page')).not.toBeNull();
    expect(f.host.querySelector('.native-toast')?.textContent).toContain(
      '暂时无法打开这次运行的会话，请重试。',
    );
    expect(f.host.querySelector('.scheduled-card [role="alert"]')).toBeNull();
    await f.click('关闭提示');
    expect(f.host.querySelector('.native-toast')).toBeNull();
    expect(f.button('打开会话')?.disabled).toBe(false);
    expect(
      f.calls.filter((call) => call.method === 'select' && call.sessionId === 'missing'),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});
