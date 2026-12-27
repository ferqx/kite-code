import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectProfile } from '@kite-ai/agent/profile';
import { launchPairedService, type PairedServiceSpawner } from '../../src/paired';

const proxyKeys = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
  'ALL_PROXY',
  'all_proxy',
] as const;
const secretEnvironment = {
  OPENAI_API_KEY: 'fixture-model-secret',
  ANTHROPIC_API_KEY: 'fixture-other-model-secret',
  OPENAI_ACCESS_TOKEN: 'fixture-access-token',
  CODEX_AUTH_TOKEN: 'fixture-codex-token',
  KITE_PAIRED_SECRET: 'fixture-arbitrary-secret',
  KITE_MARKETPLACE_OTHER_REGISTRY: 'fixture-unrelated-marketplace-setting',
  NODE_OPTIONS: '--trace-warnings',
  BUN_OPTIONS: '--smol',
  NODE_EXTRA_CA_CERTS: 'fixture-not-an-extra-ca.pem',
};
async function environment<T>(values: Record<string, string | undefined>, run: () => Promise<T>) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  try {
    // Windows treats uppercase and lowercase spellings as the same environment key.
    for (const key of Object.keys(values)) delete process.env[key];
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined) process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const inheritsHost = process.platform === 'win32' || process.platform === 'darwin';

