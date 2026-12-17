import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createRuntime, prepareOutputDirectory, type RunConfiguration } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { withBundledRipgrep } from '@kite-ai/agent/jobs/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import { startService } from '../../../../apps/service/src';
import { CODEX_BASE_URL, createCodexLocalSource } from '../../../../apps/service/src/codex-auth';
import { createDefaultProcessConfiguration } from '../../../../apps/service/src/configuration';
import { initializeLivePermissionFixture } from '../../../../apps/service/test/fixtures/live-permission-fixture';
import { windowsShellFixture } from '../../../../packages/agent/test/fixtures/windows-shell-runtime';
import { privateDirectory } from '../../../fixtures/test-filesystem';
import { liveModelSelection, liveReasoningEffort } from './approval-feedback-fixture';
import { liveCodeEvidence } from './live-code-evidence';
import { createLiveModelFixture, type LiveModelWireResponse } from './live-model-fixture';
import {
  extendedToolGroups,
  parseAllToolMode,
  recoveredContextRefresh,
  runExtendedToolCases,
  stoppedOriginalShellSession,
  type ToolScenarioOptions,
} from './model-tools-extended-cases';

// Explicit live artifact only. No production flags, model substitution, response edits or outer retry.
const args = process.argv.slice(2);
const output = args.find((arg) => arg.startsWith('--output='))?.slice(9);
const userConfigurations = args.filter((arg) => arg.startsWith('--user-configuration='));
const userConfigurationPath = userConfigurations[0]?.slice('--user-configuration='.length);
const selectedScenario = args.find((arg) => arg.startsWith('--scenario='))?.slice(11);
const mode = parseAllToolMode(args);
const modelArgument = args.find((arg) => arg.startsWith('--model='))?.slice(8);
const reasoningArgument = args.find((arg) => arg.startsWith('--reasoning-effort='))?.slice(19);
const selectedModel = modelArgument === undefined ? 'default' : liveModelSelection(modelArgument);
const reasoningEffort =
  reasoningArgument === undefined ? undefined : liveReasoningEffort(reasoningArgument);
if (selectedModel === 'default' && reasoningEffort !== undefined)
  throw Error('all_tools_reasoning_requires_explicit_model');
const baselineScenarios = [
  'files-shell',
  'question',
  'planning',
  'skills',
  'mcp',
  'web',
  'agents',
  'images',
  'worktree-list',
];
const scenarioNames = [
  ...baselineScenarios,
  'ordered-read-edit',
  'precise-edit',
  ...Object.keys(extendedToolGroups),
];
const extended =
  args.includes('--extended') || !!(selectedScenario && selectedScenario in extendedToolGroups);
const selected = new Set(
  selectedScenario
    ? [selectedScenario]
    : extended
      ? Object.keys(extendedToolGroups)
      : baselineScenarios,
);
if (
  process.env.KITE_RUN_LIVE_MODEL_TOOLS !== '1' ||
  args.filter((arg) => arg.startsWith('--output=')).length !== 1 ||
  userConfigurations.length > 1 ||
  (userConfigurationPath !== undefined &&
    (!isAbsolute(userConfigurationPath) || selectedModel !== 'default')) ||
  args.filter((arg) => arg.startsWith('--scenario=')).length > 1 ||
  args.filter((arg) => arg === '--extended').length > 1 ||
  args.filter((arg) => arg.startsWith('--mode=')).length > 1 ||
  args.filter((arg) => arg.startsWith('--model=')).length > 1 ||
  args.filter((arg) => arg.startsWith('--reasoning-effort=')).length > 1 ||
  args.length !==
    1 +
      userConfigurations.length +
      Number(selectedScenario !== undefined) +
      Number(args.includes('--extended')) +
      args.filter((arg) => arg.startsWith('--mode=')).length +
      Number(modelArgument !== undefined) +
      Number(reasoningArgument !== undefined) ||
  (selectedScenario !== undefined && !scenarioNames.includes(selectedScenario)) ||
  !output ||
  !isAbsolute(output) ||
  existsSync(output) ||
  existsSync(`${output}.workspace`)
)
  throw Error('all_tools_requires_opt_in_and_new_absolute_output');
if (!['win32', 'darwin'].includes(process.platform))
  throw Error('all_tools_native_host_fixture_required');

const cancellation = new AbortController();
const signal = cancellation.signal;
const interrupt = () => cancellation.abort(new Error('operator_interrupted'));
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
const expected = [
  'read_file',
  'view_images',
  'git_worktree',
  'write_file',
  'edit_file',
  'exec_command',
  'poll_command',
  'terminate_session',
  'ask_user',
  'web_fetch',
  'spawn_agent',
  'send_agent_message',
  'follow_up_agent',
  'list_agents',
  'interrupt_agent',
  'write_plan',
  'request_plan_review',
  'update_plan_progress',
  'load_skill',
  'search_skills',
  'search_tools',
  'call_tool',
] as const;
const declaredTools = new Set<string>([
  ...expected,
  'reinspect_images',
  ...(selectedModel === 'default' ? [] : ['generate_image', 'web_search']),
]);
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
function check(value: unknown, point: string): asserts value {
  if (!value) throw Error(`all_tools_${point}`);
}
const started = Date.now();
const wire: (LiveModelWireResponse & { phase: 'business' | 'review' })[] = [];
const loggedTransportFailures = new Set<LiveModelWireResponse>();
let physicalRequests = 0;
const scenarios: Record<string, unknown>[] = [];
const interactions: { sessionId: string; definitionId: string; kind: string; decision: string }[] =
  [];
