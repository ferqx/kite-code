import { expect, test } from 'bun:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { handleYuqueMcpRequest } from '../../src/yuque-readonly';

const endpoint = 'https://www.yuque.com/api/v2';
const validAccount = { data: { id: 42, login: 'kite-test', name: 'Kite Test', type: 'User' } };
const fixtureAccount = () => Response.json(validAccount);
const args = (name: string, values?: unknown) => ({
  name,
  ...(values !== undefined && { arguments: values }),
});
const send = (
  method: string,
  params: unknown,
  read: (url: URL) => Promise<Response>,
  allowToolCalls = true,
) =>
  handleYuqueMcpRequest({
    method: 'POST',
    body: new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 3, method, params })),
    allowToolCalls,
    read,
  });

test('Yuque public tool catalogue through MCP SDK first verifies the granted account', async () => {
  const received: URL[] = [];
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: async (target, init) => {
      expect(String(target)).toBe(endpoint);
      return handleYuqueMcpRequest({
        ...(init?.method && { method: init.method }),
        ...(typeof init?.body === 'string' && { body: new TextEncoder().encode(init.body) }),
        allowToolCalls: true,
        async read(url) {
          received.push(url);
          if (url.pathname === '/api/v2/user') return fixtureAccount();
          return Response.json({
            data: { id: 123, slug: 'release-plan', body: 'A release plan.' },
          });
        },
      });
    },
  });
  const client = new Client({ name: 'yuque-test', version: '1' });
  try {
    await client.connect(transport);
    expect(received.map(String)).toEqual([`${endpoint}/user`]);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      'yuque_get_user',
      'yuque_search',
      'yuque_list_docs',
      'yuque_get_doc',
    ]);
    expect(tools.every(({ annotations }) => annotations?.readOnlyHint === true)).toBe(true);
    expect(
      await client.callTool({
        name: 'yuque_get_doc',
        arguments: { repo: 'some-owner/a-book', slug: 'release-plan' },
      }),
    ).toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('A release plan.') }],
    });
    expect(received.map(String)).toEqual([
      `${endpoint}/user`,
      `${endpoint}/repos/some-owner/a-book/docs/release-plan`,
    ]);
  } finally {
    await client.close();
  }
});

test('Yuque bootstrap rejects HTML, unauthenticated responses and malformed identity', async () => {
  for (const response of [
    new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } }),
    new Response('TOKEN-shall-not-leak', { status: 401 }),
    new Response(null, { status: 302, headers: { location: 'https://unrelated.test' } }),
    Response.json({ data: { login: 'no-id' } }),
    Response.json({ data: { id: 99, login: ' ' } }),
  ]) {
    const result = await send(
      'initialize',
      { protocolVersion: '2025-11-25' },
      async (url) => {
        expect(String(url)).toBe(`${endpoint}/user`);
        return response;
      },
      false,
    );
    expect(await result.json()).toMatchObject({ error: { code: -32000 } });
    expect(response.bodyUsed || !response.body).toBe(true);
  }
});

test('Yuque read operations encode query parameters and do not expose other destinations', async () => {
  const received: URL[] = [];
  const read = async (url: URL) => {
    received.push(url);
    return url.pathname === '/api/v2/user' ? fixtureAccount() : Response.json({ data: [] });
  };
  const search = await send(
    'tools/call',
    args('yuque_search', { q: '发布 & type=repo/#', type: 'doc', page: 7, scope: 't/b' }),
    read,
  );
  expect(await search.json()).toMatchObject({
    result: { content: [{ type: 'text', text: '[]' }] },
  });
  await send('tools/call', args('yuque_list_docs', { repo: '500', limit: 33 }), read);
  await send('tools/call', args('yuque_get_user'), read);
  expect(received.map((url) => url.origin)).toEqual(new Array(3).fill('https://www.yuque.com'));
  expect(received.map((url) => url.pathname)).toEqual([
    '/api/v2/search',
    '/api/v2/repos/500/docs',
    '/api/v2/user',
  ]);
  expect(Object.fromEntries(received[0]!.searchParams)).toEqual({
    q: '发布 & type=repo/#',
    type: 'doc',
    page: '7',
    scope: 't/b',
  });
  expect(Object.fromEntries(received[1]!.searchParams)).toEqual({ limit: '33', offset: '0' });
});

test('Yuque rejects write, proxy, invalid pagination, and catalogue tool calls before outbound I/O', async () => {
  let invocations = 0;
  const read = async () => {
    invocations++;
    return fixtureAccount();
  };
  for (const [method, params, allowToolCalls] of [
    ['tools/call', args('yuque_create_doc', { repo: 'org/book' }), true],
    ['tools/call', args('yuque_get_doc', { repo: 'org/../book', slug: 'page' }), true],
    ['tools/call', args('yuque_get_doc', { repo: 'org/book', slug: '%2e%2e' }), true],
    [
      'tools/call',
      args('yuque_get_doc', { repo: 'org/book', slug: 'page', method: 'DELETE' }),
      true,
    ],
    ['tools/call', args('yuque_get_doc', { repo: 'https://other.test/path', slug: 'page' }), true],
    ['tools/call', args('yuque_list_docs', { repo: 'org/book', offset: 5000000 }), true],
    ['tools/call', args('yuque_get_user'), false],
    ['resources/read', { uri: 'https://other.test/secret' }, true],
    ['tasks/get', {}, true],
  ] as const) {
    const result = await send(method, params, read, allowToolCalls);
    expect(await result.json()).toMatchObject({ error: { message: expect.any(String) } });
  }
  const method = await handleYuqueMcpRequest({ method: 'PUT', read, allowToolCalls: true });
  expect(method.status).toBe(405);
  const large = await handleYuqueMcpRequest({
    method: 'POST',
    body: new Uint8Array(17 * 1024),
    read,
    allowToolCalls: true,
  });
  expect(large.status).toBe(413);
  expect(invocations).toBe(0);
});

test('Yuque returns bounded, sanitized tool failures without provider error bodies', async () => {
  for (const [response, code] of [
    [new Response('SENSITIVE fixture content', { status: 429 }), 'yuque_rate_limited'],
    [new Response('SENSITIVE provider 403', { status: 403 }), 'yuque_credential_or_access_denied'],
    [Response.json({ data: 'a'.repeat(1024 * 1024) }), 'yuque_response_too_large'],
  ] as const) {
    const result = await send(
      'tools/call',
      args('yuque_list_docs', { repo: 'org/book' }),
      async () => response,
    );
    expect(await result.json()).toMatchObject({
      result: { isError: true, content: [{ type: 'text', text: code }] },
    });
  }
});
