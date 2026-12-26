import { expect, spyOn, test } from 'bun:test';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { createUserConfiguration, withoutProjectModels } from '../../src/user-configuration';
import {
  automaticWebSearchConfiguration,
  freezeWebSearchProvider,
  parseWebSearchConfiguration,
  registeredSearchBindings,
  type SearchProviderConfig,
  webSearchCredentialScope,
  webSearchPreference,
} from '../../src/web-search-configuration';

const dedicated = {
  id: 'my-search',
  name: '独立搜索',
  adapter: 'perplexity-search',
  connection: {
    kind: 'dedicated',
    baseURL: 'https://api.perplexity.ai',
    credentialRef: `credential:${crypto.randomUUID()}`,
  },
} as const;

test('only configured direct search providers appear once, excluding OpenAI, local Codex and compatible gateways', () => {
  const config = createUserConfiguration('unused', {
    discover: () => ({
      alias: 'codex-local',
      name: 'Local login',
      models: [{ name: 'gpt-6.3-astra' }],
    }),
  });
  const research = {
    type: 'deepseek',
    credentialRef: `credential:${crypto.randomUUID()}`,
    name: 'Research',
    models: { flash: {}, pro: {} },
  };
  const user = config.normalize({
    providers: {
      research,
      empty: { type: 'deepseek' },
      placeholder: {
        ...research,
        credentialRef: 'credential:00000000-0000-0000-0000-000000000000',
        searchCredential: {
          credentialRef: 'credential:00000000-0000-0000-0000-000000000000',
          kind: 'unavailable',
        },
      },
      dormant: { ...research, credentialRef: `credential:${crypto.randomUUID()}`, enabled: false },
      disabled: {
        ...research,
        credentialRef: `credential:${crypto.randomUUID()}`,
        models: { pro: { enabled: false } },
      },
      lookalike: {
        ...research,
        credentialRef: `credential:${crypto.randomUUID()}`,
        baseURL: 'https://api.deepseek.com.invalid',
      },
      openai: {
        type: 'openai',
        protocol: 'responses',
        credentialRef: `credential:${crypto.randomUUID()}`,
        models: { 'gpt-5': {}, 'gpt-6.3-astra': {} },
      },
      compatible: {
        type: 'openai-compatible',
        baseURL: 'https://api.deepseek.com/v1',
        credentialRef: `credential:${crypto.randomUUID()}`,
      },
      ollama: { type: 'ollama', models: { local: {} } },
    },
  });
  const choices = registeredSearchBindings(user).map(({ choice }) => choice);
  expect(choices).toEqual([{ id: expect.stringMatching(/^bind-[a-f0-9]{64}$/), name: 'Research' }]);
  expect(webSearchPreference(user)).toEqual({ mode: 'auto' });
  expect(
    webSearchPreference({ webSearch: { mode: 'provider', providerId: choices[0]!.id } }),
  ).toEqual({ mode: 'provider', providerId: choices[0]!.id });
  expect(() =>
    webSearchPreference({ webSearch: { mode: 'provider', bindingId: 'fake' } }),
  ).toThrow();
  const target = (settings: Record<string, import('@kite-ai/agent/extensions').Json>) =>
    registeredSearchBindings(config.normalize({ providers: { research: settings } }))[0]!.choice.id;
  expect(target({ ...research, name: 'New label', models: { 'another-model': {} } })).toBe(
    choices[0]!.id,
  );
  expect(target({ ...research, credentialRef: `credential:${crypto.randomUUID()}` })).not.toBe(
    choices[0]!.id,
  );
  expect(() => withoutProjectModels({ providers: { research } })).toThrow('invalid_configuration');
  const sameName = config.normalize({
    providers: {
      research,
      other: { ...research, credentialRef: `credential:${crypto.randomUUID()}` },
      third: { ...research, name: '自动', credentialRef: `credential:${crypto.randomUUID()}` },
    },
  });
  const names = registeredSearchBindings(sameName).map(({ choice }) => choice);
  expect(names.map(({ name }) => name)).toEqual([
    'Research（research）',
    'Research（other）',
    '自动（third）',
  ]);
  expect(names[0]!.id).toEqual(choices[0]!.id);
});
test('search choices stay distinct after disambiguation and full aliases still bind', () => {
  const config = createUserConfiguration('unused');
  const account = (name?: string) => ({
    type: 'deepseek',
    credentialRef: `credential:${crypto.randomUUID()}`,
    models: { chat: {} },
    ...(name ? { name } : {}),
  });
  const prefix = 'a'.repeat(119);
  const long = `${prefix}12345678`;
  const rows = {
    a: account('Team'),
    b: account('Team'),
    c: account('Team（a）'),
    [long]: account(),
    [`${prefix}87654321`]: account(),
  };
  for (const provider of [rows, Object.fromEntries(Object.entries(rows).reverse())]) {
    const user = config.normalize({ providers: provider, agent: { model: `${long}:chat` } });
    const bindings = registeredSearchBindings(user);
    expect(new Set(bindings.map(({ choice }) => choice.name)).size).toBe(5);
    expect(bindings.find(({ provider }) => provider.id === 'c')!.choice.name).toBe(
      'Team（a）（c）',
    );
    const selected = bindings.find(({ provider }) => provider.id === long)!;
    expect(selected.choice.name).toBe(long.slice(0, 120));
    expect(automaticWebSearchConfiguration(user).derivedDeepSeek).toEqual({
      status: 'configured',
      label: long.slice(0, 120),
    });
    expect(freezeWebSearchProvider(selected.provider, { ...owned(), user }).adapter).toBe(
      'deepseek-search',
    );
  }
});

