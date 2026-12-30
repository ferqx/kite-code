import { expect, test } from 'bun:test';
import {
  type ClearPermissionGrantsRequest,
  createClient,
  type PermissionGrantPage,
  type PermissionMutation,
  readApprovalOptions,
  type ServerInfo,
} from '../../src';
import { backgroundSession } from '../fixtures/background-directory';

const profile = { dataRoot: '/chosen/grants', name: 'new', accessKey: 'fixture-key' };
const identity: ServerInfo = {
  profile,
  instanceId: 'instance',
  buildId: 'grants',
  apiMajor: 1,
  capabilities: ['sessions', 'permission_controls', 'permission_grants'],
  dataAvailability: 'available',
  storeId: 'store',
};
const revision = '9007199254740993';
const items = Array.from({ length: 202 }, (_, index) => ({
  seq: String(index + 1),
  grant: {
    id: `interaction-${index}`,
    originStoreId: 'store',
    sessionId: 's',
    workspaceId: 'w',
    kind: 'tool' as const,
    definitionId: 'fixture.command',
    definitionVersion: '1',
    inputDigest: 'a'.repeat(64),
    ruleId: 'fixture.command',
    contractId: 'fixture.command-scope',
    scope: { command: 'exact' },
    scopeDigest: 'b'.repeat(64),
    bindings: [{ kind: 'tool' as const, definitionId: 'fixture.command', definitionVersion: '1' }],
    presentation: { label: '本会话相同命令', details: ['exact'] },
    interactionId: `interaction-${index}`,
    decisionRevision: revision,
    executionId: `execution-${index}`,
  },
}));
function page(after = '0'): PermissionGrantPage {
  const batch = items.filter((row) => BigInt(row.seq) > BigInt(after)).slice(0, 200);
  return {
    storeId: 'store',
    sessionId: 's',
    revision,
    items: batch,
    upperSeq: '202',
    highWaterSeq: '203',
    nextAfterSeq: batch.at(-1)?.seq === '200' ? '200' : null,
    snapshotCursor: revision,
  };
}
function fixture(read: (request: Request) => Promise<Response> | Response) {
  const requests: { path: string; method: string }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      requests.push({
        path: new URL(request.url).pathname + new URL(request.url).search,
        method: request.method,
      });
      if (new URL(request.url).pathname === '/v1/server') return Response.json(identity);
      return read(request);
    },
  });
  const client = createClient({
    endpoint: server.url.href,
    token: 'fixture',
    expected: { profile, apiMajor: 1, requiredCapabilities: ['permission_grants'] },
  });
  return {
    client,
    requests,
    close() {
      client.disposeNetwork();
      server.stop(true);
    },
  };
}
async function rejected(work: Promise<unknown>, code: string) {
  let error: unknown;
  try {
    await work;
  } catch (value) {
    error = value;
  }
  expect((error as { code?: string })?.code).toBe(code);
}

test('complete grant directory keeps one original epoch and fixed upper through 202 entries without rebinding caller aliases', async () => {
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const f = fixture(async (request) => {
    const query = new URL(request.url).searchParams;
    if (!query.has('afterSeq')) {
      entered();
      await held;
    }
    return Response.json(page(query.get('afterSeq') ?? '0'));
  });
  try {
    await f.client.connect();
    const input = { storeId: 'store' };
    const read = f.client.listAllPermissionGrants('s', input);
    await waiting;
    input.storeId = 'replacement';
    release();
    expect(await read).toEqual(items);
    const pages = f.requests.filter((row) => row.path.includes('/permission-grants'));
    expect(pages).toHaveLength(2);
    expect(pages.every((row) => row.method === 'GET')).toBe(true);
    const last = new URL(pages[1]!.path, 'http://fixture');
    expect(Object.fromEntries(last.searchParams)).toEqual({
      storeId: 'store',
      limit: '200',
      afterSeq: '200',
      upperSeq: '202',
    });
  } finally {
    release();
    f.close();
  }
});

