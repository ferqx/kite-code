import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Json } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { createClient } from '@kite-ai/client';
import { assembleProcessService } from '../../src/process-service';

const obj = (v: unknown) => v as Record<string, Json>;
test.each([
  'http',
  'stdio',
])('trusted workspace admits %s without per-source questions', async (kind) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-source-default-result-'))),
    workspace = join(root, 'workspace');
  mkdirSync(workspace);
  mkdirSync(join(workspace, '.kite-code'));
  writeFileSync(
    join(workspace, '.kite-code', 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        local:
          kind === 'stdio'
            ? {
                type: 'stdio',
                command: '/opt/bin/npx',
                args: ['-y', '@example/calendar', '--account', 'PRIVATE_ACCOUNT'],
              }
            : { type: 'http', url: 'https://controlled.invalid/mcp', auth: { type: 'none' } },
      },
    }),
  );
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  let service: Awaited<ReturnType<typeof assembleProcessService>> | undefined;
  try {
    service = await assembleProcessService({
      profile: {
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        profileAccessKey: profile.profileAccessKey,
      },
      instanceId: 'default-source',
      buildId: 'source-default',
      token: 'x'.repeat(64),
    });
    const client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      expected: {
        profile: service.bootstrap.profile,
        apiMajor: 1,
        requiredCapabilities: [
          'sessions',
          'extension_queries',
          'extensions_actions',
          'interactions',
        ],
      },
    });
    const info = await client.connect();
    const storeId = info.storeId;
    if (typeof storeId !== 'string') throw Error('default_store_unavailable');
    expect(info.subjectId).toBe('local-user');
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'owned',
      rootUri: pathToFileURL(workspace).href,
    });
    await client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: 'source default',
    });
    const trust = await client.getWorkspaceTrust('w', { storeId });
    await expect(client.getPluginReadiness('w', storeId, { warmOnly: true })).rejects.toMatchObject(
      { code: 'workspace_untrusted' },
    );
    await client.setWorkspaceTrust('w', {
      expectedStoreId: storeId,
      commandId: 'trust',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    const directory = obj(
      (await client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!.payload,
    );
    const server = obj((directory.items as Json[])[0]);
    const refreshServerId = String(server.id);
    expect(
      (await client.getPluginReadiness('w', storeId, { warmOnly: true })).readyServerIds,
    ).toEqual([]);
    expect(
      (await client.getPluginReadiness('w', storeId, { refreshServerId })).readyServerIds,
    ).toEqual([]);
    await expect(
      client.getPluginReadiness('w', storeId, { warmOnly: true, refreshServerId }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    // This source-only fixture does not ship a STDIO guardian.
    if (kind === 'stdio') expect(server.reason).toBe('mcp_stdio_asset_unavailable');
    else expect(server.admitted).toBe(true);
    await expect(
      client.invokeExtension('s', {
        kind: 'extension.invoke',
        commandId: 'default-review',
        expectedStoreId: storeId,
        extensionId: 'builtin.mcp.sources',
        actionId: 'mcp.source.approve',
        definitionVersion: '1',
        input: { serverId: server.id!, expectedReadSet: directory.readSet! },
      }),
    ).rejects.toMatchObject({ code: 'action_not_found' });
    expect((await client.listInteractions('s', { storeId, limit: 100 })).interactions).toHaveLength(
      0,
    );
    expect((await client.getView('s')).runs).toHaveLength(0);
  } finally {
    await service?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);
