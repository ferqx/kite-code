import { expect, test } from 'bun:test';
import { type AgentClient, createClient, type ServerInfo } from '@kite-ai/client';
import { NativeCaller } from '../electron/native-caller';
import {
  code,
  emptyWorkspacePage,
  client as fixtureClient,
  waitForCallerState,
} from './native-caller/fixture';
import { sessionChange } from './native-change.fixture';

test('cold sidebar observation scans from the Store snapshot, applies changes across startup and reconnects from the ACK', async () => {
  const identity: ServerInfo = {
    profile: { dataRoot: '/chosen/data', name: 'native', accessKey: 'native-profile' },
    instanceId: 'native-instance',
    buildId: 'native-build',
    apiMajor: 1,
    capabilities: ['events', 'sessions'],
    dataAvailability: 'available',
    storeId: 'store',
  };
  const starts: (string | null)[] = [];
  let baselines = 0;
  let events!: ReadableStreamDefaultController<Uint8Array>;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === '/v1/server') return Response.json(identity);
      if (
        pathname === '/v1/workspace-directory' &&
        searchParams.get('storeId') === 'store' &&
        searchParams.get('limit') === '1'
      ) {
        baselines++;
        return Response.json(emptyWorkspacePage('11981'));
      }
      if (pathname !== '/v1/events') return new Response(null, { status: 404 });
      starts.push(searchParams.get('after'));
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            events = controller;
            controller.enqueue(
              new TextEncoder().encode(
                'event: ready\ndata: {"storeId":"store","replayFloor":"0","highWaterCursor":"11982"}\n\n',
              ),
            );
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const client = createClient({
    endpoint: server.url.href,
    token: 'native-token',
    bootstrap: identity,
    expected: {
      profile: identity.profile,
      instanceId: identity.instanceId,
      buildId: identity.buildId,
      apiMajor: 1,
      requiredCapabilities: ['events', 'sessions'],
    },
  });
  await client.connect();
  const caller = new NativeCaller(client, () => {}, undefined, [], { client, consume: () => true });
  try {
    const before = caller.environmentRevision;
    await caller.invoke({ method: 'attach', sidebarPaging: true });
    await waitForCallerState(caller, () => caller.environmentRevision > before);
    expect(starts).toEqual(['11981']);
    expect(client.lastAppliedCursor).toBeUndefined();
    const change = sessionChange('s', '11982');
    events.enqueue(
      new TextEncoder().encode(
        `id: ${change.cursor}\nevent: change\ndata: ${JSON.stringify(change)}\n\n`,
      ),
    );
    await waitForCallerState(caller, () => client.lastAppliedCursor?.sequence === change.cursor);
    expect(caller.state().backgroundUnavailable).toBe(false);
    await caller.disposeNetwork();
    await caller.invoke({ method: 'attach', sidebarPaging: true });
    await waitForCallerState(caller, () => starts.length > 1);
    expect(starts).toEqual(['11981', '11982']);
    expect(baselines).toBe(1);
  } finally {
    await caller.close();
    await server.stop(true);
  }
});

test('overlapping cold attaches share the scan boundary before restoring the selected session', async () => {
  const client = fixtureClient();
  const baseline = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const order: string[] = [];
  const read = client.getView.bind(client);
  client.getView = async (id) => {
    order.push('view');
    return read(id);
  };
  client.listWorkspaceDirectory = async () => {
    order.push('baseline');
    entered.resolve();
    await baseline.promise;
    return emptyWorkspacePage('10');
  };
  const caller = new NativeCaller(client, () => {});
  const attach = () =>
    caller.invoke({
      method: 'attach',
      sidebarPaging: true,
      restoreSidebarSelection: { storeId: 'store', sessionId: 's' },
    });
  try {
    const first = code(attach());
    await Promise.race([entered.promise, first]);
    const second = attach();
    await Bun.sleep(0);
    const pending = [...order];
    baseline.resolve();
    expect(await first).toBe('native_generation_changed');
    await second;
    expect(pending).toEqual(['baseline']);
    expect(order).toEqual(['baseline', 'view']);
    expect(caller.state().selection?.session.id).toBe('s');
    expect(client.writes).toBe(0);
  } finally {
    baseline.resolve();
    await caller.close();
  }
});

