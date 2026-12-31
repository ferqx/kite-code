import { expect, test } from 'bun:test';
import type { NativeBrowserTransport } from '@kite-ai/agent/browser';
import { BrowserNavigationLoadError } from '../../../desktop/electron/browser-navigation';
import { listenBrowserPageHost } from '../../../desktop/electron/browser-page-channel';
import { NativeBrowserPageHost } from '../../../desktop/electron/browser-page-host';
import {
  createDesktopBrowserClient,
  createDesktopBrowserTransport,
  deferred,
  endpoint,
  inner,
  innerOptions,
  ok,
  ownedDriverFixture,
  token,
} from './desktop-browser-transport/fixture';
import { registerReceiptsTests } from './desktop-browser-transport/receipts.cases';

registerReceiptsTests();

// This crosses the actual former HTTP deadline; no fake clock or model is involved.
for (const operation of ['cdp', 'navigate', 'pointer'] as const)
  test(`a dispatched ${operation} reply keeps its original owner deadline beyond ten seconds`, async () => {
    const input: Record<string, unknown> =
      operation === 'cdp'
        ? {
            op: 'cdp',
            leaseId: 'lease',
            method: 'Page.navigate',
            params: { url: 'https://fixture.test/delayed' },
          }
        : operation === 'pointer'
          ? {
              op: 'pointer',
              leaseId: 'lease',
              captureId: 'original',
              kind: 'click',
              from: { x: 2, y: 3 },
            }
          : { op: 'navigate', leaseId: 'lease', url: 'https://fixture.test/delayed' };
    const receipt =
      operation === 'cdp'
        ? { frameId: 'original-frame', loaderId: 'original-loader' }
        : operation === 'pointer'
          ? { dispatched: true }
          : {
              leaseId: 'lease',
              pageId: 'page',
              incarnation: 'original',
              navigation: 1,
              url: 'https://fixture.test/delayed',
              title: 'Delayed',
            };
    const entered = deferred<void>(),
      release = deferred<void>();
    let calls = 0;
    const supplied = { authorization: null as string | null };
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        calls++;
        supplied.authorization = request.headers.get('authorization');
        expect(await request.json()).toEqual(input);
        entered.resolve();
        await release.promise;
        return ok(receipt);
      },
    });
    const owner = new AbortController();
    let settled = false;
    const result = createDesktopBrowserClient(endpoint(server.port!))(input, owner.signal).then(
      (value) => {
        settled = true;
        return { value, error: undefined };
      },
      (error) => {
        settled = true;
        return { value: undefined, error };
      },
    );
    try {
      await entered.promise;
      await Bun.sleep(10200);
      expect(settled).toBe(false);
      expect(owner.signal.aborted).toBe(false);
      expect(calls).toBe(1);
      expect(supplied.authorization).toBe(`Bearer ${token}`);
      release.resolve();
      expect(await result).toEqual({
        value: receipt,
        error: undefined,
      });
    } finally {
      owner.abort();
      release.resolve();
      await result;
      await server.stop(true);
    }
  }, 15000);

test('non-CDP private requests retain their ten-second bound without aborting the caller owner', async () => {
  const entered = deferred<void>(),
    release = deferred<void>();
  let calls = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch() {
      calls++;
      entered.resolve();
      await release.promise;
      return ok({ revoked: true });
    },
  });
  const owner = new AbortController();
  const at = performance.now();
  const result = createDesktopBrowserClient(endpoint(server.port!))(
    { op: 'revoke', leaseId: 'lease' },
    owner.signal,
  ).then(
    (value) => ({ value, error: undefined }),
    (error) => ({ value: undefined, error }),
  );
  try {
    await entered.promise;
    const reply = await result;
    expect(reply.error).toBeInstanceOf(Error);
    expect(reply.value).toBeUndefined();
    expect(performance.now() - at).toBeGreaterThanOrEqual(9500);
    expect(performance.now() - at).toBeLessThan(14000);
    expect(owner.signal.aborted).toBe(false);
    expect(calls).toBe(1);
  } finally {
    owner.abort();
    release.resolve();
    await result;
    await server.stop(true);
  }
}, 15000);

test('CDP needs an owner signal and cancelled owners never dispatch a request', async () => {
  let calls = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      calls++;
      return ok({});
    },
  });
  try {
    const call = createDesktopBrowserClient(endpoint(server.port!));
    await expect(call({ op: 'cdp', leaseId: 'lease', method: 'Page.navigate' })).rejects.toThrow(
      'desktop_browser_cdp_signal_required',
    );
    const owner = new AbortController();
    owner.abort();
    await expect(
      call({ op: 'cdp', leaseId: 'lease', method: 'Page.navigate' }, owner.signal),
    ).rejects.toBeDefined();
    expect(calls).toBe(0);
  } finally {
    await server.stop(true);
  }
});

