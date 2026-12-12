import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentRuntime } from '@kite-ai/agent';
import { createProfileBackup } from '@kite-ai/agent/maintenance';
import type { McpPublicationCarrier } from '@kite-ai/agent/mcp';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { semanticDigest } from '../../../../packages/agent/src/json';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import {
  type MarketplacePublicationRequest,
  marketplacePublicationPath,
} from '../../src/marketplace-publication';
import {
  assembleProcessService,
  ProcessServiceCleanupError,
  type ProcessServiceOptions,
} from '../../src/process-service';

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows desktop assembly propagates Shell preparation failures before opening the Store',
  () => {
    const root = temporaryDirectory('kite-desktop-shell-startup-');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
    const startup = {
      profile: {
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        profileAccessKey: profile.profileAccessKey,
      },
      instanceId: 'shell-startup',
      buildId: 'fixture',
      token: 'a'.repeat(64),
      windowsDesktop: true,
    };
    const code = `
import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
const jobs = await import('@kite-ai/agent/jobs/shell');
const failure = Error('windows_shell_asset_changed');
const choices = [];
mock.module('@kite-ai/agent/jobs/shell', () => ({
  ...jobs,
  async windowsShellAssets(_stateRoot, preference) {
    choices.push(preference);
    throw failure;
  },
}));
const { assembleProcessService } = await import(${JSON.stringify(new URL('../../src/process-service.ts', import.meta.url).href)});
await assert.rejects(async () => {
  const service = await assembleProcessService(${JSON.stringify(startup)});
  await service.close();
}, (error) => error === failure);
assert.deepEqual(choices, ['auto']);
assert.equal(existsSync(${JSON.stringify(profile.databasePath)}), false);
`;
    try {
      const child = spawnSync(process.execPath, ['--eval', code], {
        cwd: import.meta.dir,
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
      });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  15000,
);

for (const unavailable of [false, true])
  test(`common process assembly preserves selected identity and ${unavailable ? 'unavailable diagnostics' : 'cold Store'} without Model calls`, async () => {
    const root = temporaryDirectory('kite-process-assembly-');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
    const corrupt = 'deliberately not SQLite';
    if (unavailable) {
      privateDirectory(profile.profilePath);
      writeFileSync(profile.databasePath, corrupt, { mode: 0o600 });
    }
    let configurations = 0,
      models = 0,
      hooks = 0;
    let service: Awaited<ReturnType<typeof assembleProcessService>> | undefined;
    const startup = {
      profile: {
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        profileAccessKey: profile.profileAccessKey,
      },
      instanceId: 'assembly',
      buildId: 'fixed',
      token: 'a'.repeat(64),
    };
    let options: ProcessServiceOptions;
    const configure = () => {
      options.beforeResourceClose = async () => {
        throw Error('late_hook_must_not_replace_first');
      };
      configurations++;
      const fixed = createFixedModel([]);
      return {
        modelId: 'fixed',
        model: {
          async *stream(...args: Parameters<typeof fixed.stream>) {
            models++;
            yield* fixed.stream(...args);
          },
        },
      };
    };
    try {
      expect(
        await assembleProcessService(
          { ...startup, profile: { ...startup.profile, profileAccessKey: '0'.repeat(64) } },
          { configure },
        ).catch((error) => error),
      ).toMatchObject({ message: 'profile_identity_mismatch' });
      expect(configurations).toBe(0);
      options = {
        configure,
        async beforeResourceClose() {
          hooks++;
        },
      };
      service = await assembleProcessService(startup, options);
      expect(service.bootstrap).toMatchObject({
        instanceId: 'assembly',
        buildId: 'fixed',
        profile: { dataRoot: profile.dataRoot, name: 'test', accessKey: profile.profileAccessKey },
        dataAvailability: unavailable ? 'unavailable' : 'available',
      });
      const headers = { authorization: `Bearer ${service.bootstrap.token}` };
      const state = await (await fetch(`${service.endpoint}/v1/lifecycle`, { headers })).json();
      expect(state).toMatchObject({
        state: 'accepting',
        busy: false,
        dataAvailability: unavailable ? 'unavailable' : 'available',
      });
      expect((await fetch(`${service.endpoint}/v1/workspaces`, { headers })).status).toBe(
        unavailable ? 503 : 200,
      );
      const first = service.close();
      expect(service.close()).toBe(first);
      await first;
      await service.closedPromise;
      expect(hooks).toBe(1);
      expect(configurations).toBe(1);
      expect(models).toBe(0);
      if (unavailable) expect(readFileSync(profile.databasePath, 'utf8')).toBe(corrupt);
    } finally {
      await service?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

for (const failedCleanup of [false, true])
  test(`failed process HTTP assembly ${failedCleanup ? 'marks actual unconfirmed cleanup and retains profile use' : 'preserves original error after successful cleanup'}`, async () => {
    const root = temporaryDirectory('kite-process-cleanup-');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
    const originalError = Error('fixture_private_initial_error');
    const cleanupError = Error('fixture_private_cleanup_error');
    let runtime: AgentRuntime | undefined;
    let error: unknown;
    try {
      error = await assembleProcessService(
        {
          profile: {
            dataRoot: profile.dataRoot,
            profile: profile.profile,
            profileAccessKey: profile.profileAccessKey,
          },
          instanceId: 'cleanup',
          buildId: 'fixed',
          token: 'a'.repeat(64),
        },
        {
          configure() {
            return {
              modelId: 'fixed',
              model: createFixedModel([]),
              configurationManagement(value) {
                runtime = value!;
                if (failedCleanup) {
                  const begin = runtime.tryBeginShutdown.bind(runtime);
                  runtime.tryBeginShutdown = (mode, options) =>
                    begin(mode, {
                      ...options,
                      async beforeResourceClose() {
                        throw cleanupError;
                      },
                    });
                }
                throw originalError;
              },
            };
          },
        },
      ).catch((error) => error);
      expect(runtime).toBeDefined();
      if (failedCleanup) {
        expect(error).toBeInstanceOf(ProcessServiceCleanupError);
        expect(error).toMatchObject({
          code: 'process_service_cleanup_unconfirmed',
          phase: 'http_assembly',
        });
        expect(JSON.stringify(error)).toBe(
          '{"code":"process_service_cleanup_unconfirmed","phase":"http_assembly"}',
        );
        expect(runtime!.getLifecycleState().state).toBe('drain_failed');
        expect((await runtime!.getMetadata()).storeId).toBeString();
        expect(await runtime!.close().catch((error) => error)).toBe(cleanupError);
        expect(
          await createProfileBackup({ profile, destinationRoot: join(root, 'backup') }).catch(
            (error) => error,
          ),
        ).toMatchObject({ code: 'owner_busy' });
      } else {
        expect(error).toBe(originalError);
        expect(runtime!.getLifecycleState().state).toBe('closed');
        const backup = await createProfileBackup({
          profile,
          destinationRoot: join(root, 'backup'),
        });
        expect(backup.manifest.source.storeId).toBeString();
      }
    } finally {
      if (error instanceof ProcessServiceCleanupError) {
        // Exact owned fixed-model fixture only; production retained these original resources.
        const retained = error.cause as {
          resources: {
            artifacts?: { close(): Promise<void> };
            store?: { close(): Promise<void> };
            workspaceSerialLocks?: { close(): Promise<void> };
          };
        };
        await retained.resources.artifacts?.close();
        await retained.resources.store?.close();
        await retained.resources.workspaceSerialLocks?.close();
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

test('Runtime construction failure closes original SQLite and Artifact owners and preserves its original error', async () => {
  const root = temporaryDirectory('kite-process-construction-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  try {
    const error = await assembleProcessService(
      {
        profile: {
          dataRoot: profile.dataRoot,
          profile: profile.profile,
          profileAccessKey: profile.profileAccessKey,
        },
        instanceId: 'construction',
        buildId: 'fixed',
        token: 'a'.repeat(64),
      },
      {
        configure() {
          return {
            modelId: 'fixed',
            model: createFixedModel([]),
            extensions: [
              { id: 'duplicate', version: '1', apiMajor: 1 },
              { id: 'duplicate', version: '1', apiMajor: 1 },
            ],
          };
        },
      },
    ).catch((error) => error);
    expect(error).toMatchObject({ code: 'extension_definition_conflict' });
    expect(error).not.toBeInstanceOf(ProcessServiceCleanupError);
    const backup = await createProfileBackup({ profile, destinationRoot: join(root, 'backup') });
    expect(backup.manifest.source.storeId).toBeString();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SQLite Worker construction failure preserves safe diagnostics and allows maintenance before cold original Store access', async () => {
  const root = temporaryDirectory('kite-process-worker-construction-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const NativeWorker = globalThis.Worker;
  const originalError = Error('fixture_private_worker_construction_error');
  let attempts = 0,
    models = 0;
  const UnavailableWorker = new Proxy(NativeWorker, {
    construct() {
      attempts++;
      throw originalError;
    },
  });
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let service: Awaited<ReturnType<typeof assembleProcessService>> | undefined;
  try {
    store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: 'file:///worker-construction-fixture',
      name: 'original workspace',
    });
    await store.createSession({
      expectedStoreId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      subjectId: 'user',
      title: 'original session',
    });
    const originalView = await store.getView('s');
    const metadata = await store.getMetadata();
    await store.close();
    store = undefined;
    const originalBytes = readFileSync(profile.databasePath);
    globalThis.Worker = UnavailableWorker;
    expect(await openSqliteStore(profile).catch((error) => error)).toBe(originalError);
    expect(attempts).toBe(1);

    const fixed = createFixedModel([]);
    service = await assembleProcessService(
      {
        profile: {
          dataRoot: profile.dataRoot,
          profile: profile.profile,
          profileAccessKey: profile.profileAccessKey,
        },
        instanceId: 'worker-construction',
        buildId: 'fixed',
        token: 'a'.repeat(64),
      },
      {
        configure() {
          return {
            modelId: 'fixed',
            model: {
              async *stream(...args: Parameters<typeof fixed.stream>) {
                models++;
                yield* fixed.stream(...args);
              },
            },
          };
        },
      },
    );
    expect(attempts).toBe(2);
    expect(service.bootstrap).toMatchObject({
      instanceId: 'worker-construction',
      buildId: 'fixed',
      profile: { dataRoot: profile.dataRoot, name: 'test', accessKey: profile.profileAccessKey },
      dataAvailability: 'unavailable',
    });
    const headers = { authorization: `Bearer ${service.bootstrap.token}` };
    const lifecycle = await (await fetch(`${service.endpoint}/v1/lifecycle`, { headers })).json();
    expect(lifecycle).toMatchObject({
      state: 'accepting',
      busy: false,
      dataAvailability: 'unavailable',
    });
    expect(JSON.stringify(lifecycle)).not.toContain(originalError.message);
    const response = await fetch(`${service.endpoint}/v1/workspaces`, { headers });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'data_unavailable' });

    // Real maintenance takes the same Profile EX while diagnostic HTTP is still accepting.
    const backup = await createProfileBackup({ profile, destinationRoot: join(root, 'backup') });
    expect(backup.manifest.source.storeId).toBe(metadata.storeId);
    expect(readFileSync(profile.databasePath)).toEqual(originalBytes);
    expect(attempts).toBe(2);
    await service.close();
    await service.closedPromise;
    service = undefined;
    globalThis.Worker = NativeWorker;

    store = await openSqliteStore({ ...profile, mode: 'readonly' });
    expect(await store.getMetadata()).toEqual(metadata);
    expect(await store.getView('s')).toEqual(originalView);
    expect(models).toBe(0);
  } finally {
    globalThis.Worker = NativeWorker;
    await service?.close();
    await store?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('paired plugin switches and removal publish during a Run without cancelling it', async () => {
  const root = temporaryDirectory('kite-market-skill-switch-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const peer = await openSqliteStore(profile);
  let service: Awaited<ReturnType<typeof assembleProcessService>> | undefined;
  try {
    const { storeId: expectedStoreId } = await peer.getMetadata();
    const workspaceId = 'active-workspace';
    const sessionId = 'active-session';
    const scope = { expectedStoreId, sessionId, subjectId: 'fixture-peer' };
    await peer.createWorkspace({
      expectedStoreId,
      id: workspaceId,
      rootUri: 'file:///owned',
      name: 'Owned',
    });
    await peer.createSession({ ...scope, commandId: 'create', workspaceId, title: 'Keep running' });
    const owner = (await peer.acquireSessionOwner(sessionId, 'other-process'))!;
    const plugins = createAgentPluginStore(profile.profilePath);
    const install = (name: string, mcp: boolean) => {
      const files = new Map([
        [
          'plugin.json',
          Buffer.from(
            JSON.stringify({
              $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
              name,
            }),
          ),
        ],
        [
          `skills/${name}/SKILL.md`,
          Buffer.from(
            `---\nname: ${name}\ndescription: Read test notes\n---\nOriginal skill bytes.\n`,
          ),
        ],
      ]);
      if (mcp)
        files.set(
          'mcp.json',
          Buffer.from(
            '{"$schema":"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json","mcpServers":{"docs":{"type":"streamable-http","url":"https://mcp.example.com/tools"}}}',
          ),
        );
      return plugins.install({
        source: 'https://github.com/example/market',
        revision: '1'.repeat(40),
        files,
        marketplace: { entryId: `git:${name}`, options: {} },
      });
    };
    const skillOnly = install('skill-only', false);
    const mixed = install('mixed', true);
    const originalMcp = plugins.mcpSources(workspaceId);
    const originalSkills = plugins.skills(workspaceId);
    const sealed = originalSkills.map(({ id, pluginSnapshotPath, digest }) => ({
      id,
      path: pluginSnapshotPath!,
      digest: digest!,
    }));
    service = await assembleProcessService(
      {
        profile: {
          dataRoot: profile.dataRoot,
          profile: profile.profile,
          profileAccessKey: profile.profileAccessKey,
        },
        instanceId: 'skill-switch',
        buildId: 'fixed',
        token: 'a'.repeat(64),
        windowsDesktop: true,
      },
      { configure: () => ({ modelId: 'fixed', model: createFixedModel([]) }) },
    );
    const endpoint = new URL(marketplacePublicationPath, service.endpoint);
    const token = service.bootstrap.token;
    const submit = (plan: object) =>
      fetch(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...plan, expectedStoreId }),
      });
    const commandId = 'keep-running';
    await peer.acceptCommand({
      ...scope,
      commandId,
      request: { kind: 'run.start', content: 'Keep going' },
    });
    const run = await peer.startRun({ expectedStoreId, owner, commandId, configuration: {} });
    expect(run.isActive).toBe(true);

    const disable = plugins.stageMarketplaceWithdrawal(skillOnly.id, 'disable')!;
    const response = await submit(disable);
    expect(response.status, await response.text()).toBe(204);
    expect((await submit(disable)).status).toBe(409);
    const component = plugins.stageComponentToggle(
      mixed.id,
      mixed.revision,
      'skill',
      'mixed',
      false,
    )!;
    expect((await submit(component)).status).toBe(204);
    expect(plugins.skills(workspaceId)).toEqual([]);
    expect(plugins.skills('future-workspace')).toEqual([]);
    expect(plugins.recoverSkills(sealed)).toEqual(originalSkills);
    expect(plugins.mcpSources(workspaceId)).toEqual(originalMcp);
    expect(plugins.list().find(({ id }) => id === skillOnly.id)?.enabled).toBe(false);

    const mcp = (enabled: boolean) =>
      plugins.stageComponentToggle(mixed.id, mixed.revision, 'mcp', 'docs', enabled)!;
    expect((await submit(mcp(false))).status).toBe(204);
    expect(plugins.mcpSources(workspaceId)).toEqual([]);
    expect((await submit(mcp(true))).status).toBe(204);
    expect(plugins.mcpSources(workspaceId)).toEqual(originalMcp);
    expect((await submit(plugins.stageMarketplaceWithdrawal(mixed.id, 'disable')!)).status).toBe(
      204,
    );
    expect(plugins.list().find(({ id }) => id === mixed.id)?.enabled).toBe(false);
    expect(plugins.mcpSources(workspaceId)).toEqual([]);
    const removal = plugins.stageMarketplaceWithdrawal(skillOnly.id, 'remove', false);
    if (removal?.kind !== 'remove') throw Error('expected_marketplace_removal');
    const removed = await submit(removal);
    expect(removed.status, await removed.text()).toBe(204);
    plugins.finishMarketplaceRemoval(removal);
    expect(plugins.marketplaceRegistration('git:skill-only')).toEqual({ state: 'absent' });
    expect((await peer.getRun(run.id))?.isActive).toBe(true);
  } finally {
    await service?.close();
    await peer.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('paired Marketplace withdrawal stops the original connection and preserves work admitted during the stop', async () => {
  const root = temporaryDirectory('kite-market-withdraw-race-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const peer = await openSqliteStore(profile);
  const retirementEntered = Promise.withResolvers<void>();
  const allowRetirement = Promise.withResolvers<void>();
  let service: Awaited<ReturnType<typeof assembleProcessService>> | undefined;
  let pendingWithdrawal: Promise<Response> | undefined;
  try {
    const { storeId: expectedStoreId } = await peer.getMetadata();
    const workspaceId = 'publication-race';
    const sessionId = 'connection-owner';
    const scope = { expectedStoreId, sessionId, subjectId: 'fixture-peer' };
    await peer.createWorkspace({
      expectedStoreId,
      id: workspaceId,
      rootUri: 'file:///owned',
      name: 'Owned',
    });
    await peer.createSession({
      ...scope,
      commandId: 'create',
      workspaceId,
      title: 'Original owner',
    });
    const owner = (await peer.acquireSessionOwner(sessionId, 'withdrawal-peer'))!;
    const plugins = createAgentPluginStore(profile.profilePath);
    const entryId = 'git:original';
    const plugin = plugins.install({
      source: 'https://github.com/example/market',
      revision: '1'.repeat(40),
      files: new Map([
        [
          'plugin.json',
          Buffer.from(
            '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"original"}',
          ),
        ],
        [
          'mcp.json',
          Buffer.from(
            '{"$schema":"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json","mcpServers":{"docs":{"type":"streamable-http","url":"https://mcp.example.com/tools"}}}',
          ),
        ],
      ]),
      marketplace: { entryId, options: {} },
    });
    const source = plugins.mcpSources(workspaceId)[0]!;
    const serverId = managedPluginMcpServerId(plugin.id, source.name);
    const configDigest = 'a'.repeat(64);
    const commandId = 'connect';
    const parentExecutionId = 'connect-action';
    const extensionId = 'builtin.mcp';
    const actionId = 'mcp.connect';
    const definitionVersion = '1';
    const definitionId = 'mcp.source.connection';
    const input = { serverId, key: 'original' };
    const jobInput = { ...input, configDigest, originStoreId: expectedStoreId };
    await peer.acceptCommand({
      ...scope,
      commandId,
      request: { kind: 'extension.invoke', extensionId, actionId, definitionVersion, input },
    });
    const decision = {
      kind: 'action_decision' as const,
      commandId,
      extensionId,
      actionId,
      definitionVersion,
      preparedDigest: await semanticDigest(input),
    };
    const write = { expectedStoreId, owner };
    await peer.planAction({
      ...write,
      commandId,
      executionId: parentExecutionId,
      extensionId,
      definitionId: `${extensionId}/${actionId}`,
      definitionVersion,
      input,
      decisionSource: decision,
    });
    const dispatch = async (executionId: string, value: Record<string, string>) =>
      peer.markDispatching({
        ...write,
        executionId,
        authorization: {
          allowed: true,
          revision: '0',
          definitionVersion,
          inputDigest: await semanticDigest(value),
        },
        requirements: [],
        freshness: { checked: true, source: decision },
      });
    await dispatch(parentExecutionId, input);
    const operation = await peer.ensureOperation({
      ...write,
      sessionId,
      extensionId,
      originCommandId: commandId,
      parentExecutionId,
      operationKey: `connection/${serverId}/original`,
      cancellation: 'detached',
      request: { kind: 'job', definitionId, definitionVersion, input: jobInput },
    });
    const executionId = operation.executionId!;
    await dispatch(executionId, jobInput);
    await peer.markRunning({
      ...write,
      executionId,
      reference: {
        executionId,
        serverId,
        configDigest,
        scopeId: JSON.stringify([expectedStoreId, sessionId, serverId]),
      },
    });
    await peer.applyExtensionAction({
      ...write,
      executionId: parentExecutionId,
      extensionId,
      status: 'succeeded',
      result: {},
    });
    const carrier: McpPublicationCarrier = {
      originStoreId: expectedStoreId,
      sessionId,
      executionId,
      commandId: operation.commandId,
      serverId,
      configDigest,
      definitionId,
      definitionVersion,
    };
    let running = true;
    let modelCalls = 0;
    const steps: string[] = [];
    const fixed = createFixedModel([]);
    service = await assembleProcessService(
      {
        profile: {
          dataRoot: profile.dataRoot,
          profile: profile.profile,
          profileAccessKey: profile.profileAccessKey,
        },
        instanceId: 'withdrawal-race',
        buildId: 'fixed',
        token: 'a'.repeat(64),
        windowsDesktop: true,
      },
      {
        configure: () => ({
          modelId: 'fixed',
          model: {
            async *stream(...args: Parameters<typeof fixed.stream>) {
              modelCalls++;
              yield* fixed.stream(...args);
            },
          },
          reserveManagedMcpPublication({ storeId, pluginId, matchesCurrent, removal }) {
            expect(storeId).toBe(expectedStoreId);
            expect(pluginId).toBe(plugin.id);
            expect(removal).toBe(true);
            expect(
              matchesCurrent({ pluginId, serverId, workspaceId, revision: source.revision }),
            ).toBe(true);
            const targets = running ? [carrier] : [];
            steps.push(running ? 'reserve-original' : 'reserve-empty');
            return {
              carriers: targets,
              targetCount: targets.length,
              release() {
                steps.push('release');
              },
              async retire(readOriginal) {
                expect(targets).toEqual([carrier]);
                expect(await readOriginal(carrier)).toMatchObject({
                  id: executionId,
                  status: 'running',
                });
                steps.push('retirement-started');
                retirementEntered.resolve();
                await allowRetirement.promise;
                const result = {
                  outcome: 'succeeded',
                  details: { remoteToolStopConfirmed: false, transportStopped: true },
                };
                await peer.finishExecution({
                  ...write,
                  executionId,
                  status: 'succeeded',
                  result,
                });
                expect(await readOriginal(carrier)).toMatchObject({
                  id: executionId,
                  status: 'succeeded',
                  result,
                });
                running = false;
                steps.push('retirement-ended');
                return 'ended';
              },
            };
          },
        }),
      },
    );
    expect(service.bootstrap.storeId).toBe(expectedStoreId);
    const plan = plugins.stageMarketplaceWithdrawal(plugin.id, 'remove', false);
    if (plan?.kind !== 'remove') throw Error('expected_marketplace_removal');
    const request = { ...plan, expectedStoreId };
    const endpoint = new URL(marketplacePublicationPath, service.endpoint);
    const token = service.bootstrap.token;
    const submit = (body: MarketplacePublicationRequest) =>
      fetch(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify(body),
      });
    const current = join(
      profile.profilePath,
      'agent-plugins',
      plugin.id,
      '.kite-plugin',
      'current.json',
    );
    const intent = join(
      profile.profilePath,
      'agent-plugins',
      '.kite-plugin-state',
      plugin.id,
      'discard-data.json',
    );
    const before = readFileSync(current);
    for (const [body, code] of [
      [{ ...request, expectedStoreId: 'different-store' }, 'store_identity_mismatch'],
      [{ ...request, previousRecord: '0'.repeat(64) }, 'plugin_update_changed'],
    ] as const) {
      const response = await submit(body);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code });
    }
    expect(steps).toEqual([]);
    expect(readFileSync(current)).toEqual(before);
    expect(lstatSync(intent, { throwIfNoEntry: false })).toBeUndefined();

    pendingWithdrawal = submit(request);
    await Promise.race([
      retirementEntered.promise,
      pendingWithdrawal.then((response) => {
        throw Error(`withdrawal_failed_before_retirement:${response.status}`);
      }),
    ]);
    const late = 'accepted-during-retirement';
    expect(
      (
        await peer.acceptCommand({
          ...scope,
          commandId: late,
          request: { kind: 'run.start', content: 'Original accepted work' },
        })
      ).status,
    ).toBe('accepted');
    allowRetirement.resolve();
    const removed = await pendingWithdrawal;
    expect(removed.status, await removed.text()).toBe(204);
    expect(steps).toEqual([
      'reserve-original',
      'retirement-started',
      'retirement-ended',
      'release',
    ]);
    expect((await peer.getCommand(late))?.status).toBe('accepted');
    expect(lstatSync(current, { throwIfNoEntry: false })).toBeUndefined();
    expect(plugins.marketplaceRegistration(entryId)).toEqual({ state: 'absent' });
    expect(JSON.parse(readFileSync(intent, 'utf8'))).toEqual({ registration: plan.previousRecord });
    const repeated = await submit(request);
    expect(repeated.status).toBe(409);
    expect(await repeated.json()).toMatchObject({ code: 'plugin_update_changed' });
    expect(steps.filter((step) => step === 'retirement-started')).toHaveLength(1);
    expect(modelCalls).toBe(0);
    plugins.finishMarketplaceRemoval(plan);
    await peer.rejectCommand({ ...write, commandId: late, reason: 'fixture finished' });
  } finally {
    allowRetirement.resolve();
    await pendingWithdrawal?.catch(() => {});
    await service?.close();
    await peer.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('Marketplace snapshot preparation lets an existing conversation load before a cancelled publication', async () => {
  const root = temporaryDirectory('kite-market-cooperative-proof-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const token = 'a'.repeat(64);
  let service: Awaited<ReturnType<typeof assembleProcessService>> | undefined;
  const abort = new AbortController();
  let preflight: Promise<unknown> | undefined;
  try {
    const store = await openSqliteStore(profile);
    try {
      const { storeId: expectedStoreId } = await store.getMetadata();
      await store.createWorkspace({
        expectedStoreId,
        id: 'w',
        rootUri: 'file:///cooperative-proof',
        name: 'Owned',
      });
      await store.createSession({
        expectedStoreId,
        commandId: 'create',
        sessionId: 's',
        workspaceId: 'w',
        subjectId: 'user',
        title: 'Original conversation',
      });
    } finally {
      await store.close();
    }
    service = await assembleProcessService(
      {
        profile: {
          dataRoot: profile.dataRoot,
          profile: profile.profile,
          profileAccessKey: profile.profileAccessKey,
        },
        instanceId: 'cooperative-proof',
        buildId: 'fixed',
        token,
        windowsDesktop: true,
      },
      { configure: () => ({ modelId: 'fixed', model: createFixedModel([]) }) },
    );
    const { storeId: expectedStoreId } = service.bootstrap;
    if (!expectedStoreId) throw Error('expected_marketplace_store');
    const plugins = createAgentPluginStore(profile.profilePath);
    const entryId = 'git:proof-with-resources';
    const originalRevision = 'a'.repeat(40);
    const candidateRevision = 'b'.repeat(40);
    const input = (revision: string, extraFiles: number) => {
      const files = new Map([
        [
          'plugin.json',
          Buffer.from(
            '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"proof"}',
          ),
        ],
        [
          'skills/proof/SKILL.md',
          Buffer.from('---\nname: proof\ndescription: Read resources\n---\nRead the resource.'),
        ],
      ]);
      for (let index = 0; index < extraFiles; index++)
        files.set(`skills/proof/resource-${index}.txt`, Buffer.alloc(4096, index % 127));
      return {
        revision,
        source: 'https://github.com/example/market',
        files,
        marketplace: { entryId, options: {} },
      };
    };
    const original = plugins.install(input(originalRevision, 0));
    const staged = plugins.stageMarketplaceUpdate(
      input(candidateRevision, 700),
      original.id,
      originalRevision,
    );
    if (staged.kind !== 'staged') throw Error('expected_marketplace_update');

    const settled = plugins
      .prepareMarketplacePublicationAsync(staged.publication, abort.signal)
      .then(
        () => 'prepared',
        (error: unknown) => {
          if (error !== abort.signal.reason) throw error;
          return 'cancelled';
        },
      );
    preflight = settled;
    const view = fetch(new URL('/v1/sessions/s/view', service.endpoint), {
      headers: { authorization: `Bearer ${token}` },
    });
    const first = await Promise.race([view.then(() => 'view'), settled]);
    expect(first).toBe('view');
    abort.abort(Error('fixture_cancelled'));
    expect(await settled).toBe('cancelled');
    const response = await view;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      session: { id: 's', title: 'Original conversation' },
    });
    expect(plugins.list()[0]?.revision).toBe(originalRevision);

    const published = await fetch(new URL(marketplacePublicationPath, service.endpoint), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...staged.publication,
        expectedStoreId,
      } satisfies MarketplacePublicationRequest),
    });
    expect(published.status).toBe(204);
    expect(plugins.list()[0]).toMatchObject({
      revision: candidateRevision,
      rollbackRevision: originalRevision,
    });
  } finally {
    abort.abort();
    await preflight?.catch(() => {});
    await service?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
