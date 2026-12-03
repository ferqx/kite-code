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
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import {
  createCredentialVault,
  createTemporaryCredentialBackend,
  managedPluginMcpServerId,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { createMcpLifecycle } from '@kite-ai/agent/mcp';
import { createPermissionPolicy } from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import {
  createClient,
  decodeMcpConnectionFact,
  decodeMcpManagementSnapshot,
  decodeMcpSourcesPage,
} from '@kite-ai/client';
import { directoryLink, privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { registryInspection, resolveRegistryMcpOptions } from '../../src/agent-plugin-registry';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { startService } from '../../src/index';
import {
  createMcpSourceConfiguration,
  type McpSourceSelectionInput,
} from '../../src/mcp-source-configuration';
import {
  registryMcpCredentialPath,
  registryMcpCredentialResponseSchema,
} from '../../src/registry-mcp-credentials';
import {
  type RegistryPackageConfigurationRequest,
  registryPackageConfigurationPath,
  registryPackageConfigurationResponseSchema,
} from '../../src/registry-mcp-package-config';
import { createRegistryRuntime } from '../../src/registry-python-runtime';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const managedFixturePluginId = `plugin-${'3'.repeat(64)}`;
const managedActivation = (n: number) =>
  `${'1'.repeat(40)}:${'2'.repeat(64)}:11111111-1111-4111-8111-11111111111${n}`;
const validBearer = 'owned-temporary-bearer';
const wrongBearer = 'owned-rejected-bearer';
const validRegistryKey = 'owned-additional-registry-key';
const wrongRegistryKey = 'owned-rejected-registry-key';
const registryPackageName = 'fixture-registry-package';
const registryPackageMode = 'owned-config-mode';
const registryPackageNextMode = 'owned-updated-mode';
const privateRejection = 'owned-private-authentication-response';
const object = (value: unknown) => value as Record<string, Json>;
type FixtureDns = NonNullable<
  NonNullable<Parameters<typeof createMcpSourceConfiguration>[0]['http']>['resolveAddresses']
>;

function prepareStdio(root: string) {
  const bubblewrap = process.platform === 'linux' ? Bun.which('bwrap') : null;
  if (process.platform === 'linux' && !bubblewrap)
    throw Error('linux_stdio_bubblewrap_unavailable');
  const build = Bun.spawnSync(
    [
      process.execPath,
      join(import.meta.dir, '../../../../packages/agent/src/mcp/build-assets.ts'),
      root,
    ],
    { stdout: 'inherit', stderr: 'inherit', timeout: 30000 },
  );
  if (!build.success) throw Error('mcp_source_fixture_asset_build_failed');
  const assets = join(root, 'mcp');
  return {
    guardianPath: join(
      assets,
      process.platform === 'win32' ? 'windows-stdio-guardian.js' : 'stdio-guardian.js',
    ),
    bunExecutable: process.execPath,
    ...(bubblewrap
      ? {
          linux: {
            initExecutable: join(assets, 'linux-stdio-init'),
            bubblewrapPath: realpathSync.native(bubblewrap),
          },
        }
      : {}),
  };
}

async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw Error('source_fixture_deadline');
    await Bun.sleep(5);
  }
}
function managedPluginCertificate(root: string) {
  const git = process.platform === 'win32' ? Bun.which('git') : null;
  const bundled = git ? join(dirname(dirname(realpathSync(git))), 'usr/bin/openssl.exe') : null;
  const openssl = Bun.which('openssl') ?? (bundled && existsSync(bundled) ? bundled : null);
  if (!openssl) throw Error('openssl_fixture_unavailable');
  const config = join(root, 'mcp-certificate.cnf');
  const key = join(root, 'mcp-key.pem');
  const cert = join(root, 'mcp-cert.pem');
  writeFileSync(
    config,
    '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=owned.fixture.invalid\n[ext]\nsubjectAltName=DNS:owned.fixture.invalid\n',
  );
  const result = Bun.spawnSync(
    [
      openssl,
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-config',
      config,
    ],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
  );
  if (!result.success) throw Error('managed_plugin_tls_fixture_failed');
  return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
}

