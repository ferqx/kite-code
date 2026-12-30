import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import type { Permissions, ToolContext } from '../../../src/extensions';
import { grantDigest } from '../../../src/permission-grants';
import { createPermissionPolicy, createUntrustedMcpTool } from '../../../src/permissions';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';
import { revokePermissionGrant } from '../../../src/storage/sqlite/permission-grants';
import type { InteractionRecord } from '../../../src/storage/types';
import { call, configuration, fact, finish, fixture, gate, module, tool } from './bindings.fixture';

const lookup = {
  kind: 'tool' as const,
  definitionId: `mcp.fixture.${'a'.repeat(32)}`,
  definitionVersion: 'b'.repeat(64),
};
const schema = {
  type: 'object',
  properties: { query: { type: 'string' } },
  required: ['query'],
  additionalProperties: false,
};
const read = (query = 'exact'): ModelEvent[] => [
  {
    type: 'tool_call',
    id: crypto.randomUUID(),
    name: lookup.definitionId,
    arguments: JSON.stringify({ query }),
  },
  { ...finish, reason: 'tool_calls' },
];
function policy(
  proof: (session: string) => string | undefined,
  revision?: () => string,
): Permissions {
  const check = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'accept_edits',
      workspaceTrust: true,
      revision: revision?.() ?? 'fixture',
      controlReads: [{ kind: 'permission.mode', scope: 'session:s', revision: '0' }],
      allowed: [lookup],
    }),
    describeCapability(request) {
      const ceiling = proof(request.sessionId);
      return {
        ...lookup,
        revision: 'fixture',
        hardAllowed: true,
        safeRead: false,
        effects: ['external'],
        mcpRegistration: grantDigest(request.sessionId),
        mcpEffectProof: grantDigest([lookup.definitionId, request.input]),
        ...(ceiling ? { mcpReadScope: grantDigest(ceiling) } : {}),
        untrustedMcpTool: createUntrustedMcpTool({
          name: 'lookup',
          annotations: { readOnlyHint: true, openWorldHint: false },
          inputSchema: schema,
        }),
      };
    },
  });
  return {
    ...check,
    async authorize(request) {
      if (request.definitionId !== lookup.definitionId)
        return { allowed: true, revision: 'allowed' };
      const decision = await check.authorize(request);
      if (!decision.approval) return decision;
      return {
        ...decision,
        approval: {
          ...decision.approval,
          request: {
            ...(decision.approval.request as object),
            mcpApprovalNames: { serverName: 'Records', toolName: 'lookup' },
          },
        },
      };
    },
  };
}

async function setup(input: {
  parent: ModelEvent[][];
  child: ModelEvent[][];
  proof: (session: string) => string | undefined;
  revision?: () => string;
  beforeRead?: (sessionId: string) => Promise<void>;
  beforeNext?: () => Promise<void>;
  parallel?: number;
  role?: string;
  spawn?: string;
}) {
  const effects: string[] = [];
  async function launch(context: ToolContext, index: number) {
    const ref = await context.operations.ensure({
      key: `reader-${context.executionId}-${index}`,
      request: {
        kind: 'agent',
        configurationId: input.role ?? 'general',
        input: { content: 'read exact query' },
      },
    });
    return context.operations.wait(ref, { signal: context.signal, timeoutMs: 12000 });
  }
  const extra = module([
    tool(input.spawn ?? 'task.spawn', async (_args, context) => {
      await Promise.all(Array.from({ length: input.parallel ?? 1 }, (_, i) => launch(context, i)));
      return { outcome: 'succeeded', content: 'settled' };
    }),
    tool('extra.next', async () => {
      await input.beforeNext?.();
      return { outcome: 'succeeded', content: 'next' };
    }),
    {
      ...tool(
        lookup.definitionId,
        async (_args, context) => {
          effects.push(context.sessionId);
          await input.beforeRead?.(context.sessionId);
          return { outcome: 'succeeded', content: 'read' };
        },
        lookup.definitionVersion,
      ),
      inputSchema: schema,
    },
  ]);
  const parent = createFixedModel(input.parent);
  const f = await fixture(
    configuration(createFixedModel(input.child), extra, {
      id: input.role ?? 'general',
      toolIds: [lookup.definitionId],
    }),
    extra,
    {
      permissions: policy(input.proof, input.revision),
      resolveRunConfiguration: async () => ({
        model: parent,
        modelId: 'parent',
        extensions: [extra],
        snapshot: {},
      }),
    },
  );
  const principal = { expectedStoreId: f.expectedStoreId, subjectId: 'owner', sessionId: 's' };
  const pending = async () =>
    (await f.runtime.listInteractions({ ...principal, state: 'pending' })).interactions;
  const directory = (sessionId = 's') => f.store.listPermissionGrants({ ...principal, sessionId });
  function answer(card: InteractionRecord, optionId?: string) {
    return f.runtime.answerInteraction({
      ...principal,
      commandId: `answer-${card.id}`,
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: optionId
        ? { kind: 'approval', decision: 'approve', optionId }
        : { kind: 'approval', decision: 'deny' },
    });
  }
  return { ...f, effects, principal, pending, directory, answer };
}
function options(card: InteractionRecord, shared = true) {
  const choices = (card.request as { options: { optionId: string; scope?: { task?: unknown } }[] })
    .options;
  expect(choices.map((o) => o.optionId)).toEqual([
    'once',
    expect.stringMatching(shared ? /^family-/ : /^scope-/),
  ]);
  expect(choices[1]).toMatchObject({
    contractId: 'builtin.mcp.session-tool',
    presentation: { label: '允许后续执行' },
  });
  expect(choices[1]!.scope?.task).toBeUndefined();
  return choices[1]!.optionId;
}

