import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import type { Json } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import type { openSqliteStore } from '@kite-ai/agent/sqlite';
import { type AgentClient, readOrdinaryCommandApplication } from '@kite-ai/client';
import { launchPairedService } from '@kite-ai/service/paired';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { verifyTerminalBundle } from '../../../cli/host/terminal-artifact';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const repo = resolve(import.meta.dir, '../../../..');
const obj = (value: unknown) => value as Record<string, Json>;
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
test('cold Service preserves legacy facts, restores only confirmed MCP targets and rejects changed identities', async () => {
  const root = realpathSync(temporaryDirectory('kite-mcp-cold-reconnect-'));
  const evidence = temporaryDirectory('kite-mcp-cold-reconnect-evidence-');
  const workspace = join(root, 'workspace');
  privateDirectory(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const sourcePath = join(profile.profilePath, 'mcp.json');
  const configPath = join(profile.profilePath, 'config.jsonc');
  let phase: 'warm' | 'cold' = 'warm';
  const sockets = new Set<Socket>();
  const socketAttempts: { phase: string }[] = [];
  const wire: { phase: string; method: string; params?: unknown }[] = [];
  const effects: { phase: string; params: unknown }[] = [];
  const modelBodies: { phase: string; body: Record<string, unknown> }[] = [];
  const http: { phase: string; method: string; path: string; body?: unknown }[] = [];
  const owned: Bun.Subprocess<'pipe', 'pipe', 'pipe'>[] = [];
  const pairs: Awaited<ReturnType<typeof launchPairedService>>[] = [];
  const facts: unknown[] = [];
  const modelSteps = { warm: 0, cold: 0 };
  let network: ReturnType<typeof createServer> | undefined;
  let provider: ReturnType<typeof Bun.serve> | undefined;
  const originalFetch = globalThis.fetch;
  let success = false;
  let cleanupError: unknown;
  let failure: unknown;
  let closing = false;
  const businessWork = new Set<Promise<unknown>>();
  function assertOpen() {
    if (closing) throw Error('cold_reconnect_fixture_closing');
  }
  function record(value: unknown) {
    assertOpen();
    facts.push(value);
  }
  async function until<T>(label: string, read: () => Promise<T | undefined>): Promise<T> {
    const deadline = performance.now() + 10000;
    for (;;) {
      assertOpen();
      const value = await read();
      assertOpen();
      if (value !== undefined) return value;
      if (performance.now() >= deadline) throw Error(`cold_reconnect_business_deadline:${label}`);
      await Bun.sleep(10);
    }
  }
  // Cleanup waits use the same 30s bound but never enter their own business-work tracker.
  async function bounded<T>(label: string, work: Promise<T>, onTimeout?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => {
              onTimeout?.();
              reject(Error(`cold_reconnect_stage_deadline:${label}`));
            },
            label === 'build' ? 120000 : 30000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function stage<T>(label: string, work: () => Promise<T>): Promise<T> {
    assertOpen();
    const pending = Promise.resolve().then(() => {
      assertOpen();
      return work();
    });
    businessWork.add(pending);
    void pending.then(
      () => businessWork.delete(pending),
      () => businessWork.delete(pending),
    );
    const value = await bounded(label, pending, () => {
      closing = true;
    });
    assertOpen();
    return value;
  }
  const readLog = (name: string): unknown[] =>
    existsSync(join(root, name))
      ? readFileSync(join(root, name), 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  try {
    network = createServer(async (request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405).end();
        return;
      }
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(Buffer.from(part));
      const rpc = JSON.parse(Buffer.concat(parts).toString()) as {
        id?: number | string;
        method: string;
        params?: unknown;
      };
      // Record the real received request before routing or constructing a success result.
      wire.push({ phase, method: rpc.method, params: rpc.params });
      if (rpc.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      let result: unknown;
      if (rpc.method === 'server/discover')
        result = {
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          supportedVersions: ['2026-07-28'],
          capabilities: { tools: {} },
        };
      else if (rpc.method === 'tools/list')
        result = {
          tools: [
            {
              name: 'effect',
              description: `actual ${phase} schema`,
              inputSchema: {
                type: 'object',
                properties: { phase: { type: 'string', enum: [phase] } },
                required: ['phase'],
                additionalProperties: false,
              },
            },
          ],
        };
      else if (rpc.method === 'tools/call') {
        expect(obj(obj(rpc.params).arguments).phase).toBe(phase);
        effects.push({ phase, params: rpc.params });
        result = { content: [{ type: 'text', text: `actual ${phase} effect ${effects.length}` }] };
      } else throw Error(`owned_unexpected_rpc:${rpc.method}`);
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            ...(result as object),
          },
        }),
      );
    });
    network.on('connection', (socket) => {
      socketAttempts.push({ phase });
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => network!.listen(0, '127.0.0.1', resolve));
    const address = network.address();
    if (!address || typeof address === 'string') throw Error('owned_http_address_missing');
    const url = `http://127.0.0.1:${address.port}/mcp`;
    provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        modelBodies.push({ phase, body });
        const tools = body.tools as { function: { name: string; parameters: unknown } }[];
        const step = modelSteps[phase]++;
        const fixed = modelBodies[0]!.body.tools as typeof tools;
        expect(tools.slice(0, fixed.length)).toEqual(fixed);
        expect(tools.filter((t) => t.function.name.startsWith('mcp_'))).toHaveLength(
          step === 0 ? 0 : 1,
        );
        const last = (body.messages as { role: string; content: string }[])
          .filter((m) => m.role === 'tool')
          .at(-1);
        const remote = last?.content.match(/mcp_[a-z0-9_]+_effect_[a-f0-9]{8}/)?.[0];
        if (step === 1) {
          expect(remote).toBeDefined();
          expect(tools.at(-1)!.function.name).toBe(remote!);
          expect(last?.content).toContain(phase);
        }
        const call =
          step === 0
            ? { name: 'search_tools', input: { query: 'effect' } }
            : step === 1
              ? { name: remote, input: { phase } }
              : null;
        const chunk = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: `owned-${modelBodies.length}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        return new Response(
          chunk(
            call
              ? {
                  tool_calls: [
                    {
                      index: 0,
                      id: `effect-${phase}-${step}`,
                      type: 'function',
                      function: { name: call.name, arguments: JSON.stringify(call.input) },
                    },
                  ],
                }
              : { content: 'original effect completed' },
            null,
          ) +
            chunk({}, call ? 'tool_calls' : 'stop') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    writeFileSync(
      sourcePath,
      JSON.stringify({ mcpServers: { owned: { type: 'http', url, auth: { type: 'none' } } } }),
      { mode: 0o600 },
    );
    writeFileSync(
      configPath,
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,
            models: { fixed: {} },
          },
        },
      }),
      { mode: 0o600 },
    );
    const build = Bun.spawn(
      [
        process.execPath,
        join(repo, 'scripts/release/terminal.ts'),
        'build',
        '--directory',
        join(root, 'candidate'),
      ],
      { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    );
    owned.push(build);
    const [out, err, exit] = await stage('build', () =>
      Promise.all([
        new Response(build.stdout).text(),
        new Response(build.stderr).text(),
        build.exited,
      ]),
    );
    writeFileSync(join(evidence, 'build.log'), out + err);
    expect(exit).toBe(0);
    assertOpen();
    const candidate = verifyTerminalBundle(join(root, 'candidate'));
    symlinkSync(
      join(candidate.root, 'node_modules'),
      join(root, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const candidateEnv = {
      ...(candidate.manifest.electronRuntime ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      HOME: root,
      KITE_CODE_HOME: join(root, 'owned-home'),
    };
    const built = await Bun.build({
      entrypoints: ['mcp-cold-reconnect', 'mcp-cold-records'].map((name) =>
        join(import.meta.dir, '../fixtures', name + '.ts'),
      ),
      outdir: root,
      naming: '[name].mjs',
      target: candidate.manifest.electronRuntime ? 'node' : 'bun',
      packages: 'external',
    });
    expect(built.success).toBe(true);
    assertOpen();
    const hostBytes = readFileSync(join(root, 'mcp-cold-reconnect.mjs'));
    writeFileSync(join(evidence, 'host.js'), hostBytes);
    record({
      hostSha256: sha(hostBytes),
      executableSha256: candidate.artifact.executableSha256,
    });
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const path = new URL(String(args[0])).pathname;
        http.push({
          phase,
          path,
          method: args[1]?.method ?? 'GET',
          ...(typeof args[1]?.body === 'string' ? { body: JSON.parse(args[1].body) } : {}),
        });
        return originalFetch(...args);
      },
      { preconnect: originalFetch.preconnect },
    );
    const launch = async () => {
      assertOpen();
      writeFileSync(join(root, 'settings.json'), JSON.stringify({ root, phase }), { mode: 0o600 });
      const pair = await launchPairedService({
        profile,
        executable: candidate.artifact.executable,
        entrypoint: join(root, 'mcp-cold-reconnect.mjs'),
        instanceId: randomUUID(),
        buildId: `cold-reconnect-${phase}`,
        apiMajor: 1,
        requiredCapabilities: [
          'commands',
          'extensions_actions',
          'extension_queries',
          'interactions',
        ],
        startupTimeoutMs: 10000,
        shutdownTimeoutMs: 10000,
        spawnChild: (argv, options) => {
          assertOpen();
          const child = Bun.spawn([...argv], {
            cwd: root,
            env: { ...options.env, ...candidateEnv },
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
          });
          owned.push(child);
          return child;
        },
      });
      pairs.push(pair);
      assertOpen();
      return pair;
    };
    const warm = await stage('warm-launch', launch);
    const storeId = warm.bootstrap.storeId!;
    const subjectId = warm.bootstrap.subjectId;
    assertOpen();
    await warm.client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'owned',
      rootUri: pathToFileURL(workspace).href,
    });
    for (const sessionId of ['s', 'd']) {
      assertOpen();
      await warm.client.createSession({
        expectedStoreId: storeId,
        commandId: `create-${sessionId}`,
        sessionId,
        workspaceId: 'w',
        title: sessionId,
      });
    }
    // This isolated Host owns an external permission ceiling, so its public controls
    // remain read-only. Prepare the actual durable defaults through the trusted fixture.
    const preparationSqlite = (await import(
      join(candidate.root, 'node_modules/@kite-ai/agent/sqlite.js')
    )) as { openSqliteStore: typeof openSqliteStore };
    const preparationStore = await preparationSqlite.openSqliteStore({
      dataRoot: profile.dataRoot,
      profile: profile.profile,
    });
    const preparationRuntime = createRuntime({
      store: preparationStore,
      permissions: {
        async authorize() {
          return { allowed: false, revision: 'fixture-control-preparation-no-execution' };
        },
      },
    });
    try {
      for (const sessionId of ['s', 'd'])
        await initializeLivePermissionFixture({
          runtime: preparationRuntime,
          profile,
          expectedStoreId: storeId,
          subjectId: subjectId!,
          sessionId,
          workspaceId: 'w',
          mode: 'accept_edits',
          trusted: true,
        });
    } finally {
      await preparationRuntime.close();
    }
    const query = async (client: AgentClient, sessionId = 's') =>
      obj((await client.queryExtension(sessionId, 'builtin.mcp', 'mcp.catalogue', {}))[0]!.payload)
        .items as Record<string, Json>[];
    const sources = obj(
      (await warm.client.queryExtension('s', 'builtin.mcp.sources', 'mcp.sources', {}))[0]!.payload,
    ).items as Record<string, Json>[];
    expect(sources).toHaveLength(1);
    const serverId = String(sources[0]!.id);
    async function invoke(
      client: AgentClient,
      sessionId: string,
      commandId: string,
      actionId: string,
      input: Json,
    ) {
      assertOpen();
      await client.invokeExtension(sessionId, {
        kind: 'extension.invoke',
        expectedStoreId: storeId,
        commandId,
        extensionId: 'builtin.mcp',
        actionId,
        definitionVersion: '1',
        input,
      });
      const command = await until(commandId, async () => {
        const row = await client.getCommand(commandId);
        return row.status === 'applied' ? row : undefined;
      });
      return String(obj(command.receipt).executionId);
    }
    async function approve(client: AgentClient, sessionId: string, executionId: string) {
      const card = await until(`card:${executionId}`, async () =>
        (await client.listInteractions(sessionId, { storeId, state: 'pending' })).interactions.find(
          (row) => row.executionId === executionId,
        ),
      );
      expect(card.kind).toBe('approval');
      assertOpen();
      await client.answerInteraction(sessionId, card.id, {
        expectedStoreId: storeId,
        commandId: `approve-${card.id}`,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      record({ card, executionId });
      return card;
    }
    async function terminal(client: AgentClient, executionId: string) {
      return until(`execution:${executionId}`, async () => {
        const row = await client.getExecution(executionId);
        return ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(row.status)
          ? row
          : undefined;
      });
    }
    async function pendingJob(client: AgentClient, sessionId: string, action: string) {
      const card = await until('connection_job_card', async () =>
        (await client.listInteractions(sessionId, { storeId, state: 'pending' })).interactions.find(
          (row) => row.definitionId === 'mcp.source.connection',
        ),
      );
      const job = await client.getExecution(card.executionId);
      expect(job.parentExecutionId).toBe(action);
      return job;
    }
    async function connect(client: AgentClient, key: string) {
      const before = {
        sockets: socketAttempts.length,
        wire: wire.length,
        resolutions: readLog('resolution.jsonl').length,
      };
      const action = await invoke(client, 's', `connect-${key}`, 'mcp.connect', { serverId, key });
      await approve(client, 's', action);
      const job = await pendingJob(client, 's', action);
      expect({
        sockets: socketAttempts.length,
        wire: wire.length,
        resolutions: readLog('resolution.jsonl').length,
      }).toEqual(before);
      await approve(client, 's', job.id);
      const completed = await terminal(client, action);
      expect(completed.status).toBe('succeeded');
      const row = (await query(client)).find((row) => row.key === `connection/${serverId}/${key}`)!;
      expect(row.live).toBe(true);
      expect(obj(obj(row.record).operationRef).executionId).toBe(job.id);
      record({
        phase,
        action: completed,
        job: await client.getExecution(job.id),
        catalogue: row,
      });
      return row;
    }
    async function effect(client: AgentClient, commandId: string) {
      const before = effects.length;
      assertOpen();
      await client.startRun('s', {
        expectedStoreId: storeId,
        commandId,
        kind: 'run.start',
        modelId: routeId('local', 'fixed'),
        content: phase === 'cold' ? `New task: ${commandId}` : commandId,
      });
      const command = await until(commandId, async () => {
        const saved = await client.getCommand(commandId);
        return saved.status === 'applied' ? saved : undefined;
      });
      const application = await readOrdinaryCommandApplication(client, command);
      expect(application?.run).not.toBeNull();
      const run = await until(commandId, async () => {
        const saved = await client.getRun(application!.run!.id);
        if (saved.status === 'waiting_interaction') {
          const cards = await client.listInteractions('s', { storeId, state: 'pending' });
          const card = cards.interactions[0];
          if (card) {
            expect(card.definitionId).toMatch(/^mcp\./);
            await approve(client, 's', card.executionId);
          }
        }
        return saved.isActive ? undefined : saved;
      });
      expect(run.originCommandId).toBe(application!.sourceCommandId);
      expect(run.rootWorkCommandId).toBe(commandId);
      expect(run.status).toBe('completed');
      expect(effects.length).toBe(before + 1);
      const view = await client.getView('s');
      const remote = view.executions.find(
        (row) => row.runId === run.id && row.definitionId?.startsWith(`mcp.${serverId}.`),
      )!;
      expect(remote.status).toBe('succeeded');
      expect(remote.originStoreId).toBe(storeId);
      record({ phase, run, remote });
      return remote;
    }
    const original = await stage('warm', async () => {
      const row = await connect(warm.client, 'original');
      const tool = await effect(warm.client, 'warm-effect');
      await warm.close();
      expect(await warm.exited).toBe(0);
      expect(() => process.kill(warm.pid, 0)).toThrow();
      return { row, tool, recordSha: sha(JSON.stringify(row.record)) };
    });
    phase = 'cold';
    const cold = await stage('cold-launch', launch);
    expect(cold.bootstrap.storeId).toBe(storeId);
    expect(cold.bootstrap.subjectId).toBe(subjectId);
    await stage('cold-history', async () => {
      const before = {
        sockets: socketAttempts.length,
        wire: wire.length,
        models: modelBodies.length,
        resolutions: readLog('resolution.jsonl').length,
        http: http.length,
      };
      const old = (await query(cold.client)).find((row) => row.key === original.row.key)!;
      expect(old).toMatchObject({ live: false, currentCatalogue: null });
      expect(sha(JSON.stringify(old.record))).toBe(original.recordSha);
      expect(await cold.client.getExecution(original.tool.id)).toEqual(original.tool);
      expect((await cold.client.getView('s')).session.workspaceId).toBe('w');
      expect((await cold.client.getCommand('warm-effect')).receipt).toMatchObject({
        runId: original.tool.runId,
      });
      expect({
        sockets: socketAttempts.length,
        wire: wire.length,
        models: modelBodies.length,
        resolutions: readLog('resolution.jsonl').length,
      }).toEqual({
        sockets: before.sockets,
        wire: before.wire,
        models: before.models,
        resolutions: before.resolutions,
      });
      expect(http.slice(before.http).every((row) => row.method === 'GET')).toBe(true);
      record({
        coldHistory: {
          before,
          after: {
            sockets: socketAttempts.length,
            wire: wire.length,
            models: modelBodies.length,
            resolutions: readLog('resolution.jsonl').length,
          },
          http: http.slice(before.http),
        },
      });
    });
    await stage('old-identities-refuse', async () => {
      const before = wire.length;
      const repeated = await invoke(cold.client, 's', 'cold-old-key', 'mcp.connect', {
        serverId,
        key: 'original',
      });
      await approve(cold.client, 's', repeated);
      const oldKey = await terminal(cold.client, repeated);
      expect(oldKey).toMatchObject({
        status: 'failed',
        result: { content: 'mcp_historical_connection_unavailable' },
      });
      const saved = obj(original.row.record);
      const refresh = await invoke(cold.client, 's', 'cold-old-refresh', 'mcp.catalogue.refresh', {
        serverId,
        connectionKey: 'original',
        connectionExecutionId: obj(saved.operationRef).executionId!,
        configDigest: saved.configDigest!,
        generation: saved.generation!,
      });
      await approve(cold.client, 's', refresh);
      const oldRefresh = await terminal(cold.client, refresh);
      expect(oldRefresh.status).toBe('failed');
      expect(wire.length).toBe(before);
      record({ oldKey, oldRefresh, wireBefore: before, wireAfter: wire.length });
    });
    await stage('cold-source-decision', async () => {
      const settings = await cold.client.getUserMcpSettings({ storeId });
      expect(settings.sources[0]).toMatchObject({
        id: serverId,
        connection: { state: 'disconnected' },
      });
      expect(wire.filter((row) => row.phase === 'cold')).toEqual([]);
      await cold.client.updateUserMcpSettings({
        storeId,
        commandId: 'cold-confirm',
        expectedReadSet: settings.readSet!,
        operation: { kind: 'connect', serverId },
      });
      const decision = await until('cold-confirm', async () => {
        const result = await cold.client.getUserMcpOperation('cold-confirm', { storeId });
        return result.state === 'pending' ? undefined : result;
      });
      expect(decision).toMatchObject({
        state: 'applied',
        receipt: { connection: { state: 'ready' } },
      });
      expect(wire.filter((row) => row.phase === 'cold').map((row) => row.method)).toEqual([
        'server/discover',
        'tools/list',
      ]);
      expect(effects).toHaveLength(1);
      record({ decision });
      await cold.close();
      expect(await cold.exited).toBe(0);
      // Same semantic target survives formatting changes and a new process.
      const declaration = JSON.parse(readFileSync(sourcePath, 'utf8'));
      writeFileSync(sourcePath, JSON.stringify(declaration, null, 2), { mode: 0o600 });
    });
    const recovered = await stage('restore-source', launch);
    expect(recovered.bootstrap.storeId).toBe(storeId);
    expect(recovered.bootstrap.subjectId).toBe(subjectId);
    await stage('cold-auto-restore', async () => {
      const replacement = await until('automatic-connection', async () => {
        const view = await recovered.client.getUserMcpSettings({ storeId });
        return view.sources[0]?.connection.state === 'ready' ? view.sources[0] : undefined;
      });
      expect(replacement.id).toBe(serverId);
      expect(wire.filter((row) => row.phase === 'cold').map((row) => row.method)).toEqual([
        'server/discover',
        'tools/list',
        'server/discover',
        'tools/list',
      ]);
      expect(effects).toHaveLength(1);
      expect((await recovered.client.getUserMcpOperation('cold-confirm', { storeId })).state).toBe(
        'applied',
      );
      const tool = await effect(recovered.client, 'cold-effect');
      const view = await recovered.client.getView('s');
      expect(
        view.executions.filter(
          (row) =>
            row.runId === tool.runId &&
            ['mcp.connect', 'mcp.source.connection'].includes(row.definitionId),
        ),
      ).toEqual([]);
      expect(tool.definitionVersion).not.toBe(original.tool.definitionVersion);
      expect(effects).toHaveLength(2);
      const old = (await query(recovered.client)).find((row) => row.key === original.row.key)!;
      expect(old).toMatchObject({ live: false, currentCatalogue: null });
      expect(sha(JSON.stringify(old.record))).toBe(original.recordSha);
    });
    await stage('source-drift', async () => {
      const snapshot = await recovered.client.getUserMcpSettings({ storeId });
      expect(snapshot.sources[0]!.connection.state).toBe('ready');
      const before = {
        sockets: socketAttempts.length,
        wire: wire.length,
        effects: effects.length,
        resolutions: readLog('resolution.jsonl').length,
      };
      const changed = JSON.parse(readFileSync(sourcePath, 'utf8'));
      changed.mcpServers.owned.url += '/changed-target';
      assertOpen();
      writeFileSync(sourcePath, JSON.stringify(changed), { mode: 0o600 });
      const stale = await recovered.client.getUserMcpSettings({ storeId });
      expect(stale.sources[0]!.diagnostics).toContain('mcp_source_conflict');
      expect(stale.sources[0]!.connection.state).toBe('failed');
      await recovered.client.updateUserMcpSettings({
        storeId,
        commandId: 'drift-new-connection',
        expectedReadSet: snapshot.readSet!,
        operation: { kind: 'reconnect', serverId },
      });
      const rejected = await until('drift-rejected', async () => {
        const result = await recovered.client.getUserMcpOperation('drift-new-connection', {
          storeId,
        });
        return result.state === 'pending' ? undefined : result;
      });
      expect(rejected).toMatchObject({
        state: 'failed',
        receipt: { code: 'configuration_read_set_conflict' },
      });
      expect({
        sockets: socketAttempts.length,
        wire: wire.length,
        effects: effects.length,
        resolutions: readLog('resolution.jsonl').length,
      }).toEqual(before);
      record({
        phase,
        rejected,
        before,
        after: {
          sockets: socketAttempts.length,
          wire: wire.length,
          effects: effects.length,
          resolutions: readLog('resolution.jsonl').length,
        },
      });
    });
    expect(readLog('credential.jsonl')).toHaveLength(0);
    assertOpen();
    await recovered.close();
    expect(await recovered.exited).toBe(0);
    expect(() => process.kill(recovered.pid, 0)).toThrow();
    const beforeDriftLaunch = wire.length;
    const changed = await stage('changed-target-launch', launch);
    expect(
      (await changed.client.getUserMcpSettings({ storeId })).sources[0]!.connection.state,
    ).toBe('disconnected');
    expect(await changed.client.getExecution(original.tool.id)).toEqual(original.tool);
    await changed.close();
    expect(await changed.exited).toBe(0);
    expect(wire.length).toBe(beforeDriftLaunch);
    expect(effects).toHaveLength(2);
    assertOpen();
    const inspection = Bun.spawn(
      [
        candidate.artifact.executable,
        join(root, 'mcp-cold-records.mjs'),
        profile.dataRoot,
        profile.profile,
        original.tool.id,
        serverId,
        String(original.row.key),
      ],
      { cwd: root, env: candidateEnv, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    );
    owned.push(inspection);
    const [snapshot, diagnostic, code] = await stage('cold-records', () =>
      Promise.all([
        new Response(inspection.stdout).text(),
        new Response(inspection.stderr).text(),
        inspection.exited,
      ]),
    );
    if (code !== 0) throw Error(`cold_record_inspection_failed: ${diagnostic.slice(0, 1000)}`);
    const {
      storeId: observedStoreId,
      originalTool,
      replacementTool,
      oldRecord,
    } = JSON.parse(snapshot);
    expect(observedStoreId).toBe(storeId);
    expect(originalTool).toMatchObject({
      originStoreId: storeId,
      runId: original.tool.runId,
      rootWorkCommandId: 'warm-effect',
      status: 'succeeded',
    });
    expect(replacementTool).toMatchObject({ originStoreId: storeId, status: 'succeeded' });
    expect(sha(JSON.stringify(oldRecord!.value))).toBe(original.recordSha);
    record({
      sqlOriginalTool: originalTool,
      sqlReplacementTool: replacementTool,
      sqlOriginalRecord: oldRecord,
    });
    record({
      originalRecordSha: original.recordSha,
      original,
      storeId,
      subjectId,
      candidateManifestSha: candidate.digest,
      deadlines: {
        businessMs: 10000,
        buildMs: 120000,
        stageMs: 30000,
        testMs: 180000,
      },
    });
    success = true;
  } catch (error) {
    failure = error;
  } finally {
    closing = true;
    const errors: unknown[] = [];
    let businessSettled = false;
    const collect = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        errors.push(error);
      }
    };
    const closePairs = async () => {
      for (const pair of pairs) await collect(() => pair.close());
    };
    try {
      await closePairs();
      for (const child of owned)
        await collect(async () => {
          if (child.exitCode === null) child.kill('SIGKILL');
          await bounded('owned-process-exit', child.exited);
        });
      // Shutdown the owned processes before waiting for in-flight business continuations.
      // This promise is not added to businessWork, so cleanup cannot wait on itself.
      const settlement = Promise.allSettled([...businessWork]);
      await collect(async () => {
        await bounded('business-settle', settlement);
        businessSettled = businessWork.size === 0;
        if (!businessSettled) throw Error('business_cleanup_unconfirmed');
      });
      if (businessSettled) {
        // A launch already in flight can have published a pair during the first close pass.
        await closePairs();
        globalThis.fetch = originalFetch;
      } else {
        // Retain the ledger if settlement is still unknown. Restore only after it is confirmed.
        void settlement.then(() => {
          if (businessWork.size === 0) globalThis.fetch = originalFetch;
        });
      }
    } catch (error) {
      errors.push(error);
    } finally {
      try {
        await collect(async () => {
          await provider?.stop(true);
        });
      } finally {
        try {
          await collect(async () => {
            for (const socket of sockets) socket.destroy();
            if (network)
              await bounded(
                'network-close',
                new Promise<void>((resolve, reject) =>
                  network!.close((error) => (error ? reject(error) : resolve())),
                ),
              );
          });
        } finally {
          cleanupError = errors.length
            ? new AggregateError(errors, 'owned_cleanup_unconfirmed')
            : undefined;
          try {
            for (const name of [
              'permission.jsonl',
              'resolution.jsonl',
              'credential.jsonl',
              'settings.json',
            ]) {
              try {
                if (existsSync(join(root, name)))
                  writeFileSync(join(evidence, name), readFileSync(join(root, name)));
              } catch (error) {
                errors.push(error);
              }
            }
          } finally {
            let credentials: unknown[] = [];
            let resolutions: unknown[] = [];
            try {
              credentials = readLog('credential.jsonl');
              resolutions = readLog('resolution.jsonl');
            } catch (error) {
              errors.push(error);
            }
            let rootRemovalAttempted = false;
            if (success && businessSettled && errors.length === 0) {
              try {
                rootRemovalAttempted = true;
                rmSync(root, { recursive: true, force: true });
                if (existsSync(root)) errors.push(Error('owned_root_removal_unconfirmed'));
              } catch (error) {
                errors.push(error);
              }
            }
            // Capture the actual outcome before publishing the final cleanup claim.
            const rootExists = existsSync(root);
            const rootRemoved = rootRemovalAttempted && !rootExists;
            cleanupError = errors.length
              ? new AggregateError(errors, 'owned_cleanup_unconfirmed')
              : undefined;
            try {
              writeFileSync(
                join(evidence, 'packet.json'),
                JSON.stringify(
                  {
                    success,
                    ...(failure === undefined ? {} : { failure: String(failure) }),
                    facts,
                    http,
                    wire,
                    effects,
                    socketAttempts,
                    modelBodies,
                    credentials,
                    resolutions,
                    owned: owned.map((child) => ({ pid: child.pid, exitCode: child.exitCode })),
                    businessSettled,
                    cleanupConfirmed: businessSettled && cleanupError === undefined,
                    ...(cleanupError === undefined
                      ? {}
                      : { cleanupError: String(cleanupError), cleanupErrors: errors.map(String) }),
                    rootRemoved,
                    rootExists,
                    retainedRoot: rootExists ? root : null,
                  },
                  null,
                  2,
                ),
              );
            } catch (error) {
              errors.push(error);
              cleanupError = new AggregateError(errors, 'evidence_or_cleanup_unconfirmed');
            } finally {
              console.error(
                JSON.stringify({
                  evidence,
                  success,
                  businessSettled,
                  cleanupConfirmed: businessSettled && cleanupError === undefined,
                  ...(failure === undefined ? {} : { failure: String(failure) }),
                  ...(cleanupError === undefined
                    ? {}
                    : { cleanupError: String(cleanupError), cleanupErrors: errors.map(String) }),
                  rootRemoved,
                  rootExists,
                  retainedRoot: rootExists ? root : null,
                }),
              );
            }
          }
        }
      }
    }
  }
  if (cleanupError !== undefined) throw cleanupError;
  if (failure !== undefined) throw failure;
}, 180000);
