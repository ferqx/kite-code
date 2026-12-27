import { expect, test } from 'bun:test';
import { SessionSummaryOverview } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  NativeBridge,
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeSelection,
} from '../../src/native-bridge';
import {
  NativeWorkspaceChanges,
  nativeWorktreeChangeError,
  useNativeWorkspaceChangeObservation,
  useNativeWorkspaceChangePair,
  type WorkspaceChangeSelection,
  workspaceChangeSummary,
} from '../../src/native-workspace-changes';
import type {
  NativeWorkspaceChange,
  NativeWorkspaceChangeDetail,
  NativeWorkspaceChangePage,
  NativeWorkspaceChangePair,
  NativeWorkspaceChangeSide,
} from '../../src/workspace-changes-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

function change(index: number, path = `src/${index}.txt`): NativeWorkspaceChange {
  return {
    changeId: `change-${index}`,
    path,
    indexStatus: 'M',
    worktreeStatus: 'M',
    untracked: false,
  };
}

async function fixture(
  entries = Array.from({ length: 65 }, (_, index) => change(index)),
  shared = false,
  worktreeSupport = false,
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} });
  const restore = prepareDesktopDom(dom);
  Object.defineProperties(dom.window.HTMLDivElement.prototype, {
    clientHeight: {
      get() {
        return this.matches('.workspace-change-tree, .workspace-change-list') ? 640 : 0;
      },
    },
    clientWidth: {
      get() {
        return this.matches('.workspace-change-tree, .workspace-change-list') ? 320 : 0;
      },
    },
  });
  Object.defineProperty(dom.window.HTMLLIElement.prototype, 'offsetHeight', {
    get() {
      return this.closest('.workspace-change-list') ? 32 : 0;
    },
  });
  const previous = {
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
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const requests: NativeRequest[] = [];
  const listeners = new Set<(event: NativeEvent) => void>();
  const heldDetails: { readId: string; release: () => void }[] = [];
  const heldLists: (() => void)[] = [];
  const fileSelection: { current: WorkspaceChangeSelection | undefined } = { current: undefined };
  const state = {
    entries,
    sessionId: 'one',
    viewSelection: 1,
    repositoryIdentity: 'repository-a',
    rootRevision: '0',
    legacyHost: false,
    listMode: 'normal' as 'normal' | 'held' | 'failure' | 'nonrepo' | 'mismatch' | 'filters',
    detailMode: 'normal' as 'normal' | 'held' | 'failure' | 'mismatch',
    detailReason: undefined as NativeWorkspaceChangeDetail['reason'],
    detailEmpty: false,
    truncated: false,
    lineTotals: undefined as NativeWorkspaceChangePage['lineTotals'],
    detailTruncated: false,
    refreshKey: '',
    detailVersion: '',
    showSummary: false,
    worktreePair: undefined as NativeWorkspaceChangePair | undefined,
    sourceEntries: [] as NativeWorkspaceChange[],
  };
  const bridge: NativeBridge = {
    watch: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async request(input) {
      requests.push(input);
      if (input.method === 'workspaceChanges.worktrees') {
        return { kind: 'workspaceChanges.worktrees', pair: state.worktreePair };
      }
      if (input.method === 'workspaceChanges.list') {
        if (state.legacyHost && input.knownReadId) throw Error('invalid_native_request');
        if (state.listMode === 'failure') throw Error('git_read_failed');
        if (state.listMode === 'filters') throw Error('workspace_changes_filters_unsupported');
        const checkout =
          input.side === 'source' || input.side === 'worktree'
            ? state.worktreePair?.[input.side]
            : undefined;
        const entries = input.side === 'source' ? state.sourceEntries : state.entries;
        const result: NativeResult = {
          kind: 'workspaceChanges.page',
          readId: input.readId,
          ...(!state.legacyHost && { observationBinding: true }),
          scope: {
            generation: 1,
            viewSelection: input.viewSelection,
            storeId: 'store',
            sessionId: state.listMode === 'mismatch' ? 'foreign' : state.sessionId,
            workspaceId: 'w',
          },
          repository: state.listMode !== 'nonrepo',
          repositoryIdentity: state.repositoryIdentity,
          executionRootUri: checkout?.executionRootUri ?? 'file:///repo',
          executionRootRevision: checkout?.executionRootRevision ?? state.rootRevision,
          truncated: state.truncated,
          lineTotals: state.lineTotals,
          entries: state.listMode === 'nonrepo' ? [] : entries,
          ...(input.side && {
            side: input.side,
            branch: input.side === 'source' ? 'el-refactor' : undefined,
            detached: input.side === 'worktree' ? (true as const) : undefined,
            ...(input.review && {
              review: {
                comparison: input.review.comparison,
                branches: [],
                commits: [],
                historyHasMore: false,
                historyTruncated: false,
                branchesTruncated: false,
              },
            }),
          }),
        };
        if (state.listMode === 'held')
          return new Promise((resolve) => heldLists.push(() => resolve(result)));
        return result;
      }
      if (input.method === 'workspaceChanges.detail') {
        if (state.legacyHost && input.listReadId) throw Error('invalid_native_request');
        if (state.detailMode === 'failure') throw Error('git_read_failed');
        const result: NativeResult = {
          kind: 'workspaceChanges.detail',
          readId: state.detailMode === 'mismatch' ? 'foreign' : input.readId,
          changeId: input.changeId,
          text:
            state.detailReason || state.detailEmpty
              ? undefined
              : `--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old-${input.changeId}\n+current-${input.changeId}${state.detailVersion}\n`,
          reason: state.detailReason,
          truncated: state.detailTruncated,
        };
        if (state.detailMode === 'held')
          return new Promise((resolve) =>
            heldDetails.push({ readId: input.readId, release: () => resolve(result) }),
          );
        return result;
      }
      return null;
    },
  };
  async function settle(ms = 20) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }
  async function render(visible = true, wait = true) {
    const selection = {
      storeId: 'store',
      workspaceChangePairSupported: worktreeSupport ? true : undefined,
      viewGeneration: 1,
      viewSelection: state.viewSelection,
      session: { id: state.sessionId, workspaceId: 'w' },
    } as NativeSelection;
    await act(async () => {
      root.render(
        shared ? (
          <SharedChanges selection={selection} showTab={visible} showSummary={state.showSummary} />
        ) : visible ? (
          <NativeWorkspaceChanges
            bridge={bridge}
            generation={1}
            selection={selection}
            refreshKey={state.refreshKey}
            fileSelection={fileSelection}
          />
        ) : null,
      );
    });
    if (wait) await settle();
  }
  function SharedChanges({
    selection,
    showTab,
    showSummary,
  }: {
    selection: NativeSelection;
    showTab: boolean;
    showSummary: boolean;
  }) {
    const { pair, pending, refresh } = useNativeWorkspaceChangePair({
      bridge,
      generation: 1,
      selection,
      watching: showTab,
      refreshKey: state.refreshKey,
    });
    const [choice, setChoice] = useState<{ session: string; side: NativeWorkspaceChangeSide }>();
    const side = choice?.session === selection.session.id ? choice.side : undefined;
    const observation = useNativeWorkspaceChangeObservation({
      bridge,
      generation: 1,
      selection,
      enabled: showTab && !pair && !pending,
      verifiedRoot: { executionRootUri: 'file:///repo', executionRootRevision: state.rootRevision },
    });
    const source = useNativeWorkspaceChangeObservation({
      bridge,
      generation: 1,
      selection: pair ? selection : undefined,
      enabled: showTab,
      side: 'source',
      verifiedRoot: pair?.source,
      summaryOnly: !side,
    });
    const worktree = useNativeWorkspaceChangeObservation({
      bridge,
      generation: 1,
      selection: pair ? selection : undefined,
      enabled: showTab,
      side: 'worktree',
      verifiedRoot: pair?.worktree,
      summaryOnly: !side,
    });
    const views = { source, worktree };
    if (pair && showTab)
      return (
        <>
          <SessionSummaryOverview
            changeRows={(['worktree', 'source'] as const).map((target) => {
              const summary = workspaceChangeSummary(views[target], undefined, true);
              const error = nativeWorktreeChangeError(pair[target]);
              return {
                id: target,
                label: target === 'worktree' ? '会话工作树' : '来源工作树',
                changes: (!error && summary.changes) || { repository: true, truncated: false },
                changesStatus: error,
                active: side === target,
                onOpenChanges: () => {
                  if (side !== target) setChoice({ session: selection.session.id, side: target });
                },
              };
            })}
          />
          {side && (
            <NativeWorkspaceChanges
              bridge={bridge}
              generation={1}
              selection={selection}
              related={{ pair, side, views, refresh }}
            />
          )}
        </>
      );
    return (
      <>
        {showSummary && <output>1 个变更文件</output>}
        {showTab && (
          <NativeWorkspaceChanges
            bridge={bridge}
            generation={1}
            selection={selection}
            observation={observation}
          />
        )}
      </>
    );
  }
  async function clickButton(text: string) {
    await act(async () => {
      [...host.querySelectorAll('button')]
        .find(
          (button) => button.textContent === text || button.getAttribute('aria-label') === text,
        )!
        .click();
    });
    await settle();
  }
  async function select(index: number) {
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`[data-change-id="change-${index}"]`)!.click();
    });
  }
  function toggle(index: number) {
    return host.querySelectorAll<HTMLButtonElement>('.workspace-change-toggle')[index]!;
  }
  async function toggleFile(index: number) {
    await act(async () => toggle(index).click());
  }
  async function searchInput() {
    const selector = 'input[role="combobox"]';
    if (!host.querySelector(selector)) await clickButton('搜索变更文件');
    return host.querySelector<HTMLInputElement>(selector)!;
  }
  function results() {
    return [...host.querySelectorAll<HTMLElement>('[data-slot="command-item"]')];
  }
  async function chooseResult(path: string) {
    await act(async () =>
      results()
        .find((item) => item.title === path)!
        .click(),
    );
    await settle();
  }
  async function filter(value: string) {
    const input = await searchInput();
    await act(async () => {
      // Native input event exercises the controlled field, not a test-only component prop.
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        value,
      );
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
  }
  async function key(value: string) {
    await act(async () => {
      dom.window.document.activeElement?.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: value, bubbles: true }),
      );
    });
  }
  async function cleanup() {
    await act(async () => root.unmount());
    // Radix restores focus on a timer after the search popover unmounts.
    await settle(0);
    restore();
    Object.assign(globalThis, previous);
    dom.window.close();
  }
  return {
    dom,
    host,
    state,
    requests,
    heldDetails,
    heldLists,
    render,
    settle,
    clickButton,
    select,
    toggle,
    toggleFile,
    filter,
    searchInput,
    results,
    chooseResult,
    key,
    cleanup,
    async focusWindow() {
      await act(async () => dom.window.dispatchEvent(new dom.window.Event('focus')));
      await settle();
    },
    async invalidate(
      overrides: Partial<Extract<NativeEvent, { kind: 'workspaceChanges.changed' }>> = {},
    ) {
      const last = [...requests]
        .reverse()
        .find((input) => input.method === 'workspaceChanges.list')!;
      await act(async () => {
        for (const listener of listeners)
          listener({
            kind: 'workspaceChanges.changed',
            generation: 1,
            readId: last.readId,
            scope: {
              generation: 1,
              viewSelection: state.viewSelection,
              storeId: 'store',
              sessionId: state.sessionId,
              workspaceId: 'w',
            },
            ...overrides,
          });
      });
    },
    async visibility(value: 'visible' | 'hidden') {
      Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value });
      await act(async () =>
        dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange')),
      );
      await settle();
    },
  };
}

