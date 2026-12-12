import { expect, test } from 'bun:test';
import type { Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBridge,
  NativeConversationResult,
  NativeDraft,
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
const previous = {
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
Object.assign(globalThis, previous);
bootstrap.window.close();

test('actual React DOM keeps the new selected view when an original creation receipt arrives late; no draft is moved', async () => {
  const dom = new JSDOM('<div id="test-root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreLayoutGlobals = prepareDesktopDom(dom);
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  let selected = 'a',
    release!: (value: NativeConversationResult) => void,
    posts = 0,
    submitted: Extract<NativeRequest, { method: 'conversation.send' }> | undefined;
  const creation = new Promise<NativeConversationResult>((r) => {
    release = r;
  });
  const sessions = ['a', 'b'].map((id) => ({
    id,
    workspaceId: 'w',
    rootSessionId: id,
    parentSessionId: null,
    title: id === 'a' ? 'Original A' : 'Other B',
    nextSeq: '0',
    deletedAt: null,
  })) as Session[];
  let preparationDraft: NativeDraft = {
    id: 'new-conversation',
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
    content: '',
    revision: 0,
  };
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
      session: sessions.find((s) => s.id === selected)!,
      runs: [],
      executions: [],
      interactions: [],
      interactionsAfterId: null,
    },
  });
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(input) {
      if (input.method === 'attach' || input.method === 'state') return state();
      if (input.method === 'directory')
        return {
          storeId: 'store',
          workspaces: [
            { id: 'w', name: 'Workspace', rootUri: 'file:///workspace' },
          ] as import('@kite-ai/client').Workspace[],
          sessions,
        };
      if (input.method === 'select') {
        selected = input.sessionId;
        return state();
      }
      if (input.method === 'messages')
        return { messages: [], nextAfterSeq: null, highWaterSeq: '0' };
      if (input.method === 'draft.read' && input.sessionId === 'new-conversation')
        return preparationDraft;
      if (input.method === 'draft.read')
        return {
          id: input.sessionId,
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: input.sessionId,
          revision: 1,
          content: input.sessionId === 'a' ? 'original text' : 'other text',
        } as NativeDraft;
      if (input.method === 'draft.write' && input.sessionId === 'new-conversation') {
        expect(input.workspaceId).toBe('w');
        expect(input.revision).toBe(preparationDraft.revision);
        preparationDraft = {
          ...preparationDraft,
          revision: preparationDraft.revision + 1,
          content: input.content,
        };
        return preparationDraft;
      }
      if (input.method === 'conversation.branch')
        return {
          kind: 'conversation.branch',
          storeId: 'store',
          workspaceId: 'w',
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
          models: [{ id: 'model', enabled: true, configured: true, diagnostics: [] }],
        };
      if (input.method === 'conversation.send') {
        submitted = input;
        posts++;
        return creation;
      }
      return null;
    },
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge });
  const root = createRoot(dom.window.document.getElementById('test-root')!);
  const click = async (name: string) =>
    act(async () => {
      const button = [...dom.window.document.querySelectorAll('button')].find(
        (b) => b.textContent === name || b.getAttribute('aria-label') === name,
      )!;
      expect(button).toBeDefined();
      button.click();
      if (button.classList.contains('session-row') || name === '在 Workspace 中新建对话')
        await nextDesktopPresentation(dom);
    });
  const preparation = () =>
    dom.window.document.querySelector<HTMLTextAreaElement>(
      '[role="textbox"][aria-label="新对话草稿"]',
    )!;
  const chooseModel = async () => {
    await act(async () => {
      const trigger = preparation()
        .closest('form')!
        .querySelector<HTMLButtonElement>('[data-model-trigger]')!;
      expect(trigger.disabled).toBe(false);
      trigger.click();
    });
    await act(async () => {
      dom.window.document
        .querySelector<HTMLButtonElement>('[aria-label^="选择模型，当前 "]')!
        .click();
    });
    await act(async () => {
      const model = dom.window.document.querySelector<HTMLElement>('[aria-label="选择模型 model"]');
      expect(model).not.toBeNull();
      model!.click();
    });
    await act(async () =>
      dom.window.document
        .querySelector('[aria-label="模型与思考程度"]')!
        .dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(dom.window.document.querySelector('[aria-label="模型与思考程度"]')).toBeNull();
  };
  try {
    await act(async () => root.render(<NativeDesktop testDiagnostics />));
    const selectedComposer = () =>
      dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]');
    await click('Original A');
    expect(promptValue(selectedComposer())).toBe('original text');
    await click('在 Workspace 中新建对话');
    expect(posts).toBe(0);
    expect(preparation().readOnly).toBe(false);
    await act(async () => {
      await setPromptText(preparation(), 'first prepared message');
    });
    expect(promptValue(preparation())).toBe('first prepared message');
    expect(
      [...dom.window.document.querySelectorAll('button')].find(
        (button) => button.getAttribute('aria-label') === '发送首条消息',
      )!.disabled,
    ).toBe(true);
    await chooseModel();
    await click('发送首条消息');
    expect(posts).toBe(1);
    expect(submitted?.preparationRevision).toBe(preparationDraft.revision);
    expect(preparationDraft.content).toBe('first prepared message');
    await click('Other B');
    expect(promptValue(selectedComposer())).toBe('other text');
    await act(async () =>
      release({
        kind: 'conversation',
        commandId: submitted!.intent.commandId,
        phase: 'accepted',
        stage: 'input',
        creation: { phase: 'created', input: submitted!.creation },
      }),
    );
    expect(
      [...dom.window.document.querySelectorAll('.session-header strong')].some(
        (heading) => heading.textContent === 'Other B',
      ),
    ).toBe(true);
    expect(selected).toBe('b');
    expect(posts).toBe(1);
    expect(promptValue(selectedComposer())).toBe('other text');
    const composer = selectedComposer(),
      conversation = dom.window.document.querySelector('[aria-label="会话消息"]');
    expect(composer).not.toBeNull();
    expect(conversation).not.toBeNull();
    await click('会话工具');
    expect(dom.window.document.querySelector('#native-session-tools')).not.toBeNull();
    expect(dom.window.document.querySelector('[aria-label="会话消息"]')).toBe(conversation);
    await act(async () =>
      (
        dom.window.document
          .querySelector('#native-session-tools')!
          .closest('aside')!
          .querySelector('.right-sidebar-close') as HTMLButtonElement
      ).click(),
    );
    expect(dom.window.document.querySelector('#native-session-tools')).toBeNull();
    expect(dom.window.document.querySelector('[aria-label="会话消息"]')).toBe(conversation);
    expect(selectedComposer()).toBe(composer);
    expect(promptValue(selectedComposer())).toBe('other text');
    expect(posts).toBe(1);
  } finally {
    if (submitted)
      release({
        kind: 'conversation',
        commandId: submitted.intent.commandId,
        phase: 'unknown',
        stage: 'create',
      });
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    restoreLayoutGlobals();
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});
