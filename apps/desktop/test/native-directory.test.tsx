import { expect, test } from 'bun:test';
import type { Session } from '@kite-ai/client';
import { Sidebar } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NativeDirectory, NativeSelection } from '../src/native-bridge';
import { desktopDirectory, NativeDirectoryProjection } from '../src/native-presentation';
import { backgroundItem } from './background-item.fixture';
import { prepareDesktopDom } from './native-page-dom.fixture';

test('same-session permission refresh retains the observed running marker until a real observation failure', () => {
  const item = backgroundItem();
  const directory: NativeDirectory = {
    storeId: 'store',
    workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
    sessions: [item.rootSession],
  };
  const selection: NativeSelection = {
    storeId: 'store',
    viewGeneration: 1,
    viewSelection: 1,
    session: item.rootSession,
    runs: [{ ...item.run!, status: 'running' }],
    executions: [],
    interactions: [],
    interactionsAfterId: null,
    canReadModelOutput: false,
  };
  for (const refreshing of [false, true]) {
    const workspaces = desktopDirectory(directory, {
      ...selection,
      viewLoading: refreshing,
      permissionUnavailable: refreshing,
    });
    expect(workspaces[0]!.sessions[0]!.status).toBe('running');
    expect(
      renderToStaticMarkup(
        <Sidebar workspaces={workspaces} actions={{}} connectionLabel="" onOpen={() => {}} />,
      ),
    ).toContain('aria-label="会话运行中"');
  }
  expect(
    desktopDirectory(directory, { ...selection, permissionUnavailable: true })[0]!.sessions[0]!
      .status,
  ).toBe('上次确认状态');
  expect(
    desktopDirectory({ ...directory, unavailable: true }, { ...selection, viewLoading: true })[0]!
      .sessions[0]!.status,
  ).toBe('上次确认状态');
  expect(
    desktopDirectory(directory, { ...selection, storeId: 'other' })[0]!.sessions[0]!.status,
  ).toBe('状态待读取');
});

