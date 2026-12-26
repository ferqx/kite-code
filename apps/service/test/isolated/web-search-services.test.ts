import { expect, test } from 'bun:test';
import type { JsonObject, ModelConfiguration } from '@kite-ai/agent/config';
import { createUserConfiguration } from '../../src/user-configuration';
import { createSearchBindings } from '../../src/web-search-bindings';
import {
  parseWebSearchConfiguration,
  registeredSearchBindings,
} from '../../src/web-search-configuration';
import { createWebSearchProviderPort } from '../../src/web-search-providers';
import { savedSearchRoute } from '../../src/web-search-route';
import type { DirectSearchAdapter } from '../../src/web-search-services';

const scope = { expectedStoreId: 'store', subjectId: 'owner', sessionId: 's', workspaceId: 'w' };
const query = 'Kite 中文搜索';
const url = 'https://example.org/item';
const title = 'A primary source';
const snippet = 'Original excerpt';
const date = '2026-01-10';
const item = { url, title, snippet, date };
const glmResult = { search_result: [{ link: url, title, content: snippet, publish_date: date }] };
const kimiBody = { text_query: query, limit: 5, enable_page_crawling: false, timeout_seconds: 30 };
const miniResult = {
  base_resp: { status_code: 0 },
  organic: [{ link: url, title, snippet, date }],
};
const cases: {
  adapter: DirectSearchAdapter;
  baseURL: string;
  protocol?: string;
  endpoint: string;
  body: JsonObject;
  response: JsonObject;
}[] = [
  {
    adapter: 'glm-search',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4/web_search',
    body: { search_query: query, search_engine: 'search_std', search_intent: false, count: 5 },
    response: glmResult,
  },
  {
    adapter: 'zai-search',
    baseURL: 'https://api.z.ai/api/paas/v4',
    endpoint: 'https://api.z.ai/api/paas/v4/web_search',
    body: { search_query: query, search_engine: 'search-prime', count: 5 },
    response: glmResult,
  },
  {
    adapter: 'kimi-search',
    baseURL: 'https://api.moonshot.cn/v1',
    endpoint: 'https://api.moonshot.cn/v1/search',
    body: kimiBody,
    response: { search_results: [item] },
  },
  {
    adapter: 'kimi-search',
    baseURL: 'https://api.kimi.com/coding/v1',
    protocol: 'responses',
    endpoint: 'https://api.kimi.com/coding/v1/search',
    body: kimiBody,
    response: { search_results: [item] },
  },
  {
    adapter: 'qianfan-search',
    baseURL: 'https://qianfan.baidubce.com/v2',
    endpoint: 'https://qianfan.baidubce.com/v2/ai_search/web_search',
    body: {
      messages: [{ role: 'user', content: query }],
      search_source: 'baidu_search_v2',
      resource_type_filter: [{ type: 'web', top_k: 5 }],
    },
    response: { references: [item] },
  },
  {
    adapter: 'minimax-search',
    baseURL: 'https://api.minimax.cn/v1',
    endpoint: 'https://api.minimax.cn/v1/coding_plan/search',
    body: { q: query },
    response: miniResult,
  },
  {
    adapter: 'minimax-search',
    baseURL: 'https://api.minimax.io/v1',
    endpoint: 'https://api.minimax.io/v1/coding_plan/search',
    body: { q: query },
    response: miniResult,
  },
  {
    adapter: 'perplexity-search',
    baseURL: 'https://api.perplexity.ai/v1',
    protocol: 'responses',
    endpoint: 'https://api.perplexity.ai/search',
    body: { query, max_results: 5 },
    response: { results: [item] },
  },
  {
    adapter: 'ollama-search',
    baseURL: 'https://ollama.com/v1',
    endpoint: 'https://ollama.com/api/web_search',
    body: { query, max_results: 5 },
    response: { results: [{ url, title, content: snippet, date }] },
  },
  {
    adapter: 'jina-search',
    baseURL: 'https://deepsearch.jina.ai/v1',
    endpoint: 'https://s.jina.ai/search',
    body: { q: query, num: 5 },
    response: { data: [{ url, title, description: snippet, date }] },
  },
];

