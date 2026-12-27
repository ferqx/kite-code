import { expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { publicEgress, resolveTunnel } from '../../../src/execution-runtime/network-broker';
import { ActiveEndpoints, managedGet, resolveForGet } from '../../../src/jobs/managed-access';

test('one resolution pins an eligible numeric address and rejects mixed public and private answers', async () => {
  const good = { address: '93.184.216.34', family: 4 };
  const names: string[] = [];
  expect(
    await resolveTunnel('Example.org:443', async (name) => {
      names.push(name);
      return [good];
    }),
  ).toEqual(good);
  expect(names).toEqual(['example.org']);
  for (const address of [
    '127.0.0.1',
    '169.254.169.254',
    '10.1.0.3',
    '100.64.1.2',
    '192.168.1.1',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fd00::3',
  ]) {
    const result = await resolveTunnel('example.org:443', async () => [
      good,
      { address, family: address.includes(':') ? 6 : 4 },
    ]).catch((error) => error);
    expect(result.message).toBe('egress_denied');
  }
});
test('Windows public CONNECT rechecks only all-Fake-IP answers and validates every final address', async () => {
  const synthetic = [
    { address: '198.18.0.31', family: 4 },
    { address: '2001:2::1f', family: 6 },
  ];
  const good = { address: '93.184.216.34', family: 4 as const };
  const local = { address: '127.0.0.1', family: 4 as const };
  const queries: string[] = [];
  const signal = new AbortController().signal;
  const verify = {
    signal,
    async query(hostname: string, request: AbortSignal) {
      expect(request).toBe(signal);
      queries.push(hostname);
      return [good];
    },
  };
  const authority = 'example.org:443';
  expect(await resolveTunnel(authority, async () => synthetic, verify)).toEqual(good);
  expect(await resolveTunnel(authority, async () => [good], verify)).toEqual(good);
  for (const records of [
    [],
    [local],
    [...synthetic, good],
    [...synthetic, local],
    [{ address: '198.18.0.31', family: 6 }],
  ]) {
    await expect(resolveTunnel(authority, async () => records, verify)).rejects.toThrow(
      'egress_denied',
    );
  }
  expect(queries).toEqual(['example.org']);
  await expect(resolveTunnel(authority, async () => synthetic)).rejects.toThrow('egress_denied');
  for (const answer of [[], [good, local], [{ address: '198.18.0.1', family: 4 as const }]]) {
    await expect(
      resolveTunnel(authority, async () => synthetic, { signal, query: async () => answer }),
    ).rejects.toThrow('egress_denied');
  }
  const controller = new AbortController();
  await expect(
    resolveTunnel(authority, async () => synthetic, {
      signal: controller.signal,
      async query() {
        controller.abort(Error('cancelled'));
        return [good];
      },
    }),
  ).rejects.toThrow('cancelled');
});

test('Windows CONNECT stops waiting for either DNS step and ignores late answers', async () => {
  const synthetic = [{ address: '198.18.0.31', family: 4 as const }];
  for (const during of ['lookup', 'verification']) {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<typeof synthetic>();
    const controller = new AbortController();
    let queries = 0;
    const wait = () => {
      started.resolve();
      return pending.promise;
    };
    const result = resolveTunnel(
      'example.org:443',
      during === 'lookup' ? wait : async () => synthetic,
      {
        signal: controller.signal,
        query: () => {
          queries++;
          return wait();
        },
      },
    ).catch((error) => error);
    await started.promise;
    const reason = Error('cancelled');
    controller.abort(reason);
    try {
      expect(await Promise.race([result, Bun.sleep(100)])).toBe(reason);
    } finally {
      pending.resolve(synthetic);
      await result;
    }
    expect(queries).toBe(during === 'lookup' ? 0 : 1);
  }
});

test('tunnel fails before DNS for local names, invalid authorities and unsupported ports', async () => {
  let calls = 0;
  for (const name of [
    'example.org:80',
    'example.org:443/',
    'a.internal:443',
    'localhost:443',
    'local.test:443',
    'user@example.org:443',
    '[::1]:443',
    'example.org:443\n',
    'bad..name:443',
    'a.LoCaL:443',
    'a.Kite:443',
    'bad-.example:443',
    'a.' + 'b'.repeat(64) + ':443',
  ]) {
    const error = await resolveTunnel(name, async () => {
      calls++;
      return [];
    }).catch((error) => error);
    expect(error.message).toBe('egress_denied');
  }
  expect(calls).toBe(0);
});

test('a cancelled GET stops waiting for DNS and discards late results', async () => {
  const signal = new AbortController();
  let complete!: (entry: { address: string; family: number }) => void;
  const pending = resolveForGet(
    'example.org',
    signal.signal,
    async () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  signal.abort(new Error('cancelled'));
  await expect(pending).rejects.toThrow('cancelled');
  complete({ address: '93.184.216.34', family: 4 });
});

test('loopback ownership requires an active original service, exact prefix, session and root command', () => {
  const endpoints = new ActiveEndpoints();
  const owner = { sessionId: 's', executionId: 'job', rootWorkCommandId: 'work' };
  const target = { local: true, host: '127.0.0.1', port: 4100, path: '/secret/item' };
  const abort = new AbortController();
  endpoints.add(owner, 4100, '/secret/', abort.signal);
  const caller = { ...owner, executionId: 'consumer' };
  const bound = endpoints.match(target, caller);
  expect(bound?.executionId).toBe('job');
  expect(bound?.signal.aborted).toBeFalse();
  for (const patch of [
    { sessionId: 'other' },
    { rootWorkCommandId: 'other' },
    { rootWorkCommandId: undefined },
  ])
    expect(endpoints.match(target, { ...owner, ...patch })).toBeUndefined();
  for (const patch of [{ path: '/secret-other/' }, { host: 'localhost' }, { port: 4101 }])
    expect(endpoints.match({ ...target, ...patch }, owner)).toBeUndefined();
  const next = new AbortController();
  endpoints.add({ ...owner, executionId: 'replacement' }, 4100, '/fresh/', next.signal);
  expect(bound?.signal.aborted).toBeTrue();
  expect(endpoints.match(target, caller)).toBeUndefined();
  abort.abort();
  const fresh = { ...target, path: '/fresh/item' };
  const current = endpoints.match(fresh, caller);
  expect(current?.executionId).toBe('replacement');
  expect(current?.signal.aborted).toBeFalse();
  next.abort();
  expect(current?.signal.aborted).toBeTrue();
  expect(endpoints.match(fresh, caller)).toBeUndefined();
});

test('proxy rejects another job credential and stops accepting after cancellation', async () => {
  const first = new AbortController();
  const other = new AbortController();
  try {
    const target = await publicEgress(first.signal);
    const source = await publicEgress(other.signal);
    const token = Buffer.from('job:' + new URL(source.url).password).toString('base64');
    const probe = () =>
      new Promise<string>((resolve, reject) => {
        const socket = connect(target.port, '127.0.0.1');
        socket.once('error', reject);
        socket.setTimeout(2000, () => socket.destroy(Error('timeout')));
        socket.once('connect', () => {
          socket.write(
            'CONNECT example.org:443 HTTP/1.1\r\nHost: example.org:443\r\n' +
              'Proxy-Authorization: Basic ' +
              token +
              '\r\n\r\n',
          );
        });
        socket.once('data', (data) => {
          socket.destroy();
          resolve(data.toString());
        });
      });
    expect(await probe()).toContain('403 Forbidden');
    first.abort();
    await expect(probe()).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  } finally {
    first.abort();
    other.abort();
  }
});

test('revoking a service cancels a separate Job already waiting on its response', async () => {
  const endpoints = new ActiveEndpoints();
  const stop = new AbortController();
  const owner = { sessionId: 's', executionId: 'provider', rootWorkCommandId: 'run' };
  const started = Promise.withResolvers<void>();
  const server = createServer((_request, response) => {
    response.writeHead(200);
    response.write('incomplete');
    started.resolve();
  });
  try {
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('port unavailable');
    const target = { local: true, host: '127.0.0.1', port: address.port, path: '/token/item' };
    endpoints.add(owner, address.port, '/token/', stop.signal);
    const bound = endpoints.match(target, { ...owner, executionId: 'reader' })!;
    const result = managedGet(target, bound.signal);
    await started.promise;
    stop.abort();
    await expect(result).rejects.toThrow('network_request_failed');
    expect(endpoints.match(target, owner)).toBeUndefined();
  } finally {
    stop.abort();
    server.closeAllConnections();
    server.close();
  }
});