function owned() {
  return {
    profileAccessKey: 'isolated-owner',
    user: {},
    modelVault: createCredentialVault({ backend: createTemporaryCredentialBackend() }),
    searchVault: createCredentialVault({ backend: createTemporaryCredentialBackend() }),
  };
}

test('web search accepts the three user policies and rejects malformed or unbound selections', () => {
  expect(parseWebSearchConfiguration({})).toEqual({
    webSearch: { mode: 'auto' },
    searchProviders: [],
  });
  for (const mode of ['auto', 'provider'] as const)
    expect(
      parseWebSearchConfiguration({
        webSearch: { mode, providerId: dedicated.id },
        searchProviders: [dedicated],
      }).webSearch,
    ).toEqual({ mode, providerId: dedicated.id });
  expect(parseWebSearchConfiguration({ webSearch: { mode: 'disabled' } }).webSearch).toEqual({
    mode: 'disabled',
  });
  for (const value of [
    { webSearch: { mode: 'provider' } },
    { webSearch: { mode: 'provider', providerId: 'missing' } },
    { webSearch: { mode: 'disabled', providerId: dedicated.id }, searchProviders: [dedicated] },
    { searchProviders: [dedicated, dedicated] },
    { searchProviders: [{ ...dedicated, maxResults: 11 }] },
    { searchProviders: [{ ...dedicated, adapter: 'openai-search' }] },
    {
      searchProviders: [
        { ...dedicated, connection: { ...dedicated.connection, apiKey: 'synthetic' } },
      ],
    },
    {
      searchProviders: [
        { ...dedicated, connection: { ...dedicated.connection, credentialRef: 'synthetic' } },
      ],
    },
  ])
    expect(() => parseWebSearchConfiguration(value)).toThrow();
  for (const baseURL of [
    'http://api.perplexity.ai',
    'https://api.perplexity.ai.example',
    'https://api.perplexity.ai:8443',
    'https://account@api.perplexity.ai',
    'https://api.perplexity.ai?token=x',
    'https://api.perplexity.ai/#fragment',
    'https://api.perplexity.ai/other',
  ])
    expect(() =>
      parseWebSearchConfiguration({
        searchProviders: [{ ...dedicated, connection: { ...dedicated.connection, baseURL } }],
      }),
    ).toThrow('web_search_connection_invalid');
  expect(() => withoutProjectModels({ agent: { webSearch: { mode: 'disabled' } } })).toThrow(
    'invalid_configuration',
  );
});

