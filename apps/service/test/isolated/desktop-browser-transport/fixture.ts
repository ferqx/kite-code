import { mock } from 'bun:test';
import type { NativeBrowserTransportOptions } from '@kite-ai/agent/browser';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export const innerOptions: NativeBrowserTransportOptions[] = [];
export const inner: {
  request: ((command: { action: string }) => Promise<unknown>) | undefined;
  cleanup: { confirmed?: boolean; dispose?: () => Promise<void> } | undefined;
} = { request: undefined, cleanup: undefined };

const actualBrowser = await import('@kite-ai/agent/browser');
mock.module('@kite-ai/agent/browser', () => ({
  ...actualBrowser,
  nativeBrowserUnavailableReason() {
    throw Error('unexpected_script_driver');
  },
  BrowserTransportError: class extends Error {
    readonly dispatched: boolean;
    constructor(message: string, dispatched: boolean) {
      super(message);
      this.dispatched = dispatched;
    }
  },
  createNativeBrowserTransport(options: NativeBrowserTransportOptions) {
    innerOptions.push(options);
    const end = deferred<{ confirmed: boolean }>();
    const cleanup = inner.cleanup;
    return {
      ready: Promise.resolve(),
      completion: end.promise,
      async request(command: { action: string }) {
        if (command.action === 'stream_status') return { success: true, data: { enabled: false } };
        if (command.action === 'stream_disable') return { success: true, data: {} };
        return inner.request ? inner.request(command) : { success: true, data: {} };
      },
      async close() {
        const result = { confirmed: cleanup?.confirmed !== false };
        end.resolve(result);
        return result;
      },
      async dispose() {
        await cleanup?.dispose?.();
      },
    };
  },
}));
export const {
  createDesktopBrowserClient,
  createDesktopBrowserTransport,
  readDesktopRetainedPage,
} = await import('../../../src/desktop-browser');
export const token = '00000000-0000-0000-0000-00000000000100000000-0000-0000-0000-000000000002';
export function endpoint(port: number) {
  return { endpoint: `http://127.0.0.1:${port}/kite-page`, token };
}
export const ok = (value: unknown) => Response.json({ ok: true, value });

export const disabledWebMcpLaunch = {
  action: 'launch',
  headless: true,
  engine: 'chrome',
  webmcp: false,
};

export function ownedDriverFixture(options: { requestTimeoutMs?: number } = {}) {
  const acquired = {
    leaseId: 'owned-lease',
    pageId: 'owned-page',
    incarnation: 'original',
    navigation: 0,
  };
  const owner = new AbortController();
  const requests: Record<string, unknown>[] = [];
  const state = { ...acquired, url: 'about:blank', title: 'New page' };
  let reply: ((operation: string) => unknown | Promise<unknown>) | undefined;
  let cdpReply: ((request: Record<string, unknown>) => Response) | undefined;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const value = (await request.json()) as Record<string, unknown>;
      requests.push(value);
      if (value.op === 'acquire') return ok(acquired);
      if (value.op === 'events') return ok({ events: [], cursor: 0 });
      if (value.op === 'confirm') return ok({ ...acquired });
      if (value.op === 'revoke') return ok({ revoked: true });
      if (value.op === 'release') return ok({ confirmed: true, detached: true });
      if (value.op === 'cdp' && cdpReply) return cdpReply(value);
      if (value.op === 'pageState' || value.op === 'navigate') {
        if (value.op === 'navigate') {
          state.url = 'https://owned.test/redirected';
          state.title = 'Actual Main title';
          state.navigation++;
        }
        const result = reply ? await reply(String(value.op)) : { ...state };
        return result instanceof Response ? result : ok(result);
      }
      throw Error('fixture_unexpected_owned_operation');
    },
  });
  const transport = createDesktopBrowserTransport(
    { executable: '/fixture/not-spawned', browserPath: '/fixture/not-spawned', ...options },
    endpoint(server.port!),
    { sessionId: 'owned-session', executionId: 'owned-job', signal: owner.signal },
    { browserId: 'owned-browser', storeId: async () => 'owned-store' },
  );
  return {
    owner,
    requests,
    state,
    transport,
    setReply(value: typeof reply) {
      reply = value;
    },
    setCdpReply(value: typeof cdpReply) {
      cdpReply = value;
    },
    async cleanup() {
      owner.abort();
      await transport.close();
      await server.stop(true);
    },
  };
}
