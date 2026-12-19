import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import type { FetchListener } from './fetch-listener';

export interface BridgeSocket {
  readonly readyState: number;
  send(data: string): unknown;
  close(): unknown;
}

export async function listenWebSocket(options: {
  allow(url: URL, hasOrigin: boolean): boolean;
  websocket: {
    maxPayloadLength: number;
    open(socket: BridgeSocket): void;
    message(socket: BridgeSocket, value: string): Promise<void>;
    close(socket: BridgeSocket): void;
  };
}): Promise<Pick<FetchListener, 'port' | 'stop'>> {
  const handlers = options.websocket;
  if (process.versions.bun) {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      development: false,
      fetch(request, server) {
        if (!options.allow(new URL(request.url), request.headers.has('origin')))
          return new Response('denied', { status: 403 });
        return server.upgrade(request) ? undefined : new Response('denied', { status: 400 });
      },
      websocket: {
        maxPayloadLength: handlers.maxPayloadLength,
        open: handlers.open,
        message: (socket, value) => handlers.message(socket, String(value)),
        close: handlers.close,
      },
    });
    return { port: server.port!, stop: (force) => server.stop(force) };
  }

  const sockets = new WebSocketServer({ noServer: true, maxPayload: handlers.maxPayloadLength });
  const server = createServer((_request, response) => response.writeHead(400).end('denied'));
  server.on('upgrade', (request, socket, head) => {
    let allowed = false;
    try {
      allowed = options.allow(
        new URL(request.url ?? '', 'http://127.0.0.1'),
        request.headers.origin !== undefined,
      );
    } catch {
      // A malformed request has no authority to open a bridge.
    }
    if (!allowed) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => {
      client.on('error', () => {});
      client.once('close', () => handlers.close(client));
      client.on('message', (value) => {
        const text = Array.isArray(value)
          ? Buffer.concat(value).toString()
          : Buffer.from(value as ArrayBuffer).toString();
        void handlers.message(client, text).catch(() => client.close());
      });
      handlers.open(client);
    });
  });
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
    sockets.close();
    throw Error('service_listener_address_unavailable');
  }
  let closing: Promise<void> | undefined;
  return {
    port: address.port,
    stop(force) {
      closing ??= Promise.all([
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
        new Promise<void>((resolve, reject) =>
          sockets.close((error) => (error ? reject(error) : resolve())),
        ),
      ]).then(() => {});
      if (force) {
        for (const client of sockets.clients) client.terminate();
        server.closeAllConnections();
      }
      return closing;
    },
  };
}
