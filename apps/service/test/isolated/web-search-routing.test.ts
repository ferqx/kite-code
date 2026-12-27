import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { createPermissionManagement } from '../../src/permission-management';
import { routeId } from '../../src/user-configuration';
import { createSearchBindings } from '../../src/web-search-bindings';
import { registeredSearchBindings } from '../../src/web-search-configuration';
import {
  inheritedSearchRoute,
  nativeSearchIdentity,
  type SearchRoute,
  savedSearchRoute,
  selectSearchRoute,
} from '../../src/web-search-route';

const model = {
  id: 'm',
  provider: 'openai' as const,
  protocol: 'responses' as const,
  model: 'gpt-5',
  baseURL: 'https://api.openai.com/v1',
  credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
};
const provider: Extract<SearchRoute, { kind: 'provider' }> = {
  kind: 'provider',
  adapter: 'deepseek-search',
  providerId: 'papers',
  bindingDigest: 'a'.repeat(64),
};
const native = nativeSearchIdentity(model, 'profile', 'owner')!;
test('search freezes exactly one route before dispatch, observes policy and narrows child accounts', () => {
  const options = {
    settings: { mode: 'auto' as const, providerId: 'papers' },
    enabled: true,
    provider,
    native,
  };
  expect(selectSearchRoute(options)).toEqual(native);
  expect(selectSearchRoute({ ...options, native: undefined })).toEqual(provider);
  expect(
    selectSearchRoute({ ...options, settings: { mode: 'provider', providerId: 'papers' } }),
  ).toEqual(provider);
  for (const adapter of ['codex-search', 'responses-search', 'openai-search'] as const) {
    expect(
      selectSearchRoute({
        ...options,
        settings: { mode: 'provider', providerId: 'papers' },
        provider: { ...provider, adapter },
      }),
    ).toEqual({ kind: 'none', reason: 'unavailable' });
  }
  expect(
    selectSearchRoute({
      ...options,
      native: undefined,
      provider: { ...provider, adapter: 'perplexity-search' },
    }),
  ).toEqual({ kind: 'none', reason: 'unavailable' });
  expect(selectSearchRoute({ ...options, settings: { mode: 'disabled' } })).toEqual({
    kind: 'none',
    reason: 'disabled',
  });
  expect(selectSearchRoute({ ...options, enabled: false })).toEqual({
    kind: 'none',
    reason: 'policy',
  });
  for (const parent of [null, { kind: 'none', reason: 'disabled' } as const])
    expect(selectSearchRoute({ ...options, parent })).toEqual({ kind: 'none', reason: 'parent' });
  expect(selectSearchRoute({ ...options, parent: provider })).toEqual(provider);
  expect(
    selectSearchRoute({ ...options, parent: { ...provider, bindingDigest: 'b'.repeat(64) } }),
  ).toEqual({ kind: 'none', reason: 'parent' });
  expect(
    selectSearchRoute({ ...options, parent: { ...native, accountDigest: 'c'.repeat(64) } }),
  ).toEqual({ kind: 'none', reason: 'parent' });
  const child = nativeSearchIdentity(
    { ...model, id: 'child', model: 'gpt-5-mini' },
    'profile',
    'owner',
  )!;
  expect(child.accountDigest).toBe(native.accountDigest);
  expect(child.bindingDigest).not.toBe(native.bindingDigest);
  expect(selectSearchRoute({ ...options, native: child, parent: native })).toEqual(child);
});

test('native eligibility and parent reconstruction keep official account bindings and reject forged or incomplete digests', () => {
  expect(
    nativeSearchIdentity({ ...model, baseURL: 'https://fixture.test/v1' }, 'profile', 'owner'),
  ).toBeUndefined();
  expect(
    nativeSearchIdentity({ ...model, provider: 'compatible' }, 'profile', 'owner'),
  ).toBeUndefined();
  const { credentialRef, ...withoutCredential } = model;
  expect(nativeSearchIdentity(withoutCredential, 'profile', 'owner')).toBeUndefined();
  expect(nativeSearchIdentity(model, 'elsewhere', 'owner')?.accountDigest).not.toBe(
    native.accountDigest,
  );
  expect(
    inheritedSearchRoute({ snapshot: { roleId: 'child', configuration: { webSearch: provider } } }),
  ).toEqual(provider);
  expect(
    inheritedSearchRoute({
      snapshot: { kind: 'human_input_processing', originalConfiguration: { webSearch: native } },
    }),
  ).toEqual(native);
  expect(
    inheritedSearchRoute({ snapshot: { webSearch: { ...provider, bindingDigest: 'invalid' } } }),
  ).toBeNull();
  expect(savedSearchRoute({ kind: 'native', provider: 'openai' })).toBeUndefined();
  expect(JSON.stringify(native)).not.toContain(credentialRef);
});