test('authentication failures and the original per-response byte limits remain terminal without retry', async () => {
  let calls = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      calls++;
      expect(request.headers.get('authorization')).toBe(`Bearer ${token}`);
      const input = (await request.json()) as { mode: string };
      if (input.mode === 'deny')
        return Response.json({ ok: false, error: 'native_sender_denied' }, { status: 403 });
      const length = input.mode === 'large' ? 6 * 1024 * 1024 : 600 * 1024;
      return ok({ data: 'x'.repeat(length) });
    },
  });
  const call = createDesktopBrowserClient(endpoint(server.port!)),
    owner = new AbortController();
  try {
    await expect(call({ op: 'revoke', mode: 'deny' })).rejects.toThrow('native_sender_denied');
    await expect(
      call({ op: 'cdp', method: 'Runtime.evaluate', mode: 'normal' }, owner.signal),
    ).rejects.toThrow('desktop_browser_response_limit');
    await expect(
      call({ op: 'cdp', method: 'Accessibility.getPartialAXTree', mode: 'normal' }, owner.signal),
    ).rejects.toThrow('desktop_browser_response_limit');
    expect(
      (
        await call(
          { op: 'cdp', method: 'Accessibility.getFullAXTree', mode: 'normal' },
          owner.signal,
        )
      ).data,
    ).toHaveLength(600 * 1024);
    await expect(
      call({ op: 'cdp', method: 'Accessibility.getFullAXTree', mode: 'large' }, owner.signal),
    ).rejects.toThrow('desktop_browser_response_limit');
    expect(
      (await call({ op: 'cdp', method: 'Page.captureScreenshot', mode: 'normal' }, owner.signal))
        .data,
    ).toHaveLength(600 * 1024);
    await expect(
      call({ op: 'cdp', method: 'Page.captureScreenshot', mode: 'large' }, owner.signal),
    ).rejects.toThrow('desktop_browser_response_limit');
    await expect(
      call({ op: 'capture', method: 'Accessibility.getFullAXTree', mode: 'normal' }),
    ).rejects.toThrow('desktop_browser_response_limit');
    expect(calls).toBe(8);
    expect(owner.signal.aborted).toBe(false);
  } finally {
    owner.abort();
    await server.stop(true);
  }
});

test('an oversized untrusted AX stream is cancelled without retry or aborting the owner', async () => {
  let calls = 0,
    cancellations = 0;
  const cancelled = deferred<void>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      calls++;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const chunk = new Uint8Array(256 * 1024).fill(120);
            for (let index = 0; index < 9; index++) controller.enqueue(chunk);
            // Stay open so a completed stream cannot masquerade as cancellation.
          },
          cancel() {
            cancellations++;
            cancelled.resolve();
          },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    },
  });
  const call = createDesktopBrowserClient(endpoint(server.port!)),
    owner = new AbortController();
  try {
    await expect(
      call({ op: 'cdp', method: 'Accessibility.getFullAXTree' }, owner.signal),
    ).rejects.toThrow('desktop_browser_response_limit');
    await Promise.race([
      cancelled.promise,
      Bun.sleep(2000).then(() => {
        throw Error('oversized_stream_cancellation_not_observed');
      }),
    ]);
    expect(calls).toBe(1);
    expect(cancellations).toBe(1);
    expect(owner.signal.aborted).toBe(false);
  } finally {
    owner.abort();
    await server.stop(true);
  }
});

test('original transport cancellation aborts its pending CDP and queued commands cannot dispatch late or claim cleanup', async () => {
  const host = new NativeBrowserPageHost(),
    scope = { storeId: 'store', sessionId: 'session' };
  const started = deferred<void>(),
    reply = deferred<unknown>(),
    finished = deferred<void>();
  const methods: string[] = [];
  let attached = false;
  host.add({
    id: 'page',
    scope,
    alive: () => true,
    attach() {
      attached = true;
    },
    detach() {
      attached = false;
      return true;
    },
    async send(method) {
      methods.push(method);
      started.resolve();
      try {
        return await reply.promise;
      } finally {
        finished.resolve();
      }
    },
    typingCursor: async () => null,
    onEvent: () => () => {},
    decorate() {},
    changed() {},
    capture: async () => ({}),
    captureMeta: () => null,
  });
  host.arm('page', scope);
  const channel = await listenBrowserPageHost(host),
    owner = new AbortController();
  let transport: NativeBrowserTransport | undefined, ws: WebSocket | undefined;
  try {
    transport = createDesktopBrowserTransport(
      { executable: '/fixture/not-spawned', browserPath: '/fixture/not-spawned' },
      channel.startup,
      { sessionId: scope.sessionId, executionId: 'job', signal: owner.signal },
      { browserId: 'browser', storeId: async () => scope.storeId },
    );
    await transport.ready;
    await transport.request({ action: 'launch' }, owner.signal);
    expect(attached).toBe(true);
    ws = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
    await new Promise<void>((resolve, reject) => {
      ws!.addEventListener('open', () => resolve(), { once: true });
      ws!.addEventListener('error', reject, { once: true });
    });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'first' } }));
    ws.send(
      JSON.stringify({
        id: 2,
        method: 'Runtime.evaluate',
        params: { expression: 'must-not-dispatch' },
      }),
    );
    await started.promise;
    owner.abort();
    expect(await transport.close()).toEqual({ confirmed: false });
    expect(await transport.completion).toEqual({ confirmed: false });
    expect(host.state('page')?.phase).toBe('unknown');
    expect(methods).toEqual(['Runtime.evaluate']);
    expect(attached).toBe(false);
    await expect(transport.dispose()).rejects.toThrow('desktop_browser_cleanup_unknown');
    reply.resolve({ result: { type: 'undefined' } });
    await finished.promise;
    await Bun.sleep(20);
    expect(methods).toEqual(['Runtime.evaluate']);
    expect(await transport.close()).toEqual({ confirmed: false });
  } finally {
    owner.abort();
    ws?.close();
    reply.resolve({});
    await transport?.close();
    if (methods.length) await finished.promise;
    await channel.close();
  }
}, 10000);