test('a frozen provider alias reuses only its original, matching API account', async () => {
  const options = owned();
  const original = await options.modelVault.put('test-search-original'),
    next = await options.modelVault.put('test-search-next');
  const declaration = {
    providerName: 'main',
    provider: 'deepseek',
    baseURL: 'https://api.deepseek.com/v1',
    credentialRef: original.id,
  };
  const user = {
    _providerConnections: [declaration],
    models: [{ ...declaration, id: 'model', model: 'test' }],
  };
  const p: SearchProviderConfig = {
    id: 'fallback',
    name: 'Fallback',
    adapter: 'deepseek-search',
    connection: { kind: 'provider', providerAlias: 'main' },
  };
  let reads = 0;
  const modelVault = {
    async resolve(reference: string) {
      reads++;
      return options.modelVault.resolve(reference);
    },
  };
  const frozen = freezeWebSearchProvider(p, { ...options, modelVault, user });
  expect(reads).toBe(0);
  const changed = { _providerConnections: [{ ...declaration, credentialRef: next.id }] };
  const later = freezeWebSearchProvider(p, { ...options, user: changed });
  expect(frozen.bindingDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(frozen.bindingDigest).not.toBe(later.bindingDigest);
  expect((await frozen.resolveApiKey()) === 'test-search-original').toBe(true);
  expect((await later.resolveApiKey()) === 'test-search-next').toBe(true);
  expect(frozen.maxResults).toBe(5);
  expect(JSON.stringify(frozen).includes(original.id)).toBe(false);
  for (const entries of [
    [{ ...declaration, provider: 'codex' }],
    [{ ...declaration, provider: 'compatible' }],
    [{ ...declaration, baseURL: 'https://api.openai.com/v1' }],
    [{ ...declaration, credentialRef: 'raw' }],
    [declaration, { ...declaration, credentialRef: next.id }],
    [declaration, { ...declaration, providerName: 'other' }],
  ])
    expect(() =>
      freezeWebSearchProvider(p, {
        ...options,
        modelVault,
        user: { _providerConnections: entries },
      }),
    ).toThrow('web_search_connection_invalid');
  expect(reads).toBe(1);
});

test('legacy dedicated credentials stay dormant and are never read or removed', async () => {
  const options = owned();
  const scope = webSearchCredentialScope(options.profileAccessKey, dedicated);
  await options.searchVault.writeOwned(scope, 'test-legacy-untouched');
  const read = spyOn(options.searchVault, 'readOwned');
  expect(() => freezeWebSearchProvider(dedicated, options)).toThrow(
    'web_search_connection_invalid',
  );
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  expect(await options.searchVault.readOwned(scope)).toBe('test-legacy-untouched');
  expect(
    automaticWebSearchConfiguration({
      webSearch: { mode: 'provider', providerId: dedicated.id },
      searchProviders: [dedicated],
    }),
  ).toEqual({
    webSearch: { mode: 'auto' },
    searchProviders: [],
    derivedDeepSeek: { status: 'unavailable' },
  });
});

test('official normalized DeepSeek account supplies a fallback without a manual search account or credential read', async () => {
  const config = createUserConfiguration('unused-synthetic-config');
  const { id, ...legacy } = dedicated;
  const source = {
    providers: {
      'team-ds': {
        type: 'deepseek',
        name: 'Team account',
        credentialRef: `credential:${crypto.randomUUID()}`,
        models: { chat: {} },
      },
    },
    searchProviders: { [id]: legacy },
    agent: { webSearch: { mode: 'provider', providerId: dedicated.id } },
  };
  const user = config.normalize(source);
  const derived = automaticWebSearchConfiguration(user);
  expect(derived).toEqual({
    webSearch: { mode: 'auto', providerId: 'team-ds' },
    derivedDeepSeek: { status: 'configured', label: 'Team account' },
    searchProviders: [
      {
        id: 'team-ds',
        name: 'Team account',
        adapter: 'deepseek-search',
        connection: { kind: 'provider', providerAlias: 'team-ds' },
      },
    ],
  });
  const noModels = config.normalize({
    providers: { 'team-ds': { ...source.providers['team-ds'], models: {} } },
  });
  expect(automaticWebSearchConfiguration(noModels)).toEqual(derived);
  for (const models of [{}, { chat: {} }] as Record<string, Record<string, never>>[]) {
    const disabledAccount = config.normalize({
      providers: { 'team-ds': { ...source.providers['team-ds'], models, enabled: false } },
    });
    expect(automaticWebSearchConfiguration(disabledAccount)).toEqual({
      webSearch: { mode: 'auto' },
      searchProviders: [],
      derivedDeepSeek: { status: 'unavailable' },
    });
  }
  const disabled = config.normalize({
    ...source,
    providers: {
      'team-ds': { ...source.providers['team-ds'], models: { chat: { enabled: false } } },
    },
  });
  expect(automaticWebSearchConfiguration(disabled).derivedDeepSeek.status).toBe('unavailable');
  expect(
    automaticWebSearchConfiguration({ ...user, webSearch: { mode: 'disabled' } }).webSearch,
  ).toEqual({ mode: 'disabled' });
  const rotated = config.normalize({
    providers: {
      'team-ds': {
        ...source.providers['team-ds'],
        credentialRef: `credential:${crypto.randomUUID()}`,
      },
    },
  });
  let reads = 0;
  const vaults = {
    ...owned(),
    modelVault: {
      async resolve() {
        reads++;
        return 'test-ephemeral';
      },
    },
  };
  const first = freezeWebSearchProvider(derived.searchProviders[0]!, { ...vaults, user });
  const later = freezeWebSearchProvider(derived.searchProviders[0]!, { ...vaults, user: rotated });
  expect(first.bindingDigest).not.toBe(later.bindingDigest);
  expect(reads).toBe(0);
  expect(await first.resolveApiKey()).toBe('test-ephemeral');
  expect(reads).toBe(1);
});

test('current eligible alias then user default wins; independent unselected payment accounts stay ambiguous', () => {
  const connection = (providerName: string) => ({
    providerName,
    provider: 'deepseek',
    baseURL: 'https://api.deepseek.com/v1',
    credentialRef: `credential:${crypto.randomUUID()}`,
  });
  const a = connection('z-actual'),
    b = connection('a-actual');
  const models = [
    { ...a, id: 'z-model', model: 'chat' },
    { ...b, id: 'a-model', model: 'chat' },
  ];
  for (const listings of [models, [...models].reverse()]) {
    const user = { models: listings, _providerConnections: [a, b] };
    expect(automaticWebSearchConfiguration(user)).toEqual({
      webSearch: { mode: 'auto' },
      searchProviders: [],
      derivedDeepSeek: { status: 'ambiguous' },
    });
    expect(
      automaticWebSearchConfiguration({ ...user, modelId: 'a-model' }, a.providerName)
        .searchProviders[0]?.id,
    ).toBe(a.providerName);
    expect(
      automaticWebSearchConfiguration({ ...user, modelId: 'a-model' }, 'ineligible')
        .searchProviders[0]?.id,
    ).toBe(b.providerName);
    expect(
      automaticWebSearchConfiguration({
        ...user,
        models: [{ ...models[0]!, enabled: false }, models[1]!],
      }).searchProviders[0]?.id,
    ).toBe(b.providerName);
  }
  for (const _providerConnections of [
    [{ ...a, enabled: false }],
    [{ ...a, remove: true }],
    [{ ...a, provider: 'compatible' }],
    [{ ...a, baseURL: 'https://gateway.example' }],
    [{ ...a, protocol: 'responses' }],
    [{ ...a, credentialRef: 'invalid' }],
    [a, { ...a, providerName: b.providerName }],
  ])
    expect(automaticWebSearchConfiguration({ _providerConnections }).derivedDeepSeek.status).toBe(
      'unavailable',
    );
  expect(
    automaticWebSearchConfiguration({
      _providerConnections: [{ ...a, enabled: false }],
      models: [models[0]!],
    }).derivedDeepSeek.status,
  ).toBe('unavailable');
  const disabledDeclaration = { ...models[0]!, enabled: false };
  expect(
    automaticWebSearchConfiguration({
      _providerConnections: [disabledDeclaration],
      models: [disabledDeclaration, models[0]!],
    }).derivedDeepSeek.status,
  ).toBe('unavailable');
  expect(
    automaticWebSearchConfiguration({
      _providerConnections: [{ ...a, providerLabel: 'Research model' }],
    }).derivedDeepSeek,
  ).toEqual({ status: 'configured', label: 'Research model' });
  expect(
    automaticWebSearchConfiguration({
      _providerConnections: [{ ...a, providerLabel: 'Untrusted\u202elabel' }],
    }).derivedDeepSeek,
  ).toEqual({ status: 'configured', label: a.providerName });
  const { providerName: _alias, ...unnamed } = models[0]!;
  expect(automaticWebSearchConfiguration({ models: [unnamed] }).derivedDeepSeek.status).toBe(
    'unavailable',
  );
});
