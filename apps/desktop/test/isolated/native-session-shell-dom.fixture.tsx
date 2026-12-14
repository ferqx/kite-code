import { expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeDraft, NativeRequest } from '../../src/native-bridge';
import type {
  NativeSessionSearchAction,
  NativeSessionSearchBridge,
  NativeSessionSearchPresentation,
} from '../../src/native-session-search-bridge';
import { isNativeSessionSearchPresentation } from '../../src/native-session-search-bridge';
import { loadNativeDesktop } from '../native-desktop.fixture';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  setPromptText,
} from '../native-page-dom.fixture';
import { sessionSwitchBridge } from '../session-switch-bridge.fixture';

const { createRoot, NativeDesktop } = await loadNativeDesktop();

export function fixture(
  options?: Parameters<typeof sessionSwitchBridge>[0],
  diagnostics = false,
  url = 'http://localhost',
  nativeWindow = false,
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url,
    pretendToBeVisual: true,
  });
  Object.defineProperty(dom.window.navigator, 'language', { value: 'zh-CN' });
  if (nativeWindow) dom.window.document.documentElement.dataset.platform = 'windows';
  const restore = prepareDesktopDom(dom);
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
  const control = sessionSwitchBridge(options);
  const request = control.bridge.request.bind(control.bridge);
  let preparationDraft: NativeDraft = {
    id: 'new-conversation',
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
    revision: 0,
    content: '',
  };
  control.bridge.request = async (input) => {
    if (input.method === 'settings.plugins.list') {
      control.requests.push(input);
      return { kind: 'settings.plugins.list', plugins: [] };
    }
    if (input.method === 'settings.userMcp.read') {
      control.requests.push(input);
      return {
        kind: 'settings.userMcp',
        observationId: 1,
        storeId: 'store',
        canWrite: true,
        errors: [],
        sources: [],
      };
    }
    if (input.method === 'settings.userMcp.close') {
      control.requests.push(input);
      return null;
    }
    if (
      (input.method === 'draft.read' || input.method === 'draft.write') &&
      input.sessionId === 'new-conversation'
    ) {
      control.requests.push(input);
      if (input.method === 'draft.write') {
        if (input.revision !== preparationDraft.revision) throw Error('draft_revision_conflict');
        preparationDraft = {
          ...preparationDraft,
          content: input.content,
          revision: preparationDraft.revision + 1,
        };
      }
      return preparationDraft;
    }
    return request(input);
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: control.bridge });
  let searchState: NativeSessionSearchPresentation | undefined;
  let searchListener: ((action: NativeSessionSearchAction) => void) | undefined;
  const searchBridge: NativeSessionSearchBridge = {
    present(state, opening) {
      expect(isNativeSessionSearchPresentation(state)).toBe(true);
      expect(opening).toBe(!searchState);
      searchState = state;
    },
    close(id) {
      if (searchState?.requestId === id) searchState = undefined;
    },
    watchActions(listener) {
      searchListener = listener;
      return () => {
        searchListener = undefined;
      };
    },
  };
  Object.defineProperty(dom.window, 'kiteNativeSessionSearch', { value: searchBridge });
  const host = dom.window.document.getElementById('root')!;
  let root = createRoot(host);
  const query = <T extends Element = HTMLElement>(selector: string) =>
    host.querySelector<T>(selector)!;
  const querySearchTrigger = () => query<HTMLButtonElement>('[aria-label="搜索会话"]');
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 80 && !check(); i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    expect(check()).toBe(true);
  };
  const click = async (id: string) => {
    await act(async () => {
      [...host.querySelectorAll('button')]
        .find((button) => button.textContent === `Session ${id.toUpperCase()}`)!
        .click();
    });
    await act(async () => nextDesktopPresentation(dom));
  };
  const ready = async (id: string) =>
    until(() => {
      const permission = query<HTMLButtonElement>('[data-permission-trigger]'),
        model = query<HTMLButtonElement>('[data-model-trigger]');
      return !!(
        query('.breadcrumb strong')?.textContent === `Session ${id.toUpperCase()}` &&
        permission &&
        !permission.disabled &&
        model &&
        !model.disabled &&
        !query('[data-presentation-pending]')
      );
    });
  return {
    ...control,
    dom,
    host,
    get searchState() {
      return searchState;
    },
    async search(query: string) {
      if (!searchState) await act(async () => querySearchTrigger().click());
      await act(async () =>
        searchListener!({
          requestId: searchState!.requestId,
          type: 'query',
          query,
          page: 0,
        }),
      );
    },
    async pickSearch() {
      const state = searchState!;
      const id = state.rows[0]?.session.sessionId;
      if (!id) return;
      await act(async () =>
        searchListener!({
          requestId: state.requestId,
          type: 'select',
          resultId: state.resultId,
          sessionId: id,
          query: state.query,
          page: state.resultPage,
        }),
      );
      await act(async () => nextDesktopPresentation(dom));
    },
    async closeSearch() {
      await act(async () => searchListener!({ type: 'close', requestId: searchState!.requestId }));
    },
    query,
    until,
    click,
    ready,
    async render() {
      await act(async () =>
        root.render(<NativeDesktop testDiagnostics={diagnostics} nativeWindow={nativeWindow} />),
      );
      await click('a');
      await ready('a');
    },
    async startPreparation() {
      await act(async () => root.render(<NativeDesktop />));
      await until(
        () =>
          !!query('.new-conversation-page .composer') &&
          query<HTMLTextAreaElement>('[aria-label="新对话草稿"]')?.readOnly === false,
      );
    },
    async restart() {
      await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(<NativeDesktop />));
      await click('a');
      await ready('a');
    },
    edit: async (value: string) =>
      act(async () => {
        await setPromptText(query('.composer [role="textbox"]'), value);
      }),
    release: async (phase: string) => act(async () => control.release(phase)),
    resume: async () => act(async () => control.resume()),
    refresh: async (value: boolean) => act(async () => control.refresh(value)),
    fail: async (value: boolean) => act(async () => control.fail(value)),
    async close() {
      await act(async () => root.unmount());
      await new Promise((resolve) => setTimeout(resolve, 0));
      dom.window.close();
      restore();
      Object.assign(globalThis, prior);
    },
  };
}

export const businessMethods = new Set([
  'caller.prepare',
  'caller.submit',
  'permission.mode',
  'permission.trust',
  'submit',
  'conversation.create',
  'conversation.send',
  'permission.prepare',
  'permission.submit',
  'input.prepare',
  'input.submit',
  'background.stop',
  'draft.write',
]);

export function expectDraftOnly(
  requests: readonly NativeRequest[],
  sessionId: string,
  content: string,
) {
  expect(requests.filter((request) => businessMethods.has(request.method))).toEqual([
    expect.objectContaining({ method: 'draft.write', generation: 1, sessionId, content }),
  ]);
}