for (const changedOwner of [false, true])
  test(`a reconnected direct-page socket cannot adopt a replacement page or owner: ${changedOwner}`, async () => {
    const host = new NativeBrowserPageHost(),
      scope = { storeId: 'store', sessionId: 'session' },
      dispatched: string[] = [],
      requests: Record<string, unknown>[] = [];
    const add = (owner: typeof scope) =>
      host.add({
        id: 'page',
        scope: owner,
        alive: () => true,
        attach() {},
        detach: () => true,
        async send(method) {
          dispatched.push(method);
          return {};
        },
        typingCursor: async () => null,
        onEvent: () => () => {},
        decorate() {},
        changed() {},
        capture: async () => ({}),
        captureMeta: () => null,
      });
    const removeOriginal = add(scope),
      originalIncarnation = host.state('page')!.incarnation,
      mainRequest = host.request.bind(host),
      mainSerialized = host.requestSerialized.bind(host);
    // Keep the polling lane quiet so this exercises the reconnected command's
    // own Main lease check rather than relying on an earlier polling failure.
    host.requestSerialized = async (input, signal) => {
      const request = input as Record<string, unknown>;
      requests.push(request);
      return request.op === 'events'
        ? JSON.stringify({ ok: true, value: { events: [], cursor: 0 } })
        : mainSerialized(input, signal);
    };
    host.arm('page', scope);
    const channel = await listenBrowserPageHost(host),
      owner = new AbortController();
    let transport: NativeBrowserTransport | undefined, ws: WebSocket | undefined;
    let removeReplacement: (() => void) | undefined;
    let replacementLease: { leaseId: string } | undefined;
    const connect = async (url: string) => {
      const socket = new WebSocket(url);
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
      return socket;
    };
    try {
      transport = createDesktopBrowserTransport(
        { executable: '/fixture/not-spawned', browserPath: '/fixture/not-spawned' },
        channel.startup,
        { sessionId: scope.sessionId, executionId: 'original-job', signal: owner.signal },
        { browserId: 'original-browser', storeId: async () => scope.storeId },
      );
      await transport.ready;
      await transport.request({ action: 'launch' }, owner.signal);
      expect(transport.sharedPageIdentity?.()).toEqual({
        pageId: 'page',
        incarnation: originalIncarnation,
      });
      const proxyUrl = innerOptions.at(-1)!.attachment!.cdpUrl;
      ws = await connect(proxyUrl);
      await new Promise<void>((resolve) => {
        ws!.addEventListener('close', () => resolve(), { once: true });
        ws!.close();
      });
      removeOriginal();
      const nextScope = changedOwner ? { ...scope, sessionId: 'another-task' } : scope;
      removeReplacement = add(nextScope);
      expect(host.state('page')!.incarnation).not.toBe(originalIncarnation);
      host.arm('page', nextScope);
      replacementLease = (await mainRequest({
        op: 'acquire',
        ...nextScope,
        executionId: 'replacement-job',
        browserId: 'replacement-browser',
      })) as { leaseId: string };
      await mainRequest({ op: 'confirm', leaseId: replacementLease.leaseId });
      ws = await connect(proxyUrl);
      const reply = new Promise<Record<string, unknown>>((resolve) => {
        ws!.addEventListener('message', (event) => {
          const value = JSON.parse(String(event.data));
          if (value.id === 1) resolve(value);
        });
      });
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Input.insertText',
          params: { text: 'must-not-dispatch' },
        }),
      );
      expect(await reply).toMatchObject({ error: { message: 'browser_page_lease_stale' } });
      expect(dispatched).toEqual([]);
      expect(requests.filter((request) => request.op === 'acquire')).toHaveLength(1);
      expect(host.state('page')).toMatchObject({
        phase: 'agent',
        sessionId: nextScope.sessionId,
        browserId: 'replacement-browser',
      });
      expect(transport.sharedPageIdentity?.()).toEqual({
        pageId: 'page',
        incarnation: originalIncarnation,
      });
    } finally {
      owner.abort();
      ws?.close();
      await transport?.close();
      if (replacementLease) {
        await mainRequest({ op: 'revoke', leaseId: replacementLease.leaseId });
        await mainRequest({
          op: 'release',
          leaseId: replacementLease.leaseId,
          channelRevoked: true,
        });
      }
      removeReplacement?.();
      await channel.close();
    }
  }, 10000);

