import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTaskExtension } from '@kite-ai/agent/task';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import type { CompressionInput } from '../../../src/context';
import { projectModelContext } from '../../../src/context-estimate';
import type { AuthorizationRequest, Json, ToolDefinition } from '../../../src/extensions';
import {
  createModelToolSurface,
  modelToolArgumentError,
  modelToolCall,
} from '../../../src/model-tools';
import { openSqliteStore } from '../../../src/sqlite';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  // Leave enough reported tokens for a nonzero tool share after proportional rounding.
  usage: { inputTokens: 1024, outputTokens: 1 },
};
function request(tools: readonly ToolDefinition[]): ModelRequest {
  return {
    modelId: 'fixture',
    requestId: 'request',
    messages: [],
    tools: tools.map((tool) => ({
      id: tool.id,
      definitionVersion: tool.version,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  };
}
const execute: ToolDefinition['execute'] = async () => ({ outcome: 'succeeded', content: 'done' });

test('model-only input schema rejects internal identities while the canonical Tool contract retains them', () => {
  const internal = {
    type: 'object',
    properties: { key: { type: 'string' } },
    required: ['key'],
    additionalProperties: false,
  };
  const publicInput = {
    type: 'object',
    properties: { pageRef: { type: 'string' } },
    required: ['pageRef'],
    additionalProperties: false,
  };
  const tool: ToolDefinition = {
    id: 'fixture.reference',
    version: '1',
    description: 'Exact reference',
    model: { name: 'use_reference', snakeCase: true, inputSchema: publicInput },
    inputSchema: { anyOf: [internal, publicInput] },
    execute,
  };
  const original = structuredClone(tool.inputSchema);
  const surface = createModelToolSurface(request([tool]), new Map([[tool.id, tool]]));
  expect(surface.tools[0]!.inputSchema).toMatchObject({
    properties: { page_ref: { type: 'string' } },
    required: ['page_ref'],
  });
  expect(
    surface.decode({ id: 'internal', name: 'use_reference', arguments: '{"key":"hidden"}' }).model
      ?.error,
  ).toBe('invalid_tool_arguments');
  const decoded = surface.decode({
    id: 'public',
    name: 'use_reference',
    arguments: '{"page_ref":"exact"}',
  });
  expect(decoded.model?.error).toBeUndefined();
  expect(JSON.parse(decoded.arguments)).toEqual({ pageRef: 'exact' });
  expect(tool.inputSchema).toEqual(original);
});

test('invalid arguments identify public schema constraints without echoing input keys or values', () => {
  const tool: ToolDefinition = {
    id: 'fixture.identity',
    version: '1',
    description: 'Validate exact identities',
    model: { name: 'verify_identity', snakeCase: true },
    inputSchema: {
      type: 'object',
      properties: { expectedVersion: { type: 'integer' } },
      required: ['expectedVersion'],
      additionalProperties: false,
    },
    execute,
  };
  const surface = createModelToolSurface(request([tool]), new Map([[tool.id, tool]]));
  for (const [input, constraint] of [
    [{}, "must have required property 'expected_version'"],
    [{ expected_version: 'PRIVATE_ARGUMENT_VALUE' }, 'must be integer'],
    [
      { expected_version: 1, PRIVATE_ARGUMENT_KEY: 'PRIVATE_ARGUMENT_VALUE' },
      'must NOT have additional properties. Allowed fields at this location: expected_version.',
    ],
  ] as const) {
    const call = surface.decode({
      id: 'invalid',
      name: 'verify_identity',
      arguments: JSON.stringify(input),
    });
    const original = structuredClone(call);
    expect(call.model?.error).toBe('invalid_tool_arguments');
    const error = modelToolArgumentError(tool, call)!;
    expect(error).toContain(constraint);
    expect(error).not.toContain('expectedVersion');
    expect(error).not.toContain('PRIVATE_ARGUMENT');
    expect(call).toEqual(original);
  }
  expect(
    modelToolArgumentError(
      tool,
      surface.decode({ id: 'valid', name: 'verify_identity', arguments: '{"expected_version":1}' }),
    ),
  ).toBeUndefined();
  expect(
    modelToolArgumentError(tool, { id: 'malformed', name: tool.id, arguments: '{' }),
  ).toBeUndefined();
});

test('spawn wrapper hint stays scoped to the builtin and an otherwise valid assignment', () => {
  const extension = createTaskExtension({
    roles: [{ id: 'explore', configurationId: 'explore', description: 'Read-only review' }],
    presets: ['explore'],
  });
  const spawn = extension.tools!.find(({ id }) => id === 'task.spawn')!;
  const wrapped = {
    task_name: 'Review refunds',
    agent_type: 'explore',
    parameters: { task_name: 'Review refunds', agent_type: 'explore', message: 'Read receipts.' },
  };
  const missingMessage = "#/required: must have required property 'message'";
  for (const [tool, owner, input] of [
    [spawn, 'fixture', wrapped],
    [{ ...spawn, version: '2' }, extension.id, wrapped],
    [spawn, extension.id, { ...wrapped, parameters: { message: 1 } }],
    [spawn, extension.id, { ...wrapped, task_name: 'Conflicting assignment' }],
    [
      spawn,
      extension.id,
      { ...wrapped, parameters: { ...wrapped.parameters, private_unexpected: true } },
    ],
    [spawn, extension.id, { ...wrapped, unexplained_outer_field: true }],
  ] as const) {
    const surface = createModelToolSurface(request([tool]), new Map([[tool.id, tool]]));
    const call = surface.decode({
      id: 'invalid-spawn',
      name: 'spawn_agent',
      arguments: JSON.stringify(input),
    });
    expect(call.model?.error).toBe('invalid_tool_arguments');
    expect(modelToolArgumentError(tool, call, owner)).toBe(missingMessage);
  }
});

test('projected schema and arguments preserve opaque JSON, array fields and conditional requirements', () => {
  const tool: ToolDefinition = {
    id: 'fixture.edit',
    version: '1',
    description: 'Edit exact input',
    model: { name: 'edit_file', snakeCase: true, parameterNames: { oldText: 'old_text' } },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        oldText: { type: 'string' },
        newText: { type: 'string' },
        input: {},
        checks: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['expectedHash'],
            properties: { expectedHash: { type: 'string' }, input: {} },
          },
        },
      },
      allOf: [
        {
          oneOf: [
            { required: ['oldText'], not: { required: ['newText'] } },
            { required: ['newText'] },
          ],
        },
      ],
    },
    execute,
  };
  const surface = createModelToolSurface(request([tool]), new Map([[tool.id, tool]]));
  const args = {
    old_text: 'literal expectedHash camelCase',
    input: { CamelKey: 1 },
    checks: [{ expected_hash: 'abc', input: { KeepThis: true } }],
  };
  const call = surface.decode({ id: 'call', name: 'edit_file', arguments: JSON.stringify(args) });
  expect(JSON.parse(call.arguments)).toEqual({
    oldText: args.old_text,
    input: args.input,
    checks: [{ expectedHash: 'abc', input: { KeepThis: true } }],
  });
  expect(JSON.parse(modelToolCall(call).arguments)).toEqual(args);
  expect(surface.tools[0]!.inputSchema.allOf).toEqual([
    {
      oneOf: [
        { required: ['old_text'], not: { required: ['new_text'] } },
        { required: ['new_text'] },
      ],
    },
  ]);
  expect(
    surface.decode({
      id: 'bad',
      name: 'edit_file',
      arguments: JSON.stringify({ oldText: 'old alias' }),
    }).model?.error,
  ).toBe('invalid_tool_arguments');
  expect(surface.decode({ id: 'malformed', name: 'edit_file', arguments: '{' }).arguments).toBe(
    '{',
  );
});

