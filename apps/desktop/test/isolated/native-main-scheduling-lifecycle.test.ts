import { expect, spyOn, test } from 'bun:test';
import type { NativeBrowserTransport } from '@kite-ai/agent/browser';
import type { AgentClient, SessionView } from '@kite-ai/client';
import { createBrowserGrantRequestId } from '../../../service/src/desktop-browser-authorization';
import { NativeCaller } from '../../electron/native-caller';
import type { NativeState } from '../../src/native-bridge';
import { memoryPrivateData } from '../private-data.fixture';
import { deferred, mainFixture, replacement } from './native-main-scheduling-lifecycle.fixture';

test.skipIf(process.platform !== 'darwin')('Main sets the Kite Dock icon on startup', async () => {
  const fixture = await mainFixture('none');
  try {
    expect(fixture.trace.filter((event) => event.startsWith('dock:icon:'))).toEqual([
      'dock:icon:/app-icon.png',
    ]);
  } finally {
    await fixture.close();
  }
});

test('Main opens only web links from its current renderer and keeps app navigation closed', async () => {
  const fixture = await mainFixture('none');
  const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    for (const url of [
      'https://github.com/excalidraw/excalidraw',
      'http://localhost:3000/path?q=1#top',
    ]) {
      expect(fixture.openWindow(url)).toEqual({ action: 'deny' });
      await drain();
      expect(fixture.externalUrls.at(-1)).toBe(url);
    }
    for (const url of [
      'file:///C:/private.txt',
      'javascript:alert(1)',
      'mailto:user@example.com',
      'kite://private',
      'https://user:secret@example.com/',
      'https://',
      `https://example.com/${'x'.repeat(8192)}`,
    ])
      expect(fixture.openWindow(url)).toEqual({ action: 'deny' });
    await drain();
    expect(fixture.externalUrls).toHaveLength(2);
    fixture.rendererLocation('https://foreign.example/');
    fixture.openWindow('https://example.com/foreign');
    await drain();
    expect(fixture.externalUrls).toHaveLength(2);
    fixture.rendererLocation('http://127.0.0.1:43219/#message');
    fixture.openWindow('https://example.com/late');
    fixture.rendererLocation('https://foreign.example/');
    await drain();
    expect(fixture.externalUrls).toHaveLength(2);
    fixture.rendererLocation('http://127.0.0.1:43219/');
    fixture.rejectExternalOpen(true);
    fixture.openWindow('https://example.com/retry');
    await drain();
    expect(fixture.errors.splice(0)).toEqual([
      ['无法打开链接', '无法打开浏览器，请检查系统默认浏览器设置后重试。'],
    ]);
    fixture.rejectExternalOpen(false);
    fixture.openWindow('https://example.com/retry');
    await drain();
    expect(fixture.externalUrls.slice(-2)).toEqual([
      'https://example.com/retry',
      'https://example.com/retry',
    ]);
    if (process.platform === 'win32') {
      expect(fixture.desktopTargets).toEqual(fixture.externalUrls);
      const path = 'D:\\project\\document.docx';
      fixture.rejectExternalOpen(true);
      expect(await fixture.openPath(path)).toBe('windows_desktop_open_failed');
      fixture.rejectExternalOpen(false);
      expect(await fixture.openPath(path)).toBe('');
      expect(fixture.desktopTargets.slice(-2)).toEqual([path, path]);
    }
    fixture.openWindow('https://example.com/closed');
    fixture.destroyWindow();
    await drain();
    expect(fixture.externalUrls).toHaveLength(4);
  } finally {
    await fixture.close();
  }
});