async function fixture(
  project = false,
  credentialAuth = false,
  dns = false,
  stdio = false,
  safePolicy = false,
  managedPlugin: boolean | 'stdio' | 'registry' | 'registry-group' | 'registry-package' = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-scoped-mcp-source-')));
  const registryPackage = managedPlugin === 'registry-package';
  const stdioAssets =
    stdio || managedPlugin === 'stdio' || registryPackage ? prepareStdio(root) : undefined;
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const wire: string[] = [];
  const bearerRejections: ('wrong' | 'unexpected')[] = [];
  let lookups = 0;
  let dnsLookups = 0;
  let pluginRevision: string | null = managedPlugin ? managedActivation(1) : null;
  const pluginAuthorizationHeaders: (string | null)[] = [];
  const pluginRegistryKeys: (string | null)[] = [];
  let beforeLookup: (() => void | Promise<void>) | undefined;
  let afterDns: (() => void) | undefined;
  let controlledDns: FixtureDns | undefined;
  const backend = createTemporaryCredentialBackend();
  const vault = createCredentialVault({
    backend: {
      ...backend,
      async resolve(id) {
        lookups++;
        const value = await backend.resolve(id);
        const observation = beforeLookup?.();
        if (observation) await observation;
        return value;
      },
    },
  });
  const credential = await vault.put(validBearer);
  const registryGroup = managedPlugin === 'registry-group';
  const registryPlugin = managedPlugin === 'registry' || registryGroup;
  const registryHeader = registryGroup
    ? (['authorization', 'x-fixture-api-key'] as const)
    : ('authorization' as const);
  const pluginTls =
    managedPlugin === true || registryPlugin ? managedPluginCertificate(root) : undefined;
  const network = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    ...(pluginTls ? { tls: pluginTls } : {}),
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      if (managedPlugin) pluginAuthorizationHeaders.push(request.headers.get('authorization'));
      if (registryGroup) pluginRegistryKeys.push(request.headers.get('x-fixture-api-key'));
      if (credentialAuth || registryPlugin) {
        const authorization = request.headers.get('authorization');
        if (
          authorization !== `Bearer ${validBearer}` ||
          (registryGroup && request.headers.get('x-fixture-api-key') !== validRegistryKey)
        ) {
          bearerRejections.push(authorization === `Bearer ${wrongBearer}` ? 'wrong' : 'unexpected');
          return new Response(privateRejection, {
            status: 401,
            headers: { 'www-authenticate': 'Bearer' },
          });
        }
      }
      const rpc = (await request.json()) as { method: string; id?: number };
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      wire.push(rpc.method);
      const result =
        rpc.method === 'initialize'
          ? {
              protocolVersion: '2024-11-05',
              serverInfo: { name: 'owned', version: '1' },
              capabilities: { tools: {}, resources: {}, prompts: {} },
            }
          : rpc.method === 'tools/list'
            ? {
                tools: managedPlugin
                  ? [
                      {
                        name: 'plugin_fixture_ping',
                        inputSchema: {
                          type: 'object',
                          properties: {},
                          additionalProperties: false,
                        },
                      },
                    ]
                  : [],
              }
            : rpc.method === 'tools/call' && managedPlugin
              ? { content: [{ type: 'text', text: 'pong' }] }
              : rpc.method === 'resources/list'
                ? { resources: [] }
                : rpc.method === 'prompts/list'
                  ? { prompts: [] }
                  : {};
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result });
    },
  });
  const pluginEndpoint = `https://owned.fixture.invalid:${network.port}/mcp`;
  const packageLedger = join(root, 'registry-package-wire.jsonl');
  const registryRuntime = registryPackage
    ? (() => {
        const launcher = join(root, 'npm-registry-fixture.ts');
        const leaf = readFileSync(
          join(import.meta.dir, '../../../../tests/fixtures/mcp-leaf/resources-prompts.ts'),
          'utf8',
        ).replace(
          'const ledger = process.argv[2]!;',
          `const ledger = ${JSON.stringify(packageLedger)};`,
        );
        writeFileSync(
          launcher,
          `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(`${packageLedger}.start`)}, JSON.stringify({
  pid: process.pid,
  args: process.argv.slice(2),
}));
${leaf}`,
        );
        return createRegistryRuntime(profile.profilePath, {
          node: { executable: process.execPath, npxCli: launcher, identity: 'npm-fixture' },
          uv: { uvx: process.execPath, identity: 'unused-uv-fixture' },
        });
      })()
    : undefined;
  const packagedStdio =
    managedPlugin === 'stdio' || registryPackage
      ? createAgentPluginStore(
          profile.profilePath,
          (name) =>
            name === 'PATH'
              ? dirname(process.execPath)
              : registryPackage
                ? undefined
                : process.env[name],
          registryRuntime,
        )
      : undefined;
  const registryFixtureInstall = () => {
    const serverName = 'io.github.example/configured';
    const registryUrl = 'https://registry.modelcontextprotocol.io';
    const version = '1.0.0';
    const option = resolveRegistryMcpOptions(
      {
        name: serverName,
        version,
        packages: [
          {
            registryType: 'npm',
            identifier: registryPackageName,
            version,
            transport: { type: 'stdio' },
            packageArguments: [
              {
                type: 'named',
                name: '--mode',
                isRequired: true,
                choices: [registryPackageMode, registryPackageNextMode],
              },
            ],
          },
        ],
      },
      { serverName, version },
    )[0];
    if (option?.status !== 'ready') throw Error('registry_package_fixture_unavailable');
    const prepared = registryInspection({
      registryUrl,
      serverName,
      version,
      optionId: option.id,
      kind: option.kind,
      component: option.component,
    });
    return packagedStdio!.install(
      {
        source: registryUrl,
        revision: prepared.revision,
        files: new Map(),
        marketplace: { entryId: `mcp-registry:${serverName}`, registry: prepared.context },
      },
      'w',
    );
  };
  const stdioPackage = registryPackage
    ? registryFixtureInstall()
    : packagedStdio?.install(
        {
          source: 'example/managed-local',
          revision: '3'.repeat(40),
          files: new Map([
            [
              'plugin.json',
              Buffer.from(
                JSON.stringify({
                  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
                  name: 'managed-local',
                }),
              ),
            ],
            [
              'mcp.json',
              Buffer.from(
                JSON.stringify({
                  $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
                  mcpServers: {
                    local: {
                      type: 'stdio',
                      command: basename(process.execPath),
                      args: [
                        `\${PLUGIN_ROOT}/server.ts`,
                        `\${PLUGIN_DATA}/stdio-wire.jsonl`,
                        `\${UNEXPANDED}`,
                      ],
                      env: { Fixture_Data: `\${PLUGIN_DATA}` },
                    },
                  },
                }),
              ),
            ],
            [
              'server.ts',
              Buffer.from(`import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[2] + '.start', JSON.stringify({
  pid: process.pid, cwd: process.cwd(), root: process.env.PLUGIN_ROOT, data: process.env.PLUGIN_DATA,
  literal: process.argv[3], fixture: process.env.Fixture_Data,
}));
${readFileSync(join(import.meta.dir, '../../../../tests/fixtures/mcp-leaf/resources-prompts.ts'), 'utf8')}`),
            ],
          ]),
        },
        'w',
      );
  const stdioSource = packagedStdio?.mcpSources('w')[0];
  const pluginRoot = stdioSource?.stdio?.env?.PLUGIN_ROOT;
  const pluginData = stdioSource?.stdio?.env?.PLUGIN_DATA;
  const ledger = registryPackage ? packageLedger : join(pluginData ?? root, 'stdio-wire.jsonl');
  const raw = {
    ...(stdio
      ? {
          command: process.execPath,
          args: [
            join(import.meta.dir, '../../../../tests/fixtures/mcp-leaf/resources-prompts.ts'),
            ledger,
          ],
          cwd: workspace,
          env: {},
        }
      : {}),
    type: stdio ? 'stdio' : 'http',
    url: dns ? network.url.href.replace('127.0.0.1', 'owned.fixture.invalid') : network.url.href,
    auth: credentialAuth
      ? { type: 'credential', credentialRef: credential.id, profile: 'owned' }
      : { type: 'none' },
    unknown: { private: 'RAW_PRIVATE_VALUE' },
  };
  const userPath = join(profile.profilePath, 'mcp.json');
  if (!managedPlugin) writeFileSync(userPath, JSON.stringify({ mcpServers: { local: raw } }));
  const projectPath = join(workspace, '.kite-code', 'mcp.json');
  if (project) {
    mkdirSync(join(workspace, '.kite-code'));
    writeFileSync(projectPath, JSON.stringify({ mcpServers: { local: raw } }));
  }
  let runtime!: ReturnType<typeof createRuntime>;
  let selection: McpSourceSelectionInput = { present: false, configurations: [] };
  let sourcePermission: 'allow' | 'deny' | 'ask' = 'allow';
  const sources = createMcpSourceConfiguration({
    profile,
    runtime: () => runtime,
    credentialVault: vault,
    selection: () => selection,
    ...(packagedStdio
      ? {
          pluginMcpSources: packagedStdio.mcpSources,
          preparePluginStdio: packagedStdio.prepareStdio,
          pluginConnectionChecks: packagedStdio,
          ...(registryPackage
            ? {
                registryPackageConfiguration: packagedStdio.registryPackageConfiguration,
                writeRegistryPackageConfiguration: packagedStdio.writeRegistryPackageConfiguration,
                isRegistryStdioSource: packagedStdio.isRegistryStdioSource,
              }
            : {}),
        }
      : managedPlugin
        ? {
            pluginMcpSources: (workspaceId: string) =>
              workspaceId === 'w' && pluginRevision
                ? [
                    {
                      pluginId: managedFixturePluginId,
                      revision: pluginRevision,
                      name: 'local',
                      url: pluginEndpoint,
                      ...(registryPlugin ? { credentialHeader: registryHeader } : {}),
                    },
                  ]
                : [],
            registryPluginCredential(workspaceId, pluginId, serverId, expectedRevision) {
              if (
                registryPlugin &&
                workspaceId === 'w' &&
                pluginId === managedFixturePluginId &&
                serverId === managedPluginMcpServerId(managedFixturePluginId, 'local') &&
                pluginRevision &&
                (!expectedRevision || expectedRevision === pluginRevision)
              ) {
                return {
                  endpoint: pluginEndpoint,
                  header: typeof registryHeader === 'string' ? registryHeader : [...registryHeader],
                  installInstance: '24a45053-e094-4104-9117-13e1902553f0',
                  revision: pluginRevision,
                };
              }
              return undefined;
            },
          }
        : {}),
    ...(stdioAssets ? { stdio: stdioAssets } : {}),
    http: {
      allowLoopbackForTests: true,
      ...(pluginTls ? { trustedTestCertificate: pluginTls.cert } : {}),
      resolveAddresses: async (hostname) => {
        dnsLookups++;
        afterDns?.();
        if (controlledDns) return controlledDns(hostname);
        return [{ address: '127.0.0.1', family: 4 }];
      },
    },
  });
  const lifecycle = createMcpLifecycle({ servers: [], scopedSources: sources.sourcePort });
  const modelBodies: Record<string, unknown>[] = [];
  let directoryModel = false;
  let pluginModel = false;
  let beforeModelReply: (() => void) | undefined;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as Record<string, unknown>;
      modelBodies.push(body);
      let callable = directoryModel ? 'list_mcp_sources' : undefined;
      if (pluginModel && modelBodies.length === 1) {
        const tools = Array.isArray(body.tools) ? body.tools : [];
        const tool = tools.find(
          (value) => value.function?.description === 'External MCP tool: plugin_fixture_ping',
        );
        if (!tool?.function?.name) throw Error('fixture_plugin_tool_missing');
        callable = tool.function.name;
      }
      const call = callable !== undefined && modelBodies.length === 1;
      beforeModelReply?.();
      const chunk = {
        id: 'fixed',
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
                      id: 'source-directory',
                      type: 'function',
                      function: { name: callable, arguments: '{}' },
                    },
                  ],
                }
              : { content: 'done' },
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
  const model = createSdkModelAdapter({
    models: new Map([
      [
        'local',
        createCompatibleModelBinding({ baseURL: `${provider.url.href}v1`, modelId: 'local' }),
      ],
    ]),
  });
  runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'local',
    extensions: [sources.extension, lifecycle.extension],
    permissions: safePolicy
      ? createPermissionPolicy({
          readPolicy: () => ({
            mode: 'accept_edits',
            workspaceTrust: true,
            revision: 'source-default-policy',
            allowed: [
              { kind: 'model', definitionId: 'local', definitionVersion: '1' },
              { kind: 'tool', definitionId: 'mcp.sources.list', definitionVersion: '1' },
            ],
          }),
          describeCapability: (request) =>
            request.kind === 'model'
              ? {
                  kind: 'model',
                  definitionId: request.definitionId,
                  definitionVersion: request.definitionVersion,
                  revision: 'model-fixed',
                  effects: ['unknown'],
                  hardAllowed: true,
                  safeRead: false,
                }
              : sources.describe(request),
        })
      : {
          async authorize(request) {
            if (
              managedPlugin &&
              request.kind === 'tool' &&
              request.definitionId.startsWith('mcp.mcp-')
            )
              return {
                allowed: false,
                revision: 'managed-plugin-test-ask',
                approval: { request: { effects: ['external'] }, grants: ['approve_once'] },
              };
            if (request.definitionId === 'mcp.source.connection' && sourcePermission !== 'allow')
              return sourcePermission === 'deny'
                ? { allowed: false, revision: 'source-denied', reason: 'source_job_denied' }
                : {
                    allowed: false,
                    revision: 'source-ask',
                    approval: {
                      request: { effects: ['external'] },
                      grants: ['approve_once'],
                    },
                  };
            return { allowed: true, revision: 'wide-policy' };
          },
        },
    resolveRunConfiguration: async (input) => {
      const capture = await sources.capture(input),
        selected = sources.select(capture, selection);
      return {
        model,
        modelId: 'local',
        snapshot: { mcp: { sources: selected.snapshot } } as unknown as Json,
        toolIds: ['mcp.connect', 'mcp.sources.list'],
        sources: selected.sources,
        ...(managedPlugin
          ? {
              async readStepCapabilities(
                input: Parameters<typeof lifecycle.readStepCapabilities>[0],
              ) {
                const dynamic = await lifecycle.readStepCapabilities(input);
                return {
                  ...dynamic,
                  toolIds: ['mcp.connect', 'mcp.sources.list', ...dynamic.toolIds],
                };
              },
            }
          : {}),
      };
    },
  });
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(`${workspace}/`).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create-a',
    sessionId: 'a',
    workspaceId: 'w',
    subjectId: 'user',
    title: 'owned',
  });
  const service = await startService({
    runtime,
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
    buildId: 'scoped-source-owned',
    subjectId: 'user',
    ...(registryPlugin ? { registryMcpCredential: sources.manageRegistryMcpCredential } : {}),
    ...(registryPackage
      ? { registryPackageConfiguration: sources.manageRegistryPackageConfiguration }
      : {}),
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: profile.profileAccessKey,
      },
      apiMajor: 1,
      requiredCapabilities: ['extension_queries', 'extensions_actions'],
    },
  });
  await client.connect();
  async function query() {
    return object(
      (await client.queryExtension('a', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!.payload,
    );
  }
  async function invoke(actionId: string, input: Json, commandId: string) {
    await client.invokeExtension('a', {
      kind: 'extension.invoke',
      commandId,
      expectedStoreId,
      extensionId:
        actionId.startsWith('mcp.source.') || actionId.startsWith('mcp.credential.')
          ? 'builtin.mcp.sources'
          : 'builtin.mcp',
      actionId,
      definitionVersion: '1',
      input,
    });
    await runtime.waitForCommand(commandId, { timeoutMs: 5000 });
    return (await store.listExecutions('a')).find((e) => e.originCommandId === commandId)!;
  }
  return {
    root,
    profile,
    workspace,
    userPath,
    projectPath,
    raw,
    store,
    runtime,
    sources,
    lifecycle,
    client,
    wire,
    ledger,
    stdioPackage,
    packagedStdio,
    stdioSource,
    pluginRoot,
    pluginData,
    modelBodies,
    directoryModel(before?: () => void) {
      directoryModel = true;
      modelBodies.splice(0);
      beforeModelReply = before;
    },
    expectedStoreId,
    registryCredentialRequest(body: object, origin?: string) {
      return fetch(new URL(registryMcpCredentialPath, service.endpoint), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${service.bootstrap.token}`,
          'Content-Type': 'application/json',
          ...(origin ? { Origin: origin } : {}),
        },
        body: JSON.stringify(body),
      });
    },
    registryPackageConfigurationRequest(
      body: RegistryPackageConfigurationRequest,
      origin?: string,
    ) {
      return fetch(new URL(registryPackageConfigurationPath, service.endpoint), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${service.bootstrap.token}`,
          'Content-Type': 'application/json',
          ...(origin ? { Origin: origin } : {}),
        },
        body: JSON.stringify(body),
      });
    },
    credential,
    bearerRejections,
    setCredential(value: string | null) {
      return value === null ? backend.remove(credential.id) : backend.put(credential.id, value);
    },
    query,
    invoke,
    get lookups() {
      return lookups;
    },
    get dnsLookups() {
      return dnsLookups;
    },
    pluginEndpoint,
    pluginAuthorizationHeaders,
    pluginRegistryKeys,
    async runPluginModel(commandId: string) {
      modelBodies.splice(0);
      pluginModel = true;
      await runtime.submitCommand({
        expectedStoreId,
        sessionId: 'a',
        commandId,
        subjectId: 'user',
        request: { kind: 'run.start', content: 'Ping the managed plugin.' },
      });
    },
    setPluginRevision(revision: string | null) {
      pluginRevision = revision;
    },
    afterDns(value: () => void) {
      afterDns = value;
    },
    controlDns(resolve: FixtureDns) {
      controlledDns = resolve;
    },
    beforeLookup(value: () => void | Promise<void>) {
      beforeLookup = value;
    },
    setSelection(value: McpSourceSelectionInput) {
      selection = value;
    },
    permission(value: 'allow' | 'deny' | 'ask') {
      sourcePermission = value;
    },
    async close(expectedUnknown = false) {
      try {
        if (expectedUnknown) {
          const before = await store.listExecutions('a');
          expect(await runtime.close().catch((error: unknown) => error)).toMatchObject({
            code: 'shutdown_cleanup_unconfirmed',
          });
          expect(runtime.getLifecycleState().state).toBe('drain_failed');
          expect(await store.listExecutions('a')).toEqual(before);
          await lifecycle.close();
          await store.close();
        } else await service.close();
      } finally {
        network.stop(true);
        provider.stop(true);
        if (runtime.getLifecycleState().state === 'closed')
          rmSync(root, { recursive: true, force: true });
        else
          console.log(
            'source fixture retains original unconfirmed owner until isolated process exit',
            root,
          );
      }
    },
  };
}