test('Native navigation and metadata use exact Main receipts without daemon helper commands', async () => {
  const fixture = ownedDriverFixture();
  const daemonCommands: string[] = [];
  inner.request = async (command) => {
    daemonCommands.push(command.action);
    if (['navigate', 'url', 'title'].includes(command.action))
      throw Error('must-not-use-daemon-helper');
    return { success: true, data: {} };
  };
  try {
    await fixture.transport.ready;
    await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
    expect(await fixture.transport.request({ action: 'url' }, fixture.owner.signal)).toEqual({
      success: true,
      data: { url: 'about:blank', title: 'New page' },
    });
    expect(
      await fixture.transport.request(
        { action: 'navigate', url: 'https://owned.test/start', waitUntil: 'domcontentloaded' },
        fixture.owner.signal,
      ),
    ).toEqual({
      success: true,
      data: { url: 'https://owned.test/redirected', title: 'Actual Main title' },
    });
    expect(await fixture.transport.request({ action: 'title' }, fixture.owner.signal)).toEqual({
      success: true,
      data: { title: 'Actual Main title' },
    });
    expect(await fixture.transport.observationPage!(fixture.owner.signal)).toEqual({
      url: 'https://owned.test/redirected',
      title: 'Actual Main title',
      navigation: fixture.state.navigation,
    });
    fixture.state.title = '';
    expect(await fixture.transport.request({ action: 'url' }, fixture.owner.signal)).toEqual({
      success: true,
      data: { url: 'https://owned.test/redirected', title: '' },
    });
    const callback = innerOptions.at(-1)!.attachment!.readPageState!;
    expect(await callback(fixture.owner.signal)).toEqual({
      url: fixture.state.url,
      title: fixture.state.title,
    });
    expect(fixture.requests.filter((row) => row.op === 'navigate')).toEqual([
      { op: 'navigate', leaseId: 'owned-lease', url: 'https://owned.test/start' },
    ]);
    expect(daemonCommands).toEqual(['launch']);
    expect(await fixture.transport.close()).toEqual({ confirmed: true });
    await expect(callback(fixture.owner.signal)).rejects.toMatchObject({ dispatched: false });
    await expect(fixture.transport.observationPage!(fixture.owner.signal)).rejects.toMatchObject({
      dispatched: false,
    });
  } finally {
    inner.request = undefined;
    await fixture.cleanup();
  }
});

for (const mode of [
  'page',
  'lease',
  'incarnation',
  'navigation',
  'credential',
  'scheme',
  'title',
  'extra',
  'missing',
] as const)
  test(`Main owned ${mode} receipt failure never supplies state or falls back to the daemon`, async () => {
    const fixture = ownedDriverFixture();
    let daemonReads = 0;
    inner.request = async () => {
      daemonReads++;
      return { success: true, data: {} };
    };
    try {
      await fixture.transport.ready;
      await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
      const before = daemonReads;
      fixture.setReply(() => {
        const value: Record<string, unknown> = { ...fixture.state };
        if (mode === 'page') value.pageId = 'same-url-other-page';
        if (mode === 'lease') value.leaseId = 'other-lease';
        if (mode === 'incarnation') value.incarnation = 'replaced';
        if (mode === 'navigation') value.navigation = -1;
        if (mode === 'credential') value.url = 'https://user:secret@owned.test/';
        if (mode === 'scheme') value.url = 'file:///private/';
        if (mode === 'title') value.title = 'x'.repeat(129);
        if (mode === 'extra') value.extra = 'unverified';
        if (mode === 'missing') delete value.incarnation;
        return value;
      });
      await expect(
        fixture.transport.request({ action: 'url' }, fixture.owner.signal),
      ).rejects.toMatchObject({ message: 'desktop_browser_page_state_invalid', dispatched: true });
      expect(daemonReads).toBe(before);
      expect(fixture.requests.filter((row) => row.op === 'pageState')).toHaveLength(1);
      expect(await fixture.transport.close()).toEqual({ confirmed: false });
    } finally {
      inner.request = undefined;
      await fixture.cleanup();
    }
  });

