import { expect, it, mock } from 'bun:test';
import { Buffer } from 'node:buffer';
import { createWordPressDraftClient, type WordPressDraftInput } from '../../src/wordpress-drafts';

const credentials = {
  site: 'https://wordpress.example/site',
  username: 'kite-contributor',
  applicationPassword: 'aaaa bbbb cccc dddd eeee ffff',
};
const draft = { title: 'Example draft', content: 'Draft in progress' };

function fixture(...responses: Response[]) {
  const request = mock(async (_target: URL | RequestInfo, _init?: RequestInit) => {
    const response = responses.shift();
    if (!response) throw new Error('unexpected request');
    return response;
  });
  const client = createWordPressDraftClient(credentials, request);
  return { request, client };
}

it('verifies a WordPress Application Password rather than accepting a generic HTTP success', async () => {
  const { client, request } = fixture(
    Response.json({ uuid: '6eacc983-48c5-4087-93ee-683912af7e23' }),
    Response.json({ id: 42, capabilities: { edit_posts: true } }),
  );
  expect(await client.verify()).toEqual({ userId: 42 });
  expect(request.mock.calls.map(([target, init]) => [String(target), init?.method])).toEqual([
    [
      'https://wordpress.example/site/wp-json/wp/v2/users/me/application-passwords/introspect?_fields=uuid',
      'GET',
    ],
    [
      'https://wordpress.example/site/wp-json/wp/v2/users/me?context=edit&_fields=id%2Ccapabilities',
      'GET',
    ],
  ]);
  expect(request.mock.calls[0]?.[1]).toMatchObject({
    credentials: 'omit',
    redirect: 'manual',
    headers: {
      authorization: `Basic ${Buffer.from('kite-contributor:aaaabbbbccccddddeeeeffff').toString('base64')}`,
    },
  });
});

it.each([
  'http://wordpress.example',
  'https://person:password@wordpress.example',
  'https://wordpress.example?rest_route=/evil',
  'https://wordpress.example#anything',
  'https://wordpress.example\\evil',
])('rejects non-HTTPS, ambiguous or pre-authenticated site URLs without networking: %s', (site) => {
  expect(() =>
    createWordPressDraftClient({ ...credentials, site }, async () => {
      throw new Error('unexpected network');
    }),
  ).toThrow('wordpress_invalid_connection');
});

it.each([
  { edit_posts: false },
  { edit_posts: true, publish_posts: true },
])('rejects accounts without draft-only capabilities: %j', async (capabilities) => {
  const { client } = fixture(
    Response.json({ uuid: '6eacc983-48c5-4087-93ee-683912af7e23' }),
    Response.json({ id: 42, capabilities }),
  );
  await expect(client.verify()).rejects.toThrow('wordpress_auth_failed');
});

it('posts exactly one fixed draft payload and returns a minimal confirmed result', async () => {
  const { client, request } = fixture(
    Response.json({ id: 17, status: 'draft', link: 'https://other.example/' }, { status: 201 }),
  );
  expect(await client.createDraft(draft)).toEqual({ id: 17, status: 'draft' });
  expect(request).toHaveBeenCalledTimes(1);
  const [target, init] = request.mock.calls[0]!;
  expect(String(target)).toBe(
    'https://wordpress.example/site/wp-json/wp/v2/posts?_fields=id%2Cstatus',
  );
  expect(init?.method).toBe('POST');
  expect(JSON.parse(String(init?.body))).toEqual({ ...draft, status: 'draft' });
});

it.each([
  { status: 'publish' },
  { status: 'future' },
  { site: 'https://other.example' },
  { endpoint: 'https://other.example' },
  { meta: { billing: 'untrusted' } },
])('rejects unauthorized draft argument %j locally', async (override) => {
  const { client, request } = fixture();
  await expect(
    client.createDraft({ ...draft, ...override } as WordPressDraftInput),
  ).rejects.toThrow('wordpress_invalid_draft');
  expect(request).not.toHaveBeenCalled();
});

it('never follows a redirect or retries a draft after an outcome becomes unknown', async () => {
  const { client, request } = fixture(Response.redirect('https://other.example/trap', 307));
  await expect(client.createDraft(draft)).rejects.toThrow('wordpress_draft_outcome_unknown');
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[1]?.redirect).toBe('manual');
});

it('does not trust a published status or raw upstream error text, and does not retry', async () => {
  const { client, request } = fixture(
    Response.json({ id: 17, status: 'publish', message: 'upstream secret' }, { status: 201 }),
  );
  await expect(client.createDraft(draft)).rejects.toThrow(/^wordpress_draft_outcome_unknown$/);
  expect(request).toHaveBeenCalledTimes(1);
});

it('rejects unauthenticated writes, but reports transport errors as unknown', async () => {
  const { client, request } = fixture(
    Response.json({ message: 'upstream detail' }, { status: 401 }),
  );
  await expect(client.createDraft(draft)).rejects.toThrow(/^wordpress_draft_rejected$/);
  await expect(client.createDraft(draft)).rejects.toThrow(/^wordpress_draft_outcome_unknown$/);
  expect(request).toHaveBeenCalledTimes(2);
});