test('cold safe directory exposes selected source identity without credentials, connection or raw data', async () => {
  const f = await fixture();
  try {
    const metadata = await f.query();
    expect(object((metadata.items as Json[])[0]).id).toMatch(/^mcp-/);
    expect(JSON.stringify(metadata)).not.toContain(f.raw.url);
    expect(JSON.stringify(metadata)).not.toContain('RAW_PRIVATE_VALUE');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    const registry = f.sources.registry({
      storeId: f.expectedStoreId,
      sessionId: 'a',
      workspaceId: 'w',
      workspacePath: f.workspace,
    });
    expect(registry.servers).toHaveLength(1);
    expect(f.wire).toEqual([]);
    expect(f.lifecycle.extension.jobs!.map((j) => j.id)).toEqual(['mcp.source.connection']);
  } finally {
    await f.close();
  }
});

test('explicit empty selection is empty; pending project shadows enabled same-name user and wide policy is no approval', async () => {
  const f = await fixture(true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(false);
    expect(object(server.source).kind).toBe('workspace');
    const failed = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'blocked' },
      'connect-pending',
    );
    expect(failed.status).toBe('failed');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    const scope = {
      profileId: f.profile.profileAccessKey,
      storeId: f.expectedStoreId,
      sessionId: 'a',
      workspaceId: 'w',
    };
    const capture = {
      version: 1 as const,
      scope,
      scopeDigest: String(object(metadata.readSet).scopeDigest),
      readSet: metadata.readSet as never,
      registryRevision: String(metadata.registryRevision),
      servers: metadata.items as never,
    };
    expect(f.sources.select(capture, { present: true, configurations: [] }).snapshot).toMatchObject(
      { servers: [], readSet: null, selection: { present: true, serverIds: [] } },
    );
  } finally {
    await f.close();
  }
});

test('project approval is actual accepted question and original HostMutation; source connect uses safe ordinary Job input', async () => {
  const f = await fixture(true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    const pending = f.invoke(
      'mcp.source.approve',
      { serverId: server.id!, expectedReadSet: metadata.readSet! },
      'approve-source',
    );
    const card = await until(
      async () =>
        (
          await f.store.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 'a',
            state: 'pending',
          })
        ).interactions[0] ?? null,
    );
    expect(card.kind).toBe('question');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'user',
      commandId: 'answer-source',
      presentationSessionId: card.presentationSessionId,
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'question', answers: { decision: 'approved' } },
    });
    const approved = await pending;
    expect(approved.status).toBe('succeeded');
    expect(readFileSync(join(f.profile.profilePath, 'mcp-approvals.json'), 'utf8')).toContain(
      card.id,
    );
    const next = await f.query();
    expect(object((next.items as Json[])[0]).admitted).toBe(true);
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'first' },
      'connect-source',
    );
    expect(connected.status).toBe('succeeded');
    expect(f.wire).toContain('initialize');
    const job = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.source.connection',
    )!;
    expect(job.definitionVersion).toBe('1');
    expect(job.originStoreId).toBe(f.expectedStoreId);
    expect(object(job.input).parentExecutionId).toBe(connected.id);
    expect(JSON.stringify(job.input)).not.toContain(f.raw.url);
    expect(JSON.stringify(job.input)).not.toContain('RAW_PRIVATE_VALUE');
  } finally {
    await f.close();
  }
});

async function answer(
  f: Awaited<ReturnType<typeof fixture>>,
  decision: string,
  before?: () => void,
) {
  const card = await until(
    async () =>
      (
        await f.store.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 'a',
          state: 'pending',
        })
      ).interactions[0] ?? null,
  );
  before?.();
  await f.runtime.answerInteraction({
    expectedStoreId: f.expectedStoreId,
    subjectId: 'user',
    commandId: `answer-${card.id}`,
    presentationSessionId: card.presentationSessionId,
    interactionId: card.id,
    expectedRevision: card.revision,
    answer: { kind: 'question', answers: { decision } },
  });
  return card;
}