test.skipIf(process.platform !== 'win32')(
  'Windows Desktop inherits the host environment',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-desktop-env-'));
    const report = join(root, 'report.json');
    const programFiles = 'C:\\Fixture Programs (x86)';
    const custom = '自定义 = fixture';
    let service: Awaited<ReturnType<typeof launchPairedService>> | undefined;
    try {
      service = await environment(
        { 'ProgramFiles(x86)': programFiles, KITE_PAIRED_SECRET: custom, KITE_EMPTY_FIXTURE: '' },
        () =>
          launchPairedService({
            entrypoint: join(import.meta.dir, '../fixtures/paired-proxy-child.ts'),
            profile: selectProfile({ dataRoot: join(root, 'data'), profile: 'disposable' }),
            instanceId: 'desktop-env',
            buildId: 'fixture-env',
            apiMajor: 1,
            requiredCapabilities: ['commands'],
            windowsDesktop: true,
            hostConfiguration: { report, requests: [] },
          }),
      );
      expect(JSON.parse(readFileSync(report, 'utf8')).desktopEnvironment).toEqual({
        programFiles: digest(programFiles),
        custom: digest(custom),
        empty: digest(''),
      });
      expect(
        JSON.stringify([service.bootstrap, service.client.serverInfo, service.diagnostics]),
      ).not.toContain(custom);
    } finally {
      await service?.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  20000,
);

const mirrorEnvironment = {
  KITE_MARKETPLACE_NPM_REGISTRY: 'HTTPS://NPM.fixture.invalid/registry/',
  KITE_MARKETPLACE_PYPI_INDEX: 'https://pypi.fixture.invalid/simple',
};

test.each([
  'upper',
  'lower',
] as const)('paired child inherits %s proxy inputs and honors NO_PROXY without publishing credentials', async (casing) => {
  const root = mkdtempSync(join(tmpdir(), 'kite-paired-proxy-'));
  const codexHome = join(root, 'explicit codex home');
  const bin = mkdtempSync(join(root, 'launchers-'));
  const toolDirectories = `"${join(root, '便携 工具')}";${join(root, 'more tools')}`;
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'disposable' });
  const requests: { url: string; authorization?: string }[] = [];
  const tunnels: { host: string; authorization?: string }[] = [];
  let originCalls = 0;
  const proxy = createServer((request, response) => {
    requests.push({ url: request.url!, authorization: request.headers['proxy-authorization'] });
    response.end('proxy-response');
  });
  proxy.on('connect', (request, socket) => {
    tunnels.push({ host: request.url!, authorization: request.headers['proxy-authorization'] });
    socket.end('HTTP/1.1 409 Fixture Proxy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
  const origin = createServer((_request, response) => {
    originCalls++;
    response.end('direct-response');
  });
  let service: Awaited<ReturnType<typeof launchPairedService>> | undefined;
  let captured: Readonly<Record<string, string>> | undefined;
  let expectedProxies: Record<string, string> = {};
  try {
    await Promise.all([
      new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve)),
    ]);
    const proxyAddress = proxy.address();
    const originAddress = origin.address();
    if (!proxyAddress || typeof proxyAddress === 'string') throw new Error('proxy_address');
    if (!originAddress || typeof originAddress === 'string') throw new Error('origin_address');
    const proxyUrl = `http://fixture-proxy-user:fixture-proxy-password@127.0.0.1:${proxyAddress.port}`;
    const keys =
      casing === 'upper'
        ? ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']
        : ['http_proxy', 'https_proxy', 'no_proxy'];
    const selected = { [keys[0]!]: proxyUrl, [keys[1]!]: proxyUrl, [keys[2]!]: '127.0.0.1' };
    const httpUrl = 'http://paired-proxy.invalid/outbound';
    const httpsUrl = 'https://paired-proxy.invalid/outbound';
    const directUrl = `http://127.0.0.1:${originAddress.port}/bypass`;
    const spawnChild: PairedServiceSpawner = (command, { env }) => {
      captured = env;
      return Bun.spawn([...command], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    };
    await environment(
      {
        ...Object.fromEntries(proxyKeys.map((key) => [key, undefined])),
        ...secretEnvironment,
        ...mirrorEnvironment,
        ALL_PROXY: 'http://fixture-unused-all-proxy.invalid',
        all_proxy: 'http://fixture-unused-lower-all-proxy.invalid',
        ...selected,
        PATH: bin,
        SAMPLE_ROOT: root,
        SAMPLE_SECRET_ROOT: root,
        CODEX_HOME: codexHome,
        KITE_SHELL_TOOL_DIRS: toolDirectories,
        RUSTUP_HOME: join(root, 'rustup'),
        CARGO_HOME: join(root, 'cargo'),
      },
      async () => {
        // Windows may expose both spellings for one case-insensitive host key.
        expectedProxies = Object.fromEntries(
          proxyKeys.slice(0, inheritsHost ? 8 : 6).flatMap((key) => {
            const value = process.env[key];
            return value === undefined ? [] : [[key, value]];
          }),
        );
        service = await launchPairedService({
          entrypoint: join(import.meta.dir, '../fixtures/paired-proxy-child.ts'),
          profile,
          instanceId: `proxy-${casing}`,
          buildId: 'fixture-proxy-build',
          apiMajor: 1,
          requiredCapabilities: ['commands'],
          hostConfiguration: {
            report: join(root, 'report.json'),
            requests: [httpUrl, httpsUrl, directUrl],
          },
          ...(casing === 'lower' ? { spawnChild } : {}),
        });
      },
    );
    const reportText = readFileSync(join(root, 'report.json'), 'utf8');
    const report = JSON.parse(reportText);
    expect(report.pid).toBe(service!.pid);
    expect(report.pid).not.toBe(process.pid);
    expect(report.proxies).toEqual(
      Object.fromEntries(
        Object.entries(expectedProxies).map(([key, value]) => [key, digest(value)]),
      ),
    );
    expect(report.inheritedKeys).toEqual(
      inheritsHost
        ? Object.keys(secretEnvironment).filter(
            (key) => !['NODE_OPTIONS', 'BUN_OPTIONS'].includes(key),
          )
        : [],
    );
    expect(report.codexHomeDigest).toBe(digest(codexHome));
    expect(report.toolDirectoriesDigest).toBe(inheritsHost ? digest(toolDirectories) : null);
    expect(report.rawRegistryMirrors).toEqual({
      npm: digest(mirrorEnvironment.KITE_MARKETPLACE_NPM_REGISTRY),
      pypi: digest(mirrorEnvironment.KITE_MARKETPLACE_PYPI_INDEX),
    });
    expect(report.registryMirrors).toEqual({
      npm: digest('https://npm.fixture.invalid/registry/'),
      pypi: digest('https://pypi.fixture.invalid/simple'),
    });
    expect(report.startupContainsProxyCredential).toBe(false);
    expect(report.responses[0]).toEqual({ url: httpUrl, status: 200, text: 'proxy-response' });
    expect(report.responses[1].url).toBe(httpsUrl);
    expect(report.responses[2]).toEqual({ url: directUrl, status: 200, text: 'direct-response' });
    expect(requests).toEqual([
      {
        url: httpUrl,
        authorization: `Basic ${Buffer.from('fixture-proxy-user:fixture-proxy-password').toString('base64')}`,
      },
    ]);
    expect(tunnels).toEqual([
      {
        host: 'paired-proxy.invalid:443',
        authorization: `Basic ${Buffer.from('fixture-proxy-user:fixture-proxy-password').toString('base64')}`,
      },
    ]);
    expect(originCalls).toBe(1);
    // Source-only checkouts may lack the separately packaged trace runtime.
    expect(service!.diagnostics.filter((code) => code !== 'trace_unavailable')).toEqual([]);
    const published = JSON.stringify({
      bootstrap: service!.bootstrap,
      info: service!.client.serverInfo,
    });
    expect(published).not.toContain('fixture-proxy-password');
    for (const value of Object.values(secretEnvironment)) expect(published).not.toContain(value);
    for (const mirror of Object.values(mirrorEnvironment)) {
      expect(reportText.includes(mirror)).toBe(false);
      expect(published.includes(mirror)).toBe(false);
    }
    if (captured && inheritsHost) {
      expect(captured.SAMPLE_SECRET_ROOT).toBe(root);
      expect(captured.KITE_PAIRED_SECRET).toBe(secretEnvironment.KITE_PAIRED_SECRET);
      expect(captured.NODE_OPTIONS).toBeUndefined();
      expect(captured.BUN_OPTIONS).toBeUndefined();
    } else if (captured) {
      expect(Object.keys(captured).sort()).toEqual(
        [
          'PATH',
          'LANG',
          'HOME',
          ...(process.platform === 'win32' ? ['USERPROFILE'] : []),
          ...Object.keys(expectedProxies),
          'CODEX_HOME',
          'SAMPLE_ROOT',
          'RUSTUP_HOME',
          'CARGO_HOME',
          ...Object.keys(mirrorEnvironment),
          ...(process.platform === 'win32' ? ['KITE_SHELL_TOOL_DIRS'] : []),
        ].sort(),
      );
      for (const [key, value] of Object.entries(expectedProxies)) expect(captured[key]).toBe(value);
      expect(captured.SAMPLE_ROOT).toBe(root);
      expect(captured.SAMPLE_SECRET_ROOT).toBeUndefined();
      expect(captured.CODEX_HOME).toBe(codexHome);
      expect(captured.RUSTUP_HOME).toBe(join(root, 'rustup'));
      expect(captured.CARGO_HOME).toBe(join(root, 'cargo'));
      expect(captured.KITE_SHELL_TOOL_DIRS).toBe(
        process.platform === 'win32' ? toolDirectories : undefined,
      );
    }
    await service!.close();
    expect(await service!.exited).toBe(0);
  } finally {
    await service?.close();
    proxy.closeAllConnections();
    origin.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => proxy.close(() => resolve())),
      new Promise<void>((resolve) => origin.close(() => resolve())),
    ]);
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
