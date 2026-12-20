import { expect, test } from 'bun:test';
import { type CapabilityDescription, createUntrustedMcpTool } from '../../../src/permissions';
import { mcpQueryOffer, mcpSessionOffer } from '../../../src/permissions/mcp-session';
import type { Json } from '../../../src/storage';

const tool = (name = 'lookup', destructiveHint = false): CapabilityDescription => ({
  kind: 'tool',
  definitionId: 'mcp.fixture.' + 'a'.repeat(32),
  definitionVersion: 'b'.repeat(64),
  revision: 'fixture',
  effects: ['unknown'],
  safeRead: false,
  hardAllowed: true,
  mcpRegistration: 'c'.repeat(64),
  untrustedMcpTool: createUntrustedMcpTool({
    name,
    annotations: { destructiveHint, readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        projectId: { type: 'string' },
        page: { type: 'integer' },
      },
    },
  }),
});
test('MCP grants pin the registration, definition and operation without storing private arguments', () => {
  const input = { projectId: 'private-project', operation: 'find', query: 'private-query' };
  const grant = mcpSessionOffer(tool(), input)!;
  expect(grant.bindings).toHaveLength(1);
  expect(JSON.stringify(grant)).not.toContain('private-');
  expect(mcpSessionOffer(tool(), { ...input, query: 'other' })).toEqual(grant);
  for (const change of [
    { definitionId: 'mcp.other.' + 'a'.repeat(32) },
    { definitionId: 'mcp.fixture.' + 'd'.repeat(32) },
    { definitionVersion: 'e'.repeat(64) },
    { mcpRegistration: 'f'.repeat(64) },
  ])
    expect(mcpSessionOffer({ ...tool(), ...change }, input)?.scopeDigest).not.toBe(
      grant.scopeDigest,
    );
  const changes: Record<string, Json>[] = [
    { operation: 'update' },
    { projectId: 'other' },
    { args: { action: 'edit' } },
  ];
  for (const change of changes)
    expect(mcpSessionOffer(tool(), { ...input, ...change })?.scopeDigest).not.toBe(
      grant.scopeDigest,
    );
});
test('missing registrations, destructive operations and arbitrary execution never offer a session grant', () => {
  for (const entry of [
    tool('deleteItem'),
    tool('send_message'),
    tool('read', true),
    { ...tool(), hardAllowed: false },
    { ...tool(), mcpRegistration: undefined },
    { ...tool(), untrustedMcpTool: undefined },
  ])
    expect(mcpSessionOffer(entry, {})).toBeUndefined();
  const inputs: Json[] = [
    { action: 'delete' },
    { nested: [{ operation: 'publish' }] },
    { command: 'anything' },
    { recipient: 'someone' },
  ];
  for (const input of inputs) expect(mcpSessionOffer(tool(), input)).toBeUndefined();
});

test('Auto MCP queries pin target and reject ambiguous or sensitive calls', () => {
  const input = { query: 'alpha', page: 1, projectId: 'p1' };
  const grant = mcpQueryOffer(tool(), input);
  expect(grant).toBeDefined();
  expect(mcpQueryOffer(tool(), { ...input, query: 'beta', page: 2 })).toEqual(grant);
  expect(mcpQueryOffer(tool(), { ...input, projectId: 'p2' })).not.toEqual(grant);
  for (const name of [
    'update_records',
    'delete_records',
    'getTokens',
    'search_patients',
    'list_salaries',
    'search_secrets',
    'execute',
    'lookup_and_send',
    'unknown',
  ])
    expect(mcpQueryOffer(tool(name), input)).toBeUndefined();
  for (const args of [
    { action: 'read' },
    ...[
      '全员工资明细',
      '员工病历',
      '客户手机号',
      'bank account numbers',
      'salary',
      'ＰＡＳＳＷＯＲＤ',
      'customer emails',
      '12345678901',
      'password',
    ].map((query) => ({ query })),
    { query: 'https://example.org' },
    { page: 999 },
    { sql: 'select' },
  ] as Json[])
    expect(mcpQueryOffer(tool(), args)).toBeUndefined();
});