for (const response of [0, 1]) {
  test.skipIf(process.platform !== 'win32')(
    `Main permission response ${response} gates renderer, Service and database before first launch`,
    async () => {
      let repairs = 0;
      const f = await mainFixture('none', false, false, false, 1, false, 0, {
        path: 'C:\\owned\\data',
        backupPath: 'C:\\owned\\data\\permissions-backup.txt',
        repairable: true,
        repair() {
          repairs++;
        },
      });
      try {
        await f.permissionEntered;
        expect(f.windowCount()).toBe(0);
        expect(f.services).toHaveLength(0);
        expect(f.resources).toHaveLength(0);
        expect(repairs).toBe(0);
        f.answerPermission(response);
        if (response === 0) {
          expect(await f.exited).toBe(1);
          expect(f.services).toHaveLength(0);
          expect(f.resources).toHaveLength(0);
          expect(repairs).toBe(0);
        } else {
          await f.registered;
          await f.open();
          expect(f.trace.slice(0, 4)).toEqual([
            'permissions:inspect',
            'permissions:dialog',
            'permissions:repair',
            'permissions:inspect',
          ]);
          expect(repairs).toBe(1);
          expect(f.services).toHaveLength(1);
          expect(f.resources).toHaveLength(1);
        }
      } finally {
        await f.close(response === 0 ? 1 : 0);
      }
    },
    15000,
  );
}
test('Main grant identity survives a real same-selection Caller refresh while renderer writes remain fenced', async () => {
  const data = memoryPrivateData();
  const observed = deferred<Parameters<AgentClient['observe']>[0]>();
  let readGate: ReturnType<typeof deferred<void>> | undefined;
  let readEntered = deferred();
  let publication = () => {};
  let snapshotCursor = '0';
  const client = {
    serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: [] },
    connect: async () => ({}),
    async observe(options: Parameters<AgentClient['observe']>[0]) {
      observed.resolve(options);
      if (options.signal?.aborted) return;
      await new Promise<void>((resolve) =>
        options.signal?.addEventListener('abort', () => resolve()),
      );
    },
    async getView(id: string) {
      if (readGate) {
        readEntered.resolve();
        await readGate.promise;
      }
      return {
        storeId: 'store',
        snapshotCursor,
        session: {
          id,
          workspaceId: 'workspace',
          rootSessionId: id,
          parentSessionId: null,
          title: id,
          nextSeq: '0',
          contextSelectionId: `context-${id}`,
          controlRevision: '0',
          deletedAt: null,
        },
        runs: [],
        executions: [],
        messages: [],
      } as unknown as SessionView;
    },
    listWorkspaces: async () => [],
    listAllWorkspaces: async () => [],
    listAllSessions: async () => [],
    listSessions: async () => [],
    disposeNetwork() {},
  } as unknown as AgentClient;
  const caller = new NativeCaller(client, () => publication(), data);
  const f = await mainFixture('none');
  let removePage = () => {},
    unconfigure = () => {};
  try {
    const attached = (await caller.invoke({ method: 'attach' })) as NativeState;
    const generation = attached.generation;
    await caller.invoke({ method: 'select', generation, sessionId: 'a', activationId: 1 });
    const observer = await observed.promise;
    await f.open();
    let fullStateReads = 0;
    f.setCallerState(() => {
      fullStateReads++;
      return caller.state();
    });
    f.setBrowserScope((kind) => caller.browserScope(kind));
    const registration = f.browserRegistrations[0]!;
    const grantScope = registration.grantScope ?? registration.selectedScope!;
    const identity = grantScope();
    expect(identity).toMatchObject({ storeId: 'store', sessionId: 'a', generation });
    const host = registration.automation!;
    removePage = host.add({
      id: 'page',
      scope: { storeId: 'store', sessionId: 'a' },
      alive: () => true,
      attach() {},
      detach: () => true,
      send: async () => ({}),
      typingCursor: async () => null,
      onEvent: () => () => {},
      decorate() {},
      changed() {},
      capture: async () => ({}),
      captureMeta: () => ({}),
    });
    host.present('page', true);
    unconfigure = host.configureGrantContext({
      selectedScope: grantScope,
      describe: () => ({ title: 'Existing page', url: 'https://example.test/' }),
      create() {
        throw Error('unexpected_new_page');
      },
      close() {},
    });
    const prepare = () =>
      host.request({
        op: 'prepareGrant',
        requestId: createBrowserGrantRequestId(),
        storeId: 'store',
        sessionId: 'a',
        executionId: 'tool',
        browserId: 'open',
        url: 'https://example.test/',
      }) as Promise<{ requestId: string; state: string }>;
    const commit = (requestId: string) =>
      host.request({
        op: 'commitGrant',
        requestId,
        executionId: 'tool',
        authorizationDigest: 'a'.repeat(64),
      }) as Promise<{ state: string }>;
    const change = (cursor: string) => {
      snapshotCursor = cursor;
      return observer.onChange({
        type: 'execution.updated',
        sessionId: 'a',
        objectId: 'tool',
        cursor,
        revision: cursor,
        payload: {},
      });
    };
    const proposal = await prepare();
    expect(proposal.state).toBe('question');
    readGate = deferred();
    await change('1');
    await readEntered.promise;
    const loading = caller.state();
    expect(loading.selection).toMatchObject({
      permissionUnavailable: true,
      viewLoading: true,
      viewSelection: identity!.viewSelection,
    });
    expect(loading.backgroundUnavailable).toBe(false);
    expect(registration.selectedScope!()).toBeUndefined();
    expect(grantScope()).toEqual(identity);
    expect((await commit(proposal.requestId)).state).toBe('committed');
    const refreshed = deferred();
    publication = () => {
      const { selection, executionObservation } = caller.state();
      if (
        selection?.storeId === identity!.storeId &&
        selection.session.id === identity!.sessionId &&
        selection.viewSelection === identity!.viewSelection &&
        !selection.viewLoading &&
        !selection.permissionUnavailable &&
        executionObservation?.phase === 'fresh' &&
        executionObservation.observedCursor === '1'
      )
        refreshed.resolve();
    };
    readGate.resolve();
    await refreshed.promise;
    readGate = undefined;
    expect(grantScope()).toEqual(identity);
    expect(registration.selectedScope!()).toEqual(identity);
    expect(
      (
        (await host.request({ op: 'inspectGrant', requestId: proposal.requestId })) as {
          state: string;
        }
      ).state,
    ).toBe('committed');
    await host.request({ op: 'cancelGrant', requestId: proposal.requestId });

    const stale = await prepare();
    await caller.invoke({ method: 'select', generation, sessionId: 'b', activationId: 2 });
    await caller.invoke({ method: 'select', generation, sessionId: 'a', activationId: 3 });
    expect(grantScope()?.viewSelection).not.toBe(identity!.viewSelection);
    expect((await commit(stale.requestId)).state).toBe('expired');

    // A completed failed read is permission loss, not the permitted loading projection.
    readGate = deferred();
    readEntered = deferred();
    const failed = deferred();
    publication = () => {
      const view = caller.state().selection;
      if (view?.permissionUnavailable && !view.viewLoading) failed.resolve();
    };
    await change('2');
    await readEntered.promise;
    readGate.reject(Error('fixture_permission_read_failed'));
    await failed.promise;
    readGate = undefined;
    expect(grantScope()).toBeUndefined();
    expect(registration.selectedScope!()).toBeUndefined();
    // NativeCaller owns selection/permission predicates. Main must use that
    // narrow projection without assembling unrelated durable UI submissions.
    expect(fullStateReads).toBe(0);
  } finally {
    readGate?.resolve();
    unconfigure();
    removePage();
    await caller.close();
    data.close();
    await f.close();
  }
});

