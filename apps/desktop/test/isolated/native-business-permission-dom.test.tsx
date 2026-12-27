import { expect, test } from 'bun:test';
import type { Interaction, PermissionModeState, Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeBridge, NativeState, NativeWindowBridge } from '../../src/native-bridge';
import { nextDesktopPresentation, prepareDesktopDom } from '../native-page-dom.fixture';

test('plan review hides permissions while ordinary questions retain their scoped controls', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreLayout = prepareDesktopDom(dom);
  const globals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const session = {
    id: 'session',
    workspaceId: 'workspace',
    rootSessionId: 'session',
    parentSessionId: null,
    title: 'Pending plan',
    nextSeq: '0',
    deletedAt: null,
    controlRevision: '0',
    contextSelectionId: 'context',
  } satisfies Session;
  let kind: 'plan_review' | 'question' = 'plan_review';
  let permissionUnavailable = false;
  let viewLoading = false;
  let mode: PermissionModeState['mode'] = 'accept_edits',
    revision = 1;
  const card = (): Interaction => ({
    id: 'original-business-card',
    originStoreId: 'store',
    sessionId: session.id,
    presentationSessionId: session.id,
    ancestry: [session.id],
    runId: 'run',
    executionId: 'review',
    attempt: 1,
    kind,
    definitionId: kind === 'plan_review' ? 'planning.review' : 'ask_user',
    definitionVersion: '1',
    inputDigest: 'input',
    policyRevision: 'information-1',
    requiredRefs: [],
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
    request:
      kind === 'plan_review'
        ? { planId: 'p', version: '1', digest: 'digest', content: 'Exact original plan' }
        : { schema: { type: 'string', enum: ['original-choice'] } },
  });
  const state = (): NativeState => ({
    generation: 1,
    localFileReferences: true,
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    selection: {
      storeId: 'store',
      viewGeneration: 1,
      viewSelection: 1,
      canReadModelOutput: false,
      session,
      permissionUnavailable,
      viewLoading,
      permissions: {
        observationId: revision,
        mode: {
          storeId: 'store',
          sessionId: session.id,
          scopeSessionId: session.id,
          revision: String(revision),
          defaultRevision: '0',
          mode,
          defaultMode: 'accept_edits',
        },
        trust: {
          storeId: 'store',
          workspaceId: session.workspaceId,
          revision: '1',
          trusted: true,
          status: 'trusted',
          canonicalIdentity: 'workspace-identity',
          externalReadScopeDigest: 'read-scope',
          readScopes: [],
        },
      },
      runs: [
        {
          id: 'run',
          sessionId: session.id,
          originStoreId: 'store',
          originCommandId: 'original-work',
          status: 'waiting_interaction',
          isActive: true,
          createdAt: 1,
          finishedAt: null,
          reason: null,
        },
      ],
      executions: [
        {
          id: 'review',
          originStoreId: 'store',
          sessionId: session.id,
          runId: 'run',
          kind: 'tool',
          definitionId: card().definitionId,
          definitionVersion: '1',
          status: 'dispatching',
          result: null,
          resultRevision: '0',
          cancelRequestedAt: null,
        },
      ],
      interactions: [card()],
      interactionsAfterId: null,
    },
  });
  const mutations: { mode: PermissionModeState['mode']; observationId: number }[] = [],
    cancellations: string[] = [];
  let directoryReads = 0;
  let answers = 0,
    confirmations = 0,
    watcher: (() => void) | undefined;
  let confirm!: (accepted: boolean) => void;
  const bridge: NativeBridge & Partial<NativeWindowBridge> = {
    watch(callback) {
      watcher = () => callback({ generation: 1, kind: 'changed' });
      return () => {
        watcher = undefined;
      };
    },
    async request(input) {
      if (input.method === 'attach' || input.method === 'state' || input.method === 'select')
        return state();
      if (input.method === 'directory') directoryReads++;
      if (input.method === 'directory')
        return {
          storeId: 'store',
          workspaces: [{ id: 'workspace', name: 'Owned', rootUri: 'file:///workspace' }],
          sessions: [session],
        };
      if (input.method === 'messages')
        return { messages: [], nextAfterSeq: null, highWaterSeq: '0' };
      if (input.method === 'draft.read')
        return {
          id: session.id,
          storeId: 'store',
          workspaceId: session.workspaceId,
          rootSessionId: session.id,
          revision: 1,
          content: 'Original unsent draft',
        };
      if (input.method === 'permission.mode') {
        expect(input.observationId).toBe(revision);
        mutations.push({ mode: input.mode, observationId: input.observationId });
        mode = input.mode;
        revision++;
        return {
          commandId: `mode-${revision}`,
          kind: 'permission.mode',
          state: 'applied',
          receipt: {
            status: 'applied',
            mode,
            revision: String(revision),
            makeDefault: input.makeDefault,
            defaultRevision: '0',
          },
        };
      }
      if (input.method === 'interaction.answer') {
        answers++;
        return null;
      }
      if (input.method === 'caller.prepare') {
        expect(input.intent.kind).toBe('command.cancel');
        if (input.intent.kind === 'command.cancel')
          expect(input.intent.targetCommandId).toBe('original-work');
        cancellations.push(input.intent.commandId);
        return null;
      }
      return null;
    },
    confirmFullPermission() {
      confirmations++;
      return new Promise<boolean>((resolve) => {
        confirm = resolve;
      });
    },
    cancelFullPermissionConfirmation() {},
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge });
  const { NativeDesktop } = await import('../../src/native');
  const root = createRoot(document.getElementById('root')!);
  const settle = () =>
    act(async () => {
      await nextDesktopPresentation(dom);
    });
  const choose = async (label: string) => {
    const trigger = document.querySelector<HTMLButtonElement>('[data-permission-trigger]');
    expect(trigger).not.toBeNull();
    await act(async () =>
      trigger!.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
    );
    await settle();
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (node) => node.textContent?.includes(label),
    );
    expect(item).toBeDefined();
    await act(async () => item!.click());
  };
  try {
    await act(async () => root.render(<NativeDesktop testDiagnostics={false} />));
    const sessionButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.classList.contains('session-row') && node.textContent?.includes(session.title),
    )!;
    await act(async () => sessionButton.click());
    await settle();
    expect(document.querySelector('[aria-label="当前会话私有草稿"]')).toBeNull();
    expect(document.querySelector('[data-permission-trigger]')).toBeNull();
    expect(document.querySelector('.conversation-footer .plan-review-composer')).not.toBeNull();
    kind = 'question';
    await act(async () => watcher?.());
    await settle();
    const initialCard = JSON.stringify(card());
    const editor = document.querySelector('[aria-label="当前会话私有草稿"]');
    expect(editor).not.toBeNull();
    for (const [next, label] of [
      ['auto', '自动审批'],
      ['full', '完全访问'],
      ['auto', '自动审批'],
      ['accept_edits', '工作区内修改'],
      ['full', '完全访问'],
      ['accept_edits', '工作区内修改'],
    ] as const) {
      expect(document.querySelector('[aria-label="当前会话私有草稿"]')).toBe(editor);
      const before = mutations.length;
      await choose(label);
      if (next === 'full') {
        expect(mutations).toHaveLength(before);
        await act(async () => confirm(true));
      }
      await settle();
      expect(state().selection!.permissions!.mode.mode).toBe(next);
      expect(mutations).toHaveLength(before + 1);
      expect(JSON.stringify(card())).toBe(initialCard);
      expect(answers).toBe(0);
    }
    expect(confirmations).toBe(2);
    const unchanged = mutations.length;
    await choose('完全访问');
    permissionUnavailable = true;
    await act(async () => watcher?.());
    await settle();
    const blockedTrigger = document.querySelector<HTMLButtonElement>('[data-permission-trigger]');
    expect(!blockedTrigger || blockedTrigger.disabled).toBe(true);
    await act(async () => confirm(true));
    await settle();
    expect(mutations).toHaveLength(unchanged);
    expect(JSON.stringify(card())).toBe(initialCard);
    permissionUnavailable = false;
    await act(async () => watcher?.());
    await settle();

    expect(document.querySelector('[aria-label="当前会话私有草稿"]')).not.toBeNull();
    expect(document.querySelector('[data-permission-trigger]')).not.toBeNull();
    await choose('自动审批');
    await settle();
    expect(state().selection!.permissions!.mode.mode).toBe('auto');
    expect(answers).toBe(0);
    const beforeFocus = directoryReads;
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event('blur'));
      dom.window.dispatchEvent(new dom.window.Event('focus'));
    });
    await settle();
    expect(directoryReads).toBe(beforeFocus);
    // The original Run remains confirmed while the controller refreshes.
    viewLoading = true;
    permissionUnavailable = true;
    await act(async () => watcher?.());
    await settle();
    const stop = document.querySelector<HTMLButtonElement>('[aria-label="停止任务"]');
    expect(stop).not.toBeNull();
    expect(stop!.disabled).toBe(false);
    await act(async () => stop!.click());
    await settle();
    expect(cancellations).toHaveLength(1);
    expect(answers).toBe(0);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    restoreLayout();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('Windows Auto selection waits for successful setup and updates only the current manual session', async () => {
  const { fixture } = await import('./native-session-shell-dom.fixture');
  const f = fixture({ active: false }, false, undefined, true);
  const request = f.bridge.request.bind(f.bridge);
  let attempts = 0;
  let writes = 0;
  let refreshed = false;
  f.bridge.request = async (input) => {
    if (input.method === 'settings.general.sandbox.enable') attempts++;
    if (
      input.method === 'settings.general.sandbox.read' ||
      input.method === 'settings.general.sandbox.enable'
    )
      return { kind: 'settings.general.sandbox', status: attempts >= 2 ? 'ready' : 'hidden' };
    if (input.method === 'permission.mode') {
      expect(refreshed).toBe(true);
      expect(input.mode).toBe('auto');
      expect(input.makeDefault).toBe(false);
      writes++;
      return {
        commandId: 'auto',
        kind: 'permission.mode',
        state: 'applied',
        receipt: {
          status: 'applied',
          mode: 'auto',
          revision: '2',
          makeDefault: false,
          defaultRevision: '1',
        },
      };
    }
    if (input.method === 'permission.refresh') refreshed = true;
    const result = await request(
      input.method === 'permission.refresh'
        ? { method: 'state', generation: input.generation }
        : input,
    );
    if (result && 'selection' in result && result.selection?.permissions) {
      const copy = structuredClone(result);
      const mode = copy.selection!.permissions!.mode;
      mode.mode = writes ? 'auto' : 'accept_edits';
      mode.revision = writes ? '2' : '1';
      return copy;
    }
    return result;
  };
  const trigger = () => f.query('[data-permission-trigger]');
  const selectAuto = async () => {
    await act(async () => {
      trigger().dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const item = document.querySelector<HTMLElement>('.permission-menu-requirement')!;
    await act(async () => item.click());
  };
  try {
    await f.render();
    await f.ready('a');
    await selectAuto();
    expect(attempts).toBe(1);
    expect(writes).toBe(0);
    expect(trigger().textContent).toBe('工作区内修改');
    await selectAuto();
    await f.until(() => trigger().textContent === '自动审批');
    expect(attempts).toBe(2);
    expect(writes).toBe(1);
  } finally {
    await f.close();
  }
});

test('Windows desktop asks on startup, retries in the permission menu and re-reads the original session', async () => {
  const { fixture } = await import('./native-session-shell-dom.fixture');
  const f = fixture({ active: false }, false, undefined, true);
  let status = 'offer',
    enables = 0,
    refreshes = 0;
  const request = f.bridge.request.bind(f.bridge);
  f.bridge.request = async (input) => {
    if (
      input.method === 'settings.general.sandbox.read' ||
      input.method === 'settings.general.sandbox.enable'
    ) {
      if (input.method === 'settings.general.sandbox.enable') {
        enables++;
        status = enables === 1 ? 'hidden' : 'ready';
      }
      return { kind: 'settings.general.sandbox', status: status as 'ready' | 'offer' | 'hidden' };
    }
    if (input.method === 'permission.refresh') refreshes++;
    const result = await request(
      input.method === 'permission.refresh'
        ? { method: 'state', generation: input.generation }
        : input,
    );
    if (
      status !== 'ready' &&
      result &&
      'selection' in result &&
      result.selection?.permissions?.mode.mode === 'auto'
    ) {
      const copy = structuredClone(result);
      copy.selection!.permissions!.mode.mode = 'accept_edits';
      return copy;
    }
    return result;
  };
  const label = () => f.query('[data-permission-trigger]').textContent;
  const foreground = () =>
    act(async () => {
      window.dispatchEvent(new f.dom.window.Event('focus'));
    });
  try {
    await f.render();
    await f.until(() => enables === 1);
    expect(label()).toBe('工作区内修改');
    expect(f.host.textContent).not.toContain('启用沙箱');
    await foreground();
    expect(enables).toBe(1);
    expect(refreshes).toBe(0);
    await act(async () =>
      f.query('[data-permission-trigger]').dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    const enable = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.querySelector('.permission-menu-copy > span')?.textContent === '自动审批',
    )!;
    expect(enable.querySelector('.permission-menu-requirement')?.textContent).toBe('需启用沙盒');
    expect(enable.querySelector('small')?.textContent).toBe('自动审核有风险的命令');
    await act(async () => enable.click());
    await f.until(() => label() === '自动审批');
    expect(refreshes).toBe(1);
    status = 'hidden';
    await foreground();
    await f.until(() => label() === '工作区内修改');
    await f.click('b');
    await f.ready('b');
    expect(label()).toBe('完全访问');
    status = 'ready';
    await foreground();
    expect(label()).toBe('完全访问');
    expect(enables).toBe(2);
    expect(f.requests.filter((r) => r.method === 'permission.mode')).toHaveLength(0);
  } finally {
    await f.close();
  }
});