test('installed HTTPS plugin honors exact workspace decisions and does not connect on discovery', async () => {
  const f = await fixture(false, false, false, false, false, true);
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const metadata = async () => {
    const facts = await f.query();
    expect(JSON.stringify(facts)).not.toContain(f.pluginEndpoint);
    return {
      readSet: facts.readSet!,
      server: (facts.items as Json[]).map(object).find(({ id }) => id === serverId),
    };
  };
  try {
    const initial = await metadata();
    expect(initial.server).toMatchObject({
      id: serverId,
      admitted: true,
      reason: null,
    });
    expect(f.wire).toEqual([]);
    expect(f.dnsLookups).toBe(0);
    for (const decision of ['rejected', 'approved'] as const) {
      const facts = await metadata();
      const pending = f.invoke(
        'mcp.source.approve',
        { serverId, expectedReadSet: facts.readSet },
        `plugin-source-${decision}`,
      );
      const card = await answer(f, decision, () => {
        expect(f.wire).toEqual([]);
        expect(f.dnsLookups).toBe(0);
        expect(f.lookups).toBe(0);
      });
      expect(card.request).toMatchObject({
        managedPlugin: { pluginId: managedFixturePluginId, revision: managedActivation(1) },
      });
      expect(JSON.stringify(card.request)).not.toContain(f.pluginEndpoint);
      expect((await pending).status).toBe('succeeded');
      expect(f.wire).toEqual([]);
      expect(f.dnsLookups).toBe(0);
      if (decision === 'rejected') {
        expect((await metadata()).server?.reason).toBe('mcp_project_approval_rejected');
        expect(
          (await f.invoke('mcp.connect', { serverId, key: 'rejected' }, 'plugin-connect-rejected'))
            .status,
        ).toBe('failed');
        expect(f.wire).toEqual([]);
        expect(f.dnsLookups).toBe(0);
      }
    }
    const connected = await f.invoke(
      'mcp.connect',
      { serverId, key: 'approved' },
      'plugin-connect-approved',
    );
    expect(connected.status).toBe('succeeded');
    const countCalls = () => f.wire.filter((method) => method === 'tools/call').length;
    expect(f.wire.filter((method) => method === 'initialize')).toHaveLength(1);
    expect(f.pluginAuthorizationHeaders.every((value) => value === null)).toBe(true);
    for (const decision of ['deny', 'approve', 'disable'] as const) {
      const commandId = `plugin-tool-${decision}`;
      await f.runPluginModel(commandId);
      const card = await until(
        async () =>
          (
            await f.store.listInteractions({
              expectedStoreId: f.expectedStoreId,
              sessionId: 'a',
              state: 'pending',
            })
          ).interactions[0] ?? null,
      );
      expect(card.kind).toBe('approval');
      expect(card.definitionId).toContain(serverId);
      expect(countCalls()).toBe(decision === 'disable' ? 1 : 0);
      if (decision === 'disable') f.setPluginRevision(null);
      await f.runtime.answerInteraction({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'user',
        commandId: `answer-${commandId}`,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer:
          decision === 'deny'
            ? { kind: 'approval', decision: 'deny' }
            : { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      await f.runtime.waitForCommand(commandId, { timeoutMs: 5000 });
      expect(countCalls()).toBe(decision === 'deny' ? 0 : 1);
    }
    const methods = [...f.wire];
    const dns = f.dnsLookups;
    f.setPluginRevision(null);
    expect((await metadata()).server).toBeUndefined();
    expect(
      (await f.invoke('mcp.connect', { serverId, key: 'disabled' }, 'plugin-connect-disabled'))
        .status,
    ).toBe('failed');
    f.setPluginRevision(managedActivation(2));
    expect((await metadata()).server).toMatchObject({
      id: serverId,
      admitted: true,
      reason: null,
    });
    expect(f.wire).toEqual(methods);
    expect(f.dnsLookups).toBe(dns);
    expect(existsSync(f.userPath)).toBe(false);
    expect(existsSync(f.projectPath)).toBe(false);
  } finally {
    await f.close();
  }
}, 20_000);

test('managed Registry HTTPS uses only the exact Host Vault credential', async () => {
  const f = await fixture(false, false, false, false, false, 'registry');
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const scope = {
    expectedStoreId: f.expectedStoreId,
    workspaceId: 'w',
    sessionId: 'a',
    pluginId: managedFixturePluginId,
    serverId,
  };
  const request = (body: object, origin?: string) =>
    f.registryCredentialRequest({ ...scope, ...body }, origin);
  const readStatus = async (response: Response) => {
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return registryMcpCredentialResponseSchema.parse(await response.json());
  };
  const callConnection = (key: string) =>
    f.invoke('mcp.connect', { serverId, key }, `registry-${key}`);
  try {
    const wrongOrigin = await request({ operation: 'status' }, 'https://untrusted.fixture.invalid');
    expect(wrongOrigin.status).toBe(403);
    const wrongWorkspace = await request({ operation: 'status', workspaceId: 'other' });
    expect(wrongWorkspace.status).toBe(409);
    expect(await wrongWorkspace.json()).toMatchObject({
      code: 'mcp_registry_credential_scope_changed',
    });
    const initial = await readStatus(await request({ operation: 'status' }));
    expect(initial.credentialPresent).toBe(false);
    await f.runtime.createSession({
      expectedStoreId: scope.expectedStoreId,
      commandId: 'create-retired-registry-credential-session',
      sessionId: 'retired',
      workspaceId: scope.workspaceId,
      subjectId: 'user',
      title: 'retired credential form',
    });
    const retired = await readStatus(await request({ operation: 'status', sessionId: 'retired' }));
    const retiredView = await f.client.getView('retired');
    let retireOnLookup = true;
    f.beforeLookup(async () => {
      if (!retireOnLookup) return;
      retireOnLookup = false;
      await f.client.deleteSession('retired', {
        expectedStoreId: scope.expectedStoreId,
        commandId: 'retire-registry-credential-session',
        ifRevision: retiredView.session.controlRevision,
      });
    });
    const retiredSave = await request({
      operation: 'save',
      sessionId: 'retired',
      observation: retired.observation,
      secret: validBearer,
    });
    expect(retiredSave.status).toBe(409);
    expect(await retiredSave.json()).toMatchObject({
      code: 'mcp_registry_credential_scope_changed',
    });
    expect(await readStatus(await request({ operation: 'status' }))).toEqual(initial);

    const missing = await callConnection('missing');
    expect(missing.status).toBe('failed');
    expect(JSON.stringify(missing.result)).toContain('mcp_registry_credential_required');
    expect(f.dnsLookups).toBe(0);
    expect(f.pluginAuthorizationHeaders).toEqual([]);

    const saved = await readStatus(
      await request({
        operation: 'save',
        observation: initial.observation,
        secret: wrongBearer,
      }),
    );
    expect(saved.credentialPresent).toBe(true);
    expect(f.dnsLookups).toBe(0);
    const wrong = await callConnection('wrong');
    expect(wrong.status).toBe('failed');
    expect(JSON.stringify(wrong.result)).toContain('mcp_registry_credential_rejected');
    expect(f.bearerRejections).toEqual(['wrong']);
    expect(f.wire).toEqual([]);

    const rotated = await readStatus(
      await request({
        operation: 'save',
        observation: saved.observation,
        secret: validBearer,
      }),
    );
    expect(rotated.credentialPresent).toBe(true);
    const staleClear = await request({ operation: 'clear', observation: saved.observation });
    expect(staleClear.status).toBe(409);
    expect(await staleClear.json()).toMatchObject({
      code: 'mcp_registry_credential_observation_changed',
    });
    const connected = await callConnection('after-rotation');
    expect(connected.status).toBe('succeeded');
    expect(f.wire).toContain('initialize');
    expect(f.wire).toContain('tools/list');
    expect(
      f.pluginAuthorizationHeaders.slice(1).every((value) => value === `Bearer ${validBearer}`),
    ).toBe(true);

    const sent = f.pluginAuthorizationHeaders.length;
    const cleared = await readStatus(
      await request({ operation: 'clear', observation: rotated.observation }),
    );
    expect(cleared.credentialPresent).toBe(false);
    const revoked = await callConnection('after-clear');
    expect(revoked.status).toBe('failed');
    expect(JSON.stringify(revoked.result)).toContain('mcp_registry_credential_changed');
    const catalogue = await f.client.queryExtension('a', 'builtin.mcp', 'mcp.catalogue', {});
    expect(object((object(catalogue[0]?.payload).items as Json[])[0]).live).toBe(false);
    const capabilities = await f.lifecycle.readStepCapabilities({
      command: { originStoreId: f.expectedStoreId },
      session: { id: scope.sessionId },
    });
    expect(capabilities.toolIds).toEqual([]);
    expect(f.pluginAuthorizationHeaders).toHaveLength(sent);

    const publicFacts = JSON.stringify([
      initial,
      saved,
      rotated,
      cleared,
      await f.query(),
      await f.store.listExecutions('a'),
      await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 'a' }),
      catalogue,
      capabilities,
      f.modelBodies,
    ]);
    for (const privateValue of [validBearer, wrongBearer, privateRejection, f.pluginEndpoint])
      expect(publicFacts).not.toContain(privateValue);
  } finally {
    await f.close();
  }
}, 30_000);

test('installed Registry HTTPS sends the complete declared credential group only on connect', async () => {
  const f = await fixture(false, false, false, false, false, 'registry-group');
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const request = (body: object) =>
    f.registryCredentialRequest({
      expectedStoreId: f.expectedStoreId,
      workspaceId: 'w',
      sessionId: 'a',
      pluginId: managedFixturePluginId,
      serverId,
      ...body,
    });
  const status = async (body: object) => {
    const response = await request(body);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return registryMcpCredentialResponseSchema.parse(await response.json());
  };
  const connect = (key: string) =>
    f.invoke('mcp.connect', { serverId, key }, `registry-group-${key}`);
  try {
    const absent = await status({ operation: 'status' });
    expect(absent.credentialPresent).toBe(false);
    const incomplete = await request({
      operation: 'save',
      observation: absent.observation,
      secrets: { authorization: validBearer },
    });
    expect(incomplete.status).toBe(400);
    const wrongScope = await request({
      operation: 'save',
      observation: absent.observation,
      secrets: { authorization: validBearer, 'x-unrelated-api-key': validRegistryKey },
    });
    expect(wrongScope.status).toBe(409);
    expect(await wrongScope.json()).toMatchObject({
      code: 'mcp_registry_credential_scope_changed',
    });
    expect(await status({ operation: 'status' })).toEqual(absent);
    const missing = await connect('missing');
    expect(missing.status).toBe('failed');
    expect(JSON.stringify(missing.result)).toContain('mcp_registry_credential_required');
    expect(f.dnsLookups).toBe(0);
    expect(f.pluginRegistryKeys).toEqual([]);

    const saved = await status({
      operation: 'save',
      observation: absent.observation,
      secrets: { 'x-fixture-api-key': wrongRegistryKey, authorization: validBearer },
    });
    expect(saved.credentialPresent).toBe(true);
    expect(f.dnsLookups).toBe(0);
    const rejected = await connect('wrong');
    expect(rejected.status).toBe('failed');
    expect(JSON.stringify(rejected.result)).toContain('mcp_registry_credential_rejected');
    expect(f.pluginRegistryKeys).toEqual([wrongRegistryKey]);
    expect(f.wire).toEqual([]);

    const rotated = await status({
      operation: 'save',
      observation: saved.observation,
      secrets: { authorization: validBearer, 'x-fixture-api-key': validRegistryKey },
    });
    expect(rotated.credentialPresent).toBe(true);
    expect((await connect('rotated')).status).toBe('succeeded');
    expect(f.wire).toContain('initialize');
    expect(f.wire).toContain('tools/list');
    expect(f.pluginRegistryKeys.slice(1)).toContain(validRegistryKey);
    expect(f.pluginRegistryKeys.slice(1).every((key) => key === validRegistryKey)).toBe(true);
    expect(f.pluginAuthorizationHeaders.every((header) => header === `Bearer ${validBearer}`)).toBe(
      true,
    );

    const requests = f.pluginRegistryKeys.length;
    const cleared = await status({ operation: 'clear', observation: rotated.observation });
    expect(cleared.credentialPresent).toBe(false);
    expect((await connect('cleared')).status).toBe('failed');
    expect(f.pluginRegistryKeys).toHaveLength(requests);
    const publicFacts = JSON.stringify([
      absent,
      saved,
      rotated,
      cleared,
      await f.query(),
      await f.store.listExecutions('a'),
      await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 'a' }),
      f.modelBodies,
    ]);
    for (const marker of [validBearer, validRegistryKey, wrongRegistryKey, privateRejection])
      expect(publicFacts).not.toContain(marker);
  } finally {
    await f.close();
  }
}, 30_000);

