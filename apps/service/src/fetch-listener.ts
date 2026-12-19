import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';

export interface FetchListener {
  readonly port: number;
  noIdleTimeout(request: Request): void;
  stop(force?: boolean): Promise<void>;
}

export async function listenFetch({
  fetch,
}: {
  fetch(request: Request, peer?: string): Response | Promise<Response>;
}): Promise<FetchListener> {
  if (process.versions.bun) {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      development: false,
      fetch: (request, server) => fetch(request, server.requestIP(request)?.address),
    });
    return {
      port: server.port!,
      noIdleTimeout: (request) => server.timeout(request, 0),
      stop: (force) => server.stop(force),
    };
  }

  const server = createServer(
    getRequestListener((request, { incoming }) => fetch(request, incoming.socket.remoteAddress), {
      overrideGlobalObjects: false,
    }),
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw Error('service_listener_address_unavailable');
  }
  let closing: Promise<void> | undefined;
  return {
    port: address.port,
    noIdleTimeout() {
      /* Node HTTP has no idle socket timeout by default. */
    },
    stop(force) {
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      if (force) server.closeAllConnections();
      return closing;
    },
  };
}