test('a previous Main state cannot move navigation backwards or acquire a new identity', async () => {
  const fixture = ownedDriverFixture();
  try {
    await fixture.transport.ready;
    await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
    fixture.state.navigation = 5;
    await fixture.transport.request({ action: 'url' }, fixture.owner.signal);
    fixture.state.navigation = 4;
    await expect(
      fixture.transport.request({ action: 'title' }, fixture.owner.signal),
    ).rejects.toMatchObject({ message: 'desktop_browser_page_state_invalid' });
    expect(await fixture.transport.close()).toEqual({ confirmed: false });
  } finally {
    await fixture.cleanup();
  }
});

test('owned navigation retains its one original call across cancellation and rejects overlapping work', async () => {
  const fixture = ownedDriverFixture();
  const entered = deferred<void>(),
    release = deferred<void>();
  fixture.setReply(async (operation) => {
    if (operation === 'navigate') {
      entered.resolve();
      await release.promise;
    }
    return { ...fixture.state };
  });
  const original = new AbortController();
  try {
    await fixture.transport.ready;
    await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
    const request = fixture.transport.request(
      { action: 'navigate', url: 'https://owned.test/start', waitUntil: 'domcontentloaded' },
      original.signal,
    );
    void request.catch(() => {});
    await entered.promise;
    await expect(
      fixture.transport.request({ action: 'title' }, fixture.owner.signal),
    ).rejects.toMatchObject({ message: 'browser_native_busy', dispatched: false });
    original.abort();
    await expect(request).rejects.toMatchObject({
      message: 'browser_native_connection_failed',
      dispatched: true,
    });
    release.resolve();
    expect(fixture.requests.filter((row) => row.op === 'navigate')).toHaveLength(1);
  } finally {
    original.abort();
    release.resolve();
    await fixture.cleanup();
  }
});

for (const scenario of [
  { name: 'direct unknown', direct: 'effect_unknown', priorEffect: false, unknown: true },
  { name: 'direct no dispatch', direct: 'not_dispatched', priorEffect: false, unknown: false },
  { name: 'prior WS effect', direct: 'not_dispatched', priorEffect: true, unknown: true },
] as const)
  test(`a known WS refusal cannot downgrade owned navigation with ${scenario.name}`, async () => {
    const fixture = ownedDriverFixture(),
      entered = deferred<void>(),
      finish = deferred<void>();
    let socket: WebSocket | undefined;
    const methods: unknown[] = [];
    fixture.setReply(async (operation) => {
      if (operation !== 'navigate') return { ...fixture.state };
      entered.resolve();
      await finish.promise;
      return Response.json(
        {
          ok: false,
          error:
            scenario.direct === 'effect_unknown'
              ? 'browser_page_navigation_outcome_unknown'
              : 'browser_page_navigation_denied',
          failure: { kind: scenario.direct, op: 'navigate', leaseId: 'owned-lease' },
        },
        { status: 400 },
      );
    });
    fixture.setCdpReply((request) => {
      methods.push(request.method);
      if (request.method === 'Runtime.evaluate')
        return ok({ result: { type: 'boolean', value: true } });
      return Response.json(
        {
          ok: false,
          error: 'browser_page_method_denied',
          failure: {
            kind: 'not_dispatched',
            op: 'cdp',
            leaseId: 'owned-lease',
            method: request.method,
          },
        },
        { status: 400 },
      );
    });
    try {
      await fixture.transport.ready;
      await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
      socket = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
      await new Promise<void>((resolve, reject) => {
        socket!.addEventListener('open', () => resolve(), { once: true });
        socket!.addEventListener('error', reject, { once: true });
      });
      let id = 0;
      const send = (method: string, params: Record<string, unknown> = {}) => {
        const requestId = ++id;
        return new Promise<Record<string, unknown>>((resolve) => {
          const receive = (event: MessageEvent) => {
            const value = JSON.parse(String(event.data));
            if (value.id !== requestId) return;
            socket!.removeEventListener('message', receive);
            resolve(value);
          };
          socket!.addEventListener('message', receive);
          socket!.send(JSON.stringify({ id: requestId, method, params }));
        });
      };
      const original = fixture.transport.request(
        {
          action: 'navigate',
          url: 'https://owned.test/start',
          waitUntil: 'domcontentloaded',
        },
        fixture.owner.signal,
      );
      void original.catch(() => {});
      await entered.promise;
      if (scenario.priorEffect)
        expect(await send('Runtime.evaluate', { expression: 'fixtureEffect()' })).toHaveProperty(
          'result',
        );
      expect(await send('WebMCP.enable')).toMatchObject({
        error: { message: 'browser_page_method_denied' },
      });
      finish.resolve();
      await expect(original).rejects.toMatchObject({
        message: 'browser_page_method_denied',
        dispatched: scenario.unknown,
      });
      expect(fixture.requests.filter((request) => request.op === 'navigate')).toHaveLength(1);
      expect(methods).toEqual(
        scenario.priorEffect ? ['Runtime.evaluate', 'WebMCP.enable'] : ['WebMCP.enable'],
      );
    } finally {
      finish.resolve();
      socket?.close();
      await fixture.cleanup();
    }
  });