const config = createUserConfiguration('unused');
const credential = () => `credential:${crypto.randomUUID()}`;
const fallback = { type: 'deepseek', models: { flash: {} }, credentialRef: credential() };
function modelFor(user: JsonObject, alias: string) {
  return (user.models as ModelConfiguration[]).find((model) => model.providerName === alias)!;
}
function harness(resolve: (ref: string) => string, response: JsonObject = {}) {
  const reads: string[] = [];
  const calls: {
    url: string;
    method?: string;
    auth: string | null;
    body: unknown;
    redirect?: string;
    credentials?: string;
    responseMode: string | null;
  }[] = [];
  const binding = createSearchBindings({
    profileAccessKey: 'profile',
    runtime() {
      throw Error('unexpected runtime access');
    },
    allowNative: async () => true,
    qualified: async () => true,
    modelVault: {
      async resolve(ref) {
        const id = typeof ref === 'string' ? ref : ref.id;
        reads.push(id);
        return resolve(id);
      },
    },
    fetch: Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(input),
          method: init?.method,
          auth: headers.get('authorization'),
          body: JSON.parse(String(init?.body)),
          redirect: init?.redirect,
          credentials: init?.credentials,
          responseMode: headers.get('x-respond-with'),
        });
        return Response.json(response);
      },
      { preconnect: fetch.preconnect },
    ),
  });
  return { binding, reads, calls };
}

for (const sample of cases) {
  test(`automatic search follows the exact user connection at ${sample.baseURL}`, async () => {
    const key = sample.adapter === 'minimax-search' ? 'sk-cp-example-secret' : 'fixture-secret';
    const credentialRef = credential();
    const connection = {
      type: 'openai-compatible',
      name: 'My account',
      baseURL: `${sample.baseURL}/`,
      protocol: sample.protocol ?? 'chat-completions',
      models: { alpha: {}, beta: {} },
      credentialRef,
      ...(sample.adapter === 'minimax-search'
        ? { searchCredential: { credentialRef, kind: 'minimax-plan' } }
        : {}),
    };
    const user = config.normalize({ providers: { fallback, chosen: connection } });
    const model = modelFor(user, 'chosen');
    const { binding, reads, calls } = harness(() => key, sample.response);
    const choices = registeredSearchBindings(user).map(({ choice }) => choice);
    expect(choices).toHaveLength(2);
    expect(choices[1]).toEqual({
      name: 'My account',
      id: expect.stringMatching(/^bind-[a-f0-9]{64}$/),
    });
    const args = { user, model, scope, enabled: true, nativeAllowed: true };
    const automatic = await binding.bind(args);
    expect(automatic.route).toMatchObject({
      kind: 'provider',
      adapter: sample.adapter,
      providerId: 'chosen',
    });
    expect(savedSearchRoute(automatic.route)).toEqual(automatic.route);
    expect(automatic.extension?.tools?.[0]?.model?.name).toBe('web_search');
    const manual = { ...user, webSearch: { mode: 'provider', bindingId: choices[1]!.id } };
    const other = modelFor(user, 'fallback');
    const bound = await binding.bind({ ...args, user: manual, model: other });
    expect(bound.route).toEqual(automatic.route);
    expect(JSON.stringify(bound.extension?.tools)).toBe(JSON.stringify(automatic.extension?.tools));
    const switched = { ...args, model: other, selectedModelId: other.id };
    expect((await binding.bind(switched)).route).toMatchObject({ adapter: 'deepseek-search' });
    expect((await binding.bind({ ...switched, parent: bound.route })).route).toEqual(bound.route);
    expect((await binding.bind({ ...switched, restore: { route: bound.route } })).route).toEqual(
      bound.route,
    );
    const probe = await binding.test(user, model, scope);
    expect(probe.provider).toBe('chosen');
    expect(reads).toHaveLength(0);
    expect(calls).toHaveLength(0);
    const result = await probe.search(query, new AbortController().signal, 'private-execution-id');
    expect(result).toEqual({
      observed: true,
      sources: [{ url, title, snippet, publishedAt: date }],
    });
    expect(reads).toEqual([model.credentialRef!]);
    expect(calls).toEqual([
      {
        url: sample.endpoint,
        method: 'POST',
        auth: `Bearer ${key}`,
        body: sample.body,
        redirect: 'manual',
        credentials: 'omit',
        responseMode: sample.adapter === 'jina-search' ? 'no-content' : null,
      },
    ]);
    expect(JSON.stringify([choices, automatic.route, result])).not.toContain(key);
  });
}

