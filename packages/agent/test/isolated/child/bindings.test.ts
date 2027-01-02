import { expect, spyOn, test } from 'bun:test';
import { createFixedModel } from '@kite-ai/ai';
import { fixtureGrant, fixtureScopeOption } from '../../../../../tests/fixtures/permission-grant';
import type {
  AuthorizationRequest,
  Extension,
  JobEvent,
  OperationRef,
  PermissionDecision,
  Permissions,
} from '../../../src/extensions';
import * as grants from '../../../src/permission-grants';
import { approvalOptions, grantDigest, grantScopeDigest } from '../../../src/permission-grants';
import { createPermissionPolicy } from '../../../src/permissions';
import { AgentError } from '../../../src/storage';
import type { InteractionRecord } from '../../../src/storage/types';
import {
  allow,
  call,
  configuration,
  fact,
  finish,
  fixture,
  gate,
  module,
  tool,
} from './bindings.fixture';

const commandDigest = 'a'.repeat(64);
const commandApproval = (
  grants: readonly ('approve_once' | 'same_command')[] = ['approve_once', 'same_command'],
  digest: string | null = commandDigest,
): PermissionDecision => {
  const scope = digest ?? { exact: 'full-fixture-input' };
  const offer = fixtureGrant('extra.effect', scope);
  const offers = grants.includes('same_command') ? [offer] : [];
  return {
    allowed: false,
    revision: 'host-policy',
    grantOffers: offers,
    approval: {
      request: { reason: 'exact command needs approval' },
      options: approvalOptions(offers),
    },
  };
};
const commandPolicy = (decision: PermissionDecision): Permissions => ({
  async reuseRevision(_request, capability, candidate) {
    const binding = decision.grantOffers
      ?.find((offer) => offer.scopeDigest === candidate.scopeDigest)
      ?.policyBindings.find(
        (binding) =>
          binding.capability.definitionId === capability.definitionId &&
          binding.capability.kind === capability.kind,
      );
    return binding
      ? { reuseRevision: binding.reuseRevision }
      : decision.allowed
        ? {
            reuseRevision: grantDigest({
              policy: 'fixture.explicit-full',
              scopeDigest: candidate.scopeDigest,
              capability: capability as unknown as import('../../../src/storage/types').Json,
            }),
          }
        : null;
  },
  async authorize(request) {
    return request.definitionId === 'extra.effect'
      ? decision
      : { allowed: true, revision: 'allowed' };
  },
});

const childApprovalScenarios: {
  name: string;
  parent: PermissionDecision;
  child?: PermissionDecision;
  sameCommand: boolean;
  noDigest?: boolean;
}[] = [
  { name: 'inherited parent', parent: commandApproval(), sameCommand: true },
  {
    name: 'child only',
    parent: { allowed: true, revision: 'allowed' },
    child: commandApproval(),
    sameCommand: true,
  },
  {
    name: 'matching parent and child command digests',
    parent: commandApproval(),
    child: commandApproval(),
    sameCommand: true,
  },
  {
    name: 'complete input matching without a trusted digest',
    parent: commandApproval(['approve_once', 'same_command'], null),
    child: commandApproval(['approve_once', 'same_command'], null),
    sameCommand: true,
    noDigest: true,
  },
  {
    name: 'parent only permits once',
    parent: commandApproval(['approve_once']),
    child: commandApproval(),
    sameCommand: false,
  },
  {
    name: 'child only permits once',
    parent: commandApproval(),
    child: commandApproval(['approve_once']),
    sameCommand: false,
  },
  {
    name: 'different command digests',
    parent: commandApproval(),
    child: commandApproval(['approve_once', 'same_command'], 'b'.repeat(64)),
    sameCommand: false,
  },
  {
    name: 'only one policy provides a command digest',
    parent: commandApproval(),
    child: commandApproval(['approve_once', 'same_command'], null),
    sameCommand: false,
  },
];
for (const scenario of childApprovalScenarios) {
  test(`child command approval preserves the intersection: ${scenario.name}`, async () => {
    let effects = 0;
    const extra = module([
      tool('extra.effect', async () => {
        effects++;
        return { outcome: 'succeeded', content: 'one harmless effect' };
      }),
    ]);
    const f = await fixture(
      configuration(createFixedModel([call('extra.effect'), [finish]]), extra, {
        ...(scenario.child ? { permissions: commandPolicy(scenario.child) } : {}),
      }),
      extra,
      { permissions: commandPolicy(scenario.parent) },
    );
    try {
      await f.submit();
      const card = await fact(
        async () =>
          (
            await f.runtime.listInteractions({
              expectedStoreId: f.expectedStoreId,
              sessionId: 's',
              state: 'pending',
            })
          ).interactions[0],
      );
      const request = card.request as { options: { kind: string; scope?: unknown }[] };
      expect(effects).toBe(0);
      expect(card.sessionId).not.toBe('s');
      expect(card.presentationSessionId).toBe('s');
      expect(request.options.map((option) => option.kind)).toEqual(
        scenario.sameCommand ? ['once', 'scope'] : ['once'],
      );
      if (scenario.sameCommand && !scenario.noDigest)
        expect(request.options[1]!.scope).toBe(commandDigest);
      await f.runtime.answerInteraction({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        commandId: 'answer',
        presentationSessionId: 's',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: {
          kind: 'approval',
          decision: 'approve',
          optionId: scenario.sameCommand ? fixtureScopeOption(card.request) : 'once',
        },
      });
      await f.done();
      expect(effects).toBe(1);
      const grants = await f.runtime.listPermissionGrants({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        sessionId: card.sessionId,
      });
      expect(grants.items).toHaveLength(scenario.sameCommand ? 1 : 0);
    } finally {
      await f.close();
    }
  }, 10000);
}

