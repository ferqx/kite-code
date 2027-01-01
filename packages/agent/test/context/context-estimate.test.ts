import { expect, test } from 'bun:test';
import { skillCatalogueSourceIds } from '../../src/context';
import {
  countTokenChunk as countTokens,
  createContextObservationCounter,
  estimateContextBreakdown,
  estimateModelContext,
  projectModelContext,
} from '../../src/context-estimate';
import type { ToolDefinition } from '../../src/extensions';
import { createModelToolSurface } from '../../src/model-tools';

test('summary estimates preserve the local total and classify only recorded sources and tools', () => {
  const messages = [
    { role: 'system' as const, sourceIds: ['agent:contract'], content: 'System' },
    {
      role: 'system' as const,
      sourceIds: [skillCatalogueSourceIds.builtin],
      content: 'Built-in skills',
    },
    {
      role: 'user' as const,
      sourceIds: [skillCatalogueSourceIds.external],
      content: 'External skills',
    },
    { role: 'user' as const, sourceIds: ['global:CLAUDE.md'], content: 'Personal' },
    { role: 'user' as const, sourceIds: ['project:ws:docs/AGENTS.md'], content: 'Instructions' },
    { role: 'user' as const, sourceIds: ['runtime:state'], content: 'Runtime state' },
    { role: 'user' as const, sourceIds: ['planning:current'], content: 'Current plan' },
    { role: 'user' as const, sourceIds: ['project:ws:unrecorded'], content: 'Conversation' },
  ];
  const tools = ['lookup', 'read_file'].map((id) => ({
    id,
    definitionVersion: '1',
    inputSchema: {},
  }));
  const request = { messages, tools };
  const sourceIds = new Set(messages.slice(0, -1).flatMap((message) => message.sourceIds));
  const extensions = [
    { id: 'mcp.server.lookup', definitionVersion: '1', extensionId: 'builtin.mcp.remote.server' },
    { id: 'files.read', definitionVersion: '1', extensionId: 'builtin.files' },
  ];
  const summary = estimateContextBreakdown(request, sourceIds, extensions, 'ws', true);
  const countChunk = createContextObservationCounter();
  estimateModelContext(request, undefined, undefined, countChunk);
  expect(estimateContextBreakdown(request, sourceIds, extensions, 'ws', true, countChunk)).toEqual(
    summary,
  );
  expect(summary.mcpToolCount).toBe(1);
  expect(summary.mcpToolNames).toEqual(['lookup']);
  expect(summary.projectFileCount).toBe(2);
  expect(summary.projectFileNames).toEqual(['~/.kite-code/CLAUDE.md', 'docs/AGENTS.md']);
  expect(summary.messages).toBe(countTokens('Conversation') + 4);
  expect(summary.skills).toBe(countTokens('Built-in skills') + countTokens('External skills') + 8);
  expect(summary.systemPrompt).toBe(
    countTokens('System') + countTokens('Runtime state') + countTokens('Current plan') + 12,
  );
  expect(summary.other).toBe(0);
  expect(summary.projectFiles).toBe(countTokens('Personal') + countTokens('Instructions') + 8);
  for (const [index, group] of (['mcpTools', 'systemTools'] as const).entries())
    expect(summary[group]).toBe(
      estimateModelContext({ messages: [], tools: [tools[index]!] }).estimate.totalInputTokens,
    );
  const uncertain = estimateContextBreakdown(
    { messages, tools: [tools[0]!] },
    sourceIds,
    extensions,
    'ws',
    true,
  );
  expect(uncertain.mcpToolCount).toBe(0);
  expect(uncertain.systemTools).toBe(summary.mcpTools);
  expect(uncertain.other).toBe(0);
  const sum =
    summary.mcpTools +
    summary.systemTools +
    summary.systemPrompt +
    summary.skills +
    summary.messages +
    summary.projectFiles +
    summary.other;
  const modelRequest = { ...request, modelId: 'fixture' };
  expect(sum).toBe(projectModelContext(modelRequest).totalInputTokens);
  expect(
    projectModelContext(modelRequest, {
      executionId: 'original',
      request: modelRequest,
      inputTokens: sum + 17,
    }),
  ).toMatchObject({ source: 'reported_baseline', totalInputTokens: sum + 17 });
});