test('Main registers its page host before renderer attachment starts the private Service channel', async () => {
  const f = await mainFixture('none', false, false, true);
  try {
    await f.rendererEntered;
    expect(f.services).toHaveLength(0);
    expect(f.browserRegistrations).toHaveLength(1);
    const host = f.browserRegistrations[0]!.automation;
    expect(host).toBeDefined();
    await f.open();
    expect(f.services).toHaveLength(1);
    expect(f.browserStartups[0]?.startupTimeoutMs).toBe(30000);
    expect(typeof f.browserStartups[0]?.onStartupTiming).toBe('function');
    expect(f.browserRegistrations[0]!.automation).toBe(host);
    expect(f.browserStartups[0]?.desktopBrowser?.endpoint).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/kite-page$/,
    );
    expect(f.browserStartups[0]?.desktopBrowser?.token.length).toBeGreaterThan(0);
  } finally {
    await f.close();
  }
});

for (const barrier of ['launch', 'profile'] as const) {
  test(`Main reload fences an opening caller held at ${barrier} before creating its scheduler`, async () => {
    const f = await mainFixture(barrier);
    try {
      const opening = f.open().then(
        () => null,
        (error: unknown) => error,
      );
      await f.entered;
      const reload = f.reload(replacement);
      f.release();
      expect(await opening).toMatchObject({ message: 'native_draining' });
      await reload;
      expect(f.services).toHaveLength(2);
      expect(f.services[0]!.closed).toBe(true);
      expect(f.runners).toHaveLength(1);
      expect(f.resources.map((resource) => resource.service)).toEqual([2]);
      expect(f.posts.filter((post) => post.service === 1)).toEqual([]);
      await f.runners[0]!.tick();
      expect(f.posts.some((post) => post.service === 2 && post.kind === 'start')).toBe(true);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
      expect(f.errors).toEqual([]);
    } finally {
      await f.close();
    }
  }, 15000);
}

