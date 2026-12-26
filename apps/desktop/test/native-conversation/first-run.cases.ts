import { expect, test } from 'bun:test';
import type { AgentClient } from '@kite-ai/client';
import type { NativeCaller } from '../../electron/native-caller';
import type { NativeRequest } from '../../src/native-bridge';
import { waitForCallerState } from '../native-caller/fixture';
import { sessionChange } from '../native-change.fixture';

type FirstRunFixture = {
  caller: NativeCaller;
  port: AgentClient;
  request: Extract<NativeRequest, { method: 'conversation.send' }>;
  counts(): { creates: number; starts: number };
  ready(): Promise<void>;
  close(): Promise<void>;
};

export function registerFirstRunTests(fixture: () => FirstRunFixture) {
  test('a replacement ready verifies the original Run again while its POST is pending', async () => {
    const f = fixture();
    const { port, caller, request } = f;
    const { sessionId } = request.creation;
    const posted = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<void>();
    const startRun = port.startRun.bind(port);
    port.startRun = async (...args) => {
      const result = await startRun(...args);
      posted.resolve();
      await receipt.promise;
      return result;
    };
    type Observation = Parameters<AgentClient['observe']>[0];
    let events!: Observation;
    let disconnect!: () => void;
    let reads = 0;
    let interrupted = false;
    const run = () => ({
      id: 'r',
      sessionId,
      originStoreId: 'store',
      originCommandId: request.intent.commandId,
      isActive: !interrupted,
      status: interrupted ? 'interrupted' : 'running',
      createdAt: 100,
      finishedAt: interrupted ? 410 : null,
      reason: interrupted ? 'owner_lost' : null,
    });
    Object.assign(port, {
      verifyConnection: async () => ({ dataAvailability: 'available' }),
      listWorkspaceDirectory: async () => ({ snapshotCursor: '10' }),
      async observe(options: Observation) {
        events = options;
        await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '10' });
        await new Promise<void>((resolve) => {
          disconnect = resolve;
          options.signal!.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      async listAllSessions() {
        if (!f.counts().starts) return [];
        return [
          {
            ...(await port.getView(sessionId)).session,
            activity: {
              run: run(),
              executionOwner: 'held',
              updatedAt: 9000,
              queued: false,
              pendingInteractions: 0,
            },
          },
        ];
      },
      async getRun(id: string) {
        expect(id).toBe('r');
        reads++;
        return run();
      },
    });
    let sending: Promise<unknown> | undefined;
    try {
      await f.ready();
      sending = caller.invoke(request);
      await posted.promise;
      await events.onChange({
        ...sessionChange(sessionId, '11'),
        type: 'run.started',
        objectId: 'r',
      });
      await waitForCallerState(caller, (state) => !!state.firstRun);
      expect(caller.state().firstRun).toMatchObject({ id: 'r', createdAt: 100, isActive: true });
      const before = reads;
      disconnect();
      await waitForCallerState(caller, (state) => !!state.backgroundUnavailable);
      expect(caller.state().firstRun).toBeUndefined();
      await waitForCallerState(caller, (state) => !state.backgroundUnavailable && !!state.firstRun);
      expect(reads).toBeGreaterThan(before);
      expect(caller.state().firstRun).toMatchObject({ id: 'r', createdAt: 100, isActive: true });
      interrupted = true;
      await events.onChange({
        ...sessionChange(sessionId, '12'),
        type: 'run.interrupted',
        objectId: 'r',
      });
      await waitForCallerState(caller, (state) => state.firstRun?.status === 'interrupted');
      expect(caller.state().firstRun?.finishedAt).toBe(410);
      expect(caller.state().selection).toBeUndefined();
      expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
    } finally {
      receipt.resolve();
      await sending;
      await f.close();
    }
  });

  test('early first Run reads check the original command and retire late results without a selection', async () => {
    const f = fixture();
    try {
      await f.ready();
      await f.caller.invoke(f.request);
      const run = {
        id: 'r',
        sessionId: f.request.creation.sessionId,
        originStoreId: 'store',
        originCommandId: f.request.intent.commandId,
        isActive: true,
        status: 'running',
        createdAt: 100,
        finishedAt: null,
        reason: null,
      } as const;
      const observe = () => f.caller.conversation.observeFirstRun('store', run.sessionId, run.id);
      type Run = Awaited<ReturnType<typeof f.port.getRun>>;
      f.port.getRun = async () => ({ ...run, originCommandId: 'other' }) as Run;
      await observe();
      expect(f.caller.state().firstRun).toBeUndefined();
      let release!: (value: Run) => void;
      f.port.getRun = () =>
        new Promise((resolve) => {
          release = resolve;
        });
      const late = observe();
      f.port.getRun = async () =>
        ({
          ...run,
          status: 'completed',
          isActive: false,
          finishedAt: 385,
        }) as Run;
      await observe();
      release(run as Run);
      await late;
      expect(f.caller.state().firstRun).toMatchObject({
        id: 'r',
        status: 'completed',
        finishedAt: 385,
      });
      expect(f.caller.state().selection).toBeUndefined();
      expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
    } finally {
      await f.close();
    }
  });
}
