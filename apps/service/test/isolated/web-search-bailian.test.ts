import { expect, test } from 'bun:test';
import type { ModelConfiguration } from '@kite-ai/agent/config';
import { createUserConfiguration } from '../../src/user-configuration';
import { createSearchBindings } from '../../src/web-search-bindings';
import { registeredSearchBindings } from '../../src/web-search-configuration';
import {
  createWebSearchProviderPort,
  type WebSearchProviderOptions,
} from '../../src/web-search-providers';

const baseURL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const url = 'https://dashscope.aliyuncs.com/api/v1/mcps/WebSearch/mcp';
const secret = 'sk-standard-test-only';
const account = {
  type: 'openai-compatible',
  models: { 'qwen-a': {}, 'qwen-b': {} },
  baseURL,
};
const config = createUserConfiguration('unused');
const query = '测试资料';
const page = { url: 'https://example.com/result', title: '资料', snippet: '正文片段' };
const scope = {
  expectedStoreId: 'store',
  subjectId: 'owner',
  sessionId: 'private-session-id',
  workspaceId: 'workspace',
};

type Wire = { id?: number; method: string; params: Record<string, unknown> };
function peer(
  reply: (id: number, init: RequestInit) => Response | Promise<Response>,
  initFailure?: Response,
) {
  const sent: {
    target: string;
    request: Wire;
    headers: Headers;
    redirect?: string;
    credentials?: string;
    method?: string;
  }[] = [];
  const fetch: WebSearchProviderOptions['fetch'] = async (target, init) => {
    const request = JSON.parse(String(init.body)) as Wire;
    const headers = new Headers(init.headers);
    sent.push({
      target,
      request,
      headers,
      redirect: init.redirect,
      credentials: init.credentials,
      method: init.method,
    });
    if (request.method === 'server/discover')
      return (
        initFailure ??
        Response.json(
          {
            jsonrpc: '2.0',
            id: request.id,
            result: {
              resultType: 'complete',
              ttlMs: 0,
              cacheScope: 'private',
              supportedVersions: ['2026-07-28'],
              capabilities: { tools: {} },
              serverInfo: { name: 'WebSearch', version: '1' },
              instructions: 'fixture server metadata must not enter the model',
            },
          },
          { headers: { 'mcp-session-id': 'fixture-rpc-session' } },
        )
      );
    if (request.method === 'tools/call') return reply(request.id!, init);
    throw Error('unexpected RPC');
  };
  return { fetch, sent };
}

for (const stream of [false, true]) {
  test(`Bailian uses one fixed approved search on the model key (${stream ? 'SSE' : 'JSON'})`, async () => {
    const { sent, fetch: endpoint } = peer((id) => {
      const result = {
        jsonrpc: '2.0',
        id,
        result: {
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          content: [
            { type: 'text', text: JSON.stringify({ pages: [page], untrusted: 'omit' }) },
            { type: 'text', text: 'extra text is not a result' },
          ],
        },
      };
      return stream
        ? new Response(`event: message\ndata: ${JSON.stringify(result)}\n\n`, {
            headers: { 'content-type': 'text/event-stream' },
          })
        : Response.json(result);
    });
    const planRef = `credential:${crypto.randomUUID()}`;
    const user = config.normalize({
      providers: {
        line: { ...account, credentialRef: `credential:${crypto.randomUUID()}` },
        plan: {
          ...account,
          credentialRef: `credential:${crypto.randomUUID()}`,
          baseURL: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        },
        coding: {
          ...account,
          credentialRef: `credential:${crypto.randomUUID()}`,
          baseURL: 'https://coding.dashscope.aliyuncs.com/v1',
        },
        overseas: {
          ...account,
          credentialRef: `credential:${crypto.randomUUID()}`,
          baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        },
        foreignPlanKey: {
          ...account,
          credentialRef: planRef,
          searchCredential: { credentialRef: planRef, kind: 'unavailable' },
        },
        lookalike: {
          ...account,
          credentialRef: `credential:${crypto.randomUUID()}`,
          baseURL: `${baseURL}/other`,
        },
        another: {
          type: 'deepseek',
          credentialRef: `credential:${crypto.randomUUID()}`,
          models: { chat: {} },
        },
      },
    });
    const choices = registeredSearchBindings(user).map(({ choice }) => choice);
    expect(choices.map((choice) => choice.name)).toEqual(['line', 'another']);
    const main = (user.models as ModelConfiguration[])[0]!;
    const binding = createSearchBindings({
      profileAccessKey: 'profile',
      modelVault: {
        resolve: async (ref) => {
          expect(ref).toBe(main.credentialRef!);
          return secret;
        },
      },
      runtime: () => {
        throw Error('no model call expected');
      },
      allowNative: async () => true,
      qualified: async () => true,
      fetch: Object.assign(endpoint, { preconnect: fetch.preconnect }) as typeof fetch,
    });
    const args = { user, model: main, scope, enabled: true, nativeAllowed: true };
    const bound = await binding.bind(args);
    expect(bound.route).toMatchObject({
      kind: 'provider',
      providerId: 'line',
      adapter: 'bailian-search',
    });
    const manual = await binding.bind({
      ...args,
      user: { ...user, webSearch: { mode: 'provider', bindingId: choices[0]!.id } },
      model: (user.models as ModelConfiguration[]).at(-1)!,
    });
    expect(manual.route).toEqual(bound.route);
    const probe = await binding.test(user, main, scope);
    expect(sent).toHaveLength(0);
    expect(await probe.search(query, new AbortController().signal, 'private-execution-id')).toEqual(
      { observed: true, sources: [page] },
    );
    expect(sent.map(({ request }) => request.method)).toEqual(['server/discover', 'tools/call']);
    expect(sent[1]!.request.params).toMatchObject({
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
      name: 'bailian_web_search',
      arguments: { query, count: 5 },
    });
    for (const { target, request, headers, method, redirect, credentials } of sent) {
      expect(target).toBe(url);
      expect({ method, redirect, credentials }).toEqual({
        method: 'POST',
        redirect: 'manual',
        credentials: 'omit',
      });
      expect(headers.get('authorization')).toBe(`Bearer ${secret}`);
      expect(JSON.stringify(request)).not.toMatch(/private-|qwen-a|fixture server metadata/);
      if (request.method !== 'tools/call') expect(JSON.stringify(request)).not.toContain(query);
    }
  });
}

