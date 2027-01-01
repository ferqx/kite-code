import { expect, test } from 'bun:test';
import { type Interaction, readApprovalOptions, visibleApprovalCards } from '../src';

test('approval presentation preserves opaque frozen IDs and full details, rejecting malformed or ambiguous options', () => {
  const once = {
    optionId: 'only-this-id',
    kind: 'once',
    presentation: { label: '仅此次', details: [] },
  };
  const scope = {
    optionId: 'original-scope-id',
    kind: 'scope',
    presentation: {
      label: 'edit/write 同位置',
      details: ['/workspace/full/path.txt', '仅来源会话 · 非递归'],
    },
    scope: { path: '/workspace/full/path.txt' },
  };
  const request = { options: [scope, once] };
  const view = readApprovalOptions(request);
  expect(view.map((option) => option.optionId)).toEqual(['original-scope-id', 'only-this-id']);
  expect(view[0]?.presentation).toEqual(scope.presentation);
  expect(view[0]).not.toHaveProperty('scope');
  scope.presentation.details[0] = 'changed-after-read';
  expect(view[0]?.presentation.details[0]).toBe('/workspace/full/path.txt');
  for (const value of [
    {},
    { grants: ['approve_once', 'same_command'] },
    { options: [scope] },
    { options: [once, once] },
    { options: [once, { ...scope, optionId: once.optionId }] },
    { options: [once, { ...scope, presentation: { label: 'invalid', details: [1] } }] },
  ])
    expect(readApprovalOptions(value)).toEqual([]);
});

test('one pending decision per shared read without hiding distinct writes or once-only calls', () => {
  const card = (n: number, write = false): Interaction => {
    const binding = {
      kind: 'tool',
      definitionId: write ? 'files.write' : 'files.read',
      definitionVersion: write ? '3' : '5',
    };
    return {
      id: 'i' + n,
      originStoreId: 'store',
      presentationSessionId: 'root',
      sessionId: 'child' + n,
      definitionId: binding.definitionId,
      definitionVersion: binding.definitionVersion,
      kind: 'approval',
      state: 'pending',
      inputDigest: String(n).padStart(64, '0'),
      request: {
        options: [
          { kind: 'once', optionId: 'once', presentation: { label: 'Only now', details: [] } },
          {
            kind: 'scope',
            optionId: 'family-' + String(n).padStart(64, '0'),
            scopeDigest: 'a'.repeat(64),
            scope: { path: 'notes' },
            bindings: [binding],
            ruleId: write ? 'builtin.files.location' : 'builtin.files.read',
            contractId: write ? 'builtin.files.exact-location' : 'builtin.files.read-slot',
            presentation: { label: 'Future', details: ['directory'] },
          },
        ],
      },
    } as unknown as Interaction;
  };
  const readers = Array.from({ length: 10 }, (_, i) => card(i));
  const once = {
    ...card(20),
    request: {
      options: [{ kind: 'once', optionId: 'once', presentation: { label: 'Only', details: [] } }],
    },
  };
  expect(visibleApprovalCards(readers)).toEqual([readers[0]!]);
  expect(visibleApprovalCards(readers.slice(1))).toEqual([readers[1]!]);
  expect(visibleApprovalCards([...readers, card(11, true), card(12, true), once])).toHaveLength(4);
  expect(
    visibleApprovalCards([card(1), { ...card(2), presentationSessionId: 'other' }]),
  ).toHaveLength(2);
});

test('shared MCP reads group only by identical inputs and common host scope across registrations', () => {
  const make = (n: number, proof = 'b', input = 'c'): Interaction => {
    const tool = {
      kind: 'tool',
      definitionId: 'mcp.records.' + '1'.repeat(32),
      definitionVersion: 'a'.repeat(64),
    };
    return {
      ...tool,
      kind: 'approval',
      state: 'pending',
      id: 'i' + n,
      sessionId: 's' + n,
      presentationSessionId: 'root',
      originStoreId: 'store',
      inputDigest: input.repeat(64),
      request: {
        ...tool,
        policy: { mcpApprovalNames: { serverName: 'Records', toolName: 'lookup' } },
        options: [
          { kind: 'once', optionId: 'once', presentation: { label: 'Once', details: [] } },
          {
            kind: 'scope',
            optionId: 'family-' + n,
            ruleId: 'builtin.mcp.tool',
            contractId: 'builtin.mcp.session-tool',
            scopeDigest: String(n).repeat(64),
            bindings: [tool],
            scope: {
              registration: String(n).repeat(64),
              boundary: 'd'.repeat(64),
              mcpReadProof: proof.repeat(64),
            },
            presentation: { label: 'Allow', details: [] },
          },
        ],
      },
    } as unknown as Interaction;
  };
  const cards = [make(1), make(2), make(3, 'f'), make(4, 'b', 'e')];
  expect(visibleApprovalCards(cards).map((c) => c.id)).toEqual(['i1', 'i3', 'i4']);
});