test('official model URLs cannot be inferred from aliases, proxies, inactive declarations or unsupported plans', () => {
  for (const { baseURL } of cases) {
    const account = {
      type: 'openai-compatible',
      name: 'Valid label',
      baseURL,
      models: { a: {} },
      credentialRef: credential(),
    };
    const invalid = [
      { ...account, baseURL: `${baseURL}/proxy` },
      { ...account, baseURL: `${baseURL}//` },
      { ...account, baseURL: baseURL.replace('https://', 'http://') },
      { ...account, baseURL: baseURL.replace('https://', 'https://not-') },

      { ...account, type: 'openai' },
      { type: account.type, baseURL, models: account.models },
      { ...account, enabled: false },
      {
        ...account,
        searchCredential: { credentialRef: account.credentialRef, kind: 'unavailable' },
      },
    ];
    for (const original of invalid) {
      expect(registeredSearchBindings(config.normalize({ providers: { original } }))).toEqual([]);
    }
    expect(
      registeredSearchBindings(
        config.normalize({
          providers: { account: { ...account, models: { a: { enabled: false } } } },
        }),
      ),
    ).toEqual([]);
  }
  const excluded = config.normalize({
    providers: {
      plan: {
        type: 'openai-compatible',
        name: 'M Plan',
        baseURL: 'https://api.minimax.cn/v1',
        credentialRef: credential(),
      },
      ollama: { type: 'ollama', baseURL: 'http://localhost:11434/v1', credentialRef: credential() },
      shadow: {
        type: 'openai-compatible',
        baseURL: 'https://api.openai.com/v1',
        credentialRef: credential(),
      },
      tavily: {
        type: 'openai-compatible',
        baseURL: 'https://api.tavily.com',
        credentialRef: credential(),
      },
      international: {
        type: 'openai-compatible',
        baseURL: 'https://api.moonshot.ai/v1',
        credentialRef: credential(),
      },
    },
  });
  expect(registeredSearchBindings(excluded)).toEqual([]);
  expect(() =>
    parseWebSearchConfiguration({
      searchProviders: [
        {
          id: 'injected',
          name: 'bad',
          adapter: 'glm-search',
          connection: { kind: 'provider', providerAlias: 'a' },
        },
      ],
    }),
  ).toThrow();
});

test('an Ollama connection only opts into the cloud endpoint when configured with the exact URL and key', () => {
  const models = { cloud: {} };
  const user = config.normalize({
    providers: {
      cloud: {
        type: 'ollama',
        baseURL: 'https://ollama.com/v1',
        credentialRef: credential(),
        models,
      },
      local: { type: 'ollama', credentialRef: credential(), models },
      empty: { type: 'ollama', baseURL: 'https://ollama.com/v1', models },
    },
  });
  expect(registeredSearchBindings(user).map(({ choice }) => choice.name)).toEqual(['cloud']);
});

