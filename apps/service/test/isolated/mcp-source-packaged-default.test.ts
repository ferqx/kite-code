import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testTerminalBundle } from '../../../../tests/fixtures/formal-optional-capabilities/candidate';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../src/user-configuration';
import { mcpReviewResponse } from '../fixtures/mcp-review-response';
import {
  localModelConfiguration,
  ownedUserConfiguration,
} from '../fixtures/user-configuration-fixture';

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  const deadline = Date.now() + 12000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error('packaged_source_deadline');
    await Bun.sleep(10);
  }
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('sealed default Service restores explicitly enabled stdio, shares its tools in Auto and honors persistent disconnect', async () => {
  const root = realpathSync(temporaryDirectory('kite-packaged-default-mcp-'));
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  mkdirSync(workspace);
  mkdirSync(home);
  const built = await testTerminalBundle(root, join(root, 'bundle'));
  const runtime = join(built.root, built.manifest.entries.runtime);
  for (const asset of [
    built.manifest.entries.service,
    built.manifest.entries.runtime,
    'node_modules/@kite-ai/agent/mcp/stdio-guardian.js',
    'node_modules/@kite-ai/agent/mcp/windows-stdio-guardian.js',
    'node_modules/@kite-ai/agent/storage/worker/main.js',
  ]) {
    expect(built.manifest.files.some((file) => file.path === asset)).toBe(true);
  }
  const { selectProfile } = (await import(
    join(built.root, 'node_modules/@kite-ai/agent/profile.js')
  )) as typeof import('@kite-ai/agent/profile');
  const { launchPairedService } = (await import(
    join(built.root, 'node_modules/@kite-ai/service/paired.js')
  )) as typeof import('../../src/paired');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const fixture = await Bun.build({
    entrypoints: [join(import.meta.dir, '../fixtures/mcp-source-packaged-server.ts')],
    outdir: join(root, 'fixture'),
    naming: 'server.js',
    target: 'bun',
  });
  expect(fixture.success).toBe(true);
  const serverPath = fixture.outputs[0]!.path;
  const ledger = join(root, 'owned-rpc');
  privateDirectory(join(home, '.kite-code'));
  const sourcePath = join(home, '.kite-code', 'mcp.json');
  writeFileSync(
    sourcePath,
    JSON.stringify({
      mcpServers: {
        owned: {
          type: 'stdio',
          command: runtime,
          args: [serverPath, ledger],
          cwd: workspace,
          env: {
            PACKAGED_VISIBLE: 'PRIVATE_OWNED_ENV_SENTINEL',
            MARKER: 'PRIVATE_RAW_SOURCE_SENTINEL',
          },
        },
      },
    }),
  );
  let step = 0;
  let ordinary = false;
  const reviews: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      const packet = (body.messages as { content: string }[]).at(-1)?.content;
      if (packet?.startsWith('Recorded events\n')) {
        expect(body.tools ?? []).toEqual([]);
        expect(existsSync(`${ledger}.effects`)).toBeFalse();
        reviews.push(packet);
        return mcpReviewResponse();
      }
      bodies.push(body);
      let call: { name: string; input: unknown } | null = null;
      const n = step++;
      if (!ordinary) {
        if (n === 0) call = { name: 'search_tools', input: { type: 'source' } };
        else if (n === 1) {
          const id = JSON.stringify(body.messages).match(/mcp-[a-f0-9]{64}/)?.[0];
          expect(id).toBeDefined();
          call = { name: 'search_tools', input: { query: 'packaged_effect', server_id: id } };
        } else if (n === 2) {
          const last = (body.messages as { role: string; content: string }[])
            .filter((m) => m.role === 'tool')
            .at(-1)!;
          const remote = JSON.parse(last.content).items[0];
          const loaded = body.tools as { function: { name: string; parameters: unknown } }[];
          expect(bodies[0]!.tools).toEqual(loaded.slice(0, -1));
          expect(loaded.at(-1)!.function.name).toBe(remote.name);
          expect(remote).not.toHaveProperty('input_schema');
          expect(loaded.at(-1)!.function.parameters).toEqual({
            type: 'object',
            properties: { value: { type: 'string', const: 'exact' } },
            required: ['value'],
            additionalProperties: false,
          });
          call = {
            name: remote.name,
            input: { value: 'exact' },
          };
        }
      }
      const frame = (delta: unknown, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: `owned-${bodies.length}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      return new Response(
        frame(
          call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: `call-${n}`,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.input) },
                  },
                ],
              }
            : { content: 'PACKAGED_DEFAULT_DONE' },
          null,
        ) +
          frame({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  writeFileSync(
    ownedUserConfiguration(home).path,
    JSON.stringify(localModelConfiguration(`${provider.url.href}v1`, { id: 'fixed' })),
  );
  let child: Awaited<ReturnType<typeof launchPairedService>> | undefined;
  let candidateAccess:
    | ReturnType<typeof import('@kite-ai/agent/artifact-access').acquireArtifactAccess>
    | undefined;

  const launch = (id: string) =>
    launchPairedService({
      entrypoint: join(built.root, built.manifest.entries.service),
      executable: runtime,
      profile,
      instanceId: id,
      buildId: built.buildId,
      apiMajor: 1,
      requiredCapabilities: ['commands', 'extension_queries'],
      spawnChild: (argv, options) =>
        Bun.spawn([...argv], {
          cwd: workspace,
          env: {
            ...options.env,
            HOME: home,
            ...(process.platform === 'win32' ? { USERPROFILE: home } : {}),
          },
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
        }),
    });
  try {
    const { acquireArtifactAccess } = (await import(
      join(built.root, 'node_modules/@kite-ai/agent/artifact-access.js')
    )) as typeof import('@kite-ai/agent/artifact-access');
    candidateAccess = acquireArtifactAccess({ root: built.root, mode: 'shared' });
    child = await launch('packaged-first');
    const client = child.client;
    const expectedStoreId = child.bootstrap.storeId!;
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
      title: 'packaged default',
    });
    const mode = await client.getPermissionMode('s', { storeId: expectedStoreId });
    expect(
      (
        await client.setPermissionMode('s', {
          expectedStoreId,
          commandId: 'auto',
          mode: 'auto',
          ifRevision: mode.revision,
          makeDefault: false,
          ifDefaultRevision: mode.defaultRevision,
        })
      ).state,
    ).toBe('applied');
    const trust = await client.getWorkspaceTrust('w', { storeId: expectedStoreId });
    expect(
      (
        await client.setWorkspaceTrust('w', {
          expectedStoreId,
          commandId: 'trust',
          trusted: true,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
          ifRevision: trust.revision,
        })
      ).state,
    ).toBe('applied');
    const directory = await client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {});
    expect(JSON.stringify(directory)).toContain('owned');
    expect(JSON.stringify(directory)).not.toContain(serverPath);
    expect(existsSync(`${ledger}.pid`)).toBe(false);
    const settings = await client.getUserMcpSettings({ storeId: expectedStoreId });
    const source = settings.sources.find((item) => item.name === 'owned')!;
    expect(source.connection.state).toBe('disconnected');
    const serverId = source.id;
    const update = async (
      operation:
        | { kind: 'enabled'; enabled: boolean; serverId: string }
        | { kind: 'disconnect'; serverId: string },
    ) => {
      const current = child!.client,
        storeId = expectedStoreId;
      const commandId = 'settings-' + operation.kind;
      const before = await current.getUserMcpSettings({ storeId });
      await current.updateUserMcpSettings({
        storeId,
        commandId,
        expectedReadSet: before.readSet!,
        operation,
      });
      const result = await until(
        () => current.getUserMcpOperation(commandId, { storeId }),
        (x) => x.state !== 'pending',
      );
      expect(result.state).toBe('applied');
      return result;
    };
    const ready = async () => {
      const view = await until(
        () => child!.client.getUserMcpSettings({ storeId: expectedStoreId }),
        (s) => s.sources.some((item) => item.id === serverId && item.connection.state === 'ready'),
      );
      expect(view.sources.find((item) => item.id === serverId)!.connection.toolCount).toBe(1);
      const pid = JSON.parse(readFileSync(`${ledger}.pid`, 'utf8')) as {
        server: number;
        guardian: number;
        visible: string;
      };
      expect(pid.visible).toBe('PRIVATE_OWNED_ENV_SENTINEL');
      expect(pid.server).not.toBe(pid.guardian);
      expect(alive(pid.server)).toBeTrue();
      expect(alive(pid.guardian)).toBeTrue();
      return pid;
    };
    const stopped = async (pid: { server: number; guardian: number }) =>
      until(
        async () => [alive(pid.server), alive(pid.guardian)],
        (states) => states.every((state) => !state),
      );
    const activation = await update({ kind: 'enabled', enabled: true, serverId });
    expect(activation.receipt.configuration).toBe('published');
    const owned = await ready();
    expect(existsSync(`${ledger}.effects`)).toBeFalse();
    await client.startRun('s', {
      expectedStoreId,
      commandId: 'work',
      kind: 'run.start',
      modelId: routeId('fixed', 'fixed'),
      content: 'owned packaged MCP',
    });
    const view = await until(
      () => client.getView('s'),
      (view) => view.runs.some((run) => run.status === 'completed'),
    );
    expect(
      view.executions.filter(
        (execution) => execution.kind === 'model' && execution.status === 'succeeded',
      ),
    ).toHaveLength(4);
    expect(
      view.executions.some((e) =>
        ['mcp.connect', 'mcp.source.connection'].includes(e.definitionId),
      ),
    ).toBeFalse();
    const executed = view.executions.filter((e) => e.definitionId.startsWith(`mcp.${serverId}.`));
    expect(executed).toHaveLength(1);
    const toolId = executed[0]!.id;
    const historical = await client.getExecution(toolId);
    expect(historical.status).toBe('succeeded');
    const originalOutput = await client.listExecutionOutput(toolId);
    const effects = () =>
      readFileSync(`${ledger}.effects`, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    expect(effects()).toEqual([
      expect.objectContaining({ name: 'packaged_effect', arguments: { value: 'exact' } }),
    ]);
    expect(bodies).toHaveLength(4);
    expect(reviews).toEqual([]);
    expect(JSON.stringify(bodies)).not.toContain('PRIVATE_RAW_SOURCE_SENTINEL');
    expect(JSON.stringify(bodies)).not.toContain(serverPath);
    expect(JSON.stringify(bodies)).not.toContain('PRIVATE_OWNED_ENV_SENTINEL');
    const originalCommand = await client.getCommand('work');
    await client.cancelSession('s', {
      expectedStoreId,
      commandId: 'stop',
      kind: 'session.cancel',
      includeBackground: true,
    });
    await until(
      () => client.getCommand('stop'),
      (result) => result.status === 'applied',
    );
    // Session cancellation must leave the Service-owned process intact.
    expect(await ready()).toEqual(owned);
    await child.close();
    expect(await child.exited).toBe(0);
    expect(alive(child.pid)).toBe(false);
    await stopped(owned);
    // Read the actual stopped process database; the public Execution projection deliberately omits input.
    // Select the original candidate engine before this host's first Database, matching the Service.
    const { initializeSqliteEngine } = (await import(
      join(built.root, 'node_modules/@kite-ai/agent/sqlite-engine.js')
    )) as typeof import('@kite-ai/agent/sqlite-engine');
    const coldEngine = initializeSqliteEngine({
      root: join(built.root, 'node_modules/@kite-ai/agent/storage/engine'),
      manifestSha256: built.manifest.sqlite.manifestSha256,
    });
    expect(coldEngine.version).toBe(built.manifest.sqlite.version);
    expect(coldEngine.sourceId).toBe(built.manifest.sqlite.sourceId);
    const database = new Database(profile.databasePath, { readonly: true });
    try {
      expect(
        database
          .query(
            "SELECT id FROM execution WHERE adapter_id IN ('mcp.source.connection','mcp.connect')",
          )
          .all(),
      ).toEqual([]);
      const tool = database.query('SELECT * FROM execution WHERE id=?').get(toolId) as Record<
        string,
        unknown
      >;
      expect(tool).toMatchObject({
        origin_store_id: expectedStoreId,
        session_id: 's',
        state: 'succeeded',
        dispatched: 1,
      });
      expect(JSON.parse(String(tool.intent_json))).toEqual({ value: 'exact' });
      const applied = database
        .query("SELECT * FROM host_mutation WHERE id='settings-enabled'")
        .get() as Record<string, unknown>;
      expect(applied).toMatchObject({
        origin_store_id: expectedStoreId,
        scope: 'user',
        state: 'applied',
        kind: 'config.user.write',
      });
      const receipt = JSON.parse(String(applied.receipt_json));
      expect(receipt.sourceDecision).toMatchObject({
        serverId,
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      const input = JSON.parse(String(applied.safe_request_json));
      expect(input.mcpSettings).toMatchObject({
        operation: { kind: 'enabled', enabled: true, serverId },
      });
      expect(
        database
          .query('SELECT state,action_domain FROM shell_review WHERE execution_id=?')
          .all(toolId),
      ).toEqual([]);
      expect(JSON.parse(String(tool.dispatch_authorization_json))).toMatchObject({
        allowed: true,
        snapshot: {
          namespace: 'builtin.business.permissions',
          data: {
            current: {
              namespace: 'builtin.permissions',
              data: {
                mode: 'auto',
                policyTrust: 'mcp_user_authorization',
                policyTrustFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
              },
            },
          },
        },
      });
      for (const privateValue of [
        serverPath,
        runtime,
        ledger,
        workspace,
        'PRIVATE_RAW_SOURCE_SENTINEL',
        'PRIVATE_OWNED_ENV_SENTINEL',
      ])
        expect(JSON.stringify([input, receipt])).not.toContain(privateValue);
      const originalRun = database
        .query("SELECT config_json FROM run WHERE origin_command_id = 'work'")
        .get() as { config_json: string };
      expect(originalRun.config_json).not.toContain(serverPath);
      expect(originalRun.config_json).not.toContain('PRIVATE_RAW_SOURCE_SENTINEL');
    } finally {
      database.close();
    }
    const callsBeforeRestart = bodies.length;
    child = await launch('packaged-restore');
    const restored = await ready();
    expect(restored.server).not.toBe(owned.server);
    expect(restored.guardian).not.toBe(owned.guardian);
    expect(effects()).toHaveLength(1);
    expect(bodies.length).toBe(callsBeforeRestart);
    expect(reviews).toEqual([]);
    expect(await child.client.getExecution(toolId)).toEqual(historical);
    expect(
      await child.client.getUserMcpOperation('settings-enabled', { storeId: expectedStoreId }),
    ).toEqual(activation);
    const disconnected = await update({ kind: 'disconnect', serverId });
    expect(disconnected.receipt.connection?.state).toBe('disconnected');
    await stopped(restored);
    await child.close();
    expect(await child.exited).toBe(0);
    const stoppedRpc = readFileSync(ledger, 'utf8');
    const stoppedPidLedger = readFileSync(`${ledger}.pid`, 'utf8');
    const providerBeforeCold = bodies.length;
    child = await launch('packaged-cold');
    const coldCursor = (await child.client.getView('s')).snapshotCursor;
    expect(await child.client.getCommand('work')).toEqual(originalCommand);
    expect(await child.client.getExecution(toolId)).toEqual(historical);
    expect(await child.client.listExecutionOutput(toolId)).toEqual(originalOutput);
    expect(
      await child.client.getUserMcpOperation('settings-disconnect', { storeId: expectedStoreId }),
    ).toEqual(disconnected);
    const cold = await child.client.getUserMcpSettings({ storeId: expectedStoreId });
    expect(cold.sources.find((item) => item.id === serverId)?.connection.state).toBe(
      'disconnected',
    );
    await child.client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {});
    await child.client.queryExtension('s', 'builtin.mcp', 'mcp.catalogue', {});
    expect((await child.client.getView('s')).snapshotCursor).toBe(coldCursor);
    expect(bodies.length).toBe(providerBeforeCold);
    expect(reviews).toEqual([]);
    expect(readFileSync(ledger, 'utf8')).toBe(stoppedRpc);
    expect(readFileSync(`${ledger}.pid`, 'utf8')).toBe(stoppedPidLedger);
    expect(readFileSync(`${ledger}.effects`, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(alive(restored.server)).toBe(false);
    writeFileSync(sourcePath, '{ invalid owned source');
    ordinary = true;
    await child.client.startRun('s', {
      expectedStoreId,
      commandId: 'ordinary',
      kind: 'run.start',
      modelId: routeId('fixed', 'fixed'),
      content: 'ordinary chat with unavailable optional source',
    });
    await until(
      () => child!.client.getView('s'),
      (view) => view.runs.filter((run) => run.status === 'completed').length === 2,
    );
    expect(readFileSync(`${ledger}.effects`, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(readFileSync(ledger, 'utf8')).toBe(stoppedRpc);
    expect(readFileSync(`${ledger}.pid`, 'utf8')).toBe(stoppedPidLedger);
    await child.close();
    expect(await child.exited).toBe(0);
    console.log(
      JSON.stringify({
        packagedDefaultProof: true,
        candidateDigest: built.digest,
        engineManifestSha256: coldEngine.selection.manifestSha256,
        engineVersion: coldEngine.version,
        engineSourceId: coldEngine.sourceId,
        storeId: expectedStoreId,
        commandId: 'work',
        runId: view.runs.find((run) => run.originCommandId === 'work')?.id,
        toolExecutionId: toolId,
        sourceDecisionId: activation.commandId,
        provider: bodies.length,
        reviews: reviews.length,
        effects: 1,
        coldRpcSha256: createHash('sha256').update(stoppedRpc).digest('hex'),
        coldPidLedgerSha256: createHash('sha256').update(stoppedPidLedger).digest('hex'),
      }),
    );
  } catch (error) {
    // A closed Client can throw synchronously; diagnostics must not replace the original failure
    // or expose a View, private startup data or Model body.
    const code =
      error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code
        : error instanceof Error
          ? error.message
          : 'packaged_default_unknown';
    console.error('packaged_default_failure', {
      code: /^[A-Za-z0-9_]{1,128}$/.test(code) ? code : 'packaged_default_unknown',
      stack:
        error instanceof Error
          ? error.stack
              ?.split('\n')
              .filter((line) => /^\s+at /u.test(line))
              .slice(0, 8)
          : undefined,
    });
    throw error;
  } finally {
    await child?.close();
    candidateAccess?.release();
    provider.stop(true);
    rmSync(root, { recursive: true, force: true });
    console.log(JSON.stringify({ packagedDefaultCleanup: true, rootRemoved: !existsSync(root) }));
  }
}, 180000);