function accessCard(
  n: number,
  target: string,
  definitionId = 'browser.open',
  inputTarget = target,
): Interaction {
  const site = definitionId.startsWith('browser.');
  const contractId = site ? 'builtin.browser.session' : 'builtin.gui.session';
  const scope = site
    ? { origin: target }
    : { tool: 'computer.execute', app: target, identity: 'a'.repeat(64) };
  const bindings = (site ? ['browser.open', 'browser.navigate'] : [definitionId]).map((id) => ({
    kind: id === 'shell.command' ? 'job' : 'tool',
    definitionId: id,
    definitionVersion: '1',
  }));
  return {
    id: 'i' + n,
    originStoreId: 'store',
    presentationSessionId: 'root',
    sessionId: n ? 'child' + n : 'root',
    definitionId,
    definitionVersion: '1',
    kind: 'approval',
    state: 'pending',
    inputDigest: String(n).padStart(64, '0'),
    request: {
      definitionId,
      definitionVersion: '1',
      input: site
        ? { url: inputTarget + '/' + n + '?q=' + n }
        : definitionId === 'shell.command'
          ? { gui: inputTarget }
          : { app: inputTarget },
      options: [
        {
          kind: 'scope',
          optionId: 'family-' + n,
          scopeDigest: (target === 'https://example.org'
            ? 'b'
            : target === 'Preview'
              ? 'c'
              : 'd'
          ).repeat(64),
          scope,
          bindings,
          ruleId: contractId,
          contractId,
          presentation: { label: 'old', details: [] },
        },
      ],
    },
  } as unknown as Interaction;
}

test('coalesce pending site and application access across distinct inputs without merging other targets or sessions', () => {
  const origin = 'https://example.org';
  const cards = [
    accessCard(0, origin),
    accessCard(1, origin, 'browser.navigate'),
    accessCard(2, 'https://example.org:8000'),
    accessCard(3, 'Preview', 'shell.command'),
    accessCard(4, 'Preview', 'shell.command'),
    accessCard(5, 'Calculator', 'shell.command'),
    { ...accessCard(6, origin), presentationSessionId: 'other' },
  ];
  expect(visibleApprovalCards(cards).map((c) => c.id)).toEqual(['i0', 'i2', 'i3', 'i5', 'i6']);
  expect(visibleApprovalCards(cards, (c) => c.id === 'i1').map((c) => c.id)).toEqual([
    'i1',
    'i2',
    'i3',
    'i5',
    'i6',
  ]);
  expect(visibleApprovalCards(cards.slice(1)).map((c) => c.id)).toEqual([
    'i1',
    'i2',
    'i3',
    'i5',
    'i6',
  ]);
});

test('access choices require the matching origin or named application in all clients', () => {
  for (const card of [
    accessCard(0, 'https://example.org', 'browser.open', 'http://example.org'),
    accessCard(1, 'https://example.org', 'browser.navigate', 'https://example.org:8443'),
    accessCard(2, 'Preview', 'shell.command', 'Calculator'),
    accessCard(3, 'Preview', 'computer.execute', 'Calculator'),
  ])
    expect(readApprovalOptions(card.request, card)).toEqual([]);
});

test('restored all-sites cards keep only the original verified origin in every client', () => {
  for (const action of ['browser.open', 'browser.navigate']) {
    const card = accessCard(0, 'https://example.org', action);
    const request = card.request as { options: Record<string, unknown>[] };
    const site = { ...request.options[0], optionId: 'original-site' };
    const wildcard = { ...site, optionId: 'original-all', scope: { origin: '*' } };
    const once = { kind: 'once', optionId: 'once', presentation: { label: '仅此次', details: [] } };
    for (const options of [
      [once, wildcard, site],
      [once, site, wildcard],
    ]) {
      const result = readApprovalOptions({ ...request, options }, card);
      expect(result.map((item) => item.optionId)).toEqual(['original-site']);
    }
    expect(readApprovalOptions({ ...request, options: [wildcard] }, card)).toEqual([]);
  }
});

test('MCP connection cards expose one verified session action and coalesce only an identical service', () => {
  const target = { definitionId: 'mcp.connect', definitionVersion: '1' };
  const card = (id: string, serverId: string, hash: string) => ({
    id,
    kind: 'approval',
    state: 'pending',
    ...target,
    presentationSessionId: 'parent',
    sessionId: id,
    originStoreId: 'store',
    executionId: 'open-' + id,
    request: {
      ...target,
      input: { serverId },
      policy: { mcpConnectionApproval: { serverName: 'Books', serverId, sourceKind: 'user' } },
      options: [
        {
          kind: 'scope',
          optionId: 'family-' + id.repeat(64),
          contractId: 'builtin.mcp.session-connection',
          ruleId: 'builtin.mcp.connection',
          scopeDigest: hash.repeat(64),
          scope: { serverId, identity: hash.repeat(64) },
          bindings: [{ kind: 'tool', ...target }],
          presentation: { label: '允许连接', details: [] },
        },
      ],
    },
  });
  const a = card('a', 'owned', 'c'),
    b = card('b', 'owned', 'c'),
    changed = card('c', 'other', 'd');
  expect(readApprovalOptions(a.request, a)).toEqual([
    {
      optionId: a.request.options[0]!.optionId,
      kind: 'scope',
      access: 'connection',
      target: 'Books',
      future: true,
      presentation: { label: '允许连接', details: [] },
    },
  ]);
  expect(
    visibleApprovalCards([a, b, changed] as unknown as Interaction[]).map((x) => x.id),
  ).toEqual(['a', 'c']);
  expect(readApprovalOptions({ ...a.request, input: { serverId: 'other' } }, a)).toEqual([]);
  expect(readApprovalOptions(a.request, { ...a, definitionId: 'mcp.source.connection' })).toEqual(
    [],
  );
});