test('cross-session entries require a verified workspace rule or a direct child read bound to this root', async () => {
  const prefix = {
    ...items[0]!.grant,
    sessionId: 'other',
    ruleId: 'builtin.shell.command',
    contractId: 'builtin.shell.persistent-prefix',
    definitionId: 'shell.execute',
    bindings: [{ kind: 'tool' as const, definitionId: 'shell.execute', definitionVersion: '1' }],
    scope: { prefix: ['assetctl', 'upload'], environmentDigest: 'd'.repeat(64) },
  };
  let grant: PermissionGrantPage['items'][number]['grant'] = prefix;
  const f = fixture((request) =>
    Response.json(
      new URL(request.url).pathname.includes('/permission-grants')
        ? { ...page(), items: [{ seq: '1', grant }], nextAfterSeq: null }
        : {
            storeId: 'store',
            session: backgroundSession,
            snapshotCursor: '2',
            messages: [],
            executions: [],
            runs: [],
          },
    ),
  );
  try {
    await f.client.connect();
    const read = () => f.client.listPermissionGrants('s', { storeId: 'store' });
    expect((await read()).items[0]!.grant).toEqual(prefix);
    grant = { ...prefix, contractId: 'builtin.shell.workspace-command' };
    await rejected(read(), 'permission_scope_mismatch');
    grant = { ...grant, scope: { ...prefix.scope, prefix: ['git', 'ls-remote'] } };
    expect((await read()).items[0]!.grant).toEqual(grant);
    const definitionId = 'mcp.records.' + 'b'.repeat(32),
      definitionVersion = 'e'.repeat(64);
    const family = {
      ...prefix,
      definitionId,
      definitionVersion,
      familyRootSessionId: 's',
      ruleId: 'builtin.mcp.tool',
      contractId: 'builtin.mcp.session-tool',
      bindings: [{ kind: 'tool' as const, definitionId, definitionVersion }],
      scope: {
        boundary: '1'.repeat(64),
        registration: '2'.repeat(64),
        mcpReadProof: '3'.repeat(64),
      },
    };
    grant = family;
    expect((await read()).items[0]!.grant).toEqual(family);
    for (const change of [
      { familyRootSessionId: 'wrong' },
      { scope: { ...family.scope, mcpReadProof: 'bad' } },
      { definitionId: 'mcp.connect' },
      { bindings: prefix.bindings },
    ]) {
      grant = { ...family, ...change };
      await rejected(read(), 'permission_scope_mismatch');
    }
    const task = { rootSessionId: 's', rootWorkCommandId: 'work', rootWorkSeq: '1' };
    const group = {
      ...prefix,
      ruleId: 'builtin.files.read',
      contractId: 'builtin.files.read-slot',
      definitionId: 'files.read',
      definitionVersion: '5',
      bindings: [{ kind: 'tool' as const, definitionId: 'files.read', definitionVersion: '5' }],
      scope: { path: 'fixture', task },
    };
    grant = { ...group, familyRootSessionId: 's', scope: { path: 'fixture' } };
    expect((await read()).items[0]!.grant).toEqual(grant);
    grant = { ...grant, definitionId: 'files.write' };
    await rejected(read(), 'permission_scope_mismatch');
    grant = group;
    expect((await read()).items[0]!.grant).toEqual(group);
    grant = { ...group, scope: { ...group.scope, task: { ...task, rootSessionId: 'unrelated' } } };
    await rejected(read(), 'permission_scope_mismatch');
    grant = { ...group, definitionId: 'files.write' };
    await rejected(read(), 'permission_scope_mismatch');
    for (const changed of [
      { workspaceId: 'other-workspace' },
      { contractId: 'builtin.shell.session-command' },
      { ruleId: 'other.rule' },
      { bindings: items[0]!.grant.bindings },
      { scope: { ...prefix.scope, prefix: ['assetctl'] } },
      { scope: { ...prefix.scope, environmentDigest: 'invalid' } },
    ]) {
      grant = { ...prefix, ...changed };
      await rejected(read(), 'permission_scope_mismatch');
    }
  } finally {
    f.close();
  }
});

test('epoch drift and malformed original grant scope never publish a partial directory; invalid decimal input sends no business request', async () => {
  let value: PermissionGrantPage | undefined;
  const f = fixture((request) => {
    const after = new URL(request.url).searchParams.get('afterSeq');
    return Response.json(
      value ?? { ...page(after ?? '0'), ...(after ? { revision: '9007199254740994' } : {}) },
    );
  });
  try {
    await f.client.connect();
    await rejected(
      f.client.listAllPermissionGrants('s', { storeId: 'store' }),
      'directory_snapshot_changed',
    );
    const before = f.requests.length;
    await rejected(
      f.client.listPermissionGrants('s', { storeId: 'store', afterSeq: '9223372036854775808' }),
      'invalid_request',
    );
    expect(f.requests).toHaveLength(before);
    value = {
      ...page(),
      items: [{ ...items[0]!, grant: { ...items[0]!.grant, sessionId: 'other' } }],
    };
    await rejected(
      f.client.listPermissionGrants('s', { storeId: 'store' }),
      'permission_scope_mismatch',
    );
    value = { ...page(), snapshotCursor: '9223372036854775808' };
    await rejected(f.client.listPermissionGrants('s', { storeId: 'store' }), 'invalid_response');
  } finally {
    f.close();
  }
});

