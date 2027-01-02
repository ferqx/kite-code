import { expect, test } from 'bun:test';
import type { Interaction } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { InteractionCard } from '../src';
import { mcpCredentialDecisions } from '../src/mcp-credential-binding';

const sha = 'a'.repeat(64),
  identity = { kind: 'workspace', pathDigest: sha, rootIdentity: sha };
const server = {
  id: `mcp-${sha}`,
  name: 'exact-server',
  source: identity,
  rawEntryDigest: sha,
  transportDigest: sha,
  transport: 'http',
  enabled: true,
  admitted: false,
  reason: null,
};
const readSet = {
  scopeDigest: sha,
  user: { identity: { ...identity, kind: 'user' }, etag: sha, error: null },
  workspace: { identity, etag: sha, error: null },
  approvalEtag: sha,
  bindingEtag: sha,
  variablesDigest: sha,
};
function card(): Interaction {
  return {
    id: 'source-question',
    originStoreId: 'store',
    sessionId: 'source-session',
    presentationSessionId: 'root',
    ancestry: ['root', 'source-session'],
    runId: null,
    executionId: 'execution',
    attempt: 1,
    kind: 'question',
    definitionId: `builtin.mcp.sources/mcp.credential.bind`,
    definitionVersion: '1',
    inputDigest: sha,
    policyRevision: 'policy',
    requiredRefs: [],
    answer: null,
    revision: '7',
    acceptedDecisionRevision: null,
    state: 'pending',
    request: {
      kind: 'mcp_credential_binding',
      executionId: 'execution',
      originalStoreId: 'store',
      sessionId: 'source-session',
      server,
      readSet,
      choices: ['bind', 'revoke', 'cancel'],
      instruction: 'Exact source',
      authProfileDigest: sha,
      credentialReferenceDigest: sha,
      expiresAt: 2000000000000,
    },
  };
}
test('Credential binding exact definitions, request identity, read-set, schema and choices fail closed', () => {
  const original = card();
  expect(mcpCredentialDecisions(original)).toEqual(['bind', 'revoke', 'cancel']);
  for (const changed of [
    { ...original, definitionVersion: '2' },
    { ...original, definitionId: 'foreign' },
    { ...original, request: { ...(original.request as object), extra: true } },
    { ...original, request: { ...(original.request as object), originalStoreId: 'foreign' } },
    {
      ...original,
      request: {
        ...(original.request as object),
        choices: ['approved', 'rejected', 'cancel', 'extra'],
      },
    },
    {
      ...original,
      request: { ...(original.request as object), readSet: { ...readSet, extra: true } },
    },
    { ...original, request: { ...(original.request as object), schema: { type: 'object' } } },
  ] as Interaction[])
    expect(mcpCredentialDecisions(changed)).toBeUndefined();
});
test('actual DOM submits exact Credential binding decisions through original card and blocks malformed fallback', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host),
    answers: unknown[] = [];
  const onAnswer = (interaction: Interaction, answer: unknown) => {
    answers.push({ interaction, answer });
  };
  try {
    {
      const sourceQuestion = card();
      for (const decision of mcpCredentialDecisions(sourceQuestion)!) {
        const original = { ...sourceQuestion, id: `source-question-${decision}` };
        await act(async () =>
          root.render(<InteractionCard interaction={original} onAnswer={onAnswer} />),
        );
        await act(async () =>
          [...host.querySelectorAll('button')]
            .find((button) => button.textContent === decision)!
            .click(),
        );
        expect(answers.at(-1)).toEqual({
          interaction: original,
          answer: { kind: 'question', answers: { decision } },
        });
      }
      expect(host.querySelector('textarea')).toBeNull();
    }
    const original = card();
    await act(async () =>
      root.render(
        <InteractionCard
          interaction={{ ...original, request: { ...(original.request as object), extra: true } }}
          onAnswer={onAnswer}
        />,
      ),
    );
    expect(host.textContent).toContain('Credential binding unavailable');
    expect(host.querySelector('button')).toBeNull();
    expect(host.querySelector('textarea')).toBeNull();
    const count = answers.length;
    for (const malformedServer of [
      { ...server, transport: ['http'] },
      { ...server, id: 'foreign-server' },
      { ...server, source: { ...identity, kind: ['workspace'] } },
    ]) {
      await act(async () =>
        root.render(
          <InteractionCard
            interaction={{
              ...original,
              request: { ...(original.request as object), server: malformedServer },
            }}
            onAnswer={onAnswer}
          />,
        ),
      );
      expect(host.textContent).toContain('Credential binding unavailable');
      expect(host.querySelector('button')).toBeNull();
      expect(host.querySelector('textarea')).toBeNull();
    }
    expect(answers).toHaveLength(count);
    {
      const ordinary = {
        ...card(),
        kind: 'approval' as const,
        request: {
          definitionId: card().definitionId,
          input: {},
          options: [
            { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
          ],
        },
      };
      await act(async () =>
        root.render(<InteractionCard interaction={ordinary} onAnswer={onAnswer} />),
      );
      expect(host.textContent).not.toContain('Credential binding unavailable');
      const approve = [...host.querySelectorAll('button')].find(
        (button) => button.textContent === '仅此次',
      );
      expect(approve).toBeDefined();
      await act(async () => approve!.click());
      expect(answers.at(-1)).toEqual({
        interaction: ordinary,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
    }
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});
