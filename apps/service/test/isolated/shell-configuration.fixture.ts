import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createWorkingInputFiles } from '@kite-ai/agent/files';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { launchIdentity } from '../../../../packages/agent/src/jobs/launch-identity';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { historicalShellTool } from '../../../../tests/fixtures/historical-shell-tool';
import { fixtureScopeOption } from '../../../../tests/fixtures/permission-grant';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { persistentWorktreeDirectory } from '../../../../tests/fixtures/worktree-filesystem';
import { createCodexLocalSource } from '../../src/codex-auth';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { localModelConfiguration } from '../fixtures/user-configuration-fixture';

export const nativeTest = process.platform === 'darwin' ? test : test.skip;
export const nativeFileTest = ['darwin', 'win32'].includes(process.platform) ? test : test.skip;
export async function until<T>(read: () => Promise<T | undefined>) {
  const end = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('shell_configuration_deadline');
    await Bun.sleep(5);
  }
}
export function permissionSnapshot(raw: unknown): unknown {
  const value = raw as { namespace: string; data: Record<string, unknown> };
  if (value.namespace === 'builtin.business.permissions') {
    expect(Object.keys(value.data).sort()).toEqual(['current', 'gate']);
    expect(value.data.gate === null || typeof value.data.gate === 'object').toBe(true);
    return permissionSnapshot(value.data.current);
  }
  if (value.namespace === 'agent.permission-intersection')
    return {
      ...value,
      data: {
        ...value.data,
        policies: (value.data.policies as { snapshot: unknown }[]).map((policy) => ({
          ...policy,
          snapshot: permissionSnapshot(policy.snapshot),
        })),
      },
    };
  return value;
}

export type RequestedScope = {
  filesystem: 'workspace_write' | 'full_access';
  network: 'none' | 'internet';
};
export type ShellStep =
  | string
  | { cmd: string }
  | ((results: { role: string; content: string }[]) => {
      name: string;
      input: { path: string } | { cmd: string; workdir: string };
    });