async function runSearchWithWorkspace(
  state: 'available' | 'missing' | 'moved during approval',
  manual = false,
) {
  const missing = state === 'missing';
  const pending = state === 'moved during approval';
  const root = temporaryDirectory('kite-search-default-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const credentialBackend = createTemporaryCredentialBackend();
  const vault = createCredentialVault({ backend: credentialBackend });
  const secret = `fixture-${crypto.randomUUID()}`;
  const credential = await vault.put(secret);
  type Chat = {
    messages: { role: string; content: string }[];
    tools?: { function: { name: string; parameters: unknown } }[];
  };
  const chats: Chat[] = [];
  const main = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const chat = (await req.json()) as Chat;
      chats.push(chat);
      const hasResult = chat.messages.some((m) => m.role === 'tool');
      const delta = hasResult
        ? { content: 'Found owned search result' }
        : {
            tool_calls: [
              {
                index: 0,
                id: 'lookup',
                type: 'function',
                function: { name: 'web_search', arguments: '{"query":"local integration"}' },
              },
            ],
          };
      const chunk = (delta: unknown, reason: string | null) =>
        `data: ${JSON.stringify({ id: 'main', object: 'chat.completion.chunk', created: 1, model: 'local', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
      return new Response(
        [chunk(delta, null), chunk({}, hasResult ? 'stop' : 'tool_calls'), 'data: [DONE]\n\n'].join(
          '',
        ),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
  });
  const path = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    path,
    JSON.stringify({
      agent: { model: 'local:local' },
      providers: {
        local: {
          type: 'openai-compatible',
          models: { local: {} },
          baseURL: `http://127.0.0.1:${main.port}/v1`,
        },
        research: {
          type: manual ? 'openai-compatible' : 'deepseek',
          name: 'Research',
          baseURL: manual ? 'https://qianfan.baidubce.com/v2' : 'https://api.deepseek.com',
          credentialRef: credential.id,
        },
      },
    }),
    { mode: 0o600 },
  );
  const wire: { url: string; body: unknown; authorized: boolean }[] = [];
  const webSearchFetch = async (input: RequestInfo | URL, options?: RequestInit) => {
    wire.push({
      url: String(input),
      body: JSON.parse(String(options?.body)),
      authorized: new Headers(options?.headers).get('authorization') === `Bearer ${secret}`,
    });
    return Response.json({
      [manual ? 'references' : 'results']: [
        {
          url: 'https://research.example/result',
          title: 'Verified result',
          snippet: 'Original source material.',
        },
      ],
    });
  };
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const host = createDefaultProcessConfiguration({
    profile,
    credentialBackend,
    userConfigurationPath: path,
    webSearchFetch: webSearchFetch as typeof fetch,
    permissions: {
      authorize: async () => ({ allowed: true, revision: 'fixture-authorizes-tool' }),
    },
  });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: host.permissions!,
    extensions: host.extensions,
    resolveRunConfiguration: host.resolveRunConfiguration,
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
    subjectId: 'owner',
    buildId: 'search-test',
  });
  try {
    const client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      bootstrap: service.bootstrap,
      expected: {
        profile: serverProfile,
        apiMajor: 1,
        requiredCapabilities: ['commands', 'sessions', 'web_search_evidence'],
      },
    });
    await client.connect();
    await client.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(workspace).href,
      name: 'fixture',
    });
    await client.createSession({
      expectedStoreId,
      commandId: 'new',
      sessionId: 's',
      workspaceId: 'w',
      title: 'Search',
    });
    const controls = createPermissionManagement({ runtime, profile });
    const scope = { expectedStoreId, subjectId: 'owner' };
    const mode = await controls.readMode({ ...scope, sessionId: 's' });
    await controls.setMode({
      ...scope,
      sessionId: 's',
      commandId: 'full',
      mode: pending ? 'accept_edits' : 'full',
      ifRevision: mode.revision,
      ifDefaultRevision: mode.defaultRevision,
      makeDefault: false,
    });
    const trust = await controls.readTrust({ ...scope, workspaceId: 'w' });
    await controls.setTrust({
      ...scope,
      workspaceId: 'w',
      commandId: 'trust',
      trusted: true,
      ifRevision: trust.revision,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
    });
    if (manual) {
      const manager = host.configurationManagement!(runtime);
      const settings = await manager.readWebSearch!({ expectedStoreId });
      expect(settings.bindingChoices).toEqual([
        { id: expect.stringMatching(/^bind-/), name: 'Research' },
      ]);
      await manager.updateWebSearch!({
        expectedStoreId,
        subjectId: 'owner',
        commandId: 'bind-search',
        expectedReadSet: settings.readSet!,
        searchProviders: [],
        webSearch: { mode: 'provider', providerId: settings.bindingChoices![0]!.id },
      });
    }
    if (missing) renameSync(workspace, join(root, 'moved-workspace'));
    await client.startRun('s', {
      expectedStoreId,
      commandId: 'work',
      kind: 'run.start',
      modelId: routeId('local', 'local'),
      content: 'Search the local integration fixture',
    });
    if (pending) {
      const deadline = Date.now() + 5000;
      const readPending = async () =>
        (
          await client.listInteractions('s', { storeId: expectedStoreId, state: 'pending' })
        ).interactions.find((card) => card.definitionId === 'web.search');
      let card = await readPending();
      while (!card && Date.now() < deadline) {
        await Bun.sleep(25);
        card = await readPending();
      }
      if (!card) throw new Error('search_approval_missing');
      expect(wire).toHaveLength(0);
      renameSync(workspace, join(root, 'moved-during-search'));
      const answer = await client.answerInteraction('s', card.id, {
        expectedStoreId,
        commandId: 'approve-original-search',
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      expect(answer.receipt).toMatchObject({ interactionId: card.id });
    }
    const command = await runtime.waitForCommand('work', { timeoutMs: 15000 });
    expect(command.status).toBe('applied');
    const tool = (await store.listExecutions('s')).find((e) => e.kind === 'tool');
    expect(tool).toMatchObject({ definitionId: 'web.search', status: 'succeeded' });
    expect(wire).toEqual([
      {
        url: manual
          ? 'https://qianfan.baidubce.com/v2/ai_search/web_search'
          : 'https://api.deepseek.com/v1/tools/search',
        body: manual
          ? {
              messages: [{ role: 'user', content: 'local integration' }],
              search_source: 'baidu_search_v2',
              resource_type_filter: [{ type: 'web', top_k: 5 }],
            }
          : { query: 'local integration', count: 5, need_content: false },
        authorized: true,
      },
    ]);
    expect(chats).toHaveLength(2);
    expect(chats[0]!.tools?.filter((t) => t.function.name === 'web_search')).toHaveLength(1);
    expect(chats[1]!.messages.find((m) => m.role === 'tool')?.content).toContain(
      'Original source material.',
    );
    const evidence = await client.getWebSearchEvidence(tool!.id, {
      storeId: expectedStoreId,
      sessionId: 's',
    });
    expect(evidence).toMatchObject({
      executionId: tool!.id,
      blocks: [
        {
          route: 'provider',
          provider: 'research',
          status: 'completed',
          query: 'local integration',
          sources: [{ url: 'https://research.example/result', title: 'Verified result' }],
          citations: [],
          usage: { providerRequests: 1 },
        },
      ],
    });
    expect(JSON.stringify([chats, evidence, command, tool])).not.toContain(secret);
    expect(existsSync(workspace)).toBe(!missing && !pending);
  } finally {
    await service.close();
    main.stop(true);
    removeTemporaryDirectory(root);
  }
}

