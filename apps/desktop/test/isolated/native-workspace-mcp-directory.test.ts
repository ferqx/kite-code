import { expect, test } from 'bun:test';
import { fileServerId } from '@kite-ai/agent/mcp-entry';
import type { AgentClient, McpSourceIdentity, McpSourceItem } from '@kite-ai/client';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { NativeMcpSettings } from '../../electron/mcp-settings';
import type { NativeWorkspaceMcpRequest } from '../../src/mcp-bridge';
import { isNativeSettingsReply, isNativeSettingsRequest } from '../../src/native-settings-bridge';

const digest = 'a'.repeat(64);
const scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 'session' };
const request: NativeWorkspaceMcpRequest = {
  method: 'settings.workspaceMcp.read',
  generation: 1,
  expectedStoreId: 'store',
  sessionId: 'session',
  workspaceId: 'workspace',
};
const user: McpSourceIdentity = {
  kind: 'user',
  pathDigest: '1'.repeat(64),
  rootIdentity: '2'.repeat(64),
};
const project: McpSourceIdentity = {
  kind: 'workspace',
  pathDigest: '3'.repeat(64),
  rootIdentity: '4'.repeat(64),
};
const plugin: McpSourceIdentity = { ...project, pathDigest: '5'.repeat(64) };
function source(
  name: string,
  identity: McpSourceIdentity,
  reason: string | null = null,
  enabled = true,
): McpSourceItem {
  return {
    id: fileServerId(name, identity.kind === 'user' ? 'user' : 'workspace'),
    name,
    source: identity,
    rawEntryDigest: digest,
    transportDigest: digest,
    configDigest: digest,
    transport: 'http',
    enabled,
    admitted: enabled && reason === null,
    reason,
  };
}
function page(items: readonly McpSourceItem[]) {
  return [
    {
      extensionId: 'builtin.mcp.sources',
      contentType: 'builtin.mcp.sources',
      contentVersion: 1,
      summary: 'directory',
      actions: [],
      artifactRefs: [],
      payload: {
        items: [...items].sort((a, b) => a.id.localeCompare(b.id)),
        nextAfterId: null,
        registryRevision: digest,
        errors: { user: null, workspace: null, approval: null, binding: null },
        readSet: {
          scopeDigest: digest,
          user: { identity: user, etag: digest, error: null },
          workspace: { identity: project, etag: digest, error: null },
          approvalEtag: digest,
          bindingEtag: digest,
          variablesDigest: digest,
        },
      },
    },
  ];
}
function fixture(hold?: () => Promise<void>) {
  let current: typeof scope | undefined = scope;
  let calls = 0;
  const client = {
    serverInfo: { storeId: 'store', subjectId: 'user' },
    getView: async () => ({
      storeId: 'store',
      session: { id: 'session', workspaceId: 'workspace', deletedAt: null },
    }),
    queryExtension: async (sessionId: string, extension: string, name: string) => {
      expect([sessionId, extension, name]).toEqual([
        'session',
        'builtin.mcp.sources',
        'mcp.sources',
      ]);
      calls++;
      await hold?.();
      return page([
        source('personal', user),
        source('created', project, 'mcp_project_approval_pending'),
        source('bundled', plugin),
        source('enabled', project),
      ]);
    },
  } as unknown as AgentClient;
  return {
    mcp: new NativeMcpSettings(
      client,
      () => current,
      () => {},
    ),
    clear: () => {
      current = undefined;
    },
    calls: () => calls,
  };
}

test('the root accepts only a scoped workspace MCP read without write or source credentials', () => {
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const extra of [{ workspaceId: undefined }, { operation: 'remove' }, { serverId: 'server' }])
    expect(() => decodeNativeRequest({ ...request, ...extra })).toThrow('invalid_native_request');
});
test('Main exposes only selected custom workspace names and configuration status', async () => {
  const f = fixture();
  const result = await f.mcp.workspaceDirectory(request);
  expect(result).toEqual({
    kind: 'settings.workspaceMcp.directory',
    directoryScope: {
      generation: 1,
      expectedStoreId: 'store',
      sessionId: 'session',
      workspaceId: 'workspace',
    },
    sources: [
      { name: 'created', state: 'needs_approval' },
      { name: 'enabled', state: 'configured' },
    ],
  });
  for (const other of [
    { generation: 2 },
    { expectedStoreId: 'foreign' },
    { workspaceId: 'other' },
    { sessionId: 'other' },
  ])
    await expect(f.mcp.workspaceDirectory({ ...request, ...other })).rejects.toThrow(
      'mcp_scope_unavailable',
    );
  expect(f.calls()).toBe(1);
  f.clear();
  await expect(f.mcp.workspaceDirectory(request)).rejects.toThrow('mcp_scope_unavailable');
});
test('an in-flight result cannot cross selection boundaries', async () => {
  let proceed!: () => void;
  const blocked = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const f = fixture(() => blocked);
  const result = f.mcp.workspaceDirectory(request);
  await Bun.sleep(0);
  f.clear();
  proceed();
  await expect(result).rejects.toThrow('native_selection_changed');
});

test('the Settings window accepts neither workspace MCP requests nor their results', async () => {
  expect(isNativeSettingsRequest(request)).toBe(false);
  const facts = await fixture().mcp.workspaceDirectory(request);
  const reply = (value: unknown) => isNativeSettingsReply(structuredClone({ ok: true, value }));
  expect(reply(facts)).toBe(false);
  expect(reply({ ...facts, sources: [] })).toBe(false);
});
