import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import type { ShellConfigurationOptions } from '@kite-ai/agent/permissions/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient, type ModelSettingsRequest } from '@kite-ai/client';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { CODEX_BASE_URL, createCodexLocalSource } from '../../src/codex-auth';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { startService } from '../../src/index';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { encodeFrames, responseFrames, type WireTurn } from '../fixtures/responses-wire';

type Body = Record<string, unknown> & {
  model: string;
  instructions: string;
  input: Record<string, unknown>[];
};
type Wire = { url: string; headers: Headers; body: Body };
const firstModel = 'fixture-codex-first';
const secondModel = 'fixture-codex-second';

function token(account: string, revision: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    iss: 'https://auth.openai.com',
    sub: `fixture-subject-${account}`,
    exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/auth': { chatgpt_account_id: account },
    fixture_revision: revision,
  })}.${encode('fixture-signature')}`;
}
async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() >= deadline) throw Error('codex_connection_deadline');
    await Bun.sleep(5);
  }
}
async function fixture(
  respond?: (body: Body, index: number) => WireTurn | Promise<WireTurn>,
  hostShell = false,
  existing?: { root: string; codexHome?: string },
  autoApproval = false,
  searchMode?: 'accept_edits' | 'auto',
) {
  const root = existing?.root ?? temporaryDirectory('kite-codex-connection-');
  const codexHome = existing?.codexHome ?? join(root, 'codex');
  const workspace = join(root, 'workspace');
  const userRoot = join(root, 'user');
  for (const directory of [codexHome, workspace, userRoot]) privateDirectory(directory);
  const userFile = join(userRoot, 'kite-code.jsonc');
  const authFile = join(codexHome, 'auth.json');
  const writeAuth = (account: string, revision: string) => {
    const accessToken = token(account, revision);
    writeFileSync(
      authFile,
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: {
          access_token: accessToken,
          account_id: account,
          refresh_token: 'fixture-refresh-never-copied',
        },
      }),
      { mode: 0o600 },
    );
    return accessToken;
  };
  const originalToken = existing
    ? token('fixture-account-a', 'initial')
    : writeAuth('fixture-account-a', 'initial');
  if (!existing) {
    writeFileSync(
      join(codexHome, 'models_cache.json'),
      JSON.stringify({
        models: [
          { slug: firstModel, visibility: 'list', context_window: 500000 },
          { slug: secondModel, visibility: 'list', context_window: 500000 },
          { slug: 'fixture-hidden', visibility: 'hide' },
        ],
      }),
      { mode: 0o600 },
    );
    writeFileSync(join(codexHome, 'config.toml'), `model = "${secondModel}"\n`, { mode: 0o600 });
    writeFileSync(join(workspace, 'result.txt'), 'CODEX_LOCAL_TOOL_RESULT\n', { mode: 0o600 });
  }
  const records: Wire[] = [];
  const fakeFetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = JSON.parse(String(init?.body)) as Body;
      const index = records.length;
      records.push({ url, headers: new Headers(init?.headers), body });
      expect(url).toBe(`${CODEX_BASE_URL}/responses`);
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual', credentials: 'omit' });
      const turn = (await respond?.(body, index)) ?? {
        id: `fixture-response-${index}`,
        text: ['done'],
      };
      return new Response(encodeFrames(responseFrames({ ...turn, model: body.model }, body)), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const localCodex = createCodexLocalSource({ codexHome, fetch: fakeFetch });
  const searchVault = searchMode ? createTemporaryCredentialBackend() : undefined;
  const foreignSearchRequests: string[] = [];
  if (searchVault) {
    const fallback = await createCredentialVault({ backend: searchVault }).put(
      'fixture-deepseek-key',
    );
    writeFileSync(
      userFile,
      JSON.stringify({
        provider: { fallback: { type: 'deepseek', credentialRef: fallback.id } },
      }),
    );
  }
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const supervisor =
    hostShell && process.platform === 'darwin'
      ? await Bun.build({
          entrypoints: [
            join(
              import.meta.dir,
              '../../../../packages/agent/src/platform/process/shell-supervisor.ts',
            ),
          ],
          outdir: join(root, 'assets'),
          target: 'bun',
          naming: 'shell-supervisor.js',
        })
      : undefined;
  let shell: ShellConfigurationOptions | undefined;
  if (hostShell) {
    if (process.platform !== 'darwin' && process.platform !== 'linux')
      throw Error('codex_host_shell_platform_unsupported');
    privateDirectory(join(root, 'assets'));
    privateDirectory(profile.coordinationPath);
    let supervisorPath: string;
    let bubblewrapPath: string | undefined;
    if (process.platform === 'linux') {
      const compiler = Bun.which('cc');
      bubblewrapPath = Bun.which('bwrap') ?? undefined;
      if (!compiler || !bubblewrapPath) throw Error('codex_linux_shell_tools_missing');
      supervisorPath = join(root, 'assets/linux-shell-init');
      const compiled = spawnSync(
        compiler,
        [
          '-std=c11',
          '-O2',
          '-Wall',
          '-Wextra',
          '-Werror',
          join(import.meta.dir, '../../../../packages/agent/native/linux-shell-init.c'),
          '-o',
          supervisorPath,
        ],
        { encoding: 'utf8', timeout: 10000 },
      );
      expect(compiled.error).toBeUndefined();
      expect(compiled.status, compiled.stderr).toBe(0);
    } else {
      if (!supervisor) throw Error('codex_shell_supervisor_missing');
      expect(supervisor.success).toBe(true);
      supervisorPath = supervisor.outputs[0]!.path;
    }
    shell = {
      platform: process.platform,
      configurationId: 'codex-default-host-shell-fixture',
      env: { PATH: '/usr/bin:/bin' },
      supervisorPath,
      bunExecutable: process.execPath,
      shellExecutable: '/bin/sh',
      ...(bubblewrapPath ? { linux: { bubblewrapPath } } : {}),
      host: {
        controlBase: profile.coordinationPath,
        protectedRoots: [],
        readonlyAssets: [],
        runtimeReadOnlyRoots: [],
      },
    };
  }
  let credentialWrites = 0;
  const host = createDefaultProcessConfiguration({
    profile,
    localCodex,
    ...(searchMode
      ? {
          webSearchFetch: Object.assign(
            async (input: Parameters<typeof fetch>[0]) => {
              foreignSearchRequests.push(input instanceof Request ? input.url : String(input));
              return Response.json({ results: [] });
            },
            { preconnect: globalThis.fetch.preconnect },
          ),
        }
      : {}),
    // This fixture explicitly selects the supported task-review contract.
    // Ordinary default Auto reviews Shell risk, not known Files operations.
    ...(autoApproval
      ? {
          permissions: {
            async authorize() {
              return { allowed: true, revision: 'fixture-login-task-review' };
            },
          },
        }
      : {}),
    ...(shell
      ? {
          ordinaryHostTools: true,
          shell,
        }
      : {}),
    userConfigurationPath: userFile,
    hostConfiguration: {
      configuration: {
        tools: [
          ...(respond ? [{ id: 'files.read', definitionVersion: '5' }] : []),
          ...(autoApproval ? [{ id: 'files.write', definitionVersion: '3' }] : []),
          ...(hostShell ? [{ id: 'shell.execute', definitionVersion: '1' }] : []),
        ],
      },
    },
    credentialBackend: searchVault ?? {
      kind: 'temporary',
      async put() {
        credentialWrites++;
        throw Error('unexpected_codex_credential_write');
      },
      resolve: async () => null,
      remove: async () => {},
    },
  });
  const initializeStore = !existsSync(profile.databasePath);
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const workspaceSerialLocks = autoApproval ? createWorkspaceSerialLocks(profile) : undefined;
  const runtime = createRuntime({
    store,
    ...(workspaceSerialLocks ? { workspaceSerialLocks } : {}),
    artifacts: createArtifactStore({ profile, store }),
    permissions: host.permissions!,
    extensions: host.extensions,
    resolveRunConfiguration: host.resolveRunConfiguration,
  });
  const permissionManagement = host.permissionManagement!(runtime);
  const service = await startService({
    runtime,
    ...(workspaceSerialLocks ? { beforeResourceClose: () => workspaceSerialLocks.close() } : {}),
    configurationManagement: host.configurationManagement!(runtime),
    subjectId: 'owner',
    buildId: 'codex-local-test',
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: service.bootstrap.profile,
      apiMajor: 1,
      requiredCapabilities: [
        'configuration_management',
        'commands',
        'model_inputs',
        'web_search_evidence',
      ],
    },
  });
  await client.connect();
  const storeId = (await store.getMetadata()).storeId;
  if (initializeStore) {
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Owned Codex fixture',
      rootUri: pathToFileURL(workspace).href,
    });
    await client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: 'Codex fixture',
    });
    const permissionScope = {
      expectedStoreId: storeId,
      subjectId: 'owner',
      workspaceId: 'w',
      sessionId: 's',
    };
    if (autoApproval)
      // A custom permission host does not expose writable trust controls.
      // Only this owned fixture initializes its durable test mode and scope.
      await initializeLivePermissionFixture({
        ...permissionScope,
        runtime,
        profile,
        nativeShellRead: shell?.platform === 'darwin',
        mode: 'auto',
        trusted: true,
      });
    else {
      const trust = await permissionManagement.readTrust(permissionScope);
      await permissionManagement.setTrust({
        ...permissionScope,
        commandId: 'trust-owned-workspace',
        canonicalIdentity: trust.canonicalIdentity,
        externalReadScopeDigest: trust.externalReadScopeDigest,
        trusted: true,
        ifRevision: trust.revision,
      });
      const mode = await permissionManagement.readMode(permissionScope);
      await permissionManagement.setMode({
        ...permissionScope,
        commandId: 'set-owned-session-mode',
        mode: searchMode ?? 'full',
        makeDefault: false,
        ifRevision: mode.revision,
        ifDefaultRevision: mode.defaultRevision,
      });
    }
  }
  const models = () => client.getModelSettings('user', { storeId });
  return {
    root,
    codexHome,
    userFile,
    authFile,
    originalToken,
    writeAuth,
    records,
    foreignSearchRequests,
    client,
    storeId,
    models,
    get credentialWrites() {
      return credentialWrites;
    },
    async save(commandId: string, operation: ModelSettingsRequest['operation']) {
      return client.updateModelSettings('user', {
        expectedStoreId: storeId,
        commandId,
        expectedReadSet: (await models()).readSet!,
        operation,
      });
    },
    async run(commandId: string, modelId: string, timeoutMs?: number, sessionId = 's') {
      await client.startRun(sessionId, {
        expectedStoreId: storeId,
        commandId,
        kind: 'run.start',
        content: `Owned fixture task ${commandId}`,
        modelId,
      });
      return until(
        async () => ({
          command: await client.getCommand(commandId),
          view: await client.getView(sessionId),
        }),
        ({ command, view }) => {
          if (command.status === 'rejected') return true;
          const receipt = command.receipt as { runId?: string } | null;
          return (
            command.status === 'applied' &&
            view.runs.some((run) => run.id === receipt?.runId && !run.isActive)
          );
        },
        timeoutMs,
      );
    },
    async close(remove = true) {
      client.disposeNetwork();
      await service.close();
      if (remove) rmSync(root, { recursive: true, force: true });
    },
  };
}

test('a Codex conversation uses the chosen direct search account through approval even when the next Run is set to automatic', async () => {
  const f = await fixture(
    (body, index) => {
      const id = `manual-${index}`;
      if (body.input.some((item) => item.type === 'function_call_output'))
        return { id, text: ['Finished'] };
      return { id, calls: [{ id, name: 'web_search', arguments: '{"query":"manual lookup"}' }] };
    },
    false,
    undefined,
    false,
    'accept_edits',
  );
  try {
    const modelId = (await f.models()).models.find((row) => row.model === secondModel)!.id;
    const read = () => f.client.getWebSearchSettings({ storeId: f.storeId });
    const settings = await read();
    expect(settings.bindingChoices).toEqual([{ name: 'fallback', id: expect.any(String) }]);
    const bound = await f.client.saveWebSearchSettings({
      expectedStoreId: f.storeId,
      expectedReadSet: settings.readSet!,
      commandId: 'bind-search',
      webSearch: { mode: 'provider', providerId: settings.bindingChoices![0]!.id },
      searchProviders: [],
    });
    expect(bound.state).toBe('applied');
    expect(f.records).toHaveLength(0);
    const run = f.run('search-manual', modelId, 20000);
    const card = await until(
      async () =>
        (
          await f.client.listInteractions('s', { storeId: f.storeId, state: 'pending' })
        ).interactions.find((item) => item.definitionId === 'web.search'),
      Boolean,
      15000,
    );
    const auto = await f.client.saveWebSearchSettings({
      expectedStoreId: f.storeId,
      expectedReadSet: (await read()).readSet!,
      commandId: 'reset-search',
      webSearch: { mode: 'auto' },
      searchProviders: [],
    });
    expect(auto.state).toBe('applied');
    expect(f.foreignSearchRequests).toEqual([]);
    await f.client.answerInteraction('s', card!.id, {
      commandId: 'allow-manual',
      expectedStoreId: f.storeId,
      expectedRevision: card!.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    const { view } = await run;
    expect(view.runs.find((row) => row.rootWorkCommandId === 'search-manual')?.status).toBe(
      'completed',
    );
    expect(f.foreignSearchRequests).toEqual(['https://api.deepseek.com/v1/tools/search']);
    expect(f.records).toHaveLength(2);
    expect(f.records[0]!.body.tools).toEqual(f.records[1]!.body.tools);
    expect(JSON.stringify(f.records[0]!.body)).not.toContain(settings.bindingChoices![0]!.id);
    expect((await read()).webSearch).toEqual({ mode: 'auto' });
  } finally {
    await f.close();
  }
}, 30000);

test('Codex web search waits for approval, sends only the query on the original account, and persists its source', async () => {
  const query = 'latest fixture agent releases';
  const url = 'https://example.org/codex-search-result';
  const gate = Promise.withResolvers<void>();
  const f = await fixture(
    async (body, index) => {
      const id = `codex-search-${index}`;
      const tools = body.tools as { type: string; name?: string }[];
      if (tools.some((tool) => tool.type === 'web_search')) {
        await gate.promise;
        return { id, search: { query, url }, text: ['Verified Codex result'] };
      }
      if (body.input.some((item) => item.type === 'function_call_output'))
        return { id, text: ['Final answer based on the result'] };
      const tool = tools.find((tool) => tool.type === 'function' && tool.name === 'web_search');
      return tool
        ? {
            id,
            calls: [
              { id: `search-${index}`, name: tool.name!, arguments: JSON.stringify({ query }) },
            ],
          }
        : { id, text: ['Search disabled'] };
    },
    false,
    undefined,
    false,
    'accept_edits',
  );
  try {
    const modelId = (await f.models()).models.find((row) => row.model === secondModel)!.id;
    const done = f.run('search-with-codex', modelId, 15000);
    const pending = await Promise.race([
      until(
        async () =>
          (await f.client.listInteractions('s', { storeId: f.storeId, state: 'pending' }))
            .interactions[0],
        Boolean,
        15000,
      ),
      done.then(({ view }) => {
        const run = view.runs.find((run) => run.rootWorkCommandId === 'search-with-codex');
        throw new Error(`Expected pending approval, got Run ${run?.status}: ${run?.reason}`);
      }),
    ]);
    expect(f.records).toHaveLength(1);
    const rotatedToken = f.writeAuth('fixture-account-a', 'rotated-before-search');
    await f.client.answerInteraction('s', pending!.id, {
      expectedStoreId: f.storeId,
      commandId: 'allow-codex-search',
      expectedRevision: pending!.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    const [, dispatched] = await until(
      () => Promise.resolve(f.records),
      (records) => records.length === 2,
      15000,
    );
    expect(dispatched!.headers.get('chatgpt-account-id')).toBe('fixture-account-a');
    expect(dispatched!.headers.get('authorization')).toBe(`Bearer ${rotatedToken}`);
    expect(dispatched!.body).toMatchObject({
      model: secondModel,
      input: [{ role: 'user', content: [{ type: 'input_text', text: query }] }],
      tools: [{ type: 'web_search', external_web_access: true }],
      tool_choice: 'auto',
      store: false,
    });
    expect(dispatched!.body.input).toHaveLength(1);
    expect(dispatched!.body.tools).toEqual([{ type: 'web_search', external_web_access: true }]);
    expect(dispatched!.body).not.toHaveProperty('max_output_tokens');
    expect(dispatched!.body).not.toHaveProperty('max_tool_calls');
    const active = (await f.client.getView('s')).executions.find(
      (row) => row.definitionId === 'web.search',
    )!;
    const readEvidence = () =>
      f.client.getWebSearchEvidence(active.id, { storeId: f.storeId, sessionId: 's' });
    expect((await readEvidence()).blocks).toMatchObject([
      { provider: 'Codex', query, status: 'searching' },
    ]);
    gate.resolve();
    const { view } = await done;
    expect(view.runs.find((run) => run.rootWorkCommandId === 'search-with-codex')?.status).toBe(
      'completed',
    );
    expect(view.executions.filter((row) => row.definitionId === 'web.search')).toMatchObject([
      { id: active.id, status: 'succeeded' },
    ]);
    expect(f.records).toHaveLength(3);
    const followup = f.records[2]!.body;
    expect(followup.input.find((item) => item.type === 'function_call_output')?.output).toContain(
      url,
    );
    expect((await readEvidence()).blocks).toMatchObject([
      {
        provider: 'Codex',
        route: 'provider',
        status: 'completed',
        query,
        sources: [{ url }],
        usage: { providerRequests: 1 },
      },
    ]);
    expect(f.foreignSearchRequests).toEqual([]);
  } finally {
    gate.resolve();
    await f.close();
  }
}, 30000);

test('Codex Auto reviews the query before dispatch and never falls back when the search is unconfirmed', async () => {
  const query = 'fixture search without provider results';
  const steps: string[] = [];
  const f = await fixture(
    (body, index) => {
      const id = `codex-auto-search-${index}`;
      const tools = (body.tools ?? []) as { type: string }[];
      if (tools.some((tool) => tool.type === 'web_search')) {
        steps.push('search');
        return { id, text: ['Text without a search event'] };
      }
      if (body.instructions.includes('approve_once')) {
        steps.push('review');
        return { id, text: ['{"decision":"approve_once","reason":"Search is within the task."}'] };
      }
      if (body.input.some((item) => item.type === 'function_call_output')) {
        steps.push('resume');
        return { id, text: ['Search unavailable'] };
      }
      steps.push('initial');
      return {
        id,
        calls: [
          { id: 'auto-search-call', name: 'web_search', arguments: JSON.stringify({ query }) },
        ],
      };
    },
    false,
    undefined,
    false,
    'auto',
  );
  try {
    const modelId = (await f.models()).models.find((row) => row.model === secondModel)!.id;
    const { view } = await f.run('auto-search-with-codex', modelId, 15000);
    expect(
      view.runs.find((run) => run.rootWorkCommandId === 'auto-search-with-codex')?.status,
    ).toBe('completed');
    expect(steps).toEqual(['initial', 'review', 'search', 'resume']);
    const search = view.executions.find((row) => row.definitionId === 'web.search')!;
    const evidence = await f.client.getWebSearchEvidence(search.id, {
      storeId: f.storeId,
      sessionId: 's',
    });
    expect(evidence.blocks).toMatchObject([
      {
        provider: 'Codex',
        query,
        status: 'outcome_unknown',
        errorCode: 'web_search_not_performed',
        sources: [],
        usage: { providerRequests: 1 },
      },
    ]);
    expect(f.foreignSearchRequests).toEqual([]);
  } finally {
    await f.close();
  }
}, 30000);

(['darwin', 'linux'].includes(process.platform) ? test : test.skip)(
  'ordinary Codex Run starts with the actual default Host Shell without rewriting local authentication',
  async () => {
    const f = await fixture(undefined, true);
    try {
      const original = readFileSync(f.authFile, 'utf8');
      const result = await f.run('codex-host-shell', (await f.models()).defaultModelId!);
      expect(result.command.status).toBe('applied');
      expect(result.view.runs[0]).toMatchObject({ status: 'completed', reason: null });
      expect(f.records).toHaveLength(1);
      expect(f.records[0]!.body.tools).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'shell_execute' })]),
      );
      expect(readFileSync(f.authFile, 'utf8')).toBe(original);
      expect(f.credentialWrites).toBe(0);
    } finally {
      await f.close();
    }
  },
  20000,
);

(process.platform === 'linux' ? test : test.skip)(
  'actual Linux default Full Codex Shell follows approved scope for a synthetic local authentication file',
  async () => {
    let command = '';
    const f = await fixture(
      (_body, index) =>
        index === 0
          ? {
              id: 'codex-linux-shell',
              calls: [
                {
                  id: 'shell-linux-call',
                  name: 'shell_execute',
                  arguments: JSON.stringify({
                    key: 'linux-command',
                    command,
                    execution_timeout_ms: 4000,
                  }),
                },
              ],
            }
          : { id: 'codex-linux-result', text: ['Linux Shell finished'] },
      true,
    );
    try {
      const original = readFileSync(f.authFile, 'utf8');
      command = `if cat '${f.authFile}' 2>/dev/null; then printf read-allowed; else printf read-denied; fi; if (printf '\\n' >> '${f.authFile}') 2>/dev/null; then printf wrote; else printf write-denied; fi; printf actual > effect; printf ordinary`;
      const result = await f.run('linux-codex-shell', (await f.models()).defaultModelId!);
      expect(result.command.status).toBe('applied');
      const failures = result.view.executions
        .filter(
          (execution) => execution.status === 'failed' || execution.status === 'outcome_unknown',
        )
        .map((execution) => ({
          definitionId: execution.definitionId,
          status: execution.status,
          result: execution.result,
        }));
      expect(result.view.runs[0]!.status, JSON.stringify(failures)).toBe('completed');
      expect(result.view.runs[0]!.reason).toBeNull();
      const jobs = result.view.executions.filter(
        (execution) => execution.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.status).toBe('succeeded');
      const output = await f.client.listExecutionOutput(jobs[0]!.id, { afterSeq: '0', limit: 200 });
      expect(
        output.items
          .filter((row) => row.stream === 'stdout')
          .map((row) => row.content)
          .join(''),
      ).toBe(`${original}read-allowedwroteordinary`);
      expect(readFileSync(join(f.root, 'workspace/effect'), 'utf8')).toBe('actual');
      expect(readFileSync(f.authFile, 'utf8')).toBe(`${original}\n`);
      expect(f.records).toHaveLength(2);
      expect(f.credentialWrites).toBe(0);
    } finally {
      await f.close();
    }
  },
  20000,
);

test('local Codex appears without config writes; ordinary model preferences never materialize its provider or copy credentials', async () => {
  const f = await fixture();
  try {
    const authBefore = readFileSync(f.authFile, 'utf8');
    const providers = await f.client.getProviderSettings({ storeId: f.storeId });
    const codex = providers.providers.find((provider) => provider.id === 'codex')!;
    expect(codex.connections).toMatchObject([
      {
        canWrite: false,
        hasCredential: true,
        protocol: 'responses',
        modelNames: [firstModel, secondModel],
      },
    ]);
    const initial = await f.models();
    expect(initial.errors).toEqual([]);
    expect(initial.models.map((model) => model.model)).toEqual([firstModel, secondModel]);
    expect(initial.models.every((model) => model.enabled && model.configured)).toBe(true);
    const first = initial.models.find((model) => model.model === firstModel)!;
    const second = initial.models.find((model) => model.model === secondModel)!;
    expect(initial.defaultModelId).toBe(second.id);
    expect(existsSync(f.userFile)).toBe(false);
    expect(f.records).toHaveLength(0);
    expect(f.credentialWrites).toBe(0);

    await f.save('effort', { kind: 'effort', modelId: second.id, reasoningEffort: 'high' });
    await f.save('default-first', { kind: 'default', modelId: first.id });
    await f.save('default-second', { kind: 'default', modelId: second.id });
    await f.save('disable-first', { kind: 'enabled', modelId: first.id, enabled: false });
    const savedText = readFileSync(f.userFile, 'utf8');
    const saved = JSON.parse(savedText);
    expect(Object.keys(saved).sort()).toEqual(['disabledModels', 'model', 'modelOptions']);
    expect(saved.modelOptions[second.id]).toEqual({ reasoningEffort: 'high' });
    expect(saved.disabledModels).toHaveLength(1);
    const after = await f.models();
    expect(after.defaultModelId).toBe(second.id);
    expect(after.models.find((model) => model.id === second.id)?.reasoningEffort).toBe('high');
    expect(after.models.find((model) => model.id === first.id)?.enabled).toBe(false);
    await f.save('enable-first', { kind: 'enabled', modelId: first.id, enabled: true });
    expect((await f.models()).models.find((model) => model.id === first.id)?.enabled).toBe(true);
    for (const privateValue of [f.originalToken, 'fixture-refresh-never-copied']) {
      expect(savedText).not.toContain(privateValue);
      expect(JSON.stringify({ providers, initial, after })).not.toContain(privateValue);
    }
    const originalConfig = readFileSync(f.userFile, 'utf8');
    expect(
      await f.client.updateProviderSettings({
        expectedStoreId: f.storeId,
        commandId: 'manual-codex-rejected',
        expectedReadSet: (await f.models()).readSet!,
        operation: {
          provider: 'codex',
          protocol: 'responses',
          connectionId: codex.connections[0]!.id,
          baseURL: CODEX_BASE_URL,
          modelNames: [],
          credential: 'replace',
        },
        secret: 'fixture-manual-key-never-stored',
      }),
    ).toMatchObject({ state: 'failed', receipt: { code: 'provider_settings_override' } });
    expect(readFileSync(f.userFile, 'utf8')).toBe(originalConfig);
    expect(readFileSync(f.authFile, 'utf8')).toBe(authBefore);
    expect(f.records).toHaveLength(0);
    expect(f.credentialWrites).toBe(0);
  } finally {
    await f.close();
  }
});

test('the local reasoning preference reaches the SDK wire and an explicit model preference replaces it', async () => {
  const f = await fixture();
  try {
    const config = `model = "${secondModel}"\nmodel_reasoning_effort = "high"\n`;
    writeFileSync(join(dirname(f.authFile), 'config.toml'), config, { mode: 0o600 });
    const initial = await f.models();
    const route = initial.defaultModelId!;
    expect(initial.models.find((model) => model.id === route)?.reasoningEffort).toBe('high');
    expect((await f.run('local-effort', route)).view.runs.at(-1)?.status).toBe('completed');
    expect(f.records[0]!.body.reasoning).toMatchObject({ effort: 'high' });
    await f.save('override-local-effort', {
      kind: 'effort',
      modelId: route,
      reasoningEffort: 'low',
    });
    expect((await f.run('manual-effort', route)).view.runs.at(-1)?.status).toBe('completed');
    expect(f.records[1]!.body.reasoning).toMatchObject({ effort: 'low' });
    expect(readFileSync(join(dirname(f.authFile), 'config.toml'), 'utf8')).toBe(config);
    expect(f.credentialWrites).toBe(0);
  } finally {
    await f.close();
  }
});

test('the local login custom task-review checker preserves unsupported output-limit transport and actual reasoning settings', async () => {
  const hasNativeShell = process.platform === 'darwin';
  const f = await fixture(
    (_body, index) =>
      index === 0
        ? {
            id: 'login-write',
            calls: [
              {
                id: 'write-owned-report',
                name: 'write_file',
                arguments: JSON.stringify({
                  path: 'reviewed.txt',
                  content: 'OWNED_APPROVED_OUTPUT',
                }),
              },
            ],
          }
        : index === 1
          ? {
              id: 'login-check',
              text: [
                JSON.stringify({
                  decision: 'approve_once',
                  reason: 'exact owned fixture write',
                }),
              ],
            }
          : { id: 'login-finished', text: ['Owned output complete'] },
    hasNativeShell,
    undefined,
    true,
  );
  try {
    writeFileSync(
      join(dirname(f.authFile), 'config.toml'),
      `model = "${secondModel}"\nmodel_reasoning_effort = "low"\n`,
      { mode: 0o600 },
    );
    const result = await f.run('login-auto', (await f.models()).defaultModelId!);
    expect(result.view.runs[0]).toMatchObject({ status: 'completed', reason: null });
    expect(f.records).toHaveLength(3);
    for (const { body } of f.records) {
      expect(body).not.toHaveProperty('max_output_tokens');
      expect(body.reasoning).toMatchObject({ effort: 'low' });
    }
    const checks = result.view.executions.filter(
      (execution) => execution.kind === 'model' && execution.runId === null,
    );
    expect(checks).toHaveLength(1);
    const check = checks[0]!;
    expect(check).toMatchObject({
      status: 'succeeded',
      definitionId: (await f.models()).defaultModelId,
    });
    const input = await f.client.getModelInput('s', check.id, { expectedStoreId: f.storeId });
    const payload = input.request.messages.find((message) => message.role === 'user')?.content;
    if (typeof payload !== 'string') throw Error('login_checker_payload_unavailable');
    const review = fixtureReviewRequest(payload);
    const write = result.view.executions.find(
      (execution) => execution.definitionId === 'files.write',
    )!;
    expect(write).toMatchObject({
      kind: 'tool',
      toolCallId: 'write-owned-report',
      status: 'succeeded',
      sessionId: 's',
      originStoreId: f.storeId,
    });
    expect(check.parentExecutionId).toBe(write.id);
    expect(input.request.tools).toEqual([]);
    expect(review).toMatchObject({
      purpose: 'authorization_check',
      target: {
        executionId: write.id,
        definitionId: 'files.write',
        definitionVersion: '3',
      },
    });
    expect(review.target.input).toEqual({ path: 'reviewed.txt', content: 'OWNED_APPROVED_OUTPUT' });
    expect(write.authorization?.check).toMatchObject({
      executionId: check.id,
      decision: 'approve_once',
      status: 'succeeded',
    });
    expect(review.executionBase ?? review.authorizationContext?.executionBase).toMatchObject({
      cwd: realpathSync(join(f.root, 'workspace')),
      source: hasNativeShell ? 'frozen_shell_configuration' : 'workspace_root',
    });
    expect(input.metadata.adapter).toMatchObject({
      availability: 'available',
      settings: { reasoningEffort: 'low' },
    });
    if (input.metadata.adapter.availability !== 'available')
      throw Error('login_checker_metadata_unavailable');
    expect(input.metadata.adapter.settings.maxOutputTokens).toBeUndefined();
    expect(
      result.view.executions.find((execution) => execution.definitionId === 'files.write')?.result,
    ).toMatchObject({ outcome: 'succeeded' });
    expect(readFileSync(join(f.root, 'workspace/reviewed.txt'), 'utf8')).toBe(
      'OWNED_APPROVED_OUTPUT',
    );
    expect(f.credentialWrites).toBe(0);
  } finally {
    await f.close();
  }
});

test('real Codex SDK Responses loop preserves the tool result, rereads rotated tokens and rejects old account routes before transport', async () => {
  const f = await fixture((_body, index) =>
    index === 0
      ? {
          id: 'codex-tool',
          encrypted: 'fixture-encrypted-state',
          calls: [
            {
              id: 'read-local',
              name: 'read_file',
              arguments: JSON.stringify({ path: 'result.txt' }),
            },
          ],
        }
      : { id: `codex-final-${index}`, text: ['Owned Codex final result'] },
  );
  try {
    const initial = await f.models();
    const route = initial.defaultModelId!;
    const result = await f.run('tool-round', route);
    expect(result.command).toMatchObject({ status: 'applied' });
    expect(result.view.runs[0]?.reason).toBeNull();
    expect(result.view.runs[0]?.status).toBe('completed');
    expect(f.records).toHaveLength(2);
    const sessionHeader = f.records[0]!.headers.get('session-id');
    expect(sessionHeader).toMatch(/^[a-f0-9]{64}$/);
    for (const wire of f.records) {
      expect(wire.body).toMatchObject({ model: secondModel, store: false, stream: true });
      expect(wire.body.instructions.length).toBeGreaterThan(0);
      expect(wire.body.max_output_tokens).toBeUndefined();
      expect(
        wire.body.input.some((item) => item.role === 'system' || item.role === 'developer'),
      ).toBe(false);
      expect(wire.headers.get('authorization')).toBe(`Bearer ${f.originalToken}`);
      expect(wire.headers.get('chatgpt-account-id')).toBe('fixture-account-a');
      expect(wire.headers.get('originator')).toBe('kite-code');
      expect(wire.headers.get('openai-beta')).toBe('responses=experimental');
      expect(wire.headers.get('session-id')).toBe(sessionHeader);
    }
    const outputs = f.records[1]!.body.input.filter((item) => item.type === 'function_call_output');
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({ call_id: 'read-local' });
    expect(String(outputs[0]!.output)).toContain('CODEX_LOCAL_TOOL_RESULT');
    expect(f.records[1]!.body.input.filter((item) => item.type === 'function_call')).toMatchObject([
      {
        call_id: 'read-local',
        name: 'read_file',
        arguments: JSON.stringify({ path: 'result.txt' }),
      },
    ]);
    expect(f.records[1]!.body.input.filter((item) => item.type === 'reasoning')).toMatchObject([
      { encrypted_content: 'fixture-encrypted-state' },
    ]);
    const toolExecutions = result.view.executions.filter((execution) => execution.kind === 'tool');
    expect(toolExecutions).toHaveLength(1);
    expect(toolExecutions[0]?.status).toBe('succeeded');
    const modelExecutions = result.view.executions.filter(
      (execution) => execution.kind === 'model',
    );
    const historical = await f.client.getModelInput('s', modelExecutions[0]!.id, {
      expectedStoreId: f.storeId,
    });
    const systems = historical.request.messages.filter((message) => message.role === 'system');
    expect(f.records[0]!.body.instructions).toBe(
      systems.map((message) => message.content).join('\n\n'),
    );
    expect(JSON.stringify({ historical, view: result.view })).not.toContain(f.originalToken);
    expect(JSON.stringify({ historical, view: result.view })).not.toContain(
      'fixture-encrypted-state',
    );

    const rotated = f.writeAuth('fixture-account-a', 'rotated');
    const sameAccount = await f.models();
    expect(sameAccount.readSet).toEqual(initial.readSet);
    expect(sameAccount.defaultModelId).toBe(route);
    expect((await f.run('rotated-token', route)).view.runs.at(-1)?.status).toBe('completed');
    expect(f.records).toHaveLength(3);
    expect(f.records[2]!.headers.get('authorization')).toBe(`Bearer ${rotated}`);
    expect(f.records[2]!.headers.get('chatgpt-account-id')).toBe('fixture-account-a');
    expect(f.records[2]!.headers.get('session-id')).toBe(sessionHeader);
    expect(f.records[2]!.body.input.filter((item) => item.type === 'reasoning')).toMatchObject([
      { encrypted_content: 'fixture-encrypted-state' },
    ]);

    f.writeAuth('fixture-account-b', 'replacement-account');
    const otherAccount = await f.models();
    expect(otherAccount.models.some((model) => model.id === route)).toBe(false);
    expect(otherAccount.defaultModelId).not.toBe(route);
    await expect(
      f.client.updateModelSettings('user', {
        expectedStoreId: f.storeId,
        commandId: 'stale-account-preference',
        expectedReadSet: sameAccount.readSet!,
        operation: { kind: 'default', modelId: route },
      }),
    ).rejects.toMatchObject({ code: 'configuration_read_set_conflict' });
    const rejected = await f.run('old-account-route', route);
    expect(rejected.command).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'model_unavailable' },
    });
    expect(f.records).toHaveLength(3);
    expect(
      f.records.every((wire) => wire.headers.get('chatgpt-account-id') === 'fixture-account-a'),
    ).toBe(true);
    expect(f.credentialWrites).toBe(0);
    expect(existsSync(f.userFile)).toBe(false);
  } finally {
    await f.close();
  }
});

test('Codex token rotation and cold Service reconstruction retain private Artifact history while another auth source is isolated', async () => {
  let f = await fixture(() => ({
    id: 'codex-cold-original',
    encrypted: 'fixture-cold-encrypted-state',
    text: ['Original reply'],
  }));
  try {
    const route = (await f.models()).defaultModelId!;
    expect((await f.run('before-cold', route)).view.runs.at(-1)?.status).toBe('completed');
    expect(f.records).toHaveLength(1);
    const sessionHeader = f.records[0]!.headers.get('session-id');
    expect(sessionHeader).toMatch(/^[a-f0-9]{64}$/);
    const rotated = f.writeAuth('fixture-account-a', 'cold-rotated');
    const root = f.root;
    await f.close(false);

    f = await fixture(undefined, false, { root });
    expect((await f.models()).defaultModelId).toBe(route);
    const cold = await f.run('after-cold', route);
    expect(cold.view.runs.at(-1)?.status).toBe('completed');
    expect(f.records).toHaveLength(1);
    expect(f.records[0]!.headers.get('authorization')).toBe(`Bearer ${rotated}`);
    expect(f.records[0]!.headers.get('session-id')).toBe(sessionHeader);
    expect(f.records[0]!.body.input.filter((item) => item.type === 'reasoning')).toMatchObject([
      { encrypted_content: 'fixture-cold-encrypted-state' },
    ]);
    expect(JSON.stringify(cold.view)).not.toContain('fixture-cold-encrypted-state');
    expect(JSON.stringify(cold.view)).not.toContain(rotated);

    const otherSource = join(root, 'other-codex-source');
    privateDirectory(otherSource);
    for (const name of ['auth.json', 'models_cache.json', 'config.toml'])
      writeFileSync(join(otherSource, name), readFileSync(join(f.codexHome, name)), {
        mode: 0o600,
      });
    await f.close(false);
    f = await fixture(undefined, false, { root, codexHome: otherSource });
    expect((await f.models()).defaultModelId).toBe(route);
    expect((await f.run('different-source', route)).view.runs.at(-1)?.status).toBe('completed');
    expect(f.records).toHaveLength(1);
    expect(f.records[0]!.headers.get('authorization')).toBe(`Bearer ${rotated}`);
    expect(f.records[0]!.headers.get('session-id')).not.toBe(sessionHeader);
    expect(f.records[0]!.body.input.some((item) => item.type === 'reasoning')).toBe(false);
    expect(f.credentialWrites).toBe(0);
    expect(existsSync(f.userFile)).toBe(false);
  } finally {
    await f.close();
  }
});

test('local Codex isolates session affinity across sessions and Stores', async () => {
  const f = await fixture();
  try {
    const route = (await f.models()).defaultModelId!;
    await f.client.createSession({
      expectedStoreId: f.storeId,
      commandId: 'create-second-session',
      sessionId: 'other',
      workspaceId: 'w',
      title: 'Other Codex fixture',
    });
    expect((await f.run('first-session', route)).view.runs.at(-1)?.status).toBe('completed');
    expect(
      (await f.run('second-session', route, undefined, 'other')).view.runs.at(-1)?.status,
    ).toBe('completed');

    const other = await fixture(undefined, false, {
      root: temporaryDirectory('kite-codex-other-store-'),
      codexHome: f.codexHome,
    });
    try {
      expect((await other.run('other-store', route)).view.runs.at(-1)?.status).toBe('completed');
      const routing = [...f.records, ...other.records].map(({ headers }) =>
        headers.get('session-id'),
      );
      expect(routing).toHaveLength(3);
      expect(routing.every((id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id))).toBe(true);
      expect(new Set(routing).size).toBe(3);
    } finally {
      await other.close();
    }
  } finally {
    await f.close();
  }
});