test('unknown owned navigation arguments refuse before any Main or daemon dispatch', async () => {
  const fixture = ownedDriverFixture();
  try {
    await fixture.transport.ready;
    await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
    const commands: Record<string, string | boolean>[] = [
      { action: 'navigate', url: 'https://owned.test/', waitUntil: 'load' },
      {
        action: 'navigate',
        url: 'https://owned.test/',
        waitUntil: 'domcontentloaded',
        extra: true,
      },
      { action: 'title', extra: true },
    ];
    for (const command of commands)
      await expect(fixture.transport.request(command, fixture.owner.signal)).rejects.toMatchObject({
        dispatched: false,
      });
    expect(
      fixture.requests.filter((row) => ['pageState', 'navigate'].includes(String(row.op))),
    ).toEqual([]);
  } finally {
    await fixture.cleanup();
  }
});

test('close aborts its owned HTTP before draining and a late response cannot restore success', async () => {
  const fixture = ownedDriverFixture();
  const entered = deferred<void>(),
    release = deferred<void>();
  fixture.setReply(async (operation) => {
    if (operation === 'navigate') {
      entered.resolve();
      await release.promise;
    }
    return { ...fixture.state };
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await fixture.transport.ready;
    await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
    const request = fixture.transport.request(
      { action: 'navigate', url: 'https://owned.test/start', waitUntil: 'domcontentloaded' },
      fixture.owner.signal,
    );
    void request.catch(() => {});
    await entered.promise;
    const closing = fixture.transport.close();
    await expect(request).rejects.toMatchObject({
      message: 'browser_native_connection_failed',
      dispatched: true,
    });
    expect(
      await Promise.race([
        closing,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('owned HTTP was not drained')), 1000);
        }),
      ]),
    ).toEqual({ confirmed: true });
    release.resolve();
    await expect(request).rejects.toMatchObject({ dispatched: true });
    expect(fixture.requests.filter((row) => row.op === 'navigate')).toHaveLength(1);
  } finally {
    clearTimeout(timer);
    release.resolve();
    await fixture.cleanup();
  }
});

