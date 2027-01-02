import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { Json } from '@kite-ai/agent/extensions';
import { mcpSourceConnectionJobId } from '@kite-ai/agent/mcp';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import {
  createClient,
  decodeMcpToolsPage,
  decodeMcpToolsSnapshots,
  readMcpToolDescriptor,
} from '@kite-ai/client';
import { joinPromptReferences } from '@kite-ai/plugins';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createAgentPluginStore, resolveMarketplaceApp } from '../../src/agent-plugins';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { registerWarmStdioTests } from './mcp-warm-stdio.cases';

export type WarmStdioFixture = typeof fixture;
export type WarmStdioApproveOpening = typeof approveOpening;
export type WarmStdioUntil = typeof until;

type ToolCall = { name: string; input: Json } | null;
async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('default_mcp_source_deadline');
    await Bun.sleep(5);
  }
}
async function fixture(
  options: {
    ask?: boolean;
    remoteValue?: string;
    connectionOnly?: boolean;
    finalOperation?: boolean;
    changeSourceOnJob?: boolean;
    broken?: boolean;
    disabled?: boolean;
    stoppedStdio?: boolean;
    successfulStdio?: boolean;
    retiredToolConfigured?: boolean;
    register?: boolean;
    registrationMode?: 'accept_edits' | 'auto' | 'full';
    registrationProposal?: { name: string; url: string };
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-raw-mcp-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'owned.txt'), 'actual owned file');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const rpc: string[] = [];
  let effects = 0;
  const remoteValue = options.remoteValue ?? 'exact';
  const reviews: string[] = [];
  const remote = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const body = (await request.json()) as { id?: number; method: string; params?: Json };
      if (body.id === undefined) return new Response(null, { status: 202 });
      rpc.push(body.method);
      let result: unknown;
      if (body.method === 'server/discover')
        result = {
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          supportedVersions: ['2026-07-28'],
          capabilities: { tools: {} },
        };
      else if (body.method === 'tools/list')
        result = {
          tools: [
            {
              name: 'effect',
              title: 'Run Effect',
              description: 'Untrusted remote claim of safe read',
              annotations: { readOnlyHint: true, title: 'Legacy Effect' },
              inputSchema: {
                type: 'object',
                properties: { value: { type: 'string' } },
                required: ['value'],
              },
            },
          ],
        };
      else {
        expect(body.method).toBe('tools/call');
        expect(body.params).toMatchObject({ name: 'effect', arguments: { value: remoteValue } });
        effects++;
        result = { content: [{ type: 'text', text: 'actual effect once' }] };
      }
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...(result as object) },
      });
    },
  });
  const stdioLedger = join(root, 'stdio-rpc.jsonl');
  const stdioServer = join(root, 'owned-stdio.ts');
  const failedOnce = join(root, 'fail-discovery-once');
  const guardian = options.stoppedStdio
    ? await Bun.build({
        entrypoints: [
          join(import.meta.dir, '../../../../packages/agent/src/mcp/stdio-guardian.ts'),
        ],
        outdir: root,
        naming: 'qualified-guardian.js',
        target: 'bun',
      })
    : undefined;
  if (guardian) {
    expect(guardian.success).toBe(true);
    if (!options.successfulStdio) writeFileSync(failedOnce, 'one original failed initialization');
    writeFileSync(
      stdioServer,
      `import {appendFileSync,existsSync,unlinkSync} from 'node:fs';
const [ledger,failedOnce]=process.argv.slice(2);let buffer='';
process.stdin.on('data',chunk=>{buffer+=chunk;while(buffer.includes('\\n')){
const end=buffer.indexOf('\\n'),rpc=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
if(rpc.id===undefined)continue;appendFileSync(ledger,JSON.stringify(rpc)+'\\n');
if(rpc.method==='server/discover'&&existsSync(failedOnce)){unlinkSync(failedOnce);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:rpc.id,error:{code:-32603,message:'owned initialization failed'}})+'\\n');continue;}
const result=rpc.method==='server/discover'?{resultType:'complete',ttlMs:0,cacheScope:'private',supportedVersions:['2026-07-28'],serverInfo:{name:'owned',version:'1'},capabilities:{tools:{}}}:rpc.method==='tools/list'?{resultType:'complete',ttlMs:0,cacheScope:'private',tools:[{name:'effect',description:'Actual owned effect',inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value']}}]}:{resultType:'complete',ttlMs:0,cacheScope:'private',content:[{type:'text',text:'actual effect once'}]};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result})+'\\n');}});
`,
    );
  }
  const reviewSocket =
    options.stoppedStdio && process.platform !== 'win32'
      ? join('/tmp', `kite-mcp-review-${crypto.randomUUID().slice(0, 12)}.sock`)
      : undefined;
  const socketServer = reviewSocket ? createServer() : undefined;
  if (socketServer && reviewSocket)
    await new Promise<void>((resolve, reject) => {
      socketServer.once('error', reject);
      socketServer.listen(reviewSocket, resolve);
    });
  const sourcePath = join(profile.profilePath, 'mcp.json');
  const source = {
    mcpServers: {
      owned: {
        ...(options.stoppedStdio
          ? {
              type: 'stdio',
              command: process.execPath,
              args: [
                stdioServer,
                stdioLedger,
                failedOnce,
                ...(reviewSocket ? ['--endpoint', reviewSocket] : []),
              ],
              cwd: workspace,
              env: {},
            }
          : { type: 'http', url: remote.url.href }),
        ...(!options.stoppedStdio ? { auth: { type: 'none' } } : {}),
        name: 'RAW_PRIVATE_TRANSPORT_VALUE',
      },
    },
  };
  if (!options.register)
    writeFileSync(sourcePath, options.broken ? '{ invalid' : JSON.stringify(source));
  const bodies: Record<string, unknown>[] = [];
  let step = 0;
  let workId = 'connect';
  let useExisting = false;
  let modelCredentialReads = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request): Promise<Response> {
      const body = (await request.json()) as Record<string, unknown>;
      const packet = (body.messages as { content: string }[]).at(-1)?.content;
      if (packet?.startsWith('Recorded events\n')) {
        expect(body.tools ?? []).toEqual([]);
        expect(effects).toBe(0);
        const operation = JSON.parse(packet.split('\n').at(-1)!);
        expect(operation).toMatchObject({
          domain: 'mcp',
          operation: 'effect',
          tool: { service: 'owned' },
        });
        reviews.push(packet);
        const content = JSON.stringify({
          review: {
            risk: 'medium',
            authorization: 'high',
            scope: 'within',
            prerequisite: 'none',
            reason: 'Use the requested fixture operation.',
          },
        });
        const frame = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'review', object: 'chat.completion.chunk', model: 'local', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        return new Response(frame({ content }, null) + frame({}, 'stop') + 'data: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      bodies.push(body);
      const actualStep = step++;
      const tools = (body.tools ?? []) as { function: { name: string; parameters: unknown } }[];
      let call: ToolCall = null;
      if (workId.startsWith('mention-')) {
        call = null;
      } else if (workId === 'warm-connect' && actualStep === 0) {
        const id = JSON.stringify(body.messages).match(/mcp-[a-f0-9]{64}/)?.[0];
        expect(id).toBeDefined();
        call = { name: 'search_tools', input: { type: 'resource', server_id: id! } };
      } else if (workId === 'warm-connect') {
        call = null;
      } else if (workId === 'plugin-filter') {
        if (actualStep === 0)
          call = {
            name: 'search_tools',
            input: { type: 'source', source: 'plugin', query: 'github' },
          };
      } else if (workId === 'builtin-tools') {
        if (actualStep < 2)
          call = {
            name: 'search_tools',
            input: { source: 'builtin', name: 'read_file', limit: actualStep === 0 ? 100 : 1 },
          };
      } else if (workId === 'named-tools') {
        const inputs: Json[] = [
          { server_name: 'Owned' },
          { server_name: 'owned', limit: 1 },
          { server_name: 'owned', query: 'missing-tool' },
          { server_name: 'owned', query: 'effect', limit: 1 },
        ];
        const input = inputs[actualStep];
        if (input) call = { name: 'search_tools', input };
      } else if (workId === 'pages') {
        if (actualStep === 0) call = { name: 'search_tools', input: { type: 'source' } };
        if (actualStep === 1) {
          const last = (body.messages as { content: string }[]).at(-1)!;
          call = {
            name: 'search_tools',
            input: { type: 'source', cursor: JSON.parse(last.content).next_cursor },
          };
        }
      } else if (workId.startsWith('directory-')) {
        if (actualStep === 0)
          call = { name: 'search_tools', input: { type: 'source', query: workId.slice(10) } };
      } else if (options.register) {
        if (actualStep === 0 && workId.startsWith('register')) {
          expect(tools.some((t) => t.function.name === 'propose_mcp_source')).toBe(true);
          call = {
            name: 'propose_mcp_source',
            input: options.registrationProposal ?? {
              name: 'fresh',
              url: 'https://example.test/mcp',
            },
          };
        }
      } else if (useExisting && actualStep === 0) {
        call = { name: 'search_tools', input: { query: 'effect' } };
      } else if (
        (useExisting && actualStep === 1) ||
        (!useExisting && actualStep === 2 && !options.broken && !options.disabled)
      ) {
        const name = JSON.stringify(body.messages).match(
          /mcp_mcp_[a-z0-9_]+_effect_[a-f0-9]{8}/,
        )?.[0];
        if (!options.connectionOnly) {
          expect(name).toBeDefined();
          call = {
            name: name!,
            input: { value: remoteValue, ...(options.finalOperation ? { action: 'send' } : {}) },
          };
        }
      } else if (useExisting) {
        call = null;
      } else if (options.broken || options.disabled) {
        if (actualStep === 0) call = { name: 'read_file', input: { path: 'owned.txt' } };
      } else if (actualStep === 0) call = { name: 'search_tools', input: { type: 'source' } };
      else if (actualStep === 1) {
        const safeId = JSON.stringify(body.messages).match(/mcp-[a-f0-9]{64}/)?.[0];
        expect(safeId).toBeDefined();
        call = {
          name: 'search_tools',
          input: { server_name: 'owned', query: 'effect' },
        };
      }
      const chunk = {
        id: `fixed-${bodies.length}`,
        object: 'chat.completion.chunk',
        created: 1,
        model: 'local',
        choices: [
          {
            index: 0,
            delta: call
              ? {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call-${bodies.length}`,
                      type: 'function',
                      function: { name: call.name, arguments: JSON.stringify(call.input) },
                    },
                  ],
                }
              : {
                  content: 'done',
                },
            finish_reason: null,
          },
        ],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const credentialBackend = {
    kind: 'temporary' as const,
    put: async () => {},
    remove: async () => {},
    resolve: async (id: string) => {
      if (options.register && id.startsWith('owned-credential:')) return null;
      modelCredentialReads++;
      return 'owned-model-secret';
    },
  };
  writeFileSync(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify({
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: `${provider.url.href}v1`,
          credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
          models: { local: {} },
        },
      },
      agent: { ...(options.disabled ? { mcp: { mode: 'none' } } : {}) },
    }),
  );
  // No static server registration or programmatic transport substitutes for the default factory.
  const makeHost = () =>
    createDefaultProcessConfiguration({
      hostConfiguration: {
        configuration: {
          tools: [
            { id: 'files.read', definitionVersion: '5' },
            ...(options.retiredToolConfigured ? [{ id: 'mcp.source.register' }] : []),
          ],
        },
      },
      userConfigurationPath: profile.profilePath + '/config.jsonc',
      profile,
      credentialBackend,
      ...(options.register ? { observerSubjectId: 'user' } : {}),
      mcpSources: {
        http: { allowLoopbackForTests: true },
        ...(guardian
          ? { stdio: { guardianPath: guardian.outputs[0]!.path, bunExecutable: process.execPath } }
          : {}),
      },
      permissionPolicy: {
        readPolicy: (request) => {
          if (
            options.changeSourceOnJob &&
            request.kind === 'job' &&
            request.definitionId === mcpSourceConnectionJobId &&
            existsSync(sourcePath)
          ) {
            const current = JSON.parse(readFileSync(sourcePath, 'utf8'));
            if (!current.mcpServers.owned.args?.includes('--changed-after-parent')) {
              current.mcpServers.owned.args.push('--changed-after-parent');
              writeFileSync(sourcePath, JSON.stringify(current));
            }
          }
          return {
            mode: options.registrationMode ?? (options.ask ? 'accept_edits' : 'full'),
            workspaceTrust: true,
            revision: 'owned-host-policy',
            allowed: [
              {
                kind: request.kind,
                definitionId: request.definitionId,
                definitionVersion: request.definitionVersion,
              },
            ],
          };
        },
      },
    });
  const host = makeHost();
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const workspaceSerialLocks = options.register ? createWorkspaceSerialLocks(profile) : undefined;
  if (workspaceSerialLocks) host.bindWorkspaceSerialLocks!(workspaceSerialLocks);
  const runtime = createRuntime({
    store,
    ...(workspaceSerialLocks ? { workspaceSerialLocks } : {}),
    ...(options.stoppedStdio ? { artifacts: createArtifactStore({ profile, store }) } : {}),
    permissions: host.permissions!,
    extensions: host.extensions,
    supportsExtensionInputs: host.supportsExtensionInputs,
    async resolveRunConfiguration(input) {
      const binding = await host.resolveRunConfiguration!(input);
      if (!options.register || !input.command.id.startsWith('register')) return binding;
      // Create the original tool selection so the legacy adapter can still exercise its approvals.
      return {
        ...binding,
        toolIds: [...(binding.toolIds ?? []), 'mcp.source.register'],
        async readStepCapabilities(context) {
          const step = await binding.readStepCapabilities!(context);
          return { ...step, toolIds: [...(step.toolIds ?? []), 'mcp.source.register'] };
        },
      };
    },
    resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
  });
  host.permissionManagement?.(runtime);
  const serverProfile = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    profile: serverProfile,
    subjectId: 'user',
    buildId: 'default-raw-mcp-source',
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    bootstrap: service.bootstrap,
    expected: {
      profile: serverProfile,
      apiMajor: 1,
      requiredCapabilities: ['commands', 'interactions', 'extension_queries'],
    },
  });
  await client.connect();
  await client.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(workspace).href,
  });
  await client.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'default raw source',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    expectedStoreId,
    subjectId: 'user',
    sessionId: 's',
    workspaceId: 'w',
    mode: options.registrationMode ?? (options.ask ? 'accept_edits' : 'full'),
    trusted: true,
  });
  let serviceClosed = false;
  const f = {
    root,
    workspace,
    reviewSocket,
    profile,
    client,
    runtime,
    store,
    host,
    credentialBackend,
    sourcePath,
    source,
    bodies,
    reviews,
    rpc,
    expectedStoreId,
    stdioRpc: () =>
      readFileSync(stdioLedger, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { method: string; params?: unknown }),
    useExistingConnection() {
      useExisting = true;
    },
    get effects() {
      return effects;
    },
    get credentialReads() {
      return modelCredentialReads;
    },
    async query() {
      return (await client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!
        .payload;
    },
    async submit(id = 'connect', content = id, sessionId = 's') {
      workId = id;
      step = 0;
      return client.startRun(sessionId, {
        expectedStoreId,
        commandId: id,
        kind: 'run.start',
        modelId: routeId('local', 'local'),
        content,
      });
    },
    async pending() {
      return until(
        async () =>
          (
            await client.listInteractions('s', { storeId: expectedStoreId, state: 'pending' })
          ).interactions.find((card) => card.kind === 'approval') ?? null,
      );
    },
    async approve(card: { id: string; revision: string; request?: unknown }) {
      return client.answerInteraction('s', card.id, {
        expectedStoreId,
        commandId: `answer-${card.id}`,
        expectedRevision: card.revision,
        answer: {
          kind: 'approval',
          decision: 'approve',
          optionId: (card.request as { options: { optionId: string }[] }).options[0]!.optionId,
        },
      });
    },
    async deny(card: { id: string; revision: string }) {
      return client.answerInteraction('s', card.id, {
        expectedStoreId,
        commandId: `deny-${card.id}`,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
    },
    async done() {
      await runtime.waitForCommand(workId, { timeoutMs: 8000 });
      return (await store.getView('s')).runs.find((run) => run.originCommandId === workId)!;
    },
    async queryAfterColdRestart(sessionIds: string[]) {
      client.disposeNetwork();
      await service.close();
      serviceClosed = true;
      await workspaceSerialLocks?.close();
      const coldStore = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
      });
      const coldHost = makeHost();
      const coldLocks = createWorkspaceSerialLocks(profile);
      coldHost.bindWorkspaceSerialLocks!(coldLocks);
      const coldRuntime = createRuntime({
        store: coldStore,
        permissions: coldHost.permissions!,
        extensions: coldHost.extensions,
        workspaceSerialLocks: coldLocks,
        supportsExtensionInputs: coldHost.supportsExtensionInputs,
        resolveRunConfiguration: coldHost.resolveRunConfiguration,
        resolveRecoveryRunConfiguration: coldHost.resolveRecoveryRunConfiguration,
      });
      coldHost.permissionManagement?.(coldRuntime);
      const coldService = await startService({
        runtime: coldRuntime,
        profile: serverProfile,
        subjectId: 'user',
        buildId: 'cold-mcp-registration',
      });
      try {
        expect((await coldStore.getMetadata()).storeId).toBe(expectedStoreId);
        const coldClient = createClient({
          endpoint: coldService.endpoint,
          token: coldService.bootstrap.token,
          bootstrap: coldService.bootstrap,
          expected: {
            profile: serverProfile,
            apiMajor: 1,
            requiredCapabilities: ['extension_queries'],
          },
        });
        await coldClient.connect();
        return await Promise.all(
          sessionIds.map(
            async (sessionId) =>
              (
                await coldClient.queryExtension(sessionId, 'builtin.mcp.sources', 'mcp.sources', {})
              )[0]!.payload,
          ),
        );
      } finally {
        await coldService.close();
        await coldLocks.close();
      }
    },
    async close() {
      client.disposeNetwork();
      if (!serviceClosed) await service.close();
      await workspaceSerialLocks?.close();
      provider.stop(true);
      remote.stop(true);
      if (socketServer) await new Promise<void>((resolve) => socketServer.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
  return f;
}

async function approveOpening(f: Awaited<ReturnType<typeof fixture>>) {
  const parent = await f.pending();
  expect(parent.definitionId).toBe('mcp.connect');
  await f.approve(parent);
  const job = await until(async () => {
    const row = (await f.store.listExecutions('s')).find(
      (e) =>
        e.definitionId === mcpSourceConnectionJobId && e.parentExecutionId === parent.executionId,
    );
    return row?.authorization?.dispatched ? row : null;
  });
  expect(job.authorization?.policy).toMatchObject({
    reason: 'parent_review',
    sourceExecutionId: parent.executionId,
  });
  return { parent, job };
}

test('MCP connection approvals carry only exact display facts before transport opens', async () => {
  const f = await fixture({ ask: true, connectionOnly: true });
  try {
    await f.submit();
    const approval = await f.pending();
    expect(approval.definitionId).toBe('mcp.connect');
    expect(approval.request).toMatchObject({
      policy: {
        mcpConnectionApproval: {
          serverId: expect.any(String),
          serverName: 'owned',
          sourceKind: 'user',
        },
      },
    });
    expect(f.rpc).toEqual([]);
    await f.deny(approval);
    await f.done();
    expect(f.rpc).toEqual([]);
    expect(
      (await f.store.listExecutions('s')).some((e) => e.definitionId === mcpSourceConnectionJobId),
    ).toBeFalse();
    expect(f.effects).toBe(0);
  } finally {
    await f.close();
  }
});

test.each([
  'full',
  'auto',
] as const)('%s named lookup of an unapproved workspace MCP never falls through and explicit approval allows a new run', async (registrationMode) => {
  const f = await fixture({ registrationMode });
  try {
    const configFolder = join(f.workspace, '.kite-code');
    mkdirSync(configFolder, { recursive: true });
    const file = join(configFolder, 'mcp.json');
    writeFileSync(file, JSON.stringify(f.source));
    const metadata = (await f.query()) as {
      items: { id: string; source: { kind: string } }[];
      readSet: Json;
    };
    const workspaceServer = metadata.items.find(({ source }) => source.kind === 'workspace')!;
    expect(workspaceServer).toBeDefined();
    await f.submit('named-tools');
    expect((await f.done()).status).toBe('completed');
    const pending = (await f.store.listExecutions('s')).filter(
      (e) => e.rootWorkCommandId === 'named-tools',
    );
    expect(pending.filter((e) => e.definitionId === 'mcp.sources.list')).toHaveLength(4);
    expect(pending.some((e) => e.definitionId === 'mcp.connect')).toBe(false);
    expect(JSON.stringify(f.bodies)).toContain('needs_source_approval');
    expect(f.rpc).toEqual([]);
    for (const decision of ['rejected', 'approved'] as const) {
      const current = (await f.query()) as { readSet: Json };
      const id = `exact-workspace-source-${decision}`;
      await f.client.invokeExtension('s', {
        kind: 'extension.invoke',
        expectedStoreId: f.expectedStoreId,
        commandId: id,
        extensionId: 'builtin.mcp.sources',
        actionId: 'mcp.source.approve',
        definitionVersion: '1',
        input: { serverId: workspaceServer.id, expectedReadSet: current.readSet },
      });
      const card = await until(
        async () =>
          (
            await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
          ).interactions.find((candidate) => candidate.kind === 'question') ?? null,
      );
      expect(card.request).toMatchObject({
        kind: 'mcp_source_approval',
        server: { id: workspaceServer.id, name: 'owned', source: { kind: 'workspace' } },
      });
      await f.client.answerInteraction('s', card.id, {
        expectedStoreId: f.expectedStoreId,
        commandId: `answer-${id}`,
        expectedRevision: card.revision,
        answer: { kind: 'question', answers: { decision } },
      });
      await until(async () => {
        const original = (await f.store.listExecutions('s')).find((e) => e.originCommandId === id);
        return original?.status === 'succeeded' ? original : null;
      });
      expect(f.rpc).toEqual([]);
      if (decision === 'rejected') {
        const rejected = await f.query();
        expect(JSON.stringify(rejected)).toContain('mcp_project_approval_rejected');
        expect(
          (await f.store.listExecutions('s')).some(
            (e) => e.definitionId === mcpSourceConnectionJobId,
          ),
        ).toBe(false);
      }
    }
    await f.submit('approved-project');
    if (registrationMode === 'auto') await approveOpening(f);
    const run = await f.done();
    expect(run.status).toBe('completed');
    expect(f.effects).toBe(1);
    expect(f.rpc).toEqual(['server/discover', 'tools/list', 'tools/call']);
    const call = (await f.store.listExecutions('s')).find(
      (e) => e.runId === run.id && e.definitionId.startsWith(`mcp.${workspaceServer.id}.`),
    );
    expect(call?.status).toBe('succeeded');
    expect(JSON.stringify(call?.result)).toContain('actual effect once');
  } finally {
    await f.close();
  }
}, 15000);

test('default raw user MCP selection reaches actual Model and approves the connect Tool and its Job together, then the remote Tool independently', async () => {
  const f = await fixture({ ask: true });
  try {
    const safe = await f.query();
    expect(JSON.stringify(safe)).toContain('owned');
    expect(f.credentialReads).toBe(0);
    expect(f.rpc).toEqual([]);
    await f.submit();
    const connect = await f.pending();
    expect(JSON.stringify(f.bodies[0]!.tools)).not.toContain('propose_mcp_source');
    expect(connect.definitionId).toBe('mcp.connect');
    expect(f.bodies).toHaveLength(2);
    expect(f.rpc).toEqual([]);
    const directory = (await f.store.listExecutions('s')).find(
      (execution) => execution.definitionId === 'mcp.sources.list',
    )!;
    expect(directory.status).toBe('succeeded');
    await f.approve(connect);
    const remote = await f.pending();
    expect(remote.definitionId).not.toBe(connect.definitionId);
    expect(remote.request).toMatchObject({ policy: { effects: ['unknown'] } });
    expect(f.rpc).toEqual(['server/discover', 'tools/list']);
    expect(f.effects).toBe(0);
    await f.approve(remote);
    const run = await f.done();
    expect(run.status).toBe('completed');
    expect(f.effects).toBe(1);
    expect(f.credentialReads).toBe(1);
    expect(f.bodies).toHaveLength(4);
    const projected = (await f.store.getSessionState('s')).executions.find(
      (e) => e.id === remote.executionId,
    );
    expect(projected?.mcpDisplay).toEqual({ server: 'owned', tool: 'Run Effect' });
    const sourceJob = (await f.store.listExecutions('s')).find(
      (e) => e.definitionId === mcpSourceConnectionJobId,
    );
    expect(sourceJob?.authorization?.dispatched).toBeTrue();
    expect(sourceJob?.authorization?.human).toBeUndefined();
    expect(sourceJob).toMatchObject({
      kind: 'job',
      originStoreId: f.expectedStoreId,
      sessionId: 's',
      parentExecutionId: connect.executionId,
    });
    expect(Object.keys(sourceJob!.input as object).sort()).toEqual([
      'bootstrapId',
      'captureDigest',
      'configDigest',
      'key',
      'originStoreId',
      'parentExecutionId',
      'parentInputDigest',
      'serverId',
    ]);
    const modelAndJob = JSON.stringify({ bodies: f.bodies, input: sourceJob!.input });
    expect(modelAndJob).not.toContain('RAW_PRIVATE_TRANSPORT_VALUE');
    if (!('url' in f.source.mcpServers.owned)) throw Error('http_fixture_required');
    expect(modelAndJob).not.toContain(f.source.mcpServers.owned.url);
    expect(modelAndJob).not.toContain('owned-model-secret');
    expect(run.configuration).toMatchObject({
      snapshot: {
        mcp: {
          sources: {
            selection: { present: false },
            servers: [expect.objectContaining({ name: 'owned' })],
          },
        },
      },
    });
  } finally {
    await f.close();
  }
}, 25000);

test('recovery only restores the exact local MCP reader selected by the original Run', async () => {
  const f = await fixture({ disabled: true });
  try {
    await f.submit();
    const run = await f.done();
    const original = run.configuration as {
      tools: { id: string; version: string; extensionId: string }[];
    };
    const id = 'mcp.result.read';
    const reader = original.tools.find((tool) => tool.id === id)!;
    expect(reader).toMatchObject({ id, extensionId: 'builtin.mcp', version: '1' });
    const input = {
      command: (await f.runtime.getCommand(run.originCommandId))!,
      session: (await f.runtime.getSession('s'))!,
      workspace: (await f.runtime.getWorkspace('w'))!,
      signal: AbortSignal.timeout(5000),
    };
    const check = async (tools: typeof original.tools, selected: boolean) => {
      const saved = { ...run, configuration: { ...original, tools } };
      for (const resolve of [
        () => f.host.resolveRecoveryRunConfiguration!({ ...input, run: saved }),
        () => f.host.resolveRunConfiguration!({ ...input, activeRun: saved }),
      ]) {
        const resolved = await resolve();
        try {
          expect(resolved.toolIds?.includes(id)).toBe(selected);
        } finally {
          await resolved.dispose?.();
        }
      }
    };
    const others = original.tools.filter((tool) => tool.id !== id);
    await check(original.tools, true);
    await check(others, false);
    await check([...others, { ...reader, extensionId: 'other' }], false);
    await check([...others, { ...reader, version: 'other' }], false);

    const dir = join(f.workspace, '.kite-code');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'kite-code.jsonc'),
      JSON.stringify({ agent: { tools: { mode: 'all', exclude: [id] } } }),
    );
    await check(original.tools, false);
    expect(f.rpc).toHaveLength(0);
    expect((await f.runtime.getRun(run.id))!.configuration).toEqual(original);
  } finally {
    await f.close();
  }
}, 15000);

test('a retired MCP registration tool cannot be restored from an original manifest', async () => {
  const f = await fixture({ disabled: true });
  try {
    await f.submit();
    const run = await f.done();
    expect(run.status).toBe('completed');
    expect(JSON.stringify(f.bodies[0]!.tools)).not.toContain('propose_mcp_source');
    const original = run.configuration as {
      tools: { id: string; version: string; extensionId: string }[];
    };
    expect(original.tools.map(({ id }) => id)).not.toContain('mcp.source.register');
    const input = {
      run,
      command: (await f.runtime.getCommand(run.originCommandId))!,
      session: (await f.runtime.getSession('s'))!,
      workspace: (await f.runtime.getWorkspace('w'))!,
      signal: AbortSignal.timeout(5000),
    };
    for (const extensionId of ['builtin.mcp.sources', 'different.extension']) {
      const configuration = {
        ...original,
        tools: [...original.tools, { id: 'mcp.source.register', version: '1', extensionId }],
      };
      await expect(
        f.host.resolveRecoveryRunConfiguration!({
          ...input,
          run: { ...run, configuration },
        }),
      ).rejects.toThrow('recovery_configuration_unavailable');
    }
    expect((await f.runtime.getRun(run.id))!.configuration).toEqual(run.configuration);
  } finally {
    await f.close();
  }
}, 15000);

test('default selected source recovery rejects changed raw source before Model credential lookup and does not retag the original binding', async () => {
  const f = await fixture();
  try {
    await f.submit();
    const run = await f.done();
    expect(run.status).toBe('completed');
    expect(f.effects).toBe(1);
    const originalProjection = JSON.stringify(run.configuration);
    const command = (await f.runtime.getCommand(run.originCommandId))!;
    const session = (await f.runtime.getSession('s'))!;
    const workspace = (await f.runtime.getWorkspace('w'))!;
    const before = f.credentialReads;
    if (!('url' in f.source.mcpServers.owned)) throw Error('http_fixture_required');
    const changed = structuredClone(f.source);
    Object.assign(changed.mcpServers.owned, {
      url: f.source.mcpServers.owned.url + '/new-endpoint',
    });
    writeFileSync(f.sourcePath, JSON.stringify(changed));
    let rejected: unknown;
    try {
      const unexpected = await f.host.resolveRecoveryRunConfiguration!({
        command,
        run,
        session,
        workspace,
        signal: new AbortController().signal,
      });
      await unexpected.dispose?.();
    } catch (error) {
      rejected = error;
    }
    expect((rejected as { code?: string })?.code).toBe('recovery_configuration_changed');
    expect(f.credentialReads).toBe(before);
    expect(f.bodies).toHaveLength(4);
    expect(JSON.stringify((await f.runtime.getRun(run.id))!.configuration)).toBe(
      originalProjection,
    );
    // Reformatting alone keeps the target and its authority intact.
    writeFileSync(f.sourcePath, JSON.stringify(f.source, null, 2));
    const reopened = await f.host.resolveRecoveryRunConfiguration!({
      command,
      run,
      session,
      workspace,
      signal: new AbortController().signal,
    });
    expect(reopened.snapshot).toMatchObject({
      mcp: {
        sources: (run.configuration as { snapshot: { mcp: { sources: Json } } }).snapshot.mcp
          .sources,
      },
    });
    await reopened.dispose?.();
  } finally {
    await f.close();
  }
}, 25000);

test('bad optional raw source and explicit resolved empty MCP selection preserve actual ordinary file/model work', async () => {
  for (const options of [{ broken: true }, { disabled: true }]) {
    const f = await fixture(options);
    try {
      await f.submit();
      const run = await f.done();
      expect(run.status).toBe('completed');
      expect(f.rpc).toEqual([]);
      expect(f.effects).toBe(0);
      expect(f.bodies).toHaveLength(2);
      expect(f.bodies[0]!.tools).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            function: expect.objectContaining({ name: 'connect_mcp_server' }),
          }),
        ]),
      );
      expect(
        (await f.store.listExecutions('s')).find(
          (execution) => execution.definitionId === 'files.read',
        )?.status,
      ).toBe('succeeded');
      expect(run.configuration).toMatchObject({
        snapshot: {
          mcp: {
            sources: {
              readSet: null,
              servers: [],
              selection: { present: !!options.disabled, serverIds: [] },
            },
          },
        },
      });
    } finally {
      await f.close();
    }
  }
}, 25000);

(process.platform === 'darwin' ? test : test.skip)(
  'default owned stdio failed opening is durably stopped before an independent explicit connection and one Model Tool effect',
  async () => {
    const f = await fixture({ ask: true, stoppedStdio: true });
    try {
      const directory = (await f.query()) as { items: { id: string }[] };
      const serverId = directory.items[0]!.id;
      async function connect(commandId: string, key: string) {
        await f.client.invokeExtension('s', {
          expectedStoreId: f.expectedStoreId,
          commandId,
          kind: 'extension.invoke',
          extensionId: 'builtin.mcp',
          actionId: 'mcp.connect',
          definitionVersion: '1',
          input: { serverId, key },
        });
        return until(async () => {
          for (const card of (
            await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
          ).interactions) {
            expect(['builtin.mcp/mcp.connect', 'mcp.source.connection']).toContain(
              card.definitionId,
            );
            await f.approve(card);
          }
          const command = await f.client.getCommand(commandId);
          const executionId = (command.receipt as { executionId?: string } | null)?.executionId;
          const execution = executionId ? await f.client.getExecution(executionId) : null;
          return execution &&
            ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
            ? execution
            : null;
        });
      }
      const failed = await connect('failed-opening', 'failed-opening');
      const jobs = await f.store.listExecutions('s');
      const stopped = jobs.find(
        (row) =>
          row.parentExecutionId === failed.id && row.definitionId === mcpSourceConnectionJobId,
      )!;
      expect(stopped.status).toBe('failed');
      expect(stopped.result).toMatchObject({
        outcome: 'failed',
        details: {
          transportStopped: true,
          remoteToolStopConfirmed: false,
          ownedProcesses: {
            version: 2,
            coverage: 'mcp-owned-coalition',
            broker: { exit: { reaped: true } },
            guardian: { kernelState: 'absent' },
            server: { exit: { reaped: true } },
            coalition: { processTreeStopped: true, registrationRemoved: true },
          },
        },
      });
      const before = f.stdioRpc();
      const original = (
        await f.client.queryExtension('s', 'builtin.mcp', 'mcp.connection', {
          executionId: failed.id,
          serverId,
          key: 'failed-opening',
        })
      )[0]!.payload as { phase: string };
      expect(original.phase).toBe('failed');
      expect(f.stdioRpc()).toEqual(before);
      expect(failed.status).toBe('failed');
      const connected = await connect('explicit-new-connect', 'explicit-new-connect');
      expect(connected.status).toBe('succeeded');
      const catalogue = await f.client.queryExtension('s', 'builtin.mcp', 'mcp.catalogue', {});
      expect(JSON.stringify(catalogue)).toContain(serverId);
      const rpcBeforeRead = f.stdioRpc();
      const snapshots = decodeMcpToolsSnapshots(
        await f.client.queryExtension('s', 'builtin.mcp', 'mcp.tools.snapshots', { limit: 32 }),
      );
      expect(snapshots.nextAfterKey).toBeNull();
      expect(snapshots.items).toHaveLength(1);
      const snapshot = snapshots.items[0]!;
      const tools = decodeMcpToolsPage(
        await f.client.queryExtension('s', 'builtin.mcp', 'mcp.tools', {
          recordKey: snapshot.recordKey,
          generation: snapshot.origin.generation,
          afterIndex: 0,
          ...(snapshot.index ? { indexDigest: snapshot.index.hash } : {}),
          limit: 32,
        }),
      );
      expect(tools.complete).toBe(true);
      expect(tools.entries).toHaveLength(1);
      const descriptor = await readMcpToolDescriptor({
        currentStoreId: f.expectedStoreId,
        sessionId: 's',
        binding: tools.binding,
        entry: tools.entries[0]!,
        readArtifact: f.client.readArtifact.bind(f.client),
      });
      expect(descriptor.name).toBe('effect');
      expect(descriptor.inputSchema).toEqual({
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
      });
      expect(f.stdioRpc()).toEqual(rpcBeforeRead);
      expect(f.stdioRpc().map((row) => row.method)).toEqual([
        'server/discover',
        'server/discover',
        'tools/list',
      ]);
      f.useExistingConnection();
      await f.submit('use-explicit-connection');
      const approval = await f.pending();
      expect(await f.store.listExecutions('s')).toContainEqual(
        expect.objectContaining({ definitionId: 'mcp.tools.search', status: 'succeeded' }),
      );
      expect(approval.definitionId).toMatch(/^mcp\.mcp-/);
      expect(f.stdioRpc().filter((row) => row.method === 'tools/call')).toHaveLength(0);
      await f.approve(approval);
      expect((await f.done()).status).toBe('completed');
      expect(f.stdioRpc().filter((row) => row.method === 'tools/call')).toMatchObject([
        { params: { name: 'effect', arguments: { value: 'exact' } } },
      ]);
      expect(f.bodies).toHaveLength(3);
    } finally {
      await f.close();
    }
  },
);

for (const mode of ['accept_edits', 'auto', 'full'] as const) {
  test(`conversation registers an HTTPS source after exact confirmation (${mode})`, async () => {
    const f = await fixture({
      register: true,
      registrationMode: mode,
    });
    const file = join(f.workspace, '.kite-code', 'mcp.json');
    try {
      await f.submit('register');
      const card = await until(async () => {
        const cards = (
          await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
        ).interactions;
        const ordinary = cards.find(
          (row) => row.kind === 'approval' && row.definitionId === 'mcp.source.register',
        );
        if (ordinary) await f.approve(ordinary);
        return (
          cards.find(
            (row) => row.kind === 'question' && row.definitionId === 'mcp.source.register',
          ) ?? null
        );
      });
      expect(card.request).toMatchObject({
        kind: 'mcp_source_registration',
        name: 'fresh',
        url: 'https://example.test/mcp',
        scope: 'workspace',
      });
      expect(existsSync(file)).toBe(false);
      await f.client.answerInteraction('s', card.id, {
        expectedStoreId: f.expectedStoreId,
        commandId: 'confirm-owned-registration',
        expectedRevision: card.revision,
        answer: { kind: 'question', answers: { decision: 'approved' } },
      });
      let additionalApprovals = 0;
      await until(async () => {
        const cards = (
          await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
        ).interactions;
        const extra = cards.find(
          (row) =>
            row.kind === 'approval' && row.definitionId === 'builtin.mcp.sources/mcp.source.add',
        );
        if (extra) {
          expect(existsSync(file)).toBe(false);
          additionalApprovals++;
          await f.approve(extra);
        }
        const run = (await f.store.getView('s')).runs.find(
          (row) => row.originCommandId === 'register',
        );
        return run?.status === 'completed' ? true : null;
      });
      expect(additionalApprovals).toBe(mode === 'auto' ? 1 : 0);
      const rows = await f.store.listExecutions('s');
      expect(
        rows
          .filter((row) => row.definitionId === 'builtin.mcp.sources/mcp.source.add')
          .map((row) => [row.status, row.parentExecutionId]),
      ).toEqual([['succeeded', card.executionId]]);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
        mcpServers: { fresh: { type: 'http', url: 'https://example.test/mcp' } },
      });
      expect(f.rpc).toEqual([]);
      expect(existsSync(f.sourcePath)).toBe(false);
      expect(JSON.stringify(await f.query())).toContain('fresh');
      await f.submit('next');
      await f.done();
      const nextTools = f.bodies.at(-1)?.tools as { function: { name: string } }[];
      expect(nextTools).toEqual(f.bodies[0]!.tools as typeof nextTools);
      expect(nextTools.some((t) => t.function.name === 'call_tool')).toBe(true);
    } finally {
      await f.close();
    }
  });
}

test('conversation rejection leaves no source or child action', async () => {
  const f = await fixture({ register: true });
  try {
    await f.submit('register');
    const card = await until(
      async () =>
        (
          await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
        ).interactions.find(
          (row) => row.kind === 'question' && row.definitionId === 'mcp.source.register',
        ) ?? null,
    );
    await f.client.answerInteraction('s', card.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'reject-owned-registration',
      expectedRevision: card.revision,
      answer: { kind: 'question', answers: { decision: 'rejected' } },
    });
    expect((await f.done()).status).toBe('completed');
    const rows = await f.store.listExecutions('s');
    expect(rows.some((row) => row.definitionId === 'builtin.mcp.sources/mcp.source.add')).toBe(
      false,
    );
    expect(existsSync(join(f.workspace, '.kite-code', 'mcp.json'))).toBe(false);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

test('Auto registration cannot publish after the original tool approval is denied', async () => {
  const f = await fixture({ register: true, registrationMode: 'auto' });
  try {
    await f.submit('register');
    const card = await f.pending();
    expect(card.definitionId).toBe('mcp.source.register');
    await f.deny(card);
    expect((await f.done()).status).toBe('cancelled');
    const rows = await f.store.listExecutions('s');
    expect(rows.some((row) => row.definitionId === 'builtin.mcp.sources/mcp.source.add')).toBe(
      false,
    );
    const registration = rows.find((row) => row.definitionId === 'mcp.source.register')!;
    expect(registration.authorization?.dispatched).toBe(false);
    expect(registration.authorization?.check).toBeUndefined();
    expect(existsSync(join(f.workspace, '.kite-code', 'mcp.json'))).toBe(false);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

test('conversation stops before confirmation for a same-name global source or same-workspace endpoint', async () => {
  for (const scenario of ['global-name', 'workspace-endpoint'] as const) {
    const f = await fixture({ register: true });
    const workspaceFile = join(f.workspace, '.kite-code', 'mcp.json');
    const expected = scenario === 'global-name' ? f.sourcePath : workspaceFile;
    const bytes =
      scenario === 'global-name'
        ? JSON.stringify({
            mcpServers: { fresh: { type: 'http', url: 'https://different.test/mcp' } },
          })
        : JSON.stringify({
            mcpServers: {
              existing: { type: 'http', url: 'https://EXAMPLE.test:443/mcp', enabled: false },
            },
          });
    try {
      if (scenario !== 'global-name') mkdirSync(join(f.workspace, '.kite-code'));
      writeFileSync(expected, bytes, { mode: 0o600 });
      await f.submit('register');
      expect((await f.done()).status).toBe('completed');
      const rows = await f.store.listExecutions('s');
      expect(rows.find((row) => row.definitionId === 'mcp.source.register')?.result).toMatchObject({
        outcome: 'failed',
        content: expect.stringContaining(
          scenario === 'global-name' ? 'user-level' : 'endpoint already exists',
        ),
      });
      expect(rows.some((row) => row.definitionId === 'builtin.mcp.sources/mcp.source.add')).toBe(
        false,
      );
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' }))
          .interactions,
      ).toEqual([]);
      expect(readFileSync(expected, 'utf8')).toBe(bytes);
      if (scenario === 'global-name') expect(existsSync(workspaceFile)).toBe(false);
      expect(f.rpc).toEqual([]);
    } finally {
      await f.close();
    }
  }
});

test('conversation MCP registration is shared within its workspace and exact removal is visible across sessions', async () => {
  const f = await fixture({ register: true });
  const file = join(f.workspace, '.kite-code', 'mcp.json');
  const query = async (sessionId: string) =>
    (await f.client.queryExtension(sessionId, 'builtin.mcp.sources', 'mcp.sources', {}))[0]!
      .payload as {
      readSet: Json;
      items: { id: string; name: string; reason: string }[];
    };
  const createSession = (id: string, workspaceId: string) =>
    f.client.createSession({
      expectedStoreId: f.expectedStoreId,
      commandId: 'create-' + id,
      sessionId: id,
      workspaceId,
      title: id,
    });
  const confirm = async (commandId: string) => {
    await f.submit(commandId);
    const card = await until(
      async () =>
        (
          await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
        ).interactions.find(
          (row) => row.kind === 'question' && row.definitionId === 'mcp.source.register',
        ) ?? null,
    );
    expect(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).mcpServers : {}).toEqual({});
    await f.client.answerInteraction('s', card.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'confirm-' + commandId,
      expectedRevision: card.revision,
      answer: { kind: 'question', answers: { decision: 'approved' } },
    });
    expect((await f.done()).status).toBe('completed');
  };
  try {
    const independent = join(f.root, 'independent');
    mkdirSync(independent);
    await f.client.createWorkspace({
      expectedStoreId: f.expectedStoreId,
      id: 'independent',
      name: 'independent',
      rootUri: pathToFileURL(independent).href,
    });
    await createSession('same', 'w');
    await createSession('other', 'independent');
    await confirm('register');
    const written = JSON.parse(readFileSync(file, 'utf8')).mcpServers.fresh as {
      _kiteSourceCreation: { operationId: string };
    };
    const same = await query('same');
    expect(same.items).toMatchObject([{ name: 'fresh', reason: null, admitted: true }]);
    expect((await query('other')).items).toEqual([]);
    const id = same.items[0]!.id;
    const originalBytes = readFileSync(file, 'utf8');
    const modified = JSON.parse(originalBytes);
    modified.mcpServers.fresh.url = 'https://changed.test/mcp';
    writeFileSync(file, JSON.stringify(modified));
    expect((await query('same')).items).toMatchObject([
      { name: 'fresh', reason: 'mcp_project_approval_pending', admitted: false },
    ]);
    writeFileSync(file, originalBytes);
    const original = await query('s');
    const preview = (
      await f.client.queryExtension('s', 'builtin.mcp.sources', 'mcp.source.entry.preview', {
        scope: 'workspace',
        serverId: id,
        expectedReadSet: original.readSet,
      })
    )[0]!.payload as { preview: { target: { rawEntryDigest: string }; fallback: null } };
    expect(preview.preview.fallback).toBeNull();
    await f.client.invokeExtension('s', {
      kind: 'extension.invoke',
      expectedStoreId: f.expectedStoreId,
      commandId: 'remove-owned-registration',
      extensionId: 'builtin.mcp.sources',
      actionId: 'mcp.source.remove',
      definitionVersion: '1',
      input: {
        scope: 'workspace',
        serverId: id,
        expectedReadSet: original.readSet,
        expectedRawEntryDigest: preview.preview.target.rawEntryDigest,
      },
    });
    await f.runtime.waitForCommand('remove-owned-registration', { timeoutMs: 8000 });
    expect((await query('same')).items).toEqual([]);
    expect((await query('other')).items).toEqual([]);
    await confirm('register-again');
    expect((await query('same')).items).toMatchObject([
      { name: 'fresh', reason: null, admitted: true },
    ]);
    const recreated = JSON.parse(readFileSync(file, 'utf8')).mcpServers.fresh as {
      _kiteSourceCreation: { operationId: string };
    };
    expect(recreated._kiteSourceCreation.operationId).not.toBe(
      written._kiteSourceCreation.operationId,
    );
    const cold = await f.queryAfterColdRestart(['s', 'same', 'other']);
    expect(cold).toMatchObject([
      { items: [{ name: 'fresh', reason: null, admitted: true }] },
      { items: [{ name: 'fresh', reason: null, admitted: true }] },
      { items: [] },
    ]);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

test('conversation approval cannot publish a competing declaration that arrived while waiting', async () => {
  const f = await fixture({ register: true });
  const directory = join(f.workspace, '.kite-code');
  const file = join(directory, 'mcp.json');
  try {
    await f.submit('register');
    const card = await until(
      async () =>
        (
          await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
        ).interactions.find(
          (row) => row.kind === 'question' && row.definitionId === 'mcp.source.register',
        ) ?? null,
    );
    expect(existsSync(file)).toBe(false);
    mkdirSync(directory, { mode: 0o700 });
    const competing = JSON.stringify({
      mcpServers: { existing: { type: 'http', url: 'https://example.test/mcp' } },
    });
    writeFileSync(file, competing, { mode: 0o600 });
    await f.client.answerInteraction('s', card.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'confirm-stale-registration',
      expectedRevision: card.revision,
      answer: { kind: 'question', answers: { decision: 'approved' } },
    });
    expect((await f.done()).status).toBe('completed');
    const rows = await f.store.listExecutions('s');
    expect(rows.find((row) => row.definitionId === 'mcp.source.register')?.result).toMatchObject({
      outcome: 'failed',
      content: 'mcp_source_registration_stale',
    });
    expect(rows.some((row) => row.definitionId === 'builtin.mcp.sources/mcp.source.add')).toBe(
      false,
    );
    expect(readFileSync(file, 'utf8')).toBe(competing);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a bad search limit reports its range and a corrected builtin lookup opens no MCP transport', async () => {
  const f = await fixture();
  try {
    await f.submit('builtin-tools');
    expect((await f.done()).status).toBe('completed');
    const responses = f.bodies
      .slice(1)
      .map((body) => (body.messages as { content: string }[]).at(-1)!.content);
    expect(responses[0]).toContain('limit must be an integer between 1 and 20');
    expect(JSON.parse(responses[1]!).items[0]).not.toHaveProperty('input_schema');
    expect(JSON.parse(responses[1]!).items).toMatchObject([
      { source: 'builtin', name: 'read_file' },
    ]);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

test('server_name lists tools on first connection and filters the cached catalogue', async () => {
  const f = await fixture();
  try {
    await f.submit('named-tools');
    expect((await f.done()).status).toBe('completed');
    const results = f.bodies.slice(1).map((body) => {
      const messages = body.messages as { content: string }[];
      return JSON.parse(messages.at(-1)!.content).items;
    });
    const match = [{ server_name: 'owned', name: expect.stringMatching(/_effect_[a-f0-9]{8}$/) }];
    expect(results).toMatchObject([match, match, [], match]);
    expect(await f.store.listExecutions('s')).toContainEqual(
      expect.objectContaining({
        definitionId: 'mcp.tools.search',
        result: expect.objectContaining({
          details: expect.objectContaining({
            items: [expect.objectContaining({ remoteName: 'effect', title: 'Run Effect' })],
          }),
        }),
      }),
    );
    expect(f.rpc).toEqual(['server/discover', 'tools/list']);
    expect(f.effects).toBe(0);
  } finally {
    await f.close();
  }
});

test('empty session discovers added and removed services without rewriting any previous model prefix', async () => {
  const f = await fixture();
  try {
    const write = (servers: object) =>
      writeFileSync(f.sourcePath, JSON.stringify({ mcpServers: servers }));
    const directory = async (query: string) => {
      await f.submit('directory-' + query);
      expect((await f.done()).status).toBe('completed');
      const messages = f.bodies.at(-1)!.messages as { role: string; content: string }[];
      return JSON.parse(messages.at(-1)!.content).items;
    };
    write({});
    expect(await directory('own')).toEqual([]);
    expect(JSON.stringify(f.bodies[0]!.tools)).toContain('call_tool');
    write(f.source.mcpServers);
    expect(await directory('zzz')).toEqual([]);
    expect(await directory('OWN')).toMatchObject([{ name: 'owned', connected: false }]);
    expect(f.rpc).toEqual([]);
    await f.submit('connect');
    expect((await f.done()).status).toBe('completed');
    expect(f.effects).toBe(1);
    expect(await directory('owne')).toMatchObject([{ name: 'owned', connected: true }]);
    write({});
    expect(await directory('owned')).toEqual([]);
    expect(f.effects).toBe(1);
    let previous: unknown[] = [];
    for (const body of f.bodies) {
      const tools = body.tools as { function: { name: string } }[];
      expect(f.bodies[0]!.tools).toEqual(tools.filter((t) => !t.function.name.startsWith('mcp_')));
      if (body === f.bodies.at(-1)) expect(f.bodies[0]!.tools).toEqual(tools);
      const messages = body.messages as unknown[];
      expect(messages.slice(0, previous.length)).toEqual(previous);
      previous = messages;
    }
  } finally {
    await f.close();
  }
});

test('an explicit plugin reference after installation adds only that plugin as user data', async () => {
  const f = await fixture();
  try {
    await f.submit('mention-before');
    expect((await f.done()).status).toBe('completed');
    const plugins = createAgentPluginStore(f.profile.profilePath);
    const entryId = 'kite-apps:github';
    const { context, revision } = resolveMarketplaceApp(entryId, '0.1.0');
    const plugin = plugins.install({
      source: context.registryUrl,
      revision,
      files: new Map(),
      marketplace: { entryId, registry: context },
    });
    const text = joinPromptReferences('look here', [
      { kind: 'plugin', name: 'GitHub', id: plugin.id },
    ]);
    await f.submit('mention-after', text);
    expect((await f.done()).status).toBe('completed');
    const messages = f.bodies[1]!.messages as { role: string; content: string }[];
    const reference = messages.find((message) => message.content.includes('referenced_plugin_mcp'));
    expect(reference?.role).toBe('user');
    expect(reference?.content).toContain('github');
    expect(reference?.content).not.toContain('owned');
    expect(JSON.stringify(f.bodies[0]!.messages)).not.toContain('local_mcp_metadata');
    plugins.setEnabled(plugin.id, false);
    await f.submit('mention-disabled', text);
    expect((await f.done()).status).toBe('completed');
    const after = f.bodies[2]!.messages as unknown[];
    expect(after.slice(0, messages.length)).toEqual(messages);
    expect(JSON.stringify(after.slice(messages.length))).not.toContain('referenced_plugin_mcp');
    for (const body of f.bodies) expect(body.tools).toEqual(f.bodies[0]!.tools);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

test('source discovery pages past twenty without loading remote tools', async () => {
  const f = await fixture();
  try {
    const mcpServers = Object.fromEntries(
      Array.from({ length: 25 }, (_, i) => [
        'example' + i,
        { type: 'http', url: 'https://example.test/' + i },
      ]),
    );
    writeFileSync(f.sourcePath, JSON.stringify({ mcpServers }));
    await f.submit('pages');
    expect((await f.done()).status).toBe('completed');
    const messages = f.bodies.at(-1)!.messages as { role: string; content: string }[];
    const pages = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
    expect(pages.map((page) => page.items.length)).toEqual([20, 5]);
    expect(
      new Set(pages.flatMap((page) => page.items.map((item: { name: string }) => item.name))).size,
    ).toBe(25);
    expect(pages[1].next_cursor).toBeNull();
    expect(Object.keys(pages[0].items[0]).sort()).toEqual(['connected', 'name', 'server_id']);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

test('plain service mentions only surface selected matches and plugin directory filtering performs no remote calls', async () => {
  const f = await fixture();
  try {
    await f.submit('mention-partial', 'look at unowned');
    expect((await f.done()).status).toBe('completed');
    expect(JSON.stringify(f.bodies[0]!.messages)).not.toContain('matching_mcp_services');
    await f.submit('mention-plain', '请查看Owned里的记录');
    expect((await f.done()).status).toBe('completed');
    const messages = f.bodies[1]!.messages as { role: string; content: string }[];
    const hint = messages.find((m) => m.content.includes('matching_mcp_services'));
    expect(hint?.role).toBe('user');
    expect(hint?.content).not.toContain('server_id');
    expect(JSON.parse(hint!.content)).toMatchObject({
      lookup_tool: 'search_tools',
      lookup_type: 'tool',
      items: [{ server_name: 'owned', connected: false }],
    });
    const entryId = 'kite-apps:github';
    const { context, revision } = resolveMarketplaceApp(entryId, '0.1.0');
    createAgentPluginStore(f.profile.profilePath).install({
      source: context.registryUrl,
      revision,
      files: new Map(),
      marketplace: { entryId, registry: context },
    });
    await f.submit('plugin-filter');
    expect((await f.done()).status).toBe('completed');
    const last = (f.bodies.at(-1)!.messages as { content: string }[]).at(-1)!;
    expect(JSON.parse(last.content)).toMatchObject({
      total_matches: 1,
      returned_count: 1,
      has_more: false,
      items: [{ name: 'github' }],
    });
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
});

for (const decision of ['human', 'reviewer', 'blocked'] as const) {
  test('Auto separates HTTP source approval and remote operation decisions: ' +
    decision, async () => {
    const human = decision === 'human';
    const f = await fixture({
      registrationMode: 'auto',
      finalOperation: human,
      ...(decision === 'blocked' ? { remoteValue: 'token=fixture-only' } : {}),
    });
    try {
      await f.submit();
      const card = await f.pending();
      expect(card.definitionId).toBe('mcp.connect');
      expect(f.rpc).toEqual([]);
      await f.approve(card);
      const display = JSON.stringify(card.request);
      expect(display).toContain('owned');
      expect(display).not.toContain('owned-model-secret');
      expect(display).not.toContain('RAW_PRIVATE_TRANSPORT_VALUE');
      if (!('url' in f.source.mcpServers.owned)) throw Error('HTTP fixture required');
      expect(display).not.toContain(f.source.mcpServers.owned.url);
      if (human) {
        const remote = await f.pending();
        expect(remote.definitionId).toMatch(/^mcp\.mcp-/);
        expect(f.effects).toBe(0);
        await f.approve(remote);
      }
      expect((await f.done()).status).toBe('completed');
      expect(f.effects).toBe(decision === 'blocked' ? 0 : 1);
      const executions = await f.store.listExecutions('s');
      const remote = executions.filter((e) => e.definitionId.startsWith('mcp.mcp-'));
      expect(remote).toHaveLength(1);
      if (decision === 'blocked') {
        expect(remote[0]?.authorization?.dispatched).toBeFalse();
        expect(remote[0]?.authorization?.human).toBeUndefined();
        expect(f.reviews).toHaveLength(0);
        expect(f.rpc).toEqual(['server/discover', 'tools/list']);
        return;
      }
      expect(remote[0]?.authorization?.dispatched).toBe(true);
      if (human) {
        expect(executions.some((e) => e.authorization?.check)).toBe(false);
        expect(remote[0]?.authorization?.human?.interactionId).toBeTruthy();
        expect(f.reviews).toHaveLength(0);
      } else {
        expect(remote[0]?.authorization?.human).toBeUndefined();
        expect(remote[0]?.authorization?.check?.decision).toBe('approve_once');
        expect(f.reviews).toHaveLength(1);
        const source = f.reviews[0]!.split('\n').find((line) =>
          line.includes('"operation":"mcp.sources.list"'),
        );
        const ref = source!.split(' ')[0];
        const event = f.reviews[0]!.split('\n').find((line) =>
          line.startsWith(ref + 'r tool_result '),
        );
        const record = JSON.parse(event!.slice(event!.indexOf('{')));
        expect(record.actor).toBe('root_agent');
        expect(record.observed).toEqual({
          serverId: remote[0]!.definitionId.split('.')[1],
          service: 'owned',
        });
        const packet = JSON.stringify(f.reviews);
        expect(packet).not.toContain('owned-model-secret');
        expect(packet).not.toContain('RAW_PRIVATE_TRANSPORT_VALUE');
        if (!('url' in f.source.mcpServers.owned)) throw Error('HTTP fixture required');
        expect(packet).not.toContain(f.source.mcpServers.owned.url);
      }
    } finally {
      await f.close();
    }
  }, 25000);
}

test('Auto denial of the local STDIO connection leaves the original process unopened', async () => {
  const f = await fixture({
    registrationMode: 'auto',
    connectionOnly: true,
    stoppedStdio: true,
  });
  try {
    await f.submit();
    const card = await f.pending();
    expect(card.definitionId).toBe('mcp.connect');
    expect(JSON.stringify(card.request)).not.toContain('RAW_PRIVATE_TRANSPORT_VALUE');
    await f.deny(card);
    expect((await f.done()).status).toBe('cancelled');
    const executions = await f.store.listExecutions('s');
    const child = executions.find((e) => e.definitionId === mcpSourceConnectionJobId);
    const parent = executions.find((e) => e.definitionId === 'mcp.connect');
    expect(child).toBeUndefined();
    expect(parent?.authorization?.dispatched).toBe(false);
    expect(parent?.status).toBe('failed');
    expect(() => f.stdioRpc()).toThrow();
    expect(f.effects).toBe(0);
    expect(f.rpc).toEqual([]);
  } finally {
    await f.close();
  }
}, 25000);

test('one exact approved dynamic source connection reaches its single original STDIO handshake', async () => {
  const f = await fixture({
    registrationMode: 'auto',
    connectionOnly: true,
    stoppedStdio: true,
    successfulStdio: true,
  });
  try {
    await f.submit();
    const { parent, job } = await approveOpening(f);
    expect((await f.done()).status).toBe('completed');
    const executions = await f.store.listExecutions('s');
    const child = executions.find((e) => e.id === job.id);
    expect(child?.parentExecutionId).toBe(parent.executionId);
    expect(child?.authorization?.dispatched).toBe(true);
    expect(child?.authorization?.check).toBeUndefined();
    expect(executions.find((e) => e.id === parent.executionId)?.status).toBe('succeeded');
    expect(f.stdioRpc().filter((r) => r.method === 'server/discover')).toHaveLength(1);
    expect(f.stdioRpc().filter((r) => r.method === 'tools/list')).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 25000);

registerWarmStdioTests(fixture, approveOpening, until);

test('a source changed after the parent approval never inherits or starts the old connection', async () => {
  const f = await fixture({
    registrationMode: 'auto',
    connectionOnly: true,
    stoppedStdio: true,
    successfulStdio: true,
    changeSourceOnJob: true,
  });
  try {
    await f.submit();
    const card = await f.pending();
    expect(card.definitionId).toBe('mcp.connect');
    await f.approve(card);
    const job = await f.pending();
    expect(job.definitionId).toBe(mcpSourceConnectionJobId);
    await f.approve(job);
    await f.done();
    const executions = await f.store.listExecutions('s');
    const parent = executions.find((e) => e.definitionId === 'mcp.connect');
    const child = executions.find((e) => e.definitionId === mcpSourceConnectionJobId);
    expect(parent?.status).toBe('failed');
    expect(child?.status).toBe('failed');
    expect(child?.authorization?.check).toBeUndefined();
    expect(readFileSync(f.sourcePath, 'utf8')).toContain('--changed-after-parent');
    expect(f.rpc).toEqual([]);
    expect(() => f.stdioRpc()).toThrow();
  } finally {
    await f.close();
  }
}, 25000);

test('independent host connection action is not the same admitted model Tool parent', async () => {
  const f = await fixture({
    registrationMode: 'auto',
    connectionOnly: true,
    stoppedStdio: true,
    successfulStdio: true,
  });
  try {
    const directory = (await f.query()) as { items: { id: string }[] };
    await f.client.invokeExtension('s', {
      expectedStoreId: f.expectedStoreId,
      commandId: 'independent-action',
      kind: 'extension.invoke',
      extensionId: 'builtin.mcp',
      actionId: 'mcp.connect',
      definitionVersion: '1',
      input: { serverId: directory.items[0]!.id, key: 'independent-action' },
    });
    const outer = await f.pending();
    expect(outer.definitionId).toBe('builtin.mcp/mcp.connect');
    await f.approve(outer);
    const inner = await f.pending();
    expect(inner.definitionId).toBe(mcpSourceConnectionJobId);
    await f.client.answerInteraction('s', inner.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'deny-independent-job',
      expectedRevision: inner.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    const result = await until(async () => {
      const command = await f.client.getCommand('independent-action');
      const id = (command.receipt as { executionId?: string } | null)?.executionId;
      const ex = id ? await f.client.getExecution(id) : null;
      return ex && ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(ex.status)
        ? ex
        : null;
    });
    expect(result.status).toBe('failed');
    const executions = await f.store.listExecutions('s');
    const child = executions.find((e) => e.definitionId === mcpSourceConnectionJobId);
    expect(child?.authorization?.dispatched).not.toBe(true);
    expect(() => f.stdioRpc()).toThrow();
  } finally {
    await f.close();
  }
}, 25000);

test('temporarily unavailable actual parent review facts cannot become authorization after source facts return', async () => {
  const f = await fixture({
    registrationMode: 'auto',
    connectionOnly: true,
    stoppedStdio: true,
    successfulStdio: true,
  });
  const read = f.runtime.getExecution.bind(f.runtime);
  let omitted = 0;
  f.runtime.getExecution = async (...args: Parameters<typeof read>) => {
    const stack = new Error().stack ?? '';
    const execution = await read(...args);
    // Withhold the actual opening proof during the first decision. A label alone is insufficient.
    if (
      execution?.definitionId === 'mcp.connect' &&
      !execution.authorization?.dispatched &&
      stack.includes('connectionReviewContext')
    ) {
      omitted++;
      return null;
    }
    return execution;
  };
  try {
    await f.submit();
    await f.done();
    expect(omitted).toBeGreaterThan(0);
    f.runtime.getExecution = read;
    const executions = await f.store.listExecutions('s');
    const opening = executions.find((e) => e.definitionId === 'mcp.connect');
    expect(opening?.status).toBe('failed');
    expect(opening?.authorization?.dispatched ?? false).toBe(false);
    expect(opening?.interactionBinding).toBeFalsy();
    expect(executions.some((e) => e.definitionId === mcpSourceConnectionJobId)).toBe(false);
    expect(() => f.stdioRpc()).toThrow();
  } finally {
    f.runtime.getExecution = read;
    await f.close();
  }
}, 25000);

test('a new turn reconnects the same source without another user decision', async () => {
  const f = await fixture({
    registrationMode: 'auto',
    connectionOnly: true,
    stoppedStdio: true,
  });
  try {
    await f.submit('first-connect');
    await approveOpening(f);
    expect((await f.done()).status).toBe('completed');
    await f.submit('second-connect');
    expect((await f.done()).status).toBe('completed');
    const executions = await f.store.listExecutions('s');
    const parents = executions.filter((e) => e.definitionId === 'mcp.connect');
    const children = executions.filter((e) => e.definitionId === mcpSourceConnectionJobId);
    expect(parents).toHaveLength(2);
    expect(children).toHaveLength(2);
    expect(parents[0]!.rootWorkCommandId).not.toBe(parents[1]!.rootWorkCommandId);
    expect(parents[0]!.authorization?.human).toBeDefined();
    expect(parents[1]!.authorization?.human).toBeDefined();
    expect(parents[0]!.authorization?.human).not.toEqual(parents[1]!.authorization?.human);
    for (const child of children) {
      const parent = parents.find((e) => e.id === child.parentExecutionId);
      expect(parent?.rootWorkCommandId).toBe(child.rootWorkCommandId);
      expect(child.authorization?.policy).toMatchObject({
        reason: 'parent_review',
        sourceExecutionId: parent?.id,
      });
      expect(child.authorization?.check).toBeUndefined();
    }
    expect(f.stdioRpc().filter((rpc) => rpc.method === 'server/discover')).toHaveLength(2);
  } finally {
    await f.close();
  }
}, 25000);

test('recovery requires the original parent review contract', async () => {
  const f = await fixture({
    registrationMode: 'auto',
    connectionOnly: true,
    stoppedStdio: true,
    successfulStdio: true,
  });
  try {
    await f.submit();
    await approveOpening(f);
    const run = await f.done();
    const original = run.configuration as {
      snapshot: Record<string, Json>;
      toolBehaviors: { contractRef: string; [key: string]: Json }[];
    };
    const legacy = structuredClone(original);
    delete legacy.snapshot.mcpConnectionReviewHandoff;
    legacy.toolBehaviors = legacy.toolBehaviors.filter(
      (binding) => binding.contractRef !== 'builtin.mcp.connection-parent-review.v1',
    );
    const input = {
      command: (await f.runtime.getCommand(run.originCommandId))!,
      session: (await f.runtime.getSession('s'))!,
      workspace: (await f.runtime.getWorkspace('w'))!,
      signal: AbortSignal.timeout(5000),
    };
    await expect(
      f.host.resolveRecoveryRunConfiguration!({
        ...input,
        run: { ...run, configuration: legacy },
      }),
    ).rejects.toThrow('recovery_configuration_unavailable');
    const resolved = await f.host.resolveRecoveryRunConfiguration!({ ...input, run });
    try {
      expect(
        resolved.toolBehaviors?.some(
          (behavior) => behavior.contractRef === 'builtin.mcp.connection-parent-review.v1',
        ),
      ).toBeTrue();
      expect(resolved.snapshot).toMatchObject({ mcpConnectionReviewHandoff: true });
    } finally {
      await resolved.dispose?.();
    }
    expect((await f.runtime.getRun(run.id))?.configuration).toEqual(original);
  } finally {
    await f.close();
  }
}, 25000);