test('managed Registry package requires private configuration and fences the original connection grant on edits', async () => {
  const f = await fixture(false, false, false, false, false, 'registry-package');
  const pluginId = f.stdioPackage!.id;
  const serverId = managedPluginMcpServerId(pluginId, 'configured');
  const scope = {
    expectedStoreId: f.expectedStoreId,
    workspaceId: 'w',
    sessionId: 'a',
    pluginId,
    serverId,
  };
  const manage = async (input: RegistryPackageConfigurationRequest) => {
    const response = await f.registryPackageConfigurationRequest(input);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return registryPackageConfigurationResponseSchema.parse(await response.json());
  };
  const startup = `${f.ledger}.start`;
  const metadata = async () => {
    const facts = await f.query();
    return (facts.items as Json[]).map(object).find((entry) => entry.id === serverId);
  };
  const connect = (key: string) =>
    f.invoke('mcp.connect', { serverId, key }, `registry-package-connect-${key}`);
  let pid: number | undefined;
  try {
    expect(await metadata()).toMatchObject({
      id: serverId,
      transport: 'stdio',
      admitted: false,
      reason: 'mcp_registry_package_config_required',
      configDigest: null,
    });
    const blocked = await connect('missing');
    expect(blocked.status).toBe('failed');
    expect(blocked.result).toMatchObject({
      content: 'mcp_registry_package_config_required',
      details: { adapterAttempted: false },
    });
    expect(existsSync(startup)).toBe(false);

    const invalidOrigin = await f.registryPackageConfigurationRequest(
      { ...scope, operation: 'status' },
      'https://untrusted.fixture.invalid',
    );
    expect(invalidOrigin.status).toBe(403);
    const wrongWorkspace = await f.registryPackageConfigurationRequest({
      ...scope,
      workspaceId: 'other-workspace',
      operation: 'status',
    });
    expect(wrongWorkspace.status).toBe(409);
    expect(await wrongWorkspace.json()).toMatchObject({
      code: 'mcp_registry_package_config_scope_changed',
    });
    const absent = await manage({ ...scope, operation: 'status' });
    expect(absent.configured).toBe(false);
    const field = absent.fields[0];
    expect(field).toMatchObject({ name: '--mode' });
    const fieldId = field!.id;
    const configured = await manage({
      ...scope,
      operation: 'save',
      observation: absent.observation,
      values: { [fieldId]: registryPackageMode },
    });
    expect(configured.configured).toBe(true);
    const admitted = await metadata();
    expect(admitted).toMatchObject({ admitted: true, reason: null });

    f.permission('ask');
    const superseded = connect('before-edit');
    const card = await until(
      async () =>
        (
          await f.store.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 'a',
            state: 'pending',
          })
        ).interactions[0] ?? null,
    );
    expect(card.kind).toBe('approval');
    expect(existsSync(startup)).toBe(false);
    const updated = await manage({
      ...scope,
      operation: 'save',
      observation: configured.observation,
      values: { [fieldId]: registryPackageNextMode },
    });
    expect(updated.configured).toBe(true);
    expect(await metadata()).toMatchObject({
      reason: null,
      admitted: true,
    });
    expect((await metadata())!.configDigest).not.toEqual(admitted!.configDigest);
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'user',
      commandId: `answer-${card.id}`,
      presentationSessionId: card.presentationSessionId,
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    expect((await superseded).status).toBe('failed');
    expect(existsSync(startup)).toBe(false);

    f.permission('allow');
    expect((await connect('current')).status).toBe('succeeded');
    const launched = JSON.parse(readFileSync(startup, 'utf8'));
    pid = launched.pid;
    expect(launched.args.slice(-3)).toEqual([
      '--',
      `${registryPackageName}@1.0.0`,
      `--mode=${registryPackageNextMode}`,
    ]);
    const wire = readFileSync(f.ledger, 'utf8');
    expect(wire).toContain('initialize');
    expect(wire).toContain('tools/list');
    f.directoryModel();
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'registry-package-directory-model',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Show selected MCP sources' },
    });
    await f.runtime.waitForCommand('registry-package-directory-model', { timeoutMs: 5000 });
    expect(f.modelBodies).toHaveLength(2);
    expect(JSON.stringify(f.modelBodies[0])).toContain('local_mcp_metadata');

    const staleClear = await f.registryPackageConfigurationRequest({
      ...scope,
      operation: 'clear',
      observation: configured.observation,
    });
    expect(staleClear.status).toBe(409);
    expect(await staleClear.json()).toMatchObject({ code: 'mcp_registry_package_config_changed' });
    const cleared = await manage({
      ...scope,
      operation: 'clear',
      observation: updated.observation,
    });
    expect(cleared.configured).toBe(false);
    const current = await metadata();
    expect(current).toMatchObject({
      admitted: false,
      reason: 'mcp_registry_package_config_required',
    });
    const rejected = await connect('after-clear');
    expect(rejected.result).toMatchObject({ content: 'mcp_registry_package_config_required' });
    expect(readFileSync(f.ledger, 'utf8')).toBe(wire);
    const publicFacts = JSON.stringify([
      card,
      current,
      await f.store.listExecutions('a'),
      await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 'a' }),
      f.modelBodies,
    ]);
    for (const value of [registryPackageMode, registryPackageNextMode])
      expect(publicFacts).not.toContain(value);
  } finally {
    await f.close();
    if (pid) expect(() => process.kill(pid!, 0)).toThrow();
  }
}, 45_000);

