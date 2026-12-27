import { expect, test } from 'bun:test';
import type { CallerCommandRequest, Command, Run, ServerInfo } from '@kite-ai/client';
import { ClientError, canonicalCallerCommandRequest, createClient } from '@kite-ai/client';
import { callerTextDigest, NativeCallerJournal } from '../../electron/caller-journal';
import { NativeCaller } from '../../electron/native-caller';
import { decodeNativeRequest } from '../../electron/native-ipc';
import type { NativeBackgroundPage } from '../../src/background-bridge';
import { composeDirectOffice } from '../../src/browser-annotation-content';
import { decodeNativeEvent, type NativeRequest, type NativeState } from '../../src/native-bridge';
import { backgroundItem } from '../background-item.fixture';
import { memoryPrivateData } from '../private-data.fixture';
import { attachAndSelectSession, client, waitForCallerState } from './fixture';

export function registerSubmissionTests() {
  for (const outcome of ['ready', 'switched', 'timeout'] as const) {
    test(`follow-up during a steer refresh checks the original selection before admission: ${outcome}`, async () => {
      const port = client();
      const data = memoryPrivateData();
      const entered = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      let hold = false,
        posts = 0;
      port.serverInfo!.capabilities.push('interactions');
      port.listInteractions = async (id) => {
        if (hold && id === 's') {
          entered.resolve();
          await held.promise;
        }
        return { interactions: [], nextAfterId: null, snapshotCursor: '0' };
      };
      port.getRun = async (id) => ({ id, sessionId: 's', originStoreId: 'store' }) as Run;
      port.followUp = async () => {
        posts++;
        throw new ClientError('connection_lost');
      };
      const caller = new NativeCaller(port, () => {}, data);
      try {
        const { generation } = await attachAndSelectSession(caller, 's');
        caller.scheduleSelectionRefresh(caller.observer!.signal);
        await caller.refreshing;
        hold = true;
        caller.controller.invalidateSelection();
        caller.scheduleSelectionRefresh(caller.observer!.signal);
        expect(caller.controller.snapshot).toBeUndefined();
        const submitted = caller.invoke({
          method: 'submit',
          sessionId: 's',
          generation,
          intent: {
            kind: 'input.follow_up',
            commandId: 'follow',
            expectedStoreId: 'store',
            afterRunId: 'run',
            contextSelectionId: 'selection',
            content: 'next input',
          },
        });
        await Promise.race([submitted, entered.promise]);
        expect(posts).toBe(0);
        expect(data.callers()).toHaveLength(0);
        if (outcome === 'switched')
          await caller.invoke({ method: 'select', sessionId: 'other', generation });
        if (outcome !== 'timeout') held.resolve();
        const result = await submitted;
        if (outcome === 'ready') {
          expect(posts).toBe(1);
          expect(result).toMatchObject({ phase: 'unknown' });
          expect(data.callers()).toHaveLength(1);
        } else {
          expect(result).toMatchObject({ phase: 'failed', error: 'session_view_unavailable' });
          expect(posts).toBe(0);
          expect(data.callers()).toHaveLength(0);
        }
      } finally {
        held.resolve();
        await caller.close();
      }
    });
  }

  test('global observation routes foreign metadata away from the selected View while retaining directory, descendant environment and read admission', async () => {
    const connection = client();
    connection.serverInfo!.capabilities.push('sessions');
    connection.verifyConnection = async () => connection.serverInfo!;
    const item = backgroundItem(1, true);
    item.rootSession = { ...item.rootSession, id: 's1', rootSessionId: 's1' };
    item.session = item.rootSession;
    item.execution = { ...item.execution, sessionId: 's1', rootSessionId: 's1' };
    item.childSession = { ...item.childSession!, parentSessionId: 's1', rootSessionId: 's1' };
    connection.listAllBackgroundExecutions = async () => [structuredClone(item)];
    let emit!: (sessionId: string, type?: string) => Promise<void>, reset!: () => void;
    let acknowledged = 0,
      directories = 0,
      selectedReads = 0,
      hold = false;
    let entered!: () => void, release!: () => void;
    const held = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // This SDK fixture acknowledges after the Main callback returns, matching the
    // actual Client contract without asserting HTTP/SSE decoder behavior here.
    Object.defineProperty(connection, 'lastAppliedCursor', {
      get: () => (acknowledged ? { storeId: 'store', sequence: String(acknowledged) } : undefined),
    });
    connection.observe = async (options) => {
      emit = async (sessionId, type = 'message.updated') => {
        await options.onChange({
          cursor: String(acknowledged + 1),
          sessionId,
          objectId: 'message',
          type,
          revision: '1',
          payload: null,
        } as never);
        acknowledged++;
      };
      reset = () => {
        void options.onReset?.({} as never);
      };
      await new Promise<void>((resolve) =>
        options.signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    };
    connection.listAllWorkspaces = async () => {
      directories++;
      return [];
    };
    const getView = connection.getView.bind(connection);
    connection.getView = async (id) => {
      if (id === 's1') {
        selectedReads++;
        if (hold) {
          entered();
          await gate;
          throw Error('selected_metadata_unavailable');
        }
      }
      return getView(id);
    };
    let notifications = 0;
    const notices: unknown[] = [];
    const caller = new NativeCaller(connection, (event) => {
      if (event.kind === 'changed') notifications++;
      if (event.kind === 'environment.changed') notices.push(decodeNativeEvent(event));
    });
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's1' });
      await caller.invoke({ method: 'directory', generation: 1 });
      const observed = (await caller.invoke({
        method: 'background.open',
        generation: 1,
        surface: 'environment',
        readId: 'known-descendant',
      })) as NativeBackgroundPage;
      await caller.invoke({
        method: 'background.close',
        generation: 1,
        surface: 'environment',
        readId: observed.readId,
      });
      const readsBefore = selectedReads,
        directoryBefore = directories;
      const before = caller.state();
      for (let index = 0; index < 100; index++)
        await emit(index % 2 ? 'other-root' : 'other-child');
      await Bun.sleep(150);
      expect(selectedReads).toBe(readsBefore);
      expect(caller.state().selection!.viewGeneration).toBe(before.selection!.viewGeneration);
      expect(caller.state().environmentRevision).toBe(before.environmentRevision! + 100);
      expect(caller.state().selectedEnvironmentRevision).toBe(before.selectedEnvironmentRevision);
      expect(directories).toBeGreaterThan(directoryBefore);
      expect(connection.lastAppliedCursor).toEqual({ storeId: 'store', sequence: '100' });
      await emit('child');
      expect(caller.state().selectedEnvironmentRevision).toBe(
        before.selectedEnvironmentRevision! + 1,
      );
      const beforeNotify = notifications;
      await emit('child', 'execution.running');
      expect(notifications).toBe(beforeNotify);
      expect(notices).toEqual([
        {
          kind: 'environment.changed',
          generation: 1,
          revision: before.selectedEnvironmentRevision! + 2,
        },
      ]);
      expect(caller.state().selectedEnvironmentRevision).toBe(
        before.selectedEnvironmentRevision! + 2,
      );
      expect(selectedReads).toBe(readsBefore);
      hold = true;
      await emit('s1');
      await held;
      const during = caller.state();
      expect(during.selectedEnvironmentRevision).toBe(before.selectedEnvironmentRevision! + 3);
      expect(during.selection!.permissionUnavailable).toBe(true);
      expect(during.environmentReadUnavailable).toBe(false);
      release();
      await caller.invoke({ method: 'state', generation: 1 });
      await waitForCallerState(caller, (state) => state.environmentReadUnavailable === true);
      expect(caller.state().environmentReadUnavailable).toBe(true);
      expect(caller.state().selection!.permissionUnavailable).toBe(true);
      reset();
      expect(caller.state().environmentReadUnavailable).toBe(true);
      expect(caller.state().historyEpoch).toBe(before.historyEpoch! + 1);
      expect(connection.lastAppliedCursor).toEqual({ storeId: 'store', sequence: '103' });
      expect(connection.writes).toBe(0);
    } finally {
      release();
      await caller.close();
    }
  });

  test('Native close drains an in-flight scheduled save before releasing private data ownership', async () => {
    const { ScheduledTaskRunner } = await import('../../electron/scheduled-task-runner');
    const data = memoryPrivateData(),
      port = client();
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
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      const saving = caller
        .invoke({
          method: 'scheduled.save',
          operation: 'create',
          generation,
          input: {
            id: 'new-task',
            name: 'New',
            storeId: 'store',
            workspaceId: 'w',
            modelId: 'fixed',
            prompt: 'Test',
            enabled: false,
            schedule: { frequency: 'daily', time: '09:00' },
          },
        })
        .catch((cause: unknown) => cause);
      await ready;
      let closed = false;
      const closing = caller.close().then(() => {
        closed = true;
      });
      await Bun.sleep(0);
      expect(closed).toBe(false);
      expect(data.scheduledTasks()).toHaveLength(0);
      release();
      await saving;
      await closing;
      expect(closed).toBe(true);
      expect(data.scheduledTasks()).toHaveLength(1);
      const settled = JSON.stringify(data.scheduledTasks());
      await Bun.sleep(0);
      expect(JSON.stringify(data.scheduledTasks())).toBe(settled);
    } finally {
      release();
      await caller.close();
    }
  });

  test('Native state forwards current compression progress from the public View and never persists a missing progress as completion', async () => {
    const connection = client();
    const getView = connection.getView.bind(connection);
    connection.getView = async (id) => ({
      ...(await getView(id)),
      compressionProgress: {
        runId: 'compressing-run',
        originStoreId: 'store',
        phase: 'summarizing',
      },
    });
    const caller = new NativeCaller(connection, () => {}, memoryPrivateData());
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'compression-session' });
      expect(caller.state().selection?.compressionProgress).toEqual({
        runId: 'compressing-run',
        originStoreId: 'store',
        phase: 'summarizing',
      });
      connection.getView = async () => {
        throw Error('compression_view_unavailable');
      };
      await expect(caller.invoke({ method: 'permission.refresh', generation: 1 })).rejects.toThrow(
        'compression_view_unavailable',
      );
      expect(caller.state().selection?.compressionProgress).toBeUndefined();
      connection.getView = getView;
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'cold-session' });
      expect(caller.state().selection?.compressionProgress).toBeUndefined();
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('retrying an original Native activation after a lost reconciliation response reads without another POST', async () => {
    expect(
      decodeNativeRequest({ method: 'select', generation: 1, sessionId: 's', activationId: 1 }),
    ).toMatchObject({ activationId: 1 });
    expect(() =>
      decodeNativeRequest({ method: 'select', generation: 1, sessionId: 's', activationId: -1 }),
    ).toThrow('invalid_native_request');
    const identity: ServerInfo = {
      profile: { dataRoot: '/chosen/data', name: 'native', accessKey: 'native-profile' },
      instanceId: 'native-instance',
      buildId: 'native-build',
      apiMajor: 1,
      capabilities: ['events', 'sessions', 'commands', 'session_reconciliation'],
      dataAvailability: 'available',
      storeId: 'store',
    };
    let posts = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/v1/server') return Response.json(identity);
        if (request.method === 'POST' && path.endsWith('/reconcile')) {
          posts++;
          return Response.json(
            { code: 'service_unavailable', message: 'lost original response' },
            { status: 503 },
          );
        }
        return new Response(null, { status: 404 });
      },
    });
    const connection = createClient({
      endpoint: server.url.href,
      token: 'native-token',
      bootstrap: identity,
      expected: {
        profile: identity.profile,
        instanceId: identity.instanceId,
        buildId: identity.buildId,
        apiMajor: 1,
        requiredCapabilities: ['sessions'],
      },
    });
    const original = client();
    connection.getView = async (id) => {
      const view = await original.getView(id);
      return { ...view, session: { ...view.session, ownerGeneration: '0' } };
    };
    connection.observe = original.observe;
    await connection.connect();
    const caller = new NativeCaller(connection, () => {});
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await expect(
        caller.invoke({ method: 'select', generation, sessionId: 's', activationId: 1 }),
      ).rejects.toThrow();
      expect(posts).toBe(1);
      const before = caller.state().selection?.viewSelection;
      const refreshed = (await caller.invoke({
        method: 'select',
        generation,
        sessionId: 's',
        activationId: 1,
      })) as NativeState;
      expect(refreshed.selection?.session.id).toBe('s');
      expect(refreshed.selection?.viewSelection).toBe(before);
      expect(posts).toBe(1);
      await expect(
        caller.invoke({ method: 'select', generation, sessionId: 'other', activationId: 1 }),
      ).rejects.toMatchObject({ code: 'native_selection_changed' });
      expect(posts).toBe(1);
    } finally {
      await caller.close();
      server.stop(true);
    }
  });

  test('a held original activation read cannot clear a later Session permission failure', async () => {
    const port = client();
    port.serverInfo!.capabilities.push('session_reconciliation');
    const getView = port.getView.bind(port);
    let hold = false,
      entered!: () => void,
      release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    port.reconcileSessionState = async (id) => {
      if (id === 'later') throw Error('later_reconciliation_unavailable');
      return getView(id);
    };
    port.getView = async (id) => {
      if (id === 'original' && hold) {
        entered();
        await gate;
      }
      return getView(id);
    };
    const caller = new NativeCaller(port, () => {});
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'select', generation, sessionId: 'original', activationId: 1 });
      hold = true;
      const pending = caller.invoke({
        method: 'select',
        generation,
        sessionId: 'original',
        activationId: 1,
      });
      const rejected = pending.then(
        () => undefined,
        (cause) => cause,
      );
      await started;
      await expect(
        caller.invoke({ method: 'select', generation, sessionId: 'later', activationId: 2 }),
      ).rejects.toThrow('later_reconciliation_unavailable');
      expect(caller.state().selection?.permissionUnavailable).toBe(true);
      release();
      expect(await rejected).toMatchObject({ code: 'native_selection_changed' });
      expect(caller.state().selection?.session.id).toBe('later');
      expect(caller.state().selection?.permissionUnavailable).toBe(true);
    } finally {
      release();
      await caller.close();
    }
  });

  test('only a first steer POST explicitly refusing a stopped target rejects its durable caller identity', async () => {
    const cases = [
      {
        kind: 'input.steer',
        code: 'input_target_stopped',
        status: 409,
        cold: false,
        expected: 'rejected',
      },
      {
        kind: 'input.steer',
        code: 'input_target_stopped',
        status: 500,
        cold: false,
        expected: 'unknown',
      },
      {
        kind: 'input.steer',
        code: 'input_target_stopped',
        status: undefined,
        cold: false,
        expected: 'unknown',
      },
      {
        kind: 'input.steer',
        code: 'another_failure',
        status: 409,
        cold: false,
        expected: 'unknown',
      },
      {
        kind: 'input.follow_up',
        code: 'input_target_stopped',
        status: 409,
        cold: false,
        expected: 'unknown',
      },
      {
        kind: 'input.steer',
        code: 'input_target_stopped',
        status: 404,
        cold: true,
        expected: 'unknown',
      },
    ] as const;
    for (const item of cases) {
      const port = client(),
        data = memoryPrivateData();
      const failure = new ClientError(item.code, item.code, item.status);
      port.getRun = async (id) => ({ id, sessionId: 's', originStoreId: 'store' }) as Run;
      let writes = 0,
        gets = 0;
      port.steer = port.followUp = async () => {
        writes++;
        throw failure;
      };
      port.getCommand = async () => {
        gets++;
        throw failure;
      };
      const journal = new NativeCallerJournal(port, data);
      const intent = {
        kind: item.kind,
        commandId: 'original',
        expectedStoreId: 'store',
        content: 'keep exact body',
        contextSelectionId: 'selection',
        ...(item.kind === 'input.steer' ? { targetRunId: 'run' } : { afterRunId: 'run' }),
      } as CallerCommandRequest;
      await journal.prepare('s', intent);
      const owner = item.cold ? new NativeCallerJournal(port, data) : journal;
      expect(await owner.submit('original').catch((error) => error)).toBe(failure);
      expect(data.callers()[0]!.phase).toBe(item.expected);
      expect(writes).toBe(item.cold ? 0 : 1);
      expect(gets).toBe(item.cold ? 1 : 0);
      expect(data.callers()[0]!.intent.request).toEqual(intent);
    }
  });

  test('Native stopped-target refusal retains failed input and draft without an unknown caller or invented Command', async () => {
    const port = client(),
      data = memoryPrivateData();
    const readDraft = data.read.bind(data);
    data.read = (scope) => ({ ...readDraft(scope), id: callerTextDigest(JSON.stringify(scope)) });
    const scope = { storeId: 'store', workspaceId: 'w', rootSessionId: 's' };
    const readId = data.readId.bind(data);
    data.readId = (id) =>
      id === callerTextDigest(JSON.stringify(scope)) ? data.read(scope) : readId(id);
    port.getRun = async (id) => ({ id, sessionId: 's', originStoreId: 'store' }) as Run;
    let writes = 0,
      gets = 0;
    port.steer = async () => {
      writes++;
      throw new ClientError('input_target_stopped', 'input_target_stopped', 409);
    };
    port.getCommand = async () => {
      gets++;
      throw new ClientError('command_missing', 'command_missing', 404);
    };
    const caller = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      await caller.invoke({
        method: 'draft.write',
        generation,
        sessionId: 's',
        revision: 0,
        content: 'keep exact body 雪🙂\r\n\n',
      });
      const result = await caller.invoke({
        method: 'submit',
        generation,
        sessionId: 's',
        intent: {
          kind: 'input.steer',
          commandId: 'original',
          expectedStoreId: 'store',
          content: 'keep exact body 雪🙂',
          targetRunId: 'run',
          contextSelectionId: 'selection',
        },
      });
      expect(result).toMatchObject({ phase: 'failed', error: 'input_target_stopped' });
      expect(result && 'command' in result).toBe(false);
      expect(caller.state().callerSubmissions).toEqual([
        expect.objectContaining({
          phase: 'rejected',
          request: expect.objectContaining({ commandId: 'original' }),
        }),
      ]);
      expect(
        await caller.invoke({ method: 'draft.read', generation, sessionId: 's' }),
      ).toMatchObject({ content: 'keep exact body 雪🙂\r\n\n', revision: 1 });
      expect(data.callers()[0]?.intent.draft).toMatchObject({
        revision: '1',
        textDigest: callerTextDigest('keep exact body 雪🙂\r\n\n'),
      });
      expect(writes).toBe(1);
      expect(gets).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('a stopped-target code during receipt verification GET does not reject an already returned steer', async () => {
    const port = client(),
      data = memoryPrivateData();
    port.getRun = async (id) => ({ id, sessionId: 's', originStoreId: 'store' }) as Run;
    const journal = new NativeCallerJournal(port, data);
    const intent = {
      kind: 'input.steer' as const,
      commandId: 'original',
      expectedStoreId: 'store',
      content: 'keep original',
      targetRunId: 'run',
      contextSelectionId: 'selection',
    };
    await journal.prepare('s', intent);
    const failure = new ClientError('input_target_stopped', 'input_target_stopped', 409);
    port.steer = async () => ({
      id: 'original',
      sessionId: 's',
      originStoreId: 'store',
      kind: 'input.steer',
      subjectId: 'local-user',
      requestDigest: callerTextDigest(canonicalCallerCommandRequest(intent)),
      status: 'accepted',
      cancelRequestedAt: null,
      receipt: null,
    });
    port.getView = async () => {
      throw failure;
    };
    expect(await journal.submit('original').catch((error) => error)).toBe(failure);
    expect(data.callers()[0]!.phase).toBe('unknown');
  });

  test('Native directory writes preserve the selected view and only retire a confirmed deleted selection', async () => {
    const connection = client();
    connection.serverInfo!.capabilities.push('sessions');
    const getView = connection.getView.bind(connection);
    const rows = new Map(
      await Promise.all(['a', 'b'].map(async (id) => [id, (await getView(id)).session] as const)),
    );
    let lostReceipt: Command | undefined;
    const writes: string[] = [];
    connection.listAllSessions = async () => [...rows.values()].filter((row) => !row.deletedAt);
    connection.getView = async (id) => ({ ...(await getView(id)), session: rows.get(id)! });
    connection.renameSession = async (id, request) => {
      writes.push(`rename:${id}`);
      const updated = { ...rows.get(id)!, title: request.title, controlRevision: '1' };
      rows.set(id, updated);
      return {
        session: updated,
        command: {
          id: request.commandId,
          originStoreId: 'store',
          sessionId: id,
          kind: 'session.rename',
          status: 'applied',
          cancelRequestedAt: null,
          receipt: { outcome: 'renamed', session: updated },
        } as Command,
      };
    };
    connection.deleteSession = async (id, request) => {
      writes.push(`delete:${id}`);
      const updated = { ...rows.get(id)!, deletedAt: 1, controlRevision: '1' };
      rows.set(id, updated);
      lostReceipt = {
        id: request.commandId,
        originStoreId: 'store',
        sessionId: id,
        kind: 'session.delete',
        status: 'applied',
        cancelRequestedAt: null,
        receipt: { outcome: 'delete_requested', stopConfirmed: false, session: updated },
      } as Command;
      throw new ClientError('network_outcome_unknown');
    };
    connection.getCommand = async (id) => {
      if (!lostReceipt) throw Error('missing delete receipt');
      expect(id).toBe(lostReceipt.id);
      return lostReceipt;
    };
    const caller = new NativeCaller(connection, () => {});
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'directory', generation });
      const selected = (await caller.invoke({
        method: 'select',
        generation,
        sessionId: 'a',
      })) as NativeState;
      const submit = async (
        sessionId: string,
        mutation: Extract<NativeRequest, { method: 'session.directory.submit' }>['mutation'],
      ) => {
        const facts = await caller.invoke({
          method: 'session.directory.observe',
          generation,
          sessionId,
        });
        if (!facts || !('observationId' in facts)) throw Error('missing directory observation');
        return caller.invoke({
          method: 'session.directory.submit',
          generation,
          observationId: facts.observationId,
          mutation,
        });
      };
      expect(await submit('b', { kind: 'rename', title: 'Renamed B' })).toMatchObject({
        submission: { phase: 'applied', sessionId: 'b' },
      });
      expect(caller.state().selection).toMatchObject({
        session: { id: 'a' },
        viewSelection: selected.selection?.viewSelection,
      });
      expect(caller.state().directory?.sessions.find(({ id }) => id === 'b')?.title).toBe(
        'Renamed B',
      );
      expect(await submit('a', { kind: 'delete' })).toMatchObject({
        submission: { phase: 'unknown', sessionId: 'a' },
      });
      expect(caller.state().selection?.session.id).toBe('a');
      expect(
        await caller.invoke({
          method: 'lookupSessionMutation',
          generation,
          commandId: lostReceipt!.id,
        }),
      ).toMatchObject({ submission: { phase: 'applied', stopConfirmed: false } });
      expect(caller.state().selection).toBeUndefined();
      expect(caller.state().directory?.sessions.map(({ id }) => id)).toEqual(['b']);
      expect(writes).toEqual(['rename:b', 'delete:a']);
    } finally {
      await caller.close();
    }
  });

  test('Native settings rejects legacy Session/project MCP management before reading a Session or dispatching effects', async () => {
    const connection = client(),
      caller = new NativeCaller(connection, () => {}, memoryPrivateData());
    let reads = 0;
    connection.getView = async () => {
      reads++;
      throw new ClientError('unexpected_session_read');
    };
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      const requests: NativeRequest[] = [
        { method: 'settings.mcp.read', generation },
        {
          method: 'settings.mcp.submit',
          generation,
          observationId: 1,
          operation: { kind: 'select', serverId: 'project', enabled: true, scope: 'workspace' },
        },
        { method: 'settings.mcp.cancel', generation, commandId: 'old-operation' },
        { method: 'settings.mcp.auth', generation, observationId: 1, serverId: 'project' },
        {
          method: 'settings.mcp.removePreview',
          generation,
          observationId: 1,
          serverId: 'project',
          scope: 'workspace',
        },
      ];
      for (const request of requests) {
        let actual: unknown;
        try {
          await caller.invoke(request);
        } catch (error) {
          actual = error;
        }
        expect((actual as ClientError).code).toBe('mcp_user_scope_required');
      }
      expect(reads).toBe(0);
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('isolated Office submit rejects forged metadata, preserves composer and journals unknown across caller reopen', async () => {
    const port = client(),
      data = memoryPrivateData();
    const target = {
      storeId: 'store',
      sessionId: 's',
      fileId: 'output',
      locator: { kind: 'delivery' as const, key: 'delivery/output' },
    };
    const context = {
      sourceHash: 'a'.repeat(64),
      selection: {
        kind: 'powerpoint' as const,
        slide: 1,
        objectPath: '/shape/1',
        text: 'Original',
      },
    };
    const output = {
      id: 'office-input',
      name: 'deck.pptx',
      ownerRunId: 'source-run',
      target,
      context,
    };
    const document = { content: 'Change only this title', outputFiles: [output] };
    const reference = {
      id: 'input-file-office',
      storeId: 'store',
      sessionId: 's',
      subjectId: 'local-user',
      scope: { kind: 'session', id: 's' },
      hash: context.sourceHash,
      size: '8',
      mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    };
    let sends = 0;
    Object.assign(port, {
      resolveOutputFile: async () => ({
        summary: {
          ...target,
          name: output.name,
          ownerRunId: output.ownerRunId,
          mediaType: reference.mediaType,
          size: reference.size,
          publishedAt: '2026-11-16T00:00:00Z',
        },
        reference,
      }),
      prepareInputFromOutput: async () => ({
        name: output.name,
        uri: 'file:///original.pptx',
        reference,
      }),
      prepareWorkingInputs: async () => ({}),
      startRun: async () => {
        sends++;
        throw new ClientError('network_error');
      },
      getCommand: async () => {
        throw new ClientError('network_error');
      },
    });
    let caller = new NativeCaller(port, () => {}, data);
    try {
      let { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      await caller.invoke({
        method: 'draft.write',
        generation,
        sessionId: 's',
        revision: 0,
        content: 'Unrelated composer text',
        outputFiles: [{ ...output, id: 'unrelated-composer-attachment' }],
      });
      const before = await caller.invoke({ method: 'draft.read', generation, sessionId: 's' });
      const originalResolve = port.resolveOutputFile;
      let releasePreparation!: () => void;
      const preparationGate = new Promise<void>((resolve) => {
        releasePreparation = resolve;
      });
      let enteredPreparation!: () => void;
      const preparationStarted = new Promise<void>((resolve) => {
        enteredPreparation = resolve;
      });
      port.resolveOutputFile = async (...args) => {
        enteredPreparation();
        await preparationGate;
        return originalResolve(...args);
      };
      const pendingPreparation = caller.invoke({
        method: 'input.files.fromOutput',
        generation,
        id: 'released-while-pending',
        target,
        context,
      });
      await preparationStarted;
      await caller.invoke({
        method: 'input.files.release',
        generation,
        id: 'released-while-pending',
      });
      releasePreparation();
      await expect(pendingPreparation).rejects.toMatchObject({ code: 'native_file_missing' });
      port.resolveOutputFile = originalResolve;
      // A composer attachment remains live while transient inline staging exceeds
      // the total concurrent budget over its lifetime without exhausting it.
      for (let index = 0; index < 140; index++) {
        const id = `temporary-office-${index}`;
        await caller.invoke({ method: 'input.files.fromOutput', generation, id, target, context });
        await caller.invoke({ method: 'input.files.release', generation, id });
      }
      await caller.invoke({
        method: 'input.files.fromOutput',
        generation,
        id: output.id,
        target,
        context,
      });
      const submit = (officeDocument: typeof document, commandId = 'inline-command') =>
        caller.invoke({
          method: 'submit',
          generation,
          sessionId: 's',
          fileIds: [output.id],
          officeDocument,
          intent: {
            kind: 'run.start',
            commandId,
            expectedStoreId: 'store',
            content: composeDirectOffice(officeDocument),
          },
        });
      for (const file of [
        { ...output, name: 'forged.pptx' },
        { ...output, context: { ...context, sourceHash: 'b'.repeat(64) } },
        {
          ...output,
          context: { ...context, selection: { ...context.selection, text: 'Forged selection' } },
        },
      ])
        await expect(submit({ ...document, outputFiles: [file] })).rejects.toMatchObject({
          code: 'output_draft_mismatch',
        });
      await expect(
        caller.invoke({
          method: 'submit',
          generation,
          sessionId: 's',
          fileIds: [output.id],
          officeDocument: document,
          intent: {
            kind: 'run.start',
            commandId: 'forged-extra-file',
            expectedStoreId: 'store',
            content: composeDirectOffice(document),
            files: [
              { name: 'injected.pptx', uri: 'file:///other.pptx', reference: reference as never },
            ],
          },
        }),
      ).rejects.toMatchObject({ code: 'output_draft_mismatch' });
      expect(sends).toBe(0);
      await submit(document);
      await caller.invoke({ method: 'input.files.release', generation, id: output.id });
      expect(sends).toBe(1);
      expect(data.callers()[0]?.phase).toBe('unknown');
      expect(data.callers()[0]?.intent.draft).toBeUndefined();
      expect(data.callers()[0]?.intent.request).toMatchObject({
        content: composeDirectOffice(document),
      });
      expect(await caller.invoke({ method: 'draft.read', generation, sessionId: 's' })).toEqual(
        before,
      );
      await caller.close();
      caller = new NativeCaller(port, () => {}, data);
      ({ generation } = (await caller.invoke({ method: 'attach' })) as NativeState);
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      await expect(submit(document, 'second-command')).rejects.toMatchObject({
        code: 'caller_clear_unconfirmed',
      });
      expect(sends).toBe(1);
      expect(await caller.invoke({ method: 'draft.read', generation, sessionId: 's' })).toEqual(
        before,
      );
    } finally {
      await caller.close();
    }
  });

  test('local PDF source guard rejects during prepare before persistence and cold recovery cannot dispatch it', async () => {
    const port = client(),
      data = memoryPrivateData();
    let valid = true,
      sends = 0;
    const getView = port.getView.bind(port);
    port.getView = async (...args) => {
      const result = await getView(...args);
      valid = false;
      return result;
    };
    port.startRun = async () => {
      sends++;
      throw Error('must_not_dispatch');
    };
    const journal = new NativeCallerJournal(port, data);
    const intent = {
      kind: 'run.start' as const,
      commandId: 'local-pdf',
      expectedStoreId: 'store',
      content: 'Main original reference',
    };
    await expect(
      journal.prepare('s', intent, undefined, async () => {
        if (!valid) throw Error('local_preview_changed');
      }),
    ).rejects.toThrow('local_preview_changed');
    expect(data.callers()).toEqual([]);
    const cold = new NativeCallerJournal(port, data);
    expect(() => cold.submit(intent.commandId)).toThrow('caller_intent_missing');
    expect(sends).toBe(0);
  });

  test('local PDF prepare guard throws without a row and cannot replace an existing unknown intent', async () => {
    const port = client(),
      data = memoryPrivateData(),
      journal = new NativeCallerJournal(port, data);
    const intent = {
      kind: 'run.start' as const,
      commandId: 'local-pdf-guard',
      expectedStoreId: 'store',
      content: 'Main original reference',
    };
    await expect(
      journal.prepare('s', intent, undefined, () => {
        throw Error('scope_revoked');
      }),
    ).rejects.toThrow('scope_revoked');
    expect(data.callers()).toEqual([]);
    let checks = 0;
    await journal.prepare('s', intent, undefined, async () => {
      checks++;
    });
    expect(checks).toBe(1);
    let sends = 0;
    port.startRun = async () => {
      sends++;
      throw new ClientError('network_error');
    };
    await expect(journal.submit(intent.commandId)).rejects.toThrow();
    const previous = structuredClone(data.callers());
    expect(previous[0]?.phase).toBe('unknown');
    await expect(
      journal.prepare('s', intent, undefined, async () => {
        throw Error('source_changed');
      }),
    ).rejects.toThrow('source_changed');
    expect(data.callers()).toEqual(previous);
    expect(sends).toBe(1);
  });

  test('local PDF submit journals the Main selection image once without consuming the composer', async () => {
    const port = client(),
      data = memoryPrivateData();
    let sends = 0,
      guards = 0,
      uploads = 0;
    const selectionImage = Buffer.from('the verified crop');
    const reference = {
      id: 'crop',
      storeId: 'store',
      sessionId: 's',
      subjectId: 'local-user',
      scope: { kind: 'session' as const, id: 's' },
      hash: 'a'.repeat(64),
      size: String(selectionImage.length),
      mediaType: 'image/png' as const,
    };
    port.uploadInputImage = async (sessionId, input) => {
      uploads++;
      expect(sessionId).toBe('s');
      expect(input).toMatchObject({
        data: selectionImage.toString('base64'),
        expectedStoreId: 'store',
        name: 'PDF 选区.png',
        mediaType: 'image/png',
      });
      return { name: input.name, reference };
    };
    port.startRun = async () => {
      sends++;
      throw new ClientError('network_error');
    };
    const caller = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      await caller.invoke({
        method: 'draft.write',
        generation,
        sessionId: 's',
        revision: 0,
        content: 'Unrelated composer',
      });
      const before = await caller.invoke({ method: 'draft.read', generation, sessionId: 's' });
      const request = {
        method: 'localPreview.submit' as const,
        generation,
        sessionId: 's',
        handleId: 'handle',
        previewId: 'preview',
        requestId: 'request',
        intent: {
          kind: 'run.start' as const,
          commandId: 'local-pdf-once',
          expectedStoreId: 'store',
          content: 'renderer-forged-path',
        },
      };
      expect(
        await caller.submitLocalPreview(
          request,
          'Main trusted original reference',
          async () => {
            guards++;
          },
          { image: selectionImage },
        ),
      ).toMatchObject({ phase: 'unknown' });
      expect(guards).toBe(2);
      expect(sends).toBe(1);
      expect(uploads).toBe(1);
      expect(data.callers()[0]?.intent.request).toMatchObject({
        content: 'Main trusted original reference',
        images: [{ name: 'PDF 选区.png', reference }],
      });
      expect(data.callers()[0]?.intent.request).not.toHaveProperty('files');
      expect(await caller.invoke({ method: 'draft.read', generation, sessionId: 's' })).toEqual(
        before,
      );
      await expect(
        caller.submitLocalPreview(request, 'Main trusted original reference', async () => {}, {
          image: selectionImage,
        }),
      ).rejects.toThrow('caller_clear_unconfirmed');
      expect(sends).toBe(1);
      expect(uploads).toBe(1);
    } finally {
      await caller.close();
    }
  });

  test('uploaded Office request prepares a fresh input from the verified attachment bytes', async () => {
    const port = client();
    const data = memoryPrivateData();
    const bytes = Buffer.from('verified uploaded Office bytes');
    const file = {
      name: 'uploaded.xlsx',
      uri: 'file:///fixture/uploaded.xlsx',
      reference: {
        id: 'input-file-for-edit',
        storeId: 'store',
        sessionId: 's',
        subjectId: 'local-user',
        scope: { kind: 'session' as const, id: 's' },
        hash: 'a'.repeat(64),
        size: String(bytes.length),
        mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    };
    let workingCopyPrepared = false;
    let imported = false;
    let sends = 0;
    let checks = 0;
    port.uploadInputFile = async (sessionId, input, content) => {
      expect(sessionId).toBe('s');
      expect(input).toMatchObject({
        expectedStoreId: 'store',
        name: file.name,
        hash: file.reference.hash,
      });
      expect(input.id).toMatch(/^[0-9a-f]{64}$/);
      expect(content).toEqual(bytes);
      imported = true;
      return file;
    };
    port.prepareWorkingInputs = async (input) => {
      expect(imported).toBe(true);
      expect(input).toEqual({
        expectedStoreId: 'store',
        targetSessionId: 's',
        commandId: 'uploaded-edit',
        files: [file],
      });
      workingCopyPrepared = true;
      return { files: [file] };
    };
    port.startRun = async (_sessionId, input) => {
      expect(workingCopyPrepared).toBe(true);
      expect(checks).toBe(2);
      expect(input.files).toEqual([file]);
      expect(input.content).toBe('修改上传文件的 A1');
      sends++;
      throw new ClientError('network_error');
    };
    const caller = new NativeCaller(port, () => {}, data);
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as NativeState;
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      const request = {
        method: 'localPreview.submit' as const,
        generation,
        sessionId: 's',
        handleId: 'handle',
        previewId: 'preview',
        requestId: 'request',
        intent: {
          kind: 'run.start' as const,
          commandId: 'uploaded-edit',
          expectedStoreId: 'store',
          content: 'ignored',
        },
      };
      expect(
        await caller.submitLocalPreview(
          request,
          '修改上传文件的 A1',
          async () => {
            checks++;
          },
          {
            upload: {
              name: file.name,
              mediaType: file.reference.mediaType,
              size: file.reference.size,
              sourceHash: file.reference.hash,
              read: async () => bytes,
            },
          },
        ),
      ).toMatchObject({ phase: 'unknown' });
      expect(sends).toBe(1);
      expect(data.callers()[0]?.intent.request).toMatchObject({ files: [file] });
    } finally {
      await caller.close();
    }
  });
}