test('public name and parameter collisions fail before Model I/O', () => {
  const first: ToolDefinition = {
    id: 'one',
    version: '1',
    description: 'one',
    inputSchema: { type: 'object' },
    model: { name: 'same' },
    execute,
  };
  const second = { ...first, id: 'two' };
  expect(() =>
    createModelToolSurface(
      request([first, second]),
      new Map([
        [first.id, first],
        [second.id, second],
      ]),
    ),
  ).toThrow('model_tool_name_collision');
  const fields = {
    ...first,
    model: { name: 'fields', snakeCase: true },
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string' }, run_id: { type: 'string' } },
    },
  };
  expect(() => createModelToolSurface(request([fields]), new Map([[fields.id, fields]]))).toThrow(
    'model_tool_parameter_collision',
  );
});

test('Agent tools expose exactly the current six definitions and reject retired names and arguments', () => {
  const extension = createTaskExtension({
    roles: [{ id: 'worker', configurationId: 'worker', description: 'Bounded work' }],
  });
  const tools = extension.tools!;
  expect(tools.map((tool) => tool.id).sort()).toEqual([
    'task.events',
    'task.follow_up',
    'task.interrupt',
    'task.list',
    'task.message',
    'task.spawn',
  ]);
  expect(extension.conditions).toBeUndefined();
  expect(extension.records).toBeUndefined();
  const surface = createModelToolSurface(
    request(tools),
    new Map(tools.map((tool) => [tool.id, tool])),
  );
  for (const name of [
    'task',
    'task.execute',
    'task_read',
    'task_wait',
    'task_cancel',
    'send_message',
    'followup_task',
    'wait_agents',
    'wait_agent_events',
    'run_agent',
    'read_agent',
    'cancel_agent_task',
    'followup_agent',
    'wait_agent_event',
  ]) {
    expect(surface.decode({ id: 'retired', name, arguments: '{}' }).model?.error).toBe(
      'tool_not_available',
    );
  }
  const event = surface.tools.find((tool) => tool.id === 'wait_agent')!;
  expect(Object.keys(event.inputSchema.properties!)).toEqual(['dispatch_ids', 'timeout_ms']);
  expect(
    surface.decode({
      id: 'valid',
      name: 'wait_agent',
      arguments: '{"timeout_ms":0}',
    }).arguments,
  ).toBe('{"waitMs":0}');
  expect(
    surface.decode({
      id: 'selected',
      name: 'wait_agent',
      arguments: '{"dispatch_ids":["exact-dispatch"]}',
    }).arguments,
  ).toBe('{"dispatchIds":["exact-dispatch"]}');
  const send = (args: unknown) =>
    surface.decode({ id: 'mail', name: 'send_agent_message', arguments: JSON.stringify(args) });
  expect(send({ message: 'Update' }).arguments).toBe('{"content":"Update"}');
  expect(send({ target: 'parent', message: 'Update' }).arguments).toBe(
    '{"agentId":"parent","content":"Update"}',
  );
  for (const target of [null, '', 'a0', 'a1', 'sibling', 1])
    expect(send({ target, message: 'Update' }).model?.error).toBe('invalid_tool_arguments');
  for (const [name, args] of [
    ['spawn_agent', { prompt: 'work', key: 'old', role: 'worker', result_disposition: 'required' }],
    ['wait_agent', { task_ids: ['old'] }],
    ['wait_agent', { work_refs: ['old'], wait_ms: 0 }],
    ['wait_agent', { dispatch_ids: [] }],
    ['wait_agent', { dispatch_ids: ['exact-dispatch'], timeout_ms: 0 }],
    ['interrupt_agent', { task_id: 'old', target_run_id: 'old', command_id: 'old' }],
  ] as const) {
    expect(
      surface.decode({ id: 'retired-arguments', name, arguments: JSON.stringify(args) }).model
        ?.error,
    ).toBe('invalid_tool_arguments');
  }
});

