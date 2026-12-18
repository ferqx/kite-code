import { expect, test } from 'bun:test';
import { zstdDecompressSync } from 'node:zlib';
import {
  createCompressionSessions,
  modelRequestCompression,
} from '../../src/model-request-compression';

const body = JSON.stringify({
  input: [{ image_url: 'data:image/png;base64,' + 'a'.repeat(300000) }],
});
for (const provider of ['openai', 'compatible', 'codex'])
  for (const protocol of ['responses', 'chat-completions'])
    test(`compression route ${provider}/${protocol}`, async () => {
      let calls = 0;
      const signal = new AbortController().signal;
      const transport = Object.assign(
        async (_: unknown, init?: RequestInit) => {
          calls++;
          expect(init?.signal).toBe(signal);
          const compressed = provider === 'openai' && protocol === 'responses';
          expect(new Headers(init?.headers).get('content-encoding')).toBe(
            compressed ? 'zstd' : null,
          );
          if (compressed)
            expect(zstdDecompressSync(init!.body as Uint8Array).toString()).toBe(body);
          else expect(init?.body).toBe(body);
          return new Response('', { status: 413 });
        },
        { preconnect: () => {} },
      ) as typeof fetch;
      const wrapped = modelRequestCompression(
        { provider, protocol, baseURL: 'https://api.openai.com/v1' },
        transport,
      );
      expect(
        (await wrapped('https://api.openai.com/v1/responses', { method: 'POST', body, signal }))
          .status,
      ).toBe(413);
      expect(calls).toBe(1);
    });
test('official-looking foreign host and changed path remain identity', async () => {
  let calls = 0;
  const f = Object.assign(
    async (_: unknown, init?: RequestInit) => {
      calls++;
      expect(init?.body).toBe(body);
      return new Response('');
    },
    { preconnect: () => {} },
  ) as typeof fetch;
  for (const baseURL of [
    'https://api.openai.com.evil/v1',
    'http://api.openai.com/v1',
    'https://api.openai.com/v1',
  ]) {
    const wrapped = modelRequestCompression(
      { provider: 'openai', protocol: 'responses', baseURL },
      f,
    );
    await wrapped('https://api.openai.com/v1/other', { method: 'POST', body });
  }
  expect(calls).toBe(3);
});
test('cancellation during async compression never reaches transport', async () => {
  let calls = 0;
  const control = new AbortController();
  const transport = Object.assign(
    async () => {
      calls++;
      return new Response('');
    },
    { preconnect: () => {} },
  ) as typeof fetch;
  const wrapped = modelRequestCompression(
    { provider: 'openai', protocol: 'responses', baseURL: 'https://api.openai.com/v1' },
    transport,
  );
  const promise = wrapped('https://api.openai.com/v1/responses', {
    method: 'POST',
    body,
    signal: control.signal,
  });
  control.abort();
  await expect(promise).rejects.toThrow();
  expect(calls).toBe(0);
});

const official = {
  provider: 'openai',
  protocol: 'responses',
  baseURL: 'https://api.openai.com/v1',
};
const url = official.baseURL + '/responses';
const init = {
  method: 'POST',
  body,
  headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
};
function record(handler: (count: number) => Response) {
  const requests: RequestInit[] = [];
  const transport = Object.assign(
    async (_: unknown, req?: RequestInit) => {
      requests.push(req!);
      return handler(requests.length);
    },
    { preconnect: () => {} },
  ) as typeof fetch;
  return { transport, requests };
}
test('local compression failure sends only the original request and leaves the next request eligible', async () => {
  const { requests, transport } = record(() => new Response('ok'));
  let attempts = 0;
  const send = modelRequestCompression(official, transport, undefined, async () => {
    if (++attempts === 1) throw Error('encoder unavailable');
    return new Uint8Array([1, 2]);
  });
  await send(url, init);
  expect(requests).toEqual([init]);
  await send(url, init);
  expect(attempts).toBe(2);
  expect(requests[1]!.body).toBeInstanceOf(Uint8Array);
});
test('cancellation during encoder failure prevents the identity send', async () => {
  const control = new AbortController();
  const { requests, transport } = record(() => new Response('unexpected'));
  const send = modelRequestCompression(official, transport, undefined, async () => {
    control.abort(Error('cancelled'));
    throw Error('encoder failed');
  });
  await expect(send(url, { ...init, signal: control.signal })).rejects.toThrow('cancelled');
  expect(requests).toHaveLength(0);
});
const rejected = () =>
  new Response('unsupported', { status: 415, headers: { 'accept-encoding': 'identity' } });
test('explicit rejection retries once and shares identity only in this session, across bindings', async () => {
  const session = createCompressionSessions();
  const { requests, transport } = record((n) => (n === 1 ? rejected() : new Response('ok')));
  const response = await modelRequestCompression(official, transport, session('a'))(url, init);
  expect(response.status).toBe(200);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(init);
  expect(new Headers(requests[0]!.headers).has('content-length')).toBe(false);
  await modelRequestCompression(official, transport, session('a'))(url, init);
  await modelRequestCompression(official, transport, session('b'))(url, init);
  expect(requests.map((x) => new Headers(x.headers).get('content-encoding'))).toEqual([
    'zstd',
    null,
    null,
    'zstd',
  ]);
});
test('a second rejection is returned without another replay', async () => {
  const { requests, transport } = record(rejected);
  const send = modelRequestCompression(official, transport);
  await expect(send(url, init)).rejects.toMatchObject({ code: 'model_request_format_rejected' });
  expect(requests).toHaveLength(2);
  await expect(send(url, init)).rejects.toMatchObject({ code: 'model_request_format_rejected' });
  expect(requests).toHaveLength(3);
});
test('abort at the rejection boundary prevents resending', async () => {
  const control = new AbortController();
  const { requests, transport } = record(() => {
    control.abort();
    return rejected();
  });
  await expect(
    modelRequestCompression(official, transport)(url, { ...init, signal: control.signal }),
  ).rejects.toThrow();
  expect(requests).toHaveLength(1);
});
test('unknown network outcomes, ambiguous 415 and other statuses never trigger identity replay', async () => {
  const { requests, transport } = record((n) => {
    if (n === 1) throw new TypeError('connection closed');
    if (n === 2) return new Response('unsupported zstd', { status: 415 });
    return new Response(null, { status: 503, headers: { 'accept-encoding': 'identity' } });
  });
  const send = modelRequestCompression(official, transport);
  await expect(send(url, init)).rejects.toThrow('connection closed');
  expect((await send(url, init)).status).toBe(415);
  expect((await send(url, init)).status).toBe(503);
  expect(requests).toHaveLength(3);
  expect(requests.every((x) => new Headers(x.headers).get('content-encoding') === 'zstd')).toBe(
    true,
  );
});