test('a failed first sidebar baseline immediately invalidates the observation and a verified reread recovers it', async () => {
  const client = fixtureClient();
  let attempts = 0;
  client.listWorkspaceDirectory = async ({ limit }) => {
    if (limit === 1 && ++attempts === 1) throw Error('directory_unavailable');
    return emptyWorkspacePage('10');
  };
  const starts: (string | undefined)[] = [];
  client.observe = async (options) => {
    starts.push(options.startAfter?.sequence);
    await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '10' });
    await new Promise<void>((resolve) =>
      options.signal!.addEventListener('abort', () => resolve(), { once: true }),
    );
  };
  const caller = new NativeCaller(client, () => {});
  try {
    await caller.invoke({ method: 'attach', sidebarPaging: true });
    expect(caller.state().backgroundUnavailable).toBe(true);
    expect(starts).toEqual([]);
    await caller.invoke({ method: 'directory', generation: 1 });
    expect(caller.state().directory?.unavailable).toBe(true);
    await waitForCallerState(caller, (state) => state.directory?.unavailable === false);
    expect(starts).toEqual(['10']);
    expect(caller.state().backgroundUnavailable).toBe(false);
    expect(client.writes).toBe(0);
  } finally {
    await caller.close();
  }
});

test('Native reset verifies identity and reloads original facts after ready without acknowledging the snapshot', async () => {
  let reset!: () => void, endFirst!: () => void;
  let releaseReady!: () => void;
  const readyGate = new Promise<void>((resolve) => {
    releaseReady = resolve;
  });
  let streams = 0,
    ready = false;
  const order: string[] = [];
  const acknowledged = { storeId: 'store', sequence: '0' };
  const client = {
    serverInfo: { storeId: 'store', capabilities: [] },
    lastAppliedCursor: acknowledged,
    connect: async () => {},
    verifyConnection: async () => {
      order.push('identity');
      return { dataAvailability: 'available' };
    },
    disposeNetwork() {},
    async observe(options: Parameters<AgentClient['observe']>[0]) {
      streams++;
      if (streams === 1) {
        reset = () => {
          options!.onReset!('server_reset');
          endFirst();
        };
        await new Promise<void>((resolve) => {
          endFirst = resolve;
          options!.signal!.addEventListener('abort', () => resolve(), { once: true });
        });
        return;
      }
      expect(options!.startAfter).toEqual({ storeId: 'store', sequence: '10' });
      expect(options!.cursor).toBeUndefined();
      await readyGate;
      order.push('ready');
      await options!.onReady!({
        storeId: 'store',
        replayFloor: '10',
        highWaterCursor: '10',
      });
      ready = true;
      await new Promise<void>((resolve) =>
        options!.signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    },
    async listWorkspaceDirectory() {
      order.push('baseline');
      return { snapshotCursor: '10' };
    },
    async listAllWorkspaces() {
      order.push('workspaces');
      return [];
    },
    async listAllSessions() {
      order.push('sessions');
      return [];
    },
    async listMessages() {
      order.push('history');
      return [];
    },
    async getView(id: string) {
      order.push('view');
      return {
        storeId: 'store',
        snapshotCursor: '10',
        session: {
          id,
          workspaceId: 'w',
          rootSessionId: id,
          parentSessionId: null,
          title: id,
          nextSeq: '0',
          contextSelectionId: 'selection',
          controlRevision: '0',
          deletedAt: null,
        },
        runs: [],
        executions: [],
        messages: [],
      };
    },
  } as unknown as AgentClient;
  const caller = new NativeCaller(client, () => {});
  async function until(predicate: () => boolean) {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() > deadline) throw Error('native_reset_fixture_timeout');
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }
  try {
    await caller.invoke({ method: 'attach' });
    await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
    order.length = 0;
    reset();
    await until(() => streams === 2);
    expect(caller.state().selection?.permissionUnavailable).toBe(true);
    expect(order).toEqual(['identity', 'baseline', 'workspaces', 'sessions']);
    releaseReady();
    await until(() => order.includes('view'));
    await caller.invoke({
      method: 'messages',
      generation: 1,
      sessionId: 's',
      expectedStoreId: 'store',
      readId: 'reset-history',
      afterSeq: '0',
      upperSeq: '0',
      limit: 200,
    });
    await until(() => ready);
    expect(order).toEqual([
      'identity',
      'baseline',
      'workspaces',
      'sessions',
      'ready',
      'view',
      'history',
    ]);
    expect(caller.state().selection?.permissionUnavailable).toBe(false);
    expect(client.lastAppliedCursor).toEqual(acknowledged);
  } finally {
    releaseReady();
    endFirst?.();
    await caller.close();
  }
});

