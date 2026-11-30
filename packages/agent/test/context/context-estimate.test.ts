import { expect, test } from 'bun:test';
import { countTokens } from 'gpt-tokenizer/encoding/cl100k_base';
import { skillCatalogueSourceIds } from '../../src/context';
import {
  createContextObservationCounter,
  estimateContextBreakdown,
  estimateModelContext,
} from '../../src/context-estimate';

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
    { role: 'user' as const, sourceIds: ['project:ws:docs/AGENTS.md'], content: 'Instructions' },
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
  expect(summary.projectFileCount).toBe(1);
  expect(summary.projectFileNames).toEqual(['docs/AGENTS.md']);
  expect(summary.messages).toBe(countTokens('Conversation') + 4);
  expect(summary.skills).toBe(countTokens('Built-in skills') + countTokens('External skills') + 8);
  expect(summary.systemPrompt).toBe(countTokens('System') + 4);
  const uncertain = estimateContextBreakdown(
    { messages, tools: [tools[0]!] },
    sourceIds,
    extensions,
    'ws',
    true,
  );
  expect(uncertain.mcpToolCount).toBe(0);
  expect(uncertain.other).toBeGreaterThan(0);
  expect(
    summary.mcpTools +
      summary.systemTools +
      summary.systemPrompt +
      summary.skills +
      summary.messages +
      summary.projectFiles +
      summary.other,
  ).toBe(estimateModelContext(request).estimate.totalInputTokens);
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
  expect(result.estimate.transcriptTokens).toBe(repeated + countTokens(tail));
  expect(result.estimate.totalInputTokens).toBe(repeated + countTokens(tail) + 4);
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
