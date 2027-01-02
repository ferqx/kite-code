import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeResult } from '../../../src/native-bridge';
import { backgroundItem } from '../../background-item.fixture';
import { prepareDesktopDom, promptValue } from '../../native-page-dom.fixture';
import {
  createRoot,
  fixture,
  until,
  useNativeEnvironment,
  waitForNativeDirectory,
} from './fixture';

export function registerTabsTests() {
  test('new tab shows changes only for Git workspaces and keeps trajectory available', async () => {
    const f = fixture();
    const git = { executionRootUri: 'file:///workspace', count: 0, truncated: false };
    let canReadTrajectory = false;
    f.override(({ method }) => {
      if (method !== 'attach' && method !== 'state' && method !== 'select') return;
      const state = f.baseState();
      return { ...state, selection: { ...state.selection!, canReadTrajectory } };
    });
    const cards = () =>
      [...f.host.querySelectorAll('.native-browser-new-tab-tools button')].map(
        (button) => button.textContent,
      );
    try {
      await f.render();
      await f.click('Original');
      await f.click('浏览面板');
      expect(f.host.querySelector('.native-browser-new-tab-tools')).toBeNull();
      canReadTrajectory = true;
      f.setWorkspaceGit({ ...git, repository: false });
      await f.update('Directory checked');
      expect(cards()).toEqual(['执行轨迹']);
      f.setWorkspaceGit({ ...git, repository: true });
      await f.update('Git initialized');
      expect(cards()).toEqual(['变更', '执行轨迹']);
      f.setWorkspaceGit({ ...git, repository: false });
      await f.update('Git removed');
      expect(cards()).toEqual(['执行轨迹']);
    } finally {
      await f.close();
    }
  });

  test('a long saved history resumes the original message tree without a passive preview', async () => {
    const f = fixture(true);
    const view = f.host.ownerDocument.defaultView!;
    const originalBounds = view.HTMLElement.prototype.getBoundingClientRect;
    view.HTMLElement.prototype.getBoundingClientRect = function () {
      const row = this.closest<HTMLElement>('[data-conversation-layout-row]');
      if (row) {
        const index = Number(row.dataset.conversationLayoutRow?.split('-').at(-1));
        return new view.DOMRect(40, (Number.isFinite(index) ? index : 1) * 24, 500, 24);
      }
      if (this.matches('.history-panel,.conversation-viewport,.reading-column'))
        return new view.DOMRect(0, 0, 680, 84);
      return originalBounds.call(this);
    };
    const count = 108;
    const first = { ...f.baseState().selection!.session, nextSeq: String(count) };
    const second = { ...first, id: 'secondary', title: 'Secondary project chat', nextSeq: '1' };
    const markdown = Array.from({ length: 52 }, (_, index) => `**item ${index}**`).join(' ');
    let attached = first;
    let serial = 1;
    let returning = false;
    let pendingSelection: (() => void) | undefined;
    let pendingHistory: (() => void) | undefined;
    const selection = () => {
      const base = f.baseState();
      const original = base.selection!;
      return {
        ...base,
        selection: {
          ...original,
          session: attached,
          viewSelection: serial,
          viewGeneration: serial,
          runs: attached === first ? original.runs : [],
          activeCommand: attached === first ? original.activeCommand : undefined,
          permissions: original.permissions && {
            ...original.permissions,
            mode: {
              ...original.permissions.mode,
              sessionId: attached.id,
              scopeSessionId: attached.id,
            },
          },
        },
      };
    };
    f.override((request) => {
      if (request.method === 'attach' || request.method === 'state') return selection();
      if (request.method === 'select') {
        const admit = () => {
          attached = request.sessionId === first.id ? first : second;
          serial = request.activationId ?? serial + 1;
          return selection();
        };
        if (returning && request.sessionId === first.id)
          return new Promise<NativeResult>((resolve) => {
            pendingSelection = () => resolve(admit());
          });
        return admit();
      }
      if (request.method === 'directory')
        return {
          storeId: 'store',
          sessions: [first, second],
          workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
        };
      if (request.method === 'draft.read')
        return {
          id: request.sessionId,
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: request.sessionId,
          revision: 1,
          content:
            request.sessionId === first.id ? 'Primary private draft' : 'Secondary private draft',
        };
      if (request.method !== 'messages') return;
      const primary = request.sessionId === first.id;
      const history: Message[] = Array.from({ length: primary ? count : 1 }, (_, index) => ({
        id: `${request.sessionId}-warm-${index + 1}`,
        sessionId: request.sessionId,
        seq: String(index + 1),
        role: 'assistant',
        status: 'complete',
        runId: null,
        content: primary
          ? `${returning ? 'Verified primary' : 'Previously seen primary'} ${index + 1}\n\n${markdown}`
          : 'Secondary transcript',
      }));
      const reply = { messages: history, highWaterSeq: String(history.length), nextAfterSeq: null };
      if (returning && primary && !pendingHistory)
        return new Promise<NativeResult>((resolve) => {
          pendingHistory = () => resolve(reply);
        });
      return reply;
    });
    const preview = () => f.host.querySelector<HTMLElement>('.conversation-viewport-preview');
    const pending = () => f.host.querySelector('[data-presentation-pending]');
    try {
      await f.render();
      await f.click('Original');
      await until(() => f.host.textContent?.includes('Previously seen primary 1') === true, 9000);
      const originalViewport = f.host.querySelector('.conversation-viewport');
      expect(originalViewport).not.toBeNull();
      await act(async () => {
        await new Promise<void>((resolve) =>
          view.requestAnimationFrame(() => setTimeout(resolve, 0)),
        );
      });
      await f.click(second.title);
      await until(() => f.host.textContent?.includes('Secondary transcript') === true);
      expect(f.host.textContent).not.toContain('Previously seen primary');
      returning = true;
      await f.click('Original');
      await until(() => !!pendingSelection);
      expect(preview()).toBeNull();
      expect(f.host.querySelector('.conversation-viewport')).toBe(originalViewport);
      expect(pending()).toBeNull();
      expect(f.host.textContent).not.toContain('Secondary transcript');
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Primary private draft',
      );
      await act(async () => pendingSelection?.());
      await until(() => !!pendingHistory);
      expect(attached.id).toBe(first.id);
      expect(preview()).toBeNull();
      expect(f.host.querySelector('.conversation-viewport')).toBe(originalViewport);
      expect(pending()).toBeNull();
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Primary private draft',
      );
      await act(async () => pendingHistory?.());
      await until(
        () => !preview() && f.host.textContent?.includes('Verified primary 1') === true,
        9000,
      );
      expect(f.host.textContent).not.toContain('Previously seen primary');
      expect(pending()).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('first exact child visit uses its verified carrier before a pending directory refresh completes', async () => {
    const f = fixture(true);
    try {
      await f.render();
      await f.click('Original');
      const before = f.requests.filter((request) => request.method === 'background.open').length;
      f.holdDirectory();
      await f.update('First child record');
      expect(f.requests.filter((request) => request.method === 'background.open')).toHaveLength(
        before + 1,
      );
      f.hold();
      await f.open();
      await until(() => !!f.heldId());
      expect(
        f.requests.filter((request) => request.method === 'background.child.open'),
      ).toHaveLength(1);
      expect(f.host.querySelector('.session-header')!.textContent).toContain('Original');
      expect(f.host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain(
        'Live child',
      );
      await f.release();
      await until(() =>
        f.requests.some(
          (request) => request.method === 'background.child.close' && request.readId === f.heldId(),
        ),
      );
      await f.waitForText('First child record');
      expect(f.host.textContent).toContain('First child record');
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      await f.click('关闭标签页：Live child');
      expect(f.host.textContent).toContain('Parent transcript');
      await f.releaseDirectory();
      expect(f.host.textContent).not.toContain('First child record');
      expect(f.requests.some((request) => request.method === 'background.stop')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('reopening the summary uses the initialized project Git status without opening the file reader', async () => {
    const f = fixture();
    try {
      f.setWorkspaceGit({
        repository: true,
        branch: 'main',
        executionRootUri: 'file:///workspace',
        count: 1000,
        totalCount: 6274,
        truncated: true,
        lineTotals: { added: 722, removed: 101 },
      });
      await f.render();
      await f.click('Original');
      if (f.host.querySelector('button[aria-label="显示会话摘要"]')) await f.click('显示会话摘要');
      const row = () => f.host.querySelector<HTMLButtonElement>('button.summary-change-row');
      const summaryMode = () =>
        f.host.querySelector<HTMLElement>('.client-main-panel')?.dataset.environmentMode;
      const counts = () =>
        [...(row()?.querySelectorAll('[data-delta]') ?? [])].map((node) => node.textContent);
      expect(row()?.querySelector('.summary-change-branch')?.textContent).toBe('main');
      expect(row()?.textContent).toContain('6274 个变更文件');
      expect(counts()).toEqual(['+722', '−101']);
      await f.click('隐藏会话摘要');
      expect(summaryMode()).toBe('closed');
      await f.click('显示会话摘要');
      expect(summaryMode()).not.toBe('closed');
      expect(row()?.querySelector('.summary-change-branch')?.textContent).toBe('main');
      expect(row()?.textContent).toContain('6274 个变更文件');
      expect(counts()).toEqual(['+722', '−101']);
      expect(f.requests.some((request) => request.method === 'workspaceChanges.list')).toBe(false);
      expect(f.host.textContent).toContain('Parent transcript');
    } finally {
      await f.close();
    }
  });

  test('ordinary sessions hide background aggregates for live, unknown and unavailable observations', async () => {
    const f = fixture();
    try {
      await f.render();
      await f.click('Original');
      for (const status of ['planned', 'dispatching', 'running', 'outcome_unknown'] as const) {
        f.executions([{ ...backgroundItem(2).execution, result: null, status }]);
        await f.update('Child prefix');
        expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
        expect(f.host.textContent).not.toContain('后台状态：');
        expect(f.host.textContent).not.toContain('历史已完整读取至固定高水位');
        expect(f.host.textContent).toContain('Parent transcript');
        expect(f.host.querySelector('[aria-label="会话摘要"]')).not.toBeNull();
      }
      await f.backgroundUnavailable(true);
      expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
      expect(f.host.querySelector('.background-stale')).toBeNull();
      expect(f.host.textContent).not.toContain('上次状态 · 待核实');
      await f.backgroundUnavailable(false);
      await f.unavailable(true);
      expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
      expect(f.host.textContent).toContain('Parent transcript');
      expect(f.requests.some((request) => request.method === 'caller.submit')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('closing or collapsing a running child preserves saved parent messages before pending Tool metadata completes', async () => {
    for (const target of ['关闭标签页：Live child', '浏览面板']) {
      const f = fixture(true, true);
      f.runningParent();
      try {
        await f.render();
        await f.click('Original');
        expect(f.requests.some((request) => request.method === 'toolMessages.list')).toBe(true);
        // Admit the parent once, then exercise retained reading during a new scan.
        await f.releaseMetadata();
        await f.waitForText('Original parent delegation request');
        expect(f.host.textContent).toContain('Parent transcript');
        const parentMessage = f.host.querySelector('.message.assistant')!;
        expect(parentMessage).not.toBeNull();
        await f.holdMetadataForHistoryRefresh();
        expect(f.pendingMetadata()).toBe(true);
        expect(f.host.querySelector('.message.assistant')).toBe(parentMessage);
        await f.open();
        await f.waitForText('Child prefix');
        expect(f.host.textContent).toContain('Child prefix');
        f.holdParent();
        await f.updateParent('Parent transcript');
        await f.click(target);
        await f.waitForText('Original parent delegation request');
        // The refreshed metadata response and running child remain pending.
        expect(f.pendingMetadata()).toBe(true);
        expect(f.host.querySelector('.message.assistant')).toBe(parentMessage);
        expect(f.host.textContent).toContain('Original parent delegation request');
        expect(f.host.textContent).toContain('Parent transcript');
        expect(f.host.textContent).not.toContain('Child prefix');
        expect(f.host.textContent).not.toContain('Original accepted child receipt');
        expect(f.host.querySelector('.conversation-loading')).toBeNull();
        expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
          false,
        );
        expect(f.host.querySelector<HTMLButtonElement>('.composer-actions button')!.disabled).toBe(
          true,
        );
        expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
          'Original private draft',
        );
        await f.edit('Draft while child and metadata remain pending');
        expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
          'Draft while child and metadata remain pending',
        );
        await f.releaseParent();
        expect(f.pendingMetadata()).toBe(true);
        expect(f.host.querySelector('.message.assistant')).toBe(parentMessage);
        expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
          false,
        );
        await f.open();
        await f.waitForText('Child prefix');
        expect(f.host.textContent).toContain('Child prefix');
        await f.click('关闭标签页：Live child');
        await f.releaseMetadata();
        expect(f.host.textContent).toContain('Original parent delegation request');
        expect(f.host.querySelector('.conversation-loading')).toBeNull();
        expect(
          f.requests.some((request) =>
            ['submit', 'caller.prepare', 'caller.submit', 'background.cancel'].includes(
              request.method,
            ),
          ),
        ).toBe(false);
      } finally {
        await f.close();
      }
    }
  });

  test('test diagnostics retain child read identities without adding history, turn or job rows to the footer', async () => {
    const f = fixture();
    const job = { ...backgroundItem(2).execution, result: null };
    f.executions([
      job,
      { ...job, id: 'stopping', status: 'dispatching', cancelRequestedAt: 1 },
      { ...job, id: 'unknown', status: 'outcome_unknown' },
      { ...job, id: 'ended', status: 'succeeded' },
      { ...job, id: 'other-session', sessionId: 'other' },
      { ...job, id: 'old-store', originStoreId: 'old' },
      { ...job, id: 'tool', kind: 'tool' },
    ]);
    try {
      await f.render(true);
      await f.click('Original');
      const verifyFooter = () => {
        expect(f.host.querySelector('[aria-label="当前会话后台状态"]')).toBeNull();
        expect(f.host.querySelector('.conversation-footer')?.textContent).not.toMatch(
          /历史已完整读取至固定高水位|轮次：|后台状态：/,
        );
      };
      verifyFooter();
      await f.backgroundUnavailable(true);
      verifyFooter();
      expect(f.host.textContent).toContain('执行状态待核实');
      await f.backgroundUnavailable(false);
      await f.open();
      await f.waitForText('Child prefix');
      expect(f.host.textContent).toContain('已完整读取子日志至固定序号');
      expect(f.host.textContent).toContain('original-child-run');
      expect(f.host.textContent).toContain('Child prefix');
    } finally {
      await f.close();
    }
  });

  test('a renderer compiled without diagnostics cannot expose aggregates or child identities through component opt-in', async () => {
    const previous = Object.getOwnPropertyDescriptor(
      globalThis,
      '__KITE_DESKTOP_TEST_DIAGNOSTICS__',
    );
    Object.defineProperty(globalThis, '__KITE_DESKTOP_TEST_DIAGNOSTICS__', {
      configurable: true,
      value: false,
    });
    const f = fixture();
    f.executions([{ ...backgroundItem(2).execution, result: null }]);
    try {
      await f.render(true);
      await f.click('Original');
      expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
      expect(f.host.textContent).not.toContain('会话工具');
      await f.open();
      await f.waitForText('Child prefix');
      expect(f.host.textContent).toContain('Child prefix');
      const environmentIcon = f.host.querySelector('[aria-label="会话摘要"] [data-child-icon]')!;
      const tabIcon = f.host.querySelector('[role="tab"] [data-child-icon]')!;
      expect(tabIcon.getAttribute('data-child-icon')).toBe(
        environmentIcon.getAttribute('data-child-icon'),
      );
      expect(tabIcon.getAttribute('data-child-color')).toBe(
        environmentIcon.getAttribute('data-child-color'),
      );
      expect(f.host.textContent).not.toContain('已完整读取子日志至固定序号');
      expect(f.host.textContent).not.toContain('original-child-run');
    } finally {
      await f.close();
      if (previous)
        Object.defineProperty(globalThis, '__KITE_DESKTOP_TEST_DIAGNOSTICS__', previous);
      else Reflect.deleteProperty(globalThis, '__KITE_DESKTOP_TEST_DIAGNOSTICS__');
    }
  });

  test('live child tabs retain the parent title, transcript, draft and active history reader', async () => {
    const f = fixture();
    const childRunId = 'original-child-run';
    const childModelId = 'live-child-model';
    const childBody = (content: string): Parameters<typeof f.childBody>[0] => ({
      upperSeq: '1',
      messages: [
        {
          id: 'child-message',
          sessionId: 'child',
          seq: '1',
          role: 'assistant',
          runId: childRunId,
          sourceIds: [childModelId],
          firstOutput: 'content',
          status: 'incomplete',
          content,
        },
      ],
      modelOutputs: [],
      presentation: {
        runs: [
          {
            id: childRunId,
            sessionId: 'child',
            originStoreId: 'store',
            status: 'running',
            isActive: true,
            createdAt: 1000,
            finishedAt: null,
            reason: null,
          },
        ],
        tools: [],
        executions: [
          {
            id: childModelId,
            sessionId: 'child',
            runId: childRunId,
            originStoreId: 'store',
            kind: 'model',
            definitionId: 'model',
            definitionVersion: '1',
            status: 'running',
            resultRevision: '0',
            parentExecutionId: null,
            cancelRequestedAt: null,
          },
        ],
      },
    });
    f.childBody(childBody('Child prefix'));
    f.scopedEnvironment();
    try {
      await f.render();
      await f.click('Original');
      expect(f.listeners.size).toBe(1);
      const observations = f.requests.filter((request) => request.method === 'state').length;
      await act(async () => {
        for (const listener of f.listeners)
          listener({
            kind: 'context.estimateReady',
            generation: 1,
            storeId: 'store',
            sessionId: 'root',
          });
      });
      expect(f.requests.filter((request) => request.method === 'state')).toHaveLength(observations);
      expect(f.host.textContent).toContain('Parent transcript');
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Original private draft',
      );
      const parentHeader = f.host.querySelector('.session-header')!,
        parentViewport = f.host.querySelector('.conversation-viewport')!,
        parentInput = f.host.querySelector('textarea.prompt-editor')!;
      await f.edit('Parent draft while child streams 雪🙂');
      const beforeOpening = f.requests.length;
      await f.open();
      await f.waitForText('Child prefix');
      expect(f.host.textContent).toContain('Child prefix');
      expect(f.host.textContent).not.toContain('已完整读取子日志至固定序号');
      expect(f.host.textContent).not.toContain('original-child-run');
      expect(f.host.textContent).toContain('Parent transcript');
      expect(f.host.querySelector('.session-header')).toBe(parentHeader);
      expect(parentHeader.textContent).toContain('Original');
      expect(f.host.querySelector('.conversation-viewport')).toBe(parentViewport);
      expect(f.host.querySelector('textarea.prompt-editor')).toBe(parentInput);
      expect(promptValue(parentInput)).toBe('Parent draft while child streams 雪🙂');
      expect(
        f.requests.slice(beforeOpening).some((request) => request.method === 'messages.close'),
      ).toBe(false);
      expect(
        [...f.host.querySelectorAll('button')].some(
          (button) => button.textContent === '返回主会话',
        ),
      ).toBe(false);
      const parentReads = f.requests.filter((request) => request.method === 'messages').length;
      const childPane = f.host.querySelector('.session-tab-child')!;
      const response = childPane.querySelector('.agent-turn-running')!;
      expect(response?.querySelector('[role="status"]')?.textContent).toBe('进行中');
      await f.refreshing(true);
      expect(childPane.querySelector('.agent-turn-running') === response).toBe(true);
      f.childBody(childBody('Child prefix with live tail 雪🙂'));
      await f.update('Child prefix with live tail 雪🙂');
      await f.waitForText('Child prefix with live tail 雪🙂');
      expect(childPane.querySelector('.agent-turn-running') === response).toBe(true);
      expect(childPane.querySelector('.conversation-loading')).toBeNull();
      await f.refreshing(false);
      expect(f.host.textContent).toContain('Child prefix with live tail 雪🙂');
      expect(f.requests.filter((request) => request.method === 'messages').length).toBeGreaterThan(
        parentReads,
      );
      expect(f.requests.filter((request) => request.method === 'state').length).toBeGreaterThan(0);
      f.holdParent();
      await f.updateParent('Parent updated while child stays open');
      expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
        'Child prefix with live tail 雪🙂',
      );
      expect(f.host.querySelector('.conversation-viewport')).toBe(parentViewport);
      expect(parentViewport.textContent).toContain('Parent transcript');
      await f.releaseParent();
      expect(parentViewport.textContent).toContain('Parent updated while child stays open');
      await f.click('关闭标签页：Live child');
      expect(f.host.textContent).toContain('Parent updated while child stays open');
      expect(f.host.textContent).not.toContain('Child prefix with live tail');
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Parent draft while child streams 雪🙂',
      );
      expect(f.requests.filter((request) => request.method === 'messages').length).toBeGreaterThan(
        parentReads,
      );
    } finally {
      await f.close();
    }
  });

  test('the same child reuses its sidebar tab and switching to the browser retires a pending child read', async () => {
    const f = fixture();
    try {
      await f.render();
      await f.click('Original');
      await f.open();
      await f.waitForText('Child prefix');
      await f.open();
      expect(
        [...f.host.querySelectorAll('[role="tab"]')].filter(
          (tab) => tab.textContent === 'Live child',
        ),
      ).toHaveLength(1);
      f.hold();
      await f.update('Late tail after switching to browser');
      for (let attempt = 0; attempt < 50 && !f.heldId(); attempt++)
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        });
      const readId = f.heldId();
      expect(readId).toBeDefined();
      await f.click('新建标签页');
      expect(f.host.querySelector('.session-tab-child') === null).toBe(true);
      expect(
        f.requests.some(
          (request) => request.method === 'background.child.close' && request.readId === readId,
        ),
      ).toBe(true);
      await f.release();
      expect(f.host.textContent).not.toContain('Late tail after switching to browser');
      expect(f.host.textContent).toContain('Parent transcript');
      const opens = f.requests.filter(
        (request) => request.method === 'background.child.open',
      ).length;
      await f.click('Live child');
      await f.waitForText('Late tail after switching to browser');
      expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
        'Late tail after switching to browser',
      );
      expect(
        f.requests.filter((request) => request.method === 'background.child.open').length,
      ).toBeGreaterThan(opens);
      await f.click('浏览面板');
      expect(f.host.querySelector('.session-tab-child') === null).toBe(true);
      await f.click('浏览面板');
      await f.waitForText('Late tail after switching to browser');
      expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
        'Late tail after switching to browser',
      );
      await f.click('关闭标签页：Live child');
      expect(
        [...f.host.querySelectorAll('[role="tab"]')].some(
          (tab) => tab.textContent === 'Live child',
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('reselecting the visible child keeps its transcript and current reader in the parent document', async () => {
    const f = fixture();
    try {
      await f.render();
      await f.click('Original');
      await f.open();
      await f.waitForText('Child prefix');
      const parent = f.host.querySelector('.history-panel .conversation')!;
      const child = f.host.querySelector('.session-tab-child .conversation')!;
      expect(child.ownerDocument).toBe(parent.ownerDocument);
      const opens = f.requests.filter(({ method }) => method === 'background.child.open').length;
      await f.open();
      await f.open();
      expect(f.host.querySelector('.session-tab-child .conversation')).toBe(child);
      expect(f.requests.filter(({ method }) => method === 'background.child.open')).toHaveLength(
        opens,
      );
      await f.click('关闭标签页：Live child');
      expect(child.isConnected).toBe(false);
      expect(parent.isConnected).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('the summary opens its exact child during a paused parent handoff with independent read authority', async () => {
    const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
    const restoreLayout = prepareDesktopDom(dom);
    const previous = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    const host = dom.window.document.getElementById('root')!;
    const root = createRoot(host);
    const item = backgroundItem(1, true);
    const directoryReads: string[] = [];
    const opens: [string, string][] = [];
    const reading = { storeId: 'store', rootSessionId: item.rootSession.id, viewSelection: 1 };
    const bridge: NativeBridge = {
      watch: () => () => {},
      async request(request) {
        if (request.method !== 'background.open') return null;
        directoryReads.push(request.readId);
        return {
          ...reading,
          kind: 'background.page',
          viewGeneration: 1,
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [item],
        };
      },
    };
    function Harness({ paused, childPaused }: { paused: boolean; childPaused: boolean }) {
      const environment = useNativeEnvironment({
        bridge,
        generation: 1,
        selection: {
          storeId: reading.storeId,
          viewGeneration: 1,
          viewSelection: reading.viewSelection,
          session: item.rootSession,
          runs: [],
          executions: [],
          interactions: [],
          interactionsAfterId: null,
          canReadModelOutput: false,
        },
        childReading: reading,
        childPaused,
        revision: 0,
        unavailable: paused,
        paused,
        onChanged: async () => {},
        onOpenChild: (sessionId, executionId) => opens.push([sessionId, executionId]),
      });
      return environment.card();
    }
    try {
      await act(async () => root.render(<Harness paused={false} childPaused={false} />));
      const button = () =>
        host.querySelector<HTMLButtonElement>('button[aria-label^="查看子 Agent 详情"]')!;
      expect(button()).not.toBeNull();
      await act(async () => root.render(<Harness paused={true} childPaused={true} />));
      await act(async () => button().click());
      expect(opens).toEqual([]);
      await act(async () => root.render(<Harness paused={true} childPaused={false} />));
      await act(async () => button().click());
      expect(opens).toEqual([[item.childSession!.id, item.execution.id]]);
      expect(directoryReads).toHaveLength(1);
    } finally {
      await act(async () => root.unmount());
      restoreLayout();
      Object.assign(globalThis, previous);
      dom.window.close();
    }
  });

  test('an active child tab reacquires its exact carrier automatically after a history epoch reset', async () => {
    const f = fixture();
    try {
      await f.render();
      await f.click('Original');
      await f.open();
      await f.waitForText('Child prefix');
      const selectedTab = f.host.querySelector('[role="tab"][aria-selected="true"]');
      const opensBefore = f.requests.filter(
        (request) => request.method === 'background.child.open',
      );
      expect(opensBefore).toHaveLength(1);
      const first = opensBefore[0]!;
      await f.resetHistory();
      for (
        let attempt = 0;
        attempt < 50 &&
        f.requests.filter((request) => request.method === 'background.child.open').length ===
          opensBefore.length;
        attempt++
      )
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        });
      await f.waitForText('Child prefix');
      const opensAfter = f.requests.filter((request) => request.method === 'background.child.open');
      expect(opensAfter.length).toBeGreaterThan(opensBefore.length);
      const resumed = opensAfter[opensBefore.length]!;
      expect(resumed.executionId).toBe(first.executionId);
      expect(resumed.cursor).toBeUndefined();
      expect(opensAfter.every((request) => request.executionId === first.executionId)).toBe(true);
      expect(f.host.querySelector('[role="tab"][aria-selected="true"]') === selectedTab).toBe(true);
      expect(f.host.querySelector('.session-tab-child')!.textContent).toContain('Child prefix');
      await f.update('Child tail after epoch reset');
      await f.waitForText('Child tail after epoch reset');
      expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
        'Child tail after epoch reset',
      );
    } finally {
      await f.close();
    }
  });

  test('opening the selected parent preserves its child tab without selecting again', async () => {
    const f = fixture();
    try {
      await f.render();
      await f.click('Original');
      await f.open();
      await f.waitForText('Child prefix');
      expect(f.host.textContent).toContain('Child prefix');
      const selections = f.requests.filter((request) => request.method === 'select').length;
      await f.click('Original');
      await f.waitForText('Parent transcript');
      expect(f.host.textContent).toContain('Parent transcript');
      expect(f.host.querySelector('.session-tab-child')!.textContent).toContain('Child prefix');
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Original private draft',
      );
      expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(selections);
    } finally {
      await f.close();
    }
  });

  test.each([
    ['failed', 'image_delivery_outcome_unknown', '图片处理结果未确认', '本轮异常结束'],
    ['interrupted', 'owner_lost', '本轮执行已中断', '本轮执行已中断'],
  ] as const)('reloading the selected conversation closes the %s advisory without replacing it', async (status, reason, label, fallback) => {
    const f = fixture(true);
    f.runningParent();
    try {
      await f.render();
      await f.click('Original');
      await f.waitForText('Parent transcript');
      f.settleParent(status, reason);
      await f.update('Unchanged child');
      await until(
        () => f.host.querySelector('.turn-failure')?.getAttribute('aria-label') === label,
      );

      await f.resetHistory();
      await until(
        () => f.host.querySelector('.turn-failure')?.getAttribute('aria-label') === label,
      );

      await f.unmount();
      const renderedNotices: string[] = [];
      const observer = new f.host.ownerDocument.defaultView!.MutationObserver(() => {
        if (f.host.querySelector('.turn-failure')) renderedNotices.push(label);
        if (f.host.textContent?.includes(fallback)) renderedNotices.push(fallback);
      });
      observer.observe(f.host, { childList: true, characterData: true, subtree: true });
      try {
        await f.render();
        await f.click('Original');
        await f.waitForText('Parent transcript');
        expect(f.host.querySelector('.turn-failure')).toBeNull();
        expect(f.host.textContent).not.toContain(fallback);
        expect(f.host.textContent).toContain('用时');
        expect(renderedNotices).toEqual([]);
      } finally {
        observer.disconnect();
      }
    } finally {
      await f.close();
    }
  });

  test('same-selection refresh and permission recovery keep hot compression quiet', async () => {
    const f = fixture(true, false, '', true);
    try {
      await f.render();
      await f.click('Original');
      await until(() => f.host.textContent?.includes('Parent transcript') === true);
      const assertQuiet = () => {
        expect(f.host.querySelector('.context-compacted')).toBeNull();
        expect(f.host.textContent).not.toContain('进行中');
        expect(f.host.textContent).toContain('Parent transcript');
      };
      assertQuiet();
      for (let index = 0; index < 3; index++) {
        await f.refreshing(true);
        assertQuiet();
        await f.refreshing(false);
        assertQuiet();
      }
      await f.unavailable(true);
      expect(f.host.querySelector('.context-compacted')).toBeNull();
      expect(f.host.textContent).toContain('Parent transcript');
      await f.unavailable(false);
      assertQuiet();
    } finally {
      await f.close();
    }
  });

  test('repeated reply calibrations retain controls and transcript while history failures recover without external notices', async () => {
    const f = fixture(true);
    try {
      await f.render();
      await f.click('Original');
      const viewport = f.host.querySelector('.conversation-viewport'),
        message = f.host.querySelector('.message.assistant'),
        input = f.host.querySelector('textarea.prompt-editor'),
        permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]');
      expect(permission).not.toBeNull();
      expect(permission!.disabled).toBe(false);
      const footerText = f.host.querySelector('.conversation-footer')!.textContent;
      for (let index = 0; index < 8; index++) {
        f.holdParent();
        const text = `Parent transcript reply update ${index}`;
        await f.updateParent(text);
        expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
        expect(f.host.querySelector('.message.assistant') === message).toBe(true);
        expect(f.host.querySelector('textarea.prompt-editor') === input).toBe(true);
        expect(f.host.querySelector('[data-permission-trigger]') === permission).toBe(true);
        expect(permission!.disabled).toBe(false);
        expect(f.host.querySelector<HTMLButtonElement>('.composer-actions button')!.disabled).toBe(
          true,
        );
        expect(message!.textContent).not.toContain(text);
        expect(f.host.querySelector('.conversation-footer')!.textContent).toBe(footerText);
        await f.releaseParent();
        expect(f.host.querySelector('[data-permission-trigger]') === permission).toBe(true);
        expect(permission!.disabled).toBe(false);
        expect(f.host.querySelector('.message.assistant') === message).toBe(true);
        expect(message!.textContent).toContain(text);
        expect(f.host.querySelector('.conversation-footer')!.textContent).toBe(footerText);
      }
      f.failParent();
      await f.update('failed read');
      expect(f.host.textContent).not.toContain('历史尚未完整校准');
      expect(f.host.textContent).not.toContain('重新加载会话');
      expect(f.host.textContent).toContain('Parent transcript');
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        true,
      );
      f.failParent(false);
      await until(
        () =>
          f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled === false,
      );
      expect(f.host.textContent).not.toContain('历史尚未完整校准');
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        false,
      );
      await f.unavailable(true);
      expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
      expect(
        f.requests.some((request) =>
          ['submit', 'caller.prepare', 'caller.submit', 'permission.mode'].includes(request.method),
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('ordinary history and View refreshes retain actual active Run timer while read failures retry', async () => {
    const f = fixture(true);
    f.runningParent();
    f.streamingParent();
    try {
      await f.render();
      await f.click('Original');
      const status = f.host.querySelector('.agent-turn-running')!,
        label = status.querySelector('[role="status"]'),
        permission = f.host.querySelector('[data-permission-trigger]')!,
        input = f.host.querySelector('.composer textarea.prompt-editor');
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      expect(label).not.toBeNull();
      expect(f.host.querySelector('.conversation-trace')).toBeNull();
      for (let index = 0; index < 8; index++) {
        f.holdParent();
        await f.updateParent(`running reply ${index}`);
        expect(f.host.querySelector('.agent-turn-running') === status).toBe(true);
        expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
        expect(status.querySelector('[role="status"]')).toBe(label);
        await f.releaseParent();
        await f.refreshing(true);
        expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
        expect(status.querySelector('[role="status"]')).toBe(label);
        expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
        expect(f.host.querySelector('[data-permission-trigger]')).toBe(permission);
        // A transient refresh permits choosing a mode, but cannot submit a write
        // until Main confirms the current observation. The permission-switch
        // browser fixture covers choosing a mode across that handoff.
        expect((permission as HTMLButtonElement).disabled).toBe(false);
        expect(f.requests.some(({ method }) => method === 'permission.mode')).toBe(false);
        expect(f.host.querySelector('.composer textarea.prompt-editor')).toBe(input);
        await f.refreshing(false);
        expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
        expect(f.host.querySelector('[data-permission-trigger]')).toBe(permission);
      }
      const selections = () => f.requests.filter(({ method }) => method === 'select');
      const beforeRecovery = selections().length;
      await f.refreshing(true);
      await act(async () => {
        await Bun.sleep(350);
      });
      expect(selections()).toHaveLength(beforeRecovery);
      await f.unavailable(true);
      expect(f.host.querySelector('.agent-turn-running')).toBe(status);
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      expect(status.querySelector('[role="status"]')).toBe(label);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '上次确认状态',
      );
      expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
      expect(f.host.querySelector('[data-permission-trigger]')).toBeNull();
      await until(() => selections().length > beforeRecovery);
      await f.unavailable(false);
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      f.failParent();
      await f.updateParent('held after failure');
      const updatesAtFailure = f.requests.filter(({ method }) => method === 'messages').length;
      expect(f.host.querySelector('.agent-turn-running')).toBe(status);
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      expect(status.querySelector('[role="status"]')).toBe(label);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '上次确认状态',
      );
      expect(f.host.textContent).not.toContain('历史尚未完整校准');
      expect(f.host.textContent).not.toContain('重新加载会话');
      expect(f.host.querySelector('main > .notice.error')).toBeNull();
      expect(f.host.textContent).not.toContain('无法读取此会话的最新记录');
      expect(f.host.textContent).not.toContain('重试');
      expect(f.host.textContent).not.toContain('held after failure');
      f.failParent(false);
      await until(
        () =>
          f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled === false,
      );
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      expect(f.host.textContent).toContain('held after failure');
      expect(f.requests.filter(({ method }) => method === 'messages').length).toBeGreaterThan(
        updatesAtFailure,
      );
    } finally {
      await f.close();
    }
  });

  test('closing a held child tab closes its own reader and ignores late EOF; remounts release the single observer', async () => {
    const f = fixture();
    try {
      for (let cycle = 0; cycle < 3; cycle++) {
        await f.render();
        await f.click('Original');
        expect(f.listeners.size).toBe(1);
        f.hold();
        await f.open();
        const readId = f.heldId();
        expect(readId).toBeDefined();
        await f.click('关闭标签页：Live child');
        expect(
          f.requests.some(
            (request) => request.method === 'background.child.close' && request.readId === readId,
          ),
        ).toBe(true);
        await f.release();
        expect(f.host.textContent).toContain('Parent transcript');
        expect(f.host.textContent).not.toContain('Child prefix');
        expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
          'Original private draft',
        );
        await f.unmount();
        expect(f.listeners.size).toBe(0);
      }
    } finally {
      await f.close();
    }
  });

  test('parent history refresh stays active during a child tab and gates input and stop until fresh EOF', async () => {
    const f = fixture(true);
    const action = (label: string) =>
      f.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    try {
      await f.render();
      await f.click('Original');
      // Ordinary busy sends now select a model for the queued next Run.
      await f.click('选择模型');
      await until(() => !!f.host.ownerDocument.querySelector('[aria-label="选择模型 model"]'));
      await act(async () =>
        f.host.ownerDocument.querySelector<HTMLElement>('[aria-label="选择模型 model"]')!.click(),
      );
      await act(async () =>
        f.host.ownerDocument.querySelector('[aria-label="模型与思考程度"]')!.dispatchEvent(
          new f.host.ownerDocument.defaultView!.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
          }),
        ),
      );
      expect(action('排队后续输入').disabled).toBe(false);
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        false,
      );
      await f.open();
      await f.waitForText('Child prefix');
      f.holdParent();
      await f.updateParent('Parent transcript refreshed while child is open');
      expect(f.host.querySelector('.session-tab-child')!.textContent).toContain('Child prefix');
      expect(f.host.textContent).toContain('Parent transcript');
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Original private draft',
      );
      expect(f.host.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!.readOnly).toBe(
        false,
      );
      expect(action('排队后续输入').disabled).toBe(true);
      await f.click('排队后续输入');
      const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]');
      expect(permission?.disabled).toBe(false);
      await f.edit('');
      expect(action('停止任务').disabled).toBe(true);
      // Disabled controls cannot submit a mutation while only cached display is available.
      await f.click('停止任务');
      expect(
        f.requests.some((request) =>
          ['conversation.send', 'caller.prepare', 'caller.submit', 'permission.mode'].includes(
            request.method,
          ),
        ),
      ).toBe(false);
      await f.releaseParent();
      expect(action('停止任务').disabled).toBe(false);
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        false,
      );
      await f.edit('Original private draft');
      expect(action('排队后续输入').disabled).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('same-scope permission loss closes a held child read, preserves stale text and resumes with a full fresh calibration', async () => {
    const f = fixture();
    try {
      await f.render();
      await f.click('Original');
      await f.open();
      await f.waitForText('Child prefix');
      const childViewport = f.host.querySelector('.session-tab-child .conversation-viewport')!;
      const readingEntry = childViewport.querySelector('[data-conversation-entry-key]');
      expect(readingEntry).not.toBeNull();
      f.hold();
      await f.update('Unverified held child tail');
      // Directory publication queues its child reader after the React commit.
      for (let attempt = 0; attempt < 50 && !f.heldId(); attempt++)
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        });
      const readId = f.heldId();
      expect(readId).toBeDefined();
      await f.unavailable(true);
      expect(
        f.requests.some(
          (request) => request.method === 'background.child.close' && request.readId === readId,
        ),
      ).toBe(true);
      expect(f.host.textContent).toContain('Child prefix');
      await f.release();
      expect(f.host.textContent).not.toContain('Unverified held child tail');
      const opensBeforeRecovery = f.requests.filter(
        (request) => request.method === 'background.child.open',
      ).length;
      f.hold();
      await f.unavailable(false);
      await until(() => f.heldId() !== readId);
      expect(childViewport.textContent).toContain('Child prefix');
      expect(childViewport.querySelector('[data-conversation-entry-key]') === readingEntry).toBe(
        true,
      );
      expect(f.host.querySelector('.session-tab-child .conversation-loading')).toBeNull();
      await f.release();
      await f.waitForText('Unverified held child tail');
      expect(f.host.textContent).toContain('Unverified held child tail');
      const resumed = f.requests.filter((request) => request.method === 'background.child.open')[
        opensBeforeRecovery
      ]!;
      expect(resumed.method).toBe('background.child.open');
      if (resumed.method !== 'background.child.open') throw Error('expected_child_recovery');
      expect(resumed.cursor).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  test('100 retired child waits release before their shared directory and only the final child opens', async () => {
    let resolveDirectory!: (value: number) => void;
    const directory = new Promise<number>((resolve) => {
      resolveDirectory = resolve;
    });
    const controllers = Array.from({ length: 100 }, () => new AbortController());
    const waits = controllers.map((controller) =>
      waitForNativeDirectory(directory, controller.signal),
    );
    for (const controller of controllers.slice(0, -1)) controller.abort();
    expect(
      (await Promise.allSettled(waits.slice(0, -1))).every(
        (result) => result.status === 'rejected',
      ),
    ).toBe(true);
    resolveDirectory(7);
    expect(await waits.at(-1)).toBe(7);

    const dom = new JSDOM('<div id="root"></div>');
    const prior = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const root = createRoot(dom.window.document.getElementById('root')!);
    const item = backgroundItem(1, true),
      calls: NativeRequest[] = [];
    let release!: (value: NativeResult) => void;
    let open!: (id: string) => void;
    const bridge: NativeBridge = {
      watch: () => () => {},
      async request(request) {
        calls.push(request);
        if (request.method === 'background.open')
          return new Promise<NativeResult>((resolve) => {
            release = resolve;
          });
        if (request.method === 'background.child.open') throw Error('fixture_child_admitted');
        return null;
      },
    };
    function Harness() {
      const environment = useNativeEnvironment({
        bridge,
        generation: 1,
        selection: {
          viewGeneration: 1,
          viewSelection: 1,
          storeId: 'store',
          session: item.rootSession,
          runs: [],
          executions: [],
          interactions: [],
          interactionsAfterId: null,
          canReadModelOutput: false,
        },
        revision: 0,
        unavailable: false,
        onChanged: async () => {},
      });
      open = environment.openChild;
      return null;
    }
    try {
      await act(async () => root.render(<Harness />));
      await act(async () => {
        for (let index = 0; index < 100; index++) open('child');
      });
      expect(calls.filter((request) => request.method === 'background.child.open')).toHaveLength(0);
      expect(calls.filter((request) => request.method === 'background.close')).toHaveLength(0);
      await act(async () =>
        release({
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: calls.find((request) => request.method === 'background.open')!.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [item],
        }),
      );
      expect(calls.filter((request) => request.method === 'background.child.open')).toHaveLength(1);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      Object.assign(globalThis, prior);
    }
  });

  for (const initial of ['unique', 'ambiguous', 'missing'] as const)
    test(`child navigation pins its first bounded carrier and refuses later retargeting: ${initial}`, async () => {
      const ambiguous = initial !== 'unique';
      const dom = new JSDOM('<div id="root"></div>');
      const prior = { window: globalThis.window, document: globalThis.document };
      Object.assign(globalThis, {
        window: dom.window,
        document: dom.window.document,
        IS_REACT_ACT_ENVIRONMENT: true,
      });
      const root = createRoot(dom.window.document.getElementById('root')!);
      const first = backgroundItem(1, true),
        second = backgroundItem(2, true);
      let entries = initial === 'missing' ? [] : ambiguous ? [first, second] : [first];
      let release!: (value: NativeResult) => void;
      let open!: (id: string, executionId?: string) => void;
      const calls: NativeRequest[] = [];
      let observation = 0;
      const page = (
        request: Extract<NativeRequest, { method: 'background.open' }>,
      ): NativeResult => ({
        kind: 'background.page',
        viewGeneration: 1,
        viewSelection: 1,
        rootSessionId: 'root',
        storeId: 'store',
        readId: request.readId,
        observationId: ++observation,
        startIndex: 0,
        nextIndex: entries.length,
        total: entries.length,
        complete: true,
        entries,
      });
      const bridge: NativeBridge = {
        watch: () => () => {},
        async request(request) {
          calls.push(request);
          if (request.method === 'background.open') {
            if (!observation)
              return new Promise<NativeResult>((resolve) => {
                release = resolve;
              });
            return page(request);
          }
          if (request.method === 'background.child.open') throw Error('fixture_child_read');
          return null;
        },
      };
      function Harness({ revision }: { revision: number }) {
        const environment = useNativeEnvironment({
          bridge,
          generation: 1,
          selection: {
            viewGeneration: 1,
            viewSelection: 1,
            storeId: 'store',
            session: first.rootSession,
            runs: [],
            executions: [],
            interactions: [],
            interactionsAfterId: null,
            canReadModelOutput: false,
          },
          revision,
          unavailable: false,
          onChanged: async () => {},
        });
        open = environment.openChild;
        return <p>{environment.child?.error ?? environment.child?.executionId ?? 'waiting'}</p>;
      }
      const childOpens = () =>
        calls.filter((request) => request.method === 'background.child.open');
      try {
        await act(async () => root.render(<Harness revision={0} />));
        await act(async () => open('child'));
        expect(childOpens()).toHaveLength(0);
        await act(async () =>
          release(
            page(
              calls.find((request) => request.method === 'background.open') as Extract<
                NativeRequest,
                { method: 'background.open' }
              >,
            ),
          ),
        );
        expect(childOpens()).toHaveLength(ambiguous ? 0 : 1);
        if (ambiguous)
          expect(dom.window.document.body.textContent).toContain(
            'background_child_target_unavailable',
          );
        else expect(childOpens()[0]!.executionId).toBe(first.execution.id);
        entries = [second];
        await act(async () => root.render(<Harness revision={1} />));
        expect(childOpens()).toHaveLength(ambiguous ? 0 : 2);
        if (!ambiguous)
          expect(childOpens().at(-1)).toMatchObject({
            executionId: first.execution.id,
            target: { rootSessionId: 'root', viewSelection: 1, childSessionId: 'child' },
          });
        expect(dom.window.document.body.textContent).toContain(
          ambiguous ? 'background_child_target_unavailable' : 'fixture_child_read',
        );
        entries = [first, second];
        await act(async () => root.render(<Harness revision={2} />));
        expect(childOpens().every((request) => request.executionId === first.execution.id)).toBe(
          true,
        );
        const beforeExplicit = childOpens().length;
        await act(async () => open('child', second.execution.id));
        expect(childOpens()).toHaveLength(beforeExplicit + 1);
        expect(childOpens().at(-1)!.executionId).toBe(second.execution.id);
      } finally {
        await act(async () => root.unmount());
        dom.window.close();
        Object.assign(globalThis, prior);
      }
    });
}
