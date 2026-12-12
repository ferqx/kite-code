import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeDraft, NativeRequest } from '../../src/native-bridge';
import type {
  NativeSessionSearchAction,
  NativeSessionSearchBridge,
  NativeSessionSearchPresentation,
} from '../../src/native-session-search-bridge';
import { isNativeSessionSearchPresentation } from '../../src/native-session-search-bridge';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  promptValue,
  setPromptText,
} from '../native-page-dom.fixture';
import { sessionSwitchBridge } from '../session-switch-bridge.fixture';

const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const originals = {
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
Object.assign(globalThis, originals);
bootstrap.window.close();

function fixture(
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

const businessMethods = new Set([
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

function expectDraftOnly(requests: readonly NativeRequest[], sessionId: string, content: string) {
  expect(requests.filter((request) => businessMethods.has(request.method))).toEqual([
    expect.objectContaining({ method: 'draft.write', generation: 1, sessionId, content }),
  ]);
}

test('a turn finishing in the visible current session never flashes a reminder while its receipt saves', async () => {
  const readTurns = new Map<string, string>();
  const f = fixture({ turnNotifications: true, readTurns });
  const row = () => f.query('[aria-label="Session A"]');
  const unread = () => !!row()?.querySelector('.session-unread-dot');
  const addedDots: Node[] = [];
  const observer = new window.MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (
          node instanceof window.Element &&
          (node.matches('.session-unread-dot') || node.querySelector('.session-unread-dot'))
        )
          addedDots.push(node);
  });
  try {
    await f.render();
    observer.observe(f.host, { childList: true, subtree: true });
    f.hold();
    await act(async () => f.setTurn('a', 'completed'));
    await f.until(() => f.pending('history') > 0 || f.pending('receipt') > 0);
    expect(unread()).toBe(false);
    expect(addedDots).toHaveLength(0);
    await f.release('history');
    await f.until(() => f.pending('receipt') > 0);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(readTurns.has('a')).toBe(false);
    expect(unread()).toBe(false);
    expect(addedDots).toHaveLength(0);
    await f.resume();
    await f.until(() => readTurns.has('a'));
    expect(unread()).toBe(false);
    expect(addedDots).toHaveLength(0);

    // Suppression is only presentation; a failed commit must restore the reminder.
    await act(async () => f.setTurn('a', 'running', 'next-a'));
    await act(async () => f.failReceipt(true));
    await act(async () => f.setTurn('a', 'failed', 'next-a'));
    await f.until(unread);
    expect(readTurns.get('a')).toBe(JSON.stringify(['run-a', 'completed']));
    await act(async () => f.failReceipt(false));
    await f.until(() => !unread());
    expect(readTurns.get('a')).toBe(JSON.stringify(['next-a', 'failed']));
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toEqual([]);
  } finally {
    observer.disconnect();
    await f.close();
  }
});

test('leaving an on-screen completion or failing its history read restores the unsaved reminder', async () => {
  const readTurns = new Map<string, string>();
  const f = fixture({ turnNotifications: true, readTurns });
  const unread = (id: string) =>
    !!f.query(`[aria-label="Session ${id.toUpperCase()}"] .session-unread-dot`);
  try {
    await f.render();
    f.hold();
    await act(async () => f.setTurn('a', 'completed'));
    await f.until(() => f.pending('history') > 0);
    expect(unread('a')).toBe(false);
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expect(unread('a')).toBe(true);
    expect(readTurns.has('a')).toBe(false);
    await f.resume();
    await f.ready('b');
    expect(unread('a')).toBe(true);
    expect(readTurns.has('a')).toBe(false);

    await f.fail(true);
    await act(async () => f.setTurn('b', 'cancelled'));
    await f.until(() => unread('b'));
    expect(readTurns.has('b')).toBe(false);
    await f.fail(false);
    await f.until(() => !unread('b'));
    expect(readTurns.get('b')).toBe(JSON.stringify(['run-b', 'cancelled']));
    expect(unread('a')).toBe(true);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('terminal turn reminders survive failed reads and reopening, and clear only after visible reading', async () => {
  const f = fixture({ turnNotifications: true });
  const row = (id: string) => f.query(`[aria-label="Session ${id.toUpperCase()}"]`);
  const unread = (id: string) => !!row(id)?.querySelector('.session-unread-dot');
  try {
    await f.render();
    expect(f.host.querySelectorAll('.session-unread-dot')).toHaveLength(0);
    expect(row('b').querySelector('[aria-label="会话运行中"]')).not.toBeNull();
    await act(async () => f.setTurn('b', 'completed'));
    await f.until(() => unread('b'));
    expect(row('b').querySelector('[aria-label="会话运行中"]')).toBeNull();
    expect(row('b').getAttribute('aria-description')).toContain('有新结束的回复');
    await f.restart();
    expect(unread('b')).toBe(true);
    await f.edit('Keep private draft');
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expect(unread('b')).toBe(true);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    expect(unread('b')).toBe(true);
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    expect(unread('b')).toBe(true);
    await f.release('history');
    await f.ready('b');
    await f.until(() => f.pending('receipt') > 0);
    expect(unread('b')).toBe(true);
    await f.resume();
    await f.until(() => !unread('b'));
    await f.click('a');
    await f.ready('a');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Keep private draft');
    await f.restart();
    expect(unread('b')).toBe(false);
    await act(async () => f.setTurn('b', 'running', 'second-b'));
    await f.until(() => !!row('b').querySelector('[aria-label="会话运行中"]'));
    expect(unread('b')).toBe(false);
    await act(async () => f.setTurn('b', 'failed', 'second-b'));
    await f.until(() => unread('b'));
    await f.fail(true);
    await f.click('b');
    await f.until(() => !!f.query('.breadcrumb strong')?.textContent?.includes('Session B'));
    expect(unread('b')).toBe(true);
    await f.fail(false);
    await f.ready('b');
    await f.until(() => !unread('b'));
    // A hidden current session cannot consume the next terminal result.
    Object.defineProperty(f.host.ownerDocument, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    await act(async () => {
      f.host.ownerDocument.dispatchEvent(new window.Event('visibilitychange'));
      f.setTurn('b', 'cancelled', 'third-b');
    });
    await f.until(() => unread('b'));
    Object.defineProperty(f.host.ownerDocument, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => f.host.ownerDocument.dispatchEvent(new window.Event('visibilitychange')));
    await f.until(() => !unread('b'));
    expectDraftOnly(f.requests, 'a', 'Keep private draft');
  } finally {
    await f.close();
  }
});

test('a failed private database write retains the reminder until a later write commits', async () => {
  const f = fixture({ turnNotifications: true });
  const unread = () => !!f.query('[aria-label="Session B"] .session-unread-dot');
  try {
    await f.render();
    await act(async () => f.setTurn('b', 'interrupted'));
    await f.until(unread);
    await act(async () => f.failReceipt(true));
    await f.click('b');
    await f.ready('b');
    expect(unread()).toBe(true);
    await act(async () => f.failReceipt(false));
    await f.until(() => !unread());
    await f.click('a');
    await f.ready('a');
    expect(unread()).toBe(false);
    // Resuming the same Run changes its terminal fact and needs a fresh receipt.
    await act(async () => f.setTurn('b', 'running'));
    await act(async () => f.setTurn('b', 'completed'));
    await f.until(unread);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a new renderer origin restores the committed receipt and only a newer terminal turn lights again', async () => {
  const readTurns = new Map<string, string>();
  let f = fixture({ turnNotifications: true, readTurns }, false, 'http://127.0.0.1:31001');
  try {
    await f.render();
    await act(async () => f.setTurn('b', 'completed'));
    await f.until(() => !!f.query('[aria-label="Session B"] .session-unread-dot'));
    await f.click('b');
    await f.ready('b');
    await f.until(() => !f.query('[aria-label="Session B"] .session-unread-dot'));
    expect(readTurns.get('b')).toBe(JSON.stringify(['run-b', 'completed']));
    await f.close();
    f = fixture({ turnNotifications: true, readTurns }, false, 'http://127.0.0.1:31002');
    f.setTurn('b', 'completed');
    await f.render();
    expect(f.query('[aria-label="Session B"] .session-unread-dot')).toBeNull();
    await act(async () => f.setTurn('b', 'completed', 'new-b'));
    await f.until(() => !!f.query('[aria-label="Session B"] .session-unread-dot'));
  } finally {
    await f.close();
  }
});

test('a cold session starts its saved draft read while model preparation is still held', async () => {
  const f = fixture({ holdDraft: true });
  try {
    await f.render();
    await f.ready('a');
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    expect(f.pending('draft')).toBe(1);
    const editor = () => f.query('.composer [role="textbox"]');
    expect(promptValue(editor())).not.toBe('Draft B');
    await f.release('draft');
    expect(promptValue(editor())).not.toBe('Draft B');
    await act(async () => f.resume());
    await f.ready('b');
    expect(promptValue(editor())).toBe('Draft B');
  } finally {
    await f.close();
  }
});

test('a cached Session restores its own model, permission and draft before Main confirms while reads and writes remain revoked', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('b');
    await f.ready('b');
    await f.click('a');
    await f.ready('a');
    await f.edit('Local A');
    const permission = f.query<HTMLButtonElement>('[data-permission-trigger]'),
      model = f.query<HTMLButtonElement>('[data-model-trigger]'),
      attachment = f.query<HTMLButtonElement>('.composer-attach'),
      editor = f.query('.composer [role="textbox"]'),
      action = f.query<HTMLButtonElement>('.composer-actions button'),
      environment = f.query('.environment-information'),
      stop = f.query<HTMLButtonElement>('.background-execution-stop');
    expect(permission.textContent).toBe('自动审核');
    expect(stop.disabled).toBe(false);
    const reads = f.requests.filter((request) => request.method === 'input.models.read').length;
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expect(f.query('[data-permission-trigger]')).toBe(permission);
    expect(permission.textContent).toBe('完全访问');
    expect(permission.disabled).toBe(true);
    expect(promptValue(editor)).toBe('Draft B');
    expect((editor as HTMLTextAreaElement).readOnly).toBe(true);
    expect(editor.dataset.disabled).toBeUndefined();
    expect(f.query('.composer-actions button')).toBe(action);
    expect(action.disabled).toBe(true);
    expect(action.dataset.readGated).toBe('true');
    expect(f.query('.environment-information')).toBe(environment);
    expect(f.query<HTMLButtonElement>('.background-execution-stop')?.disabled).toBe(true);
    expect(environment.textContent).not.toContain('上次状态');
    expect(model.textContent).toContain('Model B');
    expect(attachment !== null).toBe(true);
    expect(f.query('.composer-attach') === attachment).toBe(true);
    expect(attachment.disabled).toBe(true);
    expect(f.requests.filter((request) => request.method === 'input.models.read')).toHaveLength(
      reads,
    );
    await act(async () => {
      permission.click();
      model.click();
      action.click();
      stop.click();
    });
    expectDraftOnly(f.requests, 'a', 'Local A');
    expect(f.host.querySelector('[role="menu"]')).toBeNull();
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    expect(f.query('[data-permission-trigger]')).toBe(permission);
    expect(permission.textContent).toBe('完全访问');
    expect(permission.disabled).toBe(true);
    expect(f.query('.composer [role="textbox"]')).toBe(editor);
    expect(promptValue(editor)).toBe('Draft B');
    expect(model.textContent).toContain('Model B');
    expect(model.disabled).toBe(true);
    expect(f.query('.composer-context-usage').getAttribute('aria-description')).toContain(
      '缓存命中率 30%',
    );
    expect(f.query<HTMLButtonElement>('.composer-actions button').dataset.readGated).toBe('true');
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    await f.release('history');
    await f.until(() => !permission.disabled);
    expect(model.disabled).toBe(false);
    await f.resume();
    await f.ready('b');
    expectDraftOnly(f.requests, 'a', 'Local A');
    await f.click('a');
    await f.ready('a');
    expect(promptValue(editor)).toBe('Local A');
  } finally {
    await f.close();
  }
});

test('a cold target waits for its saved draft before replacing the outgoing footer', async () => {
  const f = fixture({ holdDraft: true });
  const frames: { draft: string | undefined; model: string; action: string | null }[] = [];
  const record = () =>
    frames.push({
      draft: promptValue(f.query('.composer [role="textbox"]')),
      model: f.query('[data-model-trigger]').textContent ?? '',
      action: f.query('.composer-actions button').getAttribute('aria-label'),
    });
  const observer = new f.host.ownerDocument.defaultView!.MutationObserver(record);
  try {
    await f.render();
    observer.observe(f.host, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    record();
    const editor = f.query('.composer [role="textbox"]');
    const model = f.query('[data-model-trigger]');
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.release('models');
    await f.until(() => f.pending('draft') > 0);
    expect(promptValue(editor)).toBe('Draft A');
    expect(model.textContent).toContain('Model A');
    expect((editor as HTMLTextAreaElement).readOnly).toBe(true);
    expect(
      f.requests.some((request) => request.method === 'messages' && request.sessionId === 'b'),
    ).toBe(false);
    await f.release('draft');
    await f.until(() => f.pending('history') > 0);
    expect(promptValue(editor)).toBe('Draft B');
    expect(model.textContent).toContain('Model B');
    expect(
      f.query<HTMLButtonElement>('.composer-actions button').getAttribute('aria-label'),
    ).not.toBe('停止任务');
    await f.resume();
    await f.ready('b');
    expect(frames.some((frame) => frame.draft === 'Draft A')).toBe(true);
    expect(frames.some((frame) => frame.draft === 'Draft B')).toBe(true);
    expect(
      frames.every(
        (frame) =>
          (frame.draft === 'Draft A' && frame.model.includes('Model A')) ||
          (frame.draft === 'Draft B' && frame.model.includes('Model B')),
      ),
    ).toBe(true);
    expect(frames.some((frame) => frame.action === '停止任务')).toBe(false);
    expect(f.query('.composer [role="textbox"]') === editor).toBe(true);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
  } finally {
    observer.disconnect();
    await f.close();
  }
});

test('a departed cold draft read cannot publish its footer or replace the later Session draft', async () => {
  const f = fixture({ holdDraft: true });
  try {
    await f.render();
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.release('models');
    await f.until(() => f.pending('draft') > 0);
    await f.click('a');
    await f.until(() => f.pending('selection') > 0);
    await f.resume();
    await f.ready('a');
    expect(f.query('.breadcrumb strong').textContent).toBe('Session A');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft A');
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
  } finally {
    await f.close();
  }
});

for (const initialSelection of [false, true]) {
  test(`a cold conversation does not borrow another draft when leaving preparation (previous selection: ${initialSelection})`, async () => {
    const f = fixture({ initialSelection });
    const editor = () => f.query<HTMLTextAreaElement>('.composer [role="textbox"]');
    const expectColdTarget = (title: string) => {
      expect(f.query('.breadcrumb strong').textContent).toBe(title);
      expect(promptValue(editor()) ?? '').toBe('');
      expect(f.query('.conversation-loading') !== null).toBe(true);
      expect(f.query('[data-model-trigger]')?.textContent ?? '').not.toContain('Model A');
      expect(f.query<HTMLButtonElement>('.composer-actions button')?.disabled ?? true).toBe(true);
    };
    try {
      if (initialSelection) {
        await f.render();
        await act(async () =>
          [...f.host.querySelectorAll('button')]
            .find((button) => button.textContent === '新对话')!
            .click(),
        );
        await f.until(
          () => f.query<HTMLTextAreaElement>('[aria-label="新对话草稿"]')?.readOnly === false,
        );
      } else await f.startPreparation();
      await f.edit('New conversation private draft');
      await act(async () => nextDesktopPresentation(f.dom));
      await f.until(() => {
        const trigger = f.query<HTMLButtonElement>('[data-model-trigger]');
        return !trigger.disabled && trigger.dataset.readGated !== 'true';
      });
      const document = f.host.ownerDocument;
      await act(async () => f.query<HTMLButtonElement>('[data-model-trigger]').click());
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label^="选择模型，当前 "]')!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLElement>('[aria-label="选择模型 model-a"]')!.click(),
      );
      const send = f.query<HTMLButtonElement>('.composer-actions button');
      expect(send.disabled).toBe(false);
      expect(promptValue(editor())).toBe('New conversation private draft');
      f.hold();
      await f.click('b');
      await f.until(() => f.pending('selection') > 0);
      expectColdTarget('Session B');
      await act(async () => f.query<HTMLButtonElement>('.composer-actions button')?.click());
      expectDraftOnly(f.requests, 'new-conversation', 'New conversation private draft');
      const target = initialSelection ? 'b' : 'a';
      if (!initialSelection) {
        await f.click('a');
        await f.until(() => f.pending('selection') === 2);
        expectColdTarget('Session A');
      }
      await f.release('selection');
      await f.until(() => f.pending('models') > 0);
      expectColdTarget(`Session ${target.toUpperCase()}`);
      await f.resume();
      await f.ready(target);
      expect(promptValue(editor())).toBe(`Draft ${target.toUpperCase()}`);
      await act(async () =>
        [...f.host.querySelectorAll('button')]
          .find((button) => button.textContent === '新对话')!
          .click(),
      );
      await f.until(() => editor()?.readOnly === false);
      expect(promptValue(editor())).toBe('New conversation private draft');
      expectDraftOnly(f.requests, 'new-conversation', 'New conversation private draft');
    } finally {
      await f.close();
    }
  });
}

test('cold confirmed controls keep their normal presentation while history reconciliation still disables their actions', async () => {
  const f = fixture();
  try {
    await f.render();
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    const permission = f.query<HTMLButtonElement>('[data-permission-trigger]');
    expect(permission.textContent).toBe('完全访问');
    expect(permission.disabled).toBe(true);
    expect(permission.dataset.readGated).toBe('true');
    const send = f.query<HTMLButtonElement>('.composer-actions button');
    expect(send.disabled).toBe(true);
    expect(send.dataset.readGated).toBe('true');
    await act(async () => permission.click());
    expect(f.host.querySelector('[role="menu"]')).toBeNull();
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
    await f.resume();
    await f.ready('b');
    expect(f.query('[data-permission-trigger]')).toBe(permission);
    expect(permission.disabled).toBe(false);
  } finally {
    await f.close();
  }
});

test('a cold Session keeps metric nodes mounted and adopts each reading without gating input', async () => {
  const f = fixture({ active: false, contextUsage: true });
  const changes: string[] = [];
  const record = () =>
    changes.push(
      JSON.stringify([
        f.query('.composer-context-usage')?.getAttribute('aria-description'),
        f.query('.composer-context-usage')?.getAttribute('aria-label'),
      ]),
    );
  const observer = new f.host.ownerDocument.defaultView!.MutationObserver(record);
  try {
    await f.render();
    await f.until(() => !!f.query('.composer-context-usage'));
    const metrics = f.query('.composer-metrics');
    const ring = f.query('.composer-context-usage');
    const editor = f.query('.composer [role="textbox"]');
    observer.observe(f.host, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    record();
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    expect(f.query('.composer-metrics')).toBe(metrics);
    expect(f.query('.composer-cache-rate')).toBeNull();
    expect(f.query('.composer-context-usage')).toBe(ring);
    expect(metrics.getAttribute('aria-busy')).toBe('true');
    expect(ring.getAttribute('aria-description')).toBeNull();
    expect(ring.getAttribute('aria-label')).toBe('正在读取上下文占用');
    expect(promptValue(editor)).toBe('Draft B');
    expect((editor as HTMLTextAreaElement).readOnly).toBe(false);
    expect(f.query<HTMLButtonElement>('[data-model-trigger]').disabled).toBe(false);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
    await f.release('history');
    await f.until(() => f.pending('usage') > 0 && f.pending('context') > 0);
    await f.release('models');
    await f.ready('b');
    expect((editor as HTMLTextAreaElement).readOnly).toBe(false);
    await f.release('usage');
    expect(metrics.getAttribute('aria-busy')).toBe('true');
    expect(ring.getAttribute('aria-description')).toBe(
      '上下文估算 未知 / 未知 tokens；缓存命中率 30%，缓存命中 30 / 100 tokens',
    );
    expect(ring.getAttribute('aria-label')).toBe('正在读取上下文占用');
    await f.release('context');
    await f.resume();
    await f.ready('b');
    expect(f.query('.composer-metrics')).toBe(metrics);
    expect(f.query('.composer-cache-rate')).toBeNull();
    expect(f.query('.composer-context-usage')).toBe(ring);
    expect(metrics.getAttribute('aria-busy')).toBeNull();
    expect(ring.getAttribute('aria-description')).toBe(
      '上下文估算 12000 / 272000 tokens；缓存命中率 30%，缓存命中 30 / 100 tokens',
    );
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 4.4%');
    expect(promptValue(editor)).toBe('Draft B');
    expect(new Set(changes)).toEqual(
      new Set([
        JSON.stringify([
          '上下文估算 5700 / 272000 tokens；缓存命中率 70%，缓存命中 70 / 100 tokens',
          '上下文占用约 2.1%',
        ]),
        JSON.stringify([null, '正在读取上下文占用']),
        JSON.stringify([
          '上下文估算 未知 / 未知 tokens；缓存命中率 30%，缓存命中 30 / 100 tokens',
          '正在读取上下文占用',
        ]),
        JSON.stringify([
          '上下文估算 12000 / 272000 tokens；缓存命中率 30%，缓存命中 30 / 100 tokens',
          '上下文占用约 4.4%',
        ]),
      ]),
    );
  } finally {
    observer.disconnect();
    await f.close();
  }
});

test('failed cold usage reads end the loading state without borrowing another Session and a later visit can recover', async () => {
  const f = fixture({ active: false, contextUsage: true });
  const request = f.bridge.request.bind(f.bridge);
  let failed = false;
  f.bridge.request = async (input) => {
    if (failed && ['toolMessages.usage', 'toolMessages.contextUsage'].includes(input.method))
      throw Error('usage_read_unavailable');
    return request(input);
  };
  try {
    await f.render();
    await f.until(() => !!f.query('.composer-context-usage'));
    const ring = f.query('.composer-context-usage');
    failed = true;
    await f.click('b');
    await f.ready('b');
    await f.until(() => !f.query('.composer-metrics[aria-busy="true"]'));
    expect(f.query('.composer-metrics').children).toHaveLength(1);
    expect(f.query('.composer-cache-rate')).toBeNull();
    expect(ring.getAttribute('aria-description')).toBe(
      '上下文估算 未知 / 未知 tokens；暂无缓存用量数据',
    );
    expect(f.query('.composer-context-usage')).toBe(ring);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用未知');
    expect(f.query<HTMLTextAreaElement>('.composer [role="textbox"]').readOnly).toBe(false);
    failed = false;
    await f.click('a');
    await f.ready('a');
    expect(ring.getAttribute('aria-description')).toContain('缓存命中率 70%');
    await f.click('b');
    await f.ready('b');
    await f.until(
      () =>
        !!f
          .query('.composer-context-usage')
          ?.getAttribute('aria-description')
          ?.includes('缓存命中率 30%'),
    );
    expect(f.query('.composer-context-usage').getAttribute('aria-label')).toBe('上下文占用约 4.4%');
    expect(f.requests.filter((input) => businessMethods.has(input.method))).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('routine recalibration retains the approval mode, while an actual permission failure invalidates it', async () => {
  const f = fixture();
  try {
    await f.render();
    const permission = f.query<HTMLButtonElement>('[data-permission-trigger]');
    await f.refresh(true);
    await f.until(() => permission.disabled);
    expect(f.query('[data-permission-trigger]')).toBe(permission);
    expect(permission.textContent).toBe('自动审核');
    expect(f.query('.composer').dataset.sessionLoading).toBe('true');
    await act(async () => permission.click());
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
    await f.refresh(false);
    await f.ready('a');
    expect(f.query('[data-permission-trigger]')).toBe(permission);
    await f.fail(true);
    await f.until(() => !f.host.querySelector('[data-permission-trigger]'));
    expect(f.query('.composer').dataset.sessionLoading).toBeUndefined();
    await f.until(() => f.query('.environment-information').getAttribute('data-stale') === 'true');
    const retiredStop = f.host.querySelector<HTMLButtonElement>('.background-execution-stop');
    expect(retiredStop?.disabled).toBe(true);
    await act(async () => retiredStop?.click());
    expect(f.requests.filter((request) => request.method === 'background.stop')).toHaveLength(0);
    await f.refresh(true);
    await f.until(() => !!f.host.querySelector('[data-permission-trigger]'));
    const unconfirmedPermission = f.query<HTMLButtonElement>('[data-permission-trigger]');
    expect(unconfirmedPermission.textContent).toBe('审核方式');
    expect(unconfirmedPermission.disabled).toBe(true);
    expect(unconfirmedPermission.getAttribute('aria-busy')).toBeNull();
    expect(unconfirmedPermission.querySelector('[data-slot="spinner"]')).toBeNull();
    await f.fail(false);
    await f.ready('a');
    expect(f.query('[data-permission-trigger]').textContent).toBe('自动审核');
  } finally {
    await f.close();
  }
});

test('a normally disabled empty send stays dim, and a running empty draft keeps its stop action during handoff', async () => {
  for (const active of [false, true]) {
    const f = fixture({ active, drafts: { a: '', b: '' } });
    try {
      await f.render();
      await f.click('b');
      await f.ready('b');
      await f.click('a');
      await f.ready('a');
      const action = f.query<HTMLButtonElement>('.composer-actions button');
      expect(action.disabled).toBe(!active);
      expect(action.getAttribute('aria-label')).toBe(active ? '停止任务' : '发送明确的新轮次');
      f.hold();
      await f.click('b');
      await f.until(() => f.pending('selection') > 0);
      expect(f.query('.composer-actions button')).toBe(action);
      expect(action.disabled).toBe(true);
      expect(action.dataset.readGated).toBe(active ? 'true' : undefined);
      await f.release('selection');
      await f.until(() => f.pending('models') > 0);
      await f.release('models');
      await f.until(() => f.pending('history') > 0);
      expect(f.query('.composer-actions button')).toBe(action);
      expect(action.getAttribute('aria-label')).toBe(active ? '停止任务' : '发送明确的新轮次');
      await act(async () => action.click());
      expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
      await f.resume();
      await f.ready('b');
    } finally {
      await f.close();
    }
  }
});

test('an environment failure stays in its own session while another selection is awaiting Main', async () => {
  const f = fixture(undefined, true);
  try {
    await f.render();
    await f.fail(true);
    await f.until(() =>
      f.query('.environment-information').textContent!.includes('environment_unavailable'),
    );
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expect(f.query('.environment-information').textContent).not.toContain('上次状态 · 待核实');
    expect(f.query('.environment-information').textContent).not.toContain(
      'environment_unavailable',
    );
    expect(f.query('.background-execution-stop')).toBeNull();
    await f.resume();
    await f.fail(false);
    await f.ready('b');
  } finally {
    await f.close();
  }
});

test('scheduled returns prepare cold frames and restore coherent cached frames immediately while revalidating', async () => {
  const f = fixture({ active: false, manageSessions: true });
  const openTasks = async () => {
    await act(async () => {
      [...f.host.querySelectorAll('button')]
        .find((button) => button.textContent === '定时任务')!
        .click();
    });
    await f.until(() => !!f.query('.scheduled-page'));
  };
  const reads = () => f.requests.filter((input) => input.method === 'input.models.read').length;
  const alerts: string[] = [];
  const observer = new window.MutationObserver(() => {
    for (const element of f.host.querySelectorAll('[role="alert"]'))
      if (element.textContent?.includes('模型目录不可用')) alerts.push(element.textContent);
  });
  try {
    await f.render();
    await f.edit('Preserved session A draft');
    observer.observe(f.host, { childList: true, subtree: true, characterData: true });
    for (const id of ['b', 'a']) {
      await openTasks();
      const before = reads();
      f.hold();
      await f.click(id);
      await f.until(() => f.pending('selection') > 0);
      expect(reads()).toBe(before);
      expect(f.query('.composer') === null).toBe(id === 'b');
      if (id === 'a') {
        expect(f.query('[data-model-trigger]').textContent).toContain('Model A');
        expect(f.query('[data-permission-trigger]').textContent).toBe('自动审核');
        expect(promptValue(f.query('.composer [role="textbox"]'))).toBe(
          'Preserved session A draft',
        );
        expect(f.query<HTMLButtonElement>('[data-model-trigger]').disabled).toBe(true);
      }
      await f.release('selection');
      await f.until(() => f.pending('models') > 0);
      expect(f.query('.composer') === null).toBe(id === 'b');
      await act(async () => f.publish());
      expect(f.query('.composer') === null).toBe(id === 'b');
      await f.resume();
      await f.ready(id);
      await f.until(() => f.host.textContent!.includes(`Reply ${id}`));
      expect(reads()).toBe(before + 1);
      expect(f.query('[data-model-trigger]').textContent).toContain(`Model ${id.toUpperCase()}`);
      expect(f.query('[data-permission-trigger]').textContent).toContain(
        id === 'a' ? '自动审核' : '完全访问',
      );
      expect(promptValue(f.query('.composer [role="textbox"]'))).toBe(
        id === 'a' ? 'Preserved session A draft' : 'Draft B',
      );
    }
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Preserved session A draft');
    await openTasks();
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    await f.click('a');
    await f.resume();
    await f.ready('a');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Preserved session A draft');
    expect(f.host.textContent).not.toContain('Reply b');
    expect(alerts).toEqual([]);
    expectDraftOnly(f.requests, 'a', 'Preserved session A draft');
  } finally {
    observer.disconnect();
    await f.close();
  }
});

test('a cached Session with no chosen model restores its complete readonly page without borrowing a model', async () => {
  const f = fixture({ active: false, unselectedModel: true });
  try {
    await f.render();
    await f.click('b');
    await f.ready('b');
    await f.click('a');
    await f.ready('a');
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft B');
    expect(f.query('[data-model-trigger]').textContent).toBe('选择模型');
    expect(f.query('[data-permission-trigger]').textContent).toBe('完全访问');
    expect(f.query('[data-presentation-pending]') === null).toBe(true);
    expect(f.query<HTMLTextAreaElement>('.composer [role="textbox"]').readOnly).toBe(true);
    await act(async () => f.publish());
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft B');
    await f.resume();
    await f.ready('b');
    expect(f.query('[data-model-trigger]').textContent).toBe('选择模型');
    expect(f.query<HTMLButtonElement>('.composer-actions button').disabled).toBe(true);
    expect(f.requests.filter((input) => businessMethods.has(input.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a cached absent permission label stays absent while its own history is revalidated', async () => {
  const f = fixture({ active: false });
  const request = f.bridge.request.bind(f.bridge);
  let withoutPermissions = false;
  f.bridge.request = async (input) => {
    const value = await request(input);
    return withoutPermissions && value && 'generation' in value && value.selection
      ? { ...value, selection: { ...value.selection, permissions: undefined } }
      : value;
  };
  const read = (id: string) =>
    f.until(
      () =>
        f.query('.breadcrumb strong')?.textContent === `Session ${id.toUpperCase()}` &&
        !f.query('[data-presentation-pending]') &&
        !f.query<HTMLButtonElement>('[data-model-trigger]')?.disabled &&
        !f.query('[data-permission-trigger]'),
    );
  try {
    await f.render();
    withoutPermissions = true;
    await f.click('b');
    await read('b');
    await f.click('a');
    await read('a');
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expect(f.query('[data-permission-trigger]') === null).toBe(true);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    expect(f.query('[data-permission-trigger]') === null).toBe(true);
    expect(f.query('[data-presentation-pending]') === null).toBe(true);
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft B');
    await f.resume();
    await read('b');
    expect(f.requests.filter((input) => businessMethods.has(input.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

for (const failure of ['select', 'draft.read'] as const) {
  test(`a failed direct cold ${failure} holds its target identity and loading pair until recovery`, async () => {
    const f = fixture({ active: false });
    const request = f.bridge.request.bind(f.bridge);
    let rejectTarget = true,
      attempts = 0;
    f.bridge.request = async (input) => {
      if (input.method === failure && input.sessionId === 'b' && rejectTarget) {
        attempts++;
        throw Error('fixture_selection_prepare_failed');
      }
      return request(input);
    };
    try {
      await f.render();
      await f.click('b');
      await f.until(() => attempts > 0);
      expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
      expect(f.query('[data-presentation-pending]') !== null).toBe(true);
      await act(async () => f.publish());
      expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
      expect(f.query('[data-presentation-pending]') !== null).toBe(true);
      rejectTarget = false;
      await f.click('b');
      await f.ready('b');
      expect(f.query('[data-model-trigger]').textContent).toContain('Model B');
      expect(f.query('[data-permission-trigger]').textContent).toBe('完全访问');
      expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft B');
      expect(f.requests.filter((input) => businessMethods.has(input.method))).toEqual([]);
    } finally {
      await f.close();
    }
  });
}

test('a failed scheduled return cannot republish the prior Session through Main state updates and can recover', async () => {
  const f = fixture({ active: false });
  const request = f.bridge.request.bind(f.bridge);
  let rejectSelection = true,
    attempts = 0;
  f.bridge.request = async (input) => {
    if (input.method === 'select' && input.sessionId === 'b' && rejectSelection) {
      attempts++;
      throw Error('selection_read_failed');
    }
    return request(input);
  };
  try {
    await f.render();
    await act(async () =>
      [...f.host.querySelectorAll('button')]
        .find((button) => button.textContent === '定时任务')!
        .click(),
    );
    await f.click('b');
    await f.until(() => attempts > 0);
    expect(f.query('.composer') === null).toBe(true);
    await act(async () => f.publish());
    expect(f.query('.composer') === null).toBe(true);
    rejectSelection = false;
    await f.click('b');
    await f.ready('b');
    expect(f.query('[data-model-trigger]').textContent).toContain('Model B');
    expect(f.query('[data-permission-trigger]').textContent).toContain('完全访问');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft B');
    expect(f.requests.filter((input) => businessMethods.has(input.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a scheduled return waits for a verified draft and failed draft reads cannot partially publish target controls', async () => {
  const f = fixture({ active: false, holdDraft: true });
  const request = f.bridge.request.bind(f.bridge);
  let rejectDraft = true;
  f.bridge.request = async (input) => {
    const result = await request(input);
    if (input.method === 'draft.read' && input.sessionId === 'b' && rejectDraft)
      throw Error('draft_read_failed');
    return result;
  };
  try {
    await f.render();
    await act(async () =>
      [...f.host.querySelectorAll('button')]
        .find((button) => button.textContent === '定时任务')!
        .click(),
    );
    f.hold();
    await f.click('b');
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.release('models');
    await f.until(() => f.pending('draft') > 0);
    expect(f.query('.composer') === null).toBe(true);
    await f.release('draft');
    await act(async () => f.publish());
    expect(f.query('.composer') === null).toBe(true);
    await f.resume();
    rejectDraft = false;
    await f.click('b');
    await f.ready('b');
    expect(f.query('[data-model-trigger]').textContent).toContain('Model B');
    expect(f.query('[data-permission-trigger]').textContent).toContain('完全访问');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft B');
    expect(f.requests.filter((input) => businessMethods.has(input.method))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a cold selection prepares its final model before publication, including intervening Main state events, without a second read', async () => {
  const f = fixture({ active: false });
  try {
    await f.render();
    const button = f.query<HTMLButtonElement>('[data-model-trigger]'),
      editor = f.query('.composer [role="textbox"]');
    const observed: string[] = [];
    const observer = new MutationObserver(() => observed.push(button.textContent ?? ''));
    observer.observe(button, { subtree: true, childList: true, characterData: true });
    const before = f.requests.filter((request) => request.method === 'input.models.read').length;
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
    expect(button.textContent).toContain('Model A');
    expect(button.disabled).toBe(true);
    expect(promptValue(editor)).toBe('Draft A');
    expect(f.pending('history')).toBe(0);
    await act(async () => f.publish());
    expect(
      f.requests.some((request) => request.method === 'messages' && request.sessionId === 'b'),
    ).toBe(false);
    expect(f.host.textContent).not.toContain('Reply a');
    expect(f.host.textContent).not.toContain('Reply b');
    expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
    expect(button.textContent).toContain('Model A');
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
    expect(f.query('[data-model-trigger]')).toBe(button);
    expect(button.textContent).toBe('Model B中');
    expect(button.disabled).toBe(false);
    expect(promptValue(editor)).toBe('Draft B');
    expect(observed.some((text) => text.includes('选择模型'))).toBe(false);
    expect(f.requests.filter((request) => request.method === 'input.models.read')).toHaveLength(
      before + 1,
    );
    await f.resume();
    await f.ready('b');
    expect(f.query<HTMLButtonElement>('.composer-actions button').disabled).toBe(false);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
    observer.disconnect();
  } finally {
    await f.close();
  }
});

test('prepared cold sessions using the same model still publish their own ready choice', async () => {
  const f = fixture({ active: false, sameModel: true });
  try {
    await f.render();
    expect(f.query('[data-model-trigger]').textContent).toBe('Model A中');
    await f.click('b');
    await f.ready('b');
    expect(f.query('[data-model-trigger]').textContent).toBe('Model A中');
    await f.until(() => !f.query<HTMLButtonElement>('.composer-actions button').disabled);
    expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('the local summary waits for the selected execution directory before displaying a path', async () => {
  const f = fixture({ active: false, workspaceGit: true, openFolder: async () => {} });
  const request = f.bridge.request.bind(f.bridge);
  let git: 'missing' | 'branch' | 'ready' | 'stale' = 'missing';
  f.bridge.request = async (input) => {
    const result = await request(input);
    if (git !== 'ready' && result && 'selection' in result && result.selection?.workspaceGit) {
      return {
        ...result,
        selection: {
          ...result.selection,
          workspaceGit:
            git === 'missing'
              ? undefined
              : {
                  ...result.selection.workspaceGit,
                  ...(git === 'branch' ? { count: undefined } : { stale: true }),
                },
        },
      };
    }
    return result;
  };
  try {
    await f.render();
    const open = f.query<HTMLButtonElement>('[aria-label="显示会话摘要"]');
    if (open) await act(async () => open.click());
    const folder = f.query<HTMLButtonElement>('.summary-folder-row');
    const rows = f.query('.summary-environment-rows');
    expect(f.query('.summary-folder-label')).not.toBeNull();
    expect(f.query('.summary-folder-label .summary-secondary')).toBeNull();
    expect(folder?.disabled).toBe(true);
    expect(rows?.children).toHaveLength(2);
    expect(f.query('.summary-change-row')).toBeNull();

    git = 'branch';
    await act(async () => f.publish());
    await f.until(() => !!f.query('.summary-change-row [title="branch-a"]'));
    expect(f.query('.summary-folder-row')).toBe(folder);
    expect(folder.textContent).toContain('/checkout-a');
    expect(rows.children).toHaveLength(2);
    const row = f.query('.summary-change-row');
    const changes = row.parentElement;
    const status = () => row.querySelector('.summary-change-status')?.textContent;
    expect(changes?.getAttribute('aria-busy')).toBe('true');
    expect(status()).toBe('— 个变更文件');

    git = 'ready';
    await act(async () => f.publish());
    await f.until(() => status() === undefined);
    expect(changes?.hasAttribute('aria-busy')).toBe(false);
    expect(row.textContent).toBe('branch-a');
    expect(f.query('.summary-change-row')).toBe(row);

    git = 'stale';
    await act(async () => f.publish());
    await f.until(() => status() === '变更待核实');
    expect(row.querySelector('.summary-change-branch')?.textContent).toBe('branch-a');
    git = 'ready';
    await act(async () => f.publish());
    await f.until(() => row.textContent === 'branch-a');
  } finally {
    await f.close();
  }
});

test('the summary keeps its panel and shows only the selected session during a switch', async () => {
  const opened: NativeRequest[] = [];
  let failOpen = true;
  const f = fixture({
    active: false,
    workspaceGit: true,
    async openFolder(request) {
      if (failOpen) throw Error('workspace_folder_open_failed');
      opened.push(request);
    },
  });
  const request = f.bridge.request.bind(f.bridge);
  let gitForA: 'ready' | 'missing' | 'replacement' = 'ready';
  f.bridge.request = async (input) => {
    const result = await request(input);
    if (
      gitForA !== 'ready' &&
      result &&
      'selection' in result &&
      result.selection?.session.id === 'a'
    ) {
      return {
        ...result,
        selection: {
          ...result.selection,
          workspaceGit:
            gitForA === 'replacement'
              ? {
                  executionRootUri: 'file:///checkout-a-new',
                  executionRootRevision: 'a-new',
                  repository: false,
                  truncated: false,
                  branchPending: true,
                }
              : undefined,
        },
      };
    }
    return result;
  };
  const panel = () => f.query('#session-environment-information');
  const folder = () => f.query<HTMLButtonElement>('.summary-folder-row');
  const toast = () => f.host.ownerDocument.querySelector('.native-toast');
  const branch = () => f.query('.summary-change-row [title^="branch-"]')?.textContent;
  const shells = () =>
    Array.from(panel().querySelectorAll('[data-execution-id]'), (row) =>
      row.getAttribute('data-execution-id'),
    );
  const showSummary = async () => {
    const button = f.query<HTMLButtonElement>('[aria-label="显示会话摘要"]');
    if (button) await act(async () => button.click());
  };
  try {
    await f.render();
    await showSummary();
    expect(branch()).toBe('branch-a');
    expect(folder().textContent).toContain('/checkout-a');
    expect(
      folder().querySelector('.summary-folder-label + svg[aria-hidden="true"]'),
    ).not.toBeNull();
    await act(async () => folder().click());
    expect(toast()?.textContent).toContain('系统未能打开文件夹，请重试');
    failOpen = false;
    await act(async () => folder().click());
    expect(toast()).toBeNull();
    expect(opened).toEqual([
      {
        method: 'workspace.openFolder',
        generation: 1,
        viewSelection: 1,
        executionRootRevision: 'a',
      },
    ]);
    await f.until(() => shells().join() === 'shell-a');
    const originalPanel = panel();
    const originalFolder = folder();
    await f.refresh(true);
    await f.until(() => f.query('.composer').getAttribute('data-session-loading') === 'true');
    expect(folder()).toBe(originalFolder);
    await f.refresh(false);
    await f.ready('a');

    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expect(f.query('.breadcrumb strong').textContent).toBe('Session B');
    expect(panel()).toBe(originalPanel);
    expect(shells()).toEqual([]);
    expect(branch()).toBeUndefined();
    expect(folder()?.disabled).toBe(true);
    expect(folder()?.textContent).not.toContain('/checkout-a');
    expect(f.query('.summary-environment-rows')?.children).toHaveLength(2);
    await act(async () => f.publish());
    expect(shells()).toEqual([]);
    expect(branch()).toBeUndefined();
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    expect(branch()).toBeUndefined();
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    await showSummary();
    expect(branch()).toBe('branch-b');
    await f.resume();
    await f.ready('b');
    expect(branch()).toBe('branch-b');
    expect(folder().textContent).toContain('/checkout-b');
    await act(async () => folder().click());
    expect(opened.at(-1)).toMatchObject({
      method: 'workspace.openFolder',
      executionRootRevision: 'b',
    });
    await f.until(() => shells().join() === 'shell-b');

    gitForA = 'missing';
    f.hold();
    await f.click('a');
    await f.until(() => f.pending('selection') > 0);
    await showSummary();
    expect(branch()).toBe('branch-a');
    const cachedFolder = folder();
    expect(cachedFolder?.disabled).toBe(true);
    expect(cachedFolder?.textContent).toContain('/checkout-a');
    await act(async () => cachedFolder.click());
    expect(opened).toHaveLength(2);
    expect(shells()).toEqual(['shell-a']);
    await act(async () => f.publish());
    expect(branch()).toBe('branch-a');
    expect(shells()).toEqual(['shell-a']);
    await f.resume();
    await f.ready('a');
    expect(branch()).toBe('branch-a');
    expect(folder()).toBe(cachedFolder);
    expect(folder().disabled).toBe(true);
    expect(folder().textContent).toContain('/checkout-a');
    gitForA = 'ready';
    await act(async () => f.publish());
    await f.until(() => !folder().disabled);
    expect(folder()).toBe(cachedFolder);
    expect(folder().textContent).toContain('/checkout-a');
    expect(shells()).toEqual(['shell-a']);

    gitForA = 'replacement';
    await act(async () => f.publish());
    await f.until(() => folder().textContent?.includes('/checkout-a-new') ?? false);
    expect(branch()).toBeUndefined();
    gitForA = 'missing';
    await act(async () => f.publish());
    await f.until(() => folder().disabled);
    expect(branch()).toBeUndefined();
    expect(folder().textContent).toContain('/checkout-a-new');
  } finally {
    await f.close();
  }
});

test('switching between a Git project and an ordinary directory keeps the upper summary mounted', async () => {
  const f = fixture({ active: false, workspaceGit: true, openFolder: async () => {} });
  const request = f.bridge.request.bind(f.bridge);
  let checkedDirectory = false;
  f.bridge.request = async (input) => {
    const result = await request(input);
    if (result && 'selection' in result && result.selection?.session.id === 'b') {
      return {
        ...result,
        selection: {
          ...result.selection,
          workspaceGit: {
            executionRootUri: 'file:///checkout-b',
            executionRootRevision: 'b',
            repository: false,
            truncated: false,
            ...(checkedDirectory ? { count: 0 } : { branchPending: true }),
          },
        },
      };
    }
    return result;
  };
  try {
    await f.render();
    const open = f.query<HTMLButtonElement>('[aria-label="显示会话摘要"]');
    if (open) await act(async () => open.click());
    const environment = f.query('.summary-environment-rows');
    const context = f.query('.summary-context-total');
    const changes = () => f.query('.summary-change-row');
    const expectSameUpperSummary = () => {
      expect(f.query('.summary-environment-rows')).toBe(environment);
      expect(environment.children).toHaveLength(2);
      expect(f.query('.summary-context-total')).toBe(context);
    };
    expect(changes()?.textContent).toBe('branch-a');
    f.hold();
    await f.click('b');
    await f.until(() => f.pending('selection') > 0);
    expectSameUpperSummary();
    expect(changes()).toBeNull();
    await f.resume();
    await f.ready('b');
    expectSameUpperSummary();
    expect(changes()).toBeNull();

    checkedDirectory = true;
    await act(async () => f.publish());
    expectSameUpperSummary();
    expect(changes()).toBeNull();

    f.hold();
    await f.click('a');
    await f.until(() => f.pending('selection') > 0);
    expectSameUpperSummary();
    expect(changes()?.textContent).toBe('branch-a');
    await f.resume();
    await f.ready('a');
    expectSameUpperSummary();
  } finally {
    await f.close();
  }
});

test('late cold model preparation cannot publish a departed page or start its history', async () => {
  const f = fixture({ active: false });
  try {
    await f.render();
    f.hold();
    await f.click('b');
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.click('a');
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await f.release('models');
    await f.until(() => f.pending('history') > 0);
    await f.resume();
    await f.ready('a');
    expect(f.query('[data-model-trigger]').textContent).toBe('Model A中');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft A');
    expect(
      f.requests.some((request) => request.method === 'messages' && request.sessionId === 'b'),
    ).toBe(false);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('a cold model read failure opens the target history with an explicit local error and no send qualification', async () => {
  const f = fixture({ active: false, modelErrors: { b: 'fixture_model_error' } });
  try {
    await f.render();
    await f.click('b');
    await f.ready('b');
    expect(f.host.textContent).toContain('Reply b');
    expect(
      f.dom.window.document.querySelector('.native-toast [role="status"]')?.textContent,
    ).toContain('暂时无法读取模型列表，请稍后再试。');
    expect(f.dom.window.document.body.textContent).not.toContain('fixture_model_error');
    expect(f.query('[data-model-trigger]').textContent).toBe('选择模型');
    expect(f.query<HTMLButtonElement>('.composer-actions button').disabled).toBe(true);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('a Main withdrawal during cold preparation remains unavailable instead of reviving the acknowledged permissions', async () => {
  const f = fixture({ active: false });
  try {
    await f.render();
    f.hold();
    await f.click('b');
    await f.release('selection');
    await f.until(() => f.pending('models') > 0);
    await act(async () => f.withdraw());
    await f.release('models');
    await f.until(() => f.query('.breadcrumb strong').textContent === 'Session B');
    expect(f.query('.environment-information').getAttribute('data-stale')).toBe('true');
    expect(f.host.querySelector('[data-permission-trigger]')).toBeNull();
    expect(f.query<HTMLButtonElement>('.composer-actions button').disabled).toBe(true);
    expect(f.requests.filter((request) => businessMethods.has(request.method))).toHaveLength(0);
    await f.resume();
  } finally {
    await f.close();
  }
});

test('session search opens the exact running session without sending or cancelling work and keeps both drafts', async () => {
  const f = fixture({ active: true });
  try {
    await f.render();
    await f.edit('Unsent search draft A');
    const original = f.query('.composer [role="textbox"]');
    const before = f.requests.length;
    await f.search('Session B');
    expect(f.query('.breadcrumb strong').textContent).toBe('Session A');
    expect(promptValue(original)).toBe('Unsent search draft A');
    expect(
      f.requests.slice(before).filter((request) => businessMethods.has(request.method)),
    ).toEqual([]);
    await f.pickSearch();
    await f.ready('b');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Draft B');
    await f.edit('Unsent search draft B');
    await f.search('Session A');
    await f.pickSearch();
    await f.ready('a');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Unsent search draft A');
    await f.search('Session B');
    await f.pickSearch();
    await f.ready('b');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('Unsent search draft B');
    expect(
      f.requests.filter(
        (request) => businessMethods.has(request.method) && request.method !== 'draft.write',
      ),
    ).toEqual([]);
    const selected = f.requests.slice(before).filter((request) => request.method === 'select');
    expect(selected.map((request) => request.sessionId)).toEqual(['b', 'a', 'b']);
    const composer = f.query('.composer [role="textbox"]');
    await f.search('not found');
    await f.closeSearch();
    await act(async () => nextDesktopPresentation(f.dom));
    expect(f.query('.composer [role="textbox"]')).toBe(composer);
    expect(promptValue(composer)).toBe('Unsent search draft B');
    expect(f.dom.window.document.activeElement).toBe(f.query('[aria-label="搜索会话"]'));
  } finally {
    await f.close();
  }
});

test('window page history includes search results and skips a superseded conversation read', async () => {
  const f = fixture({ active: true }, false, undefined, true);
  const titlebar = (label: string) =>
    f.query<HTMLButtonElement>(`.native-window-titlebar button[aria-label="${label}"]`);
  const press = async (label: string) => act(async () => titlebar(label).click());
  const page = (label: string) =>
    f.until(() => f.query('.breadcrumb strong')?.textContent === label);
  const scheduledPage = () =>
    f.until(() => f.query('.scheduled-page h1')?.textContent === '定时任务');
  const newConversation = () =>
    f.until(
      () =>
        !!f.query('.new-conversation-page .composer') &&
        f.query<HTMLTextAreaElement>('[aria-label="新对话草稿"]')?.readOnly === false,
    );
  const draft = () => promptValue(f.query('.composer [role="textbox"]'));
  try {
    await f.render();
    expect(titlebar('后退').getAttribute('aria-disabled')).toBe('true');
    expect(titlebar('前进').getAttribute('aria-disabled')).toBe('true');
    const before = f.requests.length;
    await f.edit('Unsent history draft A');
    await f.search('Session B');
    await f.closeSearch();
    expect(f.dom.window.document.activeElement === titlebar('搜索会话')).toBe(true);
    expect(titlebar('后退').getAttribute('aria-disabled')).toBe('true');
    expect(draft()).toBe('Unsent history draft A');
    await f.search('Session B');
    await f.pickSearch();
    await f.ready('b');
    await f.edit('Unsent history draft B');
    await act(async () => f.query<HTMLButtonElement>('.scheduled-tasks-navigation').click());
    await scheduledPage();

    f.hold();
    await press('后退');
    await f.until(() => f.pending('selection') === 1);
    await page('Session B');
    expect(draft()).toBe('Unsent history draft B');
    expect(f.host.textContent).not.toContain('Reply a');
    await press('后退');
    await page('Session A');
    expect(draft()).toBe('Unsent history draft A');
    expect(f.host.textContent).not.toContain('Reply b');
    await f.resume();
    await f.ready('a');
    expect(draft()).toBe('Unsent history draft A');
    expect(titlebar('后退').getAttribute('aria-disabled')).toBe('true');

    await press('前进');
    await f.ready('b');
    expect(draft()).toBe('Unsent history draft B');
    await act(async () => f.withdraw());
    await f.until(() => titlebar('前进').getAttribute('aria-disabled') === 'true');
    expect(titlebar('后退').getAttribute('aria-disabled')).toBe('true');
    const selections = f.requests.filter((request) => request.method === 'select').length;
    await press('后退');
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(selections);
    await act(async () => f.restoreConnection());
    await f.ready('b');
    expect(titlebar('前进').getAttribute('aria-disabled')).toBe('false');
    expect(draft()).toBe('Unsent history draft B');
    await press('前进');
    await scheduledPage();
    expect(titlebar('前进').getAttribute('aria-disabled')).toBe('true');
    await press('后退');
    await f.ready('b');
    await act(async () => f.query<HTMLButtonElement>('.new-session').click());
    await newConversation();
    expect(titlebar('前进').getAttribute('aria-disabled')).toBe('true');
    await press('后退');
    await f.ready('b');
    await press('前进');
    await newConversation();
    expect(titlebar('前进').getAttribute('aria-disabled')).toBe('true');
    const navigationRequests = f.requests.slice(before);
    const draftWrites = navigationRequests.filter((request) => request.method === 'draft.write');
    expect(draftWrites.length).toBeGreaterThan(0);
    expect(
      draftWrites.every(
        ({ sessionId, content }) => content === `Unsent history draft ${sessionId.toUpperCase()}`,
      ),
    ).toBe(true);
    expect(
      navigationRequests.filter(
        (request) => request.method !== 'draft.write' && businessMethods.has(request.method),
      ),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('session search withdraws stale results after a direct directory failure without a Main notification and recovers the query', async () => {
  const f = fixture({}, true);
  try {
    await f.render();
    const original = f.bridge.request.bind(f.bridge);
    let failing = true;
    f.bridge.request = async (request) => {
      if (failing && request.method === 'directory') throw Error('fixture_directory_failed');
      return original(request);
    };
    const refresh = [...f.host.querySelectorAll('button')].find(
      (button) => button.textContent === '重新读取目录',
    )!;
    expect(!!refresh).toBe(true);
    await act(async () => refresh.click());
    await f.search('Session B');
    expect(f.searchState).toMatchObject({ available: false, total: 0, query: 'Session B' });
    expect(f.searchState!.rows).toEqual([]);
    const before = f.requests.filter((request) => request.method === 'select').length;
    await f.pickSearch();
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(before);
    failing = false;
    await act(async () => refresh.click());
    await f.until(() => f.searchState?.rows.length === 1);
    expect(f.searchState!.query).toBe('Session B');
    expect(f.searchState!.rows[0]!.session.displayName).toBe('Session B');
  } finally {
    await f.close();
  }
});

test('Plugins is a main view and back returns to the retained session draft without a write', async () => {
  const f = fixture({ active: true }, false, undefined, true);
  const button = (name: string) =>
    [...f.host.querySelectorAll('button')].find((button) => button.textContent === name)!;
  try {
    await f.render();
    await f.edit('Keep this draft while browsing plugins');
    const before = f.requests.length;
    await act(async () => button('插件').click());
    expect(button('插件').getAttribute('aria-current')).toBe('page');
    expect(f.query('.session-header')).toBeNull();
    expect(f.query('.kite-plugin-storefront h1').textContent).toMatch(/插件$/u);
    expect(f.query('.kite-plugin-storefront')?.textContent).toContain('Chrome DevTools MCP');
    expect(f.query('.kite-plugin-storefront [aria-label="精选"]')).toBeNull();
    expect(f.query('.conversation-footer')).toBeNull();
    expect(f.query('.native-settings-floating')).toBeNull();
    expect(f.requests.slice(before).map(({ method }) => method)).toContain('settings.plugins.list');
    expect(
      f.requests
        .slice(before)
        .some(
          ({ method }) =>
            method === 'settings.userMcp.submit' ||
            (method.startsWith('settings.plugins.') &&
              method !== 'settings.plugins.list' &&
              method !== 'settings.plugins.marketplace.list'),
        ),
    ).toBe(false);

    await act(async () => f.query<HTMLButtonElement>('button[aria-label="后退"]').click());
    await f.ready('a');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe(
      'Keep this draft while browsing plugins',
    );
    await act(async () => f.query<HTMLButtonElement>('button[aria-label="前进"]').click());
    expect(f.query('.session-header')).toBeNull();
    expect(f.query('.kite-plugin-storefront h1').textContent).toMatch(/插件$/u);
    expect(
      f.requests
        .slice(before)
        .filter(({ method }) => method !== 'draft.write' && businessMethods.has(method)),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('library preview owns the right side throughout source selection and ignores a late response after closing', async () => {
  const f = fixture({ active: false }, false, undefined, true);
  const file = {
    storeId: 'store',
    sessionId: 'b',
    rootSessionId: 'b',
    sessionTitle: 'Session B',
    fileId: 'b'.repeat(64),
    locator: { kind: 'delivery' as const, key: 'delivery/00000000000000000001/job/file' },
    ownerRunId: 'run-b',
    name: 'report.txt',
    mediaType: 'text/plain',
    size: '10',
    publishedAt: '2026-12-01T00:00:00Z',
  };
  const original = f.bridge.request.bind(f.bridge);
  const reads: NativeRequest[] = [];
  const actions: NativeRequest[] = [];
  let confirmRemoval = false;
  const summarySelector =
    '[aria-controls="session-environment-information"], #session-environment-information';
  let summaryAppearances = 0;
  const observer = new f.host.ownerDocument.defaultView!.MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        const element = node as Element;
        if (element.matches(summarySelector) || element.querySelector(summarySelector))
          summaryAppearances++;
      }
    }
  });
  f.bridge.request = async (request) => {
    if (request.method === 'outputs.library')
      return { kind: 'outputs.library', page: { storeId: 'store', items: [file] } };
    if (request.method === 'outputs.info') {
      reads.push(request);
      return { kind: 'outputs.info', file };
    }
    if (request.method === 'outputs.library.save') {
      actions.push(request);
      return { kind: 'outputs.saved', cancelled: false };
    }
    if (request.method === 'outputs.library.remove') {
      actions.push(request);
      return { kind: 'outputs.library.removed', removed: confirmRemoval };
    }
    return original(request);
  };
  try {
    await f.render();
    const titlebar = '.native-window-session .session-header';
    expect(!!f.query(`${titlebar} [aria-controls="session-environment-information"]`)).toBe(true);
    await act(async () =>
      [...f.host.querySelectorAll('button')]
        .find((button) => button.textContent === '资料空间')!
        .click(),
    );
    await f.until(() => !!f.query('.output-library-file'));
    expect(f.query(titlebar)).toBeNull();
    expect(f.query('.output-library h1').textContent).toBe('全部资料');
    expect(!!f.query(summarySelector)).toBe(false);
    observer.observe(f.host, { childList: true, subtree: true });
    expect(f.query('ul[aria-label="产出文件"] > li .output-library-file')).toBe(
      f.query('.output-library-file'),
    );
    expect(f.query('.output-library [aria-label="网格视图"]')).toBeNull();
    const row = f.query('.output-library-files li');
    expect(row.querySelector('.output-library-source')?.textContent).toBe(file.sessionTitle);
    expect(row.querySelector('.output-library-size')?.textContent).toBe('10 B');
    expect(row.querySelector('time')?.getAttribute('datetime')).toBe(file.publishedAt);
    expect(row.querySelectorAll('button')).toHaveLength(2);
    expect(row.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(1);
    async function openActions() {
      const element = () => f.query<HTMLButtonElement>('.output-library-row-menu');
      await f.until(() => element()?.getAttribute('aria-expanded') === 'false');
      await act(async () => {
        const window = element().ownerDocument.defaultView!;
        await new Promise<void>((done) => {
          window.requestAnimationFrame(() => done());
        });
      });
      const button = element();
      const window = button.ownerDocument.defaultView!;
      await act(async () => button.focus());
      expect(button.ownerDocument.activeElement).toBe(button);
      for (const type of ['keydown', 'keyup']) {
        await act(async () => {
          button.dispatchEvent(
            new window.KeyboardEvent(type, { key: 'Enter', bubbles: true, cancelable: true }),
          );
        });
      }
      await f.until(() => button.getAttribute('aria-expanded') === 'true');
      const items = [...button.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(items.map((item) => item.textContent)).toEqual(['另存为', '删除']);
      return items;
    }
    const [save] = await openActions();
    await act(async () => save!.click());
    const target = { storeId: 'store', sessionId: 'b', fileId: file.fileId, locator: file.locator };
    expect(actions).toEqual([{ method: 'outputs.library.save', generation: 1, target }]);
    expect(f.query('aside[aria-label="资料预览"]')).toBeNull();
    const [, cancel] = await openActions();
    await act(async () => cancel!.click());
    expect(f.query('.output-library-file')).not.toBeNull();
    f.hold();
    await act(async () => f.query<HTMLButtonElement>('.output-library-file').click());
    await f.until(() => f.pending('selection') === 1);
    expect(f.query('aside[aria-label="资料预览"] h2').textContent).toBe('report.txt');
    expect(f.query(titlebar)).toBeNull();
    expect(!!f.query(summarySelector)).toBe(false);
    expect(reads).toEqual([]);
    await act(async () =>
      f.query<HTMLButtonElement>('aside[aria-label="资料预览"] button[aria-label="关闭"]').click(),
    );
    await act(async () => f.resume());
    await f.until(() => f.query('.output-library h1')?.textContent === '全部资料');
    expect(f.query('aside[aria-label="资料预览"]')).toBeNull();
    expect(reads).toEqual([]);

    await act(async () => f.query<HTMLButtonElement>('.output-library-file').click());
    await f.until(() => !!f.query('.native-file-preview[aria-label="预览 report.txt"]'));
    expect(reads).toEqual([
      {
        method: 'outputs.info',
        generation: 1,
        target: { storeId: 'store', sessionId: 'b', fileId: file.fileId, locator: file.locator },
      },
    ]);
    expect(f.query(titlebar)).toBeNull();
    expect(f.query('.output-library-file').getAttribute('aria-current')).toBe('true');
    expect(!!f.query(summarySelector)).toBe(false);
    confirmRemoval = true;
    const [, remove] = await openActions();
    await act(async () => remove!.click());
    await f.until(() => !f.query('.output-library-file'));
    expect(f.query('aside[aria-label="资料预览"]')).toBeNull();
    expect(summaryAppearances).toBe(0);
    expect(actions.slice(1)).toEqual([
      { method: 'outputs.library.remove', generation: 1, target },
      { method: 'outputs.library.remove', generation: 1, target },
    ]);
  } finally {
    observer.disconnect();
    await f.close();
  }
});

test('library publishes complete results and mounts only rows near the scrollport', async () => {
  const f = fixture({ active: false });
  const window = f.host.ownerDocument.defaultView!;
  const height = Object.getOwnPropertyDescriptor(window.Element.prototype, 'clientHeight')!;
  Object.defineProperty(window.Element.prototype, 'clientHeight', {
    ...height,
    get(this: Element) {
      if (this.matches('.output-library-scroll')) return 280;
      return height.get!.call(this);
    },
  });
  const offset = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'offsetHeight')!;
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
    ...offset,
    get(this: HTMLElement) {
      if (this.matches('.output-library-files li')) return 56;
      return offset.get!.call(this);
    },
  });
  const files = Array.from({ length: 60 }, (_, index) => ({
    storeId: 'store',
    sessionId: 'b',
    rootSessionId: 'b',
    sessionTitle: 'Session B',
    fileId: String(index).padStart(64, '0'),
    locator: { kind: 'delivery' as const, key: `delivery/${index}` },
    ownerRunId: 'run-b',
    name: index < 2 ? 'report.txt' : `report-${index}.txt`,
    mediaType: 'text/plain',
    size: index === 0 ? '3210000' : '10',
    publishedAt:
      index === 59 ? '' : new Date(Date.UTC(2026, 11, 1, 0, 0, 59 - index)).toISOString(),
  }));
  const cursor = [files[49]!.publishedAt, 'b', 'delivery/49'] as [string, string, string];
  const secondPage = Promise.withResolvers<void>();
  const images = Promise.withResolvers<void>();
  let secondReads = 0;
  const original = f.bridge.request.bind(f.bridge);
  f.bridge.request = async (request) => {
    if (request.method !== 'outputs.library') return original(request);
    if (request.category === 'images') {
      await images.promise;
      return { kind: 'outputs.library', page: { storeId: 'store', items: [] } };
    }
    if (request.before) {
      expect(request.before).toEqual(cursor);
      if (++secondReads === 1) {
        await secondPage.promise;
        throw Error('fixture_later_page_failed');
      }
      return { kind: 'outputs.library', page: { storeId: 'store', items: files.slice(50) } };
    }
    return {
      kind: 'outputs.library',
      page: { storeId: 'store', items: files.slice(0, 50), next: cursor },
    };
  };
  const mounted = () => Array.from(f.host.querySelectorAll('.output-library-files li'));
  const row = (position: number) => f.query(`.output-library-files [aria-posinset="${position}"]`);
  try {
    await f.render();
    await act(async () =>
      [...f.host.querySelectorAll('button')]
        .find((button) => button.textContent === '资料空间')!
        .click(),
    );
    await f.until(() => secondReads === 1);
    expect(mounted()).toHaveLength(0);
    expect(f.query('.output-library-results').getAttribute('aria-busy')).toBe('true');
    await act(async () => secondPage.resolve());
    await f.until(() => !!f.query('.output-library-notice')?.textContent?.includes('无法读取资料'));
    expect(mounted()).toHaveLength(0);
    await act(async () => f.query<HTMLButtonElement>('.output-library-notice button').click());
    await f.until(() => !!row(1));
    expect(secondReads).toBe(2);
    expect(row(1).getAttribute('aria-setsize')).toBe('60');
    expect(row(50)).toBeNull();
    expect(mounted().length).toBeLessThan(24);
    expect(f.query('.output-library').textContent).not.toContain('加载更多');

    expect(f.query('.output-library-count').textContent).toBe('60 个文件');
    expect(row(1).querySelector('.output-library-size')?.textContent).toBe('3.2 MB');
    expect(row(1).querySelector('time')?.textContent).not.toBe(
      row(2).querySelector('time')?.textContent,
    );
    const sort = f.query<HTMLButtonElement>('.output-library-sort');
    await act(async () => sort.click());
    expect(row(1).textContent).toContain('report-58.txt');
    expect(sort.getAttribute('aria-label')).toContain('最早在前');
    await act(async () => sort.click());
    expect(row(1).textContent).toContain('report.txt');
    expect(secondReads).toBe(2);

    await act(async () => row(1).querySelector<HTMLButtonElement>('.output-library-file')!.focus());
    const scroll = f.query<HTMLDivElement>('.output-library-scroll');
    await act(async () => {
      scroll.scrollTop = 55 * 56;
      scroll.dispatchEvent(new window.Event('scroll'));
    });
    await f.until(() => !!row(60));
    expect(row(1).contains(f.host.ownerDocument.activeElement)).toBe(true);
    expect(row(2)).not.toBeNull();
    expect(mounted().length).toBeLessThan(24);
    await act(async () => f.query<HTMLInputElement>('.output-library-search input').focus());
    expect(row(1)).toBeNull();
    expect(row(60).textContent).toContain('report-59.txt');
    expect(row(60).querySelector('[title="收集时间未知"]')).not.toBeNull();

    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('.output-library-filters button')]
        .find((button) => button.textContent === '图片')!
        .click(),
    );
    const previous = f.query('.output-library-results');
    expect(previous.getAttribute('aria-busy')).toBe('true');
    expect(previous.hasAttribute('inert')).toBe(true);
    expect(row(60).textContent).toContain('report-59.txt');
    expect(scroll.scrollTop).toBe(55 * 56);
    expect(f.query('.output-library-notice')).toBeNull();
    await act(async () => images.resolve());
    await f.until(
      () =>
        f.query('.output-library-notice [role="status"]')?.textContent === '没有符合条件的资料。',
    );
    expect(previous.hasAttribute('inert')).toBe(false);
    expect(scroll.scrollTop).toBe(0);
    expect(mounted()).toHaveLength(0);
    await act(async () => f.query<HTMLButtonElement>('.output-library-empty button').click());
    await f.until(() => !!row(1));
    expect(f.host.ownerDocument.activeElement).toBe(f.query('.output-library-search input'));
    expect(f.query('.output-library-filters [aria-pressed="true"]').textContent).toBe('全部');
  } finally {
    secondPage.resolve();
    images.resolve();
    await f.close();
  }
});