test('PC directory groups original IDs, keeps navigation available during creation, and folds without a business call', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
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
  const element = dom.window.document.getElementById('root')!;
  const root = createRoot(element);
  const selected: string[] = [],
    created: string[] = [];
  const session = (id: string, workspaceId: string): Session => ({
    id,
    workspaceId,
    parentSessionId: null,
    rootSessionId: id,
    title: '同名会话🙂',
    controlRevision: '0',
    contextSelectionId: 'selection',
    nextSeq: '0',
    deletedAt: null,
  });
  const workspaces = ['a', 'b', 'empty'].map((id) => ({
    id,
    name: `项目 ${id}`,
    rootUri: `file:///${id}`,
  }));
  const render = (creating: boolean) =>
    root.render(
      <Sidebar
        workspaces={desktopDirectory({
          storeId: 'store',
          workspaces,
          sessions: [session('first', 'a'), session('second', 'b'), session('late', 'later')],
        })}
        selected="first"
        mutationBusy={creating}
        connectionLabel="本地 Agent"
        defaultExpanded
        actions={{ newWorkspaceSession: (id) => created.push(id) }}
        onOpen={(id) => selected.push(id)}
      />,
    );
  const group = (id: string) =>
    [...element.querySelectorAll<HTMLElement>('section.workspace-group')].find(
      (group) => group.querySelector('.space-row strong')?.textContent === `项目 ${id}`,
    )!;
  try {
    await act(async () => render(true));
    expect(group('a').querySelector('button[aria-current=page]')?.textContent).toBe('同名会话🙂');
    expect(group('b').querySelector('button[aria-current]')).toBeNull();
    expect(group('empty').textContent).toContain('暂无聊天');
    expect(
      [...element.querySelectorAll('section.workspace-group')].find(
        (group) => group.querySelector('.space-row strong')?.textContent === '项目待读取的会话',
      )?.textContent,
    ).toContain('同名会话🙂');
    const a = group('a').querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    await act(async () => a.click());
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(group('a').querySelector('.sidebar-fold')?.hasAttribute('inert')).toBe(true);
    expect(group('b').querySelector('.sidebar-fold')?.hasAttribute('inert')).toBe(false);
    expect(selected).toEqual([]);
    expect(created).toEqual([]);
    await act(async () => a.click());
    const original = group('a').querySelector<HTMLButtonElement>('button.session-row')!;
    await act(async () => original.focus());
    await act(async () =>
      original.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'ArrowDown',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(dom.window.document.activeElement).toBe(original);
    expect(selected).toEqual([]);
    const other = group('b').querySelector<HTMLButtonElement>('button.session-row')!;
    expect(other.disabled).toBe(false);
    await act(async () => other.click());
    expect(selected).toEqual(['second']);
    expect(group('b').querySelector<HTMLButtonElement>('button.space-new-session')!.disabled).toBe(
      true,
    );
    await act(async () => render(false));
    await act(async () =>
      group('b').querySelector<HTMLButtonElement>('button.space-new-session')!.click(),
    );
    expect(created).toEqual(['b']);
    expect(selected).toEqual(['second']);
    const unnamed = session('unnamed', 'a');
    unnamed.title = '';
    expect(
      desktopDirectory({ storeId: 'store', workspaces, sessions: [unnamed] })[0]!.sessions[0]!
        .displayName,
    ).toBe('新对话');
  } finally {
    await act(async () => root.unmount());
    restoreLayoutGlobals();
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

test('retained Sidebar sorts real global activity, pages 5 then 10, distinguishes execution waiting from user input and preserves stale history', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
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
  const element = dom.window.document.getElementById('root')!,
    root = createRoot(element);
  const opened: string[] = [];
  const base = Date.parse('2026-10-08T02:00:00Z');
  const directory: NativeDirectory = {
    storeId: 'store',
    workspaces: [{ id: 'w', name: '原项目', rootUri: 'file:///w' }],
    sessions: Array.from({ length: 17 }, (_, index) => ({
      id: `s-${index}`,
      workspaceId: 'w',
      rootSessionId: `s-${index}`,
      parentSessionId: null,
      title: `会话 ${index}`,
      controlRevision: '0',
      contextSelectionId: 'selection',
      nextSeq: '0',
      deletedAt: null,
      activity: {
        updatedAt: base + index * 1000,
        queued: index === 13,
        pendingInteractions: index === 16 ? 1 : 0,
        run:
          index === 15
            ? {
                id: 'waiting-parent',
                status: 'waiting_execution',
                isActive: true,
                sortAt: base + index * 1000,
              }
            : index === 16
              ? {
                  id: 'human-wait',
                  status: 'waiting_interaction',
                  isActive: true,
                  sortAt: base + index * 1000,
                }
              : index === 14
                ? { id: 'running', status: 'running', isActive: true, sortAt: base + index * 1000 }
                : null,
      },
    })),
  };
  const render = () =>
    root.render(
      <Sidebar
        actions={{}}
        connectionLabel="本地 Agent"
        workspaces={desktopDirectory(directory)}
        selected="s-0"
        defaultExpanded
        onOpen={(id) => opened.push(id)}
      />,
    );
  const rows = () => [
    ...element.querySelectorAll<HTMLButtonElement>('button.session-row[aria-label]'),
  ];
  const row = (index: number) =>
    rows().find((value) => value.getAttribute('aria-label') === `会话 ${index}`)!;
  try {
    await act(async () => render());
    expect(rows().map((value) => value.getAttribute('aria-label'))).toEqual([
      '会话 16',
      '会话 15',
      '会话 14',
      '会话 13',
      '会话 12',
    ]);
    expect(row(16).getAttribute('aria-description')).toBe('待用户输入');
    expect(row(16).textContent).toContain('待用户输入');
    expect(row(15).getAttribute('aria-description')).toBe('等待执行结果');
    expect(row(15).querySelector('[aria-label="会话运行中"]')).not.toBeNull();
    expect(row(15).textContent).not.toContain('待用户输入');
    expect(row(14).querySelector('[aria-label="会话运行中"]')).not.toBeNull();
    expect(row(13).getAttribute('aria-description')).toBe('排队中');
    const more = () =>
      [...element.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === '展开更多',
      )!;
    await act(async () => more().click());
    expect(rows()).toHaveLength(15);
    await act(async () => more().click());
    expect(rows()).toHaveLength(17);
    const originalTime = desktopDirectory(directory)[0]!.sessions[0]!.updatedAt;
    expect(originalTime).toBe(new Date(base).toISOString());
    directory.sessions[0]!.activity!.updatedAt = base + 100000;
    await act(async () => render());
    expect(rows()[0]!.getAttribute('aria-label')).toBe('会话 0');
    expect(row(0).getAttribute('aria-current')).toBe('page');
    expect(opened).toEqual([]);
    directory.unavailable = true;
    await act(async () => render());
    expect(row(16).getAttribute('aria-description')).toBe('上次确认状态');
    expect(row(16).textContent).not.toContain('待用户输入');
    expect(row(15).querySelector('[aria-label="任务进行中"]')).toBeNull();
    expect(desktopDirectory(directory)[0]!.sessions[0]!.updatedAt).toBe(
      new Date(base + 100000).toISOString(),
    );
    await act(async () => row(15).click());
    expect(opened).toEqual(['s-15']);
    const fold = element.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    const retained = row(15);
    await act(async () => fold.click());
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(rows()).toHaveLength(5);
    await act(async () => fold.click());
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toHaveLength(5);
    expect(row(15) === retained).toBe(true);
    await act(async () => more().click());
    expect(rows()).toHaveLength(15);
    expect(opened).toEqual(['s-15']);
  } finally {
    await act(async () => root.unmount());
    restoreLayoutGlobals();
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

test('directory owner observation keeps exited work unverified without a running spinner or input badge', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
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
  const element = dom.window.document.getElementById('root')!;
  const root = createRoot(element);
  const directory: NativeDirectory = {
    storeId: 'store',
    workspaces: [{ id: 'workspace', name: '项目', rootUri: 'file:///workspace' }],
    sessions: [
      {
        id: 'session',
        workspaceId: 'workspace',
        rootSessionId: 'session',
        parentSessionId: null,
        title: '原会话',
        controlRevision: '0',
        contextSelectionId: 'selection',
        nextSeq: '0',
        deletedAt: null,
        activity: {
          updatedAt: null,
          queued: false,
          pendingInteractions: 0,
          executionOwner: 'unheld',
          run: { id: 'run', status: 'running', isActive: true },
        },
      },
    ],
  };
  const activity = directory.sessions[0]!.activity!;
  const render = async () => {
    const summary = desktopDirectory(directory)[0]!.sessions[0]!;
    await act(async () =>
      root.render(
        <Sidebar
          actions={{}}
          connectionLabel="本地 Agent"
          workspaces={desktopDirectory(directory)}
          selected="session"
          defaultExpanded
          onOpen={() => {}}
        />,
      ),
    );
    return summary;
  };
  const row = () => element.querySelector<HTMLButtonElement>('button.session-row')!;
  const expectUnverified = async () => {
    const summary = await render();
    expect(summary.status).toBe('执行状态待核实');
    expect(summary).not.toHaveProperty('waitingReason');
    expect(Boolean(summary.pendingInteractions)).toBe(false);
    expect(row().getAttribute('aria-description')).toBe('执行状态待核实');
    expect(row().querySelector('[aria-label="会话运行中"]')).toBeNull();
    expect(row().querySelector('[aria-label="任务进行中"]')).toBeNull();
    expect(row().textContent).not.toContain('待用户输入');
  };
  try {
    await expectUnverified();
    activity.run = {
      id: 'run',
      status: 'waiting_execution',
      isActive: true,
    };
    await expectUnverified();
    activity.run = {
      id: 'run',
      status: 'waiting_interaction',
      isActive: true,
    };
    activity.pendingInteractions = 1;
    await expectUnverified();

    for (const executionOwner of ['held', undefined] as const) {
      if (executionOwner === undefined) delete activity.executionOwner;
      else activity.executionOwner = executionOwner;
      activity.pendingInteractions = 0;
      activity.run = {
        id: 'run',
        status: 'running',
        isActive: true,
      };
      expect((await render()).status).toBe('running');
      expect(row().querySelector('[aria-label="会话运行中"]')).not.toBeNull();
      activity.run = {
        id: 'run',
        status: 'waiting_execution',
        isActive: true,
      };
      const waiting = await render();
      expect(waiting.status).toBe('waiting_execution');
      expect(waiting).not.toHaveProperty('waitingReason');
      expect(row().getAttribute('aria-description')).toBe('等待执行结果');
    }

    activity.executionOwner = 'unheld';
    activity.pendingInteractions = 1;
    directory.unavailable = true;
    const stale = await render();
    expect(stale.status).toBe('上次确认状态');
    expect(stale).not.toHaveProperty('waitingReason');
    expect(Boolean(stale.pendingInteractions)).toBe(false);
    expect(row().getAttribute('aria-description')).toBe('上次确认状态');
    expect(row().querySelector('[aria-label="任务进行中"]')).toBeNull();
    expect(row().textContent).not.toContain('待用户输入');
  } finally {
    await act(async () => root.unmount());
    restoreLayoutGlobals();
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

function projectionFixture() {
  const item = backgroundItem();
  const sessions = ['a', 'b', 'c'].map((id) => ({
    ...item.rootSession,
    id,
    rootSessionId: id,
    workspaceId: id,
    title: `Session ${id}`,
  }));
  const directory: NativeDirectory = {
    storeId: 'store',
    workspaces: sessions.map((session) => ({
      id: session.workspaceId,
      name: session.workspaceId,
      rootUri: `file:///${session.workspaceId}`,
    })),
    sessions,
  };
  const selection = (id: string): NativeSelection => ({
    storeId: 'store',
    viewGeneration: 1,
    viewSelection: 1,
    session: sessions.find((session) => session.id === id)!,
    runs: [{ ...item.run!, sessionId: id, status: 'running' }],
    executions: [],
    interactions: [],
    interactionsAfterId: null,
    canReadModelOutput: false,
  });
  return { directory, selection };
}

test('sidebar sorts published sessions by persisted time on refresh and cold open', () => {
  const { directory, selection } = projectionFixture();
  const activity = (updatedAt: number | null) => ({
    updatedAt,
    queued: false,
    pendingInteractions: 0,
    run: null,
  });
  const older = { ...directory.sessions[0]!, activity: activity(2000) };
  const fork = { ...older, id: 'fork', title: 'Fork', activity: activity(3000) };
  const unknown = { ...older, id: 'unknown', title: 'Unknown', activity: activity(null) };
  const published = { ...directory, sessions: [unknown, older, fork] };
  const projection = new NativeDirectoryProjection();
  projection.project({ ...directory, sessions: [older] });
  for (const workspaces of [
    projection.project(published),
    projection.project(structuredClone(published), selection('a')),
    new NativeDirectoryProjection().project(published),
  ]) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Sidebar workspaces={workspaces} actions={{}} connectionLabel="" onOpen={() => {}} />,
      ),
    );
    expect(
      [...dom.window.document.querySelectorAll('.session-row')].map((row) =>
        row.getAttribute('aria-label'),
      ),
    ).toEqual(['Fork', 'Session a', 'Unknown']);
    dom.window.close();
  }
});

test('concurrent sessions keep their opening message order even after each Run settles', () => {
  const { directory } = projectionFixture();
  const session = directory.sessions[0]!;
  const other = {
    ...session,
    id: 'other',
    title: 'Other',
    activity: {
      updatedAt: 2000,
      run: { id: 'other-run', status: 'running' as const, isActive: true, sortAt: 2000 },
      queued: false,
      pendingInteractions: 0,
    },
  };
  const running = {
    ...session,
    activity: {
      updatedAt: 1000,
      run: { id: 'run', status: 'running' as const, isActive: true, sortAt: 1000 },
      queued: false,
      pendingInteractions: 0,
    },
  };
  const directoryWith = (active: NativeDirectory['sessions'][number], second = other) => ({
    ...directory,
    sessions: [active, second],
  });
  const projection = new NativeDirectoryProjection();
  const first = projection.project(directoryWith(running));
  const updated = { ...running, activity: { ...running.activity, updatedAt: 4000 } };
  const refreshing = projection.project(directoryWith(updated));
  const otherUpdated = { ...other, activity: { ...other.activity, updatedAt: 5000 } };
  expect(projection.project(directoryWith(updated, otherUpdated))).toBe(first);
  const cold = new NativeDirectoryProjection().project(directoryWith(updated, otherUpdated));
  expect(refreshing).toBe(first);
  const settled = {
    ...updated,
    activity: { ...updated.activity, run: { ...updated.activity.run, isActive: false } },
  };
  const otherSettled = {
    ...otherUpdated,
    activity: { ...otherUpdated.activity, run: { ...otherUpdated.activity.run, isActive: false } },
  };
  const missingTime = {
    ...updated,
    activity: { ...updated.activity, run: { ...updated.activity.run, sortAt: undefined } },
  };
  const legacy = projection.project(directoryWith(missingTime, otherUpdated));
  expect(
    legacy[0]?.sessions.find((item) => item.sessionId === session.id)?.updatedAt,
  ).toBeUndefined();
  for (const [list, expected] of [
    [refreshing, ['Other', session.title]],
    [cold, ['Other', session.title]],
    [legacy, ['Other', session.title]],
    [projection.project(directoryWith(settled, otherUpdated)), ['Other', session.title]],
    [projection.project(directoryWith(settled, otherSettled)), ['Other', session.title]],
  ] as const) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Sidebar workspaces={list} actions={{}} connectionLabel="" onOpen={() => {}} />,
      ),
    );
    try {
      expect(
        [...dom.window.document.querySelectorAll('.session-row')].map((row) =>
          row.getAttribute('aria-label'),
        ),
      ).toEqual([...expected]);
    } finally {
      dom.window.close();
    }
  }
});

test('window directory projection reuses untouched workspaces and ignores non-display selection revisions', () => {
  const { directory, selection } = projectionFixture();
  const projection = new NativeDirectoryProjection();
  const original = projection.project(directory);
  const a = selection('a');
  const selectedA = projection.project(directory, a);
  expect(selectedA).toEqual(desktopDirectory(directory, a));
  expect(selectedA[0]).not.toBe(original[0]);
  expect(selectedA[1]).toBe(original[1]);
  expect(selectedA[2]).toBe(original[2]);
  expect(
    projection.project(directory, {
      ...a,
      viewGeneration: 2,
      viewSelection: 9,
      runs: a.runs.map((run) => ({ ...run })),
    }),
  ).toBe(selectedA);
  const selectedB = projection.project(directory, selection('b'));
  expect(selectedB).toEqual(desktopDirectory(directory, selection('b')));
  expect(selectedB[0]).not.toBe(selectedA[0]);
  expect(selectedB[1]).not.toBe(selectedA[1]);
  expect(selectedB[2]).toBe(selectedA[2]);
  const refreshing = projection.project(directory, {
    ...selection('b'),
    permissionUnavailable: true,
    viewLoading: true,
  });
  expect(refreshing).toBe(selectedB);
  const failed = projection.project(directory, {
    ...selection('b'),
    permissionUnavailable: true,
    viewLoading: false,
  });
  expect(failed[1]!.sessions[0]!.status).toBe('上次确认状态');
  expect(failed[2]).toBe(original[2]);
});

test('new immutable directory observations preserve display identities but publish title, membership, status and Store changes', () => {
  const { directory, selection } = projectionFixture();
  const projection = new NativeDirectoryProjection();
  const original = projection.project(directory, selection('a'));
  const refreshed: NativeDirectory = {
    ...directory,
    workspaces: directory.workspaces.map((workspace) => ({ ...workspace })),
    sessions: directory.sessions.map((session) => ({
      ...session,
      nextSeq: '999',
      controlRevision: '10',
    })),
  };
  expect(projection.project(refreshed, selection('a'))).toBe(original);
  const renamed = {
    ...refreshed,
    sessions: refreshed.sessions.map((session) =>
      session.id === 'b' ? { ...session, title: 'Renamed' } : session,
    ),
  };
  const titleChanged = projection.project(renamed, selection('a'));
  expect(titleChanged[0]).toBe(original[0]);
  expect(titleChanged[1]).not.toBe(original[1]);
  expect(titleChanged[1]!.sessions[0]!.displayName).toBe('Renamed');
  const removed = projection.project(
    { ...renamed, sessions: renamed.sessions.filter((session) => session.id !== 'b') },
    selection('a'),
  );
  expect(removed[1]!.sessions).toHaveLength(0);
  expect(removed[1]!.sessionCount).toBe(0);
  expect(removed[2]).toBe(original[2]);
  const otherStore = projection.project({ ...directory, storeId: 'other' });
  expect(otherStore).toEqual(desktopDirectory({ ...directory, storeId: 'other' }));
  expect(otherStore[0]).not.toBe(original[0]);
  expect(otherStore[0]!.sessions[0]).not.toBe(original[0]!.sessions[0]);
  expect(projection.project(directory, selection('a'))[0]).not.toBe(original[0]);
});

test('directory activity updates and unavailable observations retain the exact pure projection semantics', () => {
  const { directory, selection } = projectionFixture();
  const projection = new NativeDirectoryProjection();
  const activity: NonNullable<NativeDirectory['sessions'][number]['activity']> = {
    updatedAt: 1000,
    queued: false,
    pendingInteractions: 2,
    executionOwner: 'held',
    run: {
      id: 'activity-run',
      status: 'waiting_execution',
      isActive: true,
    },
  };
  const observed: NativeDirectory = {
    ...directory,
    sessions: directory.sessions.map((session) =>
      session.id === 'b' ? { ...session, activity } : session,
    ),
  };
  const ready = projection.project(observed);
  expect(ready).toEqual(desktopDirectory(observed));
  expect(ready[1]!.sessions[0]!).not.toHaveProperty('waitingReason');
  expect(projection.project(observed, selection('b'))).toBe(ready);
  const unheld = {
    ...observed,
    sessions: observed.sessions.map((session) =>
      session.activity
        ? { ...session, activity: { ...session.activity, executionOwner: 'unheld' as const } }
        : session,
    ),
  };
  const unconfirmed = projection.project(unheld);
  expect(unconfirmed).toEqual(desktopDirectory(unheld));
  expect(unconfirmed[1]!.sessions[0]!.status).toBe('执行状态待核实');
  expect(unconfirmed[1]!.sessions[0]!.pendingInteractions).toBeUndefined();
  const unavailable = { ...observed, unavailable: true };
  expect(projection.project(unavailable, selection('a'))).toEqual(
    desktopDirectory(unavailable, selection('a')),
  );
  const gap = {
    ...directory,
    workspaces: directory.workspaces.filter((workspace) => workspace.id !== 'c'),
  };
  const gapped = projection.project(gap);
  expect(gapped).toEqual(desktopDirectory(gap));
  expect(gapped[2]!.state).toBe('unavailable');
  expect(projection.project(directory)[2]!.state).toBe('loaded');
});

test('worktree creation history stays out of sidebar rows across refresh and reopen', () => {
  const { directory, selection } = projectionFixture();
  const projection = new NativeDirectoryProjection();
  const before = projection.project(directory);
  expect(before[1]!.sessions[0]).not.toHaveProperty('hasCreatedWorktree');
  const confirmed: NativeDirectory = {
    ...directory,
    sessions: directory.sessions.map((session) =>
      session.id === 'b'
        ? {
            ...session,
            activity: {
              updatedAt: null,
              executionOwner: 'held',
              run: null,
              queued: false,
              pendingInteractions: 0,
              hasCreatedWorktree: true,
            },
          }
        : session,
    ),
  };
  const created = projection.project(confirmed);
  expect(created[0]).toBe(before[0]);
  expect(created[2]).toBe(before[2]);
  expect(created[1]!.sessions[0]!.status).toBe('idle');
  expect(created[1]!.sessions[0]).not.toHaveProperty('hasCreatedWorktree');
  expect(created[1]!.sessions[0]).not.toHaveProperty('updatedAt');
  const refreshed = structuredClone(confirmed);
  expect(projection.project(refreshed)).toBe(created);
  expect(projection.project(refreshed, selection('b'))).toBe(created);
  expect(projection.project(refreshed, selection('a'))[1]).toBe(created[1]);
  expect(
    projection.project({ ...refreshed, unavailable: true })[1]!.sessions[0],
  ).not.toHaveProperty('hasCreatedWorktree');
  const reopened = new NativeDirectoryProjection().project(structuredClone(confirmed));
  expect(reopened[1]!.sessions[0]).not.toHaveProperty('hasCreatedWorktree');
  const anotherStore = projection.project({ ...directory, storeId: 'another-store' });
  expect(anotherStore[1]!.sessions[0]).not.toHaveProperty('hasCreatedWorktree');
});

test('worktree progress updates the owning row and resumes from a verified directory after disconnect', () => {
  const { directory } = projectionFixture();
  const projection = new NativeDirectoryProjection();
  const before = projection.project(directory);
  const attempt = {
    commandId: 'input-b',
    sessionId: 'b',
    workspaceId: directory.sessions.find(({ id }) => id === 'b')!.workspaceId,
    branch: 'main',
    status: 'creating' as const,
  };
  const creating = projection.project(directory, undefined, [attempt]);
  expect(creating[1]!.sessions[0]!.worktreePreparation).toBe('creating');
  expect(creating[0]).toBe(before[0]);
  expect(creating[2]).toBe(before[2]);
  expect(projection.project(directory, undefined, [{ ...attempt }])).toBe(creating);

  const disconnected = projection.project({ ...directory, unavailable: true }, undefined, [
    attempt,
  ]);
  expect(disconnected[1]!.sessions[0]).not.toHaveProperty('worktreePreparation');
  const resumed = projection.project(directory, undefined, [attempt]);
  expect(resumed[1]!.sessions[0]!.worktreePreparation).toBe('creating');
  const settled = projection.project(directory, undefined, [{ ...attempt, status: 'created' }]);
  expect(settled[1]!.sessions[0]).not.toHaveProperty('worktreePreparation');
});

test('Sidebar leaves unrelated workspace rows untouched while selection and callbacks stay current', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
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
  const element = dom.window.document.getElementById('root')!;
  const root = createRoot(element);
  const reads = new Map<string, number>();
  const workspaces = ['a', 'b', 'c'].map((id) => ({
    id,
    label: `Workspace ${id}`,
    state: 'loaded' as const,
    sessionCount: 1,
    sessions: [
      {
        sessionId: id,
        status: 'idle',
        get displayName() {
          reads.set(id, (reads.get(id) ?? 0) + 1);
          return `Session ${id}`;
        },
      },
    ],
  }));
  const opened: string[] = [];
  const onOpen = (id: string) => opened.push(`original:${id}`);
  const render = (selected: string, connectionLabel = 'connected', callback = onOpen) =>
    act(async () =>
      root.render(
        <Sidebar
          workspaces={workspaces}
          selected={selected}
          connectionLabel={connectionLabel}
          actions={{}}
          onOpen={callback}
        />,
      ),
    );
  try {
    await render('a');
    reads.clear();
    await render('a', 'reconnected');
    expect([...reads]).toEqual([]);
    await render('b', 'reconnected');
    expect(reads.has('a')).toBe(true);
    expect(reads.has('b')).toBe(true);
    expect(reads.has('c')).toBe(false);
    expect(element.querySelector('.session-row[aria-current="page"]')?.textContent).toBe(
      'Session b',
    );
    await render('b', 'reconnected', (id) => opened.push(`latest:${id}`));
    await act(async () =>
      element.querySelector<HTMLButtonElement>('[aria-label="Session c"]')!.click(),
    );
    expect(opened).toEqual(['latest:c']);
  } finally {
    await act(async () => root.unmount());
    restoreLayoutGlobals();
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

test('complete native directory projection keeps registered project locations current for same-name search results', () => {
  const item = backgroundItem();
  const directory: NativeDirectory = {
    storeId: 'store',
    workspaces: [{ id: 'w', name: 'Kite', rootUri: 'file:///one' }],
    sessions: [item.rootSession],
  };
  const projection = new NativeDirectoryProjection();
  expect(projection.project(directory)[0]!.rootUri).toBe('file:///one');
  expect(
    projection.project({
      ...directory,
      workspaces: [{ ...directory.workspaces[0]!, rootUri: 'file:///two' }],
    })[0]!.rootUri,
  ).toBe('file:///two');
});
