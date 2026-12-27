import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { processLoopback, processTunnelHost } from '../files-native-binding';
import { publicAddress } from '../platform/public-address';
import { isFakeIpAnswer, resolveDefaultWebDns } from '../tools/web-fetch/network';
import { bindLoopback } from './ports';

// A system lookup may outlive its caller. Stop waiting on disconnect or
// timeout even when the underlying resolver does not accept an AbortSignal.
async function waitForDns<T>(signal: AbortSignal, read: () => Promise<T>) {
  signal.throwIfAborted();
  const answer = read();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) abort();
    return await Promise.race([cancelled.promise, answer]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// Pin the final numeric address. Only an authorized Windows tunnel may
// recheck an entirely synthetic answer, never a mixed or private answer.
export async function resolveTunnel(
  authority: string,
  resolve: (name: string) => Promise<{ address: string; family: number }[]> = (name) =>
    lookup(name, { all: true }),
  verification?: { signal: AbortSignal; query?: typeof resolveDefaultWebDns },
) {
  const host = processTunnelHost(authority);
  let records = verification
    ? await waitForDns(verification.signal, () => resolve(host))
    : await resolve(host);
  if (verification && isFakeIpAnswer(host, records)) {
    const query = verification.query ?? resolveDefaultWebDns;
    records = await waitForDns(verification.signal, () => query(host, verification.signal));
  }
  verification?.signal.throwIfAborted();
  if (
    !records.length ||
    (verification && records.length > 64) ||
    records.some(
      ({ address, family }) =>
        (verification && isIP(address) !== family) || !publicAddress(address, false),
    )
  )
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
    const disconnected = new AbortController();
    const abort = () => disconnected.abort();
    client.once('close', abort);
    try {
      const { address, family } = await resolveTunnel(
        req.url ?? '',
        undefined,
        process.platform === 'win32'
          ? { signal: AbortSignal.any([signal, disconnected.signal, AbortSignal.timeout(5000)]) }
          : undefined,
      );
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
      if (closed || client.destroyed) return;
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    } finally {
      client.removeListener('close', abort);
    }
  });
  await bindLoopback(server, 0, signal);
  server.on('error', dispose);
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
