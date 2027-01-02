import { expect } from 'bun:test';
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
import { createClient } from '@kite-ai/client';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { registryInspection, resolveRegistryMcpOptions } from '../../src/agent-plugin-registry';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { startService } from '../../src/index';
import {
  createMcpSourceConfiguration,
  type McpSourceSelectionInput,
} from '../../src/mcp-source-configuration';
import { registryMcpCredentialPath } from '../../src/registry-mcp-credentials';
import {
  type RegistryPackageConfigurationRequest,
  registryPackageConfigurationPath,
} from '../../src/registry-mcp-package-config';
import { createRegistryRuntime } from '../../src/registry-python-runtime';
import { createUserMcpManagement } from '../../src/user-mcp-management';

export const managedFixturePluginId = `plugin-${'3'.repeat(64)}`;
export const managedActivation = (n: number) =>
  `${'1'.repeat(40)}:${'2'.repeat(64)}:11111111-1111-4111-8111-11111111111${n}`;
export const validBearer = 'owned-temporary-bearer';
export const wrongBearer = 'owned-rejected-bearer';
export const validRegistryKey = 'owned-additional-registry-key';
export const wrongRegistryKey = 'owned-rejected-registry-key';
export const registryPackageName = 'fixture-registry-package';
export const registryPackageMode = 'owned-config-mode';
export const registryPackageNextMode = 'owned-updated-mode';
export const privateRejection = 'owned-private-authentication-response';
export const object = (value: unknown) => value as Record<string, Json>;
type FixtureDns = NonNullable<
  NonNullable<Parameters<typeof createMcpSourceConfiguration>[0]['http']>['resolveAddresses']
>;

function prepareStdio(root: string) {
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
  };
}

export async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw Error('source_fixture_deadline');
    await Bun.sleep(5);
  }
}
export function managedPluginCertificate(root: string, loopback = false) {
  const git = process.platform === 'win32' ? Bun.which('git') : null;
  const bundled = git ? join(dirname(dirname(realpathSync(git))), 'usr/bin/openssl.exe') : null;
  const openssl = Bun.which('openssl') ?? (bundled && existsSync(bundled) ? bundled : null);
  if (!openssl) throw Error('openssl_fixture_unavailable');
  const config = join(root, 'mcp-certificate.cnf');
  const key = join(root, 'mcp-key.pem');
  const cert = join(root, 'mcp-cert.pem');
  writeFileSync(
    config,
    '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=owned.fixture.invalid\n[ext]\nsubjectAltName=DNS:owned.fixture.invalid' +
      (loopback ? ',IP:127.0.0.1' : '') +
      '\n',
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

export async function fixture(
  project = false,
  credentialAuth = false,
  dns = false,
  stdio = false,
  safePolicy = false,
  managedPlugin: boolean | 'stdio' | 'registry' | 'registry-group' | 'registry-package' = false,
  pooled = false,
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
        rpc.method === 'server/discover'
          ? {
              resultType: 'complete',
              ttlMs: 0,
              cacheScope: 'private',
              supportedVersions: ['2026-07-28'],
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
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result },
      });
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
                      env: { 'Fixture_Data': `\${PLUGIN_DATA}` },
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
    auth: credentialAuth ? { type: 'credential', credentialRef: credential.id } : { type: 'none' },
    name: 'RAW_PRIVATE_VALUE',
  };
  const userPath = join(profile.profilePath, 'mcp.json');
  const declaration = stdio
    ? { type: 'stdio', command: raw.command, args: raw.args, cwd: raw.cwd, env: raw.env }
    : raw;
  if (!managedPlugin)
    writeFileSync(userPath, JSON.stringify({ mcpServers: { local: declaration } }));
  const projectPath = join(workspace, '.kite-code', 'mcp.json');
  if (project) {
    mkdirSync(join(workspace, '.kite-code'));
    writeFileSync(projectPath, JSON.stringify({ mcpServers: { local: declaration } }));
  }
  let runtime!: ReturnType<typeof createRuntime>;
  let selection: McpSourceSelectionInput = { present: false, configurations: [] };
  let sourcePermission: 'allow' | 'deny' | 'ask' = 'allow';
  const sources = createMcpSourceConfiguration({
    ...(pooled && { observerSubjectId: 'user' }),
    profile,
    userRoot: profile.profilePath,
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
  const users = pooled
    ? sources.pluginAuthorization.connections.bindUserSources(
        createUserMcpManagement({
          profile,
          manager: sources.pluginAuthorization.connections.manager,
          runtime: () => runtime,
          credentialVault: vault,
          userConfigurationPath: join(profile.profilePath, 'config.json'),
          subjectId: 'user',
        }),
      )
    : undefined;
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
        if (users) {
          await sources.pluginAuthorization.connections.close();
          await users.close();
        }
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

export async function answer(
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
