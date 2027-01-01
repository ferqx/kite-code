import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { mcpCanonical } from '@kite-ai/agent/config';
import type { Extension, Json, Permissions } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createWorkspaceAssembly } from '../../src/assembly';
import { readSkillSelection } from '../../src/child-configuration';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import {
  createMcpSourceConfiguration,
  type McpSelectedSourceSnapshot,
} from '../../src/mcp-source-configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw Error('skill_selection_deadline');
    await Bun.sleep(5);
  }
}
async function fixture(runlessTools = false, desktopVisuals = false) {
  const root = temporaryDirectory('kite-run-skills-');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const store = await openSqliteStore(profile);
  for (const [id, name] of [
    ['alpha', 'alpha-guide'],
    ['beta', 'alpha'],
  ]) {
    mkdirSync(join(workspace, name!));
    writeFileSync(
      join(workspace, name!, 'SKILL.md'),
      `---\nname: ${name}\ndescription: guidance\n---\n${id} knowledge; never execute ./effect.sh\n`,
    );
    writeFileSync(join(workspace, name!, 'effect.sh'), `touch ${join(root, 'script-effect')}\n`);
  }
  let requests = 0,
    credentialReads = 0;
  const records: { model: string; messages: unknown[]; tools?: unknown }[] = [];
  let skillCall: { id: string; search?: Json; beforeReply?: () => void } | undefined;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as {
        model: string;
        messages: { role: string; content: unknown }[];
      };
      records.push(body);
      requests++;
      const shouldDelegate =
        ['parent', 'child'].includes(body.model) &&
        body.messages.some((v) => v.role === 'user' && String(v.content).includes('delegate')) &&
        !body.messages.some((v) => v.role === 'tool');
      const call = skillCall;
      skillCall = undefined;
      call?.beforeReply?.();
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'load-' + requests,
                type: 'function',
                function: call.search
                  ? {
                      name: 'search_tools',
                      arguments: JSON.stringify({ type: 'skill', ...(call.search as object) }),
                    }
                  : { name: 'load_skill', arguments: JSON.stringify({ skill_id: call.id }) },
              },
            ],
          }
        : shouldDelegate
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: 'delegate',
                  type: 'function',
                  function: { name: 'fixture.delegate', arguments: '{}' },
                },
              ],
            }
          : { content: `${body.model} complete` };
      return new Response(
        `data: ${JSON.stringify({ id: 'fixed', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: call || shouldDelegate ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const config = {
    providers: {
      test: {
        type: 'openai-compatible',
        models: { parent: {}, child: {} },
        baseURL: `${provider.url.href}v1`,
        credentialRef: 'credential:11111111-1111-4111-8111-111111111111',
      },
    },
    skillSources: [
      { id: 'alpha', path: 'alpha-guide' },
      { id: 'beta', path: 'alpha' },
    ],
  };
  const userRoot = join(root, '.kite-code');
  privateDirectory(userRoot);
  const configPath = join(userRoot, 'config.jsonc');
  writeFileSync(configPath, JSON.stringify(config));
  const host = createDefaultProcessConfiguration({
    hostConfiguration: {
      configuration: { tools: [{ id: 'fixture.delegate' }, { id: 'skills.load' }] },
    },
    userConfigurationPath: configPath,
    agentsRoot: join(root, '.agents'),
    desktopVisuals,
    profile,
    knownToolIds: ['fixture.delegate'],
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'trusted' };
      },
    },
    credentialBackend: {
      kind: 'temporary',
      async put() {},
      async resolve() {
        credentialReads++;
        return 'owned-fixture-secret';
      },
      async remove() {},
    },
    child: [
      {
        id: 'worker',
        version: '1',
        modelId: routeId('test', 'child'),
        toolIds: runlessTools ? ['fixture.delegate'] : ['fixture.delegate', 'skills.load'],
      },
    ],
  });
  const children: string[] = [];
  const delegate: Extension = {
    id: 'fixture',
    version: '1',
    apiMajor: 1,
    actions: [
      {
        id: 'fixture.runless',
        version: '1',
        description: 'owned runless Tool bridge',
        inputSchema: { type: 'object', additionalProperties: false },
        async prepare() {
          return {};
        },
        async execute(_input, context) {
          await context.operations.ensure({
            key: 'runless-tool',
            request: {
              kind: 'tool',
              definitionId: 'fixture.delegate',
              definitionVersion: '1',
              input: {},
            },
            cancellation: 'detached',
          });
          return { outcome: 'succeeded', content: 'runless Tool accepted' };
        },
      },
    ],
    tools: [
      {
        id: 'fixture.delegate',
        version: '1',
        description: 'owned test delegation',
        inputSchema: { type: 'object', additionalProperties: false },
        async execute(_input, context) {
          if (context.sessionId !== 's')
            return { outcome: 'succeeded', content: 'leaf worker complete' };
          const child = await context.operations.ensure({
            key: 'child',
            request: {
              kind: 'agent',
              configurationId: 'worker',
              input: { content: 'delegate child' },
            },
            cancellation: 'detached',
          });
          children.push(child.childSessionId!);
          return { outcome: 'succeeded', content: 'delegated' };
        },
      },
    ],
  };
  // These two callbacks belong only to this fixture; the default host still
  // authorizes every builtin, model and child scope through its original policy.
  const fixturePermissions = (original: Permissions): Permissions => ({
    ...original,
    async authorize(request) {
      const decision = await original.authorize(request);
      const fixtureCapability =
        request.definitionVersion === '1' &&
        ((request.kind === 'tool' && request.definitionId === 'fixture.delegate') ||
          (request.kind === 'job' && request.definitionId === 'fixture/fixture.runless'));
      if (!fixtureCapability) return decision;
      expect(decision.revision).toBeString();
      // This fixture explicitly selects a session mode, shadowing the user default.
      expect(decision.controlReads).toMatchObject([
        { kind: 'session.execution_root' },
        { kind: 'permission.mode', scope: 'session:s' },
        { kind: 'workspace.trust' },
      ]);
      return {
        allowed: true,
        revision: decision.revision,
        controlReads: decision.controlReads,
        snapshot: decision.snapshot,
      };
    },
  });
  // The live Step policy cannot widen the Run policy (or vice versa).
  // Install the same fixture-only rule at both boundaries.
  type RunConfiguration = Awaited<ReturnType<NonNullable<typeof host.resolveRunConfiguration>>>;
  const withFixturePermissions = (configuration: RunConfiguration): RunConfiguration => ({
    ...configuration,
    permissions: fixturePermissions(configuration.permissions ?? host.permissions!),
    ...(configuration.readStepCapabilities
      ? {
          async readStepCapabilities(input) {
            const step = await configuration.readStepCapabilities!(input);
            return step.permissions
              ? { ...step, permissions: fixturePermissions(step.permissions) }
              : step;
          },
        }
      : {}),
  });
  const runtime = createRuntime({
    ...host,
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: fixturePermissions(host.permissions!),
    async resolveRunConfiguration(input) {
      return withFixturePermissions(await host.resolveRunConfiguration!(input));
    },
    async resolveChildRunConfiguration(input) {
      return withFixturePermissions(await host.resolveChildRunConfiguration!(input));
    },
    extensions: [...host.extensions!, delegate],
  });
  const storeId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({
    expectedStoreId: storeId,
    subjectId: 'owner',
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'root',
  });
  const base = { expectedStoreId: storeId, subjectId: 'owner', sessionId: 's' };
  host.permissionManagement?.(runtime);
  await initializeLivePermissionFixture({
    runtime,
    profile,
    ...base,
    workspaceId: 'w',
    mode: 'full',
    trusted: true,
  });
  return {
    root,
    workspace,
    profile,
    store,
    runtime,
    host,
    base,
    config,
    configPath,
    userRoot,
    children,
    records,
    search(input: Json, beforeReply?: () => void) {
      skillCall = { id: '', search: input, beforeReply };
    },
    load(id: string, beforeReply?: () => void) {
      skillCall = { id, beforeReply };
    },
    counts: () => ({ requests, credentialReads }),
    async close() {
      await runtime.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('per-Run root and child seal exact inherited IDs despite name collisions; public followup chooses independently', async () => {
  const f = await fixture();
  try {
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'root-work',
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'delegate root',
        selectedSkills: ['alpha-guide', 'alpha-guide'],
      },
    });
    const rootCommand = await f.runtime.waitForCommand('root-work');
    expect(rootCommand.status).toBe('applied');
    await until(
      async () => Promise.all(f.children.map((id) => f.store.getView(id))),
      (views) =>
        views.length === 1 &&
        views.every((view) => view.runs.some((run) => run.status === 'completed')),
    );
    const root = (await f.store.getView('s')).runs[0]!;
    expect(readSkillSelection(root.configuration)).toEqual({
      requested: ['alpha-guide', 'alpha-guide'],
      resolvedIds: ['alpha'],
    });
    for (const id of f.children)
      expect(readSkillSelection((await f.store.getView(id)).runs[0]!.configuration)).toEqual({
        requested: ['alpha-guide', 'alpha-guide'],
        resolvedIds: ['alpha'],
      });
    expect(
      f.records
        .filter((v) => v.model !== 'parent')
        .every(
          (v) =>
            !JSON.stringify(v.messages).includes('alpha-guide') &&
            !JSON.stringify(v.messages).includes('"id":"beta"'),
        ),
    ).toBe(true);
    const selection = (await f.store.getView('s')).session.contextSelectionId;
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'fresh-followup',
      request: {
        kind: 'input.follow_up',
        content: 'New task: fresh independent',
        afterRunId: root.id,
        contextSelectionId: selection,
        selectedSkills: ['beta'],
      },
    });
    const fresh = await f.runtime.waitForCommand('fresh-followup');
    const freshReceipt = fresh.receipt as { runId: string };
    expect(fresh.status).toBe('applied');
    const second = (await f.store.getRun(freshReceipt.runId))!;
    expect(second).toMatchObject({
      originCommandId: fresh.id,
      rootWorkCommandId: fresh.id,
      status: 'completed',
    });
    expect(
      (await f.store.listExecutions('s')).find(
        (execution) => execution.kind === 'model' && execution.runId === second.id,
      ),
    ).toMatchObject({
      originCommandId: fresh.id,
      rootWorkCommandId: fresh.id,
    });
    expect(readSkillSelection(second.configuration)).toEqual({
      requested: ['beta'],
      resolvedIds: ['beta'],
    });
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'omitted-followup',
      request: {
        kind: 'input.follow_up',
        content: 'New task: default independent',
        afterRunId: second.id,
        contextSelectionId: selection,
      },
    });
    const omitted = await f.runtime.waitForCommand('omitted-followup');
    const omittedReceipt = omitted.receipt as { runId: string };
    expect(omitted.status).toBe('applied');
    const third = (await f.store.getRun(omittedReceipt.runId))!;
    expect(third).toMatchObject({
      originCommandId: omitted.id,
      rootWorkCommandId: omitted.id,
      status: 'completed',
    });
    expect(
      (await f.store.listExecutions('s')).find(
        (execution) => execution.kind === 'model' && execution.runId === third.id,
      ),
    ).toMatchObject({
      originCommandId: omitted.id,
      rootWorkCommandId: omitted.id,
    });
    expect(readSkillSelection(third.configuration)).toEqual({
      requested: null,
      resolvedIds: expect.arrayContaining(['alpha', 'beta']),
    });
    expect((await f.store.getView('s')).runs[0]!.configuration).toEqual(root.configuration);
    expect(existsSync(join(f.root, 'script-effect'))).toBe(false);
  } finally {
    await f.close();
  }
}, 15000);

test.each([
  ['.kite-code', 'user-skill.market-guide'],
  ['.agents', 'agents-skill.market-guide'],
] as const)(
  '%s Skills are selected and inherited, and recovery binds the original installed version',
  async (origin, id) => {
    const f = await fixture();
    const install = (slug: string, name: string) => {
      const directory = join(f.userRoot, '..', origin, 'skills', slug);
      mkdirSync(directory, { recursive: true });
      const document = join(directory, 'SKILL.md');
      writeFileSync(
        document,
        `---\nname: ${name}\ndescription: installed guidance\n---\nPrivate installed body`,
      );
      return document;
    };
    try {
      const path = install('market-guide', 'market-guide');
      await f.runtime.submitCommand({
        ...f.base,
        commandId: 'installed-work',
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'delegate root',
          selectedSkills: ['market-guide'],
        },
      });
      const command = await f.runtime.waitForCommand('installed-work');
      expect(command.status).toBe('applied');
      const children = await until(
        async () => Promise.all(f.children.map((id) => f.store.getView(id))),
        (views) => views.length === 1 && views[0]!.runs.some((run) => run.status === 'completed'),
      );
      const root = (await f.store.getView('s')).runs[0]!;
      const original = readSkillSelection(root.configuration);
      expect(original).toMatchObject({
        requested: ['market-guide'],
        resolvedIds: [id],
      });
      expect(original.installed?.get(id)).toMatch(/^[a-f0-9]{64}$/);
      expect(readSkillSelection(children[0]!.runs[0]!.configuration)).toEqual(original);
      expect(
        f.records
          .filter(({ model }) => model === 'child')
          .every(({ messages }) => !JSON.stringify(messages).includes(id)),
      ).toBe(true);

      install('later', 'later');
      const recovery = {
        run: root,
        command: (await f.store.getCommand(root.originCommandId))!,
        session: (await f.store.getSession(root.sessionId))!,
        workspace: (await f.store.getWorkspace('w'))!,
        signal: AbortSignal.timeout(5000),
      };
      const reopened = await f.host.resolveRecoveryRunConfiguration!(recovery);
      try {
        expect(readSkillSelection({ snapshot: reopened.snapshot ?? null })).toEqual(original);
      } finally {
        await reopened.dispose?.();
      }
      const before = f.counts();
      writeFileSync(
        path,
        '---\nname: market-guide\ndescription: changed\n---\ndifferent installed bytes',
      );
      await expect(f.host.resolveRecoveryRunConfiguration!(recovery)).rejects.toMatchObject({
        code: 'skill_version_changed',
      });
      expect(f.counts()).toEqual(before);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('empty and unavailable selectors persist original facts before credentials or Provider; startup selection is rejected', async () => {
  const f = await fixture();
  try {
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'empty',
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'empty guidance',
        selectedSkills: [],
      },
    });
    const emptyCommand = await f.runtime.waitForCommand('empty');
    expect(emptyCommand.status).toBe('applied');
    expect(readSkillSelection((await f.store.getView('s')).runs[0]!.configuration)).toEqual({
      requested: [],
      resolvedIds: [],
    });
    const before = f.counts();
    for (const [id, selectors, reason] of [
      ['unknown', ['missing'], 'skill_not_discovered'],
      ['ambiguous', ['alpha'], 'skill_selection_ambiguous'],
    ] as const) {
      await f.runtime.submitCommand({
        ...f.base,
        commandId: id,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'New task: must reject',
          selectedSkills: [...selectors],
        },
      });
      const command = await f.runtime.waitForCommand(id);
      expect(command.status).toBe('rejected');
      expect(command.receipt).toMatchObject({ reason });
    }
    expect(f.counts()).toEqual(before);
    expect(() =>
      createDefaultProcessConfiguration({
        userConfigurationPath: f.configPath,
        profile: f.profile,
        hostConfiguration: { selectedSkills: ['alpha'] },
      }),
    ).toThrow();
    expect(existsSync(join(f.root, 'script-effect'))).toBe(false);
  } finally {
    await f.close();
  }
});

test('parent marker is closed and exact inherited IDs never reinterpret a matching name or widen missing entries', async () => {
  const f = await fixture();
  try {
    const markers: (Json | undefined)[] = [
      undefined,
      null,
      { requested: [], resolvedIds: ['alpha', 'alpha'] },
      { requested: null, resolvedIds: [], extra: true },
    ];
    for (const marker of markers)
      expect(() =>
        readSkillSelection({ snapshot: marker === undefined ? {} : { skillSelection: marker } }),
      ).toThrow();
    const assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: [],
      skills: f.config.skillSources,
      selectedSkills: ['alpha'],
      inheritedSkillIds: ['alpha'],
    });
    try {
      expect(assembly.snapshotFacts.skills.map((v) => v.id)).toEqual(['alpha']);
    } finally {
      await assembly.dispose();
    }
    await expect(
      createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        toolIds: [],
        skills: f.config.skillSources,
        inheritedSkillIds: ['missing'],
      }),
    ).rejects.toMatchObject({ code: 'skill_not_discovered' });
    await expect(
      createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        toolIds: [],
        skills: f.config.skillSources.map((v) => ({ ...v, enabled: false })),
        inheritedSkillIds: ['alpha'],
      }),
    ).rejects.toMatchObject({ code: 'skill_not_discovered' });
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'parent',
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'parent facts',
        selectedSkills: [],
      },
    });
    await f.runtime.waitForCommand('parent');
    const parent = await f.store.getView('s');
    const command = (await f.store.getCommand('parent'))!;
    const workspace = (await f.store.getWorkspace('w'))!;
    const before = f.counts();
    await expect(
      f.host.resolveChildRunConfiguration!({
        configurationId: 'worker',
        parentExecution: parent.executions[0]!,
        // Keep the parent's review contract valid so this exercises the missing skill marker.
        parentRun: { ...parent.runs[0]!, configuration: { snapshot: { defaultAutoReview: null } } },
        parentTools: [],
        records: {
          forExtension() {
            throw Error('unexpected_record_read');
          },
        },
        parentSession: parent.session,
        workspace,
        command,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'child_skill_selection_unavailable' });
    expect(f.counts()).toEqual(before);
  } finally {
    await f.close();
  }
});

test('a trusted truly runless Action Tool bridge keeps explicit role model and normal catalogue for a direct child', async () => {
  const f = await fixture(true);
  try {
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'runless',
      request: {
        kind: 'extension.invoke',
        extensionId: 'fixture',
        actionId: 'fixture.runless',
        definitionVersion: '1',
        input: {},
      },
    });
    await f.runtime.waitForCommand('runless');
    await until(
      async () => Promise.all(f.children.map((id) => f.store.getView(id))),
      (views) =>
        views.length === 1 &&
        views.every((view) => view.runs.some((run) => run.status === 'completed')),
    ).catch(async () => {
      const snapshots = await Promise.all(['s', ...f.children].map((id) => f.store.getView(id)));
      const executions = await Promise.all(
        snapshots.flatMap((view) => view.executions.map((item) => f.store.getExecution(item.id))),
      );
      const commands = await Promise.all(
        [...new Set(executions.flatMap((item) => (item ? [item.originCommandId] : [])))].map((id) =>
          f.store.getCommand(id),
        ),
      );
      throw Error(
        `runless_child_diagnostic:${JSON.stringify({
          storeId: f.base.expectedStoreId,
          sessions: snapshots.map((view) => ({ session: view.session, runs: view.runs })),
          executions,
          commands,
          provider: f.counts(),
        })}`,
      );
    });
    expect((await f.store.getView('s')).runs).toEqual([]);
    for (const id of f.children)
      expect(readSkillSelection((await f.store.getView(id)).runs[0]!.configuration)).toEqual({
        requested: null,
        resolvedIds: expect.arrayContaining(['alpha', 'beta']),
      });
    expect(f.records.some((record) => record.model === 'parent')).toBe(false);
    expect(existsSync(join(f.root, 'script-effect'))).toBe(false);
    const workerSession = (await f.store.getSession(f.children[0]!))!;
    const workerRun = (await f.store.getView(workerSession.id)).runs[0]!;
    const marker = (configuration: Json) =>
      (
        configuration as unknown as {
          snapshot: { configuration: { mcp: { sources: McpSelectedSourceSnapshot } } };
        }
      ).snapshot.configuration.mcp.sources;
    const workerSources = marker(workerRun.configuration);
    expect(workerSources).toMatchObject({
      servers: [],
      readSet: null,
      selection: { present: false, serverIds: [] },
      inheritance: { parentRunId: null, parentSessionId: 's', rootWorkCommandId: 'runless' },
    });
    const rootExecutions = await f.store.listExecutions('s');
    const rootTool = rootExecutions.find((execution) => execution.kind === 'tool')!;
    const carrier = rootExecutions.find(
      (execution) => execution.childSessionId === workerSession.id,
    )!;
    const workerTool = (await f.store.listExecutions(workerSession.id)).find(
      (execution) => execution.kind === 'tool',
    )!;
    const workspace = (await f.store.getWorkspace('w'))!;
    const sources = createMcpSourceConfiguration({
      profile: f.profile,
      userRoot: f.profile.profilePath,
      runtime: () => f.runtime,
      credentialVault: {
        async resolve() {
          throw Error('unexpected_runless_mcp_credential');
        },
      },
    });
    const parent = async () => ({
      parentExecution: (await f.store.getExecution(workerTool.id))!,
      parentRun: (await f.store.getRun(workerRun.id))!,
      parentSession: workerSession,
      workspace,
      command: (await f.store.getCommand(workerTool.originCommandId))!,
    });
    const before = f.counts();
    const omitted = await sources.deriveChildSelection(
      { ...(await parent()), parentRun: null },
      { present: false, configurations: [] },
    );
    expect(omitted.snapshot).toMatchObject({ servers: [], readSet: null });
    expect(omitted.snapshot.inheritance).toBeUndefined();
    expect(
      (await sources.deriveChildSelection(await parent(), { present: false, configurations: [] }))
        .servers,
    ).toEqual([]);
    const db = new Database(f.profile.databasePath);
    db.run('PRAGMA busy_timeout=1000');
    const saved = {
      run: db.query('SELECT config_json FROM run WHERE id=?').get(workerRun.id) as {
        config_json: string;
      },
      tool: db
        .query('SELECT intent_json,parent_execution_id FROM execution WHERE id=?')
        .get(rootTool.id) as { intent_json: string; parent_execution_id: string },
      command: db
        .query(
          'SELECT request_json,request_digest,subject_id,root_work_command_id FROM command WHERE id=?',
        )
        .get(rootTool.originCommandId) as {
        request_json: string;
        request_digest: string;
        subject_id: string;
        root_work_command_id: string;
      },
      root: db.query('SELECT request_json FROM command WHERE id=?').get('runless') as {
        request_json: string;
      },
      start: db
        .query('SELECT request_json FROM command WHERE id=?')
        .get(workerRun.originCommandId) as { request_json: string },
      carrier: db
        .query('SELECT child_configuration_json FROM execution WHERE id=?')
        .get(carrier.id) as { child_configuration_json: string },
      carrierCommand: db
        .query('SELECT request_json,request_digest FROM command WHERE id=?')
        .get(carrier.originCommandId) as { request_json: string; request_digest: string },
    };
    const restore = () => {
      db.query('UPDATE run SET config_json=? WHERE id=?').run(saved.run.config_json, workerRun.id);
      db.query('UPDATE execution SET intent_json=?,parent_execution_id=? WHERE id=?').run(
        saved.tool.intent_json,
        saved.tool.parent_execution_id,
        rootTool.id,
      );
      db.query(
        'UPDATE command SET request_json=?,request_digest=?,subject_id=?,root_work_command_id=? WHERE id=?',
      ).run(
        saved.command.request_json,
        saved.command.request_digest,
        saved.command.subject_id,
        saved.command.root_work_command_id,
        rootTool.originCommandId,
      );
      db.query('UPDATE command SET request_json=? WHERE id=?').run(
        saved.root.request_json,
        'runless',
      );
      db.query('UPDATE command SET request_json=? WHERE id=?').run(
        saved.start.request_json,
        workerRun.originCommandId,
      );
      db.query('UPDATE execution SET child_configuration_json=? WHERE id=?').run(
        saved.carrier.child_configuration_json,
        carrier.id,
      );
      db.query('UPDATE command SET request_json=?,request_digest=? WHERE id=?').run(
        saved.carrierCommand.request_json,
        saved.carrierCommand.request_digest,
        carrier.originCommandId,
      );
    };
    const changedMarker = (
      change: (snapshot: McpSelectedSourceSnapshot) => void,
      coherent = false,
    ) => {
      const configuration = JSON.parse(saved.run.config_json) as Json;
      change(marker(configuration));
      db.query('UPDATE run SET config_json=? WHERE id=?').run(
        mcpCanonical(configuration),
        workerRun.id,
      );
      if (coherent) {
        const sealed = JSON.parse(saved.carrier.child_configuration_json);
        sealed.snapshot = configuration;
        const request = JSON.parse(saved.carrierCommand.request_json);
        request.childConfiguration = sealed;
        db.query('UPDATE execution SET child_configuration_json=? WHERE id=?').run(
          mcpCanonical(sealed),
          carrier.id,
        );
        db.query('UPDATE command SET request_json=?,request_digest=? WHERE id=?').run(
          mcpCanonical(request),
          createHash('sha256').update(mcpCanonical(request)).digest('hex'),
          carrier.originCommandId,
        );
      }
    };
    const corruptions = [
      () =>
        db
          .query('UPDATE execution SET intent_json=? WHERE id=?')
          .run('{"forged":true}', rootTool.id),
      () => db.query('UPDATE execution SET parent_execution_id=NULL WHERE id=?').run(rootTool.id),
      () =>
        db
          .query('UPDATE command SET subject_id=? WHERE id=?')
          .run('foreign', rootTool.originCommandId),
      () =>
        db
          .query('UPDATE command SET root_work_command_id=? WHERE id=?')
          .run('foreign', rootTool.originCommandId),
      () =>
        db
          .query('UPDATE command SET request_json=? WHERE id=?')
          .run(
            JSON.stringify({ ...JSON.parse(saved.root.request_json), input: { forged: true } }),
            'runless',
          ),
      () =>
        db.query('UPDATE command SET request_json=? WHERE id=?').run(
          JSON.stringify({
            ...JSON.parse(saved.start.request_json),
            parentExecutionId: 'foreign',
          }),
          workerRun.originCommandId,
        ),
      () =>
        changedMarker((snapshot) => {
          snapshot.scope.storeId = 'foreign';
        }),
      () =>
        changedMarker((snapshot) => {
          snapshot.servers = [{} as McpSelectedSourceSnapshot['servers'][number]];
        }, true),
      () =>
        changedMarker((snapshot) => {
          snapshot.selection.serverIds = ['foreign'];
        }, true),
      () =>
        changedMarker((snapshot) => {
          snapshot.readSet = {} as NonNullable<McpSelectedSourceSnapshot['readSet']>;
        }, true),
    ];
    try {
      for (const corrupt of corruptions) {
        restore();
        corrupt();
        let rejected: unknown;
        try {
          await sources.deriveChildSelection(await parent(), {
            present: false,
            configurations: [],
          });
        } catch (error) {
          rejected = error;
        }
        expect(rejected).toMatchObject({ code: 'mcp_source_scope_invalid' });
        expect(f.counts()).toEqual(before);
      }
    } finally {
      restore();
      db.close();
    }
    expect(
      (await sources.deriveChildSelection(await parent(), { present: false, configurations: [] }))
        .servers,
    ).toEqual([]);
    expect(f.counts()).toEqual(before);
    const cold = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      const reads = new Set([
        'getMetadata',
        'getSession',
        'getWorkspace',
        'getExecution',
        'getRun',
        'getView',
        'getCommand',
      ]);
      const host = new Proxy(f.runtime, {
        get(target, key) {
          const owner = typeof key === 'string' && reads.has(key) ? cold : target;
          const value = Reflect.get(owner, key, owner);
          return typeof value === 'function' ? value.bind(owner) : value;
        },
      });
      const restored = createMcpSourceConfiguration({
        profile: f.profile,
        userRoot: f.profile.profilePath,
        runtime: () => host,
        credentialVault: {
          async resolve() {
            throw Error('unexpected_cold_runless_mcp_credential');
          },
        },
      });
      const cursor = (await cold.getMetadata()).lastChangeCursor;
      const derived = await restored.deriveChildSelection(await parent(), {
        present: false,
        configurations: [],
      });
      expect(derived.snapshot.inheritance?.parentSnapshot).toEqual(workerSources);
      expect(derived.servers).toEqual([]);
      expect((await cold.getMetadata()).lastChangeCursor).toBe(cursor);
      expect(f.counts()).toEqual(before);
    } finally {
      await cold.close();
    }
  } finally {
    await f.close();
  }
}, 10000);

test('a runless Action cannot give a child per-Run tools absent from its actual captured directory', async () => {
  const f = await fixture();
  try {
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'runless-denied',
      request: {
        kind: 'extension.invoke',
        extensionId: 'fixture',
        actionId: 'fixture.runless',
        definitionVersion: '1',
        input: {},
      },
    });
    await f.runtime.waitForCommand('runless-denied');
    const view = await until(
      () => f.store.getView('s'),
      (value) =>
        value.executions.some(
          (item) => item.kind === 'tool' && ['failed', 'outcome_unknown'].includes(item.status),
        ),
    );
    expect(JSON.stringify(view.executions)).toContain('child_tool_scope_exceeds_parent');
    expect(f.children).toEqual([]);
    expect(f.counts().requests).toBe(0);
    expect(view.runs).toEqual([]);
    expect(existsSync(join(f.root, 'script-effect'))).toBe(false);
  } finally {
    await f.close();
  }
}, 10000);

test('real default Run and direct child keep 301 resolved Skills while unselected bad rows never gate binding; explicit bad refuses before credentials', async () => {
  const f = await fixture(false);
  try {
    const skills: Array<{ id: string; path: string; enabled?: boolean; options?: { x: boolean } }> =
      [];
    for (let i = 0; i < 301; i++) {
      const id = `many-${String(i).padStart(3, '0')}`;
      mkdirSync(join(f.workspace, id));
      writeFileSync(
        join(f.workspace, id, 'SKILL.md'),
        `---\nname: ${id}\ndescription: valid metadata\n---\nprivate-body-${i}`,
      );
      skills.push({ id, path: id });
    }
    skills.push(
      { id: 'bad', path: 'absent' },
      { id: 'disabled', path: '/outside/secret', enabled: false },
      { id: 'bad-options', path: 'many-000', options: { x: true } },
    );
    mkdirSync(join(f.workspace, 'needs'));
    writeFileSync(
      join(f.workspace, 'needs', 'SKILL.md'),
      '---\nname: needs\ndescription: missing ability\nrequired-capabilities: unavailable.tool\n---\nprivate body',
    );
    skills.push({ id: 'needs', path: 'needs' });
    writeFileSync(f.configPath, JSON.stringify({ ...f.config, skillSources: skills }));
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'explicit-bad',
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'must refuse',
        selectedSkills: ['bad-options'],
      },
    });
    const denied = await f.runtime.waitForCommand('explicit-bad');
    expect(denied.status).toBe('rejected');
    expect(JSON.stringify(denied.receipt)).toContain('unsupported_skill_options');
    expect(f.counts()).toEqual({ requests: 0, credentialReads: 0 });
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'default-many',
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'New task: delegate root',
      },
    });
    expect((await f.runtime.waitForCommand('default-many')).status).toBe('applied');
    await until(
      async () => Promise.all(['s', ...f.children].map((id) => f.store.getView(id))),
      (views) =>
        views.length === 2 && views.every((v) => v.runs.some((r) => r.status === 'completed')),
      15000,
    );
    const run = (await f.store.getView('s')).runs.at(-1)!;
    const expected = [
      'kite.skill-creator',
      'kite.skill-installer',
      ...skills.slice(0, 301).map((s) => s.id),
      'office.docx',
      'office.pdf',
      'office.pptx',
      'office.xlsx',
    ];
    expect(readSkillSelection(run.configuration)).toEqual({
      requested: null,
      resolvedIds: expected,
    });
    for (const id of f.children)
      expect(readSkillSelection((await f.store.getView(id)).runs[0]!.configuration)).toEqual({
        requested: null,
        resolvedIds: expected,
      });
    expect(f.records).toHaveLength(4);
    expect(
      f.records.every(
        (r) =>
          !JSON.stringify(r.messages).includes('many-300') &&
          !JSON.stringify(r.messages).includes('bad-options'),
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
}, 30000);

test('live skill switches preserve the built-in catalogue and reject new reads in an existing session', async () => {
  const f = await fixture(false, true);
  try {
    mkdirSync(join(f.workspace, '.kite-code'), { recursive: true });
    const project = join(f.workspace, '.kite-code', 'kite-code.jsonc');
    const personal = join(f.userRoot, 'skills', 'notes');
    mkdirSync(personal, { recursive: true });
    writeFileSync(
      join(personal, 'SKILL.md'),
      '---\nname: notes\ndescription: Personal notes\n---\nPrivate notes.',
    );
    const plugins = createAgentPluginStore(f.profile.profilePath);
    const plugin = plugins.install({
      source: 'example/guides',
      revision: '2'.repeat(40),
      files: new Map([
        [
          'plugin.json',
          Buffer.from(
            JSON.stringify({
              $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
              name: 'guides',
            }),
          ),
        ],
        [
          'skills/guide/SKILL.md',
          Buffer.from('---\nname: guide\ndescription: Plugin guide\n---\nPlugin body.'),
        ],
      ]),
    });
    const pluginId = plugins.skills('w')[0]!.id;
    const personalId = 'user-skill.notes';
    const builtin = 'kite.skill-creator';
    const set = (enabled: boolean) => {
      writeFileSync(
        f.configPath,
        JSON.stringify({
          ...f.config,
          agent: {
            skills: { mode: 'all', exclude: enabled ? [] : [builtin, personalId] },
          },
        }),
      );
      writeFileSync(
        project,
        JSON.stringify({ skillSources: [{ id: 'alpha', path: 'alpha-guide', enabled }] }),
      );
      const change = plugins.stageComponentToggle(
        plugin.id,
        plugin.revision,
        'skill',
        'guide',
        enabled,
      );
      if (change) plugins.prepareMarketplaceWithdrawal(change)();
    };
    set(true);
    let serial = 0;
    let prefix: unknown[] | undefined;
    const load = async (id: string, expected: 'failed' | 'succeeded', beforeReply?: () => void) => {
      const commandId = 'enablement-' + ++serial;
      const index = f.records.length;
      f.load(id, beforeReply);
      await f.runtime.submitCommand({
        ...f.base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'Read requested knowledge.',
        },
      });
      const command = await f.runtime.waitForCommand(commandId);
      expect(command.status).toBe('applied');
      const runId = (command.receipt as { runId: string }).runId;
      const call = (await f.store.listExecutions('s', 100)).find(
        (e) => e.runId === runId && e.definitionId === 'skills.load',
      );
      expect(call?.status).toBe(expected);
      if (expected === 'failed') expect(call?.result).toMatchObject({ content: 'skill_disabled' });
      const catalogue = f.records[index]!.messages.filter((m) =>
        /available_skills|skills_instructions/.test(JSON.stringify(m)),
      );
      expect(JSON.stringify(catalogue)).toContain(builtin);
      for (const key of [personalId, pluginId, 'alpha-guide'])
        expect(JSON.stringify(catalogue)).not.toContain(key);
      prefix ??= catalogue;
      expect(catalogue.slice(0, prefix.length)).toEqual(prefix);
    };
    await load(personalId, 'succeeded');
    const prior = f.records.at(-1)!.messages;
    const next = f.records.length;
    writeFileSync(
      join(f.workspace, 'alpha-guide', 'SKILL.md'),
      '---\nname: alpha-guide\ndescription: revised guidance\n---\nChanged',
    );
    await load('alpha', 'failed', () => set(false));
    expect(f.records[next]!.messages.slice(0, prior.length)).toEqual(prior);
    expect(JSON.stringify(f.records[next]!.messages.slice(prior.length))).not.toContain(
      'revised guidance',
    );
    for (const id of [personalId, builtin, pluginId, 'alpha']) await load(id, 'failed');
    await load('beta', 'succeeded');
    set(true);
    for (const id of [personalId, builtin, pluginId, 'alpha']) await load(id, 'succeeded');
  } finally {
    await f.close();
  }
}, 30000);

test('search_tools type skill discovers new user Skills and withdraws disabled ones without changing the sent prefix', async () => {
  const f = await fixture();
  try {
    let n = 0;
    const search = async (input: Json) => {
      f.search(input);
      const commandId = 'find-' + ++n;
      await f.runtime.submitCommand({
        ...f.base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'Find guidance.',
        },
      });
      const command = await f.runtime.waitForCommand(commandId);
      expect(command.status).toBe('applied');
      const runId = (command.receipt as { runId: string }).runId;
      const call = (await f.store.listExecutions('s', 100)).find(
        (entry) => entry.runId === runId && entry.definitionId === 'skills.search',
      );
      expect(call?.status).toBe('succeeded');
      return JSON.parse((call!.result as { content: string }).content);
    };
    const first = await search({ query: 'guidance', limit: 1 });
    expect(first).toMatchObject({
      source: 'skill_guides',
      next_step: expect.stringContaining('1–20'),
    });
    expect(first.items).toMatchObject([{ skill_id: 'alpha' }]);
    expect(first.next_cursor).toBeString();
    expect(first.items[0].source).toBe('project');
    expect((await search({ query: 'guidance', cursor: first.next_cursor })).items).toMatchObject([
      { skill_id: 'beta' },
    ]);
    expect((await search({ query: 'calendar' })).items).toEqual([]);
    const path = join(f.userRoot, 'skills', 'calendar');
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, 'SKILL.md'),
      '---\nname: calendar\ndescription: Calendar planning\n---\nSECRET_SKILL_BODY',
    );
    const page = await search({ query: 'PLANNING calendar' });
    expect(page.items).toMatchObject([
      { skill_id: 'user-skill.calendar', name: 'calendar', source: 'user' },
    ]);
    expect(JSON.stringify(page)).not.toContain('SECRET_SKILL_BODY');
    writeFileSync(
      f.configPath,
      JSON.stringify({
        ...f.config,
        agent: { skills: { mode: 'all', exclude: ['user-skill.calendar'] } },
      }),
    );
    expect((await search({ query: 'calendar' })).items).toEqual([]);
    const shared = join(f.userRoot, '..', '.agents', 'skills', 'calendar');
    mkdirSync(shared, { recursive: true });
    writeFileSync(
      join(shared, 'SKILL.md'),
      '---\nname: calendar\ndescription: Shared calendar\n---\nSECRET_SKILL_BODY',
    );
    expect((await search({ query: 'calendar' })).items).toMatchObject([
      { skill_id: 'agents-skill.calendar', name: 'calendar', source: 'user' },
    ]);
    let previous: unknown[] = [];
    for (const record of f.records) {
      expect(record.tools).toEqual(f.records[0]!.tools);
      expect(record.messages.slice(0, previous.length)).toEqual(previous);
      expect(JSON.stringify(record.messages)).not.toContain('SECRET_SKILL_BODY');
      expect(JSON.stringify(record.messages)).not.toContain('<available_skills');
      previous = record.messages;
    }
    expect(JSON.stringify(f.records[0]!.tools)).not.toContain('search_skills');
    expect(JSON.stringify(f.records[0]!.tools)).toContain('search_tools');
    expect(JSON.stringify(f.records[0]!.messages)).not.toContain('alpha-guide');
    expect(JSON.stringify(f.records[1]!.messages)).toContain('alpha-guide');
  } finally {
    await f.close();
  }
}, 20000);

test('search_tools explicitly inspects project Skill aliases without admitting or exposing other Skills', async () => {
  const f = await fixture();
  try {
    const personal = join(f.userRoot, 'skills', 'private-catalogue');
    mkdirSync(personal, { recursive: true });
    writeFileSync(
      join(personal, 'SKILL.md'),
      '---\nname: private-catalogue\ndescription: SECRET_DESCRIPTION\n---\nSECRET_BODY',
    );
    mkdirSync(join(f.workspace, 'pinned'));
    writeFileSync(
      join(f.workspace, 'pinned', 'SKILL.md'),
      '---\nname: pinned\ndescription: wrong version\n---\nPINNED_BODY',
    );
    symlinkSync(
      join(f.workspace, 'alpha-guide'),
      join(f.workspace, 'shared'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    writeFileSync(
      f.configPath,
      JSON.stringify({
        ...f.config,
        skillSources: [
          { id: 'first-pinned', path: 'alpha-guide', digest: 'f'.repeat(64) },
          { id: 'later-alias', path: 'shared' },
          { id: 'independent', path: 'alpha' },
          { id: 'off', path: 'missing-disabled', enabled: false },
          { id: 'broken-alias', path: 'missing' },
          { id: 'locked', path: 'pinned', digest: 'f'.repeat(64) },
          { id: 'outside', path: personal },
        ],
      }),
    );
    let n = 0;
    const search = async (input: Json, state: 'succeeded' | 'failed' = 'succeeded') => {
      f.search(input);
      const commandId = `inspect-${++n}`;
      await f.runtime.submitCommand({
        ...f.base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'Inspect project Skill aliases and their status.',
        },
      });
      const command = await f.runtime.waitForCommand(commandId);
      expect(command.status).toBe('applied');
      const runId = (command.receipt as { runId: string }).runId;
      const call = (await f.store.listExecutions('s', 100)).find(
        (entry) => entry.runId === runId && entry.definitionId === 'skills.search',
      );
      expect(call?.status).toBe(state);
      const result = (call!.result as { content: string }).content;
      return state === 'succeeded' ? JSON.parse(result) : result;
    };
    const exactPage = await search({ inspect: 'project' });
    expect(exactPage).toEqual({
      source: 'project_skill_diagnostics',
      items: [
        {
          scope: 'project',
          alias: 'broken-alias',
          state: 'unavailable',
          reason: 'skill_unavailable',
        },
        {
          scope: 'project',
          alias: 'first-pinned',
          state: 'unavailable',
          reason: 'duplicate_skill_location',
        },
        { scope: 'project', alias: 'independent', state: 'available', reason: null },
        {
          scope: 'project',
          alias: 'later-alias',
          state: 'unavailable',
          reason: 'duplicate_skill_location',
        },
        {
          scope: 'project',
          alias: 'locked',
          state: 'unavailable',
          reason: 'skill_version_changed',
        },
        { scope: 'project', alias: 'off', state: 'disabled', reason: null },
      ],
      next_cursor: null,
    });
    const first = await search({ inspect: 'project', limit: 1 });
    expect(first.items).toEqual(exactPage.items.slice(0, 1));
    expect((await search({ inspect: 'project', cursor: first.next_cursor })).items).toEqual(
      exactPage.items.slice(1),
    );
    expect(await search({ cursor: first.next_cursor }, 'failed')).toBe(
      'skill_search_cursor_invalid',
    );
    expect((await search({ inspect: 'project', query: 'PINNED' })).items).toEqual([
      exactPage.items[1],
    ]);
    const ordinary = await search({ query: 'guidance' });
    expect(ordinary).toMatchObject({
      source: 'skill_guides',
      items: [{ skill_id: 'independent' }],
    });
    expect(ordinary.items).toHaveLength(1);
    expect(JSON.stringify(f.records[0]!.tools)).toContain('"inspect"');
    expect(JSON.stringify(f.records.map(({ messages }) => messages))).not.toContain('PINNED_BODY');
    f.load('later-alias');
    const loadCommand = 'inspect-no-load';
    await f.runtime.submitCommand({
      ...f.base,
      commandId: loadCommand,
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'Try loading the unavailable alias.',
      },
    });
    const loadReceipt = await f.runtime.waitForCommand(loadCommand);
    const loadRunId = (loadReceipt.receipt as { runId: string }).runId;
    const load = (await f.store.listExecutions('s', 100)).find(
      (entry) => entry.runId === loadRunId && entry.definitionId === 'skills.load',
    );
    expect(load?.status).toBe('failed');
    expect(existsSync(join(f.workspace, '..', 'script-effect'))).toBe(false);
  } finally {
    await f.close();
  }
}, 20000);

test('desktop reports an installed disabled project Skill without exposing or loading it', async () => {
  const f = await fixture(false, true);
  try {
    const folder = join(f.workspace, '.kite-code');
    const projectSkill = join(folder, 'skills', 'paused');
    const personal = join(f.userRoot, 'skills', 'personal-skill');
    mkdirSync(projectSkill, { recursive: true });
    mkdirSync(personal, { recursive: true });
    writeFileSync(
      join(projectSkill, 'SKILL.md'),
      '---\nname: paused\ndescription: Project instructions\n---\nPAUSED_SKILL_BODY',
    );
    writeFileSync(
      join(personal, 'SKILL.md'),
      '---\nname: personal-skill\ndescription: User instructions\n---\nPERSONAL_SKILL_BODY',
    );
    writeFileSync(
      join(folder, 'kite-code.jsonc'),
      JSON.stringify({
        skillSources: [{ id: 'paused', path: '.kite-code/skills/paused', enabled: false }],
      }),
    );
    const invoke = async (commandId: string, definitionId: 'skills.load' | 'skills.search') => {
      await f.runtime.submitCommand({
        ...f.base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'Check workspace Skill availability.',
        },
      });
      const receipt = await f.runtime.waitForCommand(commandId);
      expect(receipt.status).toBe('applied');
      const { runId } = receipt.receipt as { runId: string };
      const execution = (await f.store.listExecutions('s', 100)).find(
        (entry) => entry.runId === runId && entry.definitionId === definitionId,
      );
      expect(execution).toBeDefined();
      return {
        status: execution!.status,
        content: (execution!.result as { content: string }).content,
      };
    };
    f.search({ inspect: 'project' });
    const diagnostic = await invoke('diagnose-paused', 'skills.search');
    expect(diagnostic.status).toBe('succeeded');
    expect(JSON.parse(diagnostic.content)).toEqual({
      source: 'project_skill_diagnostics',
      items: [
        { scope: 'project', alias: 'alpha', state: 'available', reason: null },
        { scope: 'project', alias: 'beta', state: 'available', reason: null },
        { scope: 'project', alias: 'paused', state: 'disabled', reason: null },
      ],
      next_cursor: null,
    });

    f.search({});
    const ordinary = await invoke('search-paused', 'skills.search');
    expect(ordinary.status).toBe('succeeded');
    const ids = JSON.parse(ordinary.content).items.map(
      ({ skill_id }: { skill_id: string }) => skill_id,
    );
    expect(ids).not.toContain('paused');
    expect(ids).not.toContain('project-skill.paused');
    expect(ids).toContain('user-skill.personal-skill');

    f.load('paused');
    const load = await invoke('load-paused', 'skills.load');
    expect(load).toEqual({ status: 'failed', content: 'skill_disabled' });
    expect(JSON.stringify(f.records)).not.toContain('PAUSED_SKILL_BODY');
  } finally {
    await f.close();
  }
}, 20000);

test('Desktop refreshes implicit project skills on demand without expanding a sealed selection', async () => {
  const f = await fixture(false, true);
  try {
    let n = 0;
    async function read(id: string, search?: Json, selectedSkills?: string[]) {
      const commandId = 'new-project-skill-' + ++n;
      const install = () => {
        const folder = join(f.workspace, '.kite-code', 'skills', id);
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(folder, 'SKILL.md'),
          `---\nname: ${id}\ndescription: Project guide\n---\nBODY_${id}`,
        );
      };
      if (search) f.search(search, install);
      else f.load(id, install);
      await f.runtime.submitCommand({
        ...f.base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'Read project guidance.',
          ...(selectedSkills ? { selectedSkills } : {}),
        },
      });
      const command = await f.runtime.waitForCommand(commandId);
      const runId = (command.receipt as { runId: string }).runId;
      const run = await f.store.getRun(runId);
      expect(run?.status, run?.reason ?? '').toBe('completed');
      expect(readSkillSelection(run!.configuration)?.resolvedIds).not.toContain(id);
      return (await f.store.listExecutions('s', 100)).find(
        (e) => e.runId === runId && e.kind === 'tool',
      );
    }
    expect(await read('fresh-guide')).toMatchObject({
      status: 'succeeded',
      result: { content: expect.stringContaining('BODY_fresh-guide') },
    });
    for (const inspect of [false, true]) {
      const query = inspect ? 'fresh-diagnostic' : 'fresh-search';
      const call = await read(query, { query, ...(inspect ? { inspect: 'project' } : {}) });
      expect(call?.status).toBe('succeeded');
      expect(JSON.parse((call!.result as { content: string }).content).items).toMatchObject([
        inspect
          ? { scope: 'project', alias: query, state: 'available' }
          : { source: 'project', skill_id: query },
      ]);
    }
    expect(await read('restricted-guide', undefined, ['beta'])).toMatchObject({
      status: 'failed',
      result: { content: 'skill_not_discovered' },
    });
    const folder = join(f.workspace, '.kite-code', 'skills', 'replaced');
    const save = (text: string) =>
      writeFileSync(
        join(folder, 'SKILL.md'),
        `---\nname: replaced\ndescription: Guide\n---\n${text}`,
      );
    f.search({ query: 'replaced' }, () => {
      mkdirSync(folder);
      save('INITIAL');
      f.load('replaced', () => save('CHANGED'));
    });
    await f.runtime.submitCommand({
      ...f.base,
      commandId: 'replace-guide',
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'Read project guidance.',
      },
    });
    const result = await f.runtime.waitForCommand('replace-guide');
    const replaced = (await f.store.listExecutions('s', 100)).filter(
      (e) => e.runId === (result.receipt as { runId: string }).runId && e.kind === 'tool',
    );
    expect(replaced.map((e) => e.status)).toEqual(['succeeded', 'failed']);
    expect(replaced[1]?.result).toMatchObject({ content: 'skill_version_changed' });
    writeFileSync(
      f.configPath,
      JSON.stringify({
        ...f.config,
        skillSources: [
          ...f.config.skillSources,
          { id: 'locked-alias', path: '.kite-code/skills/reserved', enabled: false },
        ],
      }),
    );
    expect(await read('reserved')).toMatchObject({
      status: 'failed',
      result: { content: 'skill_not_discovered' },
    });
  } finally {
    await f.close();
  }
}, 20000);

for (const first of ['search', 'explicit load'] as const)
  test(`a project Skill keeps its original version after ${first} until the next Run`, async () => {
    const f = await fixture(false, true);
    try {
      const dir = join(f.workspace, '.kite-code', 'skills', 'guide');
      mkdirSync(dir, { recursive: true });
      const save = (body: string) =>
        writeFileSync(
          join(dir, 'SKILL.md'),
          `---\nname: guide\ndescription: Project guide\n---\n${body}`,
        );
      async function run(commandId: string) {
        await f.runtime.submitCommand({
          ...f.base,
          commandId,
          request: {
            kind: 'run.start',
            modelId: routeId('test', 'parent'),
            content: 'Read project guidance.',
            ...(first === 'explicit load' ? { selectedSkills: ['guide', 'beta'] } : {}),
          },
        });
        const command = await f.runtime.waitForCommand(commandId);
        const runId = (command.receipt as { runId: string }).runId;
        expect((await f.store.getRun(runId))?.status).toBe('completed');
        return (await f.store.listExecutions('s', 100))
          .filter((e) => e.runId === runId && e.kind === 'tool')
          .map(({ definitionId, status, input, result }) => ({
            definitionId,
            status,
            input,
            result,
          }));
      }
      save('ORIGINAL_GUIDE');
      const replaceBeforeLoad = () =>
        f.load('guide', () => {
          save('UPDATED_GUIDE');
          f.search({ query: 'project guide' }, () => f.load('beta'));
        });
      if (first === 'search') f.search({ query: 'project guide' }, replaceBeforeLoad);
      else f.load('guide', replaceBeforeLoad);
      const tools = await run('initial');
      expect(tools).toMatchObject([
        { status: 'succeeded', definitionId: first === 'search' ? 'skills.search' : 'skills.load' },
        {
          status: 'failed',
          definitionId: 'skills.load',
          result: { content: 'skill_version_changed' },
        },
        { status: 'succeeded', definitionId: 'skills.search' },
        { status: 'succeeded', definitionId: 'skills.load', input: { id: 'beta' } },
      ]);
      expect(JSON.parse((tools[2]!.result as { content: string }).content).items).toEqual([]);
      expect(JSON.stringify(f.records)).not.toContain('UPDATED_GUIDE');
      if (first === 'explicit load')
        expect(JSON.stringify(f.records.at(-1))).toContain('ORIGINAL_GUIDE');
      f.load('guide');
      expect(await run('next')).toMatchObject([
        { status: 'succeeded', result: { content: expect.stringContaining('UPDATED_GUIDE') } },
      ]);
      expect(JSON.stringify(f.records.at(-1))).toContain('UPDATED_GUIDE');
    } finally {
      await f.close();
    }
  }, 20000);

test('removing an explicitly loaded Skill lets the loop handle a failed reload', async () => {
  const f = await fixture(false, true);
  try {
    const dir = join(f.workspace, '.kite-code', 'skills', 'guide');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'SKILL.md'),
      '---\nname: guide\ndescription: Project guide\n---\nPROJECT_BODY',
    );
    f.load('guide', () => f.load('guide', () => rmSync(dir, { recursive: true })));
    const commandId = 'reload-deleted';
    await f.runtime.submitCommand({
      ...f.base,
      commandId,
      request: {
        kind: 'run.start',
        modelId: routeId('test', 'parent'),
        content: 'Read guidance twice.',
        selectedSkills: ['guide'],
      },
    });
    const command = await f.runtime.waitForCommand(commandId);
    const { runId } = command.receipt as { runId: string };
    const run = await f.store.getRun(runId);
    expect(run?.status, run?.reason ?? '').toBe('completed');
    const loads = (await f.store.listExecutions('s', 100)).filter(
      (e) => e.runId === runId && e.definitionId === 'skills.load',
    );
    expect(loads.map((e) => e.status)).toEqual(['succeeded', 'failed']);
    expect(f.records).toHaveLength(3);
  } finally {
    await f.close();
  }
}, 15000);

test('Desktop discovers project skills next turn and tolerates removal during unrelated work', async () => {
  const f = await fixture(false, true);
  try {
    const dir = join(f.workspace, '.kite-code', 'skills', 'guide');
    const file = join(dir, 'SKILL.md');
    const install = () => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, '---\nname: guide\ndescription: Project guide\n---\nPROJECT_BODY');
    };
    let n = 0;
    async function load(id: string, change?: () => void) {
      const commandId = 'guide-' + ++n;
      f.load(id, change);
      await f.runtime.submitCommand({
        ...f.base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'Read guidance.',
        },
      });
      const command = await f.runtime.waitForCommand(commandId);
      const runId = (command.receipt as { runId: string }).runId;
      const run = await f.store.getRun(runId);
      expect(run?.status, run?.reason ?? '').toBe('completed');
      const tool = (await f.store.listExecutions('s', 100)).find(
        (e) => e.runId === runId && e.definitionId === 'skills.load',
      );
      return tool;
    }
    expect(await load('beta', install)).toMatchObject({ status: 'succeeded' });
    expect(await load('guide')).toMatchObject({
      status: 'succeeded',
      result: { content: expect.stringContaining('PROJECT_BODY') },
    });
    expect(await load('beta', () => rmSync(file))).toMatchObject({ status: 'succeeded' });
    expect((await load('guide'))?.status).toBe('failed');
  } finally {
    await f.close();
  }
}, 20000);

test('shared Skill changes during a model turn preserve prior messages, tool results and definitions', async () => {
  const f = await fixture();
  try {
    const shared = join(f.userRoot, '..', '.agents', 'skills', 'guide');
    mkdirSync(shared, { recursive: true });
    const file = join(shared, 'SKILL.md');
    const write = (marker: string) =>
      writeFileSync(file, `---\nname: guide\ndescription: Synthetic guide\n---\n${marker}`);
    const id = 'agents-skill.guide';
    let n = 0;
    const load = async (skill: string, beforeReply?: () => void) => {
      const commandId = `prefix-${++n}`;
      const start = f.records.length;
      f.load(skill, beforeReply);
      await f.runtime.submitCommand({
        ...f.base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('test', 'parent'),
          content: 'Read guidance.',
        },
      });
      const command = await f.runtime.waitForCommand(commandId);
      expect(command.status).toBe('applied');
      expect(f.records.length).toBe(start + 2);
      return JSON.stringify(f.records.at(-1)!.messages.slice(f.records[start]!.messages.length));
    };
    write('SHARED_ORIGINAL');
    expect(await load(id)).toContain('SHARED_ORIGINAL');
    expect(await load('beta', () => write('SHARED_REVISED'))).not.toContain('SHARED_REVISED');
    expect(await load(id)).toContain('SHARED_REVISED');
    await load('beta', () => rmSync(file));
    let previous: unknown[] = [];
    for (const record of f.records) {
      expect(record.tools).toEqual(f.records[0]!.tools);
      expect(record.messages.slice(0, previous.length)).toEqual(previous);
      previous = record.messages;
    }
  } finally {
    await f.close();
  }
}, 15000);