test.each(['available', 'missing', 'moved during approval'] as const)(
  'default Service routes DeepSeek with the workspace %s',
  (state) => runSearchWithWorkspace(state),
  25000,
);

test(
  'manual Qianfan search runs from a local chat model and publishes sources without a search account',
  () => runSearchWithWorkspace('available', true),
  25000,
);

test('manual binding overrides qualified native search, stays frozen for children and recovery, and fails closed on account changes', async () => {
  const account = {
    provider: 'deepseek',
    providerName: 'team',
    id: 'team',
    model: 'deepseek-flash',
    baseURL: 'https://api.deepseek.com',
    credentialRef: `credential:${crypto.randomUUID()}`,
  };
  const main = { ...model, providerName: 'official' };
  const user = { models: [account, main] };
  const choice = registeredSearchBindings(user).find(
    ({ choice }) => choice.name === 'team',
  )!.choice;
  const bound = { ...user, webSearch: { mode: 'provider', bindingId: choice.id } };
  const binding = createSearchBindings({
    profileAccessKey: 'test',
    modelVault: {
      resolve: async () => {
        throw Error('unexpected key read');
      },
    },
    allowNative: async () => true,
    qualified: async () => true,
    runtime: () => {
      throw Error('unexpected runtime call');
    },
  });
  const scope = { expectedStoreId: 'store', subjectId: 'owner', sessionId: 's', workspaceId: 'w' };
  const args = { model: main, user: bound, scope, enabled: true, nativeAllowed: true };
  const manual = await binding.bind(args);
  expect(manual.route).toMatchObject({
    kind: 'provider',
    adapter: 'deepseek-search',
    providerId: 'team',
  });
  expect(manual.nativeWebSearch).toBeUndefined();
  expect(manual.extension?.tools?.[0]?.model?.name).toBe('web_search');
  expect((await binding.test(bound, main, scope)).provider).toBe('team');
  const restored = savedSearchRoute(manual.route);
  expect(restored).toEqual(manual.route);
  const restore = { route: restored! };
  expect((await binding.bind({ ...args, user, restore })).route).toEqual(manual.route);
  expect((await binding.bind({ ...args, user, parent: restored })).route).toEqual(manual.route);
  expect((await binding.bind({ ...args, parent: null })).route).toEqual({
    kind: 'none',
    reason: 'parent',
  });
  expect((await binding.bind({ ...args, enabled: false })).route).toEqual({
    kind: 'none',
    reason: 'policy',
  });
  const changed = {
    ...bound,
    models: [main, { ...account, credentialRef: `credential:${crypto.randomUUID()}` }],
  };
  expect((await binding.bind({ ...args, user: changed })).route).toEqual({
    kind: 'none',
    reason: 'unavailable',
  });
  await expect(binding.test(changed, main, scope)).rejects.toThrow('web_search_route_unavailable');
  await expect(binding.bind({ ...args, user: changed, restore })).rejects.toThrow(
    'Original binding changed',
  );
  const ordinary = await binding.bind({ ...args, user, nativeAllowed: false });
  expect(ordinary.route).toMatchObject({ kind: 'provider', adapter: 'responses-search' });
  expect((await binding.bind({ ...args, restore: { route: ordinary.route } })).route).toEqual(
    ordinary.route,
  );
  expect(JSON.stringify(manual.extension?.tools)).toBe(JSON.stringify(ordinary.extension?.tools));
});

