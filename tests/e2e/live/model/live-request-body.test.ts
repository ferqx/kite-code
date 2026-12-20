import { expect, test } from 'bun:test';
import { ModelRequestPreparationError } from '@kite-ai/ai';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { modelRequestCompression } from '../../../../apps/service/src/model-request-compression';
import { liveRequestBody } from './live-request-body';

test('the live recorder observes identity and large compressed requests without changing transport bytes', async () => {
  const probe = Object.assign(
    async (_: unknown, init?: RequestInit) => {
      const original = structuredClone(init?.body);
      const observed = liveRequestBody(init).parsed as { input: string };
      expect(observed.input).toBe('a'.repeat(typeof original === 'string' ? 10 : 300000));
      expect(init?.body).toEqual(original);
      return new Response('ok');
    },
    { preconnect: () => {} },
  ) as typeof fetch;
  const send = modelRequestCompression(
    { provider: 'openai', protocol: 'responses', baseURL: 'https://api.openai.com/v1' },
    probe,
  );
  for (const size of [10, 300000])
    await send('https://api.openai.com/v1/responses', {
      method: 'POST',
      body: JSON.stringify({ input: 'a'.repeat(size) }),
    });
});
test('a corrupt compressed observation returns a safe pre-send error', () => {
  expect(() =>
    liveRequestBody({ body: new Uint8Array([1, 2]), headers: { 'content-encoding': 'zstd' } }),
  ).toThrow('model_request_decode_failed');
});

test('Responses SDK keeps a failed compressed observation local before the mock endpoint', async () => {
  const route = {
    provider: 'openai',
    protocol: 'responses' as const,
    baseURL: 'https://api.openai.com/v1',
  };
  let sends = 0;
  const encodings: (string | null)[] = [];
  const failures: unknown[] = [];
  for (const corrupt of [true, false]) {
    const observe = Object.assign(
      async (_: unknown, init?: RequestInit) => {
        encodings.push(new Headers(init?.headers).get('content-encoding'));
        liveRequestBody(corrupt ? { ...init, body: Uint8Array.of(0) } : init);
        sends++;
        return Response.json({ error: { message: 'test rejection' } }, { status: 401 });
      },
      { preconnect: () => {} },
    ) as typeof fetch;
    const model = createCompatibleModelBinding({
      ...route,
      name: 'openai',
      modelId: 'fixture',
      apiKey: 'synthetic',
      fetch: modelRequestCompression(route, observe),
    });
    const adapter = createSdkModelAdapter({ models: new Map([['bound', model]]) });
    try {
      for await (const _event of adapter.stream(
        {
          modelId: 'bound',
          requestId: 'test',
          tools: [],
          messages: [{ role: 'user', content: 'x'.repeat(350000) }],
        },
        { signal: new AbortController().signal },
      )) {
      }
    } catch (error) {
      failures.push(error);
    }
  }
  expect(encodings).toEqual(['zstd', 'zstd']);
  expect(sends).toBe(1);
  expect(ModelRequestPreparationError.isInstance(failures[0])).toBe(true);
  expect(failures[0]).toMatchObject({ code: 'model_request_decode_failed', requestSent: false });
  expect(failures[1]).toMatchObject({ code: 'model_authentication_failed' });
});

test('a repeated format rejection stops outside the network reconnect loop', async () => {
  const route = {
    provider: 'openai',
    protocol: 'responses' as const,
    baseURL: 'https://api.openai.com/v1',
  };
  const encodings: (string | null)[] = [];
  const reject = Object.assign(
    async (_: unknown, init?: RequestInit) => {
      encodings.push(new Headers(init?.headers).get('content-encoding'));
      return Response.json(
        { error: { message: 'private' } },
        { status: 415, headers: { 'accept-encoding': 'identity' } },
      );
    },
    { preconnect: () => {} },
  ) as typeof fetch;
  const model = createCompatibleModelBinding({
    ...route,
    name: 'openai',
    modelId: 'fixture',
    apiKey: 'synthetic',
    fetch: modelRequestCompression(route, reject),
  });
  const adapter = createSdkModelAdapter({ models: new Map([['bound', model]]) });
  let failure: unknown;
  try {
    for await (const _event of adapter.stream(
      {
        modelId: 'bound',
        requestId: 'test',
        tools: [],
        messages: [{ role: 'user', content: 'x'.repeat(350000) }],
      },
      { signal: new AbortController().signal },
    )) {
    }
  } catch (error) {
    failure = error;
  }
  expect(encodings).toEqual(['zstd', null]);
  expect(failure).toMatchObject({ code: 'model_request_format_rejected' });
  expect(JSON.stringify(failure)).not.toContain('private');
});