function requestCount(requests: NativeRequest[], method: NativeRequest['method']) {
  return requests.filter((item) => item.method === method).length;
}

test('startup pair keeps the source usable when the worktree goes missing and discards its late diff', async () => {
  const f = await fixture([change(1, 'same.ts'), change(2, 'worktree-only.ts')], true, true);
  try {
    const pair: NativeWorkspaceChangePair = {
      current: 'worktree',
      worktree: {
        state: 'ready',
        executionRootUri: 'file:///checkout',
        executionRootRevision: 'checkout-1',
      },
      source: {
        state: 'ready',
        executionRootUri: 'file:///repo',
        executionRootRevision: 'source-1',
      },
    };
    f.state.worktreePair = pair;
    f.state.sourceEntries = [change(3, 'same.ts')];
    await f.render();
    const tab = (index: number) =>
      f.host.querySelectorAll<HTMLButtonElement>('.summary-change-row')[index]!;
    expect(f.host.querySelector('.workspace-changes')).toBeNull();
    expect(tab(0).getAttribute('aria-pressed')).toBe('false');
    expect(tab(0).textContent).toContain('分离 HEAD');
    expect(tab(1).textContent).toContain('el-refactor');
    await act(async () => tab(0).click());
    await f.settle();
    expect(tab(0).getAttribute('aria-pressed')).toBe('true');
    const opened = f.host.querySelector('.workspace-changes');
    const reads = requestCount(f.requests, 'workspaceChanges.list');
    await act(async () => tab(0).click());
    expect(f.host.querySelector('.workspace-changes')).toBe(opened);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(reads);
    expect(
      f.host.querySelector('[data-change-id="change-1"] .workspace-change-shared')?.textContent,
    ).toBe('两边均有修改');
    await f.select(1);
    expect(f.host.textContent).toContain('current-change-1');
    f.state.detailMode = 'held';
    await f.select(2);
    const pending = f.heldDetails.shift()!;

    f.state.worktreePair = {
      ...pair,
      worktree: { state: 'missing', executionRootUri: pair.worktree.executionRootUri },
    };
    f.state.refreshKey = 'removed';
    await f.render();
    expect(tab(0).getAttribute('aria-pressed')).toBe('true');
    expect(f.host.querySelector('[role="alert"]')?.textContent).toContain('工作树目录不存在');
    expect(tab(0).textContent).not.toContain('个文件');
    expect(f.host.querySelector('.file-diff')).toBeNull();
    await act(async () => pending.release());
    expect(f.host.textContent).not.toContain('current-change-2');

    f.state.detailMode = 'normal';
    await act(async () => tab(1).click());
    await f.select(3);
    expect(f.host.textContent).toContain('current-change-3');
    expect(f.host.textContent).not.toContain('两边均有修改');
    f.state.worktreePair = pair;
    f.state.refreshKey = 'restored';
    await f.render();
    expect(tab(0).textContent).toContain('2 个文件');
    await act(async () => tab(0).click());
    await f.select(2);
    expect(f.host.textContent).toContain('current-change-2');

    f.state.sessionId = 'ordinary';
    f.state.viewSelection++;
    f.state.worktreePair = undefined;
    await f.render();
    expect(f.host.querySelectorAll('.summary-change-row')).toHaveLength(0);
    expect(
      f.requests.filter(({ method }) => method === 'workspaceChanges.list').at(-1),
    ).not.toHaveProperty('side');
  } finally {
    await f.cleanup();
  }
});

