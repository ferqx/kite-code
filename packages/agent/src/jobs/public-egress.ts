import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { processLoopback } from '../files-native-binding';
import { publicAddress } from '../platform/public-address';

// The host resolves once and connects to the selected numeric address. No
// shell-controlled resolver, upstream proxy, Authorization header or redirects.
export async function resolveTunnel(
  authority: string,
  resolve: (name: string) => Promise<{ address: string; family: number }[]> = (name) =>
    lookup(name, { all: true }),
) {
  const match = /^([a-z0-9.-]{1,253}):443$/iu.exec(authority);
  if (!match || match[0] !== authority) throw Error('egress_denied');
  const host = match[1]!.toLowerCase();
  if (
    !host.includes('.') ||
    /(?:^|\.)(?:localhost|local|internal|home|test|invalid|onion)$/u.test(host) ||
    host.split('.').some((label) => !/^([a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/u.test(label))
  )
    throw Error('egress_denied');
  const records = await resolve(host);
  if (!records.length || records.some((record) => !publicAddress(record.address, false)))
    throw Error('egress_denied');
  return records.find((record) => record.family === 4) ?? records[0]!;
}

/** One authenticated loopback listener for a single accepted public-network Job. */
export async function publicEgress(signal: AbortSignal) {
  signal.throwIfAborted();
  const secret = randomBytes(24).toString('hex');
  const credential = 'Basic ' + Buffer.from('job:' + secret).toString('base64');
  const sockets = new Set<Socket>();
  const server = createServer({ maxHeaderSize: 8192 }, (_req, res) => {
    res.writeHead(403, { Connection: 'close' });
    res.end();
  });
  let closed = false;
  let requests = 0;
  function dispose() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', dispose);
    server.close();
    for (const socket of sockets) socket.destroy();
  }
  function track(socket: Socket) {
    sockets.add(socket);
    socket.setTimeout(30000, () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  }
  server.maxConnections = 16;
  server.on('connection', track);
  server.on('connect', async (req, client, head) => {
    if (closed || req.headers['proxy-authorization'] !== credential || ++requests > 128) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    try {
      const { address, family } = await resolveTunnel(req.url ?? '');
      if (closed || client.destroyed) return;
      const upstream = connect({ host: address, family, port: 443 });
      track(upstream);
      upstream.once('close', () => client.destroy());
      client.once('close', () => upstream.destroy());
      upstream.once('connect', () => {
        if (closed || client.destroyed) {
          upstream.destroy();
          return;
        }
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      server.off('error', reject);
      server.on('error', dispose);
      resolve();
    });
  });
  signal.addEventListener('abort', dispose, { once: true });
  if (signal.aborted) {
    dispose();
    signal.throwIfAborted();
  }
  const address = server.address();
  try {
    if (!address || typeof address === 'string') throw Error('egress_unavailable');
    const port = processLoopback(address);
    return { port, url: `http://job:${secret}@127.0.0.1:${port}`, dispose };
  } catch {
    dispose();
    throw Error('egress_unavailable');
  }
}