test('Main leaves the original caller and scheduler open until Service atomically accepts idle shutdown', async () => {
  const f = await mainFixture('none');
  try {
    await f.open();
    const original = f.services[0]!;
    original.busy = true;
    expect(await f.reload(replacement)).toBe(false);
    expect(original.idleShutdownAttempts).toBe(0);
    original.busy = false;
    original.busyOnShutdown = true;
    expect(await f.reload(replacement)).toBe(false);
    expect(original.idleShutdownAttempts).toBe(1);
    expect(original.closed).toBe(false);
    expect(f.resources[0]!.closed).toBe(false);
    expect(f.services).toHaveLength(1);
    original.busyOnShutdown = false;
    await f.reload(replacement);
    expect(original.idleShutdownAttempts).toBe(2);
    expect(original.closed).toBe(true);
    expect(f.services).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('Main reload lets an original scheduled claim finish creation and start before sealing Service', async () => {
  const f = await mainFixture('creation');
  try {
    await f.open();
    await f.entered;
    const original = f.runners[0]!;
    expect(await f.reload(replacement)).toBe(false);
    expect(f.services[0]!.idleShutdownAttempts).toBe(0);
    expect(f.services[0]!.closed).toBe(false);
    expect(f.resources[0]!.closed).toBe(false);
    f.release();
    await original.tick();
    await f.reload(replacement);
    await f.runners[1]!.tick();
    expect(f.posts.filter((post) => post.service === 1).map((post) => post.kind)).toEqual([
      'create',
      'start',
    ]);
    expect(f.resources[0]!.closed).toBe(true);
    expect(f.services[0]!.closed).toBe(true);
    expect(f.trace.indexOf('1:creation:created')).toBeLessThan(f.trace.indexOf('1:database:close'));
    expect(f.trace.indexOf('1:database:close')).toBeLessThan(f.trace.indexOf('1:service:close'));
    expect(f.clocks.get(f.services[0]!.client)!.timers.size).toBe(0);
    const before = f.posts.length;
    await original.tick();
    expect(f.posts).toHaveLength(before);
    expect(f.posts.some((post) => post.afterClose)).toBe(false);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
}, 15000);

test('Main adopts an already sealed Service immediately after an acknowledgement loss', async () => {
  const f = await mainFixture('none');
  try {
    await f.open();
    const original = f.services[0]!;
    original.shutdownUnknown = true;
    original.sealedBeforeAck = true;
    await f.reload(replacement);
    expect(original.idleShutdownAttempts).toBe(1);
    expect(original.closed).toBe(true);
    expect(f.services).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('Main defers while the shutdown outcome is unknown and adopts the original sealed Service on retry', async () => {
  const f = await mainFixture('none');
  try {
    await f.open();
    const original = f.services[0]!;
    original.shutdownUnknown = true;
    original.statusUnavailableAfterShutdown = true;
    expect(await f.reload(replacement)).toBe(false);
    expect(await f.reload(replacement)).toBe(false);
    expect(original.idleShutdownAttempts).toBe(1);
    expect(original.closed).toBe(false);
    expect(f.services).toHaveLength(1);
    original.sealed = true;
    original.statusUnavailableAfterShutdown = false;
    await f.reload(replacement);
    expect(original.idleShutdownAttempts).toBe(1);
    expect(original.closed).toBe(true);
    expect(f.services).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('Main resumes scheduled claims when a deferred shutdown check confirms open admission', async () => {
  const f = await mainFixture('none');
  try {
    await f.open();
    const original = f.services[0]!;
    const runner = f.runners[0]!;
    original.shutdownUnknown = true;
    original.statusUnavailableAfterShutdown = true;
    expect(await f.reload(replacement)).toBe(false);
    await expect(runner.runNow('scheduled')).rejects.toThrow('service_draining');
    original.statusUnavailableAfterShutdown = false;
    expect(await f.reload(replacement)).toBe(false);
    // The fixture already has a scheduled run. Admission reaches the normal
    // duplicate-claim check once the reload releases its pause.
    await expect(runner.runNow('scheduled')).rejects.toThrow('scheduled_task_not_started');
    expect(original.idleShutdownAttempts).toBe(1);
    expect(original.closed).toBe(false);
  } finally {
    await f.close();
  }
});

test('Main failed replacement renderer load releases only its settled reload latch for a later exact reload', async () => {
  const f = await mainFixture('none', false, false, true, 1, false, 2);
  let pending: Promise<unknown> | undefined;
  try {
    await f.open();
    pending = f.reload(replacement).catch((error: unknown) => error);
    await f.rendererHeld;
    expect(f.services).toHaveLength(2);
    expect(f.services[0]!.closed).toBe(true);
    expect(f.services[1]!.closed).toBe(false);
    f.rejectRendererLoad();
    expect(await pending).toMatchObject({ message: 'fixture_renderer_load_failed' });
    await f.reload(replacement);
    expect(f.services).toHaveLength(3);
    expect(f.services[1]!.closed).toBe(true);
    expect(f.services[2]!.closed).toBe(false);
    expect(f.trace.indexOf('2:service:close')).toBeLessThan(f.trace.indexOf('3:service:launch'));
    expect(f.exitCodes).toEqual([]);
    expect(f.errors).toEqual([]);
  } finally {
    await pending;
    await f.close();
  }
}, 15000);

test('Main settled reload failure retains the original cleanup unknown and cannot launch a replacement', async () => {
  const f = await mainFixture('none', false, true);
  try {
    await f.open();
    await expect(f.reload(replacement)).rejects.toThrow('fixture_service_close_failed');
    await expect(f.reload(replacement)).rejects.toThrow('fixture_service_close_failed');
    await expect(f.open()).rejects.toThrow('native_draining');
    expect(f.services).toHaveLength(1);
    expect(f.services[0]!.closed).toBe(false);
    expect(f.trace.filter((value) => value === '1:service:closing')).toHaveLength(1);
    expect(f.trace).not.toContain('1:service:close');
    process.emit('SIGTERM');
    expect(await f.exited).toBe(1);
    await expect(f.reload(replacement)).rejects.toThrow('native_draining');
    expect(f.services).toHaveLength(1);
  } finally {
    await f.close(1);
  }
}, 15000);

test('Main SIGTERM during failed replacement presentation still waits for the exact live Service and cannot revive reload', async () => {
  const f = await mainFixture('none', false, false, true, 1, false, 2),
    closing = deferred(),
    release = deferred();
  let pending: Promise<unknown> | undefined;
  try {
    await f.open();
    pending = f.reload(replacement).catch((error: unknown) => error);
    await f.rendererHeld;
    f.beforeServiceClose(async () => {
      closing.resolve();
      await release.promise;
    });
    process.emit('SIGTERM');
    await Promise.resolve();
    expect(f.exitCodes).toEqual([]);
    expect(f.services[1]!.closed).toBe(false);
    f.rejectRendererLoad();
    expect(await pending).toMatchObject({ message: 'fixture_renderer_load_failed' });
    await closing.promise;
    expect(f.exitCodes).toEqual([]);
    expect(f.services[1]!.closed).toBe(false);
    await expect(f.reload(replacement)).rejects.toThrow('native_draining');
    expect(f.services).toHaveLength(2);
    release.resolve();
    expect(await f.exited).toBe(0);
    expect(f.services[1]!.closed).toBe(true);
    expect(f.trace.filter((value) => value === '2:service:closing')).toHaveLength(1);
  } finally {
    release.resolve();
    f.rejectRendererLoad();
    await pending;
    await f.close();
  }
}, 15000);

for (const reason of ['end', 'error', 'close', 'SIGINT', 'SIGTERM'] as const) {
  test(`Main ${reason} waits for one original Service close before process exit`, async () => {
    const f = await mainFixture('none', true);
    const exitCode = reason === 'error' ? 1 : 0;
    try {
      await f.open();
      if (reason === 'end') f.parent.end();
      else if (reason === 'error') f.connection.destroy(Error('fixture_control_reset'));
      else if (reason === 'close') f.connection.emit('close', false);
      else process.emit(reason);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const first = await Promise.race([
        f.serviceClosing.then(() => 'closing'),
        f.exited.then(() => 'exited'),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), 1000);
        }),
      ]).finally(() => clearTimeout(timer));
      expect(first).toBe('closing');
      expect(f.services[0]!.closed).toBe(false);
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      // A second signal and a late stream close share the exact original drain.
      process.emit('SIGINT');
      f.connection.destroy();
      await Promise.resolve();
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      f.releaseServiceClose();
      expect(await f.exited).toBe(exitCode);
      expect(f.services[0]!.closed).toBe(true);
      expect(f.resources.every((resource) => resource.closed)).toBe(true);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
    } finally {
      await f.close(exitCode);
    }
  }, 15000);
}

for (const reason of ['SIGINT', 'end'] as const) {
  test(`Main explicit quit and ${reason} share one immediate background drain`, async () => {
    const f = await mainFixture('none', true);
    const inspection = f.holdWorkInspection();
    try {
      await f.open();
      await f.runners[0]!.tick();
      const posts = f.posts.length;
      f.quit();
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
      if (reason === 'end') f.parent.end();
      else process.emit('SIGINT');
      await f.serviceClosing;
      inspection.resolve(true);
      await Promise.resolve();
      expect(f.lifecyclePhases).not.toContain('active');
      await expect(f.open()).rejects.toThrow('native_draining');
      expect(f.posts).toHaveLength(posts);
      expect(f.exitCodes).toEqual([]);
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      f.releaseServiceClose();
      expect(await f.exited).toBe(0);
      expect(f.exitCodes).toEqual([0]);
      expect(f.clocks.get(f.services[0]!.client)!.timers.size).toBe(0);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
    } finally {
      inspection.resolve(true);
      await f.close();
    }
  }, 15000);
}

test('explicit quit synchronously retires a previous workspace confirmation without activity inspection', async () => {
  const f = await mainFixture('none', true);
  try {
    await f.open();
    f.readyToShow();
    const workspace = f.confirmWorkspaceRemoval('Workspace');
    f.quit();
    expect(f.windowVisible()).toBe(false);
    f.confirmPendingWorkspace();
    expect(await workspace).toBe(false);
    expect(f.trace).not.toContain('work:inspect');
    expect(f.dialogs).toEqual([]);
    expect(f.lifecyclePhases).toEqual(['quitting']);
    await f.serviceClosing;
    expect(f.services[0]!.closed).toBe(false);
    f.releaseServiceClose();
    expect(await f.exited).toBe(0);
  } finally {
    await f.close();
  }
}, 15000);

for (const rejectServiceClose of [false, true]) {
  test(`Main explicit quit immediately hides the window and ${rejectServiceClose ? 'exits nonzero on failed cleanup' : 'waits for actual cleanup in the background'} without prompting`, async () => {
    const f = await mainFixture('none', true, rejectServiceClose);
    const exitCode = rejectServiceClose ? 1 : 0;
    try {
      await f.open();
      f.readyToShow();
      await f.runners[0]!.tick();
      expect(f.windowVisible()).toBe(true);
      f.quit();
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
      await f.serviceClosing;
      expect(f.windowCount()).toBe(1);
      expect(f.trace).not.toContain('window:destroy');
      f.quit();
      f.activate();
      f.readyToShow();
      expect(f.windowVisible()).toBe(false);
      expect(f.exitCodes).toEqual([]);
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      f.releaseServiceClose();
      expect(await f.exited).toBe(exitCode);
      expect(f.exitCodes).toEqual([exitCode]);
      if (!rejectServiceClose)
        expect(f.trace.indexOf('1:service:close')).toBeLessThan(f.trace.indexOf('window:destroy'));
      expect(f.dialogs).toEqual([]);
    } finally {
      await f.close(exitCode);
    }
  }, 15000);
}

for (const completion of ['resolve', 'reject'] as const)
  test(`Main forces a stalled exit at its deadline and ignores late cleanup ${completion}`, async () => {
    const f = await mainFixture('none', true, completion === 'reject');
    const timers = spyOn(globalThis, 'setTimeout');
    try {
      await f.open();
      f.readyToShow();
      const before = timers.mock.calls.length;
      f.quit();
      expect(f.windowVisible()).toBe(false);
      await f.serviceClosing;
      const deadlines = timers.mock.calls.slice(before).filter((call) => call[1] === 4000);
      expect(deadlines).toHaveLength(1);
      expect(f.exitCodes).toEqual([]);
      f.quit();
      expect(timers.mock.calls.slice(before).filter((call) => call[1] === 4000)).toHaveLength(1);
      (deadlines[0]![0] as () => void)();
      expect(await f.exited).toBe(1);
      f.releaseServiceClose();
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      f.activate();
      f.readyToShow();
      expect(f.exitCodes).toEqual([1]);
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
    } finally {
      timers.mockRestore();
      f.releaseServiceClose();
      await f.close(1);
    }
  }, 15000);

for (const failure of [
  'dialog',
  'window',
  ...(process.platform === 'darwin' ? ['app', 'dock'] : []),
  ...(process.platform === 'win32' ? ['tray'] : []),
])
  test(`a ${failure} retirement exception still retires other presentation and exits`, async () => {
    const f = await mainFixture('none');
    try {
      await f.open();
      f.readyToShow();
      f.failPresentation(failure);
      f.quit();
      expect(f.windowVisible()).toBe(false);
      expect(await f.exited).toBe(1);
      expect(f.exitCodes).toEqual([1]);
      expect(f.trace).toContain('dialog:dismiss');
      expect(f.trace).toContain('window:hide');
      if (process.platform === 'darwin') {
        expect(f.appHides()).toBe(1);
        expect(f.dockHides()).toBe(1);
      }
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
    } finally {
      await f.close(1);
    }
  }, 15000);

test.skipIf(process.platform !== 'win32')(
  'Windows tray and repeated launch restore the original window and idle exit drains its Service',
  async () => {
    const f = await mainFixture('none', true);
    try {
      await f.open();
      expect(f.appUserModelIds).toEqual(['dev.kite-code.native']);
      expect(f.instanceLocks()).toBe(1);
      expect(f.trays).toHaveLength(1);
      const tray = f.trays[0]!;
      expect(tray.icon.endsWith('app-icon.ico')).toBe(true);
      expect(tray.tooltip).toBe('Kite');
      f.secondInstance();
      f.secondInstance();
      expect(f.windowVisible()).toBe(false);
      f.readyToShow();
      expect(f.windowVisible()).toBe(true);
      expect(f.trace.filter((event) => event === 'window:focus')).toHaveLength(1);
      f.closeWindow();
      expect(f.windowVisible()).toBe(false);
      expect(tray.destroyed).toBe(false);
      tray.emit('double-click');
      expect(f.windowVisible()).toBe(true);
      expect(f.trace.at(-1)).toBe('window:focus');
      f.closeWindow();
      f.secondInstance();
      expect(f.windowVisible()).toBe(true);
      expect(f.trace.at(-1)).toBe('window:focus');
      f.minimizeWindow();
      f.secondInstance();
      expect(f.windowMinimized()).toBe(false);
      expect(f.windowCount()).toBe(1);
      expect(f.services).toHaveLength(1);
      f.trayQuit();
      await f.serviceClosing;
      expect(f.dialogs).toEqual([]);
      expect(tray.destroyed).toBe(true);
      expect(f.windowCount()).toBe(1);
      expect(f.windowVisible()).toBe(false);
      const presentation = [...f.trace];
      tray.emit('double-click');
      f.secondInstance();
      expect(f.trace).toEqual(presentation);
      f.releaseServiceClose();
      expect(await f.exited).toBe(0);
      expect(f.services[0]!.closed).toBe(true);
    } finally {
      await f.close();
    }
  },
  15000,
);

test.skipIf(process.platform !== 'win32')(
  'Windows tray explicit exit immediately removes the tray without checking activity',
  async () => {
    const f = await mainFixture('none', true);
    try {
      await f.open();
      const tray = f.trays[0]!;
      f.trayQuit();
      expect(tray.destroyed).toBe(true);
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
      f.trayQuit();
      await f.serviceClosing;
      expect(f.services[0]!.closed).toBe(false);
      f.releaseServiceClose();
      expect(await f.exited).toBe(0);
      expect(f.services[0]!.closed).toBe(true);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('Main idle quit needs no confirmation', async () => {
  const f = await mainFixture('none');
  try {
    await f.open();
    await f.runners[0]!.tick();
    f.quit();
    expect(await f.exited).toBe(0);
    expect(f.dialogs).toEqual([]);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
}, 15000);

test('Main explicit quit without a surviving window still drains once without a dialog', async () => {
  const f = await mainFixture('none', true);
  try {
    await f.open();
    f.destroyWindow();
    f.quit();
    await f.serviceClosing;
    expect(f.dialogs).toEqual([]);
    expect(f.trace).not.toContain('work:inspect');
    f.releaseServiceClose();
    expect(await f.exited).toBe(0);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 15000);

for (const blocked of ['opening', 'reload'] as const) {
  test(`Main explicit quit hides the window while held ${blocked} cleans up in background`, async () => {
    const f = await mainFixture(blocked === 'opening' ? 'launch' : 'none', blocked === 'reload');
    let pending: Promise<unknown> | undefined;
    const timers = spyOn(globalThis, 'setTimeout');
    try {
      if (blocked === 'opening') {
        pending = f.open().catch((error: unknown) => error);
        await f.entered;
      } else {
        await f.open();
        await f.runners[0]!.tick();
        pending = f.reload(replacement).catch((error: unknown) => error);
        await f.serviceClosing;
      }
      f.quit();
      expect(f.windowCount()).toBe(1);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(f.windowCount()).toBe(1);
      expect(f.trace.filter((item) => item === 'window:destroy')).toHaveLength(0);
      expect(f.windowVisible()).toBe(false);
      if (process.platform === 'darwin') {
        expect(f.appHides()).toBe(1);
        expect(f.dockHides()).toBe(1);
      }
      expect(f.exitCodes).toEqual([]);
      expect(timers.mock.calls.filter((call) => call[1] === 4000)).toHaveLength(1);
      const presentation = f.trace.filter((item) => item.startsWith('window:'));
      f.quit();
      f.activate();
      f.readyToShow();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(f.trace.filter((item) => item.startsWith('window:'))).toEqual(presentation);
      expect(f.windowCount()).toBe(1);
      expect(f.exitCodes).toEqual([]);
      expect(f.dialogs).toEqual([]);
      expect(f.errors).toEqual([]);
      if (blocked === 'reload')
        expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      else expect(f.trace).not.toContain('1:service:closing');
      f.release();
      f.releaseServiceClose();
      await pending;
      expect(await f.exited).toBe(0);
      expect(f.exitCodes).toEqual([0]);
      expect(f.services[0]!.closed).toBe(true);
      expect(f.windowCount()).toBe(0);
      expect(f.dialogs).toEqual([]);
    } finally {
      timers.mockRestore();
      f.release();
      f.releaseServiceClose();
      await pending;
      await f.close();
    }
  }, 15000);
}

test('Main late renderer startup rejection cannot add a dialog or duplicate background cleanup', async () => {
  const f = await mainFixture('none', true, false, true);
  const timers = spyOn(globalThis, 'setTimeout');
  try {
    await f.rendererEntered;
    await f.open();
    await f.runners[0]!.tick();
    f.quit();
    await f.serviceClosing;
    const drainDeadlines = () => timers.mock.calls.filter((call) => call[1] === 4000);
    expect(drainDeadlines()).toHaveLength(1);
    f.rejectRendererLoad();
    // Flush the original app.whenReady/loadURL rejection and its catch while
    // the already-authorized Service drain remains pending.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    f.quit();
    expect(f.dialogs).toEqual([]);
    expect(f.errors).toEqual([]);
    expect(f.exitCodes).toEqual([]);
    expect(drainDeadlines()).toHaveLength(1);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
    f.releaseServiceClose();
    expect(await f.exited).toBe(0);
    expect(f.exitCodes).toEqual([0]);
    expect(f.dialogs).toEqual([]);
    expect(f.errors).toEqual([]);
    expect(drainDeadlines()).toHaveLength(1);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
  } finally {
    timers.mockRestore();
    await f.close();
  }
}, 15000);

for (const openingKind of ['initial', 'replacement'] as const) {
  for (const barrier of ['launch', 'profile'] as const) {
    test(`Main explicit quit retires ${openingKind} caller held at ${barrier} without reopening`, async () => {
      const serviceId = openingKind === 'initial' ? 1 : 2;
      const f = await mainFixture(barrier, false, false, false, serviceId);
      let pending: Promise<unknown> | undefined;
      try {
        if (openingKind === 'replacement') {
          await f.open();
          await f.runners[0]!.tick();
        }
        const operation = openingKind === 'initial' ? f.open() : f.reload(replacement);
        pending = operation.catch((error: unknown) => error);
        await f.entered;
        f.quit();
        expect(f.windowVisible()).toBe(false);
        expect(f.exitCodes).toEqual([]);
        expect(f.dialogs).toEqual([]);
        f.activate();
        f.readyToShow();
        expect(f.windowVisible()).toBe(false);
        f.release();
        expect(await pending).toBeInstanceOf(Error);
        expect(await f.exited).toBe(0);
        expect(f.services).toHaveLength(serviceId);
        expect(f.services[serviceId - 1]!.closed).toBe(true);
        expect(f.runners).toHaveLength(serviceId - 1);
        expect(f.posts.some((post) => post.service === serviceId)).toBe(false);
        expect(f.posts.some((post) => post.afterClose)).toBe(false);
        expect(f.exitCodes).toEqual([0]);
      } finally {
        f.release();
        await pending;
        await f.close();
      }
    }, 15000);
  }
}

test('Main late app readiness cannot create a client window after committed quit', async () => {
  const f = await mainFixture('none', false, false, false, 1, true);
  try {
    expect(f.windowCount()).toBe(0);
    f.quit();
    expect(await f.exited).toBe(0);
    f.releaseAppReady();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    f.activate();
    f.readyToShow();
    expect(f.windowCount()).toBe(0);
    expect(f.trace.filter((item) => item.startsWith('window:'))).toEqual([]);
    expect(f.services).toEqual([]);
    expect(f.dialogs).toEqual([]);
    expect(f.exitCodes).toEqual([0]);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
}, 15000);

for (const mode of ['agent', 'human', 'destroyed'] as const) {
  test(`Main shutdown retains the exact ${mode} page lease until real Desktop transport release`, async () => {
    const f = await mainFixture('none', false);
    let transport: NativeBrowserTransport | undefined;
    let removePage: (() => void) | undefined;
    let closeResult: { confirmed: boolean } | undefined;
    const expectedExit = mode === 'destroyed' ? 1 : 0;
    try {
      await f.open();
      const host = f.browserRegistrations[0]!.automation!;
      let attached = false;
      removePage = host.add({
        id: 'page',
        scope: { storeId: 'store', sessionId: 'a' },
        alive: () => f.windowCount() !== 0,
        attach() {
          attached = true;
        },
        detach() {
          attached = false;
          return true;
        },
        send: async () => ({}),
        typingCursor: async () => null,
        onEvent: () => () => {},
        decorate() {},
        changed() {},
        capture: async () => ({}),
        captureMeta: () => null,
      });
      host.arm('page', { storeId: 'store', sessionId: 'a' });
      transport = await f.browserTransport();
      await transport.ready;
      await transport.request({ action: 'launch' }, new AbortController().signal);
      expect(host.state('page')?.phase).toBe('agent');
      expect(attached).toBe(true);
      if (mode !== 'agent') {
        await transport.handoff!(new AbortController().signal);
        expect(host.state('page')?.phase).toBe('human');
        expect(host.retained('page')).toBe(true);
        expect(attached).toBe(false);
      }
      f.beforeServiceClose(async () => {
        expect(f.windowVisible()).toBe(false);
        closeResult = await transport!.close();
        f.trace.push(`browser:release:${closeResult.confirmed}`);
        if (!closeResult.confirmed) throw Error('fixture_original_page_cleanup_unknown');
        expect(host.retained('page')).toBe(false);
        await transport!.dispose();
      });
      f.quit();
      if (mode === 'destroyed') f.destroyWindow();
      expect(await f.exited).toBe(expectedExit);
      expect(closeResult).toEqual({ confirmed: mode !== 'destroyed' });
      if (mode !== 'destroyed') {
        expect(f.trace.indexOf('browser:release:true')).toBeLessThan(
          f.trace.indexOf('window:destroy'),
        );
        expect(f.windowCount()).toBe(0);
        expect(f.services[0]!.closed).toBe(true);
      } else {
        expect(f.trace).not.toContain('browser:release:true');
        expect(f.services[0]!.closed).toBe(false);
      }
    } finally {
      await transport?.close();
      removePage?.();
      await f.close(expectedExit);
    }
  }, 15000);
}

for (const saved of [true, false]) {
  test(`Main waits for the exact draft save before quit and ${saved ? 'closes after success' : 'cancels quit on failure without retiring the window'}`, async () => {
    const f = await mainFixture('none');
    try {
      await f.open();
      f.readyToShow();
      f.flushReady();
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(f.windowVisible()).toBe(true);
      expect(f.lifecyclePhases).toEqual([]);
      expect(f.services[0]!.closed).toBe(false);
      expect(f.flushRequests).toHaveLength(1);
      f.quit();
      f.flushReply('stale', true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(f.services[0]!.closed).toBe(false);
      f.flushReply(f.flushRequests[0], saved);
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (saved) {
        expect(await f.exited).toBe(0);
        expect(f.lifecyclePhases).toEqual(['quitting']);
        expect(f.errors).toEqual([]);
      } else {
        expect(f.windowVisible()).toBe(true);
        expect(f.services[0]!.closed).toBe(false);
        expect(f.lifecyclePhases).toEqual([]);
        expect(f.exitCodes).toEqual([]);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
        expect(f.flushRequests.at(-1)).toBeNull();
        f.quit();
        await new Promise((resolve) => setTimeout(resolve, 0));
        f.flushReply(f.flushRequests.at(-1), true);
        expect(await f.exited).toBe(0);
      }
    } finally {
      await f.close();
    }
  }, 15000);
}

test('actual Main and preload allow a slow draft save beyond one second before retiring the window', async () => {
  const f = await mainFixture('none');
  const saving = deferred();
  const states: boolean[] = [];
  let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
  try {
    await f.open();
    f.readyToShow();
    preload = await f.installDraftPreload(
      () => {
        expect(states).toEqual([true]);
        return saving.promise;
      },
      (active) => states.push(active),
    );
    f.quit();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(preload.root.inert).toBe(true);
    expect(states).toEqual([true]);
    expect(f.windowVisible()).toBe(true);
    expect(f.lifecyclePhases).toEqual([]);
    expect(f.errors).toEqual([]);
    saving.resolve();
    expect(await f.exited).toBe(0);
    expect(f.lifecyclePhases).toEqual(['quitting']);
    expect(states).toEqual([true]);
  } finally {
    preload?.stop();
    if (preload) expect(states).toEqual([true, false]);
    await f.close();
  }
}, 15000);

for (const lateOriginal of [false, true]) {
  test(`actual Main and preload retire a timed-out save attempt and retry safely with ${lateOriginal ? 'late old success then a failed newer save' : 'an original save that never settles'}`, async () => {
    const f = await mainFixture('none');
    const old = deferred();
    const retry = deferred();
    let calls = 0;
    const states: boolean[] = [];
    let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
    try {
      await f.open();
      f.readyToShow();
      preload = await f.installDraftPreload(
        () => {
          calls++;
          return calls === 1
            ? old.promise
            : calls === 2 && lateOriginal
              ? retry.promise
              : Promise.resolve();
        },
        (active) => states.push(active),
      );
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 5150));
      expect(calls).toBe(1);
      expect(states).toEqual([true, false]);
      expect(preload.root.inert).toBe(false);
      expect(f.windowVisible()).toBe(true);
      expect(f.services[0]!.closed).toBe(false);
      expect(f.lifecyclePhases).toEqual([]);
      expect(f.errors.splice(0)).toEqual([
        ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
      ]);
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toBe(2);
      expect(states).toEqual([true, false, true]);
      if (lateOriginal) {
        old.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(f.exitCodes).toEqual([]);
        expect(states).toEqual([true, false, true]);
        expect(preload.root.inert).toBe(true);
        expect(f.lifecyclePhases).toEqual([]);
        retry.reject(Error('draft_revision_conflict'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(preload.root.inert).toBe(false);
        expect(states).toEqual([true, false, true, false]);
        expect(f.windowVisible()).toBe(true);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
        f.quit();
      }
      expect(await f.exited).toBe(0);
      expect(calls).toBe(lateOriginal ? 3 : 2);
      expect(states).toEqual(lateOriginal ? [true, false, true, false, true] : [true, false, true]);
      expect(f.lifecyclePhases).toEqual(['quitting']);
    } finally {
      preload?.stop();
      if (preload)
        expect(states).toEqual(
          lateOriginal ? [true, false, true, false, true, false] : [true, false, true, false],
        );
      await f.close();
    }
  }, 15000);
}

for (const succeeds of [true, false]) {
  test(`actual Main and preload admit bounded attachment preparation while saving but never business requests; ${succeeds ? 'success closes all admission' : 'failure preserves the original editable window'}`, async () => {
    const f = await mainFixture('none');
    const saving = deferred();
    let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
    const staging = [
      'input.images.begin',
      'input.images.append',
      'input.images.finish',
      'input.images.release',
      'input.files.begin',
      'input.files.append',
      'input.files.finish',
      'input.files.release',
    ] as const;
    const persistence = [
      'draft.read',
      'draft.write',
      'input.attachments.read',
      'input.attachments.write',
      'input.attachments.move',
    ] as const;
    const business = [
      'submit',
      'conversation.send',
      'select',
      'input.files.fromOutput',
      'input.attachments.preview',
      'permission.mode',
      'permission.trust',
      'caller.submit',
      'attach',
    ] as const;
    try {
      await f.open();
      f.readyToShow();
      const postsBefore = [...f.posts];
      preload = await f.installDraftPreload(() => saving.promise);
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(preload.root.inert).toBe(true);
      expect(f.windowVisible()).toBe(true);
      expect(f.services[0]!.closed).toBe(false);
      for (const method of [...staging, ...persistence])
        expect(() => f.requestGate(method)).not.toThrow();
      for (const method of business) expect(() => f.requestGate(method)).toThrow('native_draining');
      expect(f.posts).toEqual(postsBefore);
      if (succeeds) {
        saving.resolve();
        expect(await f.exited).toBe(0);
        for (const method of [...staging, ...persistence, ...business])
          expect(() => f.requestGate(method)).toThrow('native_draining');
      } else {
        saving.reject(Error('attachment_draft_unavailable'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(preload.root.inert).toBe(false);
        expect(f.windowVisible()).toBe(true);
        expect(f.services[0]!.closed).toBe(false);
        expect(f.lifecyclePhases).toEqual([]);
        expect(f.exitCodes).toEqual([]);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
        for (const method of [...staging, ...persistence, ...business])
          expect(() => f.requestGate(method)).not.toThrow();
      }
    } finally {
      preload?.stop();
      await f.close();
    }
  }, 15000);
}

for (const saved of [true, false]) {
  test(`actual Main and preload isolate a throwing presentation observer from ${saved ? 'saving and success ACK' : 'failure ACK and cancellation release'}`, async () => {
    const f = await mainFixture('none');
    const saving = deferred();
    const states: boolean[] = [];
    let calls = 0;
    let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
    try {
      await f.open();
      f.readyToShow();
      preload = await f.installDraftPreload(
        () => {
          calls++;
          return saving.promise;
        },
        (active) => {
          states.push(active);
          throw Error('presentation_observer_failed');
        },
      );
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toBe(1);
      expect(states).toEqual([true]);
      expect(preload.root.inert).toBe(true);
      if (saved) {
        saving.resolve();
        expect(await f.exited).toBe(0);
        expect(states).toEqual([true]);
      } else {
        saving.reject(Error('draft_save_failed'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(states).toEqual([true, false]);
        expect(preload.root.inert).toBe(false);
        expect(f.windowVisible()).toBe(true);
        expect(f.exitCodes).toEqual([]);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
      }
      expect(() => preload!.stop()).not.toThrow();
      expect(states).toEqual(saved ? [true, false] : [true, false, false]);
      preload = undefined;
    } finally {
      preload?.stop();
      await f.close();
    }
  }, 15000);
}