test('a child same_command grant applies only to its own Session, never its parent or sibling', async () => {
  const effects: string[] = [];
  const extra = module([
    tool('extra.effect', async (_input, context) => {
      effects.push(context.sessionId);
      return { outcome: 'succeeded', content: 'one harmless effect' };
    }),
  ]);
  const parent = createFixedModel([
    call('fixture.delegate'),
    call('extra.effect'),
    [finish],
    call('fixture.delegate'),
    [finish],
  ]);
  const child = createFixedModel([
    call('extra.effect'),
    call('extra.effect'),
    [finish],
    call('extra.effect'),
    call('extra.effect'),
    [finish],
  ]);
  const f = await fixture(
    configuration(child, extra, { permissions: commandPolicy(commandApproval()) }),
    extra,
    {
      permissions: commandPolicy(commandApproval()),
      resolveRunConfiguration: async () => ({
        model: parent,
        modelId: 'parent',
        extensions: [extra],
        snapshot: { selected: extra.version },
      }),
    },
  );
  const pending = () =>
    fact(
      async () =>
        (
          await f.runtime.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions[0],
    );
  const grants = (sessionId: string) =>
    f.runtime.listPermissionGrants({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      sessionId,
    });
  const answer = (card: InteractionRecord, grant: 'same_command' | 'approve_once') =>
    f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: `answer-${card.id}`,
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: {
        kind: 'approval',
        decision: 'approve',
        optionId: grant === 'same_command' ? fixtureScopeOption(card.request) : 'once',
      },
    });
  try {
    await f.submit();
    const a = await pending();
    expect(a.sessionId).not.toBe('s');
    expect(effects).toEqual([]);
    expect(fixtureScopeOption(a.request)).toBeString();
    await answer(a, 'same_command');
    const root = await pending();
    expect(root.sessionId).toBe('s');
    expect(effects).toEqual([a.sessionId, a.sessionId]);
    expect((await grants(a.sessionId)).items).toHaveLength(1);
    expect((await grants('s')).items).toHaveLength(0);
    expect(
      await f.store.getPermissionGrant({
        expectedStoreId: f.expectedStoreId,
        executionId: root.executionId,
        offers: [fixtureGrant('extra.effect', commandDigest)],
      }),
    ).toBeNull();
    await answer(root, 'same_command');
    await f.done();
    expect(effects).toEqual([a.sessionId, a.sessionId, 's']);
    expect((await grants('s')).items).toHaveLength(1);
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: 'second-child',
      sessionId: 's',
      request: { kind: 'run.start', content: 'delegate to a new sibling' },
    });
    const b = await pending();
    expect(b.sessionId).not.toBe(a.sessionId);
    expect(b.sessionId).not.toBe('s');
    expect(effects).toEqual([a.sessionId, a.sessionId, 's']);
    expect((await grants(b.sessionId)).items).toHaveLength(0);
    expect(
      await f.store.getPermissionGrant({
        expectedStoreId: f.expectedStoreId,
        executionId: b.executionId,
        offers: [fixtureGrant('extra.effect', commandDigest)],
      }),
    ).toBeNull();
    await answer(b, 'approve_once');
    const nextB = await pending();
    expect(nextB.sessionId).toBe(b.sessionId);
    expect(nextB.id).not.toBe(b.id);
    expect(effects).toEqual([a.sessionId, a.sessionId, 's', b.sessionId]);
    expect((await grants(b.sessionId)).items).toHaveLength(0);
    await answer(nextB, 'approve_once');
    await f.runtime.waitForCommand('second-child', { timeoutMs: 7000 });
    expect(effects).toEqual([a.sessionId, a.sessionId, 's', b.sessionId, b.sessionId]);
    expect((await grants(a.sessionId)).items).toHaveLength(1);
    expect((await grants('s')).items).toHaveLength(1);
    expect((await grants(b.sessionId)).items).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 15000);

for (const change of ['grants', 'commandDigest'] as const) {
  test(`child policy revision binds changed ${change} before grant reuse`, async () => {
    let effects = 0;
    const extra = module([
      tool('extra.effect', async () => {
        effects++;
        return { outcome: 'succeeded', content: 'one harmless effect' };
      }),
    ]);
    const policy: Permissions = {
      async reuseRevision(_request, capability, candidate, decision) {
        const binding = decision.grantOffers
          ?.find((offer) => offer.scopeDigest === candidate.scopeDigest)
          ?.policyBindings.find(
            (binding) => binding.capability.definitionId === capability.definitionId,
          );
        return binding ? { reuseRevision: binding.reuseRevision } : null;
      },
      async authorize(request: AuthorizationRequest) {
        if (request.definitionId !== 'extra.effect') return { allowed: true, revision: 'allowed' };
        return commandApproval(
          effects > 0 && change === 'grants' ? ['approve_once'] : ['approve_once', 'same_command'],
          effects > 0 && change === 'commandDigest' ? 'b'.repeat(64) : commandDigest,
        );
      },
    };
    const f = await fixture(
      configuration(
        createFixedModel([call('extra.effect'), call('extra.effect'), [finish]]),
        extra,
        { permissions: { ...policy } },
      ),
      extra,
      { permissions: policy },
    );
    const pending = () =>
      fact(
        async () =>
          (
            await f.runtime.listInteractions({
              expectedStoreId: f.expectedStoreId,
              sessionId: 's',
              state: 'pending',
            })
          ).interactions[0],
      );
    try {
      await f.submit();
      const first = await pending();
      await f.runtime.answerInteraction({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        commandId: 'answer-first',
        presentationSessionId: 's',
        interactionId: first.id,
        expectedRevision: first.revision,
        answer: {
          kind: 'approval',
          decision: 'approve',
          optionId: fixtureScopeOption(first.request),
        },
      });
      const second = await pending();
      expect(effects).toBe(1);
      expect(second.sessionId).toBe(first.sessionId);
      expect(second.id).not.toBe(first.id);
      expect(second.policyRevision).not.toBe(first.policyRevision);
      expect(
        (second.request as { options: { kind: string; scope?: unknown }[] }).options.map(
          (option) => option.kind,
        ),
      ).toEqual(change === 'grants' ? ['once'] : ['once', 'scope']);
      if (change === 'commandDigest')
        expect((second.request as { options: { scope?: unknown }[] }).options[1]!.scope).toBe(
          'b'.repeat(64),
        );
      await f.runtime.answerInteraction({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        commandId: 'answer-second',
        presentationSessionId: 's',
        interactionId: second.id,
        expectedRevision: second.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      await f.done();
      expect(effects).toBe(2);
    } finally {
      await f.close();
    }
  }, 10000);
}

test('a child grant cannot authorize another Agent level and still applies to its own work', async () => {
  const effects: string[] = [];
  const nestedRejections: string[] = [];
  const extra = module([
    tool('extra.effect', async (_input, context) => {
      effects.push(context.sessionId);
      return { outcome: 'succeeded', content: 'one harmless effect' };
    }),
    tool('extra.delegate', async (_input, context) => {
      try {
        await context.operations.ensure({
          key: 'grandchild',
          request: { kind: 'agent', configurationId: 'grandchild', input: { content: 'nested' } },
        });
        return { outcome: 'succeeded', content: 'Another Agent level was accepted.' };
      } catch (error) {
        if (!(error instanceof AgentError)) throw error;
        nestedRejections.push(error.code);
        return {
          outcome: 'failed',
          content: 'Only the main Agent can create collaborators. Continue the assigned work.',
        };
      }
    }),
  ]);
  const child = configuration(
    createFixedModel([
      call('extra.effect'),
      call('extra.delegate'),
      call('extra.effect'),
      [finish],
    ]),
    extra,
    { permissions: commandPolicy(commandApproval()) },
  );
  const grandchildModel = createFixedModel([call('extra.effect'), call('extra.effect'), [finish]]);
  const grandchild = configuration(grandchildModel, extra, {
    id: 'grandchild',
    permissions: commandPolicy(commandApproval()),
  });
  const f = await fixture(child, extra, {
    permissions: commandPolicy(commandApproval()),
    childConfigurations: [child, grandchild],
  });
  const pending = () =>
    fact(
      async () =>
        (
          await f.runtime.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions[0],
    );
  const answer = (card: InteractionRecord) =>
    f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: `answer-${card.id}`,
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: fixtureScopeOption(card.request) },
    });
  try {
    await f.submit();
    const first = await pending();
    await answer(first);
    await f.done();
    expect(nestedRejections).toEqual(['child_agent_creation_denied']);
    expect(grandchildModel.requests).toHaveLength(0);
    expect(
      (await f.store.listExecutions(first.sessionId)).filter((row) => row.childSessionId),
    ).toEqual([]);
    expect(effects).toEqual([first.sessionId, first.sessionId]);
    expect(
      (
        await f.runtime.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          state: 'pending',
        })
      ).interactions,
    ).toEqual([]);
    for (const sessionId of [first.sessionId, 's']) {
      const grants = await f.runtime.listPermissionGrants({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        sessionId,
      });
      expect(grants.items).toHaveLength(sessionId === 's' ? 0 : 1);
      expect(grants.items.every((item) => item.grant.sessionId === sessionId)).toBe(true);
    }
  } finally {
    await f.close();
  }
}, 15000);