test('the real Main HTTP host and Service driver retain one original page through owned navigation', async () => {
  const scope = { storeId: 'owned-store', sessionId: 'owned-session' };
  const host = new NativeBrowserPageHost();
  const pages = new Map([
    ['original', { url: 'about:blank', title: 'Original' }],
    ['same-url-other-page', { url: 'https://owned.test/result', title: 'Other result' }],
  ]);
  const dispatched: string[] = [];
  let pageChangeBeforeDispatch: 'redirect' | 'reload' | undefined;
  let failedLoad = false;
  const add = (id: string) =>
    host.add({
      id,
      scope,
      alive: () => true,
      attach() {},
      detach: () => true,
      async navigate(url, signal, beforeDispatch) {
        signal?.throwIfAborted();
        if (pageChangeBeforeDispatch) {
          if (pageChangeBeforeDispatch === 'redirect')
            pages.get(id)!.url = 'https://identity.test/sign-in';
          host.navigate(id);
        }
        beforeDispatch();
        dispatched.push(id);
        if (failedLoad)
          throw new BrowserNavigationLoadError('browser_page_navigation_connection_refused');
        pages.get(id)!.url = url;
        pages.get(id)!.title = 'Actual original result';
        host.navigate(id);
        const state = host.state(id)!;
        return {
          navigation: state.navigation,
          current: () =>
            host.state(id)?.navigation === state.navigation && host.state(id)?.phase === 'agent',
        };
      },
      async send() {
        throw Error('owned_navigation_must_not_use_the_daemon_cdp_lane');
      },
      typingCursor: async () => null,
      onEvent: () => () => {},
      decorate() {},
      changed() {},
      capture: async () => ({}),
      captureMeta: () => null,
    });
  const removeOriginal = add('original'),
    removeOther = add('same-url-other-page');
  host.configureGrantContext({
    selectedScope: () => ({ ...scope, generation: 1, viewSelection: 1 }),
    create() {
      throw Error('must-not-create-or-replace');
    },
    describe: (id) => pages.get(id),
    close() {},
  });
  host.arm('original', scope);
  const channel = await listenBrowserPageHost(host),
    owner = new AbortController();
  const transport = createDesktopBrowserTransport(
    { executable: '/fixture/not-spawned', browserPath: '/fixture/not-spawned' },
    channel.startup,
    { sessionId: scope.sessionId, executionId: 'owned-job', signal: owner.signal },
    { browserId: 'owned-browser', storeId: async () => scope.storeId },
  );
  inner.request = async (command) => {
    if (['navigate', 'url', 'title'].includes(command.action))
      throw Error('must-not-use-daemon-helper');
    return { success: true, data: {} };
  };
  try {
    await transport.ready;
    await transport.request({ action: 'launch' }, owner.signal);
    const identity = transport.sharedPageIdentity!();
    if (!identity) throw Error('fixture_original_identity_required');
    expect(await transport.request({ action: 'url' }, owner.signal)).toEqual({
      success: true,
      data: { url: 'about:blank', title: 'Original' },
    });
    expect(
      await transport.request(
        { action: 'navigate', url: 'https://owned.test/result', waitUntil: 'domcontentloaded' },
        owner.signal,
      ),
    ).toEqual({
      success: true,
      data: { url: 'https://owned.test/result', title: 'Actual original result' },
    });
    expect(dispatched).toEqual(['original']);
    expect(transport.sharedPageIdentity!()).toEqual(identity);
    expect(pages.get('same-url-other-page')).toEqual({
      url: 'https://owned.test/result',
      title: 'Other result',
    });
    for (const change of ['reload', 'redirect'] as const) {
      const previous = await transport.observationPage!(owner.signal);
      pageChangeBeforeDispatch = change;
      await expect(
        transport.request(
          {
            action: 'navigate',
            url: 'https://owned.test/must-not-load',
            waitUntil: 'domcontentloaded',
            expectedPage: { url: previous.url, navigation: previous.navigation! },
          },
          owner.signal,
        ),
      ).rejects.toMatchObject({ message: 'browser_page_observation_changed', dispatched: false });
      expect(dispatched).toEqual(['original']);
      expect(host.state('original')?.phase).toBe('agent');
      expect(await transport.observationPage!(owner.signal)).toMatchObject({
        navigation: previous.navigation! + 1,
        url: change === 'reload' ? previous.url : 'https://identity.test/sign-in',
      });
    }
    pageChangeBeforeDispatch = undefined;
    const latest = await transport.observationPage!(owner.signal);
    await expect(
      transport.request(
        {
          action: 'navigate',
          url: 'https://owned.test/result',
          waitUntil: 'domcontentloaded',
          expectedPage: { url: latest.url, navigation: latest.navigation! },
        },
        owner.signal,
      ),
    ).resolves.toMatchObject({ success: true, data: { url: 'https://owned.test/result' } });
    expect(dispatched).toEqual(['original', 'original']);
    // Exercise the actual Main HTTP channel's bound failure receipt, not a
    // hand-crafted Service response, while retaining the earlier page effects.
    failedLoad = true;
    await expect(
      transport.request(
        {
          action: 'navigate',
          url: 'https://owned.test/not-loaded',
          waitUntil: 'domcontentloaded',
        },
        owner.signal,
      ),
    ).rejects.toMatchObject({
      message: 'browser_page_navigation_connection_refused',
      dispatched: true,
      navigationFailed: true,
    });
    expect(dispatched).toEqual(['original', 'original', 'original']);
    expect(await transport.close()).toEqual({ confirmed: true });
    await transport.dispose();
    expect(transport.releasedSharedPage!()).toEqual({
      url: 'https://owned.test/result',
      title: 'Actual original result',
      identity,
    });
    expect(host.state('original')?.phase).toBe('human');
    expect(pages.has('original')).toBe(true);
  } finally {
    inner.request = undefined;
    owner.abort();
    await transport.close();
    removeOriginal();
    removeOther();
    await channel.close();
  }
});

