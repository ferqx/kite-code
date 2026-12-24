import { expect, test } from 'bun:test';
import type { ModelRequest } from '../src';
import { createCompatibleModelBinding, createSdkModelAdapter } from '../src/sdk';

test('Responses can preserve identical tool definitions with all calls disabled for a summary', async () => {
  const bodies: { tools: unknown[]; tool_choice?: string; input: unknown[] }[] = [];
  const binding = (baseURL: string) =>
    createCompatibleModelBinding({
      baseURL,
      apiKey: 'fixture',
      name: 'openai',
      protocol: 'responses',
      modelId: 'gpt-6-luna',
      fetch: Object.assign(
        async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          bodies.push(JSON.parse(String(init?.body)));
          return new Response(
            'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
        { preconnect: fetch.preconnect },
      ),
    });
  const model = createSdkModelAdapter({
    models: new Map([
      ['official', binding('https://api.openai.com/v1')],
      ['other', binding('https://fixture.invalid/v1')],
    ]),
  });
  expect(model.supportsDisabledTools?.('official')).toBe(true);
  expect(model.supportsDisabledTools?.('other')).toBe(false);
  const request: ModelRequest = {
    requestId: 'test',
    modelId: 'official',
    tools: [
      {
        id: 'read_file',
        definitionVersion: '5',
        description: 'Read a file',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ],
    messages: [{ role: 'user', content: 'task' }],
  };
  const send = async (input: ModelRequest, disabled: boolean) => {
    for await (const _ of model.stream(input, {
      signal: new AbortController().signal,
      ...(disabled ? { toolChoice: 'none' as const } : {}),
    })) {
    }
  };
  await send(request, false);
  await send(
    { ...request, messages: [...request.messages, { role: 'user', content: 'summarize' }] },
    true,
  );
  expect(bodies[0]!.tools).toHaveLength(1);
  expect(bodies[1]!.tools).toEqual(bodies[0]!.tools);
  expect(bodies[1]!.input.slice(0, 1)).toEqual(bodies[0]!.input);
  expect(bodies[0]!.tool_choice).not.toBe('none');
  expect(bodies[1]!.tool_choice).toBe('none');
  await expect(send({ ...request, modelId: 'other' }, true)).rejects.toThrow(
    'disabled_tools_unavailable',
  );
  await expect(
    send({ ...request, nativeWebSearch: { dialect: 'openai-web-search' } }, true),
  ).rejects.toThrow('disabled_tools_unavailable');
  expect(bodies).toHaveLength(2);
});