for (const reviewSide of ['parent', 'child'] as const) {
  for (const mandatory of [false, true]) {
    test(`child session approval respects ${reviewSide} policy, mandatory=${mandatory}`, async () => {
      let effects = 0;
      const extra = module([
        tool('extra.effect', async () => {
          effects++;
          return { outcome: 'succeeded', content: 'one harmless effect' };
        }),
      ]);
      const review = createFixedModel(
        Array.from({ length: 2 }, () => [
          {
            type: 'text_delta' as const,
            text: JSON.stringify({ decision: 'approve_once', reason: 'Within task scope' }),
          },
          finish,
        ]),
      );
      const automatic = createPermissionPolicy({
        readPolicy: (request) => ({
          mode: 'auto',
          workspaceTrust: true,
          revision: 'review-policy',
          allowed: [
            {
              kind: request.kind,
              definitionId: request.definitionId,
              definitionVersion: request.definitionVersion,
            },
          ],
        }),
        describeCapability: (request) => ({
          kind: request.kind,
          definitionId: request.definitionId,
          definitionVersion: request.definitionVersion,
          revision: 'effect-capability',
          hardAllowed: true,
          safeRead: false,
          effects: ['external'],
          commandDigest,
          grantOffers: [fixtureGrant('extra.effect', commandDigest)],
        }),
      });
      const policy = (side: 'parent' | 'child'): Permissions => ({
        async reuseRevision(request, capability, candidate, decision) {
          if (mandatory) return null;
          if (side === reviewSide)
            return automatic.reuseRevision?.(request, capability, candidate, decision) ?? null;
          const binding = decision.grantOffers
            ?.find((offer) => offer.scopeDigest === candidate.scopeDigest)
            ?.policyBindings.find(
              (binding) => binding.capability.definitionId === capability.definitionId,
            );
          return binding ? { reuseRevision: binding.reuseRevision } : null;
        },
        async authorize(request) {
          if (request.definitionId !== 'extra.effect')
            return { allowed: true, revision: 'allowed' };
          if (side === reviewSide && !mandatory) return automatic.authorize(request);
          return commandApproval();
        },
      });
      const f = await fixture(
        configuration(
          createFixedModel([call('extra.effect'), call('extra.effect'), [finish]]),
          extra,
          {
            permissions: policy('child'),
          },
        ),
        extra,
        { permissions: policy('parent') },
      );
      const pending = () =>
        fact(
          async () =>
            (
              await f.runtime.listInteractions({
                expectedStoreId: f.expectedStoreId,
                sessionId: 's',
                state: 'pending',
              })
            ).interactions[0],
        );
      const answer = (card: InteractionRecord) =>
        f.runtime.answerInteraction({
          expectedStoreId: f.expectedStoreId,
          subjectId: 'owner',
          commandId: `answer-${card.id}`,
          presentationSessionId: 's',
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: {
            kind: 'approval',
            decision: 'approve',
            optionId: mandatory ? 'once' : fixtureScopeOption(card.request),
          },
        });
      try {
        await f.submit();
        const first = await pending();
        expect(effects).toBe(0);
        expect(review.requests).toHaveLength(0);
        expect(first.request).not.toHaveProperty('approvalPresentation');
        expect(
          (first.request as { options: { kind: string }[] }).options.map((option) => option.kind),
        ).toEqual(mandatory ? ['once'] : ['once', 'scope']);
        await answer(first);
        if (mandatory) {
          const second = await pending();
          expect(effects).toBe(1);
          expect(second.id).not.toBe(first.id);
          expect(review.requests).toHaveLength(0);
          expect(second.request).not.toHaveProperty('approvalPresentation');

          expect((second.request as { options: { kind: string }[] }).options[0]!.kind).toBe('once');
          await answer(second);
        }
        await f.done();
        expect(effects).toBe(2);
        expect(review.requests).toHaveLength(0);
        const reviewers = (await f.store.listExecutions(f.refs[0]!.childSessionId!)).filter(
          (execution) => execution.kind === 'model' && execution.runId === null,
        );
        expect(reviewers).toHaveLength(0);
      } finally {
        await f.close();
      }
    }, 10000);
  }
}

test('additional-only child modules and sources persist their own namespace; static lease survives successive children until close', async () => {
  let writes = 0,
    disposals = 0,
    captures = 0;
  const extra = module([
    tool('extra.write', async (_input, context) => {
      await context.records.write({
        key: 'child',
        contentType: 'fixture.child',
        contentVersion: 1,
        value: { actual: ++writes },
        expectedRevision: null,
      });
      return { outcome: 'succeeded', content: 'actual child record' };
    }),
  ]);
  const child = createFixedModel([call('extra.write'), [finish], call('extra.write'), [finish]]);
  const configured = configuration(child, extra, {
    async dispose() {
      disposals++;
    },
    sources: {
      async capture(request) {
        captures++;
        return [
          {
            id: 'child-source',
            kind: 'fixture',
            scope: request.sessionId,
            digest: 'fixed',
            content: 'child-only source',
          },
        ];
      },
    },
  });
  const f = await fixture(configured, extra);
  configured.sources!.capture = async () => [];
  try {
    await f.submit();
    await f.done();
    expect(writes).toBe(1);
    expect(disposals).toBe(0);
    const ref = f.refs[0]!;
    expect(
      (
        await f.store.getExtensionRecord({
          sessionId: ref.childSessionId!,
          extensionId: 'extra',
          key: 'child',
        })
      )?.value,
    ).toEqual({ actual: 1 });
    expect(
      await f.store.getExtensionRecord({ sessionId: 's', extensionId: 'extra', key: 'child' }),
    ).toBeNull();
    expect(child.requests[0]!.messages.some((m) => m.content === 'child-only source')).toBe(true);
    expect(
      f.parent.requests.every((r) => r.messages.every((m) => m.content !== 'child-only source')),
    ).toBe(true);
    const before = captures;
    await f.runtime.getView(ref.childSessionId!);
    expect(captures).toBe(before);
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      commandId: 'again',
      sessionId: 's',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'New task: second child' },
    });
    const command = await f.runtime.waitForCommand('again', { timeoutMs: 5000 });
    expect(command).toMatchObject({
      status: 'applied',
      request: { kind: 'run.start', content: 'New task: second child' },
    });
    const receipt = command.receipt as { runId: string };
    expect(command.receipt).toEqual({ runId: receipt.runId });
    expect(await f.store.getRun(receipt.runId)).toMatchObject({
      status: 'completed',
      originCommandId: command.id,
      rootWorkCommandId: command.id,
      rootWorkSeq: command.seq,
    });
    expect(f.parent.requests).toHaveLength(4);
    expect(child.requests).toHaveLength(4);
    expect(await f.store.getExecution(f.parent.requests[2]!.requestId)).toMatchObject({
      runId: receipt.runId,
      originCommandId: command.id,
      status: 'succeeded',
    });
    expect(
      f.parent.requests[2]!.messages.find((m) => m.content === 'New task: second child')?.sourceIds,
    ).toEqual([command.id]);
    expect(writes).toBe(2);
    expect(f.refs).toHaveLength(2);
    expect(disposals).toBe(0);
  } finally {
    await f.close();
  }
  expect(disposals).toBe(1);
});