test('the changes tab releases its scoped list while the project count remains visible', async () => {
  const f = await fixture([change(0)], true);
  try {
    f.state.showSummary = true;
    await f.render(false);
    expect(f.host.textContent).toContain('1 个变更文件');
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(0);
    await f.render(true);
    expect(f.host.querySelector('[data-change-id="change-0"]')).not.toBeNull();
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(1);
    expect(requestCount(f.requests, 'workspaceChanges.close')).toBe(0);
    await f.render(false);
    expect(requestCount(f.requests, 'workspaceChanges.close')).toBe(1);
    expect(f.host.textContent).toContain('1 个变更文件');
  } finally {
    await f.cleanup();
  }
});

test('reopening shows the last tree during verification only for the same execution root revision', async () => {
  const f = await fixture([{ ...change(0), lineCounts: { added: 3, removed: 11 } }], true);
  const totals = () => f.host.querySelector('.workspace-change-line-totals');
  const fileRow = () => f.host.querySelector('.workspace-change-toggle');
  try {
    f.state.lineTotals = { added: 1836349, removed: 433759 };
    await f.render();
    expect(totals()).toBeNull();
    expect(fileRow()?.querySelector('.workspace-change-line-counts')?.textContent).toBe('+3−11');
    expect(fileRow()?.getAttribute('aria-description')).toContain('新增 3 行，删除 11 行');
    await f.render(false);
    f.state.listMode = 'held';
    f.state.entries = [{ ...change(1), lineCounts: { added: 18, removed: 0 } }];
    f.state.lineTotals = { added: 18, removed: 0 };
    await f.render();
    expect(f.host.querySelector('[data-change-id="change-0"]') !== null).toBe(true);
    expect(fileRow()?.textContent).toContain('+3−11');
    await f.select(0);
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(0);
    await act(async () => f.heldLists.shift()!());
    expect(f.host.querySelector('[data-change-id="change-1"]') !== null).toBe(true);
    expect(fileRow()?.textContent).toContain('+18');

    await f.render(false);
    f.state.rootRevision = '1';
    f.state.entries = [change(2)];
    f.state.lineTotals = { added: 0, removed: 17 };
    await f.render();
    expect(f.host.querySelector('[data-change-id="change-1"]') !== null).toBe(false);
    expect(totals()).toBeNull();
    expect(
      f.host.querySelector('.workspace-change-tree-meta .workspace-change-line-counts'),
    ).toBeNull();
    await act(async () => f.heldLists.shift()!());
    expect(f.host.querySelector('[data-change-id="change-2"]') !== null).toBe(true);
    expect(totals()).toBeNull();
    expect(fileRow()?.querySelector('.workspace-change-line-counts')).toBeNull();
  } finally {
    await f.cleanup();
  }
});