test('derived routes bind without probing, and a changed credential or disabled account cannot reopen a frozen Run', async () => {
  const vault = createCredentialVault({ backend: createTemporaryCredentialBackend() });
  const original = await vault.put('fixture-original');
  const replacement = await vault.put('fixture-replacement');
  const readIds: string[] = [];
  const sent: boolean[] = [];
  const binding = createSearchBindings({
    runtime() {
      throw Error('unexpected model dispatch');
    },
    profileAccessKey: 'fixture-profile',
    modelVault: {
      resolve: async (ref) => {
        readIds.push(typeof ref === 'string' ? ref : ref.id);
        return vault.resolve(ref);
      },
    },
    allowNative: async () => true,
    qualified: async () => true,
    fetch: Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(new Headers(init?.headers).get('authorization') === 'Bearer fixture-replacement');
        return Response.json({ results: [] });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const scope = { expectedStoreId: 'store', subjectId: 'owner', sessionId: 's', workspaceId: 'w' };
  const legacy = {
    webSearch: { mode: 'provider', providerId: 'old' },
    searchProviders: [
      {
        id: 'old',
        name: 'Legacy',
        adapter: 'deepseek-search',
        connection: {
          kind: 'dedicated',
          baseURL: 'https://api.deepseek.com',
          credentialRef: original.id,
        },
      },
    ],
  };
  const input = (ref: string, enabled = true) => {
    const model = {
      id: 'alias:model',
      model: 'deepseek-v4-flash',
      provider: 'deepseek',
      providerName: 'alias',
      baseURL: 'https://api.deepseek.com',
      credentialRef: ref,
      enabled,
    };
    return {
      user: { ...legacy, webSearch: { mode: 'auto' }, modelId: model.id, models: [model] },
      model,
      scope,
      enabled: true,
      nativeAllowed: false,
    };
  };
  const first = input(original.id);
  const originalRun = await binding.bind(first);
  expect(originalRun.route).toMatchObject({
    kind: 'provider',
    providerId: 'alias',
    adapter: 'deepseek-search',
  });
  expect(originalRun.extension).toBeDefined();
  const restore = { route: originalRun.route };
  expect((await binding.bind({ ...first, restore })).route).toEqual(originalRun.route);
  const eligibleOpenAI = { ...model, providerName: 'official' };
  const reopened = await binding.bind({
    ...first,
    model: eligibleOpenAI,
    nativeAllowed: true,
    restore,
    user: { ...first.user, models: [...first.user.models, eligibleOpenAI] },
  });
  expect(reopened.route).toEqual(originalRun.route);
  expect(reopened.nativeWebSearch).toBeUndefined();
  const initialProbe = await binding.test(first.user, first.model, scope);
  const next = input(replacement.id);
  const rotated = await binding.bind(next);
  expect(rotated.route).toMatchObject({ kind: 'provider', providerId: 'alias' });
  expect(rotated.route).not.toEqual(originalRun.route);
  await expect(binding.bind({ ...next, restore })).rejects.toThrow('Original binding changed');
  await expect(binding.bind({ ...input(original.id, false), restore })).rejects.toThrow(
    'Original binding changed',
  );
  const off = await binding.bind({ ...next, enabled: false });
  expect(off.route).toEqual({ kind: 'none', reason: 'policy' });
  expect(
    (await binding.bind({ ...next, restore: { route: off.route } })).extension,
  ).toBeUndefined();
  expect((await binding.bind({ ...next, parent: originalRun.route })).extension).toBeUndefined();
  expect((await binding.bind({ ...next, user: legacy })).extension).toBeUndefined();
  expect(readIds).toEqual([]);
  expect(sent).toEqual([]);

  await vault.revoke(original);
  const signal = new AbortController().signal;
  await expect(initialProbe.search('fixture query', signal, 'old-test')).rejects.toThrow(
    'search_credential_unavailable',
  );
  const nextProbe = await binding.test(next.user, next.model, scope);
  await expect(
    nextProbe.search('fixture query', AbortSignal.abort(), 'cancelled-test'),
  ).rejects.toThrow('search_cancelled');
  expect(readIds).toEqual([original.id]);
  expect(sent).toEqual([]);
  await nextProbe.search('fixture query', signal, 'new-test');
  expect(readIds).toEqual([original.id, replacement.id]);
  expect(sent).toEqual([true]);
});

for (const order of [
  ['primary', 'secondary'],
  ['secondary', 'primary'],
] as const) {
  test(`Service root Run requires an account choice when two DeepSeek aliases are eligible (${order.join(', ')})`, async () => {
    const root = temporaryDirectory('kite-search-run-choice-');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'fixture' });
    privateDirectory(profile.profilePath);
    const workdir = join(root, 'workspace');
    mkdirSync(workdir);
    const file = join(profile.profilePath, 'config.jsonc');
    const credentialBackend = createTemporaryCredentialBackend();
    const vault = createCredentialVault({ backend: credentialBackend });
    const entries = await Promise.all(
      order.map(
        async (alias) =>
          [
            alias,
            {
              type: 'deepseek',
              name: alias,
              baseURL: 'https://api.deepseek.com/v1',
              models: { 'deepseek-flash': {} },
              credentialRef: (await vault.put(`fixture-${crypto.randomUUID()}`)).id,
            },
          ] as const,
      ),
    );
    const config = {
      providers: Object.fromEntries(entries),
    };
    writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
    let sent = 0;
    const host = createDefaultProcessConfiguration({
      profile,
      credentialBackend,
      userConfigurationPath: file,
      webSearchFetch: Object.assign(
        async () => {
          sent++;
          throw Error('unexpected_search_request');
        },
        { preconnect: fetch.preconnect },
      ),
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
    });
    const store = await openSqliteStore(profile);
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      permissions: host.permissions!,
    });
    try {
      host.permissionManagement!(runtime);
      const expectedStoreId = (await store.getMetadata()).storeId;
      const identity = { expectedStoreId, sessionId: 'session', subjectId: 'owner' };
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'work',
        name: 'fixture',
        rootUri: pathToFileURL(workdir).href,
      });
      await runtime.createSession({
        ...identity,
        commandId: 'create',
        workspaceId: 'work',
        title: 'fixture',
      });
      const session = (await store.getSession('session'))!;
      const workspace = (await store.getWorkspace('work'))!;
      const inventory = await host.configurationManagement!(runtime).readModels({
        scope: 'user',
        expectedStoreId,
      });
      const ids = new Map(inventory.models.map((entry) => [entry.provider, entry.id]));
      expect([...ids.keys()].sort()).toEqual(['primary', 'secondary']);
      async function resolve(commandId: string, modelId?: string) {
        const command = await store.acceptCommand({
          ...identity,
          commandId,
          request: { kind: 'run.start', content: 'route only', ...(modelId ? { modelId } : {}) },
        });
        const binding = await host.resolveRunConfiguration!({ command, session, workspace });
        try {
          return {
            modelId: binding.modelId,
            route: inheritedSearchRoute({ snapshot: binding.snapshot }),
            selected: binding.toolIds?.includes('web.search') ?? false,
            registered:
              binding.extensions?.some((ext) => ext.tools?.some((t) => t.id === 'web.search')) ??
              false,
          };
        } finally {
          await binding.dispose?.();
        }
      }
      expect(await resolve('implicit').catch((e: Error) => e.message)).toBe(
        'model_selection_required',
      );
      writeFileSync(
        file,
        JSON.stringify({ ...config, agent: { model: 'primary:deepseek-flash' } }),
      );
      expect(await resolve('declared-default').catch((e: Error) => e.message)).toBe(
        'model_selection_required',
      );
      const primaryRun = await resolve('explicit-primary', ids.get('primary')!);
      expect(primaryRun).toMatchObject({
        modelId: ids.get('primary'),
        route: { kind: 'provider', adapter: 'deepseek-search', providerId: 'primary' },
        selected: true,
        registered: true,
      });
      const override = await resolve('explicit', ids.get('secondary')!);
      expect(override).toMatchObject({
        modelId: ids.get('secondary'),
        route: { kind: 'provider', adapter: 'deepseek-search', providerId: 'secondary' },
        selected: true,
        registered: true,
      });
      expect(override.route).not.toEqual(primaryRun.route);
      const manager = host.configurationManagement!(runtime);
      const settings = await manager.readWebSearch!({ expectedStoreId });
      const primary = settings.bindingChoices!.find((option) => option.name === 'primary')!;
      await manager.updateWebSearch!({
        expectedStoreId,
        subjectId: 'owner',
        commandId: 'pick-primary',
        expectedReadSet: settings.readSet!,
        searchProviders: [],
        webSearch: { mode: 'provider', providerId: primary.id },
      });
      expect(await resolve('secondary-with-primary-search', ids.get('secondary')!)).toEqual({
        ...override,
        route: primaryRun.route,
      });
      expect(await store.listExecutions('session')).toEqual([]);
      expect(sent).toBe(0);
    } finally {
      await runtime.close();
      removeTemporaryDirectory(root);
    }
  });
}
