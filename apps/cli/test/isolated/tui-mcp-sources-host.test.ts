import { expect, test } from 'bun:test';
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { acquireProfileAccess } from '@kite-ai/agent/profile-access';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { type AgentClient, createClient, type QueryResponse } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { createDefaultProcessConfiguration } from '@kite-ai/service/configuration';
import type { TuiMcpSourceSnapshot } from '@kite-ai/ui/tui';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { initializeLivePermissionFixture } from '../../../service/test/fixtures/live-permission-fixture';
import { mcpSha } from '../../host/mcp-selection-intents';
import { createTuiMcpSourcePort, decodeMcpSourcePage } from '../../host/tui-mcp-sources';

async function fixture(many = false) {
  const root = realpathSync(temporaryDirectory('kite-source-host-')),
    workspace = join(root, 'workspace');
  privateDirectory(workspace);
  privateDirectory(join(workspace, '.kite-code'));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const access = acquireProfileAccess(profile);
  let rpc = 0,
    models = 0,
    vault = 0;
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      rpc++;
      return new Response(null, { status: 500 });
    },
  });
  const model = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      models++;
      return new Response(null, { status: 500 });
    },
  });
  const source = {
    type: 'http',
    url: peer.url.href + 'PRIVATE_RAW_SOURCE_MARKER',
    auth: { type: 'none' },
  };
  const declarations = Object.fromEntries(
    Array.from({ length: many ? 102 : 2 }, (_, i) => [
      i ? `source-${i}` : 'target',
      { ...source, ...(i === 1 ? { enabled: false } : {}) },
    ]),
  );
  if (many) declarations['invalid name 🙂'] = source;
  const sourcePath = join(workspace, '.kite-code/mcp.json');
  writeFileSync(sourcePath, JSON.stringify({ mcpServers: declarations }), { mode: 0o600 });
  writeFileSync(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify({
      providers: {
        fixed: { type: 'openai-compatible', baseURL: model.url.href + 'v1', models: { fixed: {} } },
      },
    }),
    { mode: 0o600 },
  );
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined,
    runtime: ReturnType<typeof createRuntime> | undefined;
  let service: Awaited<ReturnType<typeof startService>> | undefined,
    client: AgentClient | undefined;
  let reads = 0,
    posts = 0,
    commandGets = 0;
  const current = () => {
    if (!client) throw Error('owned_source_client_closed');
    return client;
  };
  const storeId = () => {
    const id = current().serverInfo?.storeId;
    if (!id) throw Error('owned_source_store_missing');
    return id;
  };
  const tracked = {
    get serverInfo() {
      return current().serverInfo;
    },
    async getView(...args: Parameters<AgentClient['getView']>) {
      reads++;
      return current().getView(...args);
    },
    async listAllWorkspaces(...args: Parameters<AgentClient['listAllWorkspaces']>) {
      reads++;
      return current().listAllWorkspaces(...args);
    },
    async queryExtension(...args: Parameters<AgentClient['queryExtension']>) {
      reads++;
      return current().queryExtension(...args);
    },
    async invokeExtension(...args: Parameters<AgentClient['invokeExtension']>) {
      posts++;
      return current().invokeExtension(...args);
    },
    async getCommand(...args: Parameters<AgentClient['getCommand']>) {
      reads++;
      commandGets++;
      return current().getCommand(...args);
    },
  };
  async function start() {
    const backend = createTemporaryCredentialBackend();
    const configuration = createDefaultProcessConfiguration({
      userConfigurationPath: profile.profilePath + '/config.jsonc',
      profile,
      observerSubjectId: 'owner',
      mcpSources: { http: { allowLoopbackForTests: true } },
      credentialBackend: {
        ...backend,
        async resolve(ref) {
          vault++;
          return backend.resolve(ref);
        },
      },
      permissionPolicy: {
        readPolicy: (request) => ({
          mode: 'full',
          workspaceTrust: true,
          revision: 'owned-source-policy',
          allowed: [
            {
              kind: request.kind,
              definitionId: request.definitionId,
              definitionVersion: request.definitionVersion,
            },
          ],
        }),
      },
    });
    store = await openSqliteStore(profile);
    runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      permissions: configuration.permissions!,
      extensions: configuration.extensions,
      supportsExtensionInputs: configuration.supportsExtensionInputs,
      resolveRunConfiguration: configuration.resolveRunConfiguration,
      resolveRecoveryRunConfiguration: configuration.resolveRecoveryRunConfiguration,
    });
    configuration.permissionManagement?.(runtime);
    service = await startService({
      runtime,
      subjectId: 'owner',
      buildId: 'owned-source-host',
      profile: {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: profile.profileAccessKey,
      },
      configurationManagement: configuration.configurationManagement!(runtime),
    });
    client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      bootstrap: service.bootstrap,
      expected: {
        profile: service.bootstrap.profile,
        apiMajor: 1,
        requiredCapabilities: ['commands', 'extension_queries', 'extensions_actions'],
      },
    });
    await client.connect();
  }
  async function stop() {
    client?.disposeNetwork();
    client = undefined;
    if (service) {
      await service.close();
      service = undefined;
    }
    if (runtime) {
      await runtime.close();
      runtime = undefined;
    }
    if (store) {
      await store.close();
      store = undefined;
    }
  }
  const port = () => createTuiMcpSourcePort(tracked, storeId());
  try {
    await start();
    const id = storeId();
    if (many)
      for (let n = 0; n < 101; n++)
        await current().createWorkspace({
          expectedStoreId: id,
          id: `w-${String(n).padStart(3, '0')}`,
          name: 'unused',
          rootUri: pathToFileURL(workspace).href,
        });
    await current().createWorkspace({
      expectedStoreId: id,
      id: 'w-zz',
      name: 'owned',
      rootUri: pathToFileURL(workspace).href,
    });
    for (const s of ['s', 'another-s'])
      await current().createSession({
        expectedStoreId: id,
        commandId: `create-${s}`,
        sessionId: s,
        workspaceId: 'w-zz',
        title: 'owned',
      });
    for (const sessionId of ['s', 'another-s'])
      await initializeLivePermissionFixture({
        runtime: runtime!,
        profile,
        expectedStoreId: id,
        subjectId: 'owner',
        sessionId,
        workspaceId: 'w-zz',
        mode: 'full',
        trusted: true,
      });
    return {
      root,
      workspace,
      sourcePath,
      profile,
      tracked,
      port,
      get client() {
        return current();
      },
      get store() {
        return store!;
      },
      get runtime() {
        return runtime!;
      },
      counts() {
        return { reads, posts, commandGets, rpc, models, vault };
      },
      async close() {
        await stop();
        access.lock.release();
        peer.stop(true);
        model.stop(true);
        rmSync(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await stop();
    access.lock.release();
    peer.stop(true);
    model.stop(true);
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
test('Source Host uses complete public Workspace and safe Source pagination; invalid safe names retain original IDs', async () => {
  const f = await fixture(true);
  try {
    expect(await f.client.listWorkspaces()).toHaveLength(100);
    const snapshot = await f.port().read('s', new AbortController().signal);
    expect(snapshot.workspaceId).toBe('w-zz');
    expect(snapshot.items).toHaveLength(103);
    const invalid = snapshot.items.find((row) => row.name.startsWith('invalid-'))!;
    expect(invalid.id).toBe(`mcp-${mcpSha({ name: 'invalid name 🙂', scope: 'workspace' })}`);
    expect(invalid.id).not.toBe(`mcp-${mcpSha({ name: invalid.name })}`);
    expect(invalid.transport).toBeNull();
    expect(JSON.stringify(snapshot.items)).not.toContain('PRIVATE_RAW_SOURCE_MARKER');
    expect(JSON.stringify(snapshot.items)).not.toContain('127.0.0.1');
    expect(snapshot.items.find((row) => row.name === 'source-1')?.enabled).toBe(false);
    expect(f.counts().posts).toBe(0);
  } finally {
    await f.close();
  }
});
test('changed Source page versions and malformed finite envelopes never yield a partial complete snapshot', async () => {
  const f = await fixture(true);
  try {
    let pages = 0;
    const altered = {
      ...f.tracked,
      async queryExtension(...args: Parameters<AgentClient['queryExtension']>) {
        const result = await f.tracked.queryExtension(...args);
        if (args[2] === 'mcp.sources' && pages++ > 0)
          (result[0]!.payload as Record<string, unknown>).registryRevision = 'e'.repeat(64);
        return result;
      },
    };
    let changedPageError: unknown;
    try {
      await createTuiMcpSourcePort(altered, f.client.serverInfo!.storeId!).read(
        's',
        new AbortController().signal,
      );
    } catch (error) {
      changedPageError = error;
    }
    expect(changedPageError).toBeInstanceOf(Error);
    if (!(changedPageError instanceof Error)) throw Error('expected_source_directory_rejection');
    expect(changedPageError.message).toContain('mcp_source_directory_changed');
    expect(pages).toBe(2);
    expect(f.counts().posts).toBe(0);
    const result = await f.client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {
      limit: 25,
    });
    for (const mutate of [
      (r: QueryResponse) => {
        (r[0]!.payload as Record<string, unknown>).nextAfterId = `mcp-${'0'.repeat(64)}`;
      },
      (r: QueryResponse) => {
        r[0]!.actions.push({} as never);
      },
      (r: QueryResponse) => {
        (r[0]!.payload as Record<string, unknown>).raw = 'private';
      },
      (r: QueryResponse) => {
        (r[0]!.payload as Record<string, unknown>).errors = {
          'approval,binding': null,
          'user,workspace': null,
        };
      },
      (r: QueryResponse) => {
        const payload = r[0]!.payload as { readSet: TuiMcpSourceSnapshot['readSet'] };
        payload.readSet!.user.error = 'x'.repeat(64 * 1024);
      },
    ]) {
      const bad = structuredClone(result);
      mutate(bad);
      expect(() => decodeMcpSourcePage(bad)).toThrow();
    }
    expect(f.counts()).toMatchObject({ rpc: 0, models: 0, vault: 0 });
  } finally {
    await f.close();
  }
}, 20000);
test('finite Source pages preserve the 8192 caller budget and refuse one extra row without a partial snapshot or POST', async () => {
  const f = await fixture();
  try {
    const actual = await f.client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {
      limit: 25,
    });
    const template = decodeMcpSourcePage(actual).items[0]!;
    // Real public scope/version and row shape; synthetic pages qualify only the caller budget.
    let count = 8192,
      pages = 0;
    const paged = {
      ...f.tracked,
      async queryExtension(...args: Parameters<AgentClient['queryExtension']>) {
        if (args[2] !== 'mcp.sources') return f.tracked.queryExtension(...args);
        pages++;
        const input = args[3] as { afterId?: string; limit: number },
          start = input.afterId ? Number.parseInt(input.afterId.slice(4), 16) + 1 : 0;
        expect(input.limit).toBe(25);
        const items = Array.from({ length: Math.min(25, count - start) }, (_, i) => ({
          ...template,
          id: `mcp-${(start + i).toString(16).padStart(64, '0')}`,
          name: `source-${start + i}`,
        }));
        const result = structuredClone(actual);
        Object.assign(result[0]!.payload as Record<string, unknown>, {
          items,
          nextAfterId: start + items.length < count ? items.at(-1)!.id : null,
        });
        return result;
      },
    };
    const port = createTuiMcpSourcePort(paged, f.client.serverInfo!.storeId!);
    expect((await port.read('s', new AbortController().signal)).items).toHaveLength(8192);
    expect(pages).toBe(328);
    count = 8193;
    pages = 0;
    await expect(port.read('s', new AbortController().signal)).rejects.toThrow(
      'mcp_source_directory_limit',
    );
    expect(pages).toBe(328);
    expect(f.counts()).toMatchObject({ posts: 0, rpc: 0, models: 0, vault: 0 });
  } finally {
    await f.close();
  }
}, 20000);