test('managed STDIO starts an approved installed snapshot only on connection', async () => {
  const f = await fixture(false, false, false, false, false, 'stdio');
  const serverId = managedPluginMcpServerId(f.stdioPackage!.id, 'local');
  const startup = `${f.ledger}.start`;
  let pid: number | undefined;
  const readiness = async () =>
    f.sources.readyPluginMcp(
      f.expectedStoreId,
      (await f.store.getWorkspace('w'))!,
      new AbortController().signal,
    );
  const metadata = async () => {
    const facts = await f.query();
    return {
      readSet: facts.readSet!,
      server: (facts.items as Json[]).map(object).find(({ id }) => id === serverId),
    };
  };
  try {
    expect((await metadata()).server).toMatchObject({
      id: serverId,
      transport: 'stdio',
      admitted: true,
      reason: null,
    });
    expect(existsSync(f.pluginData!)).toBe(false);
    expect(await readiness()).toEqual([]);
    for (const decision of ['rejected', 'approved'] as const) {
      const pending = f.invoke(
        'mcp.source.approve',
        {
          serverId,
          expectedReadSet: (await metadata()).readSet,
        },
        `managed-stdio-${decision}`,
      );
      const card = await answer(f, decision, () => expect(existsSync(startup)).toBe(false));
      expect(card.request).toMatchObject({
        server: { transport: 'stdio' },
        managedPlugin: { pluginId: f.stdioPackage!.id, revision: f.stdioSource!.revision },
      });
      expect(JSON.stringify(card.request)).not.toContain(f.pluginRoot!);
      expect((await pending).status).toBe('succeeded');
      expect(existsSync(f.pluginData!)).toBe(false);
      if (decision === 'rejected') {
        const denied = await f.invoke(
          'mcp.connect',
          { serverId, key: 'rejected' },
          'managed-stdio-denied',
        );
        expect(denied.status).toBe('failed');
        expect(existsSync(startup)).toBe(false);
      }
    }
    const unexpected = join(f.pluginRoot!, 'unexpected.txt');
    writeFileSync(unexpected, 'modified snapshot');
    const tainted = await f.invoke(
      'mcp.connect',
      { serverId, key: 'tainted' },
      'managed-stdio-tainted',
    );
    expect(tainted.status).toBe('failed');
    expect(existsSync(f.pluginData!)).toBe(false);
    rmSync(unexpected);

    const connected = await f.invoke(
      'mcp.connect',
      { serverId, key: 'valid' },
      'managed-stdio-connect',
    );
    expect(connected.status).toBe('succeeded');
    const started = JSON.parse(readFileSync(startup, 'utf8'));
    pid = started.pid;
    expect(started).toMatchObject({
      root: f.pluginRoot!,
      data: f.pluginData!,
      fixture: f.pluginData!,
      literal: `\${UNEXPANDED}`,
    });
    expect(realpathSync.native(started.cwd)).toBe(f.pluginRoot!);
    const wire = readFileSync(f.ledger, 'utf8');
    expect(wire).toContain('initialize');
    expect(wire).toContain('tools/list');
    expect(await readiness()).toEqual([serverId]);
    const { id, source, revision } = f.stdioPackage!;
    if (process.platform === 'win32') {
      // The connected server holds its working directory open on Windows.
      expect(() => f.packagedStdio!.remove(id)).toThrow('plugin_files_in_use');
      expect(f.packagedStdio!.list('w')).toEqual([f.stdioPackage!]);
      await f.lifecycle.close();
    }
    f.packagedStdio!.update(
      {
        source,
        revision: '4'.repeat(40),
        files: new Map(
          ['plugin.json', 'mcp.json', 'server.ts'].map((path) => [
            path,
            readFileSync(join(f.pluginRoot!, path)),
          ]),
        ),
      },
      id,
      revision,
      'w',
    );
    expect((await metadata()).server).toMatchObject({
      admitted: true,
      reason: null,
    });
    expect(f.packagedStdio!.mcpSources('w')[0]?.stdio?.env?.PLUGIN_DATA).toBe(f.pluginData!);
    expect(await readiness()).toEqual([]);
    expect(() => f.packagedStdio!.prepareStdio('w', f.stdioSource!, serverId)).toThrow(
      'plugin_mcp_source_unavailable',
    );
    f.packagedStdio!.remove(f.stdioPackage!.id);
    expect((await metadata()).server).toBeUndefined();
    const removed = await f.invoke(
      'mcp.connect',
      { serverId, key: 'removed' },
      'managed-stdio-removed',
    );
    expect(removed.status).toBe('failed');
    expect(readFileSync(f.ledger, 'utf8')).toBe(wire);
  } finally {
    await f.close();
    if (pid) expect(() => process.kill(pid!, 0)).toThrow();
  }
}, 45000);

test('default native management offers implicitly enabled managed MCP only within explicit selection ceilings', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-managed-mcp-management-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const configPath = join(profile.profilePath, 'config.jsonc');
  const workspaceConfigPath = join(workspace, 'kite-agent.jsonc');
  const tls = managedPluginCertificate(root);
  const wire: string[] = [];
  const remote = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const rpc = (await request.json()) as { id?: number; method: string };
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      wire.push(rpc.method);
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result:
          rpc.method === 'initialize'
            ? {
                protocolVersion: '2024-11-05',
                serverInfo: { name: 'owned', version: '1' },
                capabilities: { tools: {} },
              }
            : { tools: [] },
      });
    },
  });
  const config = {
    modelId: 'local',
    models: [
      {
        id: 'local',
        provider: 'compatible',
        model: 'local',
        baseURL: 'http://127.0.0.1:9/v1',
        credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
      },
    ],
  };
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  try {
    const installed = createAgentPluginStore(profile.profilePath).install(
      {
        source: 'example/managed-mcp',
        revision: '2'.repeat(40),
        files: new Map([
          [
            'plugin.json',
            Buffer.from(
              JSON.stringify({
                $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
                name: 'managed-mcp',
              }),
            ),
          ],
          [
            'mcp.json',
            Buffer.from(
              JSON.stringify({
                $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
                mcpServers: {
                  managed: {
                    type: 'streamable-http',
                    url: `https://owned.fixture.invalid:${remote.port}/mcp`,
                  },
                },
              }),
            ),
          ],
        ]),
      },
      'w',
    );
    const serverId = managedPluginMcpServerId(installed.id, 'managed');
    writeFileSync(configPath, JSON.stringify(config));
    const host = createDefaultProcessConfiguration({
      userConfigurationPath: configPath,
      profile,
      observerSubjectId: 'user',
      credentialBackend: createTemporaryCredentialBackend(),
      mcpSources: {
        http: {
          allowLoopbackForTests: true,
          trustedTestCertificate: tls.cert,
          resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
        },
      },
    });
    const store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      permissions: host.permissions!,
      extensions: host.extensions,
      supportsExtensionInputs: host.supportsExtensionInputs,
      resolveRunConfiguration: host.resolveRunConfiguration,
      resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
    });
    host.permissionManagement?.(runtime);
    const serverProfile = {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    };
    service = await startService({
      runtime,
      profile: serverProfile,
      buildId: 'managed-mcp-management',
      subjectId: 'user',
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
      title: 'managed MCP',
    });
    await initializeLivePermissionFixture({
      runtime,
      profile,
      expectedStoreId,
      subjectId: 'user',
      sessionId: 's',
      workspaceId: 'w',
      mode: 'full',
      trusted: true,
    });
    const sources = async () =>
      decodeMcpSourcesPage(
        await client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {}),
      );
    expect((await sources()).items.find(({ id }) => id === serverId)).toMatchObject({
      admitted: true,
      reason: null,
    });
    expect(wire).toEqual([]);
    for (const [user, project, available] of [
      [config, null, true],
      [{ ...config, mcp: [] }, null, false],
      [config, { mcp: [] }, false],
      [config, { mcp: [{ id: serverId }] }, true],
    ] as const) {
      writeFileSync(configPath, JSON.stringify(user));
      if (project) writeFileSync(workspaceConfigPath, JSON.stringify(project));
      else rmSync(workspaceConfigPath, { force: true });
      const state = decodeMcpManagementSnapshot(
        await client.queryExtension('s', 'builtin.mcp.management', 'mcp.servers', {}),
      );
      expect(state.items.find(({ id }) => id === serverId)).toMatchObject({
        admitted: true,
        selected: available,
        available,
        reason: available ? null : 'mcp_server_not_selected',
      });
    }
    expect(wire).toEqual([]);
    rmSync(workspaceConfigPath, { force: true });
    await client.invokeExtension('s', {
      kind: 'extension.invoke',
      expectedStoreId,
      commandId: 'connect',
      extensionId: 'builtin.mcp',
      actionId: 'mcp.connect',
      definitionVersion: '1',
      input: { serverId, key: 'default-managed-source' },
    });
    await runtime.waitForCommand('connect', { timeoutMs: 5000 });
    expect(
      (await store.listExecutions('s')).find((row) => row.originCommandId === 'connect')?.status,
    ).toBe('succeeded');
    expect(wire).toEqual(['initialize', 'tools/list']);
  } finally {
    try {
      await service?.close();
    } finally {
      remote.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 30000);

test('actual reject and source drift after accepted approval are independent zero-wire outcomes', async () => {
  for (const mode of ['rejected', 'drift']) {
    const f = await fixture(true);
    try {
      const metadata = await f.query(),
        server = object((metadata.items as Json[])[0]);
      const pending = f.invoke(
        'mcp.source.approve',
        { serverId: server.id!, expectedReadSet: metadata.readSet! },
        `approve-${mode}`,
      );
      await answer(
        f,
        mode === 'rejected' ? 'rejected' : 'approved',
        mode === 'drift'
          ? () =>
              writeFileSync(
                f.projectPath,
                JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { changed: true } } } }),
              )
          : undefined,
      );
      const execution = await pending;
      expect(execution.status).toBe(mode === 'rejected' ? 'succeeded' : 'failed');
      expect(f.wire).toEqual([]);
      expect(f.lookups).toBe(0);
      if (mode === 'rejected')
        expect(object(((await f.query()).items as Json[])[0]).reason).toBe(
          'mcp_project_approval_rejected',
        );
    } finally {
      await f.close();
    }
  }
});