test('one explicit MCP approval covers concurrent and later direct readers with independent registrations', async () => {
  const hold = gate();
  const f = await setup({
    parallel: 3,
    proof: () => 'trusted',
    parent: [call('task.spawn'), call('task.spawn'), [finish]],
    child: Array.from({ length: 2 }, () => [
      read(),
      read(),
      read(),
      [finish],
      [finish],
      [finish],
    ]).flat(),
    beforeRead: () => hold.promise,
  });
  try {
    await f.submit();
    const cards = await fact(async () => {
      const all = await f.pending();
      return all.length === 3 ? all : undefined;
    });
    for (const c of cards) options(c);
    expect(f.effects).toHaveLength(0);
    const card = cards[0]!;
    const sibling = options(cards[1]!);
    for (const [index, optionId] of [sibling, sibling.replace(/^family-/, 'group-')].entries()) {
      const rejected = await f.runtime
        .answerInteraction({
          ...f.principal,
          commandId: `wrong-option-${index}`,
          presentationSessionId: 's',
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId },
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(rejected).toMatchObject({ code: 'interaction_answer_invalid' });
    }
    expect(await f.pending()).toHaveLength(3);
    expect(f.effects).toHaveLength(0);
    await f.answer(card, options(card));
    await f.answer(card, options(card));
    await fact(async () => (f.effects.length === 3 ? true : undefined));
    expect([...f.effects].sort()).toEqual(cards.map((c) => c.sessionId).sort());
    expect(await f.pending()).toHaveLength(0);
    expect((await f.directory()).items.map((item) => item.grant)).toMatchObject([
      {
        sessionId: card.sessionId,
        familyRootSessionId: 's',
        interactionId: card.id,
        presentation: { label: 'Records · lookup' },
      },
    ]);
    hold.release();
    await f.done();
    expect(await f.pending()).toHaveLength(0);
    expect(f.effects).toHaveLength(6);
    expect(new Set(f.effects).size).toBe(6);
    const answered = (await f.runtime.listInteractions({ ...f.principal, state: 'answered' }))
      .interactions;
    expect(answered).toHaveLength(6);
    for (const decision of answered) {
      expect(decision.answer).toMatchObject({
        kind: 'approval',
        decision: 'approve',
        optionId: decision.id === card.id ? options(card) : 'once',
      });
      expect(decision.acceptedDecisionRevision).not.toBeNull();
    }
    for (const session of f.effects) {
      const records = (await f.store.listExecutions(session)).filter(
        (e) => e.definitionId === lookup.definitionId,
      );
      expect(records).toHaveLength(1);
      expect(records[0]!.authorization?.dispatched).toBeTrue();
      expect(records[0]!.status).toBe('succeeded');
    }
    expect((await f.directory()).items).toHaveLength(1);
  } finally {
    hold.release();
    await f.close();
  }
}, 20000);

for (const scenario of [
  'parent-child',
  'child-parent',
  'later-turn',
  'once',
  'revoked',
  'arguments',
  'recipient',
  'source',
  'unverified',
  'denied',
] as const) {
  test(`direct-session MCP consent: ${scenario}`, async () => {
    const parentFirst = scenario === 'parent-child';
    const parentLast = scenario === 'child-parent' || scenario === 'later-turn';
    const first = parentFirst ? read() : call('task.spawn');
    const second = parentLast ? read() : call('task.spawn');
    const gateReached = gate(),
      resume = gate();
    let source = 'trusted';
    const f = await setup({
      parent:
        scenario === 'later-turn'
          ? [first, [finish], second, [finish]]
          : [first, call('extra.next'), second, [finish]],
      child: [
        ...(!parentFirst ? [read(), [finish]] : []),
        ...(!parentLast ? [read(scenario === 'arguments' ? 'different' : 'exact'), [finish]] : []),
      ],
      proof: (session) =>
        scenario === 'unverified' ? undefined : scenario === 'recipient' ? session : source,
      beforeNext: () => {
        gateReached.release();
        return resume.promise;
      },
    });
    try {
      await f.submit();
      const card = await fact(async () => (await f.pending())[0]);
      const opt = options(card, scenario !== 'unverified');
      await f.answer(card, scenario === 'denied' ? undefined : scenario === 'once' ? 'once' : opt);
      if (scenario === 'later-turn') await f.done();
      else await gateReached.promise;
      expect(f.effects).toEqual(scenario === 'denied' ? [] : [card.sessionId]);
      if (scenario === 'revoked') {
        const directory = await f.directory();
        expect(directory.items).toHaveLength(1);
        await f.store.clearPermissionGrants({
          ...f.principal,
          commandId: 'revoke',
          ifRevision: directory.revision,
        });
        expect((await f.directory()).items).toHaveLength(0);
      }
      if (scenario === 'source') source = 'different source';
      if (scenario === 'later-turn')
        await f.runtime.submitCommand({
          ...f.principal,
          commandId: 'later',
          request: { kind: 'run.start', content: 'read again' },
        });
      else resume.release();
      const ask = ['once', 'revoked', 'arguments', 'recipient', 'source', 'unverified'].includes(
        scenario,
      );
      if (ask) {
        const later = await fact(async () => (await f.pending())[0]);
        expect(later.id).not.toBe(card.id);
        expect(later.sessionId).not.toBe(card.sessionId);
        expect(f.effects).toEqual([card.sessionId]);
        await f.answer(later);
      }
      if (scenario === 'later-turn') await f.runtime.waitForCommand('later', { timeoutMs: 7000 });
      else await f.done();
      expect(await f.pending()).toHaveLength(0);
      expect(f.effects).toHaveLength(scenario === 'denied' ? 0 : ask ? 1 : 2);
      if (!ask && scenario !== 'denied') {
        expect(new Set(f.effects).size).toBe(2);
        expect(f.effects[parentFirst ? 0 : 1]).toBe('s');
      }
    } finally {
      resume.release();
      await f.close();
    }
  }, 20000);
}

test('a pending reader with different arguments is not approved with its siblings', async () => {
  const hold = gate();
  const f = await setup({
    parallel: 3,
    proof: () => 'trusted',
    parent: [call('task.spawn'), [finish]],
    child: [read(), read('different'), read(), [finish], [finish], [finish]],
    beforeRead: () => hold.promise,
  });
  try {
    await f.submit();
    const all = await fact(async () => {
      const cards = await f.pending();
      return cards.length === 3 ? cards : undefined;
    });
    const items = await Promise.all(
      all.map(async (card) => ({
        card,
        input: (await f.store.getExecution(card.executionId))!.input,
      })),
    );
    const exact = items
      .filter((item) => JSON.stringify(item.input).includes('exact'))
      .map((item) => item.card);
    expect(exact).toHaveLength(2);
    await f.answer(exact[0]!, options(exact[0]!));
    await fact(async () => (f.effects.length === 2 ? true : undefined));
    expect([...f.effects].sort()).toEqual(exact.map((item) => item.sessionId).sort());
    const remaining = await f.pending();
    expect(remaining).toHaveLength(1);
    expect(f.effects).not.toContain(remaining[0]!.sessionId);
    await f.answer(remaining[0]!);
    hold.release();
    await f.done();
    expect(f.effects).toHaveLength(2);
  } finally {
    hold.release();
    await f.close();
  }
}, 20000);

for (const actor of ['original', 'derived'] as const) {
  test(`a changed search token respects the ${actor} actor's consent boundary`, async () => {
    const original = actor === 'original';
    const f = await setup({
      proof: () => 'trusted',
      parent: [read(), original ? read('other') : call('task.spawn'), [finish]],
      child: [read(), read('other'), [finish]],
    });
    try {
      await f.submit();
      const first = await fact(async () => (await f.pending())[0]);
      await f.answer(first, options(first));
      if (!original) {
        const next = await fact(async () => (await f.pending())[0]);
        expect(next.sessionId).not.toBe(first.sessionId);
        expect(f.effects).toEqual([first.sessionId, next.sessionId]);
        expect((await f.directory(next.sessionId)).items).toHaveLength(0);
        await f.answer(next);
      }
      await f.done();
      expect(await f.pending()).toHaveLength(0);
      expect(f.effects).toHaveLength(2);
      if (original) expect(f.effects).toEqual(['s', 's']);
      expect((await f.directory()).items).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 20000);
}

test('one refusal settles an already pending sibling with the same MCP effect', async () => {
  const f = await setup({
    parallel: 2,
    proof: () => 'trusted',
    parent: [call('task.spawn'), [finish]],
    child: [read(), read(), [finish], [finish]],
  });
  try {
    await f.submit();
    const [first, second] = await fact(async () => {
      const list = await f.pending();
      return list.length === 2 ? list : undefined;
    });
    await f.answer(first!);
    await fact(async () =>
      (await f.store.getExecution(first!.executionId))?.status === 'failed' ? true : undefined,
    );
    expect(f.effects).toHaveLength(0);
    expect(await f.pending()).toHaveLength(0);
    expect(
      (
        await f.store.getInteraction({
          ...f.principal,
          sessionId: second!.sessionId,
          interactionId: second!.id,
        })
      )?.answer,
    ).toEqual({ kind: 'approval', decision: 'deny' });

    await f.done();
    expect(f.effects).toHaveLength(0);
    expect((await f.directory()).items).toHaveLength(0);
    expect((await f.store.getExecution(second!.executionId))?.status).toBe('failed');
  } finally {
    await f.close();
  }
}, 20000);

for (const [role, spawn] of [
  ['custom', 'task.spawn'],
  ['general', 'extra.launch'],
] as const) {
  test(`a different role or carrier stays outside MCP session consent: ${role} / ${spawn}`, async () => {
    const f = await setup({
      role,
      spawn,
      proof: () => 'trusted',
      parent: [read(), call(spawn), [finish]],
      child: [read(), [finish]],
    });
    try {
      await f.submit();
      const root = await fact(async () => (await f.pending())[0]);
      await f.answer(root, options(root));
      const local = await fact(async () => (await f.pending())[0]);
      expect(local.sessionId).not.toBe(root.sessionId);
      options(local, false);
      await f.answer(local);
      await f.done();
      expect(f.effects).toEqual(['s']);
    } finally {
      await f.close();
    }
  }, 20000);
}

test('a changed local policy cannot fall back to its own family approval', async () => {
  let revision = 'original';
  const f = await setup({
    parent: [read(), call('extra.next'), read(), [finish]],
    child: [],
    proof: () => 'trusted',
    revision: () => revision,
    beforeNext: async () => {
      revision = 'changed';
    },
  });
  try {
    await f.submit();
    const first = await fact(async () => (await f.pending())[0]);
    await f.answer(first, options(first));
    const next = await fact(
      async () => (await f.pending())[0] ?? (f.effects.length > 1 ? 'reused' : undefined),
    );
    expect(next).not.toBe('reused');
    if (typeof next === 'string') throw Error('unexpected_reuse');
    await f.answer(next);
    await f.done();
    expect(f.effects).toEqual(['s']);
  } finally {
    await f.close();
  }
}, 15000);

for (const clear of [true, false])
  test('queued family answers before the first owner accepts: clear=' + clear, async () => {
    const f = await setup({
      parent: [call('task.spawn'), [finish]],
      child: [read(), read(), [finish], [finish]],
      parallel: 2,
      proof: () => 'trusted',
    });
    const blocked = gate(),
      release = gate();
    const accept = f.store.acceptInteractionDecision.bind(f.store);
    let firstId = '';
    f.store.acceptInteractionDecision = async (input) => {
      if (input.interactionId === firstId) {
        blocked.release();
        await release.promise;
      }
      return accept(input);
    };
    try {
      await f.submit();
      const pending = await fact(async () => {
        const all = await f.pending();
        return all.length === 2 ? all : undefined;
      });
      const [first, second] = [pending[0]!, pending[1]!];
      firstId = first.id;
      await f.answer(first, options(first));
      await blocked.promise;
      expect(await f.pending()).toEqual([]);
      expect(
        (
          await f.store.getInteraction({
            ...f.principal,
            sessionId: second.sessionId,
            interactionId: second.id,
          })
        )?.state,
      ).toBe('pending');
      expect(f.effects).toEqual([]);
      const grants = await f.directory();
      expect(grants.items).toHaveLength(0);
      if (clear) {
        await f.store.clearPermissionGrants({
          ...f.principal,
          commandId: 'clear-answered',
          ifRevision: grants.revision,
        });
        release.release();
        await fact(async () =>
          (await f.store.getExecution(first.executionId))?.status === 'failed' ? true : undefined,
        );
        expect((await f.pending()).map((c) => c.id)).toEqual([second.id]);
        await f.answer(second);
      } else {
        const result = await f.store
          .answerInteraction({
            ...f.principal,
            presentationSessionId: 's',
            interactionId: second.id,
            expectedRevision: second.revision,
            commandId: 'race',
            answer: { kind: 'approval', decision: 'approve', optionId: options(second) },
          })
          .then(
            () => null,
            (e: unknown) => e,
          );
        expect(result).toMatchObject({ code: 'interaction_revision_conflict' });
        release.release();
      }
      await f.done();
      expect((await f.directory()).items).toHaveLength(clear ? 0 : 1);
      expect(f.effects).toHaveLength(clear ? 0 : 2);
    } finally {
      release.release();
      f.store.acceptInteractionDecision = accept;
      await f.close();
    }
  }, 20000);

for (const scope of ['issuer', 'recipient'] as const)
  test('a ' + scope + ' clear invalidates a derived decision before acceptance', async () => {
    const f = await setup({
      parent: [read(), call('task.spawn'), [finish]],
      child: [read(), [finish]],
      proof: () => 'trusted',
    });
    const blocked = gate(),
      release = gate();
    const accept = f.store.acceptInteractionDecision.bind(f.store);
    let origin = '',
      recipient = '';
    f.store.acceptInteractionDecision = async (input) => {
      if (origin && input.interactionId !== origin) {
        recipient = (await f.store.getExecution(input.executionId))!.sessionId;
        blocked.release();
        await release.promise;
      }
      return accept(input);
    };
    try {
      await f.submit();
      const first = await fact(async () => (await f.pending())[0]);
      origin = first.id;
      await f.answer(first, options(first));
      await blocked.promise;
      expect(recipient).not.toBe('s');
      expect(f.effects).toEqual(['s']);
      const sessionId = scope === 'issuer' ? 's' : recipient;
      const grants = await f.directory(sessionId);
      await f.store.clearPermissionGrants({
        ...f.principal,
        sessionId,
        commandId: 'clear-derived',
        ifRevision: grants.revision,
      });
      release.release();
      await f.done();
      expect(f.effects).toEqual(['s']);
      expect((await f.directory()).items).toHaveLength(scope === 'issuer' ? 0 : 1);
    } finally {
      release.release();
      f.store.acceptInteractionDecision = accept;
      await f.close();
    }
  }, 15000);

test('retiring one grant preserves another original approval for later children', async () => {
  const ready = gate(),
    resume = gate();
  let boundary = 'A';
  const f = await setup({
    parent: [read(), call('extra.next'), read(), call('extra.next'), call('task.spawn'), [finish]],
    child: [read(), [finish]],
    proof: () => boundary,
    async beforeNext() {
      if (boundary === 'A') {
        boundary = 'B';
        return;
      }
      boundary = 'A';
      ready.release();
      await resume.promise;
    },
  });
  try {
    await f.submit();
    const first = await fact(async () => (await f.pending())[0]);
    await f.answer(first, options(first));
    const second = await fact(async () => (await f.pending()).find((c) => c.id !== first.id));
    await f.answer(second, options(second));
    await ready.promise;
    expect((await f.directory()).items).toHaveLength(2);
    const db = new Database(f.databasePath, { readwrite: true, safeIntegers: true });
    try {
      const operations = new SqliteOperations(db, false);
      operations.tx(() =>
        revokePermissionGrant(operations, { ...f.principal, interactionId: second.id }),
      );
    } finally {
      db.close();
    }
    expect((await f.directory()).items.map((item) => item.grant.id)).toEqual([first.id]);
    resume.release();
    await f.done();
    expect(f.effects).toHaveLength(3);
    expect(await f.pending()).toHaveLength(0);
  } finally {
    resume.release();
    await f.close();
  }
}, 20000);