test('invalid clear receipt after a committed POST is unknown and only the original mutation lookup recovers its exact Session receipt', async () => {
  const original: ClearPermissionGrantsRequest = {
    expectedStoreId: 'store',
    commandId: 'clear',
    ifRevision: revision,
  };
  const applied: PermissionMutation = {
    commandId: 'clear',
    kind: 'permission.grants.clear',
    state: 'applied',
    receipt: { status: 'applied', sessionId: 's', revision: '9007199254740994' },
  };
  const posts: unknown[] = [];
  const f = fixture(async (request) => {
    if (request.method === 'POST') {
      posts.push(await request.json());
      return new Response('{', { headers: { 'content-type': 'application/json' } });
    }
    return Response.json(applied);
  });
  try {
    await f.client.connect();
    await rejected(f.client.clearPermissionGrants('s', original), 'network_outcome_unknown');
    expect(
      await f.client.getPermissionMutation(original.commandId, {
        storeId: original.expectedStoreId,
      }),
    ).toEqual(applied);
    expect(posts).toEqual([original]);
    expect(f.requests.filter((row) => row.method === 'POST')).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('reusable MCP approvals never bind a different actor, endpoint or local registration', () => {
  const digest = 'a'.repeat(64);
  const card = {
    definitionId: 'mcp.connect',
    definitionVersion: '1',
    sessionId: 'root',
    presentationSessionId: 'root',
    executionId: 'open',
  };
  const once = {
    kind: 'once' as const,
    optionId: 'once',
    presentation: { label: '允许一次', details: [] },
  };
  const option = {
    kind: 'scope',
    optionId: 'scope-' + digest,
    ruleId: 'builtin.mcp.connection',
    contractId: 'builtin.mcp.task-connection',
    bindings: [{ kind: 'tool', definitionId: card.definitionId, definitionVersion: '1' }],
    scope: {
      liveOwnerExecutionId: 'open',
      serverId: 'owned',
      identity: digest,
      task: { rootSessionId: 'root', rootWorkCommandId: 'work', rootWorkSeq: '1' },
    },
    presentation: { label: '允许后续执行', details: [] },
  };
  const request = {
    ...card,
    input: { serverId: 'owned' },
    policy: {
      mcpConnectionApproval: { serverName: 'Books', serverId: 'owned', sourceKind: 'user' },
    },
    options: [once, option],
  };
  expect(readApprovalOptions(request, card)).toHaveLength(2);
  for (const change of [
    { sessionId: 'child' },
    { executionId: 'other' },
    { presentationSessionId: 'other' },
    { definitionVersion: '2' },
  ])
    expect(
      readApprovalOptions(request, { ...card, ...change }).some((o) => o.kind === 'scope'),
    ).toBeFalse();
  expect(readApprovalOptions({ ...request, input: { serverId: 'wrong' } }, card)).toEqual([]);
  const tool = { ...card, definitionId: 'mcp.owned.' + 'a'.repeat(32), definitionVersion: digest };
  const bound = {
    ...option,
    contractId: 'builtin.mcp.session-tool',
    ruleId: 'builtin.mcp.tool',
    optionId: 'family-' + digest,
    bindings: [{ kind: 'tool', definitionId: tool.definitionId, definitionVersion: digest }],
    scope: { registration: digest, boundary: digest, mcpReadProof: digest },
  };
  const policy = { mcpApprovalNames: { serverName: 'Books', toolName: 'lookup' } };
  const query = { ...tool, policy, options: [once, bound] };
  expect(readApprovalOptions(query, tool)).toHaveLength(2);
  expect(
    readApprovalOptions(
      {
        ...query,
        policy: {
          policies: [policy, { mcpApprovalNames: { serverName: 'Other', toolName: 'lookup' } }],
        },
      },
      tool,
    ),
  ).toEqual([]);
  for (const change of [
    { scope: { ...bound.scope, registration: 'invalid' } },
    { scope: { ...bound.scope, mcpReadProof: null } },
    { bindings: option.bindings },
    { ruleId: 'other' },
  ])
    expect(
      readApprovalOptions({ ...query, options: [once, { ...bound, ...change }] }, tool),
    ).toEqual([once]);
});