test('real Runtime keeps internal dispatch authority and cold public snapshots while all adapters see the model surface', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-model-tools-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'surface' };
  const opaque = { CamelKey: 'full 😀'.repeat(11000) };
  const publicInput = { command_id: 'original', input: opaque };
  const model = createFixedModel([
    [
      { type: 'tool_call', id: 'valid', name: 'edit_file', arguments: JSON.stringify(publicInput) },
      {
        type: 'tool_call',
        id: 'old-fields',
        name: 'edit_file',
        arguments: '{"commandId":"old","input":{}}',
      },
      {
        type: 'tool_call',
        id: 'old-name',
        name: 'fixture.edit',
        arguments: '{"commandId":"old","input":{}}',
      },
      { type: 'tool_call', id: 'hidden', name: 'hidden_wait', arguments: '{}' },
      { type: 'tool_call', id: 'malformed', name: 'edit_file', arguments: '{' },
      { ...finish, reason: 'tool_calls' },
    ],
    [{ type: 'text_delta', text: 'done' }, finish],
  ]);
  const inputs: Json[] = [],
    authorizations: AuthorizationRequest[] = [];
  const compressionChecks: CompressionInput[] = [];
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  const definition: ToolDefinition = {
    id: 'fixture.edit',
    version: '1',
    description: 'Exact edit',
    model: { name: 'edit_file', snakeCase: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['commandId', 'input'],
      properties: { commandId: { type: 'string' }, input: {} },
    },
    async execute(input) {
      inputs.push(input);
      return { outcome: 'succeeded', content: 'once' };
    },
  };
  const runtime = createRuntime({
    store,
    artifacts,
    model,
    compressor: {
      id: 'surface-budget',
      version: '1',
      prepare: async () => null,
      async shouldCompress(input) {
        compressionChecks.push(input);
        return false;
      },
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          definition,
          { ...definition, id: 'fixture.hidden', model: { name: 'hidden_wait', hidden: true } },
        ],
      },
    ],
    permissions: {
      async authorize(value) {
        authorizations.push(value);
        return { allowed: true, revision: 'exact' };
      },
    },
  });
  let closed = false;
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let cold: ReturnType<typeof createRuntime> | undefined;
  try {
    const storeId = (await store.getMetadata()).storeId;
    await runtime.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'owned',
      rootUri: pathToFileURL(root).href,
    });
    const scope = { expectedStoreId: storeId, subjectId: 'owner', sessionId: 's' };
    await runtime.createSession({
      ...scope,
      commandId: 'create',
      workspaceId: 'w',
      title: 'surface',
    });
    await runtime.submitCommand({
      ...scope,
      commandId: 'work',
      request: { kind: 'run.start', content: 'edit exactly once' },
    });
    const command = await runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(command.status).toBe('applied');
    expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
      'completed',
    );
    expect(inputs).toEqual([{ commandId: 'original', input: opaque }]);
    const actualTools = model.requests[0]!.tools;
    expect(actualTools.map((tool) => tool.id)).toEqual(['edit_file']);
    expect(actualTools[0]!.inputSchema.properties).toHaveProperty('command_id');
    const history = model.requests[1]!.messages.flatMap((message) => message.toolCalls ?? []);
    const historicalCall = history.find((call) => call.id === 'valid')!;
    expect(historicalCall.name).toBe('edit_file');
    expect(JSON.parse(historicalCall.arguments)).toEqual(publicInput);
    expect(history.every((call) => !Object.hasOwn(call, 'model'))).toBe(true);
    expect(compressionChecks).toHaveLength(2);
    const budget = compressionChecks[1]!;
    expect(budget.tools).toEqual(model.requests[1]!.tools);
    expect(
      projectModelContext(
        { modelId: budget.modelId!, messages: budget.messages, tools: budget.tools! },
        budget.tokenBaseline,
      ),
    ).toMatchObject({ source: 'reported_baseline', measuredInputTokens: 1024 });
    expect(
      await runtime.readContextEstimate({ ...scope, executionId: model.requests[1]!.requestId }),
    ).toMatchObject({ source: 'reported_baseline', measuredInputTokens: 1024 });
    const detailedEstimate = await runtime.readContextEstimate({
      ...scope,
      executionId: model.requests[1]!.requestId,
      includeBreakdown: true,
    });
    expect(detailedEstimate.breakdown?.systemTools).toBeGreaterThan(0);
    expect(detailedEstimate.breakdown?.mcpToolCount).toBe(0);
    const executions = await store.listExecutions('s');
    const tool = executions.find((row) => row.kind === 'tool' && row.callId === 'valid')!;
    expect(tool.definitionId).toBe('fixture.edit');
    expect(tool.input).toEqual({ commandId: 'original', input: opaque });
    const toolAuthorizations = authorizations.filter((value) => value.kind === 'tool');
    expect(toolAuthorizations.length).toBeGreaterThan(0);
    for (const authorization of toolAuthorizations)
      expect(authorization).toMatchObject({
        definitionId: 'fixture.edit',
        input: { commandId: 'original', input: opaque },
      });
    const failed = executions.filter((row) => row.kind === 'tool' && row.status === 'failed');
    expect(failed).toHaveLength(4);
    const models = executions.filter((row) => row.kind === 'model');
    for (const row of models) {
      const saved = await runtime.readModelInput({ ...scope, executionId: row.id });
      expect(saved.request).toEqual(model.requests.find((value) => value.requestId === row.id)!);
      expect(saved.metadata.context?.transformationVersion).toBe('2');
      expect(saved.metadata.context).not.toHaveProperty('toolSurface');
    }
    await runtime.close();
    closed = true;
    reader = await openSqliteStore({ ...profile, mode: 'readonly' });
    cold = createRuntime({
      store: reader,
      artifacts: createArtifactStore({ profile, store: reader }),
      permissions: { authorize: async () => ({ allowed: false, revision: 'cold-read-only' }) },
    });
    for (const row of models)
      expect((await cold.readModelInput({ ...scope, executionId: row.id })).request).toEqual(
        model.requests.find((value) => value.requestId === row.id)!,
      );
    expect(inputs).toHaveLength(1);
  } finally {
    if (!closed) await runtime.close();
    await cold?.close();
    if (!cold) await reader?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