test('hidden definitions do not hide the classification or public name of a visible tool', () => {
  const bindings = [
    { id: 'internal.hidden', definitionVersion: '1', extensionId: 'builtin.internal' },
    {
      id: 'mcp.notes.digest',
      definitionVersion: 'remote-version',
      extensionId: 'builtin.mcp.remote.notes',
    },
    { id: 'files.read', definitionVersion: '1', extensionId: 'builtin.files' },
  ];
  const remoteName = 'mcp_notes_lookup_1234abcd';
  const models: NonNullable<ToolDefinition['model']>[] = [
    { name: 'internal_hidden', hidden: true },
    { name: remoteName },
    { name: 'read_file' },
  ];
  const tools = bindings.map(({ id, definitionVersion }) => ({
    id,
    definitionVersion,
    description: id,
    inputSchema: { type: 'object' as const },
  }));
  const definitions = new Map(
    tools.map((tool, index) => [
      tool.id,
      {
        ...tool,
        version: tool.definitionVersion,
        model: models[index]!,
        execute: async () => ({ outcome: 'succeeded' as const, content: '' }),
      },
    ]),
  );
  const { request } = createModelToolSurface(
    { requestId: 'input', modelId: 'fixture', messages: [], tools },
    definitions,
  );
  expect(request.tools.map(({ id }) => id)).toEqual([remoteName, 'read_file']);
  const summary = estimateContextBreakdown(request, new Set(), bindings, 'ws', true);
  expect(summary.mcpToolNames).toEqual([remoteName]);
  expect(summary.mcpToolCount).toBe(1);
  expect(summary.mcpTools).toBe(
    estimateModelContext({ messages: [], tools: [request.tools[0]!] }).estimate.totalInputTokens,
  );
  expect(summary.systemTools).toBe(
    estimateModelContext({ messages: [], tools: [request.tools[1]!] }).estimate.totalInputTokens,
  );
  expect(summary.other).toBe(0);
  const unbound = { messages: [], tools: [tools[2]!] };
  expect(estimateContextBreakdown(unbound, new Set(), [bindings[0]!], 'ws')).toMatchObject({
    mcpTools: 0,
    systemTools: estimateModelContext(unbound).estimate.totalInputTokens,
    other: 0,
  });
});

test('request estimate counts exact Unicode content, Tool calls and schemas with original framing', () => {
  const messages = [
    { role: 'system' as const, content: '系统🙂 exact' },
    {
      role: 'assistant' as const,
      content: '回答',
      toolCalls: [{ id: 'call', name: 'files.read', arguments: '{"path":"中文.ts"}' }],
    },
    { role: 'tool' as const, content: '完整输出', toolCallId: 'call' },
  ];
  const tools = [
    {
      id: 'files.read',
      definitionVersion: '1',
      description: '只读文件',
      inputSchema: { type: 'object' },
    },
  ];
  const result = estimateModelContext(
    { messages, tools },
    { contextWindowTokens: 10000, maxOutputTokens: 2000 },
  );
  const system = countTokens(messages[0]!.content);
  const transcript =
    countTokens(messages[1]!.content) +
    countTokens(JSON.stringify(messages[1]!.toolCalls)) +
    countTokens(messages[2]!.content) +
    countTokens('call');
  const schema = countTokens(
    JSON.stringify({
      name: tools[0]!.id,
      description: tools[0]!.description,
      inputSchema: tools[0]!.inputSchema,
    }),
  );
  expect(result.estimate).toEqual({
    systemTokens: system,
    transcriptTokens: transcript,
    toolSchemaTokens: schema,
    framingTokens: 20,
    totalInputTokens: system + transcript + schema + 20,
  });
  expect(result.usableInputTokens).toBe(6976);
  expect(result.utilization).toBe(result.estimate.totalInputTokens / 6976);
  expect(estimateModelContext({ messages, tools }, { contextWindowTokens: 10000 })).toMatchObject({
    estimate: result.estimate,
    providerSafetyMarginTokens: 0,
  });
  expect(
    estimateModelContext({ messages, tools }, { contextWindowTokens: 10000 }).utilization,
  ).toBeUndefined();
  expect(estimateModelContext({ messages, tools }, {}, 400).contextWindowTokens).toBeUndefined();
  expect(
    estimateModelContext(
      { messages, tools },
      { contextWindowTokens: 10000, maxOutputTokens: 2000 },
      1000,
    ).usableInputTokens,
  ).toBe(7976);
});

test('giant uninterrupted Unicode input counts its complete original body and tail', () => {
  const repeated = 3 * 1024 * 1024;
  const tail = 'ORIGINAL_SOURCE_NINE_MIB_TAIL';
  const result = estimateModelContext({
    messages: [{ role: 'tool', content: `${'中'.repeat(repeated)}${tail}` }],
    tools: [],
  });
  expect(result.estimate.transcriptTokens).toBe(
    (repeated / 1024) * Math.round(1024 * 0.71) + countTokens(tail),
  );
  expect(result.estimate.totalInputTokens).toBe(
    (repeated / 1024) * Math.round(1024 * 0.71) + countTokens(tail) + 4,
  );
});

test('long display chunks preserve original Unicode scalar boundaries', () => {
  const prefix = '中'.repeat(1023);
  const content = `${prefix}🙂${'中'.repeat(1022)}🙂tail`;
  const result = estimateModelContext({
    messages: [{ role: 'user', content }],
    tools: [],
  });
  expect(result.estimate.transcriptTokens).toBe(
    countTokens(prefix) + countTokens(`🙂${'中'.repeat(1022)}`) + countTokens('🙂tail'),
  );
});
