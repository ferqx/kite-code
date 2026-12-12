import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { AgentClient, Message, ModelOutputSnapshot, ServerInfo } from '@kite-ai/client';
import { ClientError, createClient } from '@kite-ai/client';
import { NativeCaller } from '../../electron/native-caller';
import { decodeNativeRequest } from '../../electron/native-ipc';
import type {
  NativeBackgroundChildChunk,
  NativeBackgroundChildOpen,
  NativeBackgroundPage,
} from '../../src/background-bridge';
import type { NativeState } from '../../src/native-bridge';
import { backgroundItem } from '../background-item.fixture';
import { sessionChange } from '../native-change.fixture';
import { memoryPrivateData } from '../private-data.fixture';
import { client, ordinaryJournal, waitForCallerState } from './fixture';

export function registerJournalTests() {
  test('Native ordinary journal cold lookup confirms the exact derived business Run for every original input kind', async () => {
    for (const kind of ['run.start', 'input.follow_up', 'input.steer'] as const) {
      const f = await ordinaryJournal(kind);
      try {
        for (let lookup = 0; lookup < 2; lookup++) {
          expect(await f.journal.lookup(f.request.commandId)).toEqual(f.command);
          expect(f.data.callers()[0]).toEqual({ ...f.prepared, phase: 'applied' });
        }
        expect(f.reads).toEqual(
          Array.from({ length: 2 }, () => [
            'command:public-input',
            'run:business-run',
            'command:business',
          ]).flat(),
        );
        expect(f.writes()).toBe(0);
      } finally {
        f.data.close();
      }
    }
  });

  test('Native ordinary journal accepts applied same-Run human supplements with the original Run origin', async () => {
    const f = await ordinaryJournal('input.steer');
    try {
      f.business.kind = 'input.steer';
      f.business.receipt = { runId: 'original-run' };
      f.command.receipt = {
        outcome: 'human_input_applied',
        businessCommandId: 'business',
        sourceCommandId: 'business',
        runId: 'original-run',
      };
      expect(await f.journal.lookup(f.request.commandId)).toEqual(f.command);
      expect(f.data.callers()[0]!.phase).toBe('applied');
      expect(f.writes()).toBe(0);
    } finally {
      f.data.close();
    }
  });

  test('Native ordinary journal preserves null business Run observations and accepted unresolved inputs', async () => {
    for (const outcome of ['human_input_observed', 'human_input_unresolved', 'control'] as const) {
      const f = await ordinaryJournal('input.steer');
      try {
        f.run.originCommandId = 'processing-command';
        f.command.status = outcome === 'human_input_unresolved' ? 'accepted' : 'applied';
        f.command.receipt = {
          outcome: outcome === 'control' ? 'human_input_observed' : outcome,
          runId: null,
          businessCommandId: null,
          humanInputCommandId: 'raw-input',
          decisionCommandId: 'decision',
          ...(outcome === 'control'
            ? {}
            : {
                observation: {
                  runId: f.run.id,
                  executionId: 'processing-model',
                  messageId: 'processing-message',
                  answer: outcome === 'human_input_observed' ? '真实观察' : null,
                  clarification: outcome === 'human_input_unresolved' ? '请澄清原输入' : null,
                },
              }),
        };
        expect(await f.journal.lookup(f.request.commandId)).toEqual(f.command);
        expect(f.data.callers()[0]!.phase).toBe(f.command.status);
        expect(f.reads.includes('command:business')).toBe(false);
        expect(f.reads.includes('execution:processing-model')).toBe(
          outcome === 'human_input_observed',
        );
        expect(f.writes()).toBe(0);
      } finally {
        f.data.close();
      }
    }
  });

  test('Native ordinary journal rejects foreign, unapplied, or forged public and business bindings without replay', async () => {
    const changes: ((f: Awaited<ReturnType<typeof ordinaryJournal>>) => void)[] = [
      (f) => {
        f.command.id = 'foreign';
      },
      (f) => {
        f.command.requestDigest = 'foreign';
      },
      (f) => {
        f.command.subjectId = 'foreign';
      },
      (f) => {
        f.business.originStoreId = 'foreign';
      },
      (f) => {
        f.business.sessionId = 'foreign';
      },
      (f) => {
        f.business.subjectId = 'foreign';
      },
      (f) => {
        f.business.status = 'accepted';
      },
      (f) => {
        f.business.receipt = { runId: 'foreign' };
      },
      (f) => {
        f.run.originCommandId = 'foreign';
      },
      (f) => {
        f.run.sessionId = 'foreign';
      },
      (f) => {
        f.command.receipt = { ...(f.command.receipt as object), sourceCommandId: 'foreign' };
      },
      (f) => {
        const getView = f.port.getView.bind(f.port);
        f.port.getView = async (id) => {
          const view = await getView(id);
          return { ...view, session: { ...view.session, workspaceId: 'foreign' } };
        };
      },
    ];
    for (const change of changes) {
      const f = await ordinaryJournal();
      try {
        change(f);
        await expect(f.journal.lookup(f.request.commandId)).rejects.toThrow();
        expect(f.data.callers()[0]).toEqual({ ...f.prepared, phase: 'unknown' });
        expect(f.writes()).toBe(0);
      } finally {
        f.data.close();
      }
    }
  });

  test('Native ordinary journal retains original target and context selection checks for legacy technical steer', async () => {
    for (const invalid of ['target', 'selection'] as const) {
      const f = await ordinaryJournal('input.steer');
      try {
        f.command.receipt = {
          runId: invalid === 'target' ? 'business-run' : 'original-run',
          contextSelectionId: invalid === 'selection' ? 'foreign' : 'selection',
        };
        await expect(f.journal.lookup(f.request.commandId)).rejects.toThrow();
        expect(f.data.callers()[0]!.phase).toBe('unknown');
        expect(f.writes()).toBe(0);
      } finally {
        f.data.close();
      }
    }
  });

  test.each([
    'session.updated',
    'execution.finished',
  ] as const)('environment child and directory reads survive held %s while stop stays unavailable; revocation drops the read leases', async (changeType) => {
    for (const invalidation of ['select', 'reset', 'failure', 'permission', 'workspace'] as const) {
      const connection = client();
      const cancellations: string[] = [];
      for (const method of ['cancelCommand', 'cancelRun', 'cancelExecution', 'cancelSession'])
        Object.assign(connection, {
          [method]: async () => {
            cancellations.push(method);
            throw Error('reading_must_not_cancel_execution');
          },
        });
      const item = backgroundItem(1, true);
      connection.serverInfo!.capabilities.push('sessions');
      connection.verifyConnection = async () => connection.serverInfo!;
      connection.listAllBackgroundExecutions = async () => [structuredClone(item)];
      connection.listBackgroundExecutions = async () =>
        ({ items: [structuredClone(item)] }) as Awaited<
          ReturnType<AgentClient['listBackgroundExecutions']>
        >;
      connection.getExecution = async (id) =>
        ({ id, sessionId: 'root', originStoreId: 'store', parentExecutionId: null }) as Awaited<
          ReturnType<AgentClient['getExecution']>
        >;
      let notify!: () => void;
      let reset!: () => void;
      let changePermission!: () => void;
      let removeWorkspace!: () => void;
      connection.observe = async (options) => {
        notify = () => void options.onChange?.({ ...sessionChange('root'), type: changeType });
        reset = () => void options.onReset?.({} as never);
        changePermission = () =>
          void options.onChange?.({
            ...sessionChange('root', '2'),
            type: 'host_control.changed',
            payload: {
              kind: 'permission.mode',
              scope: 'session:root',
              receipt: { status: 'applied' },
            },
          });
        removeWorkspace = () =>
          void options.onChange?.({
            ...sessionChange(null, '2'),
            objectId: 'w',
            type: 'workspace.removed',
          });
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      };
      const originalView = connection.getView.bind(connection);
      let holdParent = false;
      let parentEntered!: () => void;
      let releaseParent!: () => void;
      const parentStarted = new Promise<void>((resolve) => {
        parentEntered = resolve;
      });
      const parentGate = new Promise<void>((resolve) => {
        releaseParent = resolve;
      });
      connection.getView = async (id) => {
        if (id === 'root' && holdParent) {
          parentEntered();
          await parentGate;
          if (invalidation === 'failure') throw Error('parent_refresh_failed');
        }
        const view = await originalView(id);
        return id === 'child'
          ? { ...view, session: { ...item.childSession!, nextSeq: '1' } }
          : view;
      };
      const message = {
        id: 'child-message',
        sessionId: 'child',
        runId: null,
        seq: '1',
        role: 'user',
        status: 'complete',
        content: 'retained child reading',
      } as Message;
      let holdChild = false;
      let childEntered!: () => void;
      let releaseChild!: () => void;
      const childStarted = new Promise<void>((resolve) => {
        childEntered = resolve;
      });
      const childGate = new Promise<void>((resolve) => {
        releaseChild = resolve;
      });
      connection.listMessages = async (_id, options) => {
        if (holdChild) {
          childEntered();
          // Deliberately ignore cancellation until released, to exercise late-result rejection.
          await childGate;
        }
        return options?.afterSeq === '0' ? [message] : [];
      };
      const heldRefreshNotifications: unknown[] = [];
      const caller = new NativeCaller(connection, (event) => {
        if (event.kind !== 'changed' || !holdParent) return;
        const state = caller.state();
        heldRefreshNotifications.push({
          viewLoading: state.selection?.viewLoading,
          permissionUnavailable: state.selection?.permissionUnavailable,
          environmentReadUnavailable: state.environmentReadUnavailable,
        });
      });
      const surface = { generation: 1, surface: 'environment' as const };
      const beforeParent = async <T>(promise: Promise<T>) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(Error('environment_waited_for_parent_refresh')),
                1000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      };
      try {
        await caller.invoke({ method: 'attach' });
        await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
        const directory = (await caller.invoke({
          ...surface,
          method: 'background.open',
          readId: 'initial-environment',
        })) as NativeBackgroundPage;
        await caller.invoke({ ...surface, method: 'background.close', readId: directory.readId });
        const opened = (await caller.invoke({
          ...surface,
          method: 'background.child.open',
          observationId: directory.observationId,
          executionId: item.execution.id,
          readId: 'fixed-child',
        })) as NativeBackgroundChildOpen;
        expect(opened.childSessionId).toBe('child');
        holdParent = true;
        notify();
        await beforeParent(parentStarted);
        expect(heldRefreshNotifications).toContainEqual({
          viewLoading: true,
          permissionUnavailable: true,
          environmentReadUnavailable: false,
        });
        const firstChunk = await beforeParent(
          caller.invoke({
            ...surface,
            method: 'background.child.read',
            readId: opened.readId,
            offset: 0,
            limit: 1,
          }),
        );
        expect(firstChunk).toMatchObject({ kind: 'background.child.chunk', nextOffset: 1 });
        const duringRefresh = (await beforeParent(
          caller.invoke({ ...surface, method: 'background.open', readId: 'during-refresh' }),
        )) as NativeBackgroundPage;
        expect(duringRefresh).toMatchObject({
          rootSessionId: 'root',
          entries: [{ execution: { id: 'job-1' } }],
        });
        await expect(
          caller.invoke({
            ...surface,
            method: 'background.stop',
            observationId: duringRefresh.observationId,
            executionId: item.execution.id,
            commandId: 'stop-while-root-refreshes',
          }),
        ).rejects.toThrow('background_stop_unavailable');
        await caller.invoke({
          ...surface,
          method: 'background.close',
          readId: duringRefresh.readId,
        });
        holdChild = true;
        const late = caller.invoke({
          ...surface,
          method: 'background.child.open',
          observationId: duringRefresh.observationId,
          executionId: item.execution.id,
          readId: 'late-child',
        });
        const lateResult = late.then(
          () => undefined,
          (error: unknown) => error,
        );
        await beforeParent(childStarted);
        if (invalidation === 'select')
          await caller.invoke({ method: 'select', generation: 1, sessionId: 'other-root' });
        else if (invalidation === 'reset') reset();
        else if (invalidation === 'permission') {
          changePermission();
          expect(caller.state().environmentReadUnavailable).toBe(true);
        } else if (invalidation === 'workspace') {
          removeWorkspace();
          expect(caller.state().environmentReadUnavailable).toBe(true);
        } else {
          releaseParent();
          await caller.invoke({ method: 'state', generation: 1 });
          await waitForCallerState(caller, (state) => state.environmentReadUnavailable === true);
          expect(caller.state().selection?.permissionUnavailable).toBe(true);
        }
        await expect(
          caller.invoke({
            ...surface,
            method: 'background.child.read',
            readId: opened.readId,
            offset: 1,
            limit: 1,
          }),
        ).rejects.toThrow();
        releaseChild();
        expect(await lateResult).toBeInstanceOf(Error);
        expect(caller.state().selection?.session.id).toBe(
          invalidation === 'select' ? 'other-root' : 'root',
        );
        expect(connection.writes).toBe(0);
        expect(cancellations).toEqual([]);
      } finally {
        releaseParent();
        releaseChild();
        await caller.close();
      }
    }
  });
  for (const refresh of ['automatic', 'permission'] as const)
    test(
      refresh +
        ' refresh failure releases environment reads without Renderer close and requires a new observation after recovery',
      async () => {
        const deferred = () => {
          let resolve!: () => void;
          const promise = new Promise<void>((done) => {
            resolve = done;
          });
          return { promise, resolve };
        };
        const childStarted = deferred(),
          childGate = deferred(),
          directoryStarted = deferred(),
          directoryGate = deferred();
        const connection = client(),
          item = backgroundItem(1, true),
          cancellations: string[] = [];
        for (const method of ['cancelCommand', 'cancelRun', 'cancelExecution', 'cancelSession'])
          Object.assign(connection, {
            [method]: async () => {
              cancellations.push(method);
              throw Error('reading_must_not_cancel_execution');
            },
          });
        connection.serverInfo!.capabilities.push('sessions');
        connection.verifyConnection = async () => connection.serverInfo!;
        connection.listBackgroundExecutions = async () =>
          ({ items: [structuredClone(item)] }) as Awaited<
            ReturnType<AgentClient['listBackgroundExecutions']>
          >;
        connection.getExecution = async (id) =>
          ({ id, sessionId: 'root', originStoreId: 'store', parentExecutionId: null }) as Awaited<
            ReturnType<AgentClient['getExecution']>
          >;
        let notify!: () => void;
        connection.observe = async (options) => {
          notify = () => void options.onChange?.(sessionChange('root'));
          await new Promise<void>((resolve) =>
            options.signal!.addEventListener('abort', () => resolve(), { once: true }),
          );
        };
        const messages = [
          {
            id: 'child-message',
            sessionId: 'child',
            runId: null,
            seq: '1',
            role: 'user',
            status: 'complete',
            content: 'retained child reading',
          } as Message,
        ];
        const originalView = connection.getView.bind(connection);
        let failParent = false,
          holdChild = false,
          holdDirectory = false;
        let childSignal: AbortSignal | undefined, directorySignal: AbortSignal | undefined;
        connection.getView = async (id) => {
          if (id === 'root' && failParent) throw Error('parent_refresh_failed');
          const view = await originalView(id);
          return id === 'child'
            ? { ...view, session: { ...item.childSession!, nextSeq: String(messages.length) } }
            : view;
        };
        connection.listMessages = async (_id, options) => {
          if (holdChild) {
            childSignal = options?.signal;
            childStarted.resolve();
            // Keep the request alive even after abort, including through recovery.
            await childGate.promise;
          }
          return messages.filter(
            (message) => BigInt(message.seq) > BigInt(options?.afterSeq ?? '0'),
          );
        };
        connection.listAllBackgroundExecutions = async (options) => {
          if (holdDirectory) {
            directorySignal = options?.signal;
            directoryStarted.resolve();
            await directoryGate.promise;
          }
          return [structuredClone(item)];
        };
        const caller = new NativeCaller(connection, () => {}),
          surface = { generation: 1, surface: 'environment' as const };
        try {
          await caller.invoke({ method: 'attach' });
          await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
          const directory = (await caller.invoke({
            ...surface,
            method: 'background.open',
            readId: 'initial-directory',
          })) as NativeBackgroundPage;
          await caller.invoke({ ...surface, method: 'background.close', readId: directory.readId });
          const childRequest = {
            ...surface,
            method: 'background.child.open' as const,
            observationId: directory.observationId,
            executionId: item.execution.id,
          };
          await caller.invoke({ ...childRequest, readId: 'ready-child' });
          holdChild = true;
          const lateChild = caller
            .invoke({ ...childRequest, readId: 'held-child' })
            .catch((error) => error);
          await childStarted.promise;
          holdDirectory = true;
          const lateDirectory = caller
            .invoke({ ...surface, method: 'background.open', readId: 'held-directory' })
            .catch((error) => error);
          await directoryStarted.promise;
          expect(childSignal?.aborted).toBe(false);
          expect(directorySignal?.aborted).toBe(false);
          failParent = true;
          if (refresh === 'automatic') {
            notify();
            await caller.invoke({ method: 'state', generation: 1 });
            await waitForCallerState(caller, (state) => state.environmentReadUnavailable === true);
          } else
            await expect(
              caller.invoke({ method: 'permission.refresh', generation: 1 }),
            ).rejects.toThrow('parent_refresh_failed');
          expect(caller.state().environmentReadUnavailable).toBe(true);
          expect(childSignal?.aborted).toBe(true);
          expect(directorySignal?.aborted).toBe(true);
          holdDirectory = false;
          await expect(
            caller.invoke({
              ...surface,
              method: 'background.open',
              readId: 'unavailable-directory',
            }),
          ).rejects.toThrow('background_unavailable');
          failParent = holdChild = holdDirectory = false;
          messages.push({
            ...messages[0]!,
            id: 'new-child-message',
            seq: '2',
            content: 'fresh child reading',
          });
          await caller.invoke({ method: 'permission.refresh', generation: 1 });
          expect(caller.state().environmentReadUnavailable).toBe(false);
          // Recovery alone cannot revive a completed wire body or the previous observation.
          await expect(
            caller.invoke({
              ...surface,
              method: 'background.child.read',
              readId: 'ready-child',
              offset: 0,
              limit: 1,
            }),
          ).rejects.toThrow('background_read_missing');
          await expect(
            caller.invoke({ ...childRequest, readId: 'unverified-recovery' }),
          ).rejects.toThrow('background_observation_changed');
          const recovered = (await caller.invoke({
            ...surface,
            method: 'background.open',
            readId: 'recovered-directory',
          })) as NativeBackgroundPage;
          expect(recovered.observationId).toBeGreaterThan(directory.observationId);
          const opened = (await caller.invoke({
            ...childRequest,
            observationId: recovered.observationId,
            readId: 'recovered-child',
          })) as NativeBackgroundChildOpen;
          childGate.resolve();
          directoryGate.resolve();
          expect(await lateChild).toBeInstanceOf(Error);
          expect(await lateDirectory).toBeInstanceOf(Error);
          await expect(
            caller.invoke({
              ...surface,
              method: 'background.child.read',
              readId: 'held-child',
              offset: 0,
              limit: 1,
            }),
          ).rejects.toThrow('background_read_missing');
          const chunk = (await caller.invoke({
            ...surface,
            method: 'background.child.read',
            readId: opened.readId,
            offset: 0,
            limit: 65536,
          })) as NativeBackgroundChildChunk;
          expect(chunk.eof).toBe(true);
          expect(JSON.parse(Buffer.from(chunk.data, 'base64').toString()).messages).toEqual(
            messages,
          );
          expect(connection.writes).toBe(0);
          expect(cancellations).toEqual([]);
        } finally {
          childGate.resolve();
          directoryGate.resolve();
          await caller.close();
        }
      },
    );
  test('paired first admission is consumed once; standalone cached identity and reconnect still require real admission', async () => {
    const identity: ServerInfo = {
      profile: { dataRoot: '/chosen/data', name: 'native', accessKey: 'native-profile' },
      instanceId: 'native-instance',
      buildId: 'native-build',
      apiMajor: 1,
      capabilities: ['events', 'sessions'],
      dataAvailability: 'available',
      storeId: 'native-store',
    };
    let current = identity,
      admissions = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        expect(request.headers.get('authorization')).toBe('Bearer native-token');
        const path = new URL(request.url).pathname;
        if (path === '/v1/server') {
          admissions++;
          return Response.json(current);
        }
        if (path === '/v1/events')
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    `event: ready\ndata: ${JSON.stringify({ storeId: identity.storeId, replayFloor: '0', highWaterCursor: '0' })}\n\n`,
                  ),
                );
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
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
        apiMajor: identity.apiMajor,
        requiredCapabilities: ['events', 'sessions'],
      },
    });
    const callers: NativeCaller[] = [];
    try {
      await connection.connect();
      let consumed = 0;
      const paired = new NativeCaller(connection, () => {}, undefined, [], {
        client: connection,
        consume: () => ++consumed === 1,
      });
      callers.push(paired);
      await paired.invoke({ method: 'attach' });
      expect(admissions).toBe(1);
      expect(consumed).toBe(1);
      await paired.disposeNetwork();
      await paired.invoke({ method: 'attach' });
      expect(admissions).toBe(2);
      expect(consumed).toBe(1);
      await paired.close();

      // A retained serverInfo after disposal is not a new admission.
      expect(connection.serverInfo?.storeId).toBe(identity.storeId);
      const standalone = new NativeCaller(connection, () => {});
      callers.push(standalone);
      await standalone.invoke({ method: 'attach' });
      expect(admissions).toBe(3);
      current = { ...identity, storeId: 'replacement-store' };
      await expect(connection.verifyConnection()).rejects.toMatchObject({
        code: 'store_identity_mismatch',
      });
      current = { ...identity, profile: { ...identity.profile, accessKey: 'wrong-profile' } };
      await standalone.disposeNetwork();
      await expect(standalone.invoke({ method: 'attach' })).rejects.toMatchObject({
        code: 'profile_identity_mismatch',
      });
      expect(admissions).toBe(5);
      expect(consumed).toBe(1);

      current = identity;
      await connection.connect();
      const revoked = new NativeCaller(connection, () => {}, undefined, [], {
        client: connection,
        consume: () => {
          throw Error('revoked admission must not be consumed');
        },
      });
      callers.push(revoked);
      revoked.detach();
      await revoked.invoke({ method: 'attach' });
      expect(admissions).toBe(7);
      await revoked.close();

      await connection.connect();
      let failedConsumptions = 0;
      const failed = new NativeCaller(connection, () => {}, undefined, [], {
        client: connection,
        consume: () => {
          failedConsumptions++;
          throw Error('handoff_unavailable');
        },
      });
      callers.push(failed);
      await expect(failed.invoke({ method: 'attach' })).rejects.toThrow('handoff_unavailable');
      await failed.invoke({ method: 'attach' });
      expect(failedConsumptions).toBe(1);
      expect(admissions).toBe(9);
    } finally {
      for (const caller of callers) await caller.close();
      connection.disposeNetwork();
      server.stop(true);
    }
  });
  test('formal Native reads an observed restored Fork with a missing workspace through original Model provenance, without rebinding or writes', async () => {
    const connection = client(),
      content = 'original 雪🙂\r\ncomplete tail',
      output = { content, reasoning: '', toolCalls: [], complete: true },
      body = JSON.stringify(output),
      message: Message = {
        id: 'sealed-message',
        sessionId: 'fork',
        runId: null,
        seq: '1',
        status: 'complete',
        role: 'assistant',
        content: 'preview',
        originMessage: {
          storeId: 'original-store',
          sessionId: 's',
          messageId: 'original-message',
          runId: 'r',
        },
        outputBody: {
          kind: 'model_output',
          executionId: 'e',
          complete: true,
          contentBytes: String(Buffer.byteLength(content)),
          reasoningBytes: '0',
          toolCallCount: 0,
        },
      },
      snapshot: ModelOutputSnapshot = {
        storeId: 'store',
        sessionId: 's',
        rootSessionId: 's',
        runId: 'r',
        executionId: 'e',
        originCommandId: 'cmd',
        rootWorkCommandId: 'cmd',
        rootWorkSeq: '1',
        attempt: 1,
        status: 'succeeded',
        bodyHash: createHash('sha256').update(body).digest('hex'),
        bodyBytes: String(Buffer.byteLength(body)),
        contentBytes: message.outputBody!.contentBytes,
        reasoningBytes: '0',
        snapshotCursor: '1',
        output,
      };
    Object.assign(connection.serverInfo!, {
      capabilities: ['model_outputs', 'permission_controls'],
    });
    Object.assign(connection, {
      getPermissionMode: async () => ({ storeId: 'store', sessionId: 'fork', revision: '1' }),
      getWorkspaceTrust: async () => {
        throw new ClientError('workspace_identity_unavailable');
      },
    });
    const originalView = connection.getView.bind(connection);
    connection.getView = async (id) => {
      const view = await originalView(id);
      return { ...view, session: { ...view.session, nextSeq: '1' } };
    };
    connection.verifyConnection = async () => connection.serverInfo!;
    connection.listMessages = async () => [message];
    const reads: string[] = [],
      signals: AbortSignal[] = [];
    let originStoreId = 'original-store';
    connection.getExecution = async (id, options) => {
      reads.push(`execution:${id}`);
      signals.push(options!.signal!);
      return {
        id,
        originStoreId,
        sessionId: 's',
        runId: 'r',
        kind: 'model',
        definitionId: 'model',
        definitionVersion: '1',
        status: 'succeeded',
        result: null,
        resultRevision: '1',
        cancelRequestedAt: null,
      };
    };
    connection.getModelOutput = async (sessionId, executionId, options) => {
      reads.push(`output:${sessionId}:${executionId}:${options!.expectedStoreId}`);
      signals.push(options!.signal!);
      return snapshot;
    };
    const caller = new NativeCaller(connection, () => {}, memoryPrivateData()),
      request = {
        method: 'modelOutput.open' as const,
        generation: 1,
        readId: 'full',
        expectedStoreId: 'store',
        sessionId: 'fork',
        messageId: message.id,
        executionId: 'e',
      };
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'fork' });
      expect(caller.state().selection).toMatchObject({ workspaceUnavailable: true });
      await expect(caller.invoke(request)).rejects.toMatchObject({
        code: 'model_output_message_unavailable',
      });
      expect(reads).toEqual([]);
      await caller.invoke({
        method: 'messages',
        generation: 1,
        sessionId: 'fork',
        expectedStoreId: 'store',
        readId: 'history',
        afterSeq: '0',
        upperSeq: '1',
        limit: 32,
      });
      expect(await caller.invoke(request)).toMatchObject({
        kind: 'modelOutput.opened',
        storeId: 'store',
        sessionId: 's',
        executionId: 'e',
        bodyHash: snapshot.bodyHash,
      });
      const chunk = await caller.invoke({
        method: 'modelOutput.read',
        generation: 1,
        readId: 'full',
        offset: 0,
        limit: 65536,
      });
      if (!chunk || !('data' in chunk) || !('eof' in chunk) || chunk.kind !== 'modelOutput.chunk')
        throw Error('missing_full_body');
      expect(chunk.eof).toBe(true);
      expect(JSON.parse(Buffer.from(chunk.data, 'base64').toString('utf8'))).toEqual(snapshot);
      expect(reads).toEqual(['execution:e', 'output:s:e:store']);
      expect(signals[0]).toBe(signals[1]);
      await caller.invoke({ method: 'modelOutput.close', generation: 1, readId: 'full' });
      expect(signals[0]!.aborted).toBe(true);
      originStoreId = 'wrong-origin';
      await expect(caller.invoke({ ...request, readId: 'wrong' })).rejects.toMatchObject({
        code: 'model_output_identity_mismatch',
      });
      expect(reads).toEqual(['execution:e', 'output:s:e:store', 'execution:e']);
      expect(message.originMessage!.storeId).toBe('original-store');
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });
  test('Native admits public inline reasoning only for its observed exact original Model', async () => {
    const connection = client();
    const originalView = connection.getView.bind(connection);
    connection.getView = async (id) => {
      const view = await originalView(id);
      return { ...view, session: { ...view.session, nextSeq: '2' } };
    };
    const message: Message = {
      id: 'original-reasoning',
      sessionId: 's',
      runId: 'r',
      seq: '1',
      status: 'incomplete',
      role: 'assistant',
      firstOutput: 'reasoning',
      content: 'public ',
      sourceIds: ['e'],
    };
    connection.listMessages = async () => [
      message,
      { ...message, id: 'unrelated-content', seq: '2', firstOutput: 'content' },
    ];
    const output = {
      complete: false,
      content: 'public preview',
      reasoning: 'saved reasoning',
      toolCalls: [],
    };
    const body = JSON.stringify(output);
    const snapshot: ModelOutputSnapshot = {
      storeId: 'store',
      sessionId: 's',
      rootSessionId: 's',
      runId: 'r',
      executionId: 'e',
      originCommandId: 'cmd',
      rootWorkCommandId: 'cmd',
      rootWorkSeq: '1',
      attempt: 1,
      status: 'running',
      snapshotCursor: '2',
      output,
      bodyBytes: String(Buffer.byteLength(body)),
      bodyHash: createHash('sha256').update(body).digest('hex'),
      contentBytes: String(Buffer.byteLength(output.content)),
      reasoningBytes: String(Buffer.byteLength(output.reasoning)),
    };
    Object.assign(connection.serverInfo!, { capabilities: ['model_outputs'] });
    connection.verifyConnection = async () => connection.serverInfo!;
    let outputReads = 0;
    let scopedRun = 'r';
    connection.getModelOutput = async (sessionId, executionId, options) => {
      expect([sessionId, executionId, options!.expectedStoreId]).toEqual(['s', 'e', 'store']);
      outputReads++;
      return { ...snapshot, runId: scopedRun };
    };
    const caller = new NativeCaller(connection, () => {}, memoryPrivateData());
    const request = {
      method: 'modelOutput.open' as const,
      generation: 1,
      readId: 'reasoning',
      sessionId: 's',
      expectedStoreId: 'store',
      executionId: 'e',
      messageId: message.id,
    };
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      await expect(caller.invoke(request)).rejects.toMatchObject({
        code: 'model_output_message_unavailable',
      });
      await caller.invoke({
        method: 'messages',
        generation: 1,
        sessionId: 's',
        expectedStoreId: 'store',
        readId: 'history',
        afterSeq: '0',
        upperSeq: '2',
        limit: 32,
      });
      for (const invalid of [{ messageId: 'unrelated-content' }, { executionId: 'other-model' }]) {
        await expect(caller.invoke({ ...request, ...invalid })).rejects.toMatchObject({
          code: 'model_output_message_unavailable',
        });
      }
      expect(outputReads).toBe(0);
      scopedRun = 'wrong-run';
      await expect(caller.invoke(request)).rejects.toMatchObject({
        code: 'model_output_identity_mismatch',
      });
      scopedRun = 'r';
      expect(await caller.invoke(request)).toMatchObject({
        kind: 'modelOutput.opened',
        bodyHash: snapshot.bodyHash,
      });
      await caller.invoke({ method: 'modelOutput.close', generation: 1, readId: request.readId });
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('formal Native metadata port reads only messages observed through the current original history', async () => {
    const connection = client();
    const message: Message = {
      id: 'tool-message',
      sessionId: 's',
      runId: 'run',
      seq: '1',
      status: 'complete',
      role: 'tool',
      content: 'real_failure',
      sourceIds: ['execution'],
    };
    const originalView = connection.getView.bind(connection);
    connection.getView = async (id) => {
      const view = await originalView(id);
      return { ...view, session: { ...view.session, nextSeq: '1' } };
    };
    connection.verifyConnection = async () => connection.serverInfo!;
    connection.listMessages = async () => [message];
    const reads: string[] = [];
    let notify!: Parameters<AgentClient['observe']>[0]['onChange'];
    connection.observe = async (options) => {
      notify = options.onChange;
      await new Promise<void>((resolve) =>
        options.signal?.addEventListener('abort', () => resolve(), { once: true }),
      );
    };
    let refreshStarted!: () => void, releaseRefresh: (() => void) | undefined;
    const refreshing = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    connection.getExecution = async (id) => {
      reads.push(id);
      return {
        id,
        originStoreId: 'store',
        sessionId: 's',
        runId: 'run',
        kind: 'tool',
        definitionId: 'custom.tool',
        definitionVersion: '1',
        status: 'failed',
        result: { outcome: 'failed', content: message.content },
        resultRevision: '1',
        cancelRequestedAt: null,
      };
    };
    connection.getRun = async (id) => ({
      id,
      originStoreId: 'store',
      originCommandId: 'command',
      sessionId: 's',
      status: 'failed',
      isActive: false,
      createdAt: 1000,
      finishedAt: 3000,
      reason: 'actual reason',
    });
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      const selected = (await caller.invoke({
        method: 'select',
        generation: 1,
        sessionId: 's',
      })) as NativeState;
      const request = {
        method: 'toolMessages.list' as const,
        generation: 1,
        viewSelection: selected.selection!.viewSelection!,
        historyEpoch: selected.historyEpoch!,
        readId: 'tools',
        messageIds: [message.id],
      };
      await expect(caller.invoke(request)).rejects.toMatchObject({
        code: 'tool_message_unavailable',
      });
      expect(reads).toEqual([]);
      await caller.invoke({
        method: 'messages',
        generation: 1,
        sessionId: 's',
        expectedStoreId: 'store',
        readId: 'history',
        afterSeq: '0',
        upperSeq: '1',
        limit: 32,
      });
      expect(await caller.invoke(request)).toMatchObject({
        kind: 'toolMessages.page',
        scope: {
          sessionId: 's',
          storeId: 'store',
          viewSelection: selected.selection!.viewSelection!,
        },
        entries: [{ messageId: message.id, executionId: 'execution', status: 'failed' }],
      });
      expect(reads).toEqual(['execution']);
      expect(
        await caller.invoke({ ...request, method: 'toolMessages.runs', readId: 'run-metadata' }),
      ).toMatchObject({
        kind: 'toolMessages.runs',
        runs: [{ id: 'run', status: 'failed', reason: 'actual reason' }],
      });
      connection.getView = async (id) => {
        refreshStarted();
        await new Promise<void>((resolve) => {
          releaseRefresh = resolve;
        });
        const view = await originalView(id);
        return { ...view, session: { ...view.session, nextSeq: '1' } };
      };
      await notify?.({
        cursor: '1',
        objectId: 'execution',
        sessionId: 's',
        type: 'execution.completed',
        revision: '1',
        payload: null,
      });
      await refreshing;
      // Metadata can finish against the retained same-identity view during an ordinary refresh.
      expect(await caller.invoke({ ...request, readId: 'during-refresh' })).toMatchObject({
        kind: 'toolMessages.page',
        entries: [{ executionId: 'execution', status: 'failed' }],
      });
      expect(
        await caller.invoke({
          ...request,
          method: 'toolMessages.runs',
          readId: 'run-during-refresh',
        }),
      ).toMatchObject({ kind: 'toolMessages.runs', runs: [{ id: 'run', status: 'failed' }] });
      releaseRefresh!();
      await caller.invoke({ method: 'state', generation: 1 });
      expect(
        await caller.invoke({ method: 'toolMessages.close', generation: 1, readId: 'tools' }),
      ).toBeNull();
      expect(connection.writes).toBe(0);
    } finally {
      releaseRefresh?.();
      await caller.close();
    }
  });
  test('parent history and loading state do not wait for a held same-selection metadata refresh', async () => {
    const connection = client();
    const message: Message = {
      id: 'retained-parent-message',
      sessionId: 'parent',
      runId: null,
      seq: '1',
      status: 'complete',
      role: 'user',
      content: 'Original parent history before opening a child',
    };
    const originalView = connection.getView.bind(connection);
    let holding = false;
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    connection.getView = async (id) => {
      if (id === 'parent' && holding) {
        entered();
        await gate;
      }
      const view = await originalView(id);
      return {
        ...view,
        session: { ...view.session, nextSeq: '1' },
        compressionProgress: {
          runId: 'compressing-run',
          originStoreId: 'store',
          executionId: 'compression-model',
          phase: 'summarizing',
        },
      };
    };
    connection.listMessages = async (id) => (id === 'parent' ? [structuredClone(message)] : []);
    connection.verifyConnection = async () => connection.serverInfo!;
    let notify!: Parameters<AgentClient['observe']>[0]['onChange'];
    connection.observe = async (options) => {
      notify = options.onChange;
      await new Promise<void>((resolve) =>
        options.signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    };
    const caller = new NativeCaller(connection, () => {});
    const history = {
      method: 'messages' as const,
      generation: 1,
      sessionId: 'parent',
      expectedStoreId: 'store',
      afterSeq: '0',
      upperSeq: '1',
      limit: 32,
    };
    const bounded = async <T>(promise: Promise<T>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise.then((value) => ({ completed: true as const, value })),
          new Promise<{ completed: false }>((resolve) => {
            timer = setTimeout(() => resolve({ completed: false }), 1000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'parent' });
      expect(await caller.invoke({ ...history, readId: 'before-child' })).toMatchObject({
        messages: [message],
        highWaterSeq: '1',
        nextAfterSeq: null,
      });
      await caller.invoke({ method: 'messages.close', generation: 1, readId: 'before-child' });
      holding = true;
      await notify?.(sessionChange('parent'));
      expect((await bounded(started)).completed).toBe(true);
      const pendingHistory = caller.invoke({ ...history, readId: 'return-from-child' });
      const pendingState = caller.invoke({ method: 'state', generation: 1 });
      const pendingPermission = caller
        .invoke({
          method: 'permission.mode',
          generation: 1,
          observationId: 1,
          mode: 'full',
          makeDefault: false,
        })
        .catch((cause: unknown) => cause);
      const [readBeforeRelease, stateBeforeRelease, permissionBeforeRelease] = await Promise.all([
        bounded(pendingHistory),
        bounded(pendingState),
        bounded(pendingPermission),
      ]);
      // Release regardless of the assertions below: a red regression must not leave Main hung.
      holding = false;
      release();
      await Promise.all([pendingHistory, pendingState, pendingPermission]);
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'other' });
      await expect(caller.invoke({ ...history, readId: 'late-parent' })).rejects.toMatchObject({
        code: 'native_selection_changed',
      });
      await expect(
        caller.invoke({
          ...history,
          sessionId: 'other',
          expectedStoreId: 'foreign-store',
          readId: 'foreign',
        }),
      ).rejects.toMatchObject({ code: 'store_identity_mismatch' });
      await expect(
        caller.invoke({ ...history, generation: 0, readId: 'old-generation' }),
      ).rejects.toMatchObject({ code: 'native_generation_changed' });
      expect(() => decodeNativeRequest({ method: 'unknown.write', generation: 1 })).toThrow();
      expect(connection.writes).toBe(0);
      expect(permissionBeforeRelease.completed).toBe(false);
      expect({
        historyCompleted: readBeforeRelease.completed,
        stateCompleted: stateBeforeRelease.completed,
      }).toEqual({ historyCompleted: true, stateCompleted: true });
      if (readBeforeRelease.completed)
        expect(readBeforeRelease.value).toMatchObject({
          messages: [message],
          highWaterSeq: '1',
          nextAfterSeq: null,
        });
      expect(stateBeforeRelease.completed).toBe(true);
      if (stateBeforeRelease.completed)
        expect(stateBeforeRelease.value).toMatchObject({
          selection: {
            session: { id: 'parent' },
            viewLoading: true,
            permissionUnavailable: true,
            permissions: undefined,
            compressionProgress: {
              runId: 'compressing-run',
              originStoreId: 'store',
              executionId: 'compression-model',
              phase: 'summarizing',
            },
          },
        });
    } finally {
      release();
      await caller.close();
    }
  });
  test('Native history shrinks public response and IPC pages with the original cursor and high water; closing aborts only that read', async () => {
    const connection = client();
    const queries: { afterSeq?: string; upperSeq?: string; limit?: number }[] = [];
    let readSignal: AbortSignal | undefined;
    connection.listMessages = (async (id, options) => {
      queries.push({
        afterSeq: options?.afterSeq,
        upperSeq: options?.upperSeq,
        limit: options?.limit,
      });
      readSignal = options?.signal;
      if (options!.limit! > 50)
        throw Object.assign(Error('oversized public response'), { code: 'response_too_large' });
      const after = Number(options!.afterSeq ?? '0');
      return Array.from(
        { length: Math.min(options!.limit!, Number(options!.upperSeq) - after) },
        (_, index) => ({
          id: `large-${after + index + 1}`,
          sessionId: id,
          seq: String(after + index + 1),
          content: 'x'.repeat(100000),
        }),
      );
    }) as AgentClient['listMessages'];
    const originalView = connection.getView.bind(connection);
    connection.getView = (async (id) => {
      const view = await originalView(id);
      return { ...view, session: { ...view.session, nextSeq: '100' } };
    }) as AgentClient['getView'];
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      const page = await caller.invoke({
        method: 'messages',
        generation: 1,
        sessionId: 's',
        expectedStoreId: 'store',
        readId: 'large-history',
        afterSeq: '0',
        upperSeq: '100',
        limit: 200,
      });
      expect(queries).toEqual(
        [200, 100, 50, 25].map((limit) => ({ afterSeq: '0', upperSeq: '100', limit })),
      );
      expect(page).toMatchObject({ highWaterSeq: '100', nextAfterSeq: '25' });
      expect(page && 'messages' in page ? page.messages.length : -1).toBe(25);
      const request = {
        method: 'messages' as const,
        generation: 1,
        sessionId: 's',
        expectedStoreId: 'store',
        readId: 'large-history',
        upperSeq: '100',
        limit: 200,
      };
      const complete = page && 'messages' in page ? [...page.messages] : [];
      let afterSeq = page && 'nextAfterSeq' in page ? page.nextAfterSeq : null;
      while (afterSeq !== null) {
        const next = await caller.invoke({ ...request, afterSeq });
        if (!next || !('messages' in next)) throw Error('expected history page');
        expect(next.highWaterSeq).toBe('100');
        complete.push(...next.messages);
        afterSeq = next.nextAfterSeq;
      }
      expect(complete.map((message) => message.seq)).toEqual(
        Array.from({ length: 100 }, (_, index) => String(index + 1)),
      );
      expect(complete.every((message) => message.content === 'x'.repeat(100000))).toBe(true);
      expect(queries.slice(4)).toEqual(
        [25, 50, 75].map((after) => ({ afterSeq: String(after), upperSeq: '100', limit: 25 })),
      );
      queries.length = 0;
      await caller.invoke({ ...request, readId: 'new-history', afterSeq: '0' });
      expect(queries.map((query) => query.limit)).toEqual([200, 100, 50, 25]);
      queries.length = 0;
      await caller.invoke({ ...request, readId: 'new-history', afterSeq: '25', limit: 10 });
      await caller.invoke({ ...request, readId: 'new-history', afterSeq: '35' });
      expect(queries.map((query) => query.limit)).toEqual([10, 10]);
      queries.length = 0;
      await caller.invoke({ ...request, readId: 'new-history', afterSeq: '0', upperSeq: '80' });
      expect(queries.map((query) => query.limit)).toEqual([200, 100, 50, 25]);
      queries.length = 0;
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'other' });
      await caller.invoke({
        ...request,
        readId: 'new-history',
        sessionId: 'other',
        afterSeq: '0',
        upperSeq: '80',
      });
      expect(queries.map((query) => query.limit)).toEqual([200, 100, 50, 25]);
      await caller.invoke({
        ...request,
        sessionId: 'other',
        afterSeq: '0',
        upperSeq: '80',
        limit: 10,
      });
      expect(readSignal?.aborted).toBe(false);
      await caller.invoke({ method: 'messages.close', generation: 1, readId: 'large-history' });
      expect(readSignal?.aborted).toBe(true);
      queries.length = 0;
      await caller.invoke({ ...request, sessionId: 'other', afterSeq: '0', upperSeq: '80' });
      expect(queries.map((query) => query.limit)).toEqual([200, 100, 50, 25]);
      await caller.invoke({ method: 'messages.close', generation: 1, readId: 'large-history' });
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });
}