test.each([
  'valid',
  'missing',
  'wrong',
] as const)('bound static bearer %s uses the scoped vault and redacts public connection results', async (state) => {
  const f = await fixture(false, true);
  try {
    let metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(false);
    expect(server.reason).toBe('mcp_credential_binding_required');
    expect(JSON.stringify(metadata).includes(f.credential.id)).toBe(false);
    expect(f.lookups).toBe(0);
    const pending = f.invoke(
      'mcp.credential.bind',
      { serverId: server.id!, expectedReadSet: metadata.readSet!, expiresAt: Date.now() + 60000 },
      'bind-credential',
    );
    const card = await answer(f, 'bind');
    const bound = await pending;
    expect(bound.status).toBe('succeeded');
    expect(readFileSync(join(f.profile.profilePath, 'mcp-auth-bindings.json'), 'utf8')).toContain(
      card.id,
    );
    metadata = await f.query();
    server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(true);
    expect(f.lookups).toBe(0);
    expect(f.wire).toEqual([]);
    if (state !== 'valid') await f.setCredential(state === 'wrong' ? wrongBearer : null);
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'auth' },
      'connect-auth',
    );
    expect(f.lookups).toBeGreaterThan(0);
    expect(f.bearerRejections).toEqual(state === 'wrong' ? ['wrong'] : []);
    if (state === 'valid') {
      expect(connected.status).toBe('succeeded');
      expect(f.wire).toContain('initialize');
      expect(f.wire).toContain('tools/list');
    } else {
      expect(connected.status).toBe('failed');
      expect(f.wire).toEqual([]);
    }
    const publicFacts = JSON.stringify([
      await f.client.getCommand('connect-auth'),
      await f.client.getExecution(connected.id),
      await f.client.queryExtension('a', 'builtin.mcp', 'mcp.catalogue', {}),
      await f.query(),
    ]);
    expect(
      [validBearer, wrongBearer, privateRejection].some((privateValue) =>
        publicFacts.includes(privateValue),
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test.each([
  'mcp_http_dns_unavailable',
  'mcp_http_destination_denied',
] as const)('managed HTTP reports %s when the original Job proves no transport opened', async (code) => {
  const f = await fixture(false, false, false, false, false, true);
  const serverId = managedPluginMcpServerId(managedFixturePluginId, 'local');
  const privateLookupError = 'fixture-resolver-private-diagnostic';
  const reserved = '198.18.42.33';
  f.controlDns(async () => {
    if (code === 'mcp_http_dns_unavailable') throw Error(privateLookupError);
    return [{ address: reserved, family: 4 }];
  });
  try {
    const approval = f.invoke(
      'mcp.source.approve',
      { serverId, expectedReadSet: (await f.query()).readSet! },
      'prewire-source-approval',
    );
    await answer(f, 'approved');
    expect((await approval).status).toBe('succeeded');
    expect(f.dnsLookups).toBe(0);
    const input = { serverId, key: 'prewire-denied' };
    const attempt = await f.invoke('mcp.connect', input, 'prewire-connect');
    expect(attempt.status).toBe('failed');
    expect(attempt.result).toMatchObject({ outcome: 'failed', content: code });
    const jobId = String(object(object(object(attempt.result).details).operationRef).executionId);
    const job = await until(async () => {
      const value = await f.store.getExecution(jobId);
      return value?.status === 'failed' || value?.status === 'outcome_unknown' ? value : null;
    });
    expect(job).toMatchObject({
      status: 'failed',
      parentExecutionId: attempt.id,
      result: {
        outcome: 'failed',
        content: code,
        details: { transportStopped: true, remoteToolStopConfirmed: false },
      },
    });
    const response = await f.client.queryExtension('a', 'builtin.mcp', 'mcp.connection', {
      executionId: attempt.id,
      ...input,
    });
    const receipt = decodeMcpConnectionFact(response);
    expect(receipt).toMatchObject({
      phase: 'failed',
      reason: 'mcp_connection_not_established',
      live: false,
      connection: { id: jobId, status: 'failed' },
    });
    expect(f.dnsLookups).toBe(1);
    expect(f.pluginAuthorizationHeaders).toEqual([]);
    expect(f.modelBodies).toEqual([]);
    expect(JSON.stringify([response, attempt.result, job.result])).not.toContain(
      privateLookupError,
    );
    expect(JSON.stringify([response, attempt.result, job.result])).not.toContain(reserved);
  } finally {
    await f.close();
  }
}, 20_000);

test('source drift after real DNS admission blocks socket and preserves unknown original connection Job', async () => {
  const f = await fixture(false, false, true);
  const unknown = true;
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    f.afterDns(() =>
      writeFileSync(
        f.userPath,
        JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { drift: 'after-dns' } } } }),
      ),
    );
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'dns-drift' },
      'connect-dns-drift',
    );
    expect(connected.status).toBe('failed');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    const all = await f.store.listExecutions('a');
    console.log('DNS first execution snapshot', JSON.stringify(all));
    const job = all.find((e) => e.definitionId === 'mcp.source.connection')!;
    expect(job.status).toBe('outcome_unknown');
    expect(job.rootWorkCommandId).toBe('connect-dns-drift');
    expect(job.originCommandId).toBe(
      String(object(object(object(connected.result).details).operationRef).commandId),
    );
    expect(object(job.input).parentExecutionId).toBe(connected.id);
    console.log(
      'source DNS drift original unknown facts',
      JSON.stringify({ job, command: await f.runtime.getCommand('connect-dns-drift') }),
    );
  } finally {
    await f.close(unknown);
  }
});

test('source drift during actual vault lookup blocks socket after credentials resolve; original handle cleanup remains supervised', async () => {
  const f = await fixture(false, true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    const binding = f.invoke(
      'mcp.credential.bind',
      { serverId: server.id!, expectedReadSet: metadata.readSet!, expiresAt: Date.now() + 60000 },
      'bind-lookup-drift',
    );
    await answer(f, 'bind');
    expect((await binding).status).toBe('succeeded');
    f.beforeLookup(() =>
      writeFileSync(
        f.userPath,
        JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { drift: 'after-vault' } } } }),
      ),
    );
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'vault-drift' },
      'connect-vault-drift',
    );
    expect(connected.status).toBe('failed');
    expect(f.lookups).toBeGreaterThan(0);
    expect(f.wire).toEqual([]);
    const old = await f.lifecycle.readStepCapabilities({
      command: { originStoreId: f.expectedStoreId },
      session: { id: 'a' },
    });
    expect(old.toolIds).toEqual([]);
  } finally {
    await f.close();
  }
});

test('owned stdio source uses qualified guardian asset and original scoped ordinary Job; cached Query does not reconnect', async () => {
  const f = await fixture(false, false, false, true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    expect(server.admitted).toBe(true);
    const connected = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'stdio' },
      'connect-stdio-source',
    );
    expect(connected.status).toBe('succeeded');
    const ledger = readFileSync(f.ledger, 'utf8');
    expect(ledger).toContain('initialize');
    expect(ledger).toContain('tools/list');
    const record = (await f.store.getExtensionRecord({
      sessionId: 'a',
      extensionId: 'builtin.mcp',
      key: `connection/${server.id}/stdio`,
    }))!;
    const value = object(record.value),
      operation = object(value.operationRef);
    const job = (await f.store.getExecution(String(operation.executionId)))!;
    expect(job.definitionId).toBe('mcp.source.connection');
    expect(job.definitionVersion).toBe('1');
    expect(job.parentExecutionId).toBe(connected.id);
    expect(JSON.stringify(job.input)).not.toContain(process.execPath);
    expect(JSON.stringify(job.input)).not.toContain(f.workspace);
    const cached = await f.client.queryExtension('a', 'builtin.mcp', 'mcp.catalogue', {});
    expect(JSON.stringify(cached)).toContain(String(server.id));
    expect(readFileSync(f.ledger, 'utf8')).toBe(ledger);
    expect(f.lookups).toBe(0);
    const binding = {
      serverId: server.id!,
      connectionKey: 'stdio',
      configDigest: value.configDigest!,
      generation: value.generation!,
    };
    const listed = await f.invoke('mcp.prompts.list', binding, 'source-prompts-list');
    expect(listed.status).toBe('succeeded');
    expect(readFileSync(f.ledger, 'utf8')).toContain('prompts/list');
    const projected = object((object(object(listed.result).details).descriptors as Json[])[0]);
    const fetched = await f.invoke(
      'mcp.prompts.get',
      {
        ...binding,
        catalogueExecutionId: listed.id,
        descriptorDigest: projected.descriptorDigest!,
        name: 'guidance',
        arguments: { subject: 'exact subject' },
      },
      'source-prompts-get',
    );
    expect(fetched.status).toBe('succeeded');
    expect(object(object(fetched.result).modelContent).kind).toBe('artifact');
    const reference = object(object(object(fetched.result).modelContent).reference);
    const artifact = await f.client.readArtifact(
      'a',
      {
        expectedStoreId: f.expectedStoreId,
        refId: String(reference.id),
        scope: { kind: 'execution', id: fetched.id },
      },
      {
        expectedReference: { size: String(reference.size), mediaType: String(reference.mediaType) },
      },
    );
    const fullBody = new TextDecoder().decode(artifact.content);
    expect(fullBody).toContain('PROMPT_END');
    expect(fullBody).toContain('remote assistant label remains data');
    expect(fullBody).toContain('external_mcp_data');
    const prior = readFileSync(f.ledger, 'utf8');
    const invalid = await f.invoke(
      'mcp.prompts.get',
      {
        ...binding,
        catalogueExecutionId: listed.id,
        descriptorDigest: projected.descriptorDigest!,
        name: 'guidance',
        arguments: { subject: 'exact subject', undeclared: 'cannot widen' },
      },
      'source-prompts-invalid',
    );
    expect(invalid.status).toBe('failed');
    expect(readFileSync(f.ledger, 'utf8')).toBe(prior);
  } finally {
    await f.close();
  }
});

