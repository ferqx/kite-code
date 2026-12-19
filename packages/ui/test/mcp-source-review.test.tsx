import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { Interaction } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { InteractionCard } from '../src';
import { mcpSourceDecisions } from '../src/mcp-source-review';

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
function card(binding = false): Interaction {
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
    definitionId: `builtin.mcp.sources/${binding ? 'mcp.credential.bind' : 'mcp.source.approve'}`,
    definitionVersion: '1',
    inputDigest: sha,
    policyRevision: 'policy',
    requiredRefs: [],
    answer: null,
    revision: '7',
    acceptedDecisionRevision: null,
    state: 'pending',
    request: {
      kind: binding ? 'mcp_credential_binding' : 'mcp_source_approval',
      executionId: 'execution',
      originalStoreId: 'store',
      sessionId: 'source-session',
      server,
      readSet,
      choices: binding ? ['bind', 'revoke', 'cancel'] : ['approved', 'rejected', 'cancel'],
      instruction: 'Exact source',
      ...(binding
        ? { authProfileDigest: sha, credentialReferenceDigest: sha, expiresAt: 2000000000000 }
        : {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['decision'],
              properties: {
                decision: { type: 'string', enum: ['approved', 'rejected', 'cancel'] },
              },
            },
          }),
    },
  };
}
test('Source Review exact definitions, request identity, read-set, schema and choices fail closed', () => {
  const original = card();
  expect(mcpSourceDecisions(original)).toEqual(['approved', 'rejected', 'cancel']);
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
    expect(mcpSourceDecisions(changed)).toBeUndefined();
  expect(mcpSourceDecisions(card(true))).toEqual(['bind', 'revoke', 'cancel']);
});
test('actual DOM submits exact Source Review decisions through original card and blocks malformed fallback', async () => {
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
    for (const binding of [false, true]) {
      const sourceQuestion = card(binding);
      for (const decision of mcpSourceDecisions(sourceQuestion)!) {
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
    expect(host.textContent).toContain('Source Review unavailable');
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
      expect(host.textContent).toContain('Source Review unavailable');
      expect(host.querySelector('button')).toBeNull();
      expect(host.querySelector('textarea')).toBeNull();
    }
    expect(answers).toHaveLength(count);
    for (const binding of [false, true]) {
      const ordinary = {
        ...card(binding),
        kind: 'approval' as const,
        request: {
          definitionId: card(binding).definitionId,
          input: {},
          options: [
            { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
          ],
        },
      };
      await act(async () =>
        root.render(<InteractionCard interaction={ordinary} onAnswer={onAnswer} />),
      );
      expect(host.textContent).not.toContain('Source Review unavailable');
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

test('managed source decisions wait for exact proof and keep concise localized copy', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT,
  };
  Object.defineProperty(dom.window.navigator, 'language', { value: 'zh-CN' });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const answers: unknown[] = [];
  const pluginId = `plugin-${'c'.repeat(64)}`;
  const revision = `${'b'.repeat(40)}:${'d'.repeat(64)}:00000000-0000-4000-8000-000000000001`;
  const digest = (body: object) => createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const original = card();
  const managed = {
    ...original,
    request: {
      ...(original.request as object),
      server: {
        ...server,
        id: `mcp-${digest({ domain: 'kite-managed-plugin-mcp-server-v1', name: server.name, pluginId })}`,
        source: {
          ...identity,
          pathDigest: digest({ domain: 'kite-managed-plugin-mcp-source-v1', pluginId, revision }),
        },
      },
      managedPlugin: { pluginId, revision },
    },
  } as Interaction;
  const gate = Promise.withResolvers<void>();
  const subtle = crypto.subtle,
    realDigest = subtle.digest;
  let hold = true;
  subtle.digest = (...args) =>
    (hold ? gate.promise : Promise.resolve()).then(() => realDigest.apply(subtle, args));
  let answerFailure: Error | undefined;
  const render = async (interaction: Interaction, paused = false) => {
    await act(async () =>
      root.render(
        <InteractionCard
          interaction={interaction}
          sourceReviewAnswerPaused={paused}
          onAnswer={(_, answer) => {
            if (answerFailure) throw answerFailure;
            answers.push(answer);
          }}
        />,
      ),
    );
  };
  const waitFor = async (ready: () => boolean) => {
    const deadline = Date.now() + 1200;
    while (!ready() && Date.now() < deadline)
      await act(async () => {
        await Bun.sleep(10);
      });
    expect(ready()).toBe(true);
  };
  const allowButton = () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === '允许来源');
  const q = managed.request as Record<string, unknown>;
  try {
    expect(mcpSourceDecisions(managed)).toBeUndefined();
    await render(managed);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(allowButton()?.disabled).toBe(true);
    hold = false;
    const forged = { ...q, managedPlugin: { pluginId: `plugin-${'e'.repeat(64)}`, revision } };
    await render({ ...managed, id: 'another-question', request: forged } as Interaction);
    await act(async () => gate.resolve());
    await waitFor(() => !!host.querySelector('[role="alert"]'));
    expect(allowButton()).toBeUndefined();
    expect(answers).toHaveLength(0);
    await render(managed);
    await waitFor(() => allowButton()?.disabled === false);
    expect(host.querySelector('pre')).toBeNull();
    expect(host.textContent).toContain('MCP「exact-server」');
    const allowed = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === '允许来源',
    )!;
    expect(allowed.disabled).toBe(false);
    await render(managed, true);
    expect(allowButton()).toBe(allowed);
    expect(allowed.disabled).toBe(true);
    await act(async () => allowed.click());
    expect(answers).toHaveLength(0);
    await render(managed);
    expect(allowed.disabled).toBe(false);
    answerFailure = new Error('native_selection_changed');
    await act(async () => allowed.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('当前会话同步');
    answerFailure = undefined;
    await act(async () => allowed.click());
    expect(answers).toEqual([{ kind: 'question', answers: { decision: 'approved' } }]);
    expect(allowed.disabled).toBe(true);
    await act(async () => allowed.click());
    expect(answers).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    const local = { ...q, server: { ...(q.server as object), transport: 'stdio' } };
    await render({ ...managed, id: 'local-question', request: local } as Interaction);
    await waitFor(() => allowButton()?.disabled === false);
    expect(host.textContent).toContain('启动此插件声明的本地进程');
    answerFailure = new Error('network_outcome_unknown');
    await act(async () => allowButton()!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('请核对原提交');

    for (const changed of [
      { ...q, managedPlugin: { pluginId, revision, extra: true } },
      { ...q, managedPlugin: undefined },
    ]) {
      await render({ ...managed, request: changed } as Interaction);
      await waitFor(() => !!host.querySelector('p[role="alert"]'));
      expect(
        [...host.querySelectorAll('button')].some((button) => button.textContent === '允许来源'),
      ).toBe(false);
    }
    expect(answers).toHaveLength(1);
  } finally {
    gate.resolve();
    subtle.digest = realDigest;
    await act(async () => root.unmount());
    Object.assign(globalThis, prior);
    dom.window.close();
  }
});
