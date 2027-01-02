import { expect, test } from 'bun:test';
import {
  actionRisk,
  type CapabilityDescription,
  createPermissionPolicy,
  createUntrustedMcpTool,
} from '../../../src/permissions';
import { intersectPermissionPolicies } from '../../../src/permissions/inheritance';
import { mcpQueryEvidence } from '../../../src/permissions/mcp-evidence';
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

test('Auto policy trust binds one MCP decision and cannot override another policy', async () => {
  const registered = tool();
  const risk = actionRisk('mcp', 'lookup', {}, ['scope_change']);
  const request = {
    ...registered,
    sessionId: 's',
    runId: 'r',
    executionId: 'e',
    signal: new AbortController().signal,
    input: { query: 'alpha' },
  };
  const policy = (changes: Partial<CapabilityDescription> = {}, workspaceTrust = true) =>
    createPermissionPolicy({
      readPolicy: () => ({
        mode: 'auto',
        revision: 'policy',
        workspaceTrust,
        allowed: [registered],
      }),
      describeCapability: () => ({
        ...registered,
        actionRisk: risk,
        mcpEffectProof: risk.effect,
        policyTrust: 'mcp_user_authorization',
        ...changes,
      }),
    });
  const trusted = policy();
  const approved = await trusted.authorize(request);
  expect(approved.allowed).toBeTrue();
  expect(approved.snapshot?.data).toMatchObject({
    policyTrust: 'mcp_user_authorization',
    policyTrustFingerprint: risk.fingerprint,
    capability: { mcpEffectProof: risk.effect },
  });
  expect(approved.snapshot?.data).not.toHaveProperty('mcpQueryReview');
  expect(approved.snapshot?.data).not.toHaveProperty('capability.actionRiskFingerprint');
  const previous = await policy({ mcpGrantRegistration: 'e'.repeat(64) }).authorize(request);
  const renewed = await policy({ mcpGrantRegistration: 'f'.repeat(64) }).authorize(request);
  expect(renewed.revision).not.toBe(previous.revision);
  const revoked = policy({ policyTrust: undefined });
  expect((await revoked.authorize(request)).revision).not.toBe(approved.revision);
  for (const other of [
    revoked,
    policy({ autoReview: 'check' }),
    policy({ mcpEffectProof: 'd'.repeat(64) }),
  ]) {
    for (const pair of [
      [trusted, other],
      [other, trusted],
    ] as const) {
      const decision = await intersectPermissionPolicies(pair[0], pair[1]).authorize(request);
      expect(decision.allowed).toBeFalse();
      expect(decision.actionRisk).toEqual(risk);
    }
  }
  for (const blocked of [
    policy({}, false),
    policy({ hardAllowed: false }),
    policy({ requiresApproval: true }),
  ]) {
    const decision = await blocked.authorize(request);
    expect(decision.allowed).toBeFalse();
    expect(decision.snapshot?.data).not.toHaveProperty('policyTrust');
    expect(
      (await intersectPermissionPolicies(trusted, blocked).authorize(request)).allowed,
    ).toBeFalse();
  }
});

test('Auto retains MCP review even for low-risk queries with matching effect proof', async () => {
  const registered = tool();
  const input = { query: 'alpha' };
  const risk = (options?: Parameters<typeof actionRisk>[4]) =>
    actionRisk('mcp', 'lookup', {}, ['scope_change'], options);
  const proof = risk().effect;
  for (const assessment of [
    { actionRisk: risk(), mcpEffectProof: proof },
    { actionRisk: risk({ floor: 'high' }), mcpEffectProof: proof },
    { actionRisk: risk({ explicit: true }), mcpEffectProof: proof },
    { actionRisk: risk() },
    { actionRisk: risk(), mcpEffectProof: 'd'.repeat(64) },
  ]) {
    const decision = await createPermissionPolicy({
      readPolicy: () => ({
        mode: 'auto',
        revision: 'policy',
        workspaceTrust: true,
        allowed: [registered],
      }),
      describeCapability: () => ({ ...registered, ...assessment }),
    }).authorize({
      ...registered,
      sessionId: 's',
      runId: 'r',
      executionId: 'e',
      signal: new AbortController().signal,
      input,
    });
    expect(decision.allowed).toBeFalse();
    expect(decision.actionRisk).toEqual(assessment.actionRisk);
  }
});

