import { expect, test } from 'bun:test';
import { McpCredentialUnavailableBeforeRequest } from '@kite-ai/agent/mcp';
import { type AppCredential, sendWithRegistryCredential } from '../../src/mcp-registry-headers';

const internal = 'x-kite-joplin-token';
const token = 'test-only+token/=';
const signal = new AbortController().signal;

function credential(
  appMode: AppCredential['appMode'],
  values: Record<string, string>,
  header: AppCredential['header'] = 'authorization',
): AppCredential {
  return { appMode, header, withHeaders: (request) => request(values) };
}

test('SiYuan sends only Token authorization, after freshness validation', async () => {
  const headers = new Headers();
  const calls: ('fresh' | 'send')[] = [];
  const response = await sendWithRegistryCredential(
    credential('siyuanToken', { authorization: `Token ${token}` }),
    headers,
    signal,
    () => {
      expect(headers.has('authorization')).toBe(false);
      calls.push('fresh');
    },
    async (queryToken) => {
      expect(queryToken).toBeUndefined();
      expect(headers.get('authorization')).toBe(`Token ${token}`);
      calls.push('send');
      return new Response(null, { status: 204 });
    },
  );
  expect(response.status).toBe(204);
  expect(calls).toEqual(['fresh', 'send']);
});

test('Joplin passes raw query material only to the host callback, never to headers', async () => {
  const headers = new Headers({ accept: 'application/json' });
  const response = await sendWithRegistryCredential(
    credential('joplinToken', { [internal]: token }),
    headers,
    signal,
    () => {},
    async (queryToken) => {
      expect(queryToken).toBe(token);
      expect([...headers.entries()]).toEqual([['accept', 'application/json']]);
      return new Response(null, { status: 204 });
    },
  );
  expect(response.status).toBe(204);
});

test.each([
  ['SiYuan with Bearer', credential('siyuanToken', { authorization: `Bearer ${token}` })],
  ['SiYuan with whitespace', credential('siyuanToken', { authorization: 'Token aa bb' })],
  ['Joplin with Authorization', credential('joplinToken', { authorization: token })],
  ['Joplin with newline', credential('joplinToken', { [internal]: 'abc\ndef' })],
  [
    'Joplin with extra header',
    credential('joplinToken', { [internal]: token, 'x-api-key': token }),
  ],
  ['Joplin with empty value', credential('joplinToken', { [internal]: '' })],
  ['custom using reserved key', credential('custom', { [internal]: token }, internal)],
] as const)('%s fails before sending any credential', async (_label, scope) => {
  const headers = new Headers();
  let sent = false;
  await expect(
    sendWithRegistryCredential(
      scope,
      headers,
      signal,
      () => {},
      async () => {
        sent = true;
        return new Response();
      },
    ),
  ).rejects.toBeInstanceOf(McpCredentialUnavailableBeforeRequest);
  expect(sent).toBe(false);
  expect([...headers]).toEqual([]);
});

test('revoked credential cannot enter headers or the sending callback', async () => {
  for (const scope of [
    credential('joplinToken', { [internal]: token }),
    credential('siyuanToken', { authorization: `Token ${token}` }),
  ]) {
    const headers = new Headers();
    let sent = false;
    await expect(
      sendWithRegistryCredential(
        scope,
        headers,
        signal,
        () => {
          throw new Error('scope revoked');
        },
        async () => {
          sent = true;
          return new Response();
        },
      ),
    ).rejects.toBeInstanceOf(McpCredentialUnavailableBeforeRequest);
    expect(sent).toBe(false);
    expect([...headers]).toEqual([]);
  }
});