test('short-query services enforce their Unicode limits before reading the credential', async () => {
  for (const [adapter, baseURL, maximum] of [
    ['glm-search', 'https://open.bigmodel.cn/api/paas/v4', 70],
    ['qianfan-search', 'https://qianfan.baidubce.com/v2', 256],
  ] as const) {
    let reads = 0;
    const port = createWebSearchProviderPort({
      adapter,
      baseURL,
      resolveApiKey: () => {
        reads++;
        return 'key-example';
      },
      fetch: async () => Response.json({ search_result: [], references: [] }),
    });
    const search = (size: number) =>
      port.search(
        { query: '🚀'.repeat(size) },
        { signal: new AbortController().signal, executionId: 'limited' },
      );
    await expect(search(maximum + 1)).rejects.toThrow('search_query_too_long');
    expect(reads).toBe(0);
    expect((await search(maximum)).kind).toBe('results');
    expect(reads).toBe(1);
  }
});

test('a changed account cannot silently inherit a saved preference or a frozen search', async () => {
  const first = {
    type: 'openai-compatible',
    name: 'Research',
    baseURL: cases[0]!.baseURL,
    models: { a: {}, b: {} },
    credentialRef: credential(),
  };
  const second = { ...first, credentialRef: credential() };
  const user = config.normalize({ providers: { first, second, fallback } });
  const [one, two] = registeredSearchBindings(user).map(({ choice }) => choice);
  expect(one!.name).toBe('Research（first）');
  expect(two!.name).toBe('Research（second）');
  const { binding, reads, calls } = harness(() => 'never-read');
  const model = modelFor(user, 'second');
  const args = { user, model, scope, enabled: true, nativeAllowed: true };
  expect((await binding.bind(args)).route.kind).toBe('none');
  const picked = await binding.bind({ ...args, selectedModelId: model.id });
  expect(picked.route).toMatchObject({ providerId: 'second', adapter: 'glm-search' });
  const defaulted = config.normalize({
    providers: { first, second, fallback },
    agent: { model: 'second:b' },
  });
  expect(
    (await binding.bind({ ...args, user: defaulted, model: modelFor(defaulted, 'second') })).route,
  ).toEqual(picked.route);
  const rotated = config.normalize({
    providers: { first, second: { ...second, credentialRef: credential() }, fallback },
    agent: { webSearch: { mode: 'provider', providerId: two!.id } },
  });
  const next = { ...args, user: rotated, model: modelFor(rotated, 'first') };
  expect((await binding.bind(next)).route).toEqual({ kind: 'none', reason: 'unavailable' });
  await expect(binding.test(rotated, next.model, scope)).rejects.toThrow();
  await expect(binding.bind({ ...next, restore: { route: picked.route } })).rejects.toThrow(
    'Original binding changed',
  );
  expect((await binding.bind({ ...next, parent: picked.route })).route.kind).toBe('none');
  expect(
    (await binding.bind({ ...args, user: { ...user, webSearch: { mode: 'disabled' } } })).route
      .kind,
  ).toBe('none');
  expect(reads).toHaveLength(0);
  expect(calls).toHaveLength(0);
});

test('a plan hint cannot send an ordinary key, and a provider failure is never retried with another key', async () => {
  let key = 'ordinary-key';
  let requests = 0;
  const port = createWebSearchProviderPort({
    adapter: 'minimax-search',
    baseURL: 'https://api.minimax.cn/v1',
    resolveApiKey: () => key,
    async fetch() {
      requests++;
      return Response.json({ base_resp: { status_code: 1004, status_msg: key }, organic: [] });
    },
  });
  const search = () =>
    port.search({ query }, { signal: new AbortController().signal, executionId: 'x' });
  await expect(search()).rejects.toThrow('search_credential_unavailable');
  expect(requests).toBe(0);
  key = 'sk-cp-fixture';
  await expect(search()).rejects.toThrow('search_auth_failed');
  expect(requests).toBe(1);
});
