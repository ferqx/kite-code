import { expect } from 'bun:test';
import type { Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeDirectory,
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeState,
} from '../../../src/native-bridge';
import { loadNativeDesktop } from '../../native-desktop.fixture';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  promptValue,
} from '../../native-page-dom.fixture';

const { createRoot, NativeDesktop } = await loadNativeDesktop();

export async function until(check: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    });
  expect(check()).toBe(true);
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}
export const sessions: Session[] = ['a', 'b'].map((id) => ({
  id,
  workspaceId: 'w',
  rootSessionId: id,
  parentSessionId: null,
  title: id === 'a' ? 'Original A' : 'Other B',
  controlRevision: '0',
  contextSelectionId: `context-${id}`,
  nextSeq: '0',
  deletedAt: null,
}));
export const directory: NativeDirectory = {
  storeId: 'store',
  workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
  sessions,
};

export function fixture(
  override: (request: NativeRequest) => NativeResult | Promise<NativeResult> | undefined,
  browser = false,
  callers: () => readonly NativeCallerMetadata[] = () => [],
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreLayout = prepareDesktopDom(dom, { browserPanelIntersects: browser });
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
  let selected = 'a';
  const calls: NativeRequest[] = [];
  const listeners = new Set<(event: NativeEvent) => void>();
  const snapshot = (): NativeState => ({
    generation: 1,
    callerSubmissions: callers(),
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    selection: {
      viewGeneration: selected === 'a' ? 1 : 2,
      viewSelection: selected === 'a' ? 1 : 2,
      canReadExtensions: browser,
      canInvokeExtensions: browser,
      canReadModelOutput: false,
      storeId: 'store',
      session: sessions.find((session) => session.id === selected)!,
      runs: [],
      executions: [],
      interactions: [],
      interactionsAfterId: null,
    },
  });
  const draftVersions = new Map<string, { revision: number; content: string }>();
  const bridge: NativeBridge = {
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async request(request) {
      calls.push(request);
      const replacement = override(request);
      if (replacement !== undefined) return replacement;
      switch (request.method) {
        case 'attach':
          // These cases exercise an explicit sidebar selection. A restored A
          // would make startup await the deliberately held select/draft read
          // before it can read the directory and expose that sidebar.
          return { ...snapshot(), selection: undefined };
        case 'state':
          return snapshot();
        case 'directory':
          return directory;
        case 'select':
          selected = request.sessionId;
          return snapshot();
        case 'messages':
          return { messages: [], nextAfterSeq: null, highWaterSeq: '0' };
        case 'draft.read':
        case 'draft.write': {
          const saved = draftVersions.get(request.sessionId) ?? {
            revision: 1,
            content:
              request.sessionId === 'new-conversation'
                ? ''
                : request.sessionId === 'a'
                  ? 'original text'
                  : 'other text',
          };
          if (request.method === 'draft.write') {
            if (request.revision !== saved.revision) throw Error('draft_revision_conflict');
            saved.revision++;
            saved.content = request.content;
            draftVersions.set(request.sessionId, saved);
          }
          return {
            id: request.sessionId,
            storeId: 'store',
            workspaceId: request.sessionId === 'new-conversation' ? 'new-conversation' : 'w',
            rootSessionId: request.sessionId,
            ...saved,
          };
        }
        case 'conversation.branch':
          return {
            kind: 'conversation.branch',
            storeId: 'store',
            workspaceId: 'w',
            repository: false,
            branches: [],
            label: '本地目录',
          };
        case 'conversation.models.read':
        case 'input.models.read':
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
                provider: 'compatible',
                model: 'Model',
                enabled: true,
                configured: true,
                diagnostics: [],
                reasoningEffortChoices: ['medium'],
              },
            ],
          };
        default:
          return null;
      }
    },
  };
  Object.assign(dom.window, { kiteNative: bridge });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const click = (name: string) =>
    act(async () => {
      const button = [...dom.window.document.querySelectorAll('button')].find(
        (candidate) =>
          candidate.textContent === name || candidate.getAttribute('aria-label') === name,
      );
      expect(button).toBeDefined();
      button!.click();
      if (button!.classList.contains('session-row')) await nextDesktopPresentation(dom);
    });
  return {
    dom,
    calls,
    click,
    snapshot,
    async chooseModel() {
      await act(async () => nextDesktopPresentation(dom));
      await until(() => {
        const trigger =
          dom.window.document.querySelector<HTMLButtonElement>('[data-model-trigger]');
        return !!trigger && !trigger.disabled && trigger.dataset.readGated !== 'true';
      });
      await click('选择模型');
      await until(() => !!dom.window.document.querySelector('[aria-label^="选择模型，当前 "]'));
      await act(async () =>
        dom.window.document
          .querySelector<HTMLButtonElement>('[aria-label^="选择模型，当前 "]')!
          .click(),
      );
      await until(() => !!dom.window.document.querySelector('[aria-label="选择模型 model"]'));
      await act(async () =>
        dom.window.document.querySelector<HTMLElement>('[aria-label="选择模型 model"]')!.click(),
      );
      await act(async () => {
        dom.window.document
          .querySelector('[aria-label="模型与思考程度"]')!
          .dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
    },
    async render(testDiagnostics = false, expectStartupFailure = false) {
      await act(async () => root.render(<NativeDesktop testDiagnostics={testDiagnostics} />));
      if (!expectStartupFailure)
        await until(
          () =>
            calls.some((request) => request.method === 'directory') &&
            [...dom.window.document.querySelectorAll('button.session-row')].some(
              (button) => button.textContent === 'Original A',
            ),
        );
    },
    notify: (event: NativeEvent = { generation: 1, kind: 'changed' }) =>
      act(async () => {
        for (const listener of listeners) listener(event);
      }),
    assertOther() {
      expect(
        [...dom.window.document.querySelectorAll('.session-header strong')].some(
          (heading) => heading.textContent === 'Other B',
        ),
      ).toBe(true);
      expect(
        promptValue(
          dom.window.document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]'),
        ),
      ).toBe('other text');
      expect(dom.window.document.querySelector('[role="alertdialog"]') === null).toBe(true);
      expect(dom.window.document.querySelector('.native-toast [role="status"]')).toBeNull();
    },
    async close() {
      await act(async () => root.unmount());
      // FocusScope enqueues its unmount event with setTimeout(0). Wait on that same FIFO timer
      // queue before releasing this Event realm; Bun.sleep(0) only yields a microtask.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      dom.window.close();
      restoreLayout();
      Object.assign(globalThis, prior);
    },
  };
}