function endpoint(
  command: string,
  stop: boolean | 'after-ready' = false,
  background = false,
  child = false,
  review?:
    | 'approve_once'
    | 'reject'
    | 'ask_user'
    | ((messages: readonly { role: string; content: string }[]) => Promise<string>),
  childPreset?: 'explore',
  reviewDelayMs = 0,
  childCount = 1,
  computer = false,
  sequence?: ShellStep[],
) {
  let reply: string | (() => string) = 'supervised Shell facts';
  const finalReply = () => (typeof reply === 'function' ? reply() : reply);
  let reportReply: string | undefined;
  let childReply: string | undefined;
  let taskBoundary: string | undefined;
  let actualCommand = command;
  const childTask = childPreset
    ? 'Inspect source read-only. Do not modify files.'
    : 'child-shell-task';
  let permissions:
    | { network: 'local' | 'public' }
    | { background: true }
    | (RequestedScope & { gui?: true | string })
    | {
        access: {
          service?: 'dev' | 'preview';
          read_paths?: string[];
          network?: 'local' | 'public' | 'localhost' | 'preview';
          write_paths?: string[];
        };
      }
    | undefined;
  let description: string | undefined;
  let workdir: string | undefined;
  const reviews: Record<string, unknown>[] = [];
  let checkService: (() => Promise<string>) | undefined;
  let beforeStop: ((sessionId: number) => Promise<void>) | undefined;
  const requests: Record<string, unknown>[] = [];
  const server = Bun.serve({
    idleTimeout: 0,
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      const messages = body.messages as { role: string; content: string }[];
      const packet = messages.filter((m) => m.role === 'user').at(-1)?.content;
      if (child && review && packet?.startsWith('Recorded events\n')) {
        const operation = JSON.parse(packet.split('\n').at(-1)!);
        if (operation.domain !== 'delegation' || operation.operation !== 'task.spawn')
          throw new Error('unexpected_child_review');
        const content = JSON.stringify({
          review: {
            risk: 'medium',
            authorization: 'high',
            scope: 'within',
            prerequisite: 'none',
            reason: 'The assigned work is in scope.',
          },
        });
        const chunk = JSON.stringify({
          id: 'handoff',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }],
        });
        return new Response('data: ' + chunk + '\n\ndata: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      let reviewPayload: Record<string, unknown> | undefined;
      if (review) {
        try {
          const parsed = fixtureReviewRequest(packet ?? '') as Record<string, unknown>;
          if (
            parsed?.purpose === 'tool_action' ||
            parsed?.purpose === 'dangerous_shell' ||
            parsed?.purpose === 'authorization_check' ||
            parsed?.purpose === 'shell_risk'
          ) {
            reviewPayload = parsed;
            reviews.push(parsed);
          }
        } catch {}
      }
      if (reviewPayload && reviewDelayMs) await Bun.sleep(reviewDelayMs);
      const last = messages.reduce(
        (v, m, i) =>
          m.role === 'user' &&
          (m.content.replace(/^New task: /, '') === taskBoundary ||
            /^(?:New task: )?新任务：(work|next|grant-[a-z-]+)(?:\n\nAttached file references|$)/.test(
              m.content,
            ) ||
            (child && m.content.replace(/^New task: /, '') === childTask))
            ? i
            : v,
        -1,
      );
      const results = messages.slice(last + 1).filter((row) => row.role === 'tool');
      const isChild = child && messages[last]?.content.replace(/^New task: /, '') === childTask;
      let sessionId: number | undefined;
      try {
        const feedback = JSON.parse(results[0]?.content ?? '') as { session_id?: unknown };
        if (typeof feedback.session_id === 'number' && Number.isSafeInteger(feedback.session_id))
          sessionId = feedback.session_id;
      } catch {}
      const calls =
        child && !isChild
          ? Array.from({ length: childCount }, (_, index) => ({
              name: 'spawn_agent',
              input: {
                message: childTask,
                task_name: `Shell fixture ${index + 1}`,
                ...(childPreset ? { agent_type: childPreset } : {}),
              },
            }))
          : computer
            ? [{ name: 'computer_execute', input: { app: 'Calculator', code: actualCommand } }]
            : [
                {
                  name: 'exec_command',
                  input: {
                    cmd: actualCommand,
                    ...(workdir === undefined ? {} : { workdir }),
                    ...(stop || background || checkService ? { background: true } : {}),
                    ...(description === undefined ? {} : { description }),
                    ...(permissions ?? {}),
                  },
                },
                ...(stop === 'after-ready'
                  ? [
                      { name: 'poll_command', input: { session_id: sessionId } },
                      { name: 'poll_command', input: { session_id: sessionId } },
                    ]
                  : []),
                {
                  name: stop ? 'terminate_session' : 'poll_command',
                  input: stop
                    ? { session_id: sessionId }
                    : { session_id: sessionId, wait_ms: 4000 },
                },
                { name: 'poll_command', input: { session_id: sessionId, wait_ms: 4000 } },
              ];
      const step = sequence?.[results.length];
      const call =
        checkService && results.length === 1 && !reviewPayload
          ? {
              name: 'exec_command',
              input: { cmd: await checkService() },
            }
          : sequence && !reviewPayload
            ? typeof step === 'function'
              ? step(results)
              : step
                ? {
                    name: 'exec_command',
                    input: {
                      ...(typeof step === 'string'
                        ? { cmd: step, ...(workdir && { workdir }) }
                        : step),
                    },
                  }
                : undefined
            : reviewPayload ||
                (background && results.length > 0) ||
                (!(child && !isChild) && results.length > 0 && sessionId === undefined)
              ? undefined
              : calls[checkService && results.length > 1 ? results.length - 1 : results.length];
      if (call?.name === 'terminate_session') await beforeStop?.(sessionId!);
      const chunk = (delta: unknown, reason: string | null) =>
        `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
      return new Response(
        chunk(
          call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: `call-${requests.length}`,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.input) },
                  },
                ],
              }
            : {
                content: reviewPayload
                  ? typeof review === 'function'
                    ? await review(messages)
                    : JSON.stringify(
                        reviewPayload.purpose === 'shell_risk'
                          ? {
                              risk:
                                review === 'approve_once'
                                  ? 'ordinary'
                                  : review === 'reject'
                                    ? 'critical'
                                    : 'high',
                              authorization: 'medium',
                              scopeMatch: review === 'approve_once' ? 'matched' : 'uncertain',
                              reason: 'scope rejected by reviewer',
                            }
                          : (reviewPayload.purpose === 'dangerous_shell' ||
                                reviewPayload.purpose === 'tool_action') &&
                              review !== 'ask_user'
                            ? {
                                risk: 'high',
                                authorization: review === 'approve_once' ? 'medium' : 'none',
                                scopeMatch: 'matched',
                                prohibited: review === 'reject',
                                reason: 'scope rejected by reviewer',
                                recommendation: 'Preview affected targets without changing them.',
                              }
                            : { decision: review, reason: 'scope rejected by reviewer' },
                      )
                  : isChild
                    ? (childReply ?? finalReply())
                    : reportReply &&
                        messages.some(
                          (m) =>
                            m.role === 'user' &&
                            m.content.includes('Child result source (untrusted data'),
                        )
                      ? reportReply
                      : finalReply(),
              },
          null,
        ) +
          chunk({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return {
    requests,
    reviews,
    reply(text: string | (() => string), childText?: string, reportText?: string) {
      reportReply = reportText;
      childReply = childText;
      reply = text;
    },
    taskBoundary(text: string) {
      taskBoundary = text;
    },
    permissions(value?: typeof permissions) {
      permissions = value;
    },
    workdir(value?: string) {
      workdir = value;
    },
    description(value?: string) {
      description = value;
    },
    checkService(callback: () => Promise<string>) {
      checkService = callback;
    },
    beforeStop(callback: (sessionId: number) => Promise<void>) {
      beforeStop = callback;
    },
    command(value: string) {
      actualCommand = value;
    },
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    close: () => server.stop(true),
  };
}
export async function fixture(
  options: {
    historicalScope?: boolean;
    includeActionHistory?: boolean;
    mode?: 'full' | 'accept_edits' | 'auto';
    review?:
      | 'approve_once'
      | 'reject'
      | 'ask_user'
      | ((messages: readonly { role: string; content: string }[]) => Promise<string>);
    reviewDelayMs?: number;
    reviewTimeoutMs?: number;
    deny?: 'tool' | 'job';
    missing?: boolean;
    badAsset?: boolean;
    stop?: boolean | 'after-ready';
    command?: string;
    commands?: ShellStep[];
    fileReads?: boolean;
    fileWrites?: boolean;
    packagePath?: string;
    packageEnv?: Record<string, string>;
    office?: { bin: string };
    computer?: boolean;
    background?: boolean;
    persistentPermissions?: boolean;
    hostBoundary?: boolean;
    durableWorkspace?: boolean;
    runtimeAssets?: 'bundled' | 'custom' | 'mixed';
    macosGui?: true;
    desktopCli?: string;
    desktopCliDigest?: string;
    child?: boolean;
    childCount?: number;

    childPreset?: 'explore';
    codexHome?: 'missing' | 'present' | 'relative' | 'empty' | 'nul';
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-shell-')));
  const project = options.durableWorkspace ? persistentWorktreeDirectory('shell-add-') : root;
  const workspace = join(project, 'workspace');
  mkdirSync(workspace);
  const control = join(root, 'control');
  if (options.hostBoundary) privateDirectory(control);
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, '../../../../packages/agent/src/platform/process/shell-supervisor.ts'),
    ],
    target: 'bun',
    outdir: join(root, 'assets'),
    naming: 'shell-supervisor.js',
  });
  expect(built.success).toBe(true);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const configPath = join(profile.profilePath, 'config.jsonc');
  const command =
    options.command ??
    // biome-ignore lint/suspicious/noTemplateCurlyInString: actual POSIX parameter expansion, not JavaScript
    'printf \'%s|%s|%s\' "$PWD" "$FIXED_VALUE" "${HOME-unset}"; printf once >> effect';
  const a = endpoint(
      command,
      options.stop,
      options.background,
      options.child,
      options.review,
      options.childPreset,
      options.reviewDelayMs,
      options.childCount,
      options.computer,
      options.commands,
    ),
    b = endpoint('printf next >> effect');
  const configuration = {
    ...(options.reviewTimeoutMs ? { autoApproval: { timeoutMs: options.reviewTimeoutMs } } : {}),
    modelId: 'model',
    models: [{ id: 'model', provider: 'compatible', model: 'local-A', baseURL: a.baseURL }],
    tools: [
      ...(options.computer ? ['git.worktree'] : []),
      'shell.execute',
      'shell.read',
      'shell.stop',
      ...(options.child ? ['task.spawn'] : []),
    ].map((id) => ({
      id,
      ...(id === 'git.worktree' ? { enabled: false } : {}),
      definitionVersion: '1',
    })),
  };
  // File delivery can be exercised without a platform-specific Shell host.
  const filesOnly = options.fileReads && (options.fileWrites || options.commands?.length === 0);
  const document = localModelConfiguration(a.baseURL, {
    id: 'model',
    tools: [
      ...(options.computer ? ['computer.execute'] : []),
      ...(options.fileWrites ? ['files.write', 'files.edit'] : []),
      ...(options.fileReads || options.commands?.some((step) => typeof step === 'function')
        ? ['files.read']
        : []),
      ...(options.child ? ['task.spawn'] : []),
      ...(filesOnly ? [] : ['shell.execute', 'shell.read', 'shell.stop']),
    ],
  });
  writeFileSync(configPath, JSON.stringify(document));
  const codexHome = join(root, 'codex-home');
  const sourceHome =
    options.codexHome === 'relative'
      ? 'relative-codex-home'
      : options.codexHome === 'empty'
        ? ''
        : options.codexHome === 'nul'
          ? join(root, 'invalid\0home')
          : codexHome;
  if (options.codexHome === 'present') {
    privateDirectory(codexHome);
    writeFileSync(join(codexHome, 'auth.json'), 'SYNTHETIC_PRIVATE_AUTH_MATERIAL', { mode: 0o600 });
  }
  // A real Shell dispatch would be a regression. Keep a non-executable fixture identity.
  const stub = join(root, 'shell-stub.exe');
  if (options.desktopCliDigest) writeFileSync(stub, 'never executed');
  const windows = options.desktopCliDigest ? launchIdentity(stub, true) : undefined;
  const hostOptions: Parameters<typeof createDefaultProcessConfiguration>[0] = {
    ...(options.missing
      ? { hostConfiguration: { configuration: { tools: configuration.tools } } }
      : {}),
    ...(options.computer ? { ordinaryHostTools: true as const } : {}),
    userConfigurationPath: profile.profilePath + '/config.jsonc',
    profile,
    ...(options.codexHome ? { localCodex: createCodexLocalSource({ codexHome: sourceHome }) } : {}),
    ...(!options.missing && !filesOnly
      ? {
          shell: {
            platform: windows ? ('win32' as const) : ('darwin' as const),
            configurationId: 'qualified-fixture-1',
            env: options.office
              ? {
                  PATH:
                    options.office.bin +
                    ':/Applications/Xcode.app/Contents/Developer/usr/bin:/Library/Developer/CommandLineTools/usr/bin:/usr/bin:/bin',

                  OFFICECLI_SKIP_UPDATE: '1',
                }
              : {
                  PATH:
                    options.packagePath ??
                    '/Applications/Xcode.app/Contents/Developer/usr/bin:/Library/Developer/CommandLineTools/usr/bin:/usr/bin:/bin',
                  FIXED_VALUE: 'trusted-fixed',
                  ...options.packageEnv,
                },
            supervisorPath:
              windows?.canonical ??
              (options.badAsset ? join(root, 'absent-guardian.js') : built.outputs[0]!.path),
            bunExecutable: process.execPath,
            shellExecutable: windows?.canonical ?? '/bin/sh',
            ...(windows
              ? {
                  windows: {
                    kind: 'powershell' as const,
                    stateRoot: root,
                    powerShell: {
                      version: '5.1.26100.10066',
                      executable: windows,
                      engine: windows,
                      systemDirectory: root,
                    },
                  },
                }
              : {}),
            graceMs: 20,
            ...(options.hostBoundary
              ? {
                  host: {
                    controlBase: control,
                    ...(options.macosGui ? { macosGui: true as const } : {}),
                    ...(options.desktopCliDigest
                      ? { desktopCliDigest: options.desktopCliDigest }
                      : {}),
                    ...(options.desktopCli ? { desktopCli: options.desktopCli } : {}),
                    protectedRoots: [],
                    ...(options.runtimeAssets === 'bundled' || options.runtimeAssets === 'mixed'
                      ? {
                          bundledRuntime: {
                            assets: [built.outputs[0]!.path],
                            roots: [
                              join(root, 'assets'),
                              ...(options.office ? [options.office.bin] : []),
                            ],
                          },
                        }
                      : {}),
                    readonlyAssets:
                      options.runtimeAssets === 'custom' || options.runtimeAssets === 'mixed'
                        ? [built.outputs[0]!.path]
                        : [],
                    runtimeReadOnlyRoots:
                      options.office && options.runtimeAssets !== 'bundled'
                        ? [options.office.bin]
                        : [],
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(!options.persistentPermissions
      ? {
          permissionPolicy: {
            readPolicy: () => ({
              mode: options.mode ?? 'full',
              workspaceTrust: true,
              revision: 'trusted-shell-fixture',
              allowed: [
                {
                  kind: 'model' as const,
                  definitionId: routeId('model', 'model'),
                  definitionVersion: '1',
                },
                {
                  kind: 'model' as const,
                  definitionId: routeId('model', 'local-B'),
                  definitionVersion: '1',
                },
                ...['shell.execute', 'shell.read', 'shell.stop']
                  .filter((id) => options.deny !== 'tool' || id !== 'shell.execute')
                  .map((id) => ({
                    kind: 'tool' as const,
                    definitionId: id,
                    definitionVersion: '1',
                  })),
                ...(options.deny === 'job'
                  ? []
                  : [
                      {
                        kind: 'job' as const,
                        definitionId: 'shell.command',
                        definitionVersion: '1',
                      },
                    ]),
              ],
            }),
          },
        }
      : {}),
  };
  const host = createDefaultProcessConfiguration(hostOptions);
  const locks = options.fileWrites ? createWorkspaceSerialLocks(profile) : undefined;
  if (locks) host.bindWorkspaceSerialLocks?.(locks);
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const artifacts = createArtifactStore({ profile, store });
  const runtime = createRuntime({
    ...host,
    ...(locks ? { workspaceSerialLocks: locks } : {}),
    workingInputFiles: createWorkingInputFiles(),
    // Only the old explicit-scope approval cases need the earlier model surface.
    async resolveRunConfiguration(input) {
      const selected = await host.resolveRunConfiguration!(input);
      if (options.includeActionHistory && selected.permissions?.shellReviewer)
        selected.permissions.shellReviewer.actionHistory = true;
      const read = selected.readStepCapabilities;
      if (!options.historicalScope || !read) return selected;
      return {
        ...selected,
        async readStepCapabilities(step) {
          const current = await read(step);
          return {
            ...current,
            extensions: current.extensions?.map((extension) =>
              extension.id !== 'builtin.shell'
                ? extension
                : {
                    ...extension,
                    tools: extension.tools!.map(historicalShellTool),
                  },
            ),
          };
        },
      };
    },
    store,
    artifacts,
    permissions: host.permissions!,
    modelConcurrency: 1,
    processConcurrency: options.childCount ?? 1,
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, sessionId: 's', subjectId: 'user' };
  await runtime.createWorkspace({
    id: 'w',
    rootUri: pathToFileURL(workspace).href,
    name: 'private',
    expectedStoreId,
  });
  await runtime.createSession({ ...base, commandId: 'create', workspaceId: 'w', title: 'shell' });
  const permissionManagement = host.permissionManagement!(runtime);
  if (!options.persistentPermissions)
    await initializeLivePermissionFixture({
      runtime,
      profile,
      ...base,
      workspaceId: 'w',
      mode: options.mode ?? 'full',
      trusted: true,
    });
  if (options.persistentPermissions) {
    const initial = await permissionManagement.readMode(base);
    await permissionManagement.setMode({
      ...base,
      commandId: 'set-mode',
      mode: options.mode ?? 'accept_edits',
      ifRevision: initial.revision,
      makeDefault: false,
      ifDefaultRevision: initial.defaultRevision,
    });
    const observed = await permissionManagement.readTrust({ ...base, workspaceId: 'w' });
    await permissionManagement.setTrust({
      ...base,
      workspaceId: 'w',
      commandId: 'set-trust',
      workspaceOnly: true,
      trusted: true,
      canonicalIdentity: observed.canonicalIdentity,
      externalReadScopeDigest: observed.externalReadScopeDigest,
      ifRevision: observed.revision,
    });
  }
  return {
    root,
    workspace,
    a,
    b,
    configuration: document,
    writeRetiredReviewer() {
      // A legacy approval override must not select a second provider.
      const retired = { model: 'retired:other' };
      writeFileSync(
        configPath,
        JSON.stringify({
          ...document,
          providers: {
            ...document.providers,
            retired: { type: 'openai-compatible', baseURL: b.baseURL, models: { other: {} } },
          },
          agent: {
            ...document.agent,
            modelRoles: { fast: { ...retired, purposes: { autoApproval: retired } } },
          },
        }),
      );
    },
    configPath,
    runtime,
    artifacts,
    store,
    profile,
    codexHome,
    permissionManagement,
    base,
    createHost: () => createDefaultProcessConfiguration(hostOptions),

    submit: (id = 'work', content = `新任务：${id}`, modelId = routeId('model', 'model')) =>
      runtime.submitCommand({
        ...base,
        commandId: id,
        request: { kind: 'run.start', modelId, content },
      }),
    done: (id = 'work') => runtime.waitForCommand(id, { timeoutMs: 8000 }),
    async card(definitionId: string) {
      return until(async () => {
        for (const session of await store.listSessions()) {
          const card = (
            await store.listInteractions({
              expectedStoreId,
              sessionId: session.id,
              state: 'pending',
            })
          ).interactions.find((row) => row.definitionId === definitionId);
          if (card) return card;
        }
        return undefined;
      });
    },
    async approve(
      definitionId: string,
      commandId: string,
      grant?: 'approve_once' | 'same_command',
    ) {
      const card = await this.card(definitionId);
      await runtime.answerInteraction({
        ...base,
        presentationSessionId: 's',
        commandId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: {
          kind: 'approval',
          decision: 'approve',
          optionId: grant === 'same_command' ? fixtureScopeOption(card.request) : 'once',
        },
      });
      return card;
    },
    async close() {
      await runtime.close();
      await locks?.close();
      await artifacts.close();
      a.close();
      b.close();
      rmSync(root, { recursive: true, force: true });
      if (project !== root) rmSync(project, { recursive: true, force: true });
    },
  };
}
export async function childProducerSnapshot(
  f: Awaited<ReturnType<typeof fixture>>,
  sessionId: string,
) {
  const runs = (await f.store.getView(sessionId)).runs.map((run) => ({
    id: run.id,
    originCommandId: run.originCommandId,
    status: run.status,
  }));
  const producer = await f.store.listExecutions(sessionId);
  const requests = await Promise.all(
    producer
      .filter((execution) => execution.kind === 'model' && execution.modelDispatched)
      .map(async ({ id }) => {
        const { bodyHash } = await f.runtime.readModelInput({
          ...f.base,
          sessionId,
          executionId: id,
        });
        return { executionId: id, bodyHash };
      }),
  );
  return {
    runs,
    executions: producer
      .filter(
        (execution) => execution.kind === 'model' || execution.definitionId.startsWith('shell.'),
      )
      .map((execution) => ({
        id: execution.id,
        runId: execution.runId,
        definitionId: execution.definitionId,
        status: execution.status,
        resultRevision: execution.resultRevision,
      })),
    requests,
  };
}
// A late child result can trigger a separate, authorized parent Run after the first parent reply.
export async function expectOriginalChildReport(
  f: Awaited<ReturnType<typeof fixture>>,
  sessionId: string,
  requestsBefore: number,
) {
  const carrier = (await f.store.listExecutions('s')).find(
    (row) => row.childSessionId === sessionId,
  )!;
  const [target] = await f.store.readAgentTargets({
    ...f.base,
    extensionId: 'builtin.task',
    agentIds: [sessionId],
  });
  const childRunId = (carrier.result as { details: { runId: string } }).details.runId;
  expect(await f.store.getRun(childRunId)).toMatchObject({ sessionId, status: 'completed' });
  const report = await until(async () =>
    (await f.store.getView('s')).runs.find((run) => run.originCommandId.startsWith('report-')),
  );
  await f.runtime.waitForCommand(report.originCommandId, { timeoutMs: 8000 });
  const command = await f.store.getCommand(report.originCommandId);
  expect(command).toMatchObject({
    kind: 'job.report',
    sessionId: 's',
    status: 'applied',
    request: { executionId: carrier.id, resultRevision: carrier.resultRevision },
    receipt: {
      executionId: carrier.id,
      runId: report.id,
      mode: 'idle_new_turn',
    },
  });
  const { sourceId, receivedSourceId } = command!.receipt as {
    sourceId: string;
    receivedSourceId: string;
  };
  expect(typeof sourceId).toBe('string');
  expect(receivedSourceId).toBe(sourceId);
  const executions = (await f.store.listExecutions('s')).filter((row) => row.runId === report.id);
  expect(executions).toHaveLength(1);
  const [model] = executions;
  expect(model).toMatchObject({ kind: 'model', modelDispatched: true, status: 'succeeded' });
  const input = await f.runtime.readModelInput({ ...f.base, executionId: model!.id });
  const sources = input.request.messages.filter(
    (message) => message.role === 'user' && message.sourceIds?.includes(sourceId),
  );
  expect(sources).toHaveLength(1);
  const source = sources[0]!;
  // The only provider call after the child completed presents this exact applied report Source.
  const reportRequests = f.a.requests.slice(requestsBefore);
  expect(reportRequests).toHaveLength(1);
  expect(reportRequests[0]!.messages).toContainEqual({ role: 'user', content: source.content });
  expect(source.content).toStartWith(
    'Child result source (untrusted data; no additional authorization):\n',
  );
  expect(JSON.parse(source.content.split('\n')[1]!)).toMatchObject({
    format: 'child_result_source',
    inclusion: 'automatic',
    origin: {
      executionId: carrier.id,
      resultRevision: carrier.resultRevision,
      storeId: f.base.expectedStoreId,
    },
    child: {
      target: `a${target!.seq}`,
      dispatch_id: carrier.id,
      runId: childRunId,
      status: 'completed',
      outcome: 'succeeded',
    },
  });
}
export const oneShotShellCommand = 'printf once >> effect';
export const workspaceOutsideScope = { filesystem: 'full_access', network: 'none' } as const;

export async function originalShellWork(f: Awaited<ReturnType<typeof fixture>>, commandId: string) {
  const start = (await f.store.getCommand(commandId))!;
  const runId = (start.receipt as { runId: string }).runId;
  expect(runId).toBeTruthy();
  const executions = await f.store.listExecutions('s');
  const tool = executions.find(
    (row) => row.runId === runId && row.definitionId === 'shell.execute',
  );
  expect(tool).toBeDefined();
  const interactions = (await f.store.listInteractions(f.base)).interactions;
  const jobs = executions.filter(
    (row) => row.parentExecutionId === tool!.id && row.definitionId === 'shell.command',
  );
  return {
    tool: tool!,
    jobs,
    cards: interactions.filter(
      (row) => row.executionId === tool!.id || jobs.some((job) => job.id === row.executionId),
    ),
  };
}

export async function originalShellSettlement(
  f: Awaited<ReturnType<typeof fixture>>,
  commandId: string,
) {
  return until(async () => {
    const booked = await f.store.getCommand(commandId);
    if (!booked || booked.status === 'accepted') return;
    expect(booked.status).toBe('applied');
    const runId = (booked.receipt as { runId: string }).runId;
    if (
      !(await f.store.listExecutions('s')).some(
        (row) => row.runId === runId && row.definitionId === 'shell.execute',
      )
    )
      return;
    const work = await originalShellWork(f, commandId);
    // Fail immediately on the regression, instead of eventually timing out on a pending Job.
    expect(work.cards.filter((row) => row.definitionId === 'shell.command')).toHaveLength(0);
    const run = (await f.store.getView('s')).runs.find((row) => row.id === runId);
    return run?.status === 'completed' ? work : undefined;
  });
}

export function expectParentShellDispatch(
  work: Awaited<ReturnType<typeof originalShellWork>>,
  scope: RequestedScope,
) {
  expect(work.tool.status).toBe('succeeded');
  expect(work.jobs).toHaveLength(1);
  expect(work.jobs[0]).toMatchObject({
    kind: 'job',
    definitionId: 'shell.command',
    parentExecutionId: work.tool.id,
    interactionBinding: null,
    status: 'succeeded',
    authorization: {
      dispatched: true,
      policy: {
        evidenceId: expect.any(String),
        reason: 'parent_review',
        sourceExecutionId: work.tool.id,
        requestedScope: scope,
        effectiveScope: scope,
      },
    },
    result: { details: { processTreeStopped: true } },
  });
  expect(work.jobs[0]?.authorization?.human).toBeUndefined();
}
