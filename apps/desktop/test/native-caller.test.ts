import { expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  rmdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentClient } from '@kite-ai/client';
import { ClientError } from '@kite-ai/client';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { NativeCaller } from '../electron/native-caller';
import { registerNativeIpc } from '../electron/native-ipc';
import { type NativeEvent, type NativeState, nativeChannel } from '../src/native-bridge';
import { nativePreviewLayoutChannel } from '../src/native-preview-layout-bridge';
import { backgroundItem } from './background-item.fixture';
import { authority, client, waitForCallerState } from './native-caller/fixture';
import { registerJournalTests } from './native-caller/journal.cases';
import { registerObservationTests } from './native-caller/observation.cases';
import { registerSelectionTests } from './native-caller/selection.cases';
import { registerSubmissionTests } from './native-caller/submission.cases';
import { sessionChange } from './native-change.fixture';
import { memoryPrivateData } from './private-data.fixture';

registerSelectionTests();
registerJournalTests();
registerObservationTests();
registerSubmissionTests();

test('a stalled MCP prewarm never blocks selection, is shared within a workspace and is released on switch', async () => {
  const connection = client();
  const caller = new NativeCaller(connection, () => {});
  const read = connection.getView.bind(connection);
  connection.getView = async (id) => {
    const view = await read(id);
    return id === 'remote' ? { ...view, session: { ...view.session, workspaceId: 'other' } } : view;
  };
  const calls: { workspaceId: string; signal: AbortSignal }[] = [];
  const pending = Promise.withResolvers<void>();
  connection.getPluginReadiness = async (workspaceId, storeId, options) => {
    if (!options?.warmOnly || options.refreshServerId || !options.signal)
      throw Error('unexpected_read');
    calls.push({ workspaceId, signal: options.signal });
    await pending.promise;
    return { workspaceId, storeId, readyServerIds: [] };
  };
  try {
    await caller.invoke({
      method: 'attach',
      restoreSidebarSelection: { storeId: 'store', sessionId: 's' },
    });
    expect(calls.map((c) => c.workspaceId)).toEqual(['w']);
    await caller.invoke({ method: 'select', generation: 1, sessionId: 'second' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal.aborted).toBeFalse();
    await caller.invoke({ method: 'select', generation: 1, sessionId: 'remote' });
    expect(calls.map((c) => c.workspaceId)).toEqual(['w', 'other']);
    expect(calls[0]!.signal.aborted).toBeTrue();
    expect(calls[1]!.signal.aborted).toBeFalse();
    caller.historyEpoch++;
    await caller.activateSelectedSession('remote');
    expect(calls.map((c) => c.workspaceId)).toEqual(['w', 'other', 'other']);
    expect(calls[1]!.signal.aborted).toBeTrue();
    caller.detach();
    expect(calls[2]!.signal.aborted).toBeTrue();
  } finally {
    pending.resolve();
    await caller.close();
  }
});

test('cold attach waits for the queued same-session refresh after approval invalidation during Git preparation', async () => {
  const connection = client();
  connection.serverInfo!.capabilities.push('session_state', 'session_reconciliation');
  let activations = 0;
  connection.reconcileSessionState = (id) => {
    activations++;
    return connection.getView(id);
  };
  connection.getSessionState = (id) => connection.getView(id);
  const caller = new NativeCaller(connection, () => {});
  const ready = Promise.withResolvers<void>();
  const branch = Promise.withResolvers<void>();
  try {
    caller.prepareWorkspaceBranch = async () => {
      ready.resolve();
      await branch.promise;
    };
    const attaching = caller.invoke({
      method: 'attach',
      sidebarPaging: true,
      restoreSidebarSelection: { storeId: 'store', sessionId: 's' },
    });
    await ready.promise;
    await caller.drainRefresh();
    const signal = caller.observer!.signal;
    caller.scheduleSelectionRefresh(signal);
    caller.controller.invalidateSelection();
    caller.permissionUnavailable = true;
    caller.scheduleSelectionRefresh(signal);
    await caller.drainRefresh();
    expect(caller.controller.snapshot).toBeUndefined();
    expect(caller.refreshRequested).toBe(true);
    branch.resolve();
    const state = (await attaching) as NativeState;
    expect(state.selection?.session.id).toBe('s');
    expect(state.selection?.permissionUnavailable).toBe(false);
    expect(activations).toBe(1);
    expect(connection.writes).toBe(0);
  } finally {
    branch.resolve();
    await caller.close();
  }
});

for (const persistent of [false, true]) {
  test(`cold attach reads a retired snapshot without replaying activation (persistent failure: ${persistent})`, async () => {
    const connection = client();
    connection.serverInfo!.capabilities.push('session_state', 'session_reconciliation');
    let activations = 0,
      reads = 0;
    connection.reconcileSessionState = (id) => {
      activations++;
      return connection.getView(id);
    };
    connection.getSessionState = async (id) => {
      if (++reads === 1 || persistent) throw Error('refresh_failed');
      return connection.getView(id);
    };
    const caller = new NativeCaller(connection, () => {});
    try {
      caller.prepareWorkspaceBranch = async () => {
        // Branch preparation is independent of the selection GET.
        await Bun.sleep(0);
        caller.controller.invalidateSelection();
        caller.permissionUnavailable = true;
        caller.scheduleSelectionRefresh(caller.observer!.signal);
        await caller.drainRefresh();
      };
      const state = (await caller.invoke({
        method: 'attach',
        sidebarPaging: true,
        restoreSidebarSelection: { storeId: 'store', sessionId: 's' },
      })) as NativeState;
      expect(activations).toBe(1);
      expect(reads).toBe(2);
      expect(connection.writes).toBe(0);
      if (persistent) {
        expect(state.selection?.permissions).toBeUndefined();
        expect(caller.controller.snapshot).toBeUndefined();
      } else {
        expect(state.selection?.session.id).toBe('s');
        expect(state.selection?.permissionUnavailable).toBe(false);
      }
    } finally {
      await caller.close();
    }
  });
}

test('dedicated preview geometry channel rejects foreign frames and cannot acknowledge a missing view or start caller', async () => {
  const auth = authority();
  const handlers = new Map<string, (event: IpcMainInvokeEvent, value: unknown) => unknown>();
  let calls = 0;
  const stop = registerNativeIpc({
    ipcMain: {
      handle(channel: string, handler: (event: IpcMainInvokeEvent, value: unknown) => unknown) {
        handlers.set(channel, handler);
      },
      removeHandler(channel: string) {
        handlers.delete(channel);
      },
    } as unknown as IpcMain,
    window: () => auth.window,
    rendererUrl: auth.frame.url,
    caller: async () => {
      calls++;
      throw Error('must_not_start');
    },
  });
  try {
    const handle = handlers.get(nativePreviewLayoutChannel)!;
    const request = { previewId: 'view', generation: 1, presentationRevision: 1, bounds: null };
    expect(
      handle(
        { ...auth.event, senderFrame: { url: auth.frame.url } } as IpcMainInvokeEvent,
        request,
      ),
    ).toEqual({ ok: false, code: 'native_sender_denied' });
    expect(handle(auth.event, { ...request, path: '/private' })).toEqual({
      ok: false,
      code: 'invalid_preview_layout',
    });
    expect(handle(auth.event, request)).toEqual({ ok: false, code: 'preview_replaced' });
    expect(calls).toBe(0);
  } finally {
    stop();
  }
  expect(handlers.size).toBe(0);
});

test('parent output IPC preserves child identity, refreshes late files and rejects foreign sources and stale save dialogs', async () => {
  const port = client();
  let observe!: Parameters<AgentClient['observe']>[0];
  port.observe = async (input) => {
    observe = input;
    await new Promise<void>((resolve) =>
      input.signal!.addEventListener('abort', () => resolve(), { once: true }),
    );
  };
  const child = backgroundItem(1, true);
  let childAdmitted = true;
  port.listAllBackgroundExecutions = async () => (childAdmitted ? [structuredClone(child)] : []);
  port.listBackgroundExecutions = async () => ({ items: [structuredClone(child)] }) as never;
  const file = {
    storeId: 'store',
    sessionId: 'child',
    fileId: 'file',
    locator: { kind: 'delivery' as const, key: 'delivery/00000000000000000001/producer/file' },
    ownerRunId: 'original-child-run',
    name: 'report.txt',
    mediaType: 'text/plain',
    size: '4',
    publishedAt: '2026-11-16T00:00:00Z',
  };
  const target = {
    storeId: file.storeId,
    sessionId: file.sessionId,
    fileId: file.fileId,
    locator: file.locator,
  };
  let queries = 0;
  port.queryOutputFiles = async (input) => {
    queries++;
    return { scope: input.scope, revision: '1', items: [file], collections: [] };
  };
  port.resolveOutputFile = async () =>
    ({ summary: file, reference: { hash: 'a'.repeat(64), size: '4' } }) as never;
  const events: NativeEvent[] = [];
  const caller = new NativeCaller(port, (event) => events.push(event), memoryPrivateData());
  try {
    const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
    await caller.invoke({ method: 'select', generation, sessionId: 'root' });
    expect(
      await caller.invoke({
        method: 'outputs.sources',
        generation,
        scope: { storeId: 'store', sessionId: 'root' },
      }),
    ).toMatchObject({
      kind: 'outputs.sources',
      sources: [{ sessionId: 'child', runId: 'original-child-run', parentRunId: 'parent-run' }],
    });
    expect(
      await caller.invoke({
        method: 'outputs.query',
        generation,
        scope: { storeId: 'store', sessionId: 'child' },
        runId: 'original-child-run',
      }),
    ).toMatchObject({ page: { items: [file] } });
    expect(await caller.invoke({ method: 'outputs.info', generation, target })).toMatchObject({
      file,
    });
    const revision = caller.state().outputFilesRevision!;
    await observe.onChange?.({
      ...sessionChange('child', '1'),
      type: 'extension.record_updated',
      objectId: 'builtin.files/delivery/exact',
    });
    expect(caller.state().outputFilesRevision).toBe(revision + 1);
    await observe.onChange?.({
      ...sessionChange('foreign', '2'),
      type: 'extension.record_updated',
      objectId: 'builtin.files/delivery/exact',
    });
    expect(caller.state().outputFilesRevision).toBe(revision + 1);
    await caller.invoke({
      method: 'draft.write',
      generation,
      sessionId: 'root',
      revision: 0,
      content: 'Modify this original',
      outputFiles: [{ id: 'chip', name: file.name, target, ownerRunId: file.ownerRunId }],
    });
    expect(
      await caller.invoke({ method: 'draft.read', generation, sessionId: 'root' }),
    ).toMatchObject({ outputFiles: [{ target }] });
    await expect(
      caller.invoke({
        method: 'outputs.query',
        generation,
        scope: { storeId: 'store', sessionId: 'unrelated-root' },
      }),
    ).rejects.toThrow('output_scope_unavailable');
    expect(queries).toBe(1);
    let finishPdf!: () => void, enteredPdf!: () => void;
    const pdfReady = new Promise<void>((resolve) => {
      enteredPdf = resolve;
    });
    const pdfGate = new Promise<void>((resolve) => {
      finishPdf = resolve;
    });
    port.renderOutputPdfPage = async () => {
      enteredPdf();
      await pdfGate;
      return { page: 1, totalPages: 1, mediaType: 'image/png', data: 'old-page' };
    };
    const pdfReading = caller.invoke({ method: 'outputs.pdf.page', generation, target, page: 1 });
    await pdfReady;
    await caller.invoke({ method: 'select', generation, sessionId: 'other-root' });
    await caller.invoke({ method: 'select', generation, sessionId: 'root' });
    await caller.invoke({ method: 'outputs.info', generation, target });
    finishPdf();
    await expect(pdfReading).rejects.toThrow('output_scope_unavailable');
    let finish!: (value: string | undefined) => void, opened!: () => void;
    const ready = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const saving = caller.saveOutput(
      { generation, target },
      () => {
        opened();
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
      () => {},
    );
    await ready;
    await caller.invoke({ method: 'select', generation, sessionId: 'other-root' });
    await expect(caller.invoke({ method: 'outputs.info', generation, target })).rejects.toThrow(
      'output_source_unavailable',
    );
    await caller.invoke({ method: 'select', generation, sessionId: 'root' });
    await caller.invoke({ method: 'outputs.info', generation, target });
    finish(undefined);
    await expect(saving).rejects.toThrow('output_scope_unavailable');
    const displayRoot = (sessionId: string) =>
      caller.state().outputFilesDisplay!.roots.find((root) => root.sessionId === sessionId)!;
    const beforeBackground = displayRoot('root');
    await caller.invoke({ method: 'select', generation, sessionId: 'other-root' });
    const otherRoot = displayRoot('other-root');
    await observe.onChange?.({
      ...sessionChange('child', '3'),
      type: 'extension.record_updated',
      objectId: 'builtin.files/delivery/late',
    });
    expect(displayRoot('root')).toMatchObject({
      revision: beforeBackground.revision,
      sourcesRevision: beforeBackground.sourcesRevision,
      files: [{ sessionId: 'child', revision: expect.any(Number) }],
    });
    expect(displayRoot('other-root')).toEqual(otherRoot);
    await caller.invoke({ method: 'select', generation, sessionId: 'root' });
    const readSources = () =>
      caller.invoke({
        method: 'outputs.sources',
        generation,
        scope: { storeId: 'store', sessionId: 'root' },
      });
    const beforeDiscovery = displayRoot('root').revision;
    await readSources();
    const beforeSourceLoss = events.length;
    expect(displayRoot('root').revision).toBe(beforeDiscovery);
    childAdmitted = false;
    await expect(readSources()).resolves.toMatchObject({ kind: 'outputs.sources', sources: [] });
    expect(displayRoot('root').revision).toBeGreaterThan(beforeDiscovery);
    expect(events.slice(beforeSourceLoss)).toContainEqual({ kind: 'changed', generation });
    const afterSourceLoss = displayRoot('root').revision;
    childAdmitted = true;
    await readSources();
    expect(displayRoot('root').revision).toBe(afterSourceLoss);
    const beforeDeleted = displayRoot('root').revision;
    await observe.onChange?.({ ...sessionChange('child', '4'), type: 'session.delete_requested' });
    expect(displayRoot('root').revision).toBeGreaterThan(beforeDeleted);
    const beforeRevoked = displayRoot('root').revision;
    await observe.onChange?.({ ...sessionChange('root', '5'), type: 'permission.grants.cleared' });
    expect(displayRoot('root').revision).toBeGreaterThan(beforeRevoked);
    expect(caller.state().outputFilesDisplay).toMatchObject({
      storeId: 'store',
      subjectId: 'local-user',
    });
    await observe.onReset?.({ reason: 'replay_expired' } as never);
    expect(caller.state().outputFilesDisplay).toBeUndefined();
  } finally {
    await caller.close();
  }
});

test('output actions prefer a verified workspace original and preserve independent historical copies', async () => {
  const auth = authority();
  const port = client();
  const downloads = await realpath(await mkdtemp(join(tmpdir(), 'kite-reveal-output-')));
  const target = {
    storeId: 'store',
    sessionId: 'root',
    fileId: 'file',
    locator: { kind: 'delivery' as const, key: 'delivery/00000000000000000001/producer/file' },
  };
  const bytes = Buffer.from('exact bytes');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const name = '验收附件.txt';
  let resolvedName = name;
  const size = String(bytes.length);
  const workspace = join(downloads, 'workspace');
  await mkdir(join(workspace, 'reports'), { recursive: true });
  const original = join(workspace, 'reports', name);
  const root = join(downloads, 'Kite Outputs');
  const edited = Buffer.from('edited local content');
  await writeFile(original, edited);
  await writeFile(join(workspace, name), 'wrong file');
  const info = await lstat(workspace, { bigint: true });
  const key = createHash('sha256')
    .update(JSON.stringify([workspace, String(info.dev), String(info.ino)]))
    .digest('hex');
  let proof: string | undefined = key + '.' + encodeURIComponent('reports/' + name);
  const newer = {
    ...target,
    fileId: 'newer',
    locator: { ...target.locator, key: 'delivery/newer' },
  };
  let historical = false;
  port.getSessionExecutionRoot = async () =>
    ({ rootUri: pathToFileURL(workspace).href, revision: '1' }) as never;
  port.queryOutputFiles = async () =>
    ({
      items: [...(historical ? [{ ...newer, name }] : []), { ...target, name: resolvedName }],
    }) as never;
  port.resolveOutputFile = async (request, options) => {
    if (request.fileId === newer.fileId) {
      if (proof) options?.outputOrigin?.(proof);
      return {} as never;
    }
    if (proof) options?.outputOrigin?.(proof);
    expect(request).toEqual(target);
    return {
      summary: {
        ...target,
        name: resolvedName,
        size,
        ownerRunId: 'run',
        mediaType: 'text/plain',
        publishedAt: '2026-11-19T00:00:00Z',
      },
      reference: { hash, size },
    } as never;
  };
  let corrupt = false;
  let replaceWindowAfterWrite = false;
  let activeWindow = true;
  port.readOutputFileStream = async (request) => {
    expect(request).toEqual(target);
    return {
      reference: { hash, size },
      content: (async function* () {
        yield corrupt ? Buffer.alloc(bytes.length) : bytes;
      })(),
      async cancel() {
        if (replaceWindowAfterWrite) activeWindow = false;
      },
    } as never;
  };
  const caller = new NativeCaller(
    port,
    () => {},
    memoryPrivateData(),
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  const revealed: string[] = [];
  const opened: string[] = [];
  let openFailure = false;
  const handlers = new Map<string, (event: IpcMainInvokeEvent, value: unknown) => unknown>();
  const fileHost = {
    downloadsDirectory: () => downloads,
    showItemInFolder(path: string) {
      expect(readFileSync(path)).toEqual(path === original ? edited : bytes);
      revealed.push(path);
    },
    async openPath(path: string) {
      expect(readFileSync(path)).toEqual(path === original ? edited : bytes);
      if (openFailure) return 'no default application';
      opened.push(path);
      return '';
    },
  };
  const stop = registerNativeIpc({
    ipcMain: {
      handle(channel: string, handler: (event: IpcMainInvokeEvent, value: unknown) => unknown) {
        handlers.set(channel, handler);
      },
      removeHandler(channel: string) {
        handlers.delete(channel);
      },
    } as unknown as IpcMain,
    window: () => (activeWindow ? auth.window : undefined),
    rendererUrl: auth.frame.url,
    caller: async () => caller,
    previewFiles: {
      ...fileHost,
      async openExternal() {
        throw Error('unexpected_external_url');
      },
      async vscodeExecutable() {
        throw Error('unexpected_application_lookup');
      },
    },
  });
  try {
    const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
    await caller.invoke({ method: 'select', generation, sessionId: target.sessionId });
    const request = { method: 'outputs.reveal', generation, target };
    const reveal = () => handlers.get(nativeChannel)!(auth.event, request);
    const openInApp = () =>
      handlers.get(nativeChannel)!(auth.event, { ...request, method: 'outputs.openInApp' });
    const fromPreview = (action: 'reveal' | 'default') =>
      handlers.get(nativeChannel)!(auth.event, { ...request, method: 'outputs.openWith', action });
    for (const run of [
      reveal,
      openInApp,
      () => fromPreview('default'),
      () => fromPreview('reveal'),
    ])
      expect(await run()).toEqual({ ok: true, value: null });
    expect(opened).toEqual([original, original]);
    expect(revealed).toEqual([original, original]);
    // SVG opens in the isolated image viewer. Use the same original and fallback
    // rules without launching a browser or creating a download.
    const priorProof = proof;
    resolvedName = '图表.svg';
    proof = key + '.' + encodeURIComponent('reports/' + resolvedName);
    const chart = join(workspace, 'reports', resolvedName);
    await writeFile(chart, edited);
    const display = join(workspace, 'preview');
    const render = () => caller.materializeOutput(generation, target, display, () => {});
    const local = await render();
    expect(local.sourceHash).toBe(createHash('sha256').update(edited).digest('hex'));
    expect(readFileSync(display)).toEqual(edited);
    await rm(display);
    await rm(chart);
    const saved = await render();
    expect(saved.sourceHash).toBe(hash);
    expect(readFileSync(display)).toEqual(bytes);
    resolvedName = name;
    proof = priorProof;
    openFailure = true;
    expect(await openInApp()).toEqual({ ok: false, code: 'output_open_in_app_failed' });
    openFailure = false;
    expect(readFileSync(original)).toEqual(edited);
    expect(await readdir(downloads)).toEqual(['workspace']);
    historical = true;
    expect(await reveal()).toEqual({ ok: true, value: null });
    expect(dirname(dirname(revealed.at(-1)!))).toBe(root);
    historical = false;
    await rm(original);
    expect(await openInApp()).toEqual({ ok: true, value: null });
    expect(dirname(dirname(opened.at(-1)!))).toBe(root);
    if (process.platform !== 'win32') {
      await symlink(join(workspace, name), original);
      expect(await reveal()).toEqual({ ok: true, value: null });
      expect(dirname(dirname(revealed.at(-1)!))).toBe(root);
    }
    proof = undefined;
    revealed.length = opened.length = 0;
    expect(await fromPreview('reveal')).toEqual({ ok: true, value: null });
    expect(revealed).toHaveLength(1);
    const first = revealed[0]!;
    expect(basename(first)).toBe(name);
    expect(dirname(dirname(first))).toBe(root);
    await writeFile(first, 'user-edited copy');

    expect(await reveal()).toEqual({ ok: true, value: null });
    expect(revealed).toHaveLength(2);
    expect(revealed[1]).not.toBe(first);
    expect(readFileSync(first, 'utf8')).toBe('user-edited copy');
    expect(await openInApp()).toEqual({ ok: true, value: null });
    expect(opened).toHaveLength(1);
    expect(basename(opened[0]!)).toBe(name);
    expect(dirname(dirname(opened[0]!))).toBe(root);
    expect(revealed).not.toContain(opened[0]!);
    const folders = await readdir(root);

    openFailure = true;
    expect(await openInApp()).toEqual({ ok: false, code: 'output_open_in_app_failed' });
    openFailure = false;
    resolvedName = 'launcher.url';
    expect(await openInApp()).toEqual({ ok: false, code: 'output_open_in_app_unsupported' });
    expect(await fromPreview('default')).toEqual({
      ok: false,
      code: 'output_open_in_app_unsupported',
    });
    resolvedName = name;
    corrupt = true;
    expect(await reveal()).toEqual({ ok: false, code: 'output_file_integrity_failed' });
    expect(await openInApp()).toEqual({ ok: false, code: 'output_file_integrity_failed' });
    corrupt = false;
    replaceWindowAfterWrite = true;
    expect(await fromPreview('reveal')).toEqual({ ok: false, code: 'native_sender_denied' });
    activeWindow = true;
    expect(await openInApp()).toEqual({ ok: false, code: 'native_sender_denied' });
    expect(revealed).toHaveLength(2);
    expect(opened).toHaveLength(1);
    expect(await readdir(root)).toEqual(folders);
  } finally {
    stop();
    await caller.close();
    await rm(downloads, { force: true, recursive: true });
  }
});

test('workspace changes resolve the selected session root and reset only its root-change event', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-caller-root-')));
  const connection = client();
  let observe!: Parameters<AgentClient['observe']>[0];
  let revision = '0';
  const requests: unknown[] = [];
  Object.assign(connection, {
    async listAllWorkspaces() {
      return [{ id: 'w', rootUri: pathToFileURL(join(root, 'unavailable-source')).href }];
    },
    async getSessionExecutionRoot(
      sessionId: string,
      options: { storeId: string; workspaceId: string; signal: AbortSignal },
    ) {
      requests.push({ sessionId, storeId: options.storeId, workspaceId: options.workspaceId });
      options.signal.throwIfAborted();
      return {
        storeId: 'store',
        sessionId,
        workspaceId: 'w',
        rootUri: pathToFileURL(root).href,
        revision,
      };
    },
    async observe(options: Parameters<AgentClient['observe']>[0]) {
      observe = options;
      await new Promise<void>((resolve) =>
        options.signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    },
  });
  const events: NativeEvent[] = [];
  const caller = new NativeCaller(connection, (event) => events.push(event));
  try {
    await caller.invoke({ method: 'attach' });
    await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
    await caller.invoke({ method: 'directory', generation: 1 });
    const selection = caller.state().selection!;
    const viewSelection = selection.viewSelection;
    if (viewSelection === undefined) throw Error('fixture_selection_unavailable');
    const list = await caller.invoke({
      method: 'workspaceChanges.list',
      generation: 1,
      viewSelection,
      readId: 'root-list',
    });
    expect(list).toMatchObject({
      kind: 'workspaceChanges.page',
      repository: false,
      scope: { sessionId: 's', workspaceId: 'w' },
    });
    expect(requests).toEqual([
      { sessionId: 's', storeId: 'store', workspaceId: 'w' },
      { sessionId: 's', storeId: 'store', workspaceId: 'w' },
    ]);
    await observe.onChange?.({
      ...sessionChange('other', '1'),
      type: 'session.execution_root.changed',
    });
    expect(events.filter((event) => event.kind === 'workspaceChanges.changed')).toHaveLength(0);
    revision = '1';
    await observe.onChange?.({
      ...sessionChange('s', '2'),
      type: 'session.execution_root.changed',
    });
    expect(events.filter((event) => event.kind === 'workspaceChanges.changed')).toEqual([
      {
        kind: 'workspaceChanges.changed',
        generation: 1,
        readId: 'root-list',
        reset: true,
        scope: {
          generation: 1,
          viewSelection,
          storeId: 'store',
          sessionId: 's',
          workspaceId: 'w',
        },
      },
    ]);
    expect(caller.state().selection?.session.workspaceId).toBe('w');
  } finally {
    await caller.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  'ordinary',
  'recent history',
] as const)('the initial %s selection carries the verified branch from a cold project directory', async (opening) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-caller-project-git-')));
  const rootUri = pathToFileURL(root).href;
  const otherRoot = join(root, 'another-project');
  const connection = client();
  if (opening === 'recent history') {
    connection.serverInfo!.capabilities.push('session_state', 'message_changes');
    connection.getSessionState = async (id) => {
      const view = await connection.getView(id);
      return { ...view, session: { ...view.session, nextSeq: '321' } };
    };
    connection.listMessages = async () => [];
  }
  const rootRequested = Promise.withResolvers<void>();
  const allowRoot = Promise.withResolvers<void>();
  let rootReads = 0;
  Object.assign(connection, {
    async listAllWorkspaces() {
      return [
        { id: 'w', rootUri },
        { id: 'another', rootUri: pathToFileURL(otherRoot).href },
      ];
    },
    async getSessionExecutionRoot(sessionId: string, { signal }: { signal: AbortSignal }) {
      signal.throwIfAborted();
      rootReads++;
      rootRequested.resolve();
      await allowRoot.promise;
      signal.throwIfAborted();
      return { storeId: 'store', sessionId, workspaceId: 'w', rootUri, revision: '0' };
    },
  });
  const caller = new NativeCaller(
    connection,
    () => {},
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  try {
    execFileSync('git', ['init', '-q', '-b', 'first-frame'], { cwd: root });
    const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
    expect(await caller.invoke({ method: 'directory', generation })).toMatchObject({
      workspaces: [{ id: 'w' }, { id: 'another', rootUnavailable: true }],
    });
    let published = false;
    const selection = caller.invoke({ method: 'select', generation, sessionId: 's' });
    void selection.then(
      () => {
        published = true;
      },
      () => {},
    );
    await rootRequested.promise;
    // The recent-history path may publish a preview or hit its 250 ms Git deadline.
    const early = published && opening === 'recent history';
    if (!early) expect(published).toBe(false);
    allowRoot.resolve();
    const first = (await selection) as NativeState;
    if (early || (opening === 'recent history' && !first.selection?.workspaceGit?.branch)) {
      expect(first.selection?.workspaceGit?.branch).toBeUndefined();
      await waitForCallerState(
        caller,
        (state) => state.selection?.workspaceGit?.branch === 'first-frame',
      );
    }
    expect(
      (first.selection?.workspaceGit?.branch ? first : caller.state()).selection?.workspaceGit,
    ).toMatchObject({
      repository: true,
      branch: 'first-frame',
      executionRootUri: rootUri,
      executionRootRevision: '0',
    });
    await mkdir(otherRoot);
    const restored = await caller.invoke({ method: 'directory', generation });
    expect(restored).not.toMatchObject({
      workspaces: [{ id: 'w' }, { id: 'another', rootUnavailable: true }],
    });
    expect(rootReads).toBe(1);
  } finally {
    allowRoot.resolve();
    await caller.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('the summary opens the bound local folder and refuses stale or replaced targets', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-summary-folder-')));
  const project = join(root, '项目 #1');
  const worktree = join(root, 'work tree %2');
  await mkdir(project);
  await mkdir(worktree);
  const port = client();
  Object.assign(port, {
    async listAllWorkspaces() {
      return [{ id: 'w', rootUri: pathToFileURL(project).href }];
    },
    async getSessionExecutionRoot(sessionId: string) {
      return {
        storeId: 'store',
        sessionId,
        workspaceId: 'w',
        rootUri: pathToFileURL(worktree).href,
        revision: 'worktree-revision',
      };
    },
  });
  const caller = new NativeCaller(
    port,
    () => {},
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  const auth = authority();
  const opened: string[] = [];
  let openError = '';
  const handlers = new Map<string, (event: IpcMainInvokeEvent, input: unknown) => unknown>();
  const stop = registerNativeIpc({
    ipcMain: {
      handle: (channel: string, handler: (event: IpcMainInvokeEvent, input: unknown) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    } as unknown as IpcMain,
    window: () => auth.window,
    rendererUrl: auth.frame.url,
    caller: async () => caller,
    previewFiles: {
      downloadsDirectory: () => root,
      showItemInFolder: () => {
        throw Error('unexpected_reveal');
      },
      openExternal: async () => {
        throw Error('unexpected_open_external');
      },
      vscodeExecutable: async () => {
        throw Error('unexpected_application_lookup');
      },
      async openPath(path) {
        opened.push(path);
        return openError;
      },
    },
  });
  try {
    const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
    const selected = (await caller.invoke({
      method: 'select',
      generation,
      sessionId: 's',
    })) as NativeState;
    const request = {
      method: 'workspace.openFolder',
      generation,
      viewSelection: selected.selection!.viewSelection!,
    };
    const send = (value: unknown) => handlers.get(nativeChannel)!(auth.event, value);
    const projectRequest = {
      method: 'workspace.openProjectFolder',
      generation,
      expectedStoreId: 'store',
      workspaceId: 'w',
    };
    expect(await send(projectRequest)).toEqual({ ok: true, value: null });
    expect(opened.shift()).toBe(project);
    for (const invalid of [{ workspaceId: 'missing' }, { expectedStoreId: 'stale' }])
      expect(await send({ ...projectRequest, ...invalid })).toEqual({
        ok: false,
        code: 'workspace_folder_unavailable',
      });
    expect(await send({ ...projectRequest, path: worktree })).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
    const linked = { ...request, executionRootRevision: 'worktree-revision' };
    expect(selected.selection?.workspaceGit?.executionRootUri).toBe(pathToFileURL(worktree).href);
    expect(await send(request)).toEqual({ ok: true, value: null });
    expect(await send(linked)).toEqual({ ok: true, value: null });
    expect(await send({ ...request, path: root })).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
    expect(await send({ ...linked, executionRootRevision: 'old-root' })).toEqual({
      ok: false,
      code: 'workspace_folder_unavailable',
    });
    expect(await send({ ...request, viewSelection: request.viewSelection + 1 })).toEqual({
      ok: false,
      code: 'workspace_folder_unavailable',
    });
    expect(opened).toEqual([worktree, worktree]);
    openError = 'system refused the launch';
    expect(await send(linked)).toEqual({ ok: false, code: 'workspace_folder_open_failed' });
    await rmdir(worktree);
    expect(await send(linked)).toEqual({ ok: false, code: 'workspace_folder_unavailable' });
    await writeFile(worktree, 'directory replaced by a file');
    expect(await send(linked)).toEqual({ ok: false, code: 'workspace_folder_unavailable' });
    expect(opened).toEqual([worktree, worktree, worktree]);
  } finally {
    stop();
    await caller.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const kind of ['image', 'file'] as const)
  test(`a fresh ${kind} preparation failure returns a definite unsent receipt without creating a caller or Run`, async () => {
    const port = client(),
      data = memoryPrivateData();
    const caller = new NativeCaller(port, () => {}, data);
    const owner =
      kind === 'image'
        ? (await import('../electron/input-images')).NativeInputImages.prototype
        : (await import('../electron/input-files')).NativeInputFiles.prototype;
    const failed = spyOn(owner, 'publish').mockRejectedValue(
      new ClientError('file_native_unavailable'),
    );
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      const intent = {
        kind: 'run.start' as const,
        expectedStoreId: 'store',
        commandId: `unsent-${kind}`,
        content: 'Keep this draft',
      };
      const result = await caller.invoke({
        method: 'submit',
        generation,
        sessionId: 's',
        intent,
        ...(kind === 'image' ? { imageIds: ['image'] } : { fileIds: ['file'] }),
      });
      expect(result).toMatchObject({
        sessionId: 's',
        intent: { kind: 'run.start', expectedStoreId: 'store', commandId: intent.commandId },
        phase: 'failed',
        error: 'file_native_unavailable',
      });
      expect(port.writes).toBe(0);
      expect(data.callers()).toEqual([]);
      expect(caller.state().inputSubmissions).toEqual([]);
      expect(caller.state().selection?.runs).toEqual([]);
    } finally {
      failed.mockRestore();
      await caller.close();
    }
  });

test('a prior unknown dispatch is not reclassified as unsent when a later attachment preparation fails', async () => {
  const port = client(),
    data = memoryPrivateData();
  let dispatched = 0;
  port.startRun = async () => {
    dispatched++;
    throw Error('lost_response_after_dispatch');
  };
  const caller = new NativeCaller(port, () => {}, data);
  const owner = (await import('../electron/input-files')).NativeInputFiles.prototype;
  const failed = spyOn(owner, 'publish').mockRejectedValue(
    new ClientError('file_native_unavailable'),
  );
  try {
    const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
    await caller.invoke({ method: 'select', generation, sessionId: 's' });
    const intent = {
      kind: 'run.start' as const,
      expectedStoreId: 'store',
      commandId: 'already-dispatched',
      content: 'Original uncertain message',
    };
    expect(
      await caller.invoke({ method: 'submit', generation, sessionId: 's', intent }),
    ).toMatchObject({ phase: 'unknown' });
    await expect(
      caller.invoke({ method: 'submit', generation, sessionId: 's', intent, fileIds: ['file'] }),
    ).rejects.toThrow('file_native_unavailable');
    expect(dispatched).toBe(1);
    expect(caller.state().inputSubmissions).toHaveLength(1);
    expect(caller.state().inputSubmissions[0]).toMatchObject({
      phase: 'unknown',
      intent: { commandId: intent.commandId },
    });
    expect(data.callers()).toHaveLength(1);
  } finally {
    failed.mockRestore();
    await caller.close();
  }
});