test('MCP grants pin the registration, definition and operation without storing private arguments', () => {
  const input = { projectId: 'private-project', query: 'alpha' };
  // Generic operations and private search terms cannot acquire a reusable permission.
  expect(
    mcpSessionOffer(tool(), { ...input, operation: 'find', query: 'private-query' }),
  ).toBeUndefined();
  expect(mcpSessionOffer(tool(), { ...input, operation: 'find' })).toBeUndefined();
  expect(mcpSessionOffer(tool(), { ...input, query: 'private-query' })).toBeUndefined();
  expect(mcpSessionOffer(tool(), { ...input, pageSize: 5 })).toBeUndefined();
  const grant = mcpSessionOffer(tool(), input)!;
  expect(grant.bindings).toHaveLength(1);
  expect(JSON.stringify(grant)).not.toContain('private-');
  expect(JSON.stringify(grant)).not.toContain('alpha');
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
test('bounded manual grants survive verified reconnects while dispatch and Auto retain live registration', async () => {
  const input = { projectId: 'one', query: 'alpha' };
  const identity = {
    kind: 'tool' as const,
    definitionId: tool().definitionId,
    definitionVersion: tool().definitionVersion,
  };
  const first = { ...tool(), mcpGrantRegistration: '1'.repeat(64) };
  const next = { ...first, mcpRegistration: '2'.repeat(64) };
  const decide = (description: CapabilityDescription) =>
    createPermissionPolicy({
      readPolicy: () => ({
        mode: 'accept_edits',
        revision: 'policy',
        workspaceTrust: true,
        allowed: [identity],
      }),
      describeCapability: () => description,
    }).authorize({
      ...identity,
      sessionId: 's',
      runId: 'r',
      executionId: 'e',
      signal: new AbortController().signal,
      input,
    });
  const initial = await decide(first);
  const reconnected = await decide(next);
  expect(initial.grantOffers).toHaveLength(1);
  expect(reconnected.grantOffers).toEqual(initial.grantOffers);
  expect(reconnected.revision).not.toBe(initial.revision);
  expect(mcpQueryOffer(first, input)).not.toEqual(mcpQueryOffer(next, input));
  const grant = mcpSessionOffer(first, input)!;
  expect(mcpSessionOffer(next, { ...input, query: 'beta' })).toEqual(grant);
  expect(mcpSessionOffer(next, { ...input, projectId: 'two' })).not.toEqual(grant);
  for (const changed of [
    { mcpGrantRegistration: '3'.repeat(64) },
    { mcpGrantRegistration: undefined },
    { definitionVersion: '4'.repeat(64) },
  ])
    expect(mcpSessionOffer({ ...next, ...changed }, input)).not.toEqual(grant);
  expect(mcpSessionOffer({ ...next, mcpRegistration: undefined }, input)).toBeUndefined();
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

// Exercise the persisted AND path with independent registration proofs. Each
// counterexample starts with an intact scope digest for the actual local offer.
const queryFingerprint = '2'.repeat(64);
function policyLeaf(scope: 'parent' | 'child', change = '') {
  const mcpRegistration = (scope === 'parent' ? '3' : '4').repeat(64);
  const mcpReadScope = (change === 'recipient' ? '5' : '6').repeat(64);
  const local = {
    ...tool(),
    mcpRegistration,
    ...(change === 'missing proof' ? {} : { mcpReadScope }),
  };
  const candidate = mcpQueryOffer(local, {
    query: 'alpha',
    projectId: change === 'resource' ? 'other' : 'one',
  })!;
  const mcpQueryReview = {
    ...candidate,
    policyBindings: [
      {
        capability: candidate.bindings[0]!,
        reuseRevision: '7'.repeat(64),
        ...(change === 'independent checker' ? {} : { satisfiesCheck: true }),
        requireApproval: change === 'manual ceiling',
      },
    ],
  };
  return {
    scope,
    revision: 'permission',
    allowed: false,
    snapshot: {
      namespace: change === 'custom policy' ? 'custom' : 'builtin.permissions',
      version: '1',
      data: {
        mode: change === 'mode' ? 'full' : 'auto',
        workspaceTrust: change !== 'trust',
        capability: {
          definitionId: change === 'different tool' ? 'mcp.another' : local.definitionId,
          definitionVersion: change === 'version' ? 'other' : local.definitionVersion,
          hardAllowed: change !== 'role denial',
          actionDomain: change === 'different domain' ? 'browser' : 'mcp',
          actionRiskFingerprint: change === 'different action' ? '8'.repeat(64) : queryFingerprint,
          mcpReadScope: change === 'stale host proof' ? '9'.repeat(64) : mcpReadScope,
          mcpRegistration: change === 'stale registration' ? '0'.repeat(64) : mcpRegistration,
        },
        mcpQueryReview: change === 'no offer' ? null : (mcpQueryReview as unknown as Json),
      },
    },
  };
}
function intersectionEvidence(change?: string) {
  return mcpQueryEvidence(
    {
      namespace: 'agent.permission-intersection',
      version: '1',
      data: {
        policies: [policyLeaf('parent'), policyLeaf('child', change)],
      },
    },
    queryFingerprint,
  );
}
test('MCP review evidence keeps both local registrations with one verified common scope', () => {
  const evidence = intersectionEvidence();
  expect(evidence?.common).toMatchObject({ registration: null, mcpReadProof: '6'.repeat(64) });
  expect(evidence?.local).toHaveLength(2);
});
for (const change of [
  'recipient',
  'resource',
  'missing proof',
  'stale host proof',
  'stale registration',
  'different tool',
  'version',
  'different action',
  'different domain',
  'role denial',
  'manual ceiling',
  'independent checker',
  'mode',
  'trust',
  'custom policy',
  'no offer',
])
  test('MCP review evidence refuses a nonqualifying policy contribution: ' + change, () => {
    expect(intersectionEvidence(change)).toBeUndefined();
  });
