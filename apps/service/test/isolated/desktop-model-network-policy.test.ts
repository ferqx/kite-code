import { expect, test } from 'bun:test';
import { discoverProviderModels } from '../../src/model-providers';
import { resolveModelTransport } from '../../src/model-transport';
import { resolveNetworkPolicy } from '../../src/network-policy';

test('paired worker keeps the admitted direct/system snapshot without ambient rediscovery', async () => {
  for (const mode of ['direct', 'system'] as const) {
    const policy = await resolveNetworkPolicy(mode, async () => ({
      https: 'http://127.0.0.1:1234',
    }));
    const parent = await resolveModelTransport({ networkPolicy: policy });
    const requests: unknown[] = [];
    const binding = structuredClone(parent.workerBinding);
    const worker = await resolveModelTransport({
      networkPolicy: binding.networkPolicy,
      env: { HTTPS_PROXY: 'http://wrong.invalid:9999', NO_PROXY: '*' },
      systemProxy: async () => {
        throw Error('worker must not rediscover');
      },
      fetch: Object.assign(
        async (_input: unknown, init: unknown) => {
          requests.push(init);
          return new Response('ok');
        },
        { preconnect() {} },
      ) as unknown as typeof fetch,
    });
    try {
      await worker.fetch('https://example.com/');
      expect(requests).toEqual([{ proxy: mode === 'direct' ? false : 'http://127.0.0.1:1234' }]);
      expect(worker.snapshot).toEqual(parent.snapshot);
    } finally {
      await Promise.all([parent.close(), worker.close()]);
    }
  }
});

test('provider discovery uses the supplied paired system policy through a real loopback proxy', async () => {
  const urls: string[] = [];
  const proxy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      urls.push(request.url);
      return Response.json({ data: [{ id: 'fixture-model' }] });
    },
  });
  try {
    const policy = await resolveNetworkPolicy('system', async () => ({
      http: `http://127.0.0.1:${proxy.port}`,
    }));
    const names = await discoverProviderModels(
      'http://provider.invalid/v1',
      undefined,
      undefined,
      undefined,
      policy,
    );
    expect(names).toEqual(['fixture-model']);
    expect(urls).toEqual(['http://provider.invalid/v1/models']);
  } finally {
    proxy.stop(true);
  }
});
