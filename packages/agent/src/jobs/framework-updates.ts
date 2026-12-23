import type { Server } from 'node:http';
import { WebSocketServer } from 'ws';
import type { NodeProject } from './node-project';

export function sourceUpdate(
  previous: NodeProject,
  next: NodeProject,
  framework: string | undefined,
) {
  if (previous.size !== next.size) return;
  const changes: string[][] = [];
  let bytes = 0;
  for (const [name, data] of next) {
    const before = previous.get(name);
    if (!before) return;
    if (Buffer.compare(before, data) === 0) continue;
    const supported =
      framework === 'next-app'
        ? /^(?:src\/)?(?:app|pages|components)\/[\w/-]+\.[jt]sx?$/u
        : framework === 'vite'
          ? /\.(?:js|jsx|ts|tsx|mjs|css)$/u
          : /^(?:src\/)?pages\/[\w/-]+\.(?:tsx?|jsx)$/u;
    bytes += data.length;
    if (
      /^(?:vite|postcss|tailwind)[.]config[.]/u.test(name) ||
      !supported.test(name) ||
      bytes > 65536 ||
      changes.length >= 32
    )
      return;
    changes.push([name, new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(data)]);
  }
  const payload = JSON.stringify(changes);
  if (changes.length && Buffer.byteLength(payload) <= 65536) return payload;
  return undefined;
}

// No WebSocket frame from a browser is forwarded into the sandbox. The
// socket carries bounded framework notifications on the existing listener.
export function frameworkUpdates(
  server: Server,
  prefix: string,
  authority: () => string,
  token: () => string | undefined,
  protocol: () => string,
  refresh: () => Promise<void>,
  signal: AbortSignal,
) {
  const sockets = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 4096,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  function schedule() {
    if (timer || polling || signal.aborted || !sockets.clients.size) return;
    timer = setTimeout(async () => {
      timer = undefined;
      if (signal.aborted || !sockets.clients.size) return;
      polling = true;
      try {
        await refresh();
      } catch {
        // A partial edit might temporarily be unreadable. Never publish it.
      } finally {
        polling = false;
        schedule();
      }
    }, 500);
  }
  server.on('upgrade', (req, socket, head) => {
    const host = authority(),
      key = token();
    const app = protocol() === 'next-app';
    if (
      signal.aborted ||
      !host ||
      (!app && !key) ||
      req.headers.host !== host ||
      req.headers.origin !== 'http://' + host ||
      req.headers['sec-websocket-protocol'] !== (app ? undefined : protocol()) ||
      req.url !== (app ? prefix + '_next/webpack-hmr' : prefix + '?token=' + key) ||
      sockets.clients.size >= 8
    ) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (client) => {
      client.on('error', () => client.terminate());
      if (!app) client.send('{"type":"connected"}');
      schedule();
    });
  });
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timer);
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    },
    { once: true },
  );
  return (updates: unknown) => {
    if (!sockets.clients.size) return;
    const messages =
      Array.isArray(updates) && updates.length && updates.length <= 32 ? updates : [null];
    for (const event of messages) {
      // Never forward arbitrary guest protocols, custom events or filesystem paths.
      const safe = (s: unknown) =>
        typeof s === 'string' &&
        /^\/[\w@./-]+$/u.test(s) &&
        !s.includes('..') &&
        !s.startsWith('//') &&
        !s.startsWith('/@fs/');
      if (protocol() === 'next-app') {
        const built =
          event?.action === 'built' &&
          typeof event.hash === 'string' &&
          /^[a-f0-9]{8,64}$/u.test(event.hash);
        const body = JSON.stringify(
          event?.action === 'building'
            ? { action: 'building' }
            : built
              ? { action: 'built', hash: event.hash, errors: [], warnings: [] }
              : { action: 'reloadPage' },
        );
        for (const client of sockets.clients) {
          if (client.bufferedAmount > 65536) client.terminate();
          else if (client.readyState === 1) client.send(body);
        }
        return;
      }
      const valid =
        event?.type === 'update' &&
        Array.isArray(event.updates) &&
        event.updates.length > 0 &&
        event.updates.length <= 64 &&
        event.updates.every(
          (u: Record<string, unknown>) =>
            u &&
            ['js-update', 'css-update'].includes(String(u.type)) &&
            safe(u.path) &&
            safe(u.acceptedPath) &&
            Number.isSafeInteger(u.timestamp),
        );
      const body = JSON.stringify(
        valid
          ? {
              type: 'update',
              updates: event.updates.map((u: Record<string, unknown>) => ({
                type: u.type,
                path: u.path,
                acceptedPath: u.acceptedPath,
                timestamp: u.timestamp,
                explicitImportRequired: u.explicitImportRequired === true,
              })),
            }
          : { type: 'full-reload', path: '*' },
      );
      for (const client of sockets.clients) {
        if (client.bufferedAmount > 65536) client.terminate();
        else if (client.readyState === 1) client.send(body);
      }
      if (!valid) return;
    }
  };
}
