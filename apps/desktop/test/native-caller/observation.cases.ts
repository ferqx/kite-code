import { expect, spyOn, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentClient, Change, Execution } from '@kite-ai/client';
import { ClientError, canonicalCallerCommandRequest } from '@kite-ai/client';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { callerTextDigest } from '../../electron/caller-journal';
import { createNativeCallerGenerationOwner, NativeCaller } from '../../electron/native-caller';
import {
  assertNativeSender,
  decodeNativeRequest,
  registerNativeIpc,
} from '../../electron/native-ipc';
import {
  type NativeEvent,
  type NativeRequest,
  type NativeShellPreference,
  type NativeState,
  nativeChannel,
} from '../../src/native-bridge';
import { nativePreviewLayoutChannel } from '../../src/native-preview-layout-bridge';
import { sessionChange } from '../native-change.fixture';
import { memoryPrivateData } from '../private-data.fixture';
import { authority, client, code, waitForCallerState } from './fixture';

export function registerObservationTests() {
  test('history cursor expiry invalidates only its current read and does not wait for a fresh View', async () => {
    const connection = client();
    const originalView = connection.getView.bind(connection);
    const pendingView = Promise.withResolvers<void>();
    const pendingChanges = Promise.withResolvers<never>();
    let holdView = false;
    connection.getView = async (id) => {
      if (holdView) await pendingView.promise;
      return { ...(await originalView(id)), snapshotCursor: '2' };
    };
    connection.listMessageChanges = async () => pendingChanges.promise;
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      const epoch = caller.state().historyEpoch!;
      const request = {
        method: 'messages' as const,
        generation: 1,
        sessionId: 's',
        expectedStoreId: 'store',
        changes: { afterCursor: '1', upperCursor: '2' },
      };
      const retired = code(caller.invoke({ ...request, readId: 'retired' }));
      await caller.invoke({ method: 'messages.close', generation: 1, readId: 'retired' });
      const current = code(caller.invoke({ ...request, readId: 'current' }));
      holdView = true;
      pendingChanges.reject(Object.assign(Error('cursor_expired'), { code: 'cursor_expired' }));
      expect(await retired).toBe('cursor_expired');
      expect(await current).toBe('native_selection_changed');
      expect(caller.state().historyEpoch).toBe(epoch + 1);
      expect(caller.state().selection?.permissionUnavailable).toBe(true);
      expect(connection.writes).toBe(0);
    } finally {
      pendingView.resolve();
      await caller.close();
    }
  });

  test('execution detail reads the observed result revision only after disclosure and rejects a late scope', async () => {
    const connection = client();
    const original = connection.getView.bind(connection);
    const detail: Execution = {
      id: 'execution',
      sessionId: 's',
      resultRevision: '3',
      kind: 'tool',
      runId: 'run',
      definitionId: 'shell.execute',
      definitionVersion: '1',
      cancelRequestedAt: null,
      status: 'succeeded',
      result: { content: 'saved result' },
    };
    connection.getView = (async (id) => ({
      ...(await original(id)),
      executions: id === 's' ? [{ ...detail, result: null }] : [],
    })) as AgentClient['getView'];
    let reads = 0;
    let release: ((value: Execution) => void) | undefined;
    const entered = Promise.withResolvers<void>();
    connection.getExecution = async () => {
      reads++;
      if (reads === 1) return detail;
      entered.resolve();
      return new Promise((resolve) => (release = resolve));
    };
    const caller = new NativeCaller(connection, () => {});
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      const selected = (await caller.invoke({
        method: 'select',
        generation,
        sessionId: 's',
      })) as NativeState;
      const request = {
        method: 'execution.result' as const,
        generation,
        viewSelection: selected.selection!.viewSelection!,
        historyEpoch: selected.historyEpoch ?? 0,
        executionId: detail.id,
        resultRevision: detail.resultRevision,
      };
      expect(reads).toBe(0);
      expect(await code(caller.invoke({ ...request, resultRevision: '2' }))).toBe(
        'native_selection_changed',
      );
      expect(reads).toBe(0);
      expect(await caller.invoke(request)).toEqual({
        kind: 'execution.result',
        result: detail.result,
      });
      const late = code(caller.invoke(request));
      await entered.promise;
      await caller.invoke({ method: 'select', generation, sessionId: 'other' });
      release?.(detail);
      expect(await late).toBe('native_selection_changed');
      expect(reads).toBe(2);
    } finally {
      release?.(detail);
      await caller.close();
    }
  });
  test('main IPC denies foreign/subframe senders and closed or oversized requests before client/startup; oversize reply stays local', async () => {
    const auth = authority();
    expect(() => assertNativeSender(auth.event, auth.window, auth.frame.url)).not.toThrow();
    expect(() =>
      assertNativeSender(
        { ...auth.event, senderFrame: { url: auth.frame.url } } as IpcMainInvokeEvent,
        auth.window,
        auth.frame.url,
      ),
    ).toThrow('native_sender_denied');
    expect(() =>
      assertNativeSender(
        auth.event,
        auth.window,
        pathToFileURL(join(tmpdir(), 'foreign.html')).href,
      ),
    ).toThrow('native_sender_denied');
    expect(() => decodeNativeRequest({ method: 'attach', token: 'hidden' })).toThrow(
      'invalid_native_request',
    );
    expect(() =>
      decodeNativeRequest({ method: 'messages', generation: 1, sessionId: 's', limit: 201 }),
    ).toThrow('invalid_native_request');
    const resume = {
      method: 'messages',
      generation: 1,
      sessionId: 's',
      expectedStoreId: 'store',
      afterSeq: '0',
      upperSeq: '100',
      readId: 'read',
      resume: { afterCursor: '10', upperCursor: '11' },
    } satisfies NativeRequest;
    expect(decodeNativeRequest(resume)).toEqual(resume);
    for (const change of [
      { afterSeq: '1' },
      { readId: undefined },
      { expectedStoreId: undefined },
      { upperSeq: undefined },
      { changes: resume.resume },
      { resume: { ...resume.resume, afterCursor: '12' } },
    ])
      expect(() => decodeNativeRequest({ ...resume, ...change })).toThrow('invalid_native_request');
    expect(() =>
      decodeNativeRequest({
        method: 'submit',
        generation: 1,
        sessionId: 's',
        intent: { kind: 'run.start', subjectId: 'intruder' },
      }),
    ).toThrow('invalid_native_request');
    const exact = {
      method: 'draft.write' as const,
      generation: 1,
      sessionId: 's',
      revision: 0,
      content: 'x'.repeat(1048576),
    };
    expect(decodeNativeRequest(exact)).toEqual(exact);
    expect(() => decodeNativeRequest({ ...exact, content: `${exact.content}x` })).toThrow(
      'native_request_too_large',
    );
    let handler!: (event: IpcMainInvokeEvent, value: unknown) => Promise<unknown>,
      calls = 0;
    const ipcMain = {
      handle(channel: string, value: typeof handler) {
        expect([nativeChannel, nativePreviewLayoutChannel]).toContain(channel);
        if (channel === nativeChannel) handler = value;
      },
      removeHandler() {},
    } as unknown as IpcMain;
    const host = {
      invoke: async () => ({ content: 'x'.repeat(4 * 1048576), revision: 0 }),
    } as unknown as NativeCaller;
    registerNativeIpc({
      ipcMain,
      window: () => auth.window,
      rendererUrl: auth.frame.url,
      caller: async () => {
        calls++;
        return host;
      },
    });
    expect(await handler(auth.event, { method: 'attach', token: 'bad' })).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
    expect(calls).toBe(0);
    expect(await handler(auth.event, { method: 'attach' })).toEqual({
      ok: false,
      code: 'native_response_too_large',
    });
    expect(calls).toBe(1);
  });

  test('Native IPC opens a session whose saved tool result fits once and preserves model failure observations', async () => {
    const connection = client();
    const originalView = connection.getView.bind(connection);
    const identity = {
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      definitionVersion: '1',
      resultRevision: '1',
      cancelRequestedAt: null,
    };
    const tool: Execution = {
      ...identity,
      id: 'shell',
      kind: 'tool',
      status: 'succeeded',
      definitionId: 'shell.execute',
      toolInput: { command: 'read saved output' },
      result: { content: 'x'.repeat(2200000) },
    };
    const model: Execution = {
      ...identity,
      id: 'model',
      kind: 'model',
      status: 'failed',
      definitionId: 'fixed-model',
      result: {
        code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:provider_unavailable',
        incomplete: true,
        modelFailure: { detail: 'service_unavailable' },
      },
    };
    connection.getView = async (id) => ({
      ...(await originalView(id)),
      executions: [tool, model],
    });
    const caller = new NativeCaller(connection, () => {});
    const auth = authority();
    let handler!: (event: IpcMainInvokeEvent, request: NativeRequest) => Promise<unknown>;
    const ipcMain = {
      handle(_channel: string, value: typeof handler) {
        handler = value;
      },
      removeHandler() {},
    } as unknown as IpcMain;
    registerNativeIpc({
      ipcMain,
      window: () => auth.window,
      rendererUrl: auth.frame.url,
      caller: async () => caller,
    });
    try {
      await caller.invoke({ method: 'attach' });
      expect(
        await handler(auth.event, { method: 'select', generation: 1, sessionId: 's' }),
      ).toMatchObject({
        ok: true,
        value: {
          selection: { executions: [{ id: 'shell' }, { id: 'model' }] },
          executionObservation: {
            executions: [{ id: 'shell', kind: 'tool', status: 'succeeded' }, model],
          },
        },
      });
      expect(caller.state().selection?.executions[0]?.result).toBe(tool.result);
      expect(caller.state().executionObservation?.executions[0]).not.toHaveProperty('result');
      expect(caller.state().executionObservation?.executions[0]).not.toHaveProperty('toolInput');
      expect(await handler(auth.event, { method: 'state', generation: 1 })).toMatchObject({
        ok: true,
      });
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('Shell settings IPC checks sender and generation without projecting conversation state', async () => {
    const auth = authority();
    const caller = new NativeCaller(client(), () => {});
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      const state = spyOn(caller, 'state');
      let handler!: (event: IpcMainInvokeEvent, value: unknown) => Promise<unknown>;
      let window: BrowserWindow | undefined = auth.window;
      let replaceOnAdmission = false;
      const requests: (NativeShellPreference | undefined)[] = [];
      const unregister = registerNativeIpc({
        ipcMain: {
          handle(_channel: string, value: typeof handler) {
            handler = value;
          },
          removeHandler() {},
        } as unknown as IpcMain,
        window: () => window,
        rendererUrl: auth.frame.url,
        async caller() {
          if (replaceOnAdmission) window = authority().window;
          return caller;
        },
        async desktopShell(host, preference) {
          expect(host).toBe(caller);
          requests.push(preference);
          return {
            kind: 'settings.general.shell',
            storeId: 'store',
            preference: preference ?? 'auto',
            automatic: 'git-bash',
            gitBashAvailable: true,
            powerShellAvailable: true,
            powerShellVersion: '7.6.9',
            powerShell7Version: '7.6.9',
          };
        },
      });
      try {
        const read = { method: 'settings.general.shell.read', generation };
        const save = {
          method: 'settings.general.shell.save',
          generation,
          preference: 'powershell-7',
        };
        expect(await handler(auth.event, read)).toMatchObject({
          ok: true,
          value: { storeId: 'store', preference: 'auto' },
        });
        expect(await handler(auth.event, save)).toMatchObject({
          ok: true,
          value: { storeId: 'store', preference: 'powershell-7', powerShell7Version: '7.6.9' },
        });
        expect(await handler(auth.event, { ...save, generation: generation + 1 })).toEqual({
          ok: false,
          code: 'native_generation_changed',
        });
        replaceOnAdmission = true;
        expect(await handler(auth.event, save)).toEqual({
          ok: false,
          code: 'native_sender_denied',
        });
        expect(requests).toEqual([undefined, 'powershell-7']);
        expect(state).not.toHaveBeenCalled();
      } finally {
        unregister();
        state.mockRestore();
      }
    } finally {
      await caller.close();
    }
  });

  for (const type of ['session.updated', 'run.started'] as const) {
    test(`a selected root keeps private drafts available during a held ${type} refresh and loses that scope on reset`, async () => {
      const port = client();
      const originalView = port.getView.bind(port);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let observation!: Parameters<AgentClient['observe']>[0];
      let held = false;
      port.observe = async (options) => {
        observation = options;
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      };
      port.getView = async (id) => {
        if (held) {
          entered.resolve();
          await release.promise;
        }
        return { ...(await originalView(id)), snapshotCursor: '1' };
      };
      const caller = new NativeCaller(port, () => {}, memoryPrivateData());
      try {
        const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
        await caller.invoke({ method: 'select', generation, sessionId: 's' });
        const request = { generation, sessionId: 's' };
        await caller.invoke({ method: 'draft.write', ...request, revision: 0, content: 'saved' });
        held = true;
        await observation.onChange?.({ ...sessionChange('s'), type });
        await entered.promise;
        expect(caller.state().selection?.viewLoading).toBe(true);
        expect(await caller.invoke({ method: 'draft.read', ...request })).toMatchObject({
          revision: 1,
          content: 'saved',
        });
        expect(
          await caller.invoke({ method: 'draft.write', ...request, revision: 1, content: 'newer' }),
        ).toMatchObject({ revision: 2, content: 'newer' });
        expect(
          await code(
            caller.invoke({ method: 'draft.write', ...request, revision: 1, content: 'stale' }),
          ),
        ).toBe('draft_revision_conflict');
        await expect(
          caller.invoke({ method: 'draft.read', ...request, workspaceId: 'other' }),
        ).rejects.toMatchObject({ code: 'draft_association_unavailable' });
        await observation.onReset?.('transport_reset');
        release.resolve();
        await expect(caller.invoke({ method: 'draft.read', ...request })).rejects.toMatchObject({
          code: 'native_selection_changed',
        });
        expect(port.writes).toBe(0);
      } finally {
        release.resolve();
        await caller.close();
      }
    });
  }

  test('deletion from another client retires the selected view before a held refresh can return', async () => {
    const port = client();
    const data = memoryPrivateData();
    const originalView = port.getView.bind(port);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let observation!: Parameters<AgentClient['observe']>[0];
    let holdNext = false;
    let deleted = false;
    port.listAllSessions = async () =>
      Promise.all(
        (deleted ? ['other'] : ['s', 'other']).map(async (id) => (await originalView(id)).session),
      );
    port.observe = async (options) => {
      observation = options;
      await new Promise<void>((resolve) =>
        options.signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    };
    port.getView = async (id) => {
      if (id === 's' && deleted) throw new ClientError('session_not_found');
      const view = await originalView(id);
      if (id === 's' && holdNext) {
        holdNext = false;
        entered.resolve();
        await release.promise;
      }
      return view;
    };
    const caller = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      const request = { generation, sessionId: 's' };
      await caller.invoke({ method: 'directory', generation });
      await caller.invoke({ method: 'select', ...request });
      const before = data.save(
        { storeId: 'store', workspaceId: 'w', rootSessionId: 's' },
        0,
        'retain',
      );
      holdNext = true;
      await observation.onChange?.(sessionChange('s', '1'));
      await entered.promise;
      deleted = true;
      await observation.onChange?.({
        ...sessionChange('s', '2'),
        type: 'session.delete_requested',
      });
      const removedSelection = { storeId: 'store', sessionId: 's', workspaceId: 'w' };
      expect(caller.state().removedSelection).toEqual(removedSelection);
      expect(caller.state().selection).toBeUndefined();
      expect(caller.state().directory?.sessions.map(({ id }) => id)).toEqual(['other']);

      await expect(caller.invoke({ method: 'draft.read', ...request })).rejects.toMatchObject({
        code: 'draft_association_unavailable',
      });
      await expect(
        caller.invoke({ method: 'draft.write', ...request, revision: 1, content: 'after delete' }),
      ).rejects.toMatchObject({ code: 'draft_association_unavailable' });

      release.resolve();
      await expect(caller.invoke({ method: 'draft.read', ...request })).rejects.toMatchObject({
        code: 'draft_association_unavailable',
      });
      await expect(
        caller.invoke({
          method: 'draft.write',
          ...request,
          revision: 1,
          content: 'from stale view',
        }),
      ).rejects.toMatchObject({ code: 'draft_association_unavailable' });
      expect(
        await caller.invoke({ method: 'draft.original', generation, draftId: before.id }),
      ).toEqual({
        ...before,
        association: 'unavailable',
      });
      await caller.invoke({ method: 'select', generation, sessionId: 'other' });
      expect(caller.state().selection?.session.id).toBe('other');
      await observation.onChange?.({
        ...sessionChange('s', '3'),
        type: 'session.delete_requested',
      });
      expect(caller.state().selection?.session.id).toBe('other');
      expect(
        await caller.invoke({
          method: 'draft.write',
          generation,
          sessionId: 'other',
          revision: 0,
          content: 'other draft',
        }),
      ).toMatchObject({ revision: 1, content: 'other draft' });
      expect(port.writes).toBe(0);
    } finally {
      release.resolve();
      await caller.close();
    }
  });

  test('main-private drafts require exact selection/revision; detached or late generations cannot rebind; network disposal is not owned shutdown', async () => {
    const port = client(),
      events: number[] = [],
      caller = new NativeCaller(
        port,
        (event) => {
          if (event.kind === 'changed') events.push(event.generation);
        },
        memoryPrivateData(),
      );
    try {
      const first = await caller.invoke({ method: 'attach' });
      const generation = (first as { generation: number }).generation;
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      expect(
        await caller.invoke({
          method: 'draft.write',
          generation,
          sessionId: 's',
          content: 'private body',
          revision: 0,
        }),
      ).toMatchObject({ content: 'private body', revision: 1 });
      expect(
        await code(
          caller.invoke({
            method: 'draft.write',
            generation,
            sessionId: 's',
            content: 'overwrite',
            revision: 0,
          }),
        ),
      ).toBe('draft_revision_conflict');
      await caller.invoke({ method: 'select', generation, sessionId: 'other' });
      expect(await code(caller.invoke({ method: 'draft.read', generation, sessionId: 's' }))).toBe(
        'native_selection_changed',
      );
      expect(JSON.stringify(caller.state())).not.toContain('private body');
      caller.detach();
      expect(await code(caller.invoke({ method: 'state', generation }))).toBe(
        'native_generation_changed',
      );
      const next = (await caller.invoke({ method: 'attach' })) as { generation: number };
      await caller.invoke({ method: 'select', generation: next.generation, sessionId: 's' });
      expect(
        await caller.invoke({ method: 'draft.read', generation: next.generation, sessionId: 's' }),
      ).toMatchObject({ content: 'private body', revision: 1 });
      await caller.disposeNetwork();
      expect(port.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  for (const detach of [false, true])
    test(`Renderer reattachment rebuilds the original selection with fresh reads (${detach ? 'document reload' : 'effect restart'})`, async () => {
      const port = client(),
        caller = new NativeCaller(port, () => {}),
        originalRead = port.getView.bind(port);
      let reads = 0,
        release!: () => void,
        entered!: () => void;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        reading = new Promise<void>((resolve) => {
          entered = resolve;
        });
      port.getView = async (...args) => {
        reads++;
        if (reads === 2) {
          entered();
          await gate;
        }
        return originalRead(...args);
      };
      try {
        const first = (await caller.invoke({ method: 'attach' })) as NativeState;
        await caller.invoke({ method: 'select', generation: first.generation, sessionId: 's' });
        expect(reads).toBe(1);
        if (detach) caller.detach();
        const attaching = caller.invoke({ method: 'attach' });
        await reading;
        expect(caller.state().generation).toBeGreaterThan(first.generation);
        expect(caller.state().selection).toBeUndefined();
        expect(await code(caller.invoke({ method: 'state', generation: first.generation }))).toBe(
          'native_generation_changed',
        );
        release();
        const next = (await attaching) as NativeState;
        expect(next.selection?.session.id).toBe('s');
        expect(next.selection?.permissionUnavailable).toBe(false);
        expect(reads).toBe(2);
        expect(port.writes).toBe(0);
      } finally {
        release();
        await caller.close();
      }
    });

  test('replacement Callers sharing one Main cannot reuse an old Renderer generation', async () => {
    const nextGeneration = createNativeCallerGenerationOwner(),
      first = new NativeCaller(
        client(),
        () => {},
        undefined,
        [],
        undefined,
        undefined,
        nextGeneration,
      ),
      second = new NativeCaller(
        client(),
        () => {},
        undefined,
        [],
        undefined,
        undefined,
        nextGeneration,
      );
    try {
      const old = (await first.invoke({ method: 'attach' })) as NativeState;
      first.detach();
      const fresh = (await second.invoke({ method: 'attach' })) as NativeState;
      expect(fresh.generation).toBeGreaterThan(first.state().generation);
      expect(fresh.generation).toBeGreaterThan(old.generation);
      expect(await code(second.invoke({ method: 'state', generation: old.generation }))).toBe(
        'native_generation_changed',
      );
      expect(await code(second.invoke({ method: 'detach', generation: old.generation }))).toBe(
        'native_generation_changed',
      );
      expect(second.state().generation).toBe(fresh.generation);
      expect(await second.invoke({ method: 'state', generation: fresh.generation })).toMatchObject({
        generation: fresh.generation,
      });
    } finally {
      await first.close();
      await second.close();
    }
  });

  test('reattachment drops deleted or missing conversations and preserves other read failures', async () => {
    for (const result of ['deleted', 'session_not_found', 'controlled_view_unavailable']) {
      const port = client(),
        caller = new NativeCaller(port, () => {});
      try {
        const first = (await caller.invoke({ method: 'attach' })) as NativeState;
        await caller.invoke({ method: 'select', generation: first.generation, sessionId: 's' });
        caller.detach();
        const getView = port.getView.bind(port);
        port.getView = async (id) => {
          if (result !== 'deleted') throw new ClientError(result);
          const view = await getView(id);
          return { ...view, session: { ...view.session, deletedAt: 1 } };
        };
        if (result === 'controlled_view_unavailable') {
          expect(await code(caller.invoke({ method: 'attach' }))).toBe(result);
          expect(caller.state().selection).toBeUndefined();
        } else {
          const next = (await caller.invoke({ method: 'attach' })) as NativeState;
          expect(next.selection).toBeUndefined();
          expect(next.removedSelection).toEqual(
            result === 'deleted'
              ? { storeId: 'store', sessionId: 's', workspaceId: 'w' }
              : undefined,
          );
          const later = (await caller.invoke({ method: 'attach' })) as NativeState;
          expect(later.selection).toBeUndefined();
          expect(later.removedSelection).toBeUndefined();
        }
        expect(port.writes).toBe(0);
      } finally {
        await caller.close();
      }
    }
  });

  test('a replacement Caller accepts a display hint only after matching the fresh Store identity', async () => {
    for (const storeId of ['store', 'foreign-store']) {
      const port = client();
      let reads = 0;
      const getView = port.getView.bind(port);
      port.getView = async (...args) => {
        reads++;
        return getView(...args);
      };
      const caller = new NativeCaller(
        port,
        () => {},
        undefined,
        [],
        undefined,
        undefined,
        undefined,
        { storeId, sessionId: 's' },
      );
      try {
        const attached = (await caller.invoke({ method: 'attach' })) as NativeState;
        expect(attached.selection?.session.id).toBe(storeId === 'store' ? 's' : undefined);
        expect(reads).toBe(storeId === 'store' ? 1 : 0);
        expect(port.writes).toBe(0);
      } finally {
        await caller.close();
      }
    }
  });

  test('a detached selection cannot bind to the same session ID after the Store changes', async () => {
    const port = client(),
      caller = new NativeCaller(port, () => {});
    try {
      const first = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'select', generation: first.generation, sessionId: 's' });
      caller.detach();
      await caller.disposeNetwork();
      port.connect = async () => {
        port.serverInfo!.storeId = 'replacement-store';
        return port.serverInfo!;
      };
      let reads = 0;
      port.getView = async () => {
        reads++;
        throw Error('old_selection_must_not_be_read_in_replacement_store');
      };
      expect((await caller.invoke({ method: 'attach' })) as NativeState).toMatchObject({
        selection: undefined,
      });
      expect(reads).toBe(0);
      expect(port.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('an unknown original input survives a view switch; lookup and same-ID retry cannot rebind or issue a second mutation', async () => {
    const port = client();
    let dispatched = 0;
    const queried: string[] = [];
    port.startRun = async () => {
      dispatched++;
      throw new Error('controlled_response_lost');
    };
    port.getCommand = async (commandId) => {
      queried.push(commandId);
      return {
        id: commandId,
        sessionId: 's',
        originStoreId: 'store',
        kind: 'run.start',
        subjectId: 'local-user',
        requestDigest: callerTextDigest(
          canonicalCallerCommandRequest({
            kind: 'run.start',
            expectedStoreId: 'store',
            commandId: 'original',
            content: 'exact body',
          }),
        ),
        status: 'accepted',
        receipt: null,
      } as Awaited<ReturnType<AgentClient['getCommand']>>;
    };
    const data = memoryPrivateData();
    const caller = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as { generation: number };
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      const intent = {
        kind: 'run.start' as const,
        expectedStoreId: 'store',
        commandId: 'original',
        content: 'exact body',
      };
      const first = await caller.invoke({ method: 'submit', generation, sessionId: 's', intent });
      expect(first).toMatchObject({
        phase: 'unknown',
        sessionId: 's',
        intent: {
          kind: intent.kind,
          expectedStoreId: intent.expectedStoreId,
          commandId: intent.commandId,
        },
      });
      expect(data.callers()[0]!.intent.request).toEqual(intent);
      expect(JSON.stringify(caller.state())).not.toContain('exact body');
      await caller.invoke({ method: 'select', generation, sessionId: 'other' });
      const reconciled = await caller.invoke({
        method: 'lookupInput',
        generation,
        commandId: 'original',
      });
      expect(reconciled).toMatchObject({
        phase: 'accepted',
        sessionId: 's',
        intent: {
          kind: intent.kind,
          expectedStoreId: intent.expectedStoreId,
          commandId: intent.commandId,
        },
      });
      expect(queried).toEqual(['original']);
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      expect(
        await caller.invoke({ method: 'submit', generation, sessionId: 's', intent }),
      ).toMatchObject({ phase: 'accepted' });
      expect(dispatched).toBe(1);
      expect(
        await code(caller.invoke({ method: 'lookupInput', generation, commandId: 'another' })),
      ).toBe('input_intent_missing');
    } finally {
      await caller.close();
    }
  });

  test('Session creation freezes a durable original intent; unknown and wrong receipts never cause a second POST or overwrite drafts', async () => {
    const port = client(),
      data = memoryPrivateData();
    let posts = 0,
      lookups = 0,
      wrong = false;
    Object.assign(port, {
      async createSession() {
        posts++;
        throw Error('physical response lost');
      },
      async getCommand(id: string) {
        lookups++;
        return {
          id,
          sessionId: wrong ? 'wrong' : 'new',
          kind: 'session.create',
          receipt: { sessionId: 'new' },
          status: 'applied',
          originStoreId: 'store',
        };
      },
    });
    const caller = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as { generation: number };
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      await caller.invoke({
        method: 'draft.write',
        generation,
        sessionId: 's',
        revision: 0,
        content: 'retained',
      });
      const intent = {
        method: 'createSession' as const,
        generation,
        workspaceId: 'w',
        expectedStoreId: 'store',
        commandId: 'original-create',
        sessionId: 'new',
        title: 'new',
      };
      expect(await caller.invoke(intent)).toMatchObject({ phase: 'unknown' });
      await caller.invoke({ method: 'select', generation, sessionId: 'other' });
      expect(await caller.invoke(intent)).toMatchObject({ phase: 'unknown' });
      expect(posts).toBe(1);
      expect(await code(caller.invoke({ ...intent, sessionId: 'wrong' }))).toBe(
        'creation_intent_conflict',
      );
      wrong = true;
      expect(
        await code(
          caller.invoke({ method: 'lookupCreation', generation, commandId: intent.commandId }),
        ),
      ).toBe('creation_identity_mismatch');
      expect(caller.state().creationSubmissions[0]!.phase).toBe('unknown');
      wrong = false;
      expect(
        await caller.invoke({ method: 'lookupCreation', generation, commandId: intent.commandId }),
      ).toMatchObject({ phase: 'created' });
      expect(posts).toBe(1);
      expect(lookups).toBe(2);
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      expect(
        await caller.invoke({ method: 'draft.read', generation, sessionId: 's' }),
      ).toMatchObject({ content: 'retained', revision: 1 });
    } finally {
      await caller.close();
    }
  });

  test('old Store and deleted Session draft associations preserve original text without rebinding; missing private storage is local', async () => {
    const port = client(),
      data = memoryPrivateData();
    const old = data.save(
      { storeId: 'older-store', workspaceId: 'old-workspace', rootSessionId: 'old-session' },
      0,
      'old original',
    );
    const deleted = data.save(
      { storeId: 'store', workspaceId: 'w', rootSessionId: 'gone' },
      0,
      'deleted original',
    );
    const readView = port.getView.bind(port);
    Object.assign(port, {
      async getView(id: string) {
        if (id === 'gone') throw Error('session missing');
        return readView(id);
      },
    });
    const caller = new NativeCaller(port, () => {}, data),
      unavailable = new NativeCaller(client(), () => {});
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as { generation: number };
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      expect(
        await caller.invoke({ method: 'draft.original', generation, draftId: old.id }),
      ).toMatchObject({
        association: 'unavailable',
        content: 'old original',
        storeId: 'older-store',
      });
      expect(
        await caller.invoke({ method: 'draft.original', generation, draftId: deleted.id }),
      ).toMatchObject({
        association: 'unavailable',
        content: 'deleted original',
        rootSessionId: 'gone',
      });
      expect(
        await caller.invoke({ method: 'draft.read', generation, sessionId: 's' }),
      ).toMatchObject({ content: '', revision: 0 });
      const attached = (await unavailable.invoke({ method: 'attach' })) as { generation: number };
      await unavailable.invoke({
        method: 'select',
        generation: attached.generation,
        sessionId: 's',
      });
      expect(
        await code(
          unavailable.invoke({
            method: 'draft.read',
            generation: attached.generation,
            sessionId: 's',
          }),
        ),
      ).toBe('draft_storage_unavailable');
      expect(
        (
          (await unavailable.invoke({ method: 'state', generation: attached.generation })) as {
            selection: unknown;
          }
        ).selection,
      ).toBeDefined();
    } finally {
      await caller.close();
      await unavailable.close();
    }
  });

  test('main shutdown and directory exhaust admitted SDK pages: activity beyond 200 is observed, query failure is not idle', async () => {
    const port = client();
    let reads = 0;
    const view = port.getView.bind(port);
    Object.assign(port, {
      async listAllSessions() {
        return Array.from({ length: 205 }, (_, i) => ({ id: `session-${i}` }));
      },
      async listAllWorkspaces() {
        return Array.from({ length: 205 }, (_, i) => ({ id: `workspace-${i}` }));
      },
      async getView(id: string) {
        reads++;
        const value = await view(id);
        return { ...value, runs: id === 'session-204' ? [{ isActive: true }] : [] };
      },
      async listSessions() {
        throw Error('legacy first page forbidden');
      },
      async listWorkspaces() {
        throw Error('legacy first page forbidden');
      },
    });
    const caller = new NativeCaller(port, () => {}, memoryPrivateData());
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as { generation: number };
      const directory = (await caller.invoke({ method: 'directory', generation })) as {
        sessions: unknown[];
        workspaces: unknown[];
      };
      expect(directory.sessions.length).toBe(205);
      expect(directory.workspaces.length).toBe(205);
      expect(await caller.hasActiveWork()).toBe(true);
      expect(reads).toBe(205);
      Object.assign(port, {
        async listAllSessions() {
          throw Error('query unavailable');
        },
      });
      expect(await code(caller.hasActiveWork())).toBe('query unavailable');
    } finally {
      await caller.close();
    }
  });

  test('streamed message events split selected history from the directory and preserve the newest saved time across a concurrent refresh', async () => {
    const port = client();
    port.serverInfo!.capabilities.push('sessions', 'session_directory_activity', 'message_changes');
    let observe!: Parameters<AgentClient['observe']>[0];
    let directoryReads = 0,
      snapshot = '1',
      savedTime: number | null = null,
      hold = false;
    let entered!: () => void;
    const enteredRead = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const heldRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getView = port.getView.bind(port);
    Object.assign(port, {
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        observe = options;
        await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '1' });
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      },
      async getView(id: string) {
        return { ...(await getView(id)), snapshotCursor: '1' };
      },
      async listAllSessionDirectory(options: { onSnapshot(cursor: string): void }) {
        directoryReads++;
        const cursor = snapshot,
          updatedAt = savedTime;
        if (hold) {
          entered();
          await heldRead;
        }
        options.onSnapshot(cursor);
        return await Promise.all(
          ['s', 'other'].map(async (id, index) => ({
            seq: String(index + 1),
            session: (await getView(id)).session,
            activity: {
              updatedAt: id === 's' ? updatedAt : 150,
              pendingInteractions: 0,
              queued: false,
              run: null,
            },
          })),
        );
      },
    });
    const events: NativeEvent[] = [];
    const caller = new NativeCaller(port, (event) => events.push(event));
    const notify = (sessionId: string, cursor: number, updatedAt?: number) =>
      observe.onChange({
        ...sessionChange(sessionId, String(cursor)),
        type: 'message.updated',
        payload: updatedAt === undefined ? null : { updatedAt },
      });
    const time = () => caller.state().directory?.sessions[0]?.activity?.updatedAt;
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      await caller.invoke({ method: 'directory', generation: 1 });
      await Bun.sleep(150);
      const initialReads = directoryReads;
      const epoch = caller.state().historyEpoch!;
      const selection = caller.state().selection!.viewSelection!;
      events.length = 0;
      await notify('s', 2, 200);
      await notify('child', 3, 300);
      for (let cursor = 4; cursor < 54; cursor++) await notify('s', cursor, cursor * 100);
      const history = events.filter((event) => event.kind === 'messages.changed');
      expect(history).toHaveLength(51);
      expect(history.at(-1)).toEqual({
        kind: 'messages.changed',
        generation: 1,
        storeId: 'store',
        sessionId: 's',
        viewSelection: selection,
        historyEpoch: epoch,
        cursor: '53',
      });
      expect(events.filter((event) => event.kind === 'changed')).toHaveLength(0);
      await waitForCallerState(caller, () => time() === 5300);
      expect(events.filter((event) => event.kind === 'changed')).toHaveLength(1);
      expect(directoryReads).toBe(initialReads);

      snapshot = '53';
      savedTime = 5300;
      hold = true;
      const reading = caller.invoke({ method: 'directory', generation: 1 });
      await enteredRead;
      // The system clock may have moved backwards since the snapshot. Cursor wins.
      await notify('s', 54, 125);
      release();
      await reading;
      expect(time()).toBe(125);
      hold = false;
      snapshot = '55';
      savedTime = 180;
      await notify('s', 55); // older Service sends a null payload
      await waitForCallerState(caller, () => time() === 180);
      expect(directoryReads).toBe(initialReads + 2);
      let cursor = 55;
      for (const type of [
        'execution.finished',
        'operation.accepted',
        'action.planned',
        'action.finished',
        'context.result_included',
        'context.command_applied',
        'run.requirements_initializing',
        'run.requirements_initialized',
        'extension.record_updated',
      ]) {
        await observe.onChange({
          ...sessionChange('child', String(++cursor)),
          type,
          objectId: 'builtin.files/collector',
          payload: null,
        });
      }
      await Bun.sleep(180);
      expect(directoryReads).toBe(initialReads + 2);
      await observe.onChange({
        ...sessionChange('s', String(++cursor)),
        type: 'extension.record_updated',
        objectId: 'builtin.shell/git-worktree/key',
        payload: null,
      });
      await waitForCallerState(caller, () => directoryReads === initialReads + 3);
    } finally {
      release();
      await caller.close();
    }
  });

  test('durable artifact, Job output, and published file events do not reload the directory or admission', async () => {
    const port = client();
    let observe!: Parameters<AgentClient['observe']>[0];
    const originalView = port.getView.bind(port);
    let viewReads = 0,
      directoryReads = 0,
      cursor = 1;
    Object.assign(port, {
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        observe = options;
        await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '1' });
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      },
      async listAllWorkspaces() {
        directoryReads++;
        return [];
      },
      async getView(id: string) {
        viewReads++;
        return { ...(await originalView(id)), snapshotCursor: String(cursor) };
      },
    });
    const events: NativeEvent[] = [];
    const caller = new NativeCaller(port, (event) => events.push(event));
    const emit = (type: string, objectId: string, payload: Change['payload'] = null) =>
      observe.onChange({ ...sessionChange('s', String(++cursor)), type, objectId, payload });
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      await caller.invoke({ method: 'directory', generation: 1 });
      await Bun.sleep(120);
      const original = { viewReads, directoryReads };
      const initial = caller.state();
      events.length = 0;
      for (let index = 0; index < 50; index++) {
        await emit('artifact.published', `ref-${index}`);
        await emit('execution.output', 'job');
      }
      expect(events).toEqual([]);
      expect(caller.state().selectedEnvironmentRevision).toBe(initial.selectedEnvironmentRevision);
      await emit('extension.record_updated', 'builtin.files/delivery/receipt', {
        outputRunId: 'run',
      });
      await waitForCallerState(
        caller,
        (state) => state.outputFilesRevision! > initial.outputFilesRevision!,
      );
      expect(caller.state().selectedEnvironmentRevision).toBe(initial.selectedEnvironmentRevision);
      expect(caller.state().selection?.session.id).toBe('s');
      await Bun.sleep(120);
      expect({ viewReads, directoryReads }).toEqual(original);
      expect(events.some((event) => event.kind === 'changed')).toBe(true);

      await emit('execution.dispatching', 'job');
      await waitForCallerState(
        caller,
        (state) => state.executionObservation?.observedCursor === String(cursor),
      );
      expect(viewReads).toBeGreaterThan(original.viewReads);
      expect(directoryReads).toBe(original.directoryReads);

      await emit('run.finished', 'run');
      await waitForCallerState(caller, () => directoryReads > original.directoryReads);
      const afterRun = directoryReads;
      await emit('future.unclassified', 'change');
      await waitForCallerState(caller, () => directoryReads > afterRun);
      const afterUnknown = directoryReads;
      await emit('artifact.published', 'new-format', { unknown: true });
      await waitForCallerState(caller, () => directoryReads > afterUnknown);
    } finally {
      await caller.close();
    }
  });

  test('global activity refresh follows non-selected changes, retains failed observations, and never blocks selected reading or revives a detached read', async () => {
    const port = client();
    port.serverInfo!.capabilities.push('session_directory_activity');
    let change!: () => void,
      mode = 'ok',
      timestamp = 1000,
      pending = 1;
    let heldSignal: AbortSignal | undefined;
    let release!: (value: unknown) => void;
    const views: string[] = [];
    const original = port.getView.bind(port);
    Object.assign(port, {
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        change = () => {
          void options.onChange?.(sessionChange('other-session'));
        };
        await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '0' });
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      },
      async listAllWorkspaces() {
        return [{ id: 'w', name: 'w', rootUri: 'file:///w' }];
      },
      async listAllSessionDirectory(options: { signal: AbortSignal }) {
        if (mode === 'fail') throw Error('activity unavailable');
        const entries = Array.from({ length: 205 }, (_, index) => ({
          seq: String(index + 1),
          session: {
            id: `s-${index}`,
            workspaceId: 'w',
            rootSessionId: `s-${index}`,
            parentSessionId: null,
            title: 'same name',
            controlRevision: '0',
            contextSelectionId: 'selection',
            nextSeq: '0',
            deletedAt: null,
          },
          activity: {
            updatedAt: timestamp,
            queued: false,
            pendingInteractions: index === 204 ? pending : 0,
            run:
              index === 204
                ? {
                    id: 'actual-run',
                    status: pending ? 'waiting_interaction' : 'completed',
                    isActive: !!pending,
                  }
                : null,
          },
        }));
        if (mode === 'hold') {
          heldSignal = options.signal;
          return await new Promise((resolve) => {
            release = resolve;
          });
        }
        return entries;
      },
      async getView(id: string) {
        views.push(id);
        return original(id);
      },
      async listAllSessions() {
        throw Error('identity-only directory forbidden');
      },
    });
    const caller = new NativeCaller(port, () => {}, memoryPrivateData());
    const wait = async (accept: (value: NativeState) => boolean) => {
      for (let i = 0; i < 100 && !accept(caller.state()); i++) await Bun.sleep(1);
      expect(accept(caller.state())).toBe(true);
    };
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await wait((state) => state.directory?.sessions.length === 205);
      await caller.invoke({ method: 'select', generation, sessionId: 's-0' });
      expect(caller.state().directory!.sessions[204]!.activity).toMatchObject({
        pendingInteractions: 1,
        run: { id: 'actual-run', status: 'waiting_interaction' },
      });
      timestamp = 2000;
      pending = 0;
      change();
      await wait((state) => state.directory?.sessions[204]?.activity?.updatedAt === 2000);
      expect(caller.state().selection?.session.id).toBe('s-0');
      expect(caller.state().directory!.sessions[204]!.activity?.pendingInteractions).toBe(0);
      expect(views.every((id) => id === 's-0')).toBe(true);
      mode = 'fail';
      change();
      await wait((state) => state.directory?.unavailable === true);
      expect(caller.state().directory!.sessions).toHaveLength(205);
      expect(caller.state().directory!.sessions[204]!.activity?.updatedAt).toBe(2000);
      mode = 'hold';
      change();
      for (let i = 0; i < 100 && !heldSignal; i++) await Bun.sleep(1);
      expect(heldSignal).toBeDefined();
      await caller.invoke({ method: 'select', generation, sessionId: 's-1' });
      expect(
        ((await caller.invoke({ method: 'state', generation })) as NativeState).selection?.session
          .id,
      ).toBe('s-1');
      await caller.invoke({ method: 'detach', generation });
      expect(heldSignal!.aborted).toBe(true);
      release([]);
      await Bun.sleep(2);
      expect(caller.state().directory).toBeUndefined();
      expect(port.writes).toBe(0);
    } finally {
      release?.([]);
      await caller.close();
    }
  });

  test('cold observer reset invalidates the old directory read explicitly and publishes the new observation without effects', async () => {
    const port = client();
    let reset!: () => void,
      reads = 0,
      held: AbortSignal | undefined;
    Object.assign(port, {
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '0' });
        await new Promise<void>((resolve) => {
          reset = () => {
            void options.onReset?.({} as never);
            resolve();
          };
          options.signal!.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      async listWorkspaceDirectory() {
        return { snapshotCursor: '10' };
      },
      async listAllWorkspaces(options: { signal: AbortSignal }) {
        if (++reads === 1) {
          held = options.signal;
          await new Promise<void>((_resolve, reject) =>
            options.signal.addEventListener('abort', () => reject(options.signal.reason), {
              once: true,
            }),
          );
        }
        return [{ id: 'w', name: 'Restored project', rootUri: 'file:///w' }];
      },
    });
    const caller = new NativeCaller(port, () => {}, memoryPrivateData());
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      const reading = code(caller.invoke({ method: 'directory', generation }));
      for (let i = 0; i < 100 && !held; i++) await Bun.sleep(1);
      expect(held).toBeDefined();
      // invoke first drains Main refresh; allow it to join the existing held GET before reset.
      await Bun.sleep(1);
      reset();
      expect(await reading).toBe('directory_observation_changed');
      expect(held!.aborted).toBe(true);
      for (let i = 0; i < 100 && caller.state().directory?.unavailable !== false; i++)
        await Bun.sleep(5);
      expect(caller.state().directory).toMatchObject({
        unavailable: false,
        workspaces: [{ id: 'w', name: 'Restored project' }],
      });
      expect(port.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('same creation command shares one in-flight POST across view switches; cold pending intent only queries', async () => {
    const port = client(),
      data = memoryPrivateData();
    let posts = 0,
      release!: () => void;
    const barrier = new Promise<void>((r) => {
      release = r;
    });
    Object.assign(port, {
      async createSession() {
        posts++;
        await barrier;
        throw Error('lost response');
      },
    });
    const caller = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as { generation: number };
      const intent = {
        method: 'createSession' as const,
        generation,
        workspaceId: 'w',
        expectedStoreId: 'store',
        commandId: 'single',
        sessionId: 'new',
        title: 'new',
      };
      const first = caller.invoke(intent),
        second = caller.invoke(intent);
      await caller.invoke({ method: 'select', generation, sessionId: 'other' });
      expect(posts).toBe(1);
      release();
      expect(await first).toMatchObject({ phase: 'unknown' });
      expect(await second).toMatchObject({ phase: 'unknown' });
      expect(posts).toBe(1);
    } finally {
      release();
      await caller.close();
    }
    data.begin({
      expectedStoreId: 'store',
      workspaceId: 'w',
      commandId: 'cold',
      sessionId: 'cold-session',
      title: 'new',
    });
    const cold = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await cold.invoke({ method: 'attach' })) as { generation: number };
      expect(
        cold.state().creationSubmissions.find((value) => value.input.commandId === 'cold')!.phase,
      ).toBe('unknown');
      expect(
        await cold.invoke({
          method: 'createSession',
          generation,
          expectedStoreId: 'store',
          workspaceId: 'w',
          commandId: 'cold',
          sessionId: 'cold-session',
          title: 'new',
        }),
      ).toMatchObject({ phase: 'unknown' });
      expect(posts).toBe(1);
    } finally {
      await cold.close();
    }
  });

  test('Native caller serializes a waiting scheduled save before provider removal and rechecks the new reference', async () => {
    const { ScheduledTaskRunner } = await import('../../electron/scheduled-task-runner');
    const data = memoryPrivateData();
    const connectionId = 'e'.repeat(64);
    let release!: () => void,
      entered!: () => void,
      writes = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const port = client();
    Object.assign(port, {
      listAllWorkspaces: async () => [{ id: 'w' }],
      getProviderSettings: async () => ({
        storeId: 'store',
        errors: [],
        readSet: {
          userEtag: 'a'.repeat(64),
          workspaceEtag: null,
          explicitDigest: 'b'.repeat(64),
          effectiveDigest: 'c'.repeat(64),
        },
        providers: [
          {
            id: 'ollama',
            label: 'Ollama',
            defaultBaseURL: 'http://localhost:11434/v1',
            requiresCredential: false,
            connections: [
              {
                id: connectionId,
                name: 'Local',
                baseURL: 'http://localhost:11434/v1',
                protocol: 'chat-completions',
                hasCredential: false,
                modelNames: ['local'],
                modelIds: ['local-model'],
                defaultModelIds: [],
                canWrite: true,
              },
            ],
          },
        ],
      }),
      getModelSettings: async () => {
        entered();
        await gate;
        return { models: [{ id: 'local-model', enabled: true, configured: true }] };
      },
      updateProviderSettings: async (input: import('@kite-ai/client').ProviderSettingsRequest) => {
        writes++;
        return {
          kind: 'provider_settings.update',
          scope: 'user',
          commandId: input.commandId,
          originStoreId: 'store',
          ifMatch: input.expectedReadSet.userEtag,
          providerSettings: { expectedReadSet: input.expectedReadSet, operation: input.operation },
          state: 'applied',
          receipt: {
            status: 'applied',
            configurationState: 'published',
            credentialState: 'unchanged',
            etag: 'd'.repeat(64),
          },
        };
      },
    });
    const caller = new NativeCaller(port, () => {}, data);
    caller.setScheduledTasks(new ScheduledTaskRunner(port, data));
    try {
      const state = (await caller.invoke({ method: 'attach' })) as NativeState;
      const facts = await caller.invoke({
        method: 'settings.providers.read',
        generation: state.generation,
      });
      if (!facts || !('observationId' in facts)) throw Error('missing_provider_facts');
      const save = caller.invoke({
        method: 'scheduled.save',
        operation: 'create',
        generation: state.generation,
        input: {
          name: 'Race task',
          storeId: 'store',
          workspaceId: 'w',
          modelId: 'local-model',
          prompt: 'test-only',
          enabled: false,
          schedule: { frequency: 'daily', time: '09:00' },
        },
      });
      await ready;
      const remove = caller.invoke({
        method: 'settings.providers.save',
        generation: state.generation,
        observationId: facts.observationId,
        operation: {
          kind: 'remove',
          provider: 'ollama',
          connectionId,
          baseURL: 'http://localhost:11434/v1',
          modelNames: [],
          credential: 'none',
        },
      });
      const checked = remove.then(
        () => null,
        (error: unknown) => error,
      );
      expect(writes).toBe(0);
      release();
      await save;
      expect(await checked).toBeNull();
      expect(data.scheduledTasks()[0]).toMatchObject({
        enabled: false,
        modelId: '',
        nextRunAt: null,
      });
      expect(writes).toBe(1);
    } finally {
      release();
      await caller.close();
    }
  });

  test('Native caller orders confirmed deletion after earlier scheduled save or enable validation', async () => {
    const { ScheduledTaskRunner } = await import('../../electron/scheduled-task-runner');
    for (const operation of ['save', 'enable'] as const) {
      const data = memoryPrivateData(),
        port = client();
      const task = data.saveScheduledTask({
        name: 'Original',
        storeId: 'store',
        workspaceId: 'w',
        modelId: 'fixed',
        prompt: 'Instructions',
        enabled: operation === 'save',
        schedule: { frequency: 'daily', time: '09:00', timeZone: 'UTC' },
      });
      let release!: () => void, entered!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      Object.assign(port, {
        listAllWorkspaces: async () => [{ id: 'w' }],
        getModelSettings: async () => {
          entered();
          await gate;
          return { models: [{ id: 'fixed', enabled: true, configured: true }] };
        },
      });
      const caller = new NativeCaller(port, () => {}, data);
      caller.setScheduledTasks(new ScheduledTaskRunner(port, data));
      try {
        const state = (await caller.invoke({ method: 'attach' })) as NativeState;
        const {
          nextRunAt: _next,
          createdAt: _created,
          updatedAt: _updated,
          schedule,
          ...fields
        } = task;
        const { timeZone: _zone, ...wallClock } = schedule;
        const input = { ...fields, schedule: wallClock };
        const saving = caller.invoke(
          operation === 'save'
            ? {
                method: 'scheduled.save',
                operation: 'update',
                generation: state.generation,
                input: { ...input, prompt: 'Earlier edit' },
              }
            : {
                method: 'scheduled.toggle',
                generation: state.generation,
                id: task.id,
                enabled: true,
              },
        );
        await ready;
        let deleted = false;
        const removing = caller
          .invoke({ method: 'scheduled.delete', generation: state.generation, id: task.id })
          .then((value) => {
            deleted = true;
            return value;
          });
        await Promise.resolve();
        expect(deleted).toBe(false);
        release();
        await saving;
        await removing;
        expect(data.scheduledTasks()).toHaveLength(0);
        await expect(
          caller.invoke({
            method: 'scheduled.save',
            operation: 'update',
            generation: state.generation,
            input,
          }),
        ).rejects.toThrow('scheduled_task_not_found');
        expect(data.scheduledTasks()).toHaveLength(0);
      } finally {
        release();
        await caller.close();
      }
    }
  });
}