test('an early daemon reply cannot finish an input paused by a second page confirm', async () => {
  const owner = new AbortController();
  const acquired = { leaseId: 'original', pageId: 'tab', incarnation: 'guest', navigation: 0 };
  const firstNotice = deferred<void>(),
    lateNotice = deferred<void>(),
    completed = deferred<void>();
  const decisions: string[] = [];
  let dispatches = 0,
    cursor = 0,
    afterFirst = 0,
    late = false,
    dialog: string | undefined;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as Record<string, unknown>;
      if (input.op === 'acquire' || input.op === 'confirm') return ok(acquired);
      if (input.op === 'revoke') return ok({ revoked: true });
      if (input.op === 'release') return ok({ confirmed: true, detached: true });
      if (input.op === 'cdp' && input.method === 'Input.dispatchMouseEvent') {
        dispatches++;
        await completed.promise;
        return ok({});
      }
      if (input.op === 'events') {
        if (late && cursor === 2) {
          dialog = 'late';
          return ok({
            cursor: ++cursor,
            events: [{ method: 'Page.javascriptDialogOpening', params: { type: 'confirm' } }],
          });
        }
        // First decision has returned, but the renderer is still executing
        // the original click handler. Even a fresh dialog list is empty
        // until it raises the next confirm on a later event poll.
        if (
          (dispatches && cursor === 0) ||
          (decisions.length === 1 && cursor === 1 && ++afterFirst >= 2)
        ) {
          dialog = cursor === 0 ? 'one' : 'two';
          return ok({
            cursor: ++cursor,
            events: [{ method: 'Page.javascriptDialogOpening', params: { type: 'confirm' } }],
          });
        }
        return ok({ events: [], cursor });
      }
      if (input.op === 'dialogs')
        return ok({ dialogs: dialog ? [{ dialogRef: dialog, type: 'confirm' }] : [] });
      if (input.op === 'dialog' && dialog && input.dialogRef === dialog) {
        decisions.push(dialog + '-' + input.response);
        dialog = undefined;
        if (decisions.length === 2) completed.resolve();
        return ok({ handled: true });
      }
      throw Error('unexpected_dialog_fixture_operation');
    },
  });
  const transport = createDesktopBrowserTransport(
    { executable: '/fixture/not-spawned', browserPath: '/fixture/not-spawned' },
    endpoint(server.port!),
    { sessionId: 'session', executionId: 'job', signal: owner.signal },
    { browserId: 'browser', storeId: async () => 'store', manualDialogs: async () => true },
  );
  let socket: WebSocket | undefined;
  try {
    await transport.ready;
    await transport.request({ action: 'launch' }, owner.signal);
    const ws = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
    socket = ws;
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    ws.addEventListener('message', ({ data }) => {
      if (JSON.parse(String(data)).method === 'Page.javascriptDialogOpening') {
        if (late) lateNotice.resolve();
        else firstNotice.resolve();
      }
    });
    inner.request = async (command) => {
      expect(command.action).toBe('click');
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Input.dispatchMouseEvent',
          params: { type: 'mouseReleased' },
        }),
      );
      await firstNotice.promise;
      return { success: true, data: { dialogOpened: true } };
    };
    const signal = AbortSignal.timeout(3000);
    expect(await transport.request({ action: 'click', selector: '@e1' }, signal)).toMatchObject({
      data: { dialogOpened: true },
    });
    expect(await transport.dialog!({ dialogRef: 'one', response: 'accept' }, signal)).toEqual({
      dialogOpened: true,
    });
    expect(decisions).toEqual(['one-accept']);
    await expect(transport.request({ action: 'snapshot' }, signal)).rejects.toThrow(
      'browser_page_dialog_pending',
    );
    await expect(
      transport.dialog!({ dialogRef: 'one', response: 'accept' }, signal),
    ).rejects.toThrow('browser_page_dialog_stale');
    expect(await transport.dialogs!(signal)).toEqual([{ dialogRef: 'two', type: 'confirm' }]);
    expect(
      await transport.dialog!({ dialogRef: 'two', response: 'dismiss' }, signal),
    ).toBeUndefined();
    expect(dispatches).toBe(1);
    expect(decisions).toEqual(['one-accept', 'two-dismiss']);
    // An unrelated asynchronous callback opens a modal when no input
    // promise remains. A stale notification alone must not block the page.
    late = true;
    await lateNotice.promise;
    let reads = 0;
    inner.request = async () => {
      reads++;
      return { success: true, data: { snapshot: 'ready' } };
    };
    await expect(transport.request({ action: 'snapshot' }, signal)).rejects.toThrow(
      'browser_page_dialog_pending',
    );
    expect(reads).toBe(0);
    expect(await transport.dialogs!(signal)).toEqual([{ dialogRef: 'late', type: 'confirm' }]);
    await transport.dialog!({ dialogRef: 'late', response: 'accept' }, signal);
    await transport.request({ action: 'snapshot' }, signal);
    expect(reads).toBe(1);
    expect(dispatches).toBe(1);
  } finally {
    inner.request = undefined;
    completed.resolve();
    firstNotice.resolve();
    owner.abort();
    socket?.close();
    await transport.close();
    await server.stop(true);
  }
}, 10000);

for (const scenario of ['paired', 'foreign-lease', 'wrong-op', 'wrong-code'] as const)
  test(`explicit owned navigation failure proof: ${scenario}`, async () => {
    const fixture = ownedDriverFixture();
    fixture.setReply(async (operation) => {
      if (operation !== 'navigate') return { ...fixture.state };
      return Response.json(
        {
          ok: false,
          error:
            scenario === 'wrong-code'
              ? 'browser_page_navigation_outcome_unknown'
              : 'browser_page_navigation_connection_refused',
          failure: {
            kind: 'navigation_failed',
            op: scenario === 'wrong-op' ? 'pageState' : 'navigate',
            leaseId: scenario === 'foreign-lease' ? 'foreign' : 'owned-lease',
          },
        },
        { status: 400 },
      );
    });
    try {
      await fixture.transport.ready;
      await fixture.transport.request({ action: 'launch' }, fixture.owner.signal);
      const result = await fixture.transport
        .request(
          {
            action: 'navigate',
            url: 'https://owned.test/start',
            waitUntil: 'domcontentloaded',
          },
          fixture.owner.signal,
        )
        .catch((error: unknown) => error);
      expect(result).toMatchObject({ dispatched: true, navigationFailed: scenario === 'paired' });
      if (scenario === 'paired')
        expect(result).toMatchObject({ message: 'browser_page_navigation_connection_refused' });
      expect(fixture.requests.filter((row) => row.op === 'navigate')).toHaveLength(1);
    } finally {
      await fixture.cleanup();
    }
  });