test('Native notification backlog coalesces fast directory and view reads, retains the final observation, and removes write qualification while loading', async () => {
  let notify!: () => void;
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let reads = 0,
    directoryReads = 0,
    title = 's';
  const client = {
    serverInfo: { storeId: 'store', capabilities: [] },
    connect: async () => {},
    observe: async ({ signal, onChange }: Parameters<AgentClient['observe']>[0]) => {
      notify = () => void onChange(sessionChange('s'));
      await new Promise<void>((resolve) =>
        signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    },
    disposeNetwork() {},
    async listAllWorkspaces() {
      directoryReads++;
      return [];
    },
    async listAllSessions() {
      return [];
    },
    async getView(id: string) {
      reads++;
      if (reads === 2) {
        entered();
        await gate;
      }
      return {
        storeId: 'store',
        snapshotCursor: '1',
        session: {
          id,
          workspaceId: 'w',
          rootSessionId: id,
          parentSessionId: null,
          title,
          nextSeq: '0',
          contextSelectionId: 'selection',
          controlRevision: '0',
          deletedAt: null,
        },
        runs: [],
        executions: [],
        messages: [],
      };
    },
  } as unknown as AgentClient;
  const caller = new NativeCaller(client, () => {});
  try {
    await caller.invoke({ method: 'attach' });
    await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
    caller.state();
    notify();
    await waiting;
    for (let index = 0; index < 200; index++) notify();
    expect(caller.state().selection).toMatchObject({
      session: { id: 's' },
      permissionUnavailable: true,
    });
    expect(reads).toBe(2);
    release();
    const settledDeadline = Date.now() + 1000;
    while (caller.state().selection?.viewLoading) {
      if (Date.now() >= settledDeadline) throw Error('native_refresh_fixture_timeout');
      await Bun.sleep(1);
    }
    const value = await caller.invoke({ method: 'state', generation: 1 });
    expect(value).toMatchObject({
      selection: { session: { id: 's' }, permissionUnavailable: false, viewLoading: false },
    });
    expect(reads).toBeLessThan(20);
    for (let index = 0; index < 200; index++) {
      notify();
      await Promise.resolve();
    }
    expect(directoryReads).toBeLessThan(4);
    expect(reads).toBeLessThan(4);
    title = 'final persistent observation';
    notify();
    const deadline = Date.now() + 5000;
    while (caller.state().selection?.session.title !== title) {
      if (Date.now() > deadline) throw Error('native_refresh_fixture_timeout');
      await Bun.sleep(1);
    }
    expect(caller.state().selection).toMatchObject({
      session: { id: 's', title },
      permissionUnavailable: false,
    });
    await caller.invoke({ method: 'select', generation: 1, sessionId: 'other' });
    expect(caller.state().selection?.session.id).toBe('other');
  } finally {
    release();
    await caller.close();
  }
});

test('Native selection keeps original Workspace while a dirty successor temporarily clears the view', async () => {
  function gate() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }
  const first = gate(),
    entered = gate(),
    successor = gate(),
    successorEntered = gate();
  let notify!: () => void,
    reads = 0;
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['permission_grants'] },
    connect: async () => {},
    observe: async ({ signal, onChange }: Parameters<AgentClient['observe']>[0]) => {
      notify = () => void onChange(sessionChange('s'));
      await new Promise<void>((resolve) =>
        signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    },
    disposeNetwork() {},
    async getView(id: string) {
      reads++;
      if (reads === 2) {
        entered.release();
        await first.promise;
      }
      if (reads === 3) {
        successorEntered.release();
        await successor.promise;
      }
      return {
        storeId: 'store',
        session: {
          id,
          workspaceId: 'original-workspace',
          rootSessionId: id,
          parentSessionId: null,
          title: id,
          nextSeq: '0',
          contextSelectionId: 'original-selection',
          controlRevision: '0',
          deletedAt: null,
        },
        runs: [],
        executions: [],
        messages: [],
      };
    },
  } as unknown as AgentClient;
  const caller = new NativeCaller(client, () => {});
  try {
    await caller.invoke({ method: 'attach' });
    await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
    notify();
    await entered.promise;
    notify();
    first.release();
    await successorEntered.promise;
    expect(caller.state().selection).toMatchObject({
      session: { id: 's', workspaceId: 'original-workspace' },
      permissionUnavailable: true,
    });
  } finally {
    first.release();
    successor.release();
    await caller.close();
  }
});