test('returning to a session presents the cached tree and waits for fresh file read IDs', async () => {
  const f = await fixture([change(0)], true);
  try {
    await f.render();
    await f.select(0);
    await f.clickButton('单栏');
    await f.render(false);

    f.state.sessionId = 'two';
    f.state.viewSelection = 2;
    f.state.entries = [change(1)];
    await f.render();
    expect(f.host.querySelector('[data-change-id="change-0"]')).toBeNull();
    expect(f.host.querySelector('[data-change-id="change-1"]')).not.toBeNull();
    await f.render(false);

    f.state.sessionId = 'one';
    f.state.viewSelection = 3;
    f.state.entries = [change(90, 'src/0.txt')];
    f.state.listMode = 'held';
    const lists = requestCount(f.requests, 'workspaceChanges.list');
    const details = requestCount(f.requests, 'workspaceChanges.detail');
    await f.render(false);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(lists);
    await f.render();
    expect(f.host.querySelector('[data-change-id="change-0"]')?.getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(f.host.querySelector('button[aria-label="单栏"]')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(details);
    await act(async () => f.heldLists.shift()!());
    await f.settle();
    expect(f.host.textContent).toContain('current-change-90');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(details + 1);
  } finally {
    await f.cleanup();
  }
});

test('reopening changes revalidates the selected path and uses only an ID from the new list', async () => {
  const f = await fixture([change(0)]);
  try {
    await f.render();
    await f.select(0);
    expect(f.host.textContent).toContain('current-change-0');
    const reads = f.requests.filter(
      (request) =>
        request.method === 'workspaceChanges.list' || request.method === 'workspaceChanges.detail',
    );
    await f.render(false);
    for (const read of reads)
      expect(f.requests).toContainEqual({
        method: 'workspaceChanges.close',
        generation: 1,
        readId: read.readId,
      });
    const hiddenRequests = f.requests.length;
    await f.settle();
    expect(f.requests).toHaveLength(hiddenRequests);

    f.state.entries = [change(90, 'src/0.txt')];
    await f.render();
    expect(f.host.textContent).toContain('current-change-90');
    expect(
      f.host.querySelector('[data-change-id="change-90"]')?.getAttribute('aria-selected'),
    ).toBe('true');
    await f.render(false);
    const detailReads = requestCount(f.requests, 'workspaceChanges.detail');
    f.state.repositoryIdentity = 'repository-b';
    await f.render();
    expect(f.host.textContent).not.toContain('选择文件查看差异');
    expect(f.toggle(0).getAttribute('aria-expanded')).toBe('false');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(detailReads);
  } finally {
    await f.cleanup();
  }
});

test('the list starts collapsed, reads files independently and tree navigation never toggles a file closed', async () => {
  const f = await fixture();
  try {
    await f.render(false);
    expect(f.requests).toHaveLength(0);
    await f.render();
    expect(f.host.querySelector('.workspace-changes-toolbar')?.textContent).toBe('未提交变更');
    expect(f.host.textContent).not.toContain('范围说明');
    expect(f.host.textContent).not.toContain('不代表 Agent 的贡献');
    expect(f.host.querySelectorAll('[data-change-id]')).toHaveLength(65);
    expect(f.host.querySelector('[aria-label="文件树分页"]')).toBeNull();
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(0);
    expect(f.host.textContent).not.toContain('选择文件查看差异');
    expect(f.toggle(0).getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelectorAll('.workspace-change-toggle[aria-expanded="false"]')).toHaveLength(
      65,
    );
    await f.toggleFile(64);
    expect(f.host.textContent).toContain('current-change-64');
    const firstRead = [...f.requests]
      .reverse()
      .find((item) => item.method === 'workspaceChanges.detail')!;
    await f.select(0);
    await f.select(0);
    expect(f.host.textContent).toContain('current-change-0');
    expect(f.host.textContent).toContain('current-change-64');
    expect(f.host.querySelectorAll('.workspace-change-preview')).toHaveLength(2);
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(2);
    await f.toggleFile(64);
    expect(f.requests).toContainEqual({
      method: 'workspaceChanges.close',
      generation: 1,
      readId: firstRead.readId,
    });
    expect(f.host.textContent).not.toContain('current-change-64');
    expect(f.host.querySelectorAll('.workspace-change-preview')).toHaveLength(1);
    expect(
      f.host.querySelector('[data-change-id="change-0"]')?.getAttribute('aria-label'),
    ).toContain('已暂存修改 · 未暂存修改');
    expect(
      f.host.querySelector('[data-change-id="change-0"] .workspace-change-tree-status')
        ?.textContent,
    ).toBe('M, M');
    expect(
      f.requests
        .filter((item) => item.method === 'workspaceChanges.detail')
        .every((item) => !('path' in item)),
    ).toBe(true);
    await f.toggleFile(0);
    expect(f.host.querySelector('.workspace-change-preview') === null).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test('rapid expands serialize on the Git reader and skip a collapsed queued file', async () => {
  const f = await fixture([change(0), change(1), change(2)]);
  try {
    f.state.detailMode = 'held';
    await f.render();
    await f.toggleFile(0);
    await f.toggleFile(1);
    await f.toggleFile(2);
    expect(f.heldDetails).toHaveLength(1);
    await f.toggleFile(1);
    await act(async () => f.heldDetails.shift()!.release());
    expect(f.heldDetails).toHaveLength(1);
    expect(f.host.textContent).toContain('current-change-0');
    await act(async () => f.heldDetails.shift()!.release());
    expect(f.host.textContent).toContain('current-change-2');
    expect(f.host.querySelectorAll('.file-diff')).toHaveLength(2);
    expect(
      f.requests
        .filter((request) => request.method === 'workspaceChanges.detail')
        .map((request) => request.changeId),
    ).toEqual(['change-0', 'change-2']);
    f.state.detailMode = 'normal';
    f.state.entries = [change(20, 'src/2.txt'), change(22, 'src/22.txt'), change(10, 'src/0.txt')];
    await f.focusWindow();
    expect(f.host.textContent).toContain('current-change-20');
    expect(f.host.textContent).toContain('current-change-10');
    expect(f.toggle(1).getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelectorAll('.file-diff')).toHaveLength(2);
    f.state.detailMode = 'held';
    await f.focusWindow();
    expect(f.heldDetails).toHaveLength(1);
    await f.render(false);
    const reads = requestCount(f.requests, 'workspaceChanges.detail');
    await act(async () => f.heldDetails.shift()!.release());
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(reads);
  } finally {
    await f.cleanup();
  }
});

test('search opens a file from a folded directory and preserves rename and status metadata', async () => {
  const entries = [
    change(0, 'src/alpha.ts'),
    {
      ...change(1, 'src/beta.ts'),
      oldPath: 'legacy/old.ts',
      indexStatus: 'R',
      worktreeStatus: ' ',
    },
    { ...change(2, 'notes/new.md'), untracked: true },
    { ...change(3, 'src/conflict.ts'), indexStatus: 'U', worktreeStatus: 'U' },
    change(4, 'docs/beta.ts'),
  ];
  const f = await fixture(entries);
  try {
    await f.render();
    await f.select(0);
    const src = [...f.host.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')].find(
      (node) => node.title === 'src/',
    )!;
    await act(async () => src.click());
    expect(src.getAttribute('aria-expanded')).toBe('false');
    expect(src.hasAttribute('aria-selected')).toBe(false);
    expect(f.host.textContent).toContain('current-change-0');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(1);
    expect(f.host.querySelector('[data-change-id="change-0"]') === null).toBe(true);
    await f.filter('OLD.TS');
    expect(f.results().map((item) => item.title)).toEqual(['src/beta.ts']);
    expect(src.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.textContent).toContain('current-change-0');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(1);
    await f.filter('beta.ts');
    expect(f.results().map((item) => item.title)).toEqual(['src/beta.ts', 'docs/beta.ts']);
    await f.chooseResult('src/beta.ts');
    const heading = f.host.querySelector('[data-current] .workspace-change-file-heading');
    expect(heading?.querySelector('strong')?.textContent).toBe('beta.ts');
    expect(heading?.querySelector('.workspace-change-directory')?.textContent).toBe('src');
    expect(heading?.getAttribute('title')).toBe('src/beta.ts\n原路径 legacy/old.ts');
    await f.filter('missing');
    expect(f.host.textContent).toContain('没有匹配的变更文件');
    expect(
      f.host.querySelector('[data-current] .workspace-change-file-heading strong')?.textContent,
    ).toBe('beta.ts');
    expect(
      f.host.querySelector('[data-change-id="change-2"]')?.getAttribute('aria-label'),
    ).toContain('未跟踪');
    await f.filter('conflict.ts');
    expect(f.results()[0]?.getAttribute('aria-label')).toContain('冲突 · 双方均修改');
    expect(
      f.host.querySelector('[data-change-id="change-2"] .workspace-change-tree-status')
        ?.textContent,
    ).toBe('U');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(2);
  } finally {
    await f.cleanup();
  }
});

test('keyboard navigation reaches the entire tree, folds directories and keeps one tab stop', async () => {
  const f = await fixture();
  try {
    await f.render();
    const first = f.host.querySelector<HTMLElement>('[role="treeitem"]')!;
    await act(async () => first.focus());
    await f.key('ArrowLeft');
    expect(f.host.querySelectorAll('[role="treeitem"]')).toHaveLength(1);
    expect(first.getAttribute('aria-expanded')).toBe('false');
    await f.key('ArrowRight');
    expect(f.host.querySelectorAll('[role="treeitem"]')).toHaveLength(66);
    await f.key('ArrowRight');
    expect(f.dom.window.document.activeElement?.getAttribute('data-change-id')).toBe('change-0');
    await f.key('End');
    expect(f.dom.window.document.activeElement?.getAttribute('data-change-id')).toBe('change-64');
    expect(f.host.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
    expect(f.dom.window.document.activeElement?.getAttribute('aria-level')).toBe('2');
    await f.key('ArrowLeft');
    expect(f.dom.window.document.activeElement?.getAttribute('title')).toBe('src/');
    expect(f.host.querySelectorAll('[role="treeitem"]')).toHaveLength(66);
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(0);
  } finally {
    await f.cleanup();
  }
});

test('rapid selection, filter, refresh, scope replacement and closing ignore late details and list replies', async () => {
  const f = await fixture();
  try {
    await f.render();
    f.state.detailMode = 'held';
    await f.select(0);
    const stale = f.heldDetails[0]!;
    await f.select(1);
    expect(f.heldDetails).toHaveLength(1);
    await f.toggleFile(0);
    expect(f.heldDetails).toHaveLength(2);
    expect(
      f.requests.some(
        (item) => item.method === 'workspaceChanges.close' && item.readId === stale.readId,
      ),
    ).toBe(true);
    await act(async () => stale.release());
    expect(f.host.textContent).not.toContain('current-change-0');
    await f.filter('2.txt');
    await f.chooseResult('src/2.txt');
    await f.toggleFile(1);
    await act(async () => f.heldDetails[1]!.release());
    expect(f.host.textContent).not.toContain('current-change-1');
    const filteredRead = f.heldDetails[2]!;
    f.state.refreshKey = 'new-message';
    await f.render(true, false);
    await f.settle(1_100);
    expect(f.host.querySelector('.workspace-change-preview') !== null).toBe(true);
    expect(
      f.requests.some(
        (item) => item.method === 'workspaceChanges.close' && item.readId === filteredRead.readId,
      ),
    ).toBe(true);
    await act(async () => filteredRead.release());
    expect(f.host.textContent).not.toContain('current-change-2');
    await f.settle(1_100);
    f.state.listMode = 'held';
    await f.focusWindow();
    await f.settle(1_100);
    const lateList = f.heldLists[0]!;
    f.state.sessionId = 'two';
    f.state.viewSelection = 2;
    f.state.entries = [change(99, 'target/current.txt')];
    f.state.listMode = 'normal';
    await f.render();
    await act(async () => lateList());
    expect(f.host.querySelector('[data-change-id="change-0"]') === null).toBe(true);
    await f.settle(1_100);
    expect(f.host.querySelector('[data-change-id="change-99"]') !== null).toBe(true);
    await f.select(99);
    const closed = f.heldDetails.at(-1)!;
    await f.render(false);
    await act(async () => closed.release());
    expect(f.host.textContent).toBe('');
    const count = f.requests.length;
    await act(async () => f.dom.window.dispatchEvent(new f.dom.window.Event('focus')));
    await f.settle(1_100);
    expect(f.requests).toHaveLength(count);
  } finally {
    await f.cleanup();
  }
}, 15_000);

test('failed, unsupported, truncated, binary and empty reads keep their true state instead of reporting a clean workspace', async () => {
  const f = await fixture([change(0)]);
  try {
    await f.render();
    f.state.detailReason = 'binary';
    await f.select(0);
    expect(f.host.textContent).toContain('二进制文件不显示文本差异');
    expect(f.host.querySelector('.workspace-change-file-heading')?.getAttribute('title')).toBe(
      'src/0.txt',
    );
    for (const [reason, message] of [
      ['too_large', '文件过大'],
      ['unsupported', '不支持文本预览'],
      ['unavailable', '差异目前不可读'],
    ] as const) {
      f.state.detailReason = reason;
      await f.focusWindow();
      await f.select(0);
      expect(f.host.textContent).toContain(message);
      expect(f.host.textContent).not.toContain('本次读取未发现');
    }
    f.state.detailReason = undefined;
    f.state.detailEmpty = true;
    await f.focusWindow();
    await f.select(0);
    expect(f.host.textContent).toContain('当前文件内容与 HEAD 相同；暂存区仍可能有独立改动');
    f.state.detailEmpty = false;
    f.state.detailTruncated = true;
    await f.focusWindow();
    await f.select(0);
    expect(f.host.textContent).toContain('未显示全部改动');
    f.state.detailMode = 'mismatch';
    await f.focusWindow();
    await f.select(0);
    expect(f.host.querySelector('[role="alert"]')?.textContent).toContain('无法读取当前差异');
    for (const [mode, message] of [
      ['failure', '请重新打开「变更」重试'],
      ['filters', '为避免执行外部程序'],
      ['mismatch', '无法确认工作区变更'],
    ] as const) {
      f.state.listMode = mode;
      await f.focusWindow();
      expect(f.host.querySelector('[role="alert"]')?.textContent).toContain(message);
      expect(f.host.textContent).not.toContain('本次读取未发现');
      expect(f.host.querySelector('[role="tree"]') !== null).toBe(true);
      expect(f.host.textContent).toContain('当前显示上次读取的结果');
    }
    f.state.listMode = 'nonrepo';
    await f.focusWindow();
    expect(f.host.textContent).toContain('不在 Git 仓库');
    f.state.listMode = 'normal';
    f.state.entries = [];
    f.state.truncated = true;
    f.state.lineTotals = { added: 10, removed: 20 };
    await f.focusWindow();
    expect(f.host.textContent).toContain('仓库变更列表已截断');
    expect(f.host.querySelector('.workspace-change-files .dock-section-count')).toBeNull();
    expect(f.host.textContent).not.toContain('本次读取未发现');
    expect(f.host.querySelector('.workspace-change-line-totals')).toBeNull();
    f.state.truncated = false;
    f.state.lineTotals = { added: 0, removed: 0 };
    await f.focusWindow();
    expect(f.host.textContent).toContain('本次读取未发现');
  } finally {
    await f.cleanup();
  }
});

test('selecting another file after a failed list refresh reports the unavailable read and recovers on refresh', async () => {
  const f = await fixture([change(0), change(1)]);
  try {
    await f.render();
    await f.select(0);
    const original = f.host.querySelector('.file-diff');
    expect(original?.textContent).toContain('current-change-0');
    f.state.listMode = 'failure';
    await f.focusWindow();
    expect(f.host.querySelector('.file-diff')).toBe(original);
    expect(f.host.textContent).toContain('当前显示上次读取的结果');
    const reads = requestCount(f.requests, 'workspaceChanges.detail');
    await f.select(1);
    const preview = f.host.querySelector('[data-current] .workspace-change-preview');
    expect(preview?.querySelector('[role="alert"]')?.textContent).toContain(
      '请重新打开「变更」重试',
    );
    expect(preview?.querySelector('[aria-label="正在读取当前差异"]')).toBeNull();
    expect(preview?.querySelector('.file-diff')).toBeNull();
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(reads);
    f.state.listMode = 'normal';
    await f.focusWindow();
    expect(f.host.querySelector('.workspace-change-preview [role="alert"]')).toBeNull();
    expect(f.host.querySelector('.file-diff')).toBe(original);
    expect(preview?.querySelector('.file-diff')?.textContent).toContain('current-change-1');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(reads + 2);
  } finally {
    await f.cleanup();
  }
});

test('huge metadata and long/deep paths keep a bounded tree and original detail request identity', async () => {
  const long = `${'deep/'.repeat(80)}${'long'.repeat(1_500)}.tsx`;
  const f = await fixture([
    change(0, long),
    ...Array.from({ length: 1_004 }, (_, index) => change(index + 1, `files/${index}.ts`)),
  ]);
  try {
    await f.render();
    expect(f.host.querySelector('[role="tree"]')?.getAttribute('data-virtual')).toBe('true');
    expect(f.host.querySelectorAll('[data-change-id]').length).toBeLessThan(50);
    expect(f.host.textContent).toContain('1005 个文件');
    expect(f.host.textContent).not.toContain('仓库变更列表已截断');
    expect(f.host.querySelectorAll('[role="treeitem"][aria-level="26"]')).toHaveLength(0);
    const row = f.host.querySelector<HTMLElement>('[data-change-id="change-0"]')!;
    expect(row.title.length).toBeLessThanOrEqual(1_024);
    expect(
      row.querySelector('[data-slot="file-tree-name"]')!.textContent!.length,
    ).toBeLessThanOrEqual(240);
    expect(row.textContent).toContain('…/');
    expect(f.host.textContent).toContain('部分目录已简化为相对路径');
    await f.select(0);
    expect(f.host.querySelector('.workspace-change-file-heading')?.getAttribute('title')).toBe(
      long,
    );
    expect(
      [...f.requests].reverse().find((item) => item.method === 'workspaceChanges.detail'),
    ).toMatchObject({
      changeId: 'change-0',
    });
    await f.filter('files/1003.ts');
    expect(f.results().map((item) => item.title)).toEqual(['files/1003.ts']);
    await f.filter('files/998.ts');
    expect(f.results().map((item) => item.title)).toEqual(['files/998.ts']);
  } finally {
    await f.cleanup();
  }
});

test('refresh revalidates only the selected path and keeps layout; missing paths and new scopes clear selection', async () => {
  const f = await fixture();
  try {
    await f.render();
    await f.select(64);
    await f.clickButton('单栏');
    expect(f.host.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.ariaLabel).toBe(
      '单栏',
    );
    f.state.entries = f.state.entries.map((entry) => ({
      ...entry,
      changeId: `fresh-${entry.changeId}`,
    }));
    f.state.listMode = 'held';
    await f.focusWindow();
    expect(f.host.textContent).toContain('current-change-64');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(1);
    await act(async () => f.heldLists.shift()!());
    expect(
      [...f.requests].reverse().find((item) => item.method === 'workspaceChanges.detail'),
    ).toMatchObject({
      changeId: 'fresh-change-64',
    });
    expect(
      f.host.querySelector('[data-change-id="fresh-change-64"][aria-selected="true"]') !== null,
    ).toBe(true);
    expect(f.host.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.ariaLabel).toBe(
      '单栏',
    );
    expect(f.host.textContent).toContain('current-fresh-change-64');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(2);
    f.state.listMode = 'normal';
    f.state.entries = [change(0)];
    await f.focusWindow();
    expect(f.host.querySelector('.workspace-change-preview') === null).toBe(true);
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(2);
    await f.select(0);
    f.state.sessionId = 'other';
    f.state.viewSelection = 2;
    await f.render();
    expect(f.host.querySelector('.workspace-change-preview') === null).toBe(true);
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(3);
    await f.select(0);
    expect(f.host.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.ariaLabel).toBe(
      '双栏',
    );
    await f.render(false);
    await f.render();
    expect(f.host.textContent).toContain('current-change-0');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(5);
  } finally {
    await f.cleanup();
  }
});

test('open search refreshes results in the same scope while preserving the selected diff', async () => {
  const f = await fixture();
  const query = async () => (await f.searchInput()).value;
  try {
    await f.render();
    await f.select(64);
    await f.filter('64.txt');
    await f.invalidate();
    await f.settle(1_100);
    expect(await query()).toBe('64.txt');
    expect(f.results().map((item) => item.title)).toEqual(['src/64.txt']);
    expect(f.host.querySelectorAll('[data-change-id]')).toHaveLength(65);
    expect(f.host.textContent).toContain('current-change-64');
    await act(async () => f.dom.window.dispatchEvent(new f.dom.window.Event('focus')));
    await f.settle();
    expect(await query()).toBe('64.txt');
    expect(
      f.host.querySelector('[data-change-id="change-64"][aria-selected="true"]') !== null,
    ).toBe(true);
    f.state.refreshKey = 'next-message';
    await f.render(true, false);
    expect(f.host.textContent).toContain('current-change-64');
    await f.settle(1_100);
    expect(await query()).toBe('64.txt');
    expect(f.host.textContent).toContain('current-change-64');
    const detailCount = requestCount(f.requests, 'workspaceChanges.detail');
    await f.filter('63.txt');
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(detailCount);
    expect(f.host.textContent).toContain('current-change-64');
    f.state.refreshKey = 'another-message';
    await f.render(true, false);
    await f.settle(1_100);
    expect(await query()).toBe('63.txt');
    expect(f.results().map((item) => item.title)).toEqual(['src/63.txt']);
    expect(f.host.textContent).toContain('current-change-64');
    f.state.sessionId = 'other';
    f.state.viewSelection = 2;
    await f.render(true, false);
    await f.settle(1_100);
    expect(await query()).toBe('');
    expect(f.host.querySelector('.workspace-change-preview') === null).toBe(true);
  } finally {
    await f.cleanup();
  }
}, 15_000);

test('refreshed rename metadata updates search results while retaining the same file selection', async () => {
  const f = await fixture([{ ...change(0, 'src/current.ts'), oldPath: 'legacy/previous.ts' }]);
  try {
    await f.render();
    await f.select(0);
    await f.filter('previous.ts');
    expect(f.results().map((item) => item.title)).toEqual(['src/current.ts']);
    expect(requestCount(f.requests, 'workspaceChanges.detail')).toBe(1);
    f.state.entries = [change(0, 'src/current.ts')];
    await f.focusWindow();
    expect(f.host.textContent).toContain('current-change-0');
    expect(f.host.textContent).toContain('没有匹配的变更文件');
    f.state.entries = [{ ...change(0, 'src/current.ts'), oldPath: 'legacy/previous.ts' }];
    await f.focusWindow();
    expect((await f.searchInput()).value).toBe('previous.ts');
    expect(f.results().map((item) => item.title)).toEqual(['src/current.ts']);
    expect(f.host.querySelector('[data-change-id="change-0"]') !== null).toBe(true);
    expect(f.host.textContent).toContain('current-change-0');
  } finally {
    await f.cleanup();
  }
});

test('workspace invalidations synchronize selected content without remounting the reader or tree', async () => {
  const f = await fixture([change(0, 'src/main.ts'), change(1, 'other/one.ts')]);
  try {
    await f.render();
    await f.select(0);
    await f.clickButton('单栏');
    const reader = f.host.querySelector<HTMLElement>('.file-diff')!;
    const scroll = f.host.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
    if (scroll) {
      scroll.scrollTop = 64;
      scroll.scrollLeft = 21;
    }
    const directory = f.host.querySelector<HTMLButtonElement>('[title="other/"]')!;
    await act(async () => directory.click());
    const tree = f.host.querySelector<HTMLElement>('[role="tree"]')!;
    tree.scrollTop = 50;
    f.state.listMode = 'held';
    for (let n = 0; n < 20; n++) await f.invalidate();
    await f.settle(1_100);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(2);
    expect(f.host.querySelector('.file-diff')).toBe(reader);
    expect(f.host.querySelector('[role="tree"]')).toBe(tree);
    expect(tree.scrollTop).toBe(50);
    expect(directory.getAttribute('aria-expanded')).toBe('false');
    f.state.detailMode = 'held';
    f.state.detailVersion = '-updated';
    await act(async () => f.heldLists.shift()!());
    expect(f.host.textContent).toContain('current-change-0');
    expect(f.host.querySelector('.file-diff')).toBe(reader);
    await act(async () => f.heldDetails.shift()!.release());
    expect(f.host.textContent).toContain('current-change-0-updated');
    expect(f.host.querySelector('.file-diff')).toBe(reader);
    expect(directory.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelector('button[aria-pressed="true"]')?.ariaLabel).toBe('单栏');
    if (scroll) {
      expect(scroll.scrollTop).toBe(64);
      expect(scroll.scrollLeft).toBe(21);
    }
  } finally {
    await f.cleanup();
  }
});

test('successive execution-root resets clear old content and reject late lists and details', async () => {
  const f = await fixture([change(0, 'src/shared.ts')]);
  try {
    await f.render();
    await f.select(0);
    expect(f.host.textContent).toContain('current-change-0');
    f.state.detailMode = 'held';
    await f.focusWindow();
    expect(f.heldDetails).toHaveLength(1);
    const oldDetail = f.heldDetails.shift()!;
    f.state.listMode = 'held';
    await f.focusWindow();
    expect(f.heldLists).toHaveLength(1);
    const oldList = f.heldLists.shift()!;
    const oldRead = [...f.requests]
      .reverse()
      .find((input) => input.method === 'workspaceChanges.list')!;
    f.state.entries = [change(1, 'src/shared.ts')];
    f.state.detailVersion = '-worktree';
    await f.invalidate({ reset: true });
    expect(f.host.querySelector('.workspace-change-preview') === null).toBe(true);
    expect(f.host.querySelector('[role="tree"]') === null).toBe(true);
    expect(f.host.textContent).not.toContain('current-change-0');
    await f.settle();
    expect(f.heldLists).toHaveLength(1);
    const intermediateList = f.heldLists.shift()!;
    expect(
      f.requests.some(
        (input) => input.method === 'workspaceChanges.close' && input.readId === oldRead.readId,
      ),
    ).toBe(true);
    f.state.entries = [change(2, 'src/shared.ts')];
    await f.invalidate({ reset: true });
    await f.settle();
    expect(f.heldLists).toHaveLength(1);
    await act(async () => {
      oldDetail.release();
      oldList();
      intermediateList();
    });
    expect(f.host.querySelector('[role="tree"]') === null).toBe(true);
    expect(f.host.querySelector('.workspace-change-preview') === null).toBe(true);
    expect(f.host.textContent).not.toContain('current-change-0');
    await act(async () => f.heldLists.shift()!());
    expect(f.host.querySelector('[data-change-id="change-0"]') === null).toBe(true);
    expect(f.host.querySelector('[data-change-id="change-1"]') === null).toBe(true);
    expect(f.host.querySelector('[data-change-id="change-2"]') !== null).toBe(true);
    expect(f.host.querySelector('.workspace-change-preview') === null).toBe(true);
    f.state.detailMode = 'normal';
    await f.select(2);
    expect(f.host.textContent).toContain('current-change-2-worktree');
    expect(f.host.textContent).not.toContain('current-change-0');
  } finally {
    await f.cleanup();
  }
});

test('continuous events keep one successor instead of cancelling reads; foreign and released leases are ignored', async () => {
  const f = await fixture([change(0)]);
  try {
    await f.render();
    await f.invalidate({ readId: 'old-lease' });
    await f.invalidate({ generation: 2 });
    await f.invalidate({
      scope: {
        generation: 1,
        viewSelection: 1,
        storeId: 'foreign',
        sessionId: 'one',
        workspaceId: 'w',
      },
    });
    await f.settle(1_100);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(1);
    f.state.listMode = 'held';
    await f.invalidate();
    await f.settle(1_100);
    for (let n = 0; n < 20; n++) await f.invalidate();
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(2);
    await act(async () => f.heldLists.shift()!());
    await f.settle(4_500);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(3);
    await act(async () => f.heldLists.shift()!());
    await f.settle(1_100);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(3);
    await f.render(false);
    const count = f.requests.length;
    await f.invalidate();
    await f.settle(1_100);
    expect(f.requests.length).toBe(count);
  } finally {
    await f.cleanup();
  }
}, 15_000);

test('hidden windows release observation, reject late replies and refresh once visible', async () => {
  const f = await fixture([change(0)]);
  try {
    await f.render();
    await f.select(0);
    f.state.listMode = 'held';
    await f.invalidate();
    await f.settle(1_100);
    await f.visibility('hidden');
    const count = requestCount(f.requests, 'workspaceChanges.list');
    f.state.entries = [];
    await f.invalidate();
    await act(async () => f.heldLists.shift()!());
    await f.settle(1_100);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(count);
    expect(f.host.textContent).toContain('current-change-0');
    f.state.listMode = 'normal';
    await f.visibility('visible');
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(count + 1);
    expect(f.host.textContent).toContain('本次读取未发现');
    expect(f.host.querySelector('.file-diff') === null).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test('transient automatic refresh failure retains last result and retries without a user action', async () => {
  const f = await fixture([change(0)]);
  try {
    await f.render();
    await f.select(0);
    const reader = f.host.querySelector('.file-diff');
    f.state.listMode = 'failure';
    await f.invalidate();
    await f.settle(1_100);
    expect(f.host.textContent).toContain('尚未确认最新内容');
    expect(f.host.querySelector('.file-diff')).toBe(reader);
    f.state.listMode = 'normal';
    f.state.detailVersion = '-recovered';
    await f.settle(3_200);
    expect(f.host.textContent).toContain('current-change-0-recovered');
    expect(f.host.textContent).not.toContain('尚未确认最新内容');
    expect(f.host.querySelector('.file-diff')).toBe(reader);
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(3);
  } finally {
    await f.cleanup();
  }
}, 15_000);

test('cached session restores once when a hot-updated renderer uses an older Main', async () => {
  const f = await fixture([change(0)], true);
  try {
    f.state.legacyHost = true;
    await f.render();
    await f.select(0);
    expect(f.host.textContent).toContain('current-change-0');

    f.state.viewSelection++;
    f.state.sessionId = 'two';
    f.state.entries = [change(1)];
    await f.render();
    expect(f.host.querySelector('[data-change-id="change-1"]')).not.toBeNull();

    f.state.viewSelection++;
    f.state.sessionId = 'one';
    f.state.entries = [change(0)];
    f.state.listMode = 'held';
    await f.render();
    const tree = f.host.querySelector('[role="tree"]');
    expect(tree?.querySelector('[data-change-id="change-0"]')).not.toBeNull();
    expect(tree?.querySelector('[data-change-id="change-1"]')).toBeNull();
    expect(f.host.querySelector('.workspace-changes [aria-busy="true"]')).toBeNull();
    expect(f.host.querySelector('.workspace-changes[aria-busy="true"]')).toBeNull();
    expect(f.host.querySelector('[role="alert"]')).toBeNull();
    const lists = f.requests.filter((request) => request.method === 'workspaceChanges.list');
    expect(lists.map(({ viewSelection, knownReadId }) => [viewSelection, knownReadId])).toEqual([
      [1, undefined],
      [2, undefined],
      [3, undefined],
    ]);
    f.state.listMode = 'normal';
    await act(async () => f.heldLists.shift()!());
    await f.settle(3_200);
    expect(f.host.querySelector('[role="tree"]')).toBe(tree);
    expect(f.host.querySelector('[role="alert"]')).toBeNull();
    expect(requestCount(f.requests, 'workspaceChanges.list')).toBe(3);
    expect(f.host.textContent).toContain('current-change-0');
    expect(
      f.requests
        .filter((request) => request.method === 'workspaceChanges.detail')
        .map(({ listReadId }) => listReadId),
    ).toEqual([undefined, undefined]);
  } finally {
    await f.cleanup();
  }
}, 15_000);

test('automatic insertion before a folded directory preserves its actual path, focus and selected reader', async () => {
  const f = await fixture([change(0, 'b/file.ts'), change(1, 'c/file.ts')]);
  try {
    await f.render();
    await f.select(1);
    const b = f.host.querySelector<HTMLButtonElement>('[title="b/"]')!;
    await act(async () => {
      b.click();
      b.focus();
    });
    const reader = f.host.querySelector('.file-diff');
    f.state.entries = [change(2, 'a/file.ts'), change(0, 'b/file.ts'), change(1, 'c/file.ts')];
    await f.invalidate();
    await f.settle(1_100);
    expect(f.host.querySelector('[title="b/"]')).toBe(b);
    expect(b.getAttribute('aria-expanded')).toBe('false');
    expect(f.dom.window.document.activeElement).toBe(b);
    expect(f.host.querySelector('[data-change-id="change-2"]') !== null).toBe(true);
    expect(f.host.querySelector('[data-change-id="change-0"]') === null).toBe(true);
    expect(f.host.querySelector('.file-diff')).toBe(reader);
  } finally {
    await f.cleanup();
  }
});