for (const mode of [
  'deny',
  'ask',
  'dual_ask',
  'dual_review',
  'ask_review',
  'ask_review_fallback',
] as const) {
  test(`parent/child permission intersection ${mode} preserves both exact policies`, async () => {
    let effects = 0,
      held = 0;
    const extra = module([
      {
        ...tool('extra.effect', async () => {
          effects++;
          expect(held).toBe(0);
          return { outcome: 'succeeded', content: 'harmless effect' };
        }),
        resources: { slot: 'process', serial: { scope: 'workspace', key: 'exact-child' } },
      },
    ]);
    const child = createFixedModel([call('extra.effect'), [finish]]);
    const review = createFixedModel([
      [
        {
          type: 'text_delta',
          text: JSON.stringify({
            decision: mode === 'ask_review_fallback' ? 'ask_user' : 'approve_once',
            reason: 'both exact policies',
          }),
        },
        finish,
      ],
    ]);
    const decisions = (side: 'parent' | 'child'): Permissions => ({
      async authorize(request) {
        if (request.definitionId !== 'extra.effect')
          return { allowed: true, revision: `${side}-allow` };
        if (mode === 'deny' && side === 'parent')
          return { allowed: false, revision: 'parent-deny', reason: 'parent restricted' };
        if (
          mode === 'dual_ask' ||
          ((mode === 'ask' || mode === 'ask_review' || mode === 'ask_review_fallback') &&
            side === 'parent')
        )
          return {
            allowed: false,
            revision: 'parent-ask',
            approval: {
              ...(mode === 'ask_review' || mode === 'ask_review_fallback'
                ? {
                    options: approvalOptions([fixtureGrant('extra.effect', commandDigest)]),
                  }
                : {}),
              request: { requires: `${side} human`, exact: request.input },
            },
          };
        if (
          mode === 'dual_review' ||
          ((mode === 'ask_review' || mode === 'ask_review_fallback') && side === 'child')
        )
          return {
            allowed: false,
            revision: `${side}-review`,
            check: { request: { requires: `${side} reviewer`, exact: request.input } },
          };
        return { allowed: true, revision: `${side}-full` };
      },
    });
    const f = await fixture(
      configuration(child, extra, {
        permissions: decisions('child'),
      }),
      extra,
      {
        permissions: decisions('parent'),
        workspaceSerialLocks: {
          async acquire() {
            held++;
            let released = false;
            return () => {
              if (!released) {
                released = true;
                held--;
              }
            };
          },
        },
      },
    );
    try {
      await f.submit();
      if (mode === 'ask' || mode === 'dual_ask') {
        const card = await fact(
          async () =>
            (
              await f.runtime.listInteractions({
                expectedStoreId: f.expectedStoreId,
                sessionId: 's',
                state: 'pending',
              })
            ).interactions[0],
        );

        expect(effects).toBe(0);
        expect(held).toBe(0);
        expect(card.presentationSessionId).toBe('s');
        if (mode === 'dual_ask') {
          expect(JSON.stringify(card.request)).toContain('parent human');
          expect(JSON.stringify(card.request)).toContain('child human');
        }
        expect(review.requests).toHaveLength(0);
        await f.runtime.answerInteraction({
          expectedStoreId: f.expectedStoreId,
          commandId: 'answer',
          presentationSessionId: 's',
          interactionId: card.id,
          expectedRevision: card.revision,
          subjectId: 'owner',
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      }
      await f.done();
      const denied = mode === 'deny' || mode.includes('review');
      expect(effects).toBe(denied ? 0 : 1);
      expect(held).toBe(0);
      expect(review.requests).toEqual([]);
      const childSession = f.refs[0]!.childSessionId!;
      const effect = (await f.store.listExecutions(childSession)).find(
        (e) => e.definitionId === 'extra.effect',
      )!;
      expect(effect.status).toBe(denied ? 'failed' : 'succeeded');
      if (mode.includes('review')) {
        expect(effect.interactionBinding).toBeNull();
        expect(effect.authorization?.check).toBeUndefined();
        expect((await f.store.getExecution(effect.id))?.result).toMatchObject({
          details: { reason: 'authorization_check_unavailable' },
        });
      }
    } finally {
      await f.close();
    }
  }, 10000);
}

test('fresh trusted child configuration may use parent actual Step v2, while its declared v1 cannot expand that captured catalogue', async () => {
  let writes = 0,
    resolves = 0,
    disposals = 0;
  const v1 = module([
    tool('extra.write', async () => ({ outcome: 'succeeded', content: 'old must not execute' })),
  ]);
  const v2 = module(
    [
      tool(
        'extra.write',
        async (_input, context) => {
          await context.records.write({
            key: 'v2',
            contentType: 'fixture.v2',
            contentVersion: 1,
            expectedRevision: null,
            value: { version: '2' },
          });
          writes++;
          return { outcome: 'succeeded', content: 'v2' };
        },
        '2',
      ),
    ],
    '2',
  );
  const child = createFixedModel([call('extra.write'), [finish]]);
  const dynamicParent = createFixedModel([call('fixture.delegate'), [finish]]);
  const f = await fixture(configuration(child, v1), v1, {
    resolveRunConfiguration: async () => ({
      model: dynamicParent,
      modelId: 'parent',
      extensions: [v1],
      snapshot: {},
      readStepCapabilities: async () => ({ extensions: [v2], snapshot: { catalogue: '2' } }),
    }),
    async resolveChildRunConfiguration(input) {
      resolves++;
      expect(Object.isFrozen(input.parentExecution)).toBe(true);
      expect(Object.isFrozen(input.workspace)).toBe(true);
      expect(input.workspace.id).toBe(input.parentSession.workspaceId);
      expect(input.workspace.rootUri).toStartWith('file://');
      expect(['dispatching', 'running']).toContain(input.parentExecution.status);
      return {
        model: child,
        modelId: 'child',
        extensions: [v2],
        toolIds: ['extra.write'],
        snapshot: { fresh: '2' },
        async dispose() {
          disposals++;
        },
      };
    },
  });
  try {
    await f.submit();
    await f.done();
    expect(writes).toBe(1);
    expect(resolves).toBe(1);
    expect(disposals).toBe(1);
    const models = (await f.store.listExecutions(f.refs[0]!.childSessionId!)).filter(
      (e) => e.kind === 'model',
    );
    expect(models[0]!.decisionSource).toMatchObject({
      toolBindings: [{ id: 'extra.write', version: '2', extensionId: 'extra' }],
    });
  } finally {
    await f.close();
  }
  const denied = await fixture(
    configuration(createFixedModel([call('extra.write'), [finish]]), v1),
    v2,
  );
  try {
    await denied.submit();
    await denied.done();
    expect(denied.refs).toHaveLength(0);
    expect(
      (await denied.store.listExecutions('s')).find((e) => e.definitionId === 'fixture.delegate')!
        .result,
    ).toMatchObject({ outcome: 'failed', content: 'child_tool_scope_exceeds_parent' });
  } finally {
    await denied.close();
  }
});

for (const lease of ['static', 'fresh'] as const) {
  test(`background ordinary child Job retains its ${lease} binding through parent completion`, async () => {
    const started = gate(),
      terminal = gate();
    let disposed = 0,
      starts = 0;
    let jobRef: OperationRef | undefined;
    const launch = tool('extra.launch', async (_input, context) => {
      jobRef = await context.operations.ensure({
        key: 'background',
        cancellation: 'detached',
        request: { kind: 'job', definitionId: 'extra.job', definitionVersion: '1', input: {} },
      });
      return { outcome: 'succeeded', content: 'launched' };
    });
    const extra: Extension = {
      ...module([launch]),
      jobs: [
        {
          id: 'extra.job',
          version: '1',
          description: 'bounded background',
          inputSchema: { type: 'object' },
          async start() {
            starts++;
            started.release();
            return { reference: { actual: true } };
          },
          async *observe(): AsyncIterable<JobEvent> {
            await terminal.promise;
            yield {
              type: 'terminal',
              result: { outcome: 'succeeded', content: 'job actual terminal' },
              supervision: 'ended',
            };
          },
          async cancel() {
            terminal.release();
            return { status: 'stopped' };
          },
          async dispose() {},
        },
      ],
    };
    const child = createFixedModel([call('extra.launch'), [finish]]);
    const dispose = async () => {
      disposed++;
    };
    const f = await fixture(
      configuration(child, extra, lease === 'static' ? { dispose } : {}),
      extra,
      lease === 'fresh'
        ? { resolveChildRunConfiguration: async () => configuration(child, extra, { dispose }) }
        : {},
    );
    try {
      await f.submit();
      await started.promise;
      await f.done();
      expect((await f.store.getView('s')).runs[0]!.status).toBe('completed');
      expect((await f.store.getView(f.refs[0]!.childSessionId!)).runs[0]!.status).toBe('completed');
      expect((await f.store.getExecution(f.refs[0]!.executionId!))!.status).toBe('succeeded');
      expect(disposed).toBe(0);
      expect(starts).toBe(1);
      expect((await f.store.getExecution(jobRef!.executionId!))?.status).toBe('running');
      terminal.release();
      await fact(async () =>
        (await f.store.getExecution(jobRef!.executionId!))?.status === 'succeeded'
          ? true
          : undefined,
      );
      if (lease === 'fresh') await fact(async () => (disposed === 1 ? true : undefined));
      expect(disposed).toBe(lease === 'fresh' ? 1 : 0);
    } finally {
      terminal.release();
      await f.close();
    }
    expect(disposed).toBe(1);
  }, 10000);
}

test('runless ordinary operation Tool retains the actual parent Step restriction instead of falling back to global grants', async () => {
  let blocked = 0,
    childCalls = 0;
  const secret = tool('extra.secret', async () => {
    childCalls++;
    return { outcome: 'succeeded', content: 'must not run' };
  });
  const relay = tool('extra.relay', async (_input, context) => {
    const current = await context.getExecution(context.executionId);
    if (current?.runId === null) {
      try {
        await context.operations.ensure({
          key: 'forbidden-child',
          request: { kind: 'agent', configurationId: 'child', input: { content: 'cannot expand' } },
        });
      } catch (error) {
        if (!(error instanceof AgentError) || error.code !== 'child_tool_scope_exceeds_parent')
          throw error;
        blocked++;
        return { outcome: 'failed', content: error.code };
      }
      return { outcome: 'succeeded', content: 'unexpected child' };
    }
    const ref = await context.operations.ensure({
      key: 'runless-relay',
      request: { kind: 'tool', definitionId: 'extra.relay', definitionVersion: '1', input: {} },
    });
    const result = await context.operations.wait(ref, { signal: context.signal, timeoutMs: 4000 });
    expect(result.result).toMatchObject({
      outcome: 'failed',
      content: 'child_tool_scope_exceeds_parent',
    });
    return { outcome: 'succeeded', content: 'runless restriction observed' };
  });
  const extra = module([relay, secret]);
  const parent = createFixedModel([call('extra.relay'), [finish]]);
  const child = createFixedModel([call('extra.secret'), [finish]]);
  const f = await fixture(configuration(child, extra, { toolIds: ['extra.secret'] }), extra, {
    resolveRunConfiguration: async () => ({
      model: parent,
      modelId: 'parent',
      extensions: [extra],
      toolIds: ['extra.relay'],
      snapshot: { restricted: true },
    }),
  });
  try {
    await f.submit();
    await f.done();
    expect(blocked).toBe(1);
    expect(childCalls).toBe(0);
    expect(child.requests).toHaveLength(0);
    expect((await f.store.getView('s')).runs[0]!.status).toBe('completed');
    const runless = (await f.store.listExecutions('s')).find(
      (e) => e.kind === 'tool' && e.runId === null,
    )!;
    expect(runless.result).toMatchObject({
      outcome: 'failed',
      content: 'child_tool_scope_exceeds_parent',
    });
    expect(await f.store.listSessions()).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('concurrent identical child ensure creates one carrier and releases the losing fresh binding without replay', async () => {
  const bothResolved = gate();
  let resolves = 0,
    disposals = 0,
    effects = 0;
  const extra = module([
    tool('extra.ensure', async (_input, context) => {
      const ensure = () =>
        context.operations.ensure({
          key: 'same',
          request: { kind: 'agent', configurationId: 'child', input: { content: 'one child' } },
        });
      const [first, second] = await Promise.all([ensure(), ensure()]);
      expect(first).toEqual(second);
      await context.operations.wait(first!, { signal: context.signal, timeoutMs: 5000 });
      expect(disposals).toBe(2);
      return { outcome: 'succeeded', content: 'one actual child' };
    }),
    tool('extra.effect', async () => {
      effects++;
      return { outcome: 'succeeded', content: 'one effect' };
    }),
  ]);
  const child = createFixedModel([call('extra.effect'), [finish]]),
    parent = createFixedModel([call('extra.ensure'), [finish]]);
  const f = await fixture(configuration(child, extra, { toolIds: ['extra.effect'] }), extra, {
    resolveRunConfiguration: async () => ({
      model: parent,
      modelId: 'parent',
      extensions: [extra],
      snapshot: {},
    }),
    async resolveChildRunConfiguration() {
      if (++resolves === 2) bothResolved.release();
      await bothResolved.promise;
      return configuration(child, extra, {
        toolIds: ['extra.effect'],
        async dispose() {
          disposals++;
        },
      });
    },
  });
  try {
    await f.submit();
    await f.done();
    expect(resolves).toBe(2);
    expect(disposals).toBe(2);
    expect(effects).toBe(1);
    expect(child.requests).toHaveLength(2);
    expect((await f.store.listExecutions('s')).filter((e) => e.kind === 'job')).toHaveLength(1);
    const carrier = (await f.store.listExecutions('s')).find((e) => e.kind === 'job')!;
    expect((await f.store.getSession(carrier.childSessionId!))!.parentSessionId).toBe('s');
    expect((await f.store.getView('s')).runs[0]!.status).toBe('completed');
  } finally {
    bothResolved.release();
    await f.close();
  }
  expect(disposals).toBe(2);
});

test('a child Step policy refresh remains intersected with the captured parent denial', async () => {
  let effects = 0,
    refreshed = 0;
  const extra = module([
    tool('extra.effect', async () => {
      effects++;
      return { outcome: 'succeeded', content: 'must not execute' };
    }),
  ]);
  const parentPolicy: Permissions = {
    async authorize(request) {
      return request.definitionId === 'extra.effect'
        ? { allowed: false, revision: 'parent-ceiling', reason: 'parent_forbids_effect' }
        : { allowed: true, revision: 'parent-ceiling' };
    },
  };
  const f = await fixture(
    configuration(createFixedModel([call('extra.effect'), [finish]]), extra, {
      permissions: allow,
      async readStepCapabilities() {
        refreshed++;
        return {
          extensions: [extra],
          toolIds: ['extra.effect'],
          permissions: allow,
          snapshot: { selected: 'child-allows' },
        };
      },
    }),
    extra,
    { permissions: parentPolicy },
  );
  try {
    await f.submit();
    await f.done();
    expect(refreshed).toBeGreaterThan(0);
    expect(f.refs).toHaveLength(1);
    expect(effects).toBe(0);
    const execution = (await f.store.listExecutions(f.refs[0]!.childSessionId!)).find(
      (e) => e.definitionId === 'extra.effect',
    );
    expect(execution!.status).toBe('failed');
    expect(execution!.result).toMatchObject({
      details: { adapterAttempted: false, reason: 'parent_forbids_effect' },
    });
  } finally {
    await f.close();
  }
});

function legacyIssuer() {
  const current = grants.approvalOptions;
  return spyOn(grants, 'approvalOptions').mockImplementation((offers = []) => {
    const old = offers.find(
      (o) => o.contractId === 'builtin.files.read-slot' && grants.grantTask(o),
    );
    return old
      ? [...current(), { ...old, kind: 'scope' as const, optionId: 'scope-' + old.scopeDigest }]
      : current(offers);
  });
}
function childReadPolicy(): Permissions {
  const candidate = {
    ruleId: 'builtin.files.read',
    contractId: 'builtin.files.read-slot',
    scope: { path: '/fixture', parent: 'direct', workspace: 'fixture' },
    bindings: [{ kind: 'tool' as const, definitionId: 'files.read', definitionVersion: '5' }],
    presentation: { label: '本会话内允许读取此文件', details: ['fixture'] },
  };
  const check = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'accept_edits',
      workspaceTrust: true,
      revision: 'fixture',
      controlReads: [{ kind: 'permission.mode', scope: 'session:s', revision: '0' }],
      allowed: candidate.bindings,
    }),
    describeCapability: () => ({
      ...candidate.bindings[0]!,
      revision: 'fixture',
      hardAllowed: true,
      safeRead: false,
      effects: ['external'],
      grantOffers: [{ ...candidate, scopeDigest: grantScopeDigest(candidate) }],
    }),
  });
  return {
    ...check,
    authorize: async (request) =>
      request.definitionId === 'files.read'
        ? check.authorize(request)
        : { allowed: true, revision: 'allowed' },
  };
}

const lookupId = `mcp.fixture.${'a'.repeat(32)}`;
const lookupVersion = 'b'.repeat(64);
for (const issuer of ['parent', 'child', 'once'] as const)
  test(`file consent for concurrent and later direct readers: ${issuer}`, async () => {
    const count = issuer === 'once' ? 3 : 10;
    const effects: string[] = [];
    const extra = module([
      tool('task.spawn', async (_, context) => {
        await Promise.all(
          Array.from({ length: count }, async (_, index) => {
            const ref = await context.operations.ensure({
              key: 'reader-' + context.executionId + '-' + index,
              request: { kind: 'agent', configurationId: 'general', input: { content: 'read' } },
            });
            await context.operations.wait(ref, { signal: context.signal, timeoutMs: 12000 });
          }),
        );
        return { outcome: 'succeeded', content: 'done' };
      }),
      {
        ...tool(
          'files.read',
          async (_, context) => {
            effects.push(context.sessionId);
            return { outcome: 'succeeded', content: 'read' };
          },
          '5',
        ),
        inputSchema: {
          type: 'object',
          properties: { offset: { type: 'integer' } },
          additionalProperties: false,
        },
      },
    ]);
    const readAt = (offset: number) =>
      call('files.read').map((event) =>
        event.type === 'tool_call'
          ? { ...event, arguments: JSON.stringify({ offset: issuer === 'once' ? 0 : offset }) }
          : event,
      );
    const child = createFixedModel(
      Array.from({ length: 2 }, (_, batch) => [
        ...Array.from({ length: count }, (_, i) => readAt(batch * count + i + 1)),
        ...Array.from({ length: count }, () => [finish]),
      ]).flat(),
    );
    const reads = readAt(0);
    const spawn = call('task.spawn');
    const parent = createFixedModel(
      issuer === 'parent'
        ? [reads, spawn, call('task.spawn'), [finish]]
        : [spawn, call('task.spawn'), reads, [finish]],
    );
    const f = await fixture(
      configuration(child, extra, { id: 'general', toolIds: ['files.read'] }),
      extra,
      {
        maxConcurrentSubagents: count,
        permissions: childReadPolicy(),
        resolveRunConfiguration: async () => ({
          model: parent,
          modelId: 'parent',
          extensions: [extra],
          snapshot: {},
        }),
      },
    );
    try {
      await f.submit();
      const principal = { expectedStoreId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
      const card = await fact(async () => {
        const { interactions } = await f.runtime.listInteractions({
          ...principal,
          state: 'pending',
        });
        return interactions.length === (issuer === 'parent' ? 1 : count)
          ? interactions[0]
          : undefined;
      });
      const choices = (
        card.request as { options: { optionId: string; presentation: { label: string } }[] }
      ).options;
      expect(choices.map((o) => o.presentation.label)).toEqual(['允许一次', '允许后续执行']);
      expect(choices[1]!.optionId).toMatch(/^family-/);
      if (issuer === 'once') {
        const answer = {
          ...principal,
          commandId: 'single',
          presentationSessionId: 's',
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval' as const, decision: 'approve' as const, optionId: 'once' },
        };
        await f.runtime.answerInteraction(answer);
        await fact(async () => (effects.length === 1 ? true : undefined));
        const remaining = (await f.runtime.listInteractions({ ...principal, state: 'pending' }))
          .interactions;
        expect(remaining).toHaveLength(2);
        await f.runtime.answerInteraction({
          ...answer,
          commandId: 'deny',
          interactionId: remaining[0]!.id,
          expectedRevision: remaining[0]!.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
        await f.done();
        expect(effects).toHaveLength(1);
        expect((await f.store.listPermissionGrants(principal)).items).toHaveLength(0);
        return;
      }
      await f.runtime.answerInteraction({
        ...principal,
        commandId: 'answer',
        presentationSessionId: 's',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: choices[1]!.optionId },
      });
      await f.runtime.waitForCommand('work', { timeoutMs: 15000 });
      expect(new Set(effects).size).toBe(2 * count + 1);
      expect(effects).toHaveLength(2 * count + 1);
      expect((await f.store.listPermissionGrants(principal)).items).toHaveLength(1);
      const rows = (await f.runtime.listInteractions({ ...principal, state: 'answered' }))
        .interactions;
      expect(rows).toHaveLength(2 * count + 1);
      expect(new Set(rows.map((row) => row.inputDigest)).size).toBe(2 * count + 1);
      expect(rows.every((row) => row.acceptedDecisionRevision)).toBe(true);
    } finally {
      await f.close();
    }
  }, 20000);

test('a named application Job inherits an approved Tool owner session across direct agents', async () => {
  const cap = { kind: 'job' as const, definitionId: 'shell.command', definitionVersion: '1' };
  const app = 'Calculator';
  const check = createPermissionPolicy({
    readPolicy: () => ({
      workspaceTrust: true,
      mode: 'accept_edits',
      revision: 'gui',
      allowed: [cap],
    }),
    describeCapability: () => ({
      ...cap,
      revision: 'gui',
      hardAllowed: true,
      safeRead: false,
      effects: ['process', 'external'],
      requiresApproval: true,
      guiSession: 'computer.execute',
      guiTarget: { app, identity: 'a'.repeat(64) },
      desktopApplication: 'b'.repeat(64),
      macosGuiShell: true,
      executionScope: { filesystem: 'full_access', network: 'internet' },
    }),
  });
  const permissions: Permissions = {
    ...check,
    authorize: async (r) =>
      r.kind === 'job' && r.definitionId === cap.definitionId
        ? check.authorize(r)
        : { allowed: true, revision: 'allowed' },
  };
  const sessions: string[] = [];
  const extra: Extension = {
    ...module([
      tool('task.spawn', async (_, context) => {
        const ref = await context.operations.ensure({
          key: 'gui-agent',
          request: { kind: 'agent', configurationId: 'general', input: { content: 'status' } },
        });
        await context.operations.wait(ref, { signal: context.signal, timeoutMs: 8000 });
        return { outcome: 'succeeded', content: 'done' };
      }),
      tool('computer.execute', async (_, context) => {
        const ref = await context.operations.ensure({
          key: 'status-' + context.executionId,
          request: { ...cap, input: { gui: app, command: 'status' } },
        });
        await context.operations.wait(ref, { signal: context.signal, timeoutMs: 8000 });
        return { outcome: 'succeeded', content: 'done' };
      }),
    ]),
    jobs: [
      {
        id: 'shell.command',
        version: '1',
        description: 'application status fixture',
        inputSchema: { type: 'object' },
        async start(_, context) {
          expect(context.dispatchAuthorization?.acceptedGrant?.scope).toMatchObject({ app });
          sessions.push(context.sessionId);
          return { reference: { started: true } };
        },
        async *observe(): AsyncIterable<JobEvent> {
          yield {
            type: 'terminal',
            result: { outcome: 'succeeded', content: 'ok' },
            supervision: 'ended',
          };
        },
        async cancel() {
          return { status: 'stopped' };
        },
        async dispose() {},
      },
    ],
  };
  const parent = createFixedModel([call('task.spawn'), call('computer.execute'), [finish]]);
  const f = await fixture(
    configuration(createFixedModel([call('computer.execute'), [finish]]), extra, {
      id: 'general',
      toolIds: ['computer.execute'],
    }),
    extra,
    {
      permissions,
      resolveRunConfiguration: async () => ({
        model: parent,
        modelId: 'parent',
        extensions: [extra],
        snapshot: {},
      }),
    },
  );
  try {
    await f.submit();
    const principal = { expectedStoreId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
    const card = await fact(
      async () =>
        (await f.runtime.listInteractions({ ...principal, state: 'pending' })).interactions[0],
    );
    expect(card.sessionId).not.toBe('s');
    const optionId = fixtureScopeOption(card.request);
    expect(optionId).toMatch(/^family-/);
    await f.runtime.answerInteraction({
      ...principal,
      commandId: 'allow-gui',
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId },
    });
    await f.done();
    expect(sessions).toEqual([card.sessionId, 's']);
    expect((await f.store.listPermissionGrants(principal)).items).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 20000);

async function groupRead() {
  const readId = 'files.read';
  const readVersion = '5';
  const hold = gate();
  const effects: string[] = [];
  const extra = module([
    tool('extra.ensure', async (_input, context) => {
      const refs = await Promise.all(
        ['child-a', 'child-b', 'child-c'].map((key) =>
          context.operations.ensure({
            key,
            request: { kind: 'agent', configurationId: 'child', input: { content: key } },
          }),
        ),
      );
      await Promise.all(
        refs.map((ref) =>
          context.operations.wait(ref, { signal: context.signal, timeoutMs: 12000 }),
        ),
      );
      return { outcome: 'succeeded', content: 'finished' };
    }),
    tool(
      readId,
      async (_input, context) => {
        effects.push(context.sessionId);
        await hold.promise;
        return { outcome: 'succeeded', content: 'read' };
      },
      readVersion,
    ),
  ]);
  const child = createFixedModel([
    call(readId),
    call(readId),
    call(readId),
    [finish],
    [finish],
    [finish],
  ]);
  const parent = createFixedModel([call('extra.ensure'), [finish]]);
  const f = await fixture(configuration(child, extra, { toolIds: [readId] }), extra, {
    permissions: childReadPolicy(),
    resolveRunConfiguration: async () => ({
      model: parent,
      modelId: 'parent',
      extensions: [extra],
      snapshot: {},
    }),
  });
  // Simulate the persisted options of the previous issuer. Production no longer creates pairs.
  const save = f.store.requestInteraction.bind(f.store);
  let first: Promise<InteractionRecord> | undefined;
  f.store.requestInteraction = async (input) => {
    if (input.definitionId !== readId) return save(input);
    if (!first) {
      first = save(input);
      return first;
    }
    const peer = await first;
    const request = input.request as { options: { kind: string; optionId: string }[] };
    const option = request.options.find((o) => o.kind === 'scope')!;
    const group = {
      root: 's',
      self: { executionId: input.executionId },
      member: { executionId: peer.executionId, sessionId: peer.sessionId },
      interactionId: peer.id,
      expectedRevision: peer.revision,
      optionId: option.optionId,
    };
    return save({
      ...input,
      request: {
        ...request,
        options: [
          ...request.options,
          { ...option, group, optionId: 'group-' + grantDigest(group) },
        ],
      },
    });
  };
  const issuer = legacyIssuer();
  try {
    await f.submit();
    const principal = { expectedStoreId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
    const cards = await fact(async () => {
      const list = (await f.runtime.listInteractions({ ...principal, state: 'pending' }))
        .interactions;
      return list.length === 3 ? list : undefined;
    });
    const choices = cards.flatMap((card) =>
      (card.request as { options: { optionId: string }[] }).options
        .filter((o) => o.optionId.startsWith('group-'))
        .map((option) => ({ card, option })),
    );
    expect(choices).toHaveLength(2);
    // Select a pair that includes the original request with no group option.
    const original = cards.find((c) => !choices.some((choice) => choice.card.id === c.id))!;
    const { card, option } = choices.find(
      ({ option }) =>
        (option as unknown as { group: { interactionId: string } }).group.interactionId ===
        original.id,
    )!;
    const answer = {
      ...principal,
      commandId: 'answer-pair',
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: {
        kind: 'approval' as const,
        decision: 'approve' as const,
        optionId: option.optionId,
      },
    };
    await f.runtime.answerInteraction(answer);
    await f.runtime.answerInteraction(answer);
    await fact(async () => (effects.length === 2 ? true : undefined));
    expect(new Set(effects).size).toBe(2);
    const directory = await f.store.listPermissionGrants(principal);
    expect(directory.items.map((x) => x.grant.sessionId).sort()).toEqual([...effects].sort());
    const remaining = (await f.runtime.listInteractions({ ...principal, state: 'pending' }))
      .interactions;
    expect(remaining).toHaveLength(1);
    expect(effects).not.toContain(remaining[0]!.sessionId);
    const stale = choices.find((choice) => choice.card.id === remaining[0]!.id)!;
    const rejected = await f.runtime
      .answerInteraction({
        ...answer,
        commandId: 'stale-pair',
        interactionId: stale.card.id,
        expectedRevision: stale.card.revision,
        answer: { ...answer.answer, optionId: stale.option.optionId },
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(rejected).toMatchObject({ code: 'interaction_revision_conflict' });
    expect(
      (await f.runtime.listInteractions({ ...principal, state: 'pending' })).interactions,
    ).toHaveLength(1);
    await f.store.clearPermissionGrants({
      ...principal,
      commandId: 'clear-group',
      ifRevision: directory.revision,
    });
    for (const sessionId of effects)
      expect((await f.store.listPermissionGrants({ ...principal, sessionId })).items).toHaveLength(
        0,
      );
    await f.runtime.answerInteraction({
      ...principal,
      commandId: 'deny-third',
      presentationSessionId: 's',
      interactionId: remaining[0]!.id,
      expectedRevision: remaining[0]!.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    hold.release();
    await f.done();
    expect(effects).toHaveLength(2);
  } finally {
    issuer.mockRestore();
    hold.release();
    await f.close();
  }
}
test(
  'legacy cards: two direct children can share only their concurrent read by explicit selection, with separate revocable permissions',
  groupRead,
  20000,
);

for (const [mode, childTool, same, parentDenial = false] of [
  ['accept_edits', lookupId, true, true],
  ['accept_edits', lookupId, true],
  ['full', lookupId, true],
  ['full', 'browser.click', true],
  ['full', 'browser.control', true],
  ['full', 'browser.click', false],
  ['full', 'browser.control', false],
] as const) {
  test(parentDenial
    ? 'MCP parent denial prevents child creation'
    : `MCP sibling denial, child ${childTool} under ${mode}, same effect ${same}`, async () => {
    const effects: string[] = [];
    const extra = module([
      tool('extra.start', async (_input, context) => {
        const ref = await context.operations.ensure({
          key: context.executionId,
          request: { kind: 'agent', configurationId: 'child', input: { content: 'read' } },
        });
        await context.operations.wait(ref, { signal: context.signal, timeoutMs: 5000 });
        return { outcome: 'succeeded', content: 'settled' };
      }),
      tool(
        lookupId,
        async (_input, context) => {
          effects.push(context.sessionId);
          return { outcome: 'succeeded', content: 'result' };
        },
        lookupVersion,
      ),
      ...(childTool === lookupId
        ? []
        : [
            tool(
              childTool,
              async (_input, context) => {
                effects.push(context.sessionId);
                return { outcome: 'succeeded', content: 'action' };
              },
              '1',
            ),
          ]),
      tool('extra.independent', async () => {
        effects.push('independent');
        return { outcome: 'succeeded', content: 'ok' };
      }),
    ]);
    const identity = {
      kind: 'tool' as const,
      definitionId: lookupId,
      definitionVersion: lookupVersion,
    };
    const browser = { kind: 'tool' as const, definitionId: childTool, definitionVersion: '1' };
    let issuer: string | undefined;
    const policy = createPermissionPolicy({
      readPolicy: (request) => {
        issuer ??= request.sessionId;
        return {
          mode: request.sessionId === issuer ? 'accept_edits' : mode,
          workspaceTrust: true,
          revision: 'fixture',
          allowed: childTool === lookupId ? [identity] : [identity, browser],
        };
      },
      describeCapability: (request) => ({
        ...(request.definitionId === lookupId
          ? { ...identity, mcpRegistration: grantDigest(request.sessionId) }
          : { ...browser, approvalExempt: 'builtin.browser' as const }),
        hardAllowed: true,
        safeRead: false,
        effects: ['external'],
        revision: 'fixture',
        mcpEffectProof: grantDigest(
          request.definitionId !== lookupId && !same
            ? 'other-resource'
            : 'same-target-and-arguments',
        ),
      }),
    });
    const parent = createFixedModel([
      call(parentDenial ? lookupId : 'extra.start'),
      call('extra.start'),
      call('extra.independent'),
      [finish],
    ]);
    const child = createFixedModel([call(lookupId), call(childTool), [finish]]);
    const f = await fixture(
      configuration(child, extra, { toolIds: [...new Set([lookupId, childTool])] }),
      extra,
      {
        permissions: {
          ...policy,
          authorize: async (request) =>
            request.definitionId === lookupId || request.definitionId === childTool
              ? policy.authorize(request)
              : { allowed: true, revision: 'allowed' },
        },
        resolveRunConfiguration: async () => ({
          model: parent,
          modelId: 'parent',
          extensions: [extra],
          snapshot: {},
        }),
      },
    );
    try {
      await f.submit();
      const principal = { expectedStoreId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
      const card = await fact(
        async () =>
          (await f.runtime.listInteractions({ ...principal, state: 'pending' })).interactions[0],
      );
      expect(card.definitionId).toBe(lookupId);
      await f.runtime.answerInteraction({
        ...principal,
        commandId: 'deny',
        presentationSessionId: 's',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
      await f.done();
      expect((await f.runtime.listInteractions(principal)).interactions).toHaveLength(1);
      const children = (await f.store.listExecutions('s')).flatMap((e) =>
        e.childSessionId ? [e.childSessionId] : [],
      );
      if (parentDenial) {
        expect(effects).toEqual([]);
        expect(parent.requests).toHaveLength(1);
        expect(children).toEqual([]);
      } else {
        expect(children).toHaveLength(2);
        expect(children[0]).toBe(card.sessionId);
        expect(effects).toEqual(same ? ['independent'] : [children[1]!, 'independent']);
        const target = (await f.store.listExecutions(children[1]!)).filter(
          (e) => e.definitionId === childTool,
        );
        expect(target).toHaveLength(1);
        expect(target[0]!.status).toBe(same ? 'failed' : 'succeeded');
        expect(target[0]!.authorization?.dispatched).toBe(!same);
      }
      expect(await f.store.getRun(card.runId!)).toMatchObject({
        status: 'cancelled',
        reason: 'approval_denied',
      });
    } finally {
      await f.close();
    }
  }, 15000);
}

test('a new turn of the same child in the same root work cannot revive the settled turn’s task grant', async () => {
  const effects: string[] = [];
  let ref: OperationRef;
  const extra = module([
    tool('extra.start', async (_input, context) => {
      ref = await context.operations.ensure({
        key: 'child-a',
        request: { kind: 'agent', configurationId: 'child', input: { content: 'read' } },
        continuation: { kind: 'agent_completion' },
      });
      await context.operations.wait(ref, { signal: context.signal, timeoutMs: 8000 });
      return { outcome: 'succeeded', content: 'finished' };
    }),
    tool('extra.continue', async (_input, context) => {
      const next = await context.operations.applyAgentCommand!({
        kind: 'follow_up',
        agentId: ref.childSessionId!,
        content: 'read again',
      });
      await context.operations.wait(next.ref, { signal: context.signal, timeoutMs: 8000 });
      return { outcome: 'succeeded', content: 'finished' };
    }),
    tool(
      'files.read',
      async (_input, context) => {
        effects.push(context.sessionId);
        return { outcome: 'succeeded', content: 'read' };
      },
      '5',
    ),
  ]);
  const child = createFixedModel([call('files.read'), [finish], call('files.read'), [finish]]);
  const parent = createFixedModel([call('extra.start'), call('extra.continue'), [finish]]);
  const f = await fixture(configuration(child, extra, { toolIds: ['files.read'] }), extra, {
    permissions: childReadPolicy(),
    resolveRunConfiguration: async () => ({
      model: parent,
      modelId: 'parent',
      extensions: [extra],
      snapshot: {},
    }),
  });
  const issuer = legacyIssuer();
  try {
    await f.submit();
    const principal = { expectedStoreId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
    const pending = () =>
      fact(
        async () =>
          (await f.runtime.listInteractions({ ...principal, state: 'pending' })).interactions[0],
      );
    const first = await pending();
    const selected = (
      first.request as { options: { optionId: string; scope?: { task?: unknown } }[] }
    ).options.find((o) => o.scope?.task)!;
    await f.runtime.answerInteraction({
      ...principal,
      commandId: 'allow-first',
      presentationSessionId: 's',
      interactionId: first.id,
      expectedRevision: first.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: selected.optionId },
    });
    const second = await pending();
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.runId).not.toBe(first.runId);
    const original = await f.store.getExecution(first.executionId);
    const later = await f.store.getExecution(second.executionId);
    expect(later!.rootWorkCommandId).toBe(original!.rootWorkCommandId);
    expect(later!.rootWorkSeq).toBe(original!.rootWorkSeq);
    expect(
      (await f.store.listPermissionGrants({ ...principal, sessionId: second.sessionId })).items,
    ).toHaveLength(0);
    await f.runtime.answerInteraction({
      ...principal,
      commandId: 'deny-second',
      presentationSessionId: 's',
      interactionId: second.id,
      expectedRevision: second.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    await f.done();
    expect(effects).toEqual([first.sessionId]);
  } finally {
    issuer.mockRestore();
    await f.close();
  }
}, 20000);