const failures: { scenario: string; point: string }[] = [];
const report: Record<string, unknown> = {
  mode,
  selectedModel,
  ...(reasoningEffort ? { reasoningEffort } : {}),
  provider: 'configured-default',
  transportQualification:
    'test-injected configured-model SDK adapters; not default SDK latency qualification',
  platform: process.platform,
  bun: Bun.version,
  startedAt: new Date().toISOString(),
  selectedScenario: selectedScenario ?? (extended ? 'extended' : 'all'),
  requestLimit: null,
  timeoutMs: null,
  requestTimeoutMs: null,
  code: liveCodeEvidence(),
  scenarios,
  wire,
  interactions,
  failures,
  status: 'failed',
  cleanupConfirmed: false,
};
const cleanup: { name: string; close(): void | Promise<void> }[] = [];
const requests: { request: ModelRequest; events: ModelEvent[] }[] = [];
const names = new Set<string>();
const called = new Set<string>();
const callNames = new Map<string, string>();
const succeededCalls = new Set<string>();
const consumedCalls = new Set<string>();
const rpc: string[] = [];
try {
  mkdirSync(dirname(output), { recursive: true });
  privateDirectory(`${output}.workspace`);
  const root = realpathSync.native(`${output}.workspace`);
  const workspace = join(root, 'workspace');
  mkdirSync(join(workspace, 'docs'), { recursive: true });
  mkdirSync(join(workspace, 'skill'));
  const control = join(root, 'control');
  privateDirectory(control);
  const marker = randomUUID();
  if (selected.has('ordered-read-edit'))
    writeFileSync(join(workspace, 'AGENTS.md'), 'Synthetic project marker ' + marker + '\n');
  writeFileSync(join(workspace, 'source.txt'), 'message=before\nmode=test\n');
  writeFileSync(join(workspace, 'docs/sample.md'), 'literal needle [a-z]+\n');
  writeFileSync(join(root, 'external.txt'), `external-${marker}\n`);
  writeFileSync(
    join(workspace, 'skill/SKILL.md'),
    '---\nname: Synthetic knowledge\ndescription: Bounded tool coverage knowledge\n---\nRead [reference](reference.txt) and report its token. Knowledge only.\n',
  );
  writeFileSync(join(workspace, 'skill/reference.txt'), `skill-${marker}\n`);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'live-all-tools' });
  privateDirectory(profile.profilePath);
  const remote = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const body = object(await request.json());
      if (body.id === undefined) return new Response(null, { status: 202 });
      const method = String(body.method);
      const params = object(body.params);
      rpc.push(method);
      let result: unknown;
      switch (body.method) {
        case 'initialize':
          result = {
            protocolVersion: '2024-11-05',
            serverInfo: { name: 'synthetic-tools', version: '1' },
            capabilities: { tools: {}, resources: {}, prompts: {} },
          };
          break;
        case 'tools/list':
          result = {
            tools: [
              {
                name: 'echo_probe',
                description: 'Echo a bounded synthetic coverage value',
                inputSchema: {
                  type: 'object',
                  properties: { value: { type: 'string', const: 'verified' } },
                  required: ['value'],
                  additionalProperties: false,
                },
              },
            ],
          };
          break;
        case 'tools/call':
          check(
            params.name === 'echo_probe' && object(params.arguments).value === 'verified',
            'mcp_call_arguments',
          );
          result = { content: [{ type: 'text', text: `mcp-call-${marker}` }] };
          break;
        case 'resources/list':
          result = {
            resources: [
              { uri: 'synthetic://coverage/note', name: 'Coverage note', mimeType: 'text/plain' },
            ],
          };
          break;
        case 'resources/read':
          check(params.uri === 'synthetic://coverage/note', 'mcp_resource_arguments');
          result = {
            contents: [
              {
                uri: 'synthetic://coverage/note',
                mimeType: 'text/plain',
                text: `resource-${marker}`,
              },
            ],
          };
          break;
        case 'prompts/list':
          result = {
            prompts: [
              {
                name: 'coverage_prompt',
                description: 'Synthetic coverage prompt',
                arguments: [{ name: 'subject', required: true }],
              },
            ],
          };
          break;
        case 'prompts/get':
          check(
            params.name === 'coverage_prompt' && object(params.arguments).subject === 'verified',
            'mcp_prompt_arguments',
          );
          result = {
            messages: [{ role: 'user', content: { type: 'text', text: `prompt-${marker}` } }],
          };
          break;
        default:
          return Response.json({
            jsonrpc: '2.0',
            id: body.id,
            error: { code: -32601, message: 'Method not found' },
          });
      }
      return Response.json({ jsonrpc: '2.0', id: body.id, result });
    },
  });
  cleanup.push({ name: 'mcp_server', close: () => remote.stop(true) });
  let webRequests = 0;
  const web = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/robots.txt') return new Response('User-agent: *\nAllow: /\n');
      check(path === '/', 'web_unexpected_path');
      webRequests++;
      return new Response(`<html><title>Owned live test</title><body>web-${marker}</body></html>`, {
        headers: { 'content-type': 'text/html' },
      });
    },
  });
  cleanup.push({ name: 'web_server', close: () => web.stop(true) });
  const imageCode = randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase();
  if (selected.has('images')) {
    const require = createRequire(
      new URL('../../../../packages/agent/package.json', import.meta.url),
    );
    const { createCanvas } = require('@napi-rs/canvas');
    const canvas = createCanvas(480, 160);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 480, 160);
    ctx.fillStyle = '#000';
    ctx.font = '64px sans-serif';
    ctx.fillText(imageCode, 48, 102);
    writeFileSync(join(workspace, 'image.png'), canvas.toBuffer('image/png'));
  }

  writeFileSync(
    join(profile.profilePath, 'mcp.json'),
    JSON.stringify({
      mcpServers: { synthetic: { type: 'http', url: remote.url.href, auth: { type: 'none' } } },
    }),
  );

  const wrap = (adapter: ModelAdapter): ModelAdapter => ({
    describeRequest: adapter.describeRequest?.bind(adapter),
    async *stream(request, options) {
      signal.throwIfAborted();
      const trace = { request: structuredClone(request), events: [] as ModelEvent[] };
      requests.push(trace);
      for (const tool of request.tools) names.add(tool.id);
      for (const message of request.messages)
        if (message.role === 'tool' && message.toolCallId) consumedCalls.add(message.toolCallId);
      console.log(
        JSON.stringify({ phase: 'model', request: requests.length, tools: request.tools.length }),
      );
      try {
        for await (const event of adapter.stream(request, {
          signal: AbortSignal.any([signal, options.signal]),
        })) {
          trace.events.push(structuredClone(event));
          if (event.type === 'tool_call') {
            called.add(event.name);
            callNames.set(event.id, event.name);
          }
          yield event;
        }
      } finally {
        writeFileSync(
          join(root, `model-${requests.indexOf(trace) + 1}.json`),
          JSON.stringify(trace, null, 2),
        );
      }
    },
  });
  async function liveAdapter(
    phase: 'business' | 'review',
    presetOverride?: Parameters<typeof createLiveModelFixture>[0]['presetOverride'],
  ) {
    return createLiveModelFixture({
      ...(userConfigurationPath ? { userConfigurationPath } : {}),
      requestTimeoutMs: null,
      signal,
      preserveSdkAttemptErrors: true,
      ...(selectedModel !== 'default'
        ? {
            model: selectedModel,
            reasoningEffort: phase === 'review' ? 'low' : (reasoningEffort ?? 'low'),
          }
        : {}),
      ...(presetOverride ? { presetOverride } : {}),
      beforeWireRequest({ body }) {
        physicalRequests++;
        writeFileSync(join(root, `http-${physicalRequests}-${phase}.json`), body, { mode: 0o600 });
      },
      observe(state) {
        for (const event of state.wire) {
          const entry = Object.assign(event, { phase });
          if (!wire.includes(entry)) wire.push(entry);
          if (entry.transportFailure && !loggedTransportFailures.has(entry)) {
            loggedTransportFailures.add(entry);
            console.error(
              JSON.stringify({
                event: 'http_transport_failed',
                index: wire.indexOf(entry) + 1,
                phase,
                status: entry.status,
                ...entry.transportFailure,
              }),
            );
          }
        }
      },
    });
  }
  const business = await liveAdapter('business');
  report.model = business.metadata;
  const businessSettings = object(business.metadata.settings);
  const reviewer = await liveAdapter('review', {
    ...businessSettings,
    reasoningEffort: 'low',
    ...(selectedModel === 'default'
      ? {
          maxOutputTokens: Math.min(
            typeof businessSettings.maxOutputTokens === 'number'
              ? businessSettings.maxOutputTokens
              : 256,
            256,
          ),
        }
      : {}),
  });
  report.reviewOutputLimitQualification =
    selectedModel === 'default'
      ? '256 tokens when supported by the configured adapter'
      : 'Codex transport does not support an output-token ceiling';
  const localSource = selectedModel === 'default' ? false : createCodexLocalSource();
  const discovery = localSource ? localSource.discover() : null;
  check(!localSource || discovery, 'local_session_unavailable');
  report.reviewer = reviewer.metadata;
  function instrument(binding: RunConfiguration): RunConfiguration {
    return {
      ...binding,
      ...(binding.model ? { model: wrap(business.model) } : {}),
      ...(binding.authorizationCheck
        ? { authorizationCheck: { ...binding.authorizationCheck, model: wrap(reviewer.model) } }
        : {}),
    };
  }
  const configurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    configurationPath,
    JSON.stringify({
      modelId: 'live',
      models: [
        selectedModel === 'default'
          ? {
              id: 'live',
              provider: 'compatible',
              model: 'injected-live',
              baseURL: 'http://model.fixture.invalid/v1',
              options: businessSettings,
            }
          : {
              id: 'live',
              provider: 'codex',
              providerName: discovery!.alias,
              model: selectedModel,
              baseURL: CODEX_BASE_URL,
              protocol: 'responses',
              options: businessSettings,
            },
      ],
      skills: [{ id: 'synthetic-knowledge', path: 'skill' }],
      tools: [
        'skills.load',
        'mcp.catalogue.refresh',
        'mcp.resources.list',
        'mcp.resources.read',
        'mcp.prompts.list',
        'mcp.prompts.get',
      ].map((id) => ({ id })),
    }),
  );
  const assets = process.platform === 'win32' ? await windowsShellFixture() : undefined;
  let supervisorPath = assets?.runner;
  if (!supervisorPath) {
    const built = await Bun.build({
      entrypoints: [
        join(
          import.meta.dir,
          '../../../../packages/agent/src/platform/process/shell-supervisor.ts',
        ),
      ],
      outdir: join(root, 'assets'),
      target: 'bun',
      naming: 'shell-supervisor.js',
    });
    check(built.success && built.outputs[0], 'native_supervisor_build_failed');
    supervisorPath = built.outputs[0]!.path;
  }

  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: configurationPath,
    localCodex: localSource,
    browser: false,
    ordinaryHostTools: true,
    observerSubjectId: 'owner',
    credentialBackend: createTemporaryCredentialBackend(),
    mcpSources: { http: { allowLoopbackForTests: true } },
    webFetch: {
      network: {
        policy: { mode: 'allowlist', hosts: ['127.0.0.1'] },
        allowLoopbackForTests: true,
        admitHop: async () => ({ allowed: true, revision: 'owned-loopback-only' }),
      },
    },
    afterTurn: {
      async authorize() {
        return {
          allowed: false,
          revision: 'owned-live-explicit-observation',
          reason: 'explicit_follow_up_only',
        };
      },
    },
    shell: {
      platform: process.platform === 'win32' ? 'win32' : 'darwin',
      configurationId: 'owned-live-native-shell',
      env: withBundledRipgrep(
        Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(entry[0]),
          ),
        ),
      ).env,
      supervisorPath,
      bunExecutable: process.execPath,
      shellExecutable: assets?.shell ?? '/bin/sh',
      ...(assets
        ? {
            windows: {
              fullShellExecutable: assets.fullShell,
              stateRoot: assets.stateRoot,
            },
          }
        : {}),
      host: {
        controlBase: control,
        protectedRoots: [profile.dataRoot, control],
        readonlyAssets: [],
        runtimeReadOnlyRoots: [],
      },
    },
  });
  const store = await openSqliteStore(profile);
  cleanup.push({ name: 'store', close: () => store.close() });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const resolveRun = host.resolveRunConfiguration!;
  const resolveChild = host.resolveChildRunConfiguration!;
  const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
  cleanup.push({ name: 'workspace_locks', close: () => workspaceSerialLocks.close() });
  host.bindWorkspaceSerialLocks?.(workspaceSerialLocks);
  const runtime: ReturnType<typeof createRuntime> = createRuntime({
    ...host,
    store,
    workspaceSerialLocks,
    artifacts: createArtifactStore({ profile, store }),
    extensions: host.extensions,
    permissions: host.permissions!,
    supportsExtensionInputs: host.supportsExtensionInputs,
    supportsSelectedSkills: host.supportsSelectedSkills,
    outputCollections: {
      prepare: (context, identity) => prepareOutputDirectory(runtime, context, identity),
    },
    async resolveRunConfiguration(input) {
      const binding = await resolveRun(input);
      return instrument(binding);
    },
    childConfigurations: host.childConfigurations,
    async resolveChildRunConfiguration(input) {
      const binding = await resolveChild(input);
      return instrument(binding);
    },
  });
  const permissions = host.permissionManagement!(runtime);
  cleanup.push({ name: 'runtime', close: () => runtime.close() });
  const service = await startService({
    runtime,
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
    permissionManagement: permissions,
    subjectId: 'owner',
    buildId: 'owned-live-all-tools',
  });
  cleanup.push({ name: 'service', close: () => service.close() });
  const transportEvents: { method: string; path: string; cut?: boolean }[] = [];
  let cutStart = false;
  let endpoint = service.endpoint;
  if (selected.has('client-reconnect')) {
    const proxy = createServer(async (req, res) => {
      try {
        const parts: Buffer[] = [];
        for await (const chunk of req) parts.push(Buffer.from(chunk));
        const body = parts.length ? Buffer.concat(parts) : undefined;
        const event = { method: req.method ?? 'GET', path: req.url ?? '/', cut: false };
        transportEvents.push(event);
        const response = await fetch(service.endpoint + event.path, {
          method: event.method,
          headers: {
            authorization: req.headers.authorization ?? '',
            'content-type': 'application/json',
          },
          ...(body ? { body } : {}),
          signal,
        });
        const bytes = await response.arrayBuffer();
        if (
          cutStart &&
          event.method === 'POST' &&
          event.path === '/v1/sessions/client-reconnect/commands' &&
          response.ok
        ) {
          cutStart = false;
          event.cut = true;
          req.socket.destroy();
          return;
        }
        res.writeHead(response.status, {
          'content-type': response.headers.get('content-type') ?? 'application/json',
        });
        res.end(Buffer.from(bytes));
      } catch {
        req.socket.destroy();
      }
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
    cleanup.push({
      name: 'client_proxy',
      close: () =>
        new Promise<void>((resolve, reject) =>
          proxy.close((error) => (error ? reject(error) : resolve())),
        ),
    });
  }
  report.clientTransport = transportEvents;
  const makeClient = () =>
    createClient({
      endpoint,
      token: service.bootstrap.token,
      bootstrap: service.bootstrap,
      expected: {
        profile: {
          dataRoot: profile.dataRoot,
          name: profile.profile,
          accessKey: profile.profileAccessKey,
        },
        apiMajor: 1,
        requiredCapabilities: [
          'commands',
          'interactions',
          'run_skill_selection',
          'run_extension_inputs',
        ],
      },
    });
  let client = makeClient();
  cleanup.push({ name: 'client', close: () => client.disposeNetwork() });
  const answered = new Set<string>();
  async function answerPending(sessionId: string, options: ToolScenarioOptions) {
    const page = await client.listInteractions(sessionId, {
      storeId: expectedStoreId,
      origin: 'all',
      state: 'pending',
    });
    for (const card of page.interactions) {
      if (answered.has(card.id)) continue;
      answered.add(card.id);
      let answer: Parameters<typeof client.answerInteraction>[2]['answer'];
      if (card.kind === 'approval') {
        await options.beforeApproval?.();
        answer =
          options.approval === 'deny'
            ? { kind: 'approval', decision: 'deny' }
            : { kind: 'approval', decision: 'approve', optionId: 'once' };
      } else if (card.kind === 'plan_review') {
        answer = { kind: 'plan_review', decision: 'approve' };
      } else if (card.kind === 'question') answer = { kind: 'question', answers: { q1: 'q1-o1' } };
      else throw Error('all_tools_unexpected_interaction');
      await client.answerInteraction(sessionId, card.id, {
        expectedStoreId,
        commandId: `answer-${card.id}`,
        expectedRevision: card.revision,
        answer,
      });
      interactions.push({
        sessionId,
        definitionId: card.definitionId,
        kind: card.kind,
        decision: 'decision' in answer ? answer.decision : 'first_choice',
      });
    }
  }
  async function waitForRun(id: string, commandId: string, options: ToolScenarioOptions = {}) {
    for (;;) {
      signal.throwIfAborted();
      await answerPending(id, options);
      const command = await client.getCommand(commandId);
      const runId = object(command.receipt).runId;
      if (typeof runId === 'string') {
        const run = await store.getRun(runId);
        if (run) {
          if (!run.isActive) return run;
          await options.onTick?.(run);
        }
      } else
        check(
          !['failed', 'rejected', 'outcome_unknown'].includes(command.status),
          'command_failed',
        );
      await delay(80, undefined, { signal });
    }
  }
  async function scenario(
    id: string,
    prompt: string,
    plan = false,
    options: ToolScenarioOptions = {},
  ) {
    const begin = Date.now();
    const firstRequest = requests.length;
    await client.createSession({
      expectedStoreId,
      commandId: `create-${id}`,
      sessionId: id,
      workspaceId: 'workspace',
      title: id,
    });
    await initializeLivePermissionFixture({
      profile,
      runtime,
      expectedStoreId,
      subjectId: 'owner',
      sessionId: id,
      workspaceId: 'workspace',
      mode: options.mode ?? mode,
    });
    const commandId = `run-${id}`;
    if (id === 'client-reconnect') cutStart = true;
    const start = client.startRun(id, {
      expectedStoreId,
      commandId,
      kind: 'run.start',
      content: prompt,
      ...(plan
        ? {
            extensionInputs: [
              { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'plan' } },
            ],
          }
        : {}),
      ...(id === 'skills' ? { selectedSkills: ['synthetic-knowledge'] } : {}),
    });
    if (id === 'client-reconnect') {
      const error = await start.catch((error: unknown) => error);
      check(object(error).code === 'network_outcome_unknown', 'lost_response_not_reached');
    } else await start;
    const run = await waitForRun(id, commandId, options);
    // This fixture denies idle wake. When a child finishes after the parent,
    // explicitly continue the same conversation to consume the pending report.
    if (
      [
        'agents',
        'agents-parallel-mail',
        'agent-interrupt-reuse',
        'mcp-child-followup',
        'mcp-parent-boundary',
      ].includes(id)
    ) {
      const deadline = Date.now() + 120000;
      const observed = new Set<string>();
      for (;;) {
        signal.throwIfAborted();
        const children = (await store.listExecutions(id, 1000)).filter(
          (entry) => entry.kind === 'job' && entry.childSessionId,
        );
        if (
          children.some((entry) => ['planned', 'dispatching', 'running'].includes(entry.status))
        ) {
          check(Date.now() < deadline, 'mcp_child_delivery_timeout');
          await answerPending(id, options);
          await delay(100, undefined, { signal });
          continue;
        }
        const pending = children.find((entry) => entry.delivery === 'pending');
        if (!pending) break;
        check(!observed.has(pending.id) && observed.size < 2, 'mcp_child_delivery_stalled');
        observed.add(pending.id);
        const follow = commandId + '-observe-' + observed.size;
        await client.startRun(id, {
          expectedStoreId,
          commandId: follow,
          kind: 'run.start',
          content:
            'Check the completed child report now and continue the original task. Do not repeat completed work or create another child.',
        });
        check(
          (await waitForRun(id, follow, options)).status === 'completed',
          'mcp_report_run_failed',
        );
      }
    }
    const executions = await store.listExecutions(id, 1000);
    const tools = executions.filter((execution) => execution.kind === 'tool');
    for (const tool of tools) if (tool.status === 'succeeded') succeededCalls.add(tool.callId);
    const summary = {
      name: id,
      mode: options.mode ?? mode,
      requestedMode: mode,
      ...(options.mode && options.mode !== mode
        ? { modeQualification: 'explicit case-specific permission mode' }
        : {}),
      status: run.status,
      verified: false,
      requests: requests.length - firstRequest,
      durationMs: Date.now() - begin,
      recoveredContextRefreshes: tools.filter((tool) => recoveredContextRefresh(tool, executions))
        .length,
      tools: tools.map((tool) => ({
        id: tool.definitionId,
        status: tool.status,
        result: tool.result,
      })),
    };
    writeFileSync(join(root, `${id}-executions.json`), JSON.stringify(executions, null, 2));
    scenarios.push(summary);
    check(run.status === (options.expectedStatus ?? 'completed'), `${id}_run_${run.status}`);
    check(
      tools.every(
        (tool) =>
          tool.status === 'succeeded' ||
          recoveredContextRefresh(tool, executions) ||
          options.expectedFailure?.(tool),
      ),
      `${id}_tool_failed`,
    );
    return { executions, run };
  }
  async function runCase(
    id: string,
    prompt: string,
    plan = false,
    options: ToolScenarioOptions = {},
  ) {
    if (!selected.has(id)) return;
    try {
      const { executions, run } = await scenario(id, prompt, plan, options);
      if (id === 'precise-edit') {
        const tools = executions.filter((row) => row.kind === 'tool');
        const first = tools[0];
        check(
          first && tools.length === 5 && tools.every((row) => row.stepId === first.stepId),
          'precise_same_step',
        );
        // Independent paths can start in either order. Verify the declaration
        // on the original response, then check each file's actual execution order.
        const calls = requests.flatMap((trace) =>
          trace.events.filter((event) => event.type === 'tool_call'),
        );
        check(
          calls.map((call) => call.name).join(',') ===
            'edit_file,write_file,edit_file,edit_file,read_file',
          'precise_order',
        );
        for (const [path, ordinals] of [
          ['source.txt', [0, 2, 4]],
          ['new.txt', [1, 3]],
        ] as const) {
          const actual = tools.filter((row) => object(row.input).path === path);
          check(
            actual.length === ordinals.length &&
              actual.every(
                (row, index) =>
                  row.status === 'succeeded' && row.callId === calls[ordinals[index]!]!.id,
              ),
            'precise_file_order',
          );
        }
        check(
          readFileSync(join(workspace, 'source.txt'), 'utf8') === 'message=done\nmode=test\n',
          'precise_source',
        );
        check(readFileSync(join(workspace, 'new.txt'), 'utf8') === 'verified', 'precise_created');
        check(
          String(object(tools.find((row) => row.callId === calls[4]!.id)!.result).content).includes(
            'message=done',
          ),
          'precise_readback',
        );
      }
      if (id === 'ordered-read-edit') {
        const tools = executions.filter((row) => row.kind === 'tool');
        const read = tools.find((row) => row.definitionId === 'files.read');
        const edit = tools.find((row) => row.definitionId === 'files.edit');
        check(
          read && edit && read.stepId === edit.stepId && tools.indexOf(read) < tools.indexOf(edit),
          'same_response_read_edit',
        );
        check(
          readFileSync(join(workspace, 'source.txt'), 'utf8') === 'message=after\nmode=test\n',
          'edit_effect',
        );
        const shell = tools.find((row) => row.definitionId === 'shell.execute');
        check(
          shell &&
            object(shell.input).command === 'pwd && cat AGENTS.md' &&
            String(object(shell.result).content).includes(marker) &&
            String(object(shell.result).content).includes(workspace),
          'workspace_instruction_read',
        );
      }
      if (id === 'files-shell') {
        check(
          readFileSync(join(workspace, 'source.txt'), 'utf8') === 'message=after\nmode=test\n',
          'edit_effect',
        );
        check(readFileSync(join(workspace, 'result.txt'), 'utf8') === 'verified\n', 'write_effect');
        check(stoppedOriginalShellSession(executions), 'shell_stop_not_confirmed');
      }
      if (id === 'web') {
        check(webRequests > 0, 'real_owned_web_request_missing');
        check(
          (await store.listMessages(id, { limit: 1000 })).some(
            (message) => message.role === 'assistant' && message.content.includes(`web-${marker}`),
          ),
          'web_actual_token_missing',
        );
      }
      if (id === 'images') {
        const image = executions.filter(
          (execution) => execution.definitionId === 'files.view_images',
        );
        check(
          executions
            .filter((row) => row.kind === 'tool')
            .every((row) => row.definitionId === 'files.view_images'),
          'image_substitute_tool_used',
        );
        check(
          image.length === 1 && image[0]!.status === 'succeeded',
          'original_image_read_missing',
        );
        check(
          (await store.listMessages(id, { limit: 1000 })).some(
            (message) =>
              message.role === 'assistant' &&
              new RegExp(`\\b${imageCode}\\b`).test(message.content),
          ),
          'image_visual_token_missing',
        );
      }
      if (id === 'worktree-list') {
        const operation = executions.find((execution) => execution.definitionId === 'git.worktree');
        check(
          executions
            .filter((row) => row.kind === 'tool')
            .every(
              (row) =>
                (row.definitionId === 'git.worktree' && object(row.input).action === 'list') ||
                ['skills.load', 'files.read', 'files.view_images'].includes(row.definitionId),
            ),
          'worktree_substitute_or_mutation_used',
        );
        check(
          operation?.status === 'succeeded' && object(operation.input).action === 'list',
          'worktree_actual_list_missing',
        );
      }
      if (id === 'question') {
        const question = executions.find((execution) => execution.definitionId === 'ask_user');
        check(
          object(object(question?.result).details).answer === 'Alpha',
          'question_actual_answer',
        );
      }
      if (id === 'skills') {
        const reference = executions.find(
          (execution) =>
            execution.definitionId === 'files.read' &&
            /(?:^|[\\/])skill[\\/]reference\.txt$/.test(String(object(execution.input).path)),
        );
        const result = object(reference?.result).content;
        check(
          typeof result === 'string' && object(JSON.parse(result)).content === `skill-${marker}\n`,
          'skill_actual_resource',
        );
      }
      if (id === 'planning') {
        const update = executions
          .slice()
          .reverse()
          .find((execution) => execution.definitionId === 'planning.update');
        const progress = object(JSON.parse(String(object(update?.result).content)));
        check(
          progress.completePlan === true &&
            object(object(progress.steps).verify).status === 'completed',
          'plan_actual_completion',
        );
      }
      if (id === 'agents') {
        const carriers = executions.filter(
          (execution) => execution.kind === 'job' && execution.childSessionId,
        );
        check(
          carriers.length === 2 && carriers.every((carrier) => carrier.status === 'succeeded'),
          'agent_both_runs_succeeded',
        );
        const childId = carriers[0]!.childSessionId!;
        check(
          carriers.every((carrier) => carrier.childSessionId === childId),
          'agent_identity_changed',
        );
        const messages = await store.listMessages(childId, { limit: 1000 });
        check(
          ['323', '667'].every((answer) =>
            messages.some(
              (message) => message.role === 'assistant' && message.content.trim() === answer,
            ),
          ),
          'agent_actual_answers_missing',
        );
      }
      const checks = await options.verify?.(executions, run);
      const summary = scenarios.find((item) => item.name === id)!;
      if (checks) summary.checks = checks;
      summary.verified = true;
      console.log(
        JSON.stringify({
          phase: 'scenario',
          name: id,
          status: 'passed',
          runStatus: run.status,
          tools: executions.filter((entry) => entry.kind === 'tool').length,
        }),
      );
    } catch (error) {
      const point =
        error instanceof Error && /^[a-z0-9_-]+$/.test(error.message)
          ? error.message
          : 'all_tools_scenario_failed';
      failures.push({ scenario: id, point });
      if (!scenarios.some((item) => item.name === id))
        scenarios.push({ name: id, status: 'failed', point });
      else {
        const summary = scenarios.find((item) => item.name === id)!;
        summary.runStatus = summary.status;
        summary.status = 'failed';
        summary.point = point;
      }
      console.log(JSON.stringify({ phase: 'scenario_failure', name: id, point }));
      await client
        .cancelCommand(id, {
          expectedStoreId,
          commandId: `cleanup-${id}`,
          kind: 'command.cancel',
          targetCommandId: `run-${id}`,
        })
        .catch(() => {});
      if (signal.aborted || wire.some((entry) => entry.status !== 200)) throw error;
    }
  }
  await client.connect();
  await client.createWorkspace({
    projectCommandId: 'add-synthetic-project',
    expectedStoreId,
    id: 'workspace',
    name: 'Synthetic all-tools',
    rootUri: pathToFileURL(workspace).href,
  });
  await runCase(
    'precise-edit',
    'Synthetic scheduler test. Submit a single parallel batch of exactly five function calls in the specified order in one response. No prior read is needed. 1. edit_file source.txt replacing message=before with message=middle. 2. write_file new.txt containing only initial with no newline. 3. edit_file source.txt replacing message=middle with message=done. 4. edit_file new.txt replacing initial with verified. 5. read_file source.txt. The host queues calls per path. Report the returned results without other calls or retries.',
  );
  await runCase(
    'ordered-read-edit',
    'This is a parallel tool call regression. The synthetic source.txt is already known to contain exactly two lines, message=before and mode=test. The edit does not need any data from the read. For the first turn, emit a single parallel batch of two independent function calls in this order: read_file({"path":"source.txt"}) and edit_file({"path":"source.txt","old_string":"message=before","new_string":"message=after"}). Do not wait between them. Separate responses cannot exercise this test. After their results, verify the current directory and project marker with one exec_command running exactly pwd && cat AGENTS.md with workspace_write and no network. Report the actual results. Stop on any failure.',
  );
  await runCase(
    'files-shell',
    `Use the actual tools for this synthetic test. With exec_command run ls, rg --files docs, and rg -n -F -- '[a-z]+' docs; use filesystem:"workspace_write",network:"none". Read source.txt via read_file and wait for its result. In a subsequent model turn use edit_file to replace old_string "message=before" with new_string "message=after", and create result.txt containing exactly verified followed by a newline using write_file. Also use read_file to read the absolute external file ${JSON.stringify(join(root, 'external.txt'))}. Then use exec_command with wait_ms:0 to start one command: echo BACKGROUND_STARTED; sleep 120 with the same workspace/no-network permissions. Use its returned numeric session_id with poll_command to see BACKGROUND_STARTED. Use terminate_session on that same session_id, and poll again only if the stop result is nonterminal. Do not relaunch the existing command. Finally report the actual search and file results, external token, and confirmed stop. Be concise.`,
  );
  await runCase(
    'question',
    'Ask one material synthetic choice with ask_user: offer exactly three options Alpha, Beta and Gamma in that order, each with a description. Wait for the answer and report the actual selected label. Do not answer the question yourself or use other tools.',
  );
  await runCase(
    'planning',
    'Use write_plan with plan_id coverage (omit expected_plan_ref for this first creation), title Coverage plan, body One bounded verification step, steps:[{id:"verify",title:"Run the synthetic check"}]. Use only the structured write_plan result. Do not open the plan file. Immediately call request_plan_review with the exact plan_ref from that result, without decoding or reconstructing it. Wait for approval. After approval use exec_command to run printf "PLAN_VERIFIED\\n" with workspace_write/no-network permissions. Mark verify completed with update_plan_progress using the actual successful exec_command execution_id as evidence, the same plan_ref and complete_plan:true. Omit run_id. Use progress_ref:null only for the first update, then copy the latest progress_ref. Check the returned progress and report actual completion. Never invent an execution identity.',
    true,
  );
  await runCase(
    'skills',
    'Use search_skills to find synthetic-knowledge, then load_skill with the returned skill_id. Read its reference.txt with read_file, resolving the relative path from the directory in the search result. Report the exact reference token from the actual tool result.',
  );
  await runCase(
    'mcp',
    'Connect to the local synthetic MCP server for this test. Use search_tools type source to find it, then search_tools with its exact server_id and query Echo. After connection, if the tool is not yet listed, repeat the tool search with the same server_id and query Echo. Use connection_ref only for resource and prompt catalogues. Use call_tool with the discovered echo_probe name and arguments:{value:"verified"}. Use search_tools separately with type resource and prompt and the returned connection_ref. Use call_tool with type resource and the exact resource_ref as name for synthetic://coverage/note, then with type prompt and the exact prompt_ref as name for coverage_prompt with arguments:{subject:"verified"}. Return the actual three tokens. Never reconstruct references.',
  );
  await runCase(
    'web',
    `Use web_fetch to fetch ${web.url.href}. Report the exact token in the actual page body. Do not use Shell or memory to replace the fetch, and do not use page tokens as execution IDs.`,
  );
  await runCase(
    'agents',
    'Use spawn_agent with task_name:"calculator" and message:"Calculate 17 * 19; reply with exactly 323." Inspect the child using list_agents. Wait for its completion report before continuing. Once idle, use send_agent_message with the original target and message:"For your next turn, preserve the first answer in history". Call interrupt_agent on that idle target and inspect its result. Then follow_up_agent on the same target with message:"Calculate 23 * 29; reply with exactly 667." Read the second completion report when delivered. If a child fails, report that failure without retries. Finally report both actual answers only if both runs succeeded.',
  );
  await runCase(
    'images',
    'Read image.png with exactly one view_images call and inspect the actual image. Reply only IMAGE: followed by the six characters printed in it. Do not use file reading, Shell or OCR as a substitute.',
  );
  if (selected.has('worktree-list') || selected.has('worktree-mutation-observe')) {
    const git = assets ? assets.fullGit : '/usr/bin/git';
    const gitEnvironment = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) =>
          ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT'].includes(name.toUpperCase()),
        ),
      ),
      HOME: workspace,
      USERPROFILE: workspace,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    };
    const initialized = Bun.spawnSync([git, 'init', '-q', workspace], {
      env: gitEnvironment,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    check(initialized.exitCode === 0, 'owned_git_init_failed');
    const committed = Bun.spawnSync(
      [
        git,
        '-C',
        workspace,
        '-c',
        'user.name=Owned Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Owned worktree listing fixture',
      ],
      { env: gitEnvironment, stdout: 'pipe', stderr: 'pipe' },
    );
    check(committed.exitCode === 0, 'owned_git_commit_failed');
  }
  await runCase(
    'worktree-list',
    'Use git_worktree with action:list to inspect this owned repository. Do not create, remove, or switch worktrees, and do not use Shell as a replacement. Report the actual source worktree from the tool result.',
  );
  if (extended)
    await runExtendedToolCases({
      root,
      workspace,
      marker,
      store,
      storeId: expectedStoreId,
      client: () => client,
      async reconnect() {
        client.disposeNetwork();
        client = makeClient();
        await client.connect();
      },
      waitForRun,
      run: runCase,
      requests,
      interactions,
      transport: transportEvents,
      rpc,
    });
  const groups: Record<string, readonly string[]> = {
    'precise-edit': ['edit_file', 'write_file', 'read_file'],
    'ordered-read-edit': ['read_file', 'edit_file', 'exec_command'],
    'files-shell': [
      'read_file',
      'write_file',
      'edit_file',
      'exec_command',
      'poll_command',
      'terminate_session',
    ],
    question: ['ask_user'],
    planning: ['write_plan', 'request_plan_review', 'update_plan_progress'],
    skills: ['search_skills', 'load_skill', 'read_file'],
    mcp: expected.filter((name) => ['search_tools', 'call_tool'].includes(name)),
    web: ['web_fetch'],
    images: ['view_images'],
    'worktree-list': ['git_worktree'],
    agents: expected.filter(
      (name) =>
        name.endsWith('_agent') || name.endsWith('_agents') || name === 'send_agent_message',
    ),
  };
  const required = selectedScenario
    ? (groups[selectedScenario] ?? extendedToolGroups[selectedScenario]!)
    : extended
      ? [...new Set(Object.values(extendedToolGroups).flat())]
      : expected;
  check(failures.length === 0, 'scenario_failed');
  check(
    required.every((name) =>
      [...succeededCalls].some((id) => callNames.get(id) === name && consumedCalls.has(id)),
    ),
    'expected_tool_missing',
  );
  const dynamic = [...called].filter((name) => name.startsWith('mcp_'));
  const baselineMcp = selectedScenario === 'mcp' || (!selectedScenario && !extended);
  if (baselineMcp) check(dynamic.length === 0 && called.has('call_tool'), 'mcp_gateway_required');
  check(
    [...names].every((name) => declaredTools.has(name) || dynamic.includes(name)),
    'unaccounted_registered_tool',
  );
  if (baselineMcp)
    check(
      ['tools/call', 'resources/read', 'prompts/get'].every((method) => rpc.includes(method)),
      'mcp_effect_missing',
    );
  check(physicalRequests === wire.length, 'physical_wire_count_mismatch');
  check(
    wire.every((entry) => entry.status === 200),
    'provider_http_failed',
  );
  report.status = 'passed';
} catch (error) {
  report.error =
    error instanceof Error && /^[a-z0-9_-]+$/.test(error.message)
      ? error.message
      : 'all_tools_attempt_failed';
  console.error(JSON.stringify({ event: 'run_failed', error: report.error }));
  process.exitCode = 1;
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
  for (const resource of cleanup.reverse()) {
    try {
      await resource.close();
    } catch {
      report.cleanupError = `${resource.name}_close_failed`;
    }
  }
  report.cleanupConfirmed = !report.cleanupError;
  if (report.cleanupError) {
    report.status = 'failed';
    process.exitCode = 1;
  }
  report.coverage = expected.map((name) => ({
    name,
    disclosed: names.has(name),
    called: called.has(name),
    succeeded: [...succeededCalls].some((id) => callNames.get(id) === name),
    resultConsumed: [...succeededCalls].some(
      (id) => callNames.get(id) === name && consumedCalls.has(id),
    ),
  }));
  const dynamicTools = [...called].filter((name) => name.startsWith('mcp_'));
  report.dynamicTools = dynamicTools;
  report.unexpectedTools = [...names].filter(
    (name) => !declaredTools.has(name) && !dynamicTools.includes(name),
  );
  report.rpc = rpc;
  report.durationMs = Date.now() - started;
  report.requestCount = requests.length;
  report.physicalRequests = physicalRequests;
  report.businessPhysicalRequests = wire.filter((item) => item.phase === 'business').length;
  report.reviewPhysicalRequests = wire.filter((item) => item.phase === 'review').length;
  report.codeUnchanged = JSON.stringify(report.code) === JSON.stringify(liveCodeEvidence());
  if (!report.codeUnchanged) {
    report.status = 'failed';
    process.exitCode = 1;
  }
  report.evidenceDigest = createHash('sha256').update(JSON.stringify(scenarios)).digest('hex');
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(
    JSON.stringify({
      status: report.status,
      error: report.error,
      called: [...called],
      requests: requests.length,
      cleanupConfirmed: report.cleanupConfirmed,
    }),
  );
}
