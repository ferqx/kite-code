import { expect, test } from 'bun:test';
import { Readable } from 'node:stream';
import type { Interaction } from '@kite-ai/client';
import { createStdioInteractionHandler } from '../src';

async function read(
  request: Interaction['request'],
  text: string,
  kind: Interaction['kind'] = 'approval',
  target?: Pick<Interaction, 'definitionId' | 'definitionVersion'>,
  terminal = false,
) {
  const lines: string[] = [];
  const stdio = createStdioInteractionHandler({
    input: Object.assign(Readable.from([text]), { isTTY: terminal }),
    write(line) {
      lines.push(line);
    },
  });
  const original = {
    ...target,
    id: 'original',
    originStoreId: 'store',
    sessionId: 'child',
    presentationSessionId: 'root',
    executionId: 'exec',
    runId: 'run',
    attempt: 1,
    revision: '9',
    kind,
    request,
  } as Interaction;
  try {
    return {
      answer: await stdio.answerInteraction(original, { signal: new AbortController().signal }),
      lines,
      original,
    };
  } finally {
    stdio.dispose();
  }
}
test('stdio default once and explicit offered same-command retain original prompt scope; deny never grants', async () => {
  const request = {
    options: [
      { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
      {
        optionId: 'scope-example',
        kind: 'scope',
        presentation: {
          label: '本 Session 相同命令',
          details: ['仅限此会话的完整相同命令、环境与执行范围'],
        },
      },
    ],
    input: { command: 'exact' },
  };
  const once = await read(request, 'approve\n');
  expect(once.answer).toEqual({ kind: 'approval', decision: 'approve', optionId: 'once' });
  const same = await read(request, 'approve scope-example\n');
  expect(same.answer).toEqual({ kind: 'approval', decision: 'approve', optionId: 'scope-example' });
  expect(same.lines.join('')).toContain('本 Session 相同命令');
  expect(JSON.parse(same.lines[0]!)).toMatchObject({
    interactionId: 'original',
    originStoreId: 'store',
    sessionId: 'child',
    presentationSessionId: 'root',
    executionId: 'exec',
    revision: '9',
  });
  expect((await read(request, 'deny\n')).answer).toEqual({ kind: 'approval', decision: 'deny' });
});
test('stdio cannot invent an unoffered grant or turn plan review, question, invalid input or EOF into same-command approval', async () => {
  const unoffered: Interaction['request'][] = [
    {},
    {
      options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
    },
    { options: 'scope-example' },
  ];
  for (const request of unoffered) {
    const value = await read(request, 'approve scope-example\n');
    expect(value.answer).toBeUndefined();
    expect(value.lines.join('')).not.toContain('本 Session 相同命令');
  }
  expect(
    (
      await read(
        {
          options: [
            {
              optionId: 'scope-example',
              kind: 'scope',
              presentation: {
                label: '本 Session 相同命令',
                details: ['仅限此会话的完整相同命令、环境与执行范围'],
              },
            },
          ],
        },
        'deny same_command\n',
      )
    ).answer,
  ).toBeUndefined();
  expect(
    (
      await read(
        {
          options: [
            {
              optionId: 'scope-example',
              kind: 'scope',
              presentation: {
                label: '本 Session 相同命令',
                details: ['仅限此会话的完整相同命令、环境与执行范围'],
              },
            },
          ],
        },
        'approve scope-example\n',
        'plan_review',
      )
    ).answer,
  ).toBeUndefined();
  expect(
    (
      await read(
        {
          options: [
            {
              optionId: 'scope-example',
              kind: 'scope',
              presentation: {
                label: '本 Session 相同命令',
                details: ['仅限此会话的完整相同命令、环境与执行范围'],
              },
            },
          ],
        },
        'approve scope-example\n',
        'question',
      )
    ).answer,
  ).toBeUndefined();
  expect(
    (
      await read(
        {
          options: [
            {
              optionId: 'scope-example',
              kind: 'scope',
              presentation: {
                label: '本 Session 相同命令',
                details: ['仅限此会话的完整相同命令、环境与执行范围'],
              },
            },
          ],
        },
        '',
      )
    ).answer,
  ).toBeUndefined();
});

test('stdio requires an exact frozen MCP identity for subsequent execution and leaves EOF pending', async () => {
  const digest = 'a'.repeat(64);
  const tool = { definitionId: 'mcp.owned.' + 'b'.repeat(32), definitionVersion: digest };
  const card: Interaction['request'] = {
    ...tool,
    policy: { mcpApprovalNames: { serverName: 'owned', toolName: 'lookup' } },
    options: [
      { kind: 'once', optionId: 'once', presentation: { label: '允许一次', details: [] } },
      {
        kind: 'scope',
        optionId: 'family-' + digest,
        ruleId: 'builtin.mcp.tool',
        contractId: 'builtin.mcp.session-tool',
        bindings: [{ kind: 'tool', ...tool }],
        scope: { boundary: digest, registration: digest, mcpReadProof: digest },
        presentation: { label: '允许后续执行', details: [] },
      },
    ],
  };
  const input = 'approve family-' + digest + '\n';
  expect((await read(card, input, 'approval', tool)).answer).toEqual({
    kind: 'approval',
    decision: 'approve',
    optionId: 'family-' + digest,
  });
  expect((await read(card, '', 'approval', tool)).answer).toBeUndefined();
  const mismatch = await read(card, input, 'approval', { ...tool, definitionVersion: 'v2' });
  expect(mismatch.answer).toBeUndefined();
  expect(mismatch.lines.at(-1)).not.toContain('Answer approve');
});

test('stdio future selects only the single offered session option and EOF leaves it pending', async () => {
  const target = { definitionId: 'files.read', definitionVersion: '5' };
  const id = 'family-' + 'a'.repeat(64);
  const request: Interaction['request'] = {
    ...target,
    input: { path: '/tmp/notes.txt' },
    policy: { reason: 'approval_required' },
    options: [
      { kind: 'once', optionId: 'once', presentation: { label: 'Allow once', details: [] } },
      {
        kind: 'scope',
        optionId: id,
        contractId: 'builtin.files.read-slot',
        ruleId: 'builtin.files.read',
        scope: { path: '/tmp/notes.txt' },
        bindings: [{ kind: 'tool', ...target }],
        presentation: { label: 'Allow future runs', details: ['directory only'] },
      },
    ],
  };
  const result = await read(request, 'approve future\n', 'approval', target, true);
  expect(result.answer).toEqual({ kind: 'approval', decision: 'approve', optionId: id });
  expect(result.lines.join('')).toContain('/tmp/notes.txt');
  expect(result.lines.join('')).not.toContain('executionId');
  expect(result.lines.join('')).not.toContain('directory only');
  expect(result.lines.at(-1)).toContain('approve future');
  expect((await read(request, '', 'approval', target, true)).answer).toBeUndefined();
  expect(
    (
      await read(
        {
          options: [
            { kind: 'once', optionId: 'once', presentation: { label: 'Allow once', details: [] } },
          ],
        },
        'approve future\n',
      )
    ).answer,
  ).toBeUndefined();
});

for (const [action, definitionId, contractId, label] of [
  ['site', 'browser.open', 'builtin.browser.session', '允许访问此网站'],
  ['app', 'computer.execute', 'builtin.gui.session', '允许操作此应用'],
] as const) {
  test('stdio uses an explicit access choice for ' + definitionId, async () => {
    const card = { definitionId, definitionVersion: '1' };
    const target = action === 'site' ? 'https://example.org' : 'Preview';
    const request: Interaction['request'] = {
      ...card,
      input: action === 'site' ? { url: target + '/private?secret=1' } : { app: target },
      options: [
        {
          kind: 'scope',
          optionId: 'access-id',
          contractId,
          ruleId: contractId,
          scope:
            action === 'site'
              ? { origin: target }
              : { tool: definitionId, app: target, identity: 'a'.repeat(64) },
          bindings: [
            { kind: 'tool', ...card },
            ...(action === 'site'
              ? [{ kind: 'tool', definitionId: 'browser.navigate', definitionVersion: '1' }]
              : []),
          ],
          presentation: { label: 'legacy', details: [] },
        },
      ],
    };
    const reply = await read(request, 'approve ' + action + '\n', 'approval', card, true);
    expect(reply.answer).toEqual({ kind: 'approval', decision: 'approve', optionId: 'access-id' });
    expect(reply.lines.join('')).toContain(target);
    expect(reply.lines.join('')).toContain(label);
    expect(reply.lines.join('')).not.toMatch(/private|secret|future|once/);
    expect((await read(request, 'approve\n', 'approval', card)).answer).toBeUndefined();
    expect((await read(request, 'deny\n', 'approval', card)).answer).toEqual({
      kind: 'approval',
      decision: 'deny',
    });
  });
}
