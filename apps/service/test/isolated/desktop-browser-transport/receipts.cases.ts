import { expect, test } from 'bun:test';
import type { NativeBrowserTransport } from '@kite-ai/agent/browser';
import { listenBrowserPageHost } from '../../../../desktop/electron/browser-page-channel';
import { NativeBrowserPageHost } from '../../../../desktop/electron/browser-page-host';
import {
  createDesktopBrowserClient,
  createDesktopBrowserTransport,
  deferred,
  disabledWebMcpLaunch,
  endpoint,
  inner,
  innerOptions,
  ok,
  readDesktopRetainedPage,
} from './fixture';

export function registerReceiptsTests() {
  test('retained tab metadata from Main must echo the exact requested scope and identity', async () => {
    const scope = { storeId: 'store', sessionId: 'session' };
    const identity = { pageId: 'original', incarnation: 'main-incarnation' };
    const page = { ...scope, ...identity, url: 'https://example.test/private', title: 'Signed in' };
    let reply = page;
    const remote = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        expect(await request.json()).toEqual({ op: 'retainedPageState', ...scope, ...identity });
        return ok(reply);
      },
    });
    try {
      const call = createDesktopBrowserClient(endpoint(remote.port!));
      const signal = new AbortController().signal;
      expect(await readDesktopRetainedPage(call, scope, identity, signal)).toEqual({
        identity,
        url: page.url,
        title: page.title,
      });
      for (const change of [
        { storeId: 'other-store' },
        { sessionId: 'other-session' },
        { pageId: 'same-url-decoy' },
        { incarnation: 'replacement' },
      ]) {
        reply = { ...page, ...change };
        await expect(readDesktopRetainedPage(call, scope, identity, signal)).rejects.toThrow(
          'browser_page_current_address_unavailable',
        );
      }
    } finally {
      await remote.stop(true);
    }
  });

  for (const mode of [
    'destroyed',
    'alive',
    'missing-proof',
    'wrong-incarnation',
    'wrong-page',
    'wrong-lease',
    'extra-field',
    'unproven-poll-error',
  ] as const)
    test(`page removal confirms cleanup only with the exact destroyed original lease receipt: ${mode}`, async () => {
      const host = new NativeBrowserPageHost(),
        scope = { storeId: 'store', sessionId: 'session' };
      let alive = true,
        sends = 0,
        polls = 0;
      const remove = host.add({
        id: 'original-page',
        scope,
        alive: () => alive,
        attach() {},
        detach: () => true,
        async send() {
          sends++;
          return {};
        },
        typingCursor: async () => null,
        onEvent: () => () => {},
        decorate() {},
        changed() {},
        capture: async () => ({}),
        captureMeta: () => null,
      });
      host.arm('original-page', scope);
      const serialize = host.requestSerialized.bind(host);
      host.requestSerialized = async (input, signal) => {
        const request = input as Record<string, unknown>;
        if (request.op === 'events') polls++;
        if (request.op === 'events' && !alive && mode === 'unproven-poll-error')
          throw Error('unproven_connection_failure');
        const body = await serialize(input, signal);
        if (request.op !== 'release') return body;
        const reply = JSON.parse(body);
        if (mode === 'missing-proof') delete reply.value.closure;
        if (mode === 'wrong-incarnation') reply.value.closure.incarnation = 'replacement';
        if (mode === 'wrong-page') reply.value.closure.pageId = 'replacement';
        if (mode === 'wrong-lease') reply.value.closure.leaseId = 'replacement';
        if (mode === 'extra-field') reply.value.closure.forged = true;
        return JSON.stringify(reply);
      };
      const channel = await listenBrowserPageHost(host),
        owner = new AbortController();
      const transport = createDesktopBrowserTransport(
        { executable: '/fixture/not-spawned', browserPath: '/fixture/not-spawned' },
        channel.startup,
        { sessionId: scope.sessionId, executionId: 'original-job', signal: owner.signal },
        { browserId: 'original-browser', storeId: async () => scope.storeId },
      );
      let socket: WebSocket | undefined;
      try {
        await transport.ready;
        await transport.request({ action: 'launch' }, owner.signal);
        socket = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
        await new Promise<void>((resolve, reject) => {
          socket!.addEventListener('open', () => resolve(), { once: true });
          socket!.addEventListener('error', reject, { once: true });
        });
        const deadline = Date.now() + 2000;
        while (!polls && Date.now() < deadline) await Bun.sleep(5);
        expect(polls).toBeGreaterThan(0);
        remove();
        alive = mode === 'alive';
        const end = await Promise.race([
          transport.completion,
          Bun.sleep(2000).then(() => {
            throw Error('original_page_cleanup_did_not_finish');
          }),
        ]);
        expect(end).toEqual({ confirmed: mode === 'destroyed' });
        expect(await transport.close()).toEqual(end);
        if (mode === 'destroyed') await transport.dispose();
        else await expect(transport.dispose()).rejects.toThrow('desktop_browser_cleanup_unknown');
        expect(transport.releasedSharedPage?.()).toBeNull();
        expect(sends).toBe(0);
        expect(host.state('original-page')).toBeUndefined();
      } finally {
        owner.abort();
        socket?.close();
        await transport.close();
        await channel.close();
      }
    });

  for (const mode of [
    'valid',
    'blank',
    'business-unknown',
    'missing-proof',
    'foreign-lease',
    'foreign-page',
    'foreign-incarnation',
    'extra-field',
    'missing-title',
    'credential-url',
    'invalid-url',
    'oversized-url',
    'oversized-title',
    'not-detached',
    'destroyed',
    'release-unconfirmed',
    'daemon-unconfirmed',
    'daemon-dispose-failed',
    'context-cancelled',
    'context-cancelled-after-release',
    'pause-only',
    'invalid-acquired-page',
    'invalid-acquired-navigation',
  ] as const)
    test(`released original-page metadata requires complete cleanup and an exact Main receipt: ${mode}`, async () => {
      const lease: Record<string, unknown> = {
        leaseId: 'lease',
        pageId: 'original-page',
        incarnation: 'original-incarnation',
        navigation: 2,
      };
      const proof: Record<string, unknown> = {
        leaseId: 'lease',
        pageId: 'original-page',
        incarnation: 'original-incarnation',
        url: 'https://destination.test/redirected',
        title: 'Retained original',
      };
      if (mode === 'blank') proof.url = 'about:blank';
      if (mode === 'foreign-lease') proof.leaseId = 'foreign-lease';
      if (mode === 'foreign-page') proof.pageId = 'foreign-page';
      if (mode === 'foreign-incarnation') proof.incarnation = 'foreign-incarnation';
      if (mode === 'extra-field') proof.forged = true;
      if (mode === 'missing-title') delete proof.title;
      if (mode === 'credential-url') proof.url = 'https://user:secret@destination.test/';
      if (mode === 'invalid-url') proof.url = 'file:///private/page';
      if (mode === 'oversized-url') proof.url = `https://destination.test/${'a'.repeat(8192)}`;
      if (mode === 'oversized-title') proof.title = 'a'.repeat(129);
      if (mode === 'invalid-acquired-page') delete lease.pageId;
      if (mode === 'invalid-acquired-navigation') lease.navigation = -1;
      const disposing = deferred<void>(),
        finishDisposal = deferred<void>();
      inner.cleanup = {
        confirmed: mode !== 'daemon-unconfirmed',
        async dispose() {
          if (mode === 'daemon-dispose-failed') throw Error('fixture_disposal_failed');
          if (mode === 'valid') {
            disposing.resolve();
            await finishDisposal.promise;
          }
        },
      };
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const input = (await request.json()) as { op: string; pause?: boolean };
          if (input.op === 'acquire') return ok(lease);
          if (input.op === 'events') return ok({ events: [], cursor: 0 });
          if (input.op === 'release')
            return ok({
              confirmed: mode !== 'release-unconfirmed',
              detached: mode !== 'not-detached',
              ...(mode === 'missing-proof' || (mode === 'pause-only' && input.pause !== true)
                ? {}
                : { retainedPage: proof }),
              ...(mode === 'destroyed'
                ? {
                    closure: {
                      kind: 'page_destroyed',
                      leaseId: lease.leaseId,
                      pageId: lease.pageId,
                      incarnation: lease.incarnation,
                    },
                  }
                : {}),
            });
          return ok({});
        },
      });
      const owner = new AbortController(),
        transport = createDesktopBrowserTransport(
          { executable: '/not-spawned', browserPath: '/not-spawned' },
          endpoint(server.port!),
          { sessionId: 'session', executionId: 'job', signal: owner.signal },
          { browserId: 'browser', storeId: async () => 'store' },
        );
      let socket: WebSocket | undefined;
      try {
        expect(transport.releasedSharedPage?.()).toBeNull();
        if (mode.startsWith('invalid-acquired')) {
          await expect(transport.ready).rejects.toThrow('desktop_browser_lease_invalid');
          expect(transport.sharedPageIdentity?.()).toBeNull();
        } else {
          await transport.ready;
          socket = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
          await new Promise<void>((resolve, reject) => {
            socket!.addEventListener('open', () => resolve(), { once: true });
            socket!.addEventListener('error', reject, { once: true });
          });
        }
        const businessFailure = Object.assign(Error('browser_native_request_timeout'), {
          dispatched: true,
        });
        if (mode === 'business-unknown') {
          inner.request = async () => {
            throw businessFailure;
          };
          await expect(
            transport.request({ action: 'fill', selector: '@e1', value: 'original' }, owner.signal),
          ).rejects.toBe(businessFailure);
          inner.request = undefined;
        }
        if (mode === 'context-cancelled') owner.abort();
        if (mode === 'pause-only') {
          await transport.handoff!(owner.signal);
          expect(transport.releasedSharedPage?.()).toBeNull();
        }
        const closing = transport.close();
        if (mode === 'valid') {
          await disposing.promise;
          expect(transport.releasedSharedPage?.()).toBeNull();
          finishDisposal.resolve();
        }
        const confirmed = ![
          'release-unconfirmed',
          'daemon-unconfirmed',
          'daemon-dispose-failed',
        ].includes(mode);
        expect(await closing).toEqual({ confirmed });
        expect(transport.releasedSharedPage?.()).toBeNull();
        if (mode === 'context-cancelled-after-release') owner.abort();
        if (confirmed) await transport.dispose();
        else await expect(transport.dispose()).rejects.toThrow('desktop_browser_cleanup_unknown');
        const expected =
          mode === 'valid' ||
          mode === 'blank' ||
          mode === 'business-unknown' ||
          mode === 'context-cancelled-after-release'
            ? {
                url: mode === 'blank' ? 'about:blank' : 'https://destination.test/redirected',
                title: 'Retained original',
                identity: { pageId: 'original-page', incarnation: 'original-incarnation' },
              }
            : null;
        expect(transport.releasedSharedPage?.()).toEqual(expected);
        if (expected) {
          const first = transport.releasedSharedPage!()!;
          Reflect.set(first, 'url', 'https://foreign.test/');
          Reflect.set(first.identity!, 'pageId', 'foreign-page');
          expect(transport.releasedSharedPage?.()).toEqual(expected);
          owner.abort();
          expect(transport.releasedSharedPage?.()).toEqual(expected);
          await expect(
            transport.request({ action: 'url' }, new AbortController().signal),
          ).rejects.toThrow('browser_control_not_owned');
        }
      } finally {
        inner.request = undefined;
        inner.cleanup = undefined;
        finishDisposal.resolve();
        owner.abort();
        socket?.close();
        await transport.close();
        await server.stop(true);
      }
    });

  test('only a paired failure proof bound to this exact request establishes no dispatch', async () => {
    const request = { op: 'cdp', leaseId: 'lease', method: 'Page.navigate' },
      proof = { kind: 'not_dispatched', ...request };
    let failure: unknown = proof;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () =>
        Response.json(
          { ok: false, error: 'browser_page_not_ready', dispatched: false, failure },
          { status: 400 },
        ),
    });
    const call = createDesktopBrowserClient(endpoint(server.port!)),
      signal = new AbortController().signal;
    try {
      let caught: unknown;
      try {
        await call(request, signal);
      } catch (e) {
        caught = e;
      }
      expect(caught).toMatchObject({ message: 'browser_page_not_ready', dispatched: false });
      for (const forged of [
        undefined,
        { ...proof, op: 'dialog' },
        { ...proof, leaseId: 'other' },
        { ...proof, method: 'Input.insertText' },
        { ...proof, extra: true },
        { ...proof, kind: 'safe' },
      ]) {
        failure = forged;
        try {
          await call(request, signal);
        } catch (e) {
          caught = e;
        }
        expect(caught).toMatchObject({ message: 'browser_page_not_ready', dispatched: true });
      }
    } finally {
      await server.stop(true);
    }
  });

  test('a proven acquire refusal confirms no new lease independently of its diagnostic code', async () => {
    const requests: unknown[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        requests.push(await request.json());
        return Response.json(
          {
            ok: false,
            error: 'browser_page_scope_denied',
            failure: { kind: 'not_dispatched', op: 'acquire' },
          },
          { status: 400 },
        );
      },
    });
    const owner = new AbortController(),
      before = innerOptions.length;
    const transport = createDesktopBrowserTransport(
      { executable: '/not-spawned', browserPath: '/not-spawned' },
      endpoint(server.port!),
      { sessionId: 'session', executionId: 'job', signal: owner.signal },
      { browserId: 'browser', storeId: async () => 'store' },
    );
    try {
      await expect(transport.ready).rejects.toThrow('browser_page_scope_denied');
      expect(await transport.close()).toEqual({ confirmed: true });
      expect(innerOptions.length).toBe(before);
      expect(requests).toHaveLength(1);
    } finally {
      owner.abort();
      await transport.close();
      await server.stop(true);
    }
  });

  test('actual Main read failure remains known and a new Run acquires a fresh lease of the same retained page', async () => {
    const host = new NativeBrowserPageHost(),
      scope = { storeId: 'store', sessionId: 'session' };
    let failed = true,
      attaches = 0,
      detaches = 0;
    const dispatched: string[] = [];
    host.add({
      id: 'same-native-page',
      scope,
      alive: () => true,
      attach() {
        attaches++;
      },
      detach() {
        detaches++;
        return true;
      },
      async send(method) {
        dispatched.push(method);
        if (failed) {
          failed = false;
          throw Object.assign(Error('browser_page_pointer_stale'), { dispatched: false });
        }
        return { nodes: [{ nodeId: 'fresh-node' }] };
      },
      typingCursor: async () => null,
      onEvent: () => () => {},
      decorate() {},
      changed() {},
      capture: async () => ({}),
      captureMeta: () => null,
    });
    host.arm('same-native-page', scope);
    const channel = await listenBrowserPageHost(host),
      call = createDesktopBrowserClient(channel.startup),
      signal = new AbortController().signal;
    try {
      const first = await call({
        op: 'acquire',
        ...scope,
        executionId: 'first-job',
        browserId: 'first-browser',
      });
      await call({ op: 'confirm', leaseId: first.leaseId });
      await expect(
        call(
          {
            op: 'cdp',
            leaseId: first.leaseId,
            method: 'Page.navigate',
            params: { url: 'file:///denied' },
          },
          signal,
        ),
      ).rejects.toMatchObject({ message: 'browser_page_navigation_denied', dispatched: false });
      await expect(
        call({ op: 'cdp', leaseId: first.leaseId, method: 'Accessibility.getFullAXTree' }, signal),
      ).rejects.toMatchObject({ message: 'browser_page_request_failed', dispatched: true });
      expect(host.state('same-native-page')?.phase).toBe('agent');
      expect(
        await call(
          { op: 'cdp', leaseId: first.leaseId, method: 'Accessibility.getFullAXTree' },
          signal,
        ),
      ).toEqual({ nodes: [{ nodeId: 'fresh-node' }] });
      await call({ op: 'revoke', leaseId: first.leaseId });
      expect(
        await call({ op: 'release', leaseId: first.leaseId, pause: false, channelRevoked: true }),
      ).toMatchObject({ confirmed: true });
      host.arm('same-native-page', scope);
      const second = await call({
        op: 'acquire',
        ...scope,
        executionId: 'second-job',
        browserId: 'second-browser',
      });
      expect(second.pageId).toBe(first.pageId);
      expect(second.leaseId).not.toBe(first.leaseId);
      await call({ op: 'confirm', leaseId: second.leaseId });
      await expect(
        call(
          {
            op: 'cdp',
            leaseId: first.leaseId,
            method: 'Input.insertText',
            params: { text: 'must-not-replay' },
          },
          signal,
        ),
      ).rejects.toMatchObject({ dispatched: false });
      expect(
        await call(
          { op: 'cdp', leaseId: second.leaseId, method: 'Accessibility.getFullAXTree' },
          signal,
        ),
      ).toEqual({ nodes: [{ nodeId: 'fresh-node' }] });
      expect(dispatched).toEqual([
        'Accessibility.getFullAXTree',
        'Accessibility.getFullAXTree',
        'Accessibility.getFullAXTree',
      ]);
      expect(attaches).toBe(2);
      expect(detaches).toBe(1);
      await call({ op: 'revoke', leaseId: second.leaseId });
      expect(
        await call({ op: 'release', leaseId: second.leaseId, pause: false, channelRevoked: true }),
      ).toMatchObject({ confirmed: true });
    } finally {
      await channel.close();
    }
  });

  test('actual Host AX envelopes above 512 KiB reach Service and a proven 2 MiB refusal permits the next read', async () => {
    const host = new NativeBrowserPageHost(),
      scope = { storeId: 'store', sessionId: 'session' };
    const atEnvelopeBytes = (bytes: number) => {
      const value = { nodes: [{ nodeId: 'root', name: { value: '' } }] };
      const overhead = Buffer.byteLength(JSON.stringify({ ok: true, value }));
      value.nodes[0]!.name.value = 'x'.repeat(bytes - overhead);
      expect(Buffer.byteLength(JSON.stringify({ ok: true, value }))).toBe(bytes);
      return value;
    };
    const responses = [
      atEnvelopeBytes(600 * 1024),
      atEnvelopeBytes(2 * 1024 * 1024),
      atEnvelopeBytes(2 * 1024 * 1024 + 1),
      { nodes: [{ nodeId: 'fresh', name: { value: 'next original-page observation' } }] },
    ];
    const sent: string[] = [];
    host.add({
      id: 'page',
      scope,
      alive: () => true,
      attach() {},
      detach: () => true,
      async send(method) {
        sent.push(method);
        return responses[sent.length - 1];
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
      call = createDesktopBrowserClient(channel.startup),
      owner = new AbortController();
    try {
      const lease = await call({
        op: 'acquire',
        ...scope,
        executionId: 'job',
        browserId: 'browser',
      });
      await call({ op: 'confirm', leaseId: lease.leaseId });
      const request = {
        op: 'cdp',
        leaseId: lease.leaseId,
        method: 'Accessibility.getFullAXTree',
      };
      expect(await call(request, owner.signal)).toEqual(responses[0]);
      expect(await call(request, owner.signal)).toEqual(responses[1]);
      await expect(call(request, owner.signal)).rejects.toMatchObject({
        message: 'browser_page_response_limit',
        kind: 'read_failed',
        dispatched: true,
      });
      expect(sent).toHaveLength(3);
      expect(host.state('page')).toMatchObject({ phase: 'agent', incarnation: lease.incarnation });
      expect(owner.signal.aborted).toBe(false);
      expect(await call(request, owner.signal)).toEqual(responses[3]);
      expect(sent).toEqual(Array(4).fill('Accessibility.getFullAXTree'));
      await call({ op: 'revoke', leaseId: lease.leaseId });
      expect(
        await call({ op: 'release', leaseId: lease.leaseId, pause: false, channelRevoked: true }),
      ).toMatchObject({ confirmed: true });
    } finally {
      owner.abort();
      await channel.close();
    }
  });

  for (const priorEffect of [false, true])
    test(`paired refusal survives daemon error flattening with prior effect=${priorEffect}`, async () => {
      const cdp: string[] = [];
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const input = (await request.json()) as { op: string; method: string };
          if (input.op === 'acquire')
            return ok({
              leaseId: 'lease',
              pageId: 'page',
              incarnation: 'incarnation',
              navigation: 1,
            });
          if (input.op === 'events') return ok({ events: [], cursor: 0 });
          if (input.op === 'release') return ok({ confirmed: true });
          if (input.op === 'cdp') {
            cdp.push(input.method);
            if (input.method === 'Runtime.evaluate') return ok({ result: { type: 'undefined' } });
            return Response.json(
              {
                ok: false,
                error: 'browser_page_not_ready',
                failure: {
                  kind: 'not_dispatched',
                  op: 'cdp',
                  leaseId: 'lease',
                  method: input.method,
                },
              },
              { status: 400 },
            );
          }
          return ok({});
        },
      });
      const owner = new AbortController();
      let transport: NativeBrowserTransport | undefined, ws: WebSocket | undefined;
      try {
        transport = createDesktopBrowserTransport(
          { executable: '/not-spawned', browserPath: '/not-spawned' },
          endpoint(server.port!),
          { sessionId: 'session', executionId: 'job', signal: owner.signal },
          { browserId: 'browser', storeId: async () => 'store' },
        );
        await transport.ready;
        ws = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
        await new Promise<void>((resolve, reject) => {
          ws!.addEventListener('open', () => resolve(), { once: true });
          ws!.addEventListener('error', reject, { once: true });
        });
        let sequence = 0;
        const send = (method: string) =>
          new Promise<{ id?: number; result?: unknown; error?: { message: string } }>((resolve) => {
            const id = ++sequence;
            const received = (event: MessageEvent) => {
              const reply = JSON.parse(String(event.data));
              if (reply.id === id) {
                ws!.removeEventListener('message', received);
                resolve(reply);
              }
            };
            ws!.addEventListener('message', received);
            ws!.send(JSON.stringify({ id, method, params: {} }));
          });
        inner.request = async () => {
          if (priorEffect) expect((await send('Runtime.evaluate')).result).toBeDefined();
          expect(await send('Page.navigate')).toMatchObject({
            error: { message: 'browser_page_not_ready' },
          });
          // A daemon may catch a flattened CDP failure. This request's sticky Host
          // evidence still prevents a queued fallback from operating the page.
          expect((await send('Input.insertText')).error).toBeDefined();
          return { success: false, error: 'CDP command failed' };
        };
        let caught: unknown;
        try {
          await transport.request({ action: 'fixture_navigation' }, owner.signal);
        } catch (e) {
          caught = e;
        }
        expect(caught).toMatchObject({
          message: 'browser_page_not_ready',
          dispatched: priorEffect,
        });
        expect(cdp).toEqual(
          priorEffect ? ['Runtime.evaluate', 'Page.navigate'] : ['Page.navigate'],
        );
        inner.request = undefined;
        expect(await transport.close()).toEqual({ confirmed: true });
      } finally {
        inner.request = undefined;
        owner.abort();
        ws?.close();
        await transport?.close();
        await server.stop(true);
      }
    });

  for (const mode of [
    'event-before-ack',
    'event-after-ack',
    'post-navigation-read-failed',
  ] as const)
    test(`compatibility CDP lifecycle preserves redirected identity and effects: ${mode}`, async () => {
      const host = new NativeBrowserPageHost(),
        scope = { storeId: 'store', sessionId: 'session' },
        redirected = 'https://destination.test/final',
        lifecycleReceived = deferred<void>();
      const methods: string[] = [],
        receivedEvents: { method: string; params: unknown; sessionId?: string }[] = [];
      let emit!: (method: string, params: unknown) => void,
        pageUrl = 'about:blank',
        navigationAcknowledged = false;
      const publishLifecycle = () => emit('Page.domContentEventFired', { timestamp: 1 });
      host.add({
        id: 'original-page',
        scope,
        alive: () => true,
        attach() {},
        detach: () => true,
        async send(method, params) {
          methods.push(method);
          if (method === 'Page.navigate') {
            expect(params.url).toBe('https://source.test/redirect');
            host.navigate('original-page');
            pageUrl = redirected;
            emit('Page.frameNavigated', {
              frame: { id: 'root-frame', loaderId: 'redirect-loader', url: redirected },
            });
            if (mode === 'event-before-ack') {
              publishLifecycle();
              // Exercise real event polling while the exact CDP response is pending.
              await lifecycleReceived.promise;
              expect(navigationAcknowledged).toBe(false);
            }
            return { frameId: 'root-frame', loaderId: 'redirect-loader' };
          }
          if (method === 'Page.getFrameTree') {
            if (mode === 'post-navigation-read-failed') throw Error('fixture_read_failure');
            return { frameTree: { frame: { id: 'root-frame', url: pageUrl } } };
          }
          return {};
        },
        typingCursor: async () => null,
        onEvent(listener) {
          emit = listener;
          return () => {};
        },
        decorate() {},
        changed() {},
        capture: async () => ({}),
        captureMeta: () => null,
      });
      host.arm('original-page', scope);
      host.configureGrantContext({
        selectedScope: () => ({ ...scope, generation: 1, viewSelection: 1 }),
        create() {
          throw Error('fixture_does_not_create_pages');
        },
        describe: () => ({ url: pageUrl, title: 'Redirected original' }),
        close() {},
      });
      const originalIncarnation = host.state('original-page')!.incarnation;
      const channel = await listenBrowserPageHost(host),
        owner = new AbortController();
      let transport: NativeBrowserTransport | undefined, ws: WebSocket | undefined;
      const disposals: (() => void)[] = [];
      try {
        transport = createDesktopBrowserTransport(
          { executable: '/not-spawned', browserPath: '/not-spawned' },
          channel.startup,
          { sessionId: scope.sessionId, executionId: 'job', signal: owner.signal },
          { browserId: 'browser', storeId: async () => scope.storeId },
        );
        await transport.ready;
        await transport.request(disabledWebMcpLaunch, owner.signal);
        ws = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
        await new Promise<void>((resolve, reject) => {
          ws!.addEventListener('open', () => resolve(), { once: true });
          ws!.addEventListener('error', reject, { once: true });
        });
        const eventReceived = (event: MessageEvent) => {
          const value = JSON.parse(String(event.data));
          if (!value.method) return;
          receivedEvents.push(value);
          if (value.method === 'Page.domContentEventFired' && value.sessionId === '')
            lifecycleReceived.resolve();
        };
        ws.addEventListener('message', eventReceived);
        disposals.push(() => ws!.removeEventListener('message', eventReceived));
        let sequence = 0;
        const send = (method: string, params: Record<string, unknown> = {}) =>
          new Promise<{
            result?: { frameTree?: { frame: { url: string } } };
            error?: { code: number; message: string };
          }>((resolve, reject) => {
            const id = ++sequence;
            const timer = setTimeout(() => reject(Error('fixture_cdp_reply_timeout')), 2000);
            const received = (event: MessageEvent) => {
              const reply = JSON.parse(String(event.data));
              if (reply.id !== id) return;
              clearTimeout(timer);
              ws!.removeEventListener('message', received);
              resolve(reply);
            };
            disposals.push(() => {
              clearTimeout(timer);
              ws!.removeEventListener('message', received);
            });
            ws!.addEventListener('message', received);
            ws!.send(JSON.stringify({ id, method, params }));
          });
        inner.request = async () => {
          // The daemon is mocked in this file. Reproduce the pinned reader's
          // subscribe-before-navigate order; this tests the real HTTP/WS bridge.
          expect(
            await send('Page.navigate', { url: 'https://source.test/redirect' }),
          ).toMatchObject({
            result: { frameId: 'root-frame', loaderId: 'redirect-loader' },
          });
          navigationAcknowledged = true;
          if (mode !== 'event-before-ack') publishLifecycle();
          await Promise.race([
            lifecycleReceived.promise,
            Bun.sleep(2000).then(() => {
              throw Error('fixture_dom_content_not_forwarded');
            }),
          ]);
          const observed = await send('Page.getFrameTree');
          if (mode === 'post-navigation-read-failed') {
            expect(observed.error).toEqual({
              code: -32000,
              message: 'browser_page_request_failed',
            });
            expect(
              (await send('Input.insertText', { text: 'must-not-replay' })).error,
            ).toBeDefined();
            return { success: false, error: 'CDP command failed' };
          }
          return { success: true, data: { url: observed.result?.frameTree?.frame.url } };
        };
        if (mode === 'post-navigation-read-failed')
          await expect(
            transport.request({ action: 'fixture_navigation' }, owner.signal),
          ).rejects.toMatchObject({
            message: 'browser_page_request_failed',
            dispatched: true,
          });
        else
          expect(await transport.request({ action: 'fixture_navigation' }, owner.signal)).toEqual({
            success: true,
            data: { url: redirected },
          });
        expect(navigationAcknowledged).toBe(true);
        expect(receivedEvents).toEqual([
          {
            method: 'Page.frameNavigated',
            params: { frame: { id: 'root-frame', loaderId: 'redirect-loader', url: redirected } },
            sessionId: '',
          },
          { method: 'Page.domContentEventFired', params: { timestamp: 1 }, sessionId: '' },
        ]);
        expect(methods).toEqual(['Page.navigate', 'Page.getFrameTree']);
        expect(pageUrl).toBe(redirected);
        expect(host.state('original-page')?.phase).toBe('agent');
        inner.request = undefined;
        expect(await transport.close()).toEqual({ confirmed: true });
        expect(host.state('original-page')?.phase).toBe('human');
        await transport.dispose();
        expect(transport.releasedSharedPage?.()).toEqual({
          url: redirected,
          title: 'Redirected original',
          identity: { pageId: 'original-page', incarnation: originalIncarnation },
        });
      } finally {
        inner.request = undefined;
        owner.abort();
        for (const dispose of disposals) dispose();
        ws?.close();
        await transport?.close();
        await channel.close();
      }
    });

  test('the fixed direct-page initializer survives Main denying its optional probe without allowing the method', async () => {
    const host = new NativeBrowserPageHost(),
      scope = { storeId: 'store', sessionId: 'session' },
      sent: string[] = [];
    host.add({
      id: 'page',
      scope,
      alive: () => true,
      attach() {},
      detach: () => true,
      async send(method) {
        sent.push(method);
        if (method === 'Runtime.evaluate')
          return { result: { type: 'string', value: 'https://fixture.test/same-page' } };
        return {};
      },
      typingCursor: async () => null,
      onEvent: () => () => {},
      decorate() {},
      changed() {},
      capture: async () => ({}),
      captureMeta: () => null,
    });
    host.configureGrantContext({
      selectedScope: () => ({ ...scope, generation: 1, viewSelection: 1 }),
      create() {
        throw Error('fixture_must_not_create');
      },
      describe: () => ({ url: 'https://fixture.test/same-page', title: 'Same Main page' }),
      close() {},
    });
    host.arm('page', scope);
    const channel = await listenBrowserPageHost(host),
      owner = new AbortController();
    let transport: NativeBrowserTransport | undefined, ws: WebSocket | undefined;
    try {
      transport = createDesktopBrowserTransport(
        { executable: '/not-spawned', browserPath: '/not-spawned' },
        channel.startup,
        { sessionId: scope.sessionId, executionId: 'job', signal: owner.signal },
        { browserId: 'browser', storeId: async () => scope.storeId },
      );
      await transport.ready;
      ws = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
      await new Promise<void>((resolve, reject) => {
        ws!.addEventListener('open', () => resolve(), { once: true });
        ws!.addEventListener('error', reject, { once: true });
      });
      let sequence = 0;
      const send = (method: string) =>
        new Promise<{ result?: { result?: { value?: string } }; error?: { message: string } }>(
          (resolve) => {
            const id = ++sequence;
            const received = (event: MessageEvent) => {
              const reply = JSON.parse(String(event.data));
              if (reply.id === id) {
                ws!.removeEventListener('message', received);
                resolve(reply);
              }
            };
            ws!.addEventListener('message', received);
            ws!.send(JSON.stringify({ id, method }));
          },
        );
      inner.request = async (command) => {
        if (command.action === 'launch') {
          // Exact pinned browser.rs::enable_domains_direct initialization order.
          for (const method of [
            'Page.enable',
            'Runtime.enable',
            'Runtime.runIfWaitingForDebugger',
            'Network.enable',
          ])
            expect((await send(method)).error).toBeUndefined();
          expect(await send('WebMCP.enable')).toMatchObject({
            error: { message: 'browser_page_method_denied' },
          });
          return { success: true, data: {} };
        }
        throw Error('metadata_must_not_use_the_daemon');
      };
      expect(await transport.request(disabledWebMcpLaunch, owner.signal)).toEqual({
        success: true,
        data: {},
      });
      expect(host.state('page')?.phase).toBe('agent');
      expect(await transport.request({ action: 'url' }, owner.signal)).toEqual({
        success: true,
        data: { url: 'https://fixture.test/same-page', title: 'Same Main page' },
      });
      expect(sent).toEqual([
        'Page.enable',
        'Runtime.enable',
        'Runtime.runIfWaitingForDebugger',
        'Network.enable',
      ]);
      expect(await transport.close()).toEqual({ confirmed: true });
    } finally {
      inner.request = undefined;
      owner.abort();
      ws?.close();
      await transport?.close();
      await channel.close();
    }
  });

  for (const variant of [
    { name: 'the exact disabled optional probe', accepted: true },
    { name: 'a business read', action: 'snapshot' },
    { name: 'an enabled WebMCP launch', webmcp: true },
    { name: 'a launch missing the disabled flag', omitFlag: true },
    { name: 'a required startup method', method: 'Page.enable' },
    {
      name: 'another optional method with possible effects',
      method: 'Runtime.runIfWaitingForDebugger',
    },
    { name: 'nonempty probe parameters', params: { unexpected: true } },
    { name: 'a foreign CDP session', sessionId: 'other-session' },
    { name: 'a stale page refusal', error: 'browser_page_not_ready' },
    { name: 'a read failure', kind: 'read_failed' },
    { name: 'an unknown effect', kind: 'effect_unknown', unknown: true },
    { name: 'an unproven failure', noProof: true, unknown: true },
    { name: 'a proof for another method', wrongMethod: true, unknown: true },
    { name: 'a prior failed required command', priorFailure: true },
  ] as const)
    test(`launch preserves optional-probe boundaries: ${variant.name}`, async () => {
      const mode: {
        accepted?: boolean;
        action?: string;
        webmcp?: boolean;
        omitFlag?: boolean;
        method?: string;
        params?: Record<string, unknown>;
        sessionId?: string;
        error?: string;
        kind?: string;
        noProof?: boolean;
        wrongMethod?: boolean;
        unknown?: boolean;
        priorFailure?: boolean;
      } = variant;
      const method = mode.method ?? 'WebMCP.enable',
        diagnostic = mode.priorFailure
          ? 'browser_page_request_failed'
          : (mode.error ?? 'browser_page_method_denied');
      const cdp: string[] = [];
      let confirms = 0;
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const input = (await request.json()) as { op: string; method?: string };
          if (input.op === 'acquire')
            return ok({
              leaseId: 'lease',
              pageId: 'page',
              incarnation: 'incarnation',
              navigation: 1,
            });
          if (input.op === 'events') return ok({ events: [], cursor: 0 });
          if (input.op === 'release') return ok({ confirmed: true });
          if (input.op === 'confirm') confirms++;
          if (input.op !== 'cdp') return ok({});
          cdp.push(input.method!);
          if (input.method === 'Page.getFrameTree') return ok({ frameTree: {} });
          return Response.json(
            {
              ok: false,
              error: diagnostic,
              ...(mode.noProof
                ? {}
                : {
                    failure: {
                      kind: mode.kind ?? 'not_dispatched',
                      op: 'cdp',
                      leaseId: 'lease',
                      method: mode.wrongMethod ? 'Input.insertText' : input.method,
                    },
                  }),
            },
            { status: 400 },
          );
        },
      });
      const owner = new AbortController();
      let transport: NativeBrowserTransport | undefined, ws: WebSocket | undefined;
      try {
        transport = createDesktopBrowserTransport(
          { executable: '/not-spawned', browserPath: '/not-spawned' },
          endpoint(server.port!),
          { sessionId: 'session', executionId: 'job', signal: owner.signal },
          { browserId: 'browser', storeId: async () => 'store' },
        );
        await transport.ready;
        ws = new WebSocket(innerOptions.at(-1)!.attachment!.cdpUrl);
        await new Promise<void>((resolve, reject) => {
          ws!.addEventListener('open', () => resolve(), { once: true });
          ws!.addEventListener('error', reject, { once: true });
        });
        let sequence = 0;
        const send = (sentMethod: string, extra: Record<string, unknown> = {}) =>
          new Promise<{ result?: unknown; error?: { message: string } }>((resolve) => {
            const id = ++sequence;
            const received = (event: MessageEvent) => {
              const reply = JSON.parse(String(event.data));
              if (reply.id === id) {
                ws!.removeEventListener('message', received);
                resolve(reply);
              }
            };
            ws!.addEventListener('message', received);
            ws!.send(JSON.stringify({ id, method: sentMethod, params: {}, ...extra }));
          });
        inner.request = async () => {
          if (mode.priorFailure) expect((await send('Page.enable')).error).toBeDefined();
          // Match the fixed provider: optional-probe errors are deliberately ignored.
          expect(
            (
              await send(method, {
                params: mode.params ?? {},
                ...(mode.sessionId ? { sessionId: mode.sessionId } : {}),
              })
            ).error,
          ).toBeDefined();
          const next = await send('Page.getFrameTree');
          expect(next.error === undefined).toBe(mode.accepted === true);
          return { success: true, data: {} };
        };
        const { webmcp: _disabled, ...withoutFlag } = disabledWebMcpLaunch;
        const command = {
          ...(mode.omitFlag ? withoutFlag : disabledWebMcpLaunch),
          ...(mode.action ? { action: mode.action } : {}),
          ...(mode.webmcp === undefined ? {} : { webmcp: mode.webmcp }),
        };
        if (mode.accepted)
          expect(await transport.request(command, owner.signal)).toEqual({
            success: true,
            data: {},
          });
        else
          await expect(transport.request(command, owner.signal)).rejects.toMatchObject({
            message: diagnostic,
            dispatched: mode.unknown === true || mode.kind === 'effect_unknown',
          });
        expect(cdp).toEqual(
          mode.accepted
            ? ['WebMCP.enable', 'Page.getFrameTree']
            : mode.priorFailure
              ? ['Page.enable']
              : [method],
        );
        expect(confirms).toBe(mode.accepted ? 1 : 0);
        expect(owner.signal.aborted).toBe(false);
      } finally {
        inner.request = undefined;
        owner.abort();
        ws?.close();
        await transport?.close();
        await server.stop(true);
      }
    });
}