function run(
  fetch: WebSearchProviderOptions['fetch'],
  opts: { key?: string; timeout?: number; controller?: AbortController } = {},
) {
  return createWebSearchProviderPort({
    adapter: 'bailian-search',
    baseURL,
    resolveApiKey: () => opts.key ?? secret,
    fetch,
    timeoutMs: opts.timeout ?? 3000,
  }).search(
    { query },
    { signal: (opts.controller ?? new AbortController()).signal, executionId: 'fixture' },
  );
}
test('Bailian refuses an unsupported MCP version before issuing the paid call', async () => {
  const calls: string[] = [];
  const fetch: WebSearchProviderOptions['fetch'] = async (_url, init) => {
    const request = JSON.parse(String(init.body)) as Wire;
    calls.push(request.method);
    return Response.json({
      jsonrpc: '2.0',
      id: request.id,
      result: {
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        supportedVersions: ['2025-11-25'],
        capabilities: { tools: {} },
      },
    });
  };
  await expect(run(fetch)).rejects.toThrow('search_invalid_response');
  expect(calls).toEqual(['server/discover']);
});

test('Bailian never tries a plan key or follows a discovery redirect', async () => {
  const f = peer(
    () => {
      throw Error('unexpected search');
    },
    new Response(null, { status: 307, headers: { location: 'https://other.invalid' } }),
  );
  await expect(run(f.fetch, { key: 'sk-sp-foreign' })).rejects.toThrow(
    'search_credential_unavailable',
  );
  expect(f.sent).toHaveLength(0);
  await expect(run(f.fetch)).rejects.toThrow('search_redirect_refused');
  expect(f.sent).toHaveLength(1);
});

test('Bailian cancels at the provider and never resends a query after cancellation or timeout', async () => {
  for (const stop of ['cancel', 'timeout']) {
    const controller = new AbortController();
    let stopped = false;
    const f = peer(async (_id, init) => {
      return new Promise<Response>((_, reject) => {
        init.signal!.addEventListener(
          'abort',
          () => {
            stopped = true;
            reject(Error('transport cancelled'));
          },
          { once: true },
        );
        if (stop === 'cancel') controller.abort();
      });
    });
    await expect(
      run(f.fetch, { controller, timeout: stop === 'cancel' ? 2000 : 200 }),
    ).rejects.toThrow(stop === 'cancel' ? 'search_cancelled' : 'search_timeout');
    expect(stopped).toBe(true);
    expect(f.sent.filter((call) => call.request.method === 'tools/call')).toHaveLength(1);
  }
});

test('Bailian preserves HTTP errors, bounds the exchange, and discards raw errors and echoed credentials', async () => {
  const errors: [string, (id: number) => Response][] = [
    ['search_auth_failed', () => new Response(secret, { status: 401 })],
    ['search_rate_limited', () => new Response(secret, { status: 429 })],
    [
      'search_failed',
      (id) =>
        Response.json({
          jsonrpc: '2.0',
          id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            isError: true,
            content: [{ type: 'text', text: secret }],
          },
        }),
    ],
    [
      'search_invalid_response',
      (id) =>
        Response.json({
          jsonrpc: '2.0',
          id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            content: [{ type: 'text', text: 'not json' }],
          },
        }),
    ],
    [
      'search_invalid_response',
      (id) =>
        Response.json({
          jsonrpc: '2.0',
          id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            content: [
              { type: 'text', text: JSON.stringify({ pages: [{ ...page, title: secret }] }) },
            ],
          },
        }),
    ],
    ['search_response_too_large', () => Response.json({ body: 'z'.repeat(2 * 1024 * 1024) })],
  ];
  for (const [message, reply] of errors) {
    const f = peer(reply);
    await expect(run(f.fetch)).rejects.toMatchObject({ message, retrySafety: 'unknown' });
    expect(f.sent).toHaveLength(2);
  }
});

for (const [message, data] of [
  ['search_invalid_response', 'event: message\ndata: malformed\n\n'],
  ['search_response_too_large', `data: ${'x'.repeat(2 * 1024 * 1024)}\n\n`],
] as const) {
  test(`Bailian surfaces ${message} from an event stream without waiting for the search timeout`, async () => {
    const f = peer(() => new Response(data, { headers: { 'content-type': 'text/event-stream' } }));
    await expect(run(f.fetch, { timeout: 1000 })).rejects.toMatchObject({
      message,
      retrySafety: 'unknown',
    });
    expect(f.sent.filter(({ request }) => request.method === 'tools/call')).toHaveLength(1);
  });
}