test('fixed SDK first Model sees only frozen selected safe metadata; actual directory Tool passes default ask policy as read', async () => {
  const f = await fixture(false, false, false, false, true);
  try {
    f.directoryModel();
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'directory-model',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Show selected MCP sources' },
    });
    await f.runtime.waitForCommand('directory-model', { timeoutMs: 5000 });
    expect(f.modelBodies).toHaveLength(2);
    const first = JSON.stringify(f.modelBodies[0]);
    expect(first).toContain('local_mcp_metadata');
    expect(first).toContain('list_mcp_sources');
    expect(first).not.toContain(f.raw.url);
    expect(first).not.toContain('RAW_PRIVATE_VALUE');
    const tool = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.sources.list',
    )!;
    expect(tool.status).toBe('succeeded');
    const raw = JSON.parse(object(tool.result).content as string);
    const messages = object(f.modelBodies[1]).messages as Json[];
    const presented = JSON.parse(
      object(messages.find((message) => object(message).role === 'tool')).content as string,
    );
    expect(presented.items[0].server_id).toBe(raw.items[0].id);
    expect(presented.items[0].name).toBe(raw.items[0].name);
    expect(presented.items[0]).not.toHaveProperty('id');
    expect(presented.next_after_id).toBe(raw.nextAfterId);
    expect(JSON.parse(object(tool.result).content as string)).toEqual(raw);
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    expect(
      (
        await f.store.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 'a',
          state: 'pending',
        })
      ).interactions,
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('unbound standalone composition is pure zero-source authority even with actual files present; wrong host facts still reject', async () => {
  const f = await fixture();
  try {
    let hosts = 0,
      vault = 0;
    const unbound = createMcpSourceConfiguration({
      profile: f.profile,
      runtime: () => {
        hosts++;
        throw Error('host-unbound');
      },
      credentialVault: {
        async resolve() {
          vault++;
          throw Error('no-vault');
        },
      },
    });
    const facts = {
      command: { originStoreId: f.expectedStoreId, sessionId: 'a' },
      session: { id: 'a', workspaceId: 'w' },
      workspace: { id: 'w' },
    };
    const selected = unbound.unboundSelection(facts, {
      present: true,
      configurations: [{ id: 'mcp-' + 'a'.repeat(64) }],
    });
    expect(selected.snapshot).toMatchObject({
      servers: [],
      readSet: null,
      selection: { present: true, serverIds: [] },
    });
    expect(hosts).toBe(0);
    expect(vault).toBe(0);
    expect(f.wire).toEqual([]);
    expect(() =>
      unbound.unboundSelection({ ...facts, command: { ...facts.command, sessionId: 'other' } }),
    ).toThrow('mcp_source_scope_invalid');
  } finally {
    await f.close();
  }
});

test('schema-valid saved approval cannot self-report original accepted decision authority', async () => {
  const f = await fixture(true);
  try {
    const metadata = await f.query(),
      server = object((metadata.items as Json[])[0]);
    const pending = f.invoke(
      'mcp.source.approve',
      { serverId: server.id!, expectedReadSet: metadata.readSet! },
      'approve-original',
    );
    await answer(f, 'approved');
    expect((await pending).status).toBe('succeeded');
    const path = join(f.profile.profilePath, 'mcp-approvals.json'),
      saved = JSON.parse(readFileSync(path, 'utf8'));
    const key = Object.keys(saved.records)[0]!;
    saved.records[key].proof.interactionId = 'forged-but-well-formed';
    saved.records[key].proof.decisionId =
      'forged-but-well-formed@' + saved.records[key].proof.acceptedRevision;
    writeFileSync(path, JSON.stringify(saved));
    expect(object(((await f.query()).items as Json[])[0]).admitted).toBe(true); // File schema admission is not a Tool grant.
    const failed = await f.invoke(
      'mcp.connect',
      { serverId: server.id!, key: 'forged' },
      'connect-forged-proof',
    );
    expect(failed.status).toBe('failed');
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
    expect(
      (await f.store.listExecutions('a')).filter((e) => e.definitionId === 'mcp.source.connection'),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('old Run source capture refuses local directory drift; next Run captures changed source without changing old projection', async () => {
  const f = await fixture(false, false, false, false, true);
  try {
    const before = await f.query(),
      oldDigest = object((before.items as Json[])[0]).rawEntryDigest;
    let changed = false;
    f.directoryModel(() => {
      if (changed) return;
      changed = true;
      writeFileSync(
        f.userPath,
        JSON.stringify({ mcpServers: { local: { ...f.raw, unknown: { newRun: true } } } }),
      );
    });
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'old-source-run',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Read source' },
    });
    await f.runtime.waitForCommand('old-source-run', { timeoutMs: 5000 });
    const old = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.sources.list' && e.rootWorkCommandId === 'old-source-run',
    )!;
    expect(old.status).toBe('failed');
    expect(object(old.result).content).toBe('mcp_source_stale');
    const oldRun = (await f.runtime.getRun(old.runId!))!;
    expect(JSON.stringify(oldRun.configuration)).toContain(String(oldDigest));
    f.directoryModel();
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'new-source-run',
      subjectId: 'user',
      request: { kind: 'run.start', content: '新任务：Read new source' },
    });
    const applied = await f.runtime.waitForCommand('new-source-run', { timeoutMs: 5000 });
    const receipt = applied.receipt as { runId: string };
    const appliedRun = (await f.runtime.getRun(receipt.runId))!;
    expect(appliedRun.originCommandId).toBe(applied.id);
    expect(appliedRun.rootWorkCommandId).toBe('new-source-run');
    const next = (await f.store.listExecutions('a')).find(
      (e) => e.definitionId === 'mcp.sources.list' && e.rootWorkCommandId === 'new-source-run',
    )!;
    expect(next.status).toBe('succeeded');
    expect(next.runId).toBe(appliedRun.id);
    expect(next.runId).not.toBe(old.runId);
    expect((await f.runtime.getRun(old.runId!))!.configuration).toEqual(oldRun.configuration);
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
  } finally {
    await f.close();
  }
});

test('unrelated fixed Model completes with malformed source and zero selected source dependencies', async () => {
  const f = await fixture(false, false, false, false, true);
  try {
    writeFileSync(f.userPath, '{ malformed private source');
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 'a',
      commandId: 'plain-model',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'Ordinary task without MCP' },
    });
    await f.runtime.waitForCommand('plain-model', { timeoutMs: 5000 });
    expect(f.modelBodies).toHaveLength(1);
    const model = (await f.store.listExecutions('a')).find((e) => e.kind === 'model')!;
    expect(model.status).toBe('succeeded');
    const run = (await f.runtime.getRun(model.runId!))!,
      snapshot = object(object(run.configuration).snapshot),
      selected = object(object(snapshot.mcp).sources);
    expect(selected.servers).toEqual([]);
    expect(selected.readSet).toBe(null);
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
  } finally {
    await f.close();
  }
});

test('source connection Job has independent deny and Ask; approved grant cannot override captured source drift before port IO', async () => {
  for (const mode of ['deny', 'ask'] as const) {
    const f = await fixture();
    try {
      const metadata = await f.query(),
        server = object((metadata.items as Json[])[0]);
      f.permission(mode);
      const pending = f.invoke(
        'mcp.connect',
        { serverId: server.id!, key: mode },
        `source-job-${mode}`,
      );
      if (mode === 'ask') {
        const card = await until(
          async () =>
            (
              await f.store.listInteractions({
                expectedStoreId: f.expectedStoreId,
                sessionId: 'a',
                state: 'pending',
              })
            ).interactions[0] ?? null,
        );
        expect(card.kind).toBe('approval');
        expect(f.wire).toEqual([]);
        expect(f.lookups).toBe(0);
        writeFileSync(
          f.userPath,
          JSON.stringify({
            mcpServers: { local: { ...f.raw, unknown: { changedDuringGrant: true } } },
          }),
        );
        await f.runtime.answerInteraction({
          expectedStoreId: f.expectedStoreId,
          subjectId: 'user',
          commandId: `grant-${card.id}`,
          presentationSessionId: card.presentationSessionId,
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      }
      const failed = await pending;
      expect(failed.status).toBe('failed');
      expect(f.wire).toEqual([]);
      expect(f.lookups).toBe(0);
      const job = (await f.store.listExecutions('a')).find(
        (e) => e.definitionId === 'mcp.source.connection',
      )!;
      expect(job.status).toBe('failed');
      expect(
        (await f.store.listExecutions('a')).filter((e) => e.status === 'outcome_unknown'),
      ).toEqual([]);
    } finally {
      await f.close();
    }
  }
});

test('supported macOS ancestor alias binds actual canonical source root while final Workspace symlink rejects locally', async () => {
  const f = await fixture();
  try {
    const canonical = await f.query();
    const alias = f.workspace.startsWith('/private/var/')
      ? f.workspace.replace('/private/var/', '/var/')
      : f.workspace;
    await f.runtime.createWorkspace({
      expectedStoreId: f.expectedStoreId,
      id: 'alias-w',
      name: 'owned alias',
      rootUri: pathToFileURL(`${alias}/`).href,
    });
    await f.runtime.createSession({
      expectedStoreId: f.expectedStoreId,
      commandId: 'create-alias',
      sessionId: 'alias-a',
      workspaceId: 'alias-w',
      subjectId: 'user',
      title: 'alias',
    });
    const metadata = object(
      (await f.client.queryExtension('alias-a', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!
        .payload,
    );
    expect(object((metadata.items as Json[])[0]).admitted).toBe(true);
    expect(object(object(metadata.readSet).workspace).identity).toEqual(
      object(object(canonical.readSet).workspace).identity,
    );
    const link = join(f.root, 'workspace-symlink');
    directoryLink(f.workspace, link);
    await f.runtime.createWorkspace({
      expectedStoreId: f.expectedStoreId,
      id: 'symlink-w',
      name: 'owned final link',
      rootUri: pathToFileURL(link).href,
    });
    await f.runtime.createSession({
      expectedStoreId: f.expectedStoreId,
      commandId: 'create-symlink',
      sessionId: 'symlink-a',
      workspaceId: 'symlink-w',
      subjectId: 'user',
      title: 'symlink',
    });
    const unavailable = object(
      (await f.client.queryExtension('symlink-a', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!
        .payload,
    );
    expect(unavailable).toMatchObject({
      items: [],
      readSet: null,
      errors: ['workspace_configuration_unavailable'],
    });
    expect(f.wire).toEqual([]);
    expect(f.lookups).toBe(0);
  } finally {
    await f.close();
  }
});
