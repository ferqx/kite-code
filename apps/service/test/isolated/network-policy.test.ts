import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveModelTransport } from '../../src/model-transport';
import {
  proxyForNetworkPolicy,
  readDesktopNetworkPolicy,
  resolveNetworkPolicy,
} from '../../src/network-policy';

test('direct is the default and never consults the OS', async () => {
  let reads = 0;
  const policy = await resolveNetworkPolicy(undefined, async () => {
    reads++;
    return { https: 'http://127.0.0.1:1234' };
  });
  expect(reads).toBe(0);
  expect(policy.mode).toBe('direct');
  expect(policy.proxy).toEqual({});
  expect(Object.isFrozen(policy.proxy)).toBe(true);
});

test('system policy snapshots its exit and never silently falls back to direct', async () => {
  const source = { https: 'http://127.0.0.1:1234', noProxy: 'localhost' };
  const policy = await resolveNetworkPolicy('system', async () => source);
  source.https = 'http://127.0.0.1:4321';
  expect(policy.proxy.https).toBe('http://127.0.0.1:1234');
  expect(policy.digest).not.toBe((await resolveNetworkPolicy('direct')).digest);
  expect((await resolveNetworkPolicy('system', async () => ({}))).proxy).toEqual({});
  await expect(resolveNetworkPolicy('auto')).rejects.toThrow('network_proxy_mode_invalid');
  await expect(
    resolveNetworkPolicy('system', async () => {
      throw new Error('unavailable');
    }),
  ).rejects.toThrow('unavailable');
});

test('explicit model policy ignores environment and uses only its selected route', async () => {
  for (const mode of ['direct', 'system'] as const) {
    const requests: unknown[] = [];
    const networkPolicy = await resolveNetworkPolicy(mode, async () => ({
      https: 'http://127.0.0.1:1234',
    }));
    const transport = await resolveModelTransport({
      networkPolicy,
      env: { HTTPS_PROXY: 'http://unrelated.invalid:9999', NO_PROXY: '*' },
      systemProxy: async () => {
        throw new Error('must not reread');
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
      await transport.fetch('https://example.com/');
      expect(requests).toEqual([{ proxy: mode === 'direct' ? false : 'http://127.0.0.1:1234' }]);
      expect(Object.values(transport.workerBinding.environment).every((v) => v === undefined)).toBe(
        true,
      );
    } finally {
      await transport.close();
    }
  }
});

test('Desktop reads its owned config only; defaults to system and supports direct override', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-desktop-network-config-'));
  const path = join(root, 'kite-code.jsonc');
  try {
    let reads = 0;
    const system = async () => {
      reads++;
      return { https: 'http://127.0.0.1:1234' };
    };
    expect((await readDesktopNetworkPolicy(path, system)).mode).toBe('system');
    expect(reads).toBe(1);
    writeFileSync(path, '{"network":{"proxy":"direct"}}', { mode: 0o600 });
    expect((await readDesktopNetworkPolicy(path, system)).proxy).toEqual({});
    expect(reads).toBe(1);
    writeFileSync(path, '{"network":{"proxy":"http://not-approved.invalid:80"}}');
    await expect(readDesktopNetworkPolicy(path, system)).rejects.toThrow(
      'network_proxy_mode_invalid',
    );
    expect(reads).toBe(1);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('all desktop routes share bypass rules and never proxy local model endpoints', async () => {
  const proxy = 'http://127.0.0.1:1234';
  const policy = await resolveNetworkPolicy('system', async () => ({
    http: proxy,
    https: proxy,
    noProxy: '*.intranet.test,192.0.2.0/24',
  }));
  for (const target of [
    'http://localhost:11434',
    'http://127.7.8.9:11434',
    'http://[::1]:11434',
    'https://service.intranet.test',
    'https://192.0.2.5',
  ])
    expect(proxyForNetworkPolicy(policy, new URL(target))).toBeUndefined();
  expect(proxyForNetworkPolicy(policy, new URL('https://example.com'))).toBe(proxy);
});
