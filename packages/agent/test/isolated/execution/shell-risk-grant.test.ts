import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import type {
  AuthorizationRequest,
  JobDefinition,
  JobEvent,
  Json,
  Permissions,
} from '../../../src/extensions';
import { createPermissionPolicy } from '../../../src/permissions';
import { intersectPermissionPolicies } from '../../../src/permissions/inheritance';
import { openSqliteStore } from '../../../src/sqlite';
import { createShellExtension } from '../../../src/tools/shell';
import { createShellToolBehaviors } from '../../../src/tools/shell-approval';
import { fixtureReviewBinding } from '../../fixtures/review-behavior';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const command = (input: Json) => (input as { command: string }).command;

async function fixture(
  options: {
    changedCommand?: boolean;
    changedMaterial?: boolean;
    changedUncertainty?: boolean;
    criticalSecondCheck?: boolean;
    separateTasks?: boolean;
    prefixCommands?: readonly [string, string];
    changedEnvironment?: boolean;
    independentJobApproval?: boolean;
    genericCheck?: boolean;
    customGrant?: boolean;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-risk-grant-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const commands = options.prefixCommands ?? [
    'printf same',
    options.changedCommand ? 'printf different' : 'printf same',
  ];
  const starts: { command: string; reviewed: boolean }[] = [];
  let reviews = 0;
  const job: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'Controlled inert Job; records one marker without interpreting Shell text.',
    inputSchema: { type: 'object' },
    async start(input, context) {
      starts.push({
        command: command(input),
        reviewed: context.dispatchAuthorization?.materialReviewed === true,
      });
      appendFileSync(join(root, 'effects'), `${command(input)}\n`);
      return { reference: { command: command(input) } };
    },
    async *observe(): AsyncIterable<JobEvent> {
      yield {
        type: 'terminal',
        result: { outcome: 'succeeded', content: 'One controlled effect recorded.' },
        supervision: 'ended',
      };
    },
    async cancel() {
      return { status: 'already_finished' };
    },
    async dispose() {},
  };
  const extension = createShellExtension({ job });
  const replies = commands.map((value, index): ModelEvent[] => [
    {
      type: 'tool_call',
      id: `call-${index}`,
      name: 'exec_command',
      arguments: JSON.stringify({ cmd: value }),
    },
    { ...finish, reason: 'tool_calls' },
  ]);
  const final: ModelEvent[] = [{ type: 'text_delta', text: 'Completed.' }, finish];
  const model = createFixedModel(
    options.separateTasks ? [replies[0]!, final, replies[1]!, final] : [...replies, final],
  );
  const prepareRiskReview = async (request: AuthorizationRequest) => {
    const material = {
      command: command(request.input),
      cwd: root,
      version: options.changedMaterial && starts.length ? 'updated' : 'original',
      ...(options.prefixCommands ? { literalArgv: command(request.input).split(' ') } : {}),
    };
    return {
      material,
      fingerprint: hash(material),
      reusable: false,
    };
  };
  const builtin = createShellToolBehaviors({
    extensions: [extension],
    snapshot: { configuration: 'fixture' },
    commandDigest: (request) =>
      hash({
        kind: request.kind,
        definitionId: request.definitionId,
        command: command(request.input),
      }),
    prepareRiskReview,
    ...(options.prefixCommands
      ? {
          commandPrefix: async (request: AuthorizationRequest) => ({
            prefix: command(request.input).split(' ').slice(0, 2),
            environmentDigest: hash({
              root,
              changed: options.changedEnvironment && request.sessionId === 'other',
            }),
          }),
        }
      : {}),
  });
  const behaviors = options.customGrant
    ? builtin.map((behavior) => ({ ...behavior, contractRef: 'fixture.exact-command' }))
    : builtin;
  const policy = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'stable-authority',
      allowed: [
        { kind: 'model', definitionId: 'fixed', definitionVersion: '1' },
        ...extension.tools!.map((tool) => ({
          kind: 'tool' as const,
          definitionId: tool.id,
          definitionVersion: tool.version,
        })),
        { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
      ],
    }),
    describeCapability: async (request: AuthorizationRequest) => ({
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      revision: 'actual-controlled-registration',
      hardAllowed: true,
      safeRead: false,
      effects: request.kind === 'model' ? ['network'] : ['process', 'unknown'],
      ...(request.kind !== 'model'
        ? {
            autoReview: 'check' as const,
            reviewBehavior: fixtureReviewBinding(behaviors, request),
            grantSatisfiesDefaultCheck: true as const,
            grantOffers:
              (await behaviors
                .find(
                  (behavior) =>
                    behavior.capability.kind === request.kind &&
                    behavior.capability.definitionId === request.definitionId,
                )
                ?.grantOffers?.(request, options.customGrant ? 'accept_edits' : 'auto')) ?? [],
            executionScope: { filesystem: 'workspace_write' as const, network: 'none' as const },
            autoReviewKey: hash({ command: command(request.input) }),
            commandDigest: hash({
              kind: request.kind,
              definitionId: request.definitionId,
              command: command(request.input),
            }),
          }
        : {}),
    }),
  });
  const effectivePolicy = options.genericCheck
    ? intersectPermissionPolicies(policy, {
        async authorize(request) {
          return request.kind === 'model'
            ? { allowed: true, revision: 'independent-generic' }
            : {
                allowed: false,
                revision: 'independent-generic',
                check: {
                  request: { purpose: 'independent-policy' },
                  operationKey: hash({ command: command(request.input) }),
                },
              };
        },
      })
    : policy;
  const permissions: Permissions = {
    toolDispatchOrder: effectivePolicy.toolDispatchOrder,
    reuseRevision: effectivePolicy.reuseRevision,
    async authorize(request) {
      const decision = await effectivePolicy.authorize(request);
      return options.independentJobApproval && request.kind === 'job' && decision.check
        ? { ...decision, check: { ...decision.check, requireApproval: true } }
        : decision;
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'fixed',
    permissions,
    extensions: [extension],
    toolBehaviors: behaviors,
    authorizationCheck: {
      id: 'risk',
      version: 'same-command-fixture',
      modelId: 'reviewer',
      timeoutMs: 5000,
      model: {
        async *stream() {
          reviews++;
          yield {
            type: 'text_delta',
            text: JSON.stringify(
              options.genericCheck
                ? {
                    decision: 'approve_once',
                    reason: 'Independent generic checker accepts only this invocation.',
                  }
                : {
                    risk: options.criticalSecondCheck && reviews === 2 ? 'critical' : 'high',
                    authorization: 'medium',
                    scopeMatch: 'uncertain',
                    uncertainty:
                      options.changedUncertainty && reviews === 2 ? 'recipient' : 'target',
                    reason: `Controlled assessment number ${reviews} of this operation.`,
                  },
            ),
          };
          yield finish;
        },
      },
    },
  });
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'fixture',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'Risk grants',
  });
  const interactions = (sessionId = 's') =>
    runtime.listInteractions({ expectedStoreId, sessionId, state: 'pending' });
  return {
    root,
    runtime,
    store,
    model,
    starts,
    counts: () => ({ effects: starts.length, reviews }),
    async run(commandId = 'work', sessionId = 's') {
      if (sessionId !== 's')
        await runtime.createSession({
          expectedStoreId,
          commandId: 'create-other',
          sessionId,
          workspaceId: 'w',
          subjectId: 'owner',
          title: 'New session',
        });
      await runtime.submitCommand({
        expectedStoreId,
        commandId,
        sessionId,
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'Run the two exact controlled Shell operations.' },
      });
      await runtime.waitForCommand(commandId, { timeoutMs: 4000 });
      return (await store.getView(sessionId)).runs.find(
        (run) => run.originCommandId === commandId,
      )!;
    },
    async pending(sessionId = 's') {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const card = (await interactions(sessionId)).interactions[0];
        if (card) return card;
        await Bun.sleep(5);
      }
      throw Error('expected_risk_grant_approval_card');
    },
    async approve(
      card: Awaited<ReturnType<typeof interactions>>['interactions'][number],
      grant: 'same_command' | 'approve_once' | 'session' | 'prefix',
    ) {
      const choices = (
        card.request as { options: { kind: string; optionId: string; contractId?: string }[] }
      ).options;
      if (!options.customGrant) {
        if (options.independentJobApproval && card.definitionId === 'shell.command') {
          expect(choices.map((entry) => entry.kind)).toEqual(['once']);
        } else {
          expect(choices.map((entry) => entry.kind)).toEqual(
            options.prefixCommands ? ['once', 'scope', 'scope'] : ['once', 'scope'],
          );
          expect(choices[1]).toMatchObject({
            ruleId: 'builtin.shell.command',
            contractId: 'builtin.shell.session-command',
            scope: { commandDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
            presentation: { label: '本会话内允许此命令' },
          });
          if (options.prefixCommands) {
            const prefix = command((card.request as { input: Json }).input)
              .split(' ')
              .slice(0, 2);
            expect(choices[2]).toMatchObject({
              ruleId: 'builtin.shell.command',
              contractId: 'builtin.shell.persistent-prefix',
              scope: {
                prefix,
                environmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
              },
              presentation: { label: `始终允许以「${prefix.join(' ')}」开头的命令` },
            });
          }
        }
      }
      await runtime.answerInteraction({
        expectedStoreId,
        commandId: `answer-${card.id}`,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        subjectId: 'owner',
        answer: {
          kind: 'approval',
          decision: 'approve',
          optionId: choices.find((option) =>
            grant === 'approve_once'
              ? option.kind === 'once'
              : option.contractId ===
                {
                  session: 'builtin.shell.session-command',
                  prefix: 'builtin.shell.persistent-prefix',
                  same_command: 'builtin.shell.exact-command',
                }[grant],
          )!.optionId,
        },
      });
    },
    async close() {
      await runtime.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('A custom exact-command Tool grant carries to its exact next Job without a second review', async () => {
  const f = await fixture({ customGrant: true });
  try {
    const work = f.run();
    void work.catch(() => {});
    const card = await f.pending();
    expect(card.definitionId).toBe('shell.execute');
    expect(f.counts()).toEqual({ effects: 0, reviews: 1 });
    await f.approve(card, 'same_command');
    expect((await work).status).toBe('completed');
    expect(f.counts()).toEqual({ effects: 2, reviews: 1 });
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe('printf same\nprintf same\n');
    expect(f.starts).toEqual([
      { command: 'printf same', reviewed: true },
      { command: 'printf same', reviewed: false },
    ]);
    const jobs = (await f.store.listExecutions('s')).filter(
      (row) => row.definitionId === 'shell.command',
    );
    expect(jobs).toHaveLength(2);
    for (const current of jobs)
      expect(current).toMatchObject({
        status: 'succeeded',
        authorization: { policy: { reason: 'parent_review' } },
      });
    expect(
      (
        await f.runtime.listInteractions({
          expectedStoreId: (await f.store.getMetadata()).storeId,
          sessionId: 's',
        })
      ).interactions,
    ).toHaveLength(1);
    expect(
      f.model.requests.at(-1)!.messages.filter((message) => message.role === 'tool'),
    ).toHaveLength(2);
  } finally {
    await f.close();
  }
});

for (const [scenario, criticalSecondCheck, separateTasks] of [
  ['uses one human decision within a task', false, false],
  ['respects a critical refusal', true, false],
  ['uses one human decision across tasks', false, true],
] as const)
  test(`Auto session permission rechecks an identical command and ${scenario}`, async () => {
    const f = await fixture({ criticalSecondCheck, separateTasks });
    try {
      const work = f.run();
      void work.catch(() => {});
      const original = await f.pending();
      expect(f.counts()).toEqual({ effects: 0, reviews: 1 });
      await f.approve(original, 'session');
      expect((await work).status).toBe('completed');
      if (separateTasks) expect((await f.run('new-task')).status).toBe('completed');
      const effects = criticalSecondCheck ? 1 : 2;
      expect(f.counts()).toEqual({ effects, reviews: 2 });
      expect(f.starts).toEqual(
        Array.from({ length: effects }, () => ({ command: 'printf same', reviewed: true })),
      );
      expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe('printf same\n'.repeat(effects));
      const { interactions } = await f.runtime.listInteractions({
        expectedStoreId: (await f.store.getMetadata()).storeId,
        sessionId: 's',
      });
      expect(interactions.map(({ id }) => id)).toEqual([original.id]);
      const tools = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'shell.execute',
      );
      expect(tools.map((row) => row.authorization?.check?.decision)).toEqual([
        'ask_user',
        criticalSecondCheck ? 'reject' : 'ask_user',
      ]);
      expect(tools.map((row) => row.authorization?.dispatched)).toEqual([
        true,
        !criticalSecondCheck,
      ]);
    } finally {
      await f.close();
    }
  });

for (const [label, options, grant] of [
  ['Auto reviews an identical Shell invocation after one approval', {}, 'approve_once'],
  [
    'Auto reviews a different Shell invocation after one approval',
    { changedCommand: true },
    'approve_once',
  ],
  [
    'A custom exact-command grant cannot authorize a different Shell invocation',
    { changedCommand: true, customGrant: true },
    'same_command',
  ],
  [
    'Auto session permission cannot authorize a different command',
    { changedCommand: true },
    'session',
  ],
  [
    'Auto session permission cannot authorize changed material',
    { changedMaterial: true },
    'session',
  ],
  [
    'Auto session permission cannot settle a different uncertainty',
    { changedUncertainty: true },
    'session',
  ],
] as const)
  test(label, async () => {
    const f = await fixture(options);
    try {
      const work = f.run();
      void work.catch(() => {});
      const original = await f.pending();
      expect(original.definitionId).toBe('shell.execute');
      expect(f.counts()).toEqual({ effects: 0, reviews: 1 });
      await f.approve(original, grant);
      const changed = await f.pending();
      expect(changed.id).not.toBe(original.id);
      expect(changed.definitionId).toBe('shell.execute');
      const next = 'changedCommand' in options ? 'printf different' : 'printf same';
      expect(changed.request).toMatchObject({ input: { command: next } });
      expect(f.counts()).toEqual({ effects: 1, reviews: 2 });
      await f.approve(changed, 'approve_once');
      expect((await work).status).toBe('completed');
      expect(f.counts()).toEqual({ effects: 2, reviews: 2 });
      expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe(`printf same\n${next}\n`);
    } finally {
      await f.close();
    }
  });

const firstUpload = 'happywan upload --file one.png';
const nextUpload = 'happywan upload --file two.png';
for (const [label, grant, next, outcome, condition] of [
  ['permits different operands under the same argument prefix', 'prefix', nextUpload, 'reuse'],
  ['compares whole prefix tokens', 'prefix', 'happywan upload-other --file two.png', 'ask'],
  ['asks again for a new recipient question', 'prefix', nextUpload, 'ask', 'recipient'],
  ['requires the original environment', 'prefix', nextUpload, 'ask', 'environment'],
  ['honors a permission clear in the original session', 'prefix', nextUpload, 'ask', 'clear'],
  ['never overrides a new critical risk', 'prefix', nextUpload, 'reject'],
  ['keeps a session grant local', 'session', firstUpload, 'ask'],
] as const)
  test(`Auto prefix in another session of the same workspace ${label}`, async () => {
    const criticalSecondCheck = outcome === 'reject';
    const expectsCard = outcome === 'ask';
    const f = await fixture({
      separateTasks: true,
      prefixCommands: [firstUpload, next],
      changedUncertainty: condition === 'recipient',
      changedEnvironment: condition === 'environment',
      criticalSecondCheck,
    });
    try {
      const work = f.run();
      void work.catch(() => {});
      const original = await f.pending();
      expect(f.counts()).toEqual({ effects: 0, reviews: 1 });
      await f.approve(original, grant);
      expect((await work).status).toBe('completed');
      expect(f.counts()).toEqual({ effects: 1, reviews: 1 });
      if (condition === 'clear') {
        const scope = {
          expectedStoreId: (await f.store.getMetadata()).storeId,
          subjectId: 'owner',
          sessionId: 's',
        };
        const { revision, items } = await f.store.listPermissionGrants(scope);
        expect(items).toHaveLength(1);
        const cleared = await f.store.clearPermissionGrants({
          ...scope,
          commandId: 'clear',
          ifRevision: revision,
        });
        expect(cleared.state).toBe('applied');
      }
      const followup = f.run('new-task', 'other');
      void followup.catch(() => {});
      if (expectsCard) {
        const changed = await f.pending('other');
        expect(changed.request).toMatchObject({ input: { command: next } });
        expect(f.counts()).toEqual({ effects: 1, reviews: 2 });
        await f.approve(changed, 'approve_once');
      }
      expect((await followup).status).toBe('completed');
      const { interactions } = await f.runtime.listInteractions({
        expectedStoreId: (await f.store.getMetadata()).storeId,
        sessionId: 'other',
      });
      expect(interactions).toHaveLength(expectsCard ? 1 : 0);
      expect(f.counts()).toEqual({ effects: criticalSecondCheck ? 1 : 2, reviews: 2 });
      expect(f.starts).toEqual(
        (criticalSecondCheck ? [firstUpload] : [firstUpload, next]).map((command) => ({
          command,
          reviewed: true,
        })),
      );
      const tool = (await f.store.listExecutions('other')).find(
        (row) => row.definitionId === 'shell.execute',
      );
      expect(tool?.authorization?.check?.decision).toBe(
        criticalSecondCheck ? 'reject' : 'ask_user',
      );
      expect(tool?.authorization?.dispatched).toBe(!criticalSecondCheck);
    } finally {
      await f.close();
    }
  });

for (const grant of ['approve_once', 'session'] as const)
  test(`Auto ${grant} approval never removes an independent Job approval`, async () => {
    const f = await fixture({ independentJobApproval: true });
    try {
      const work = f.run();
      void work.catch(() => {});
      const tool = await f.pending();
      expect(tool.definitionId).toBe('shell.execute');
      await f.approve(tool, grant);
      const firstJob = await f.pending();
      expect(firstJob.definitionId).toBe('shell.command');
      expect(f.counts()).toEqual({ effects: 0, reviews: 2 });
      await f.approve(firstJob, 'approve_once');
      if (grant === 'approve_once') {
        const nextTool = await f.pending();
        expect(nextTool.definitionId).toBe('shell.execute');
        expect(f.counts()).toEqual({ effects: 1, reviews: 3 });
        await f.approve(nextTool, 'approve_once');
      }
      const nextJob = await f.pending();
      expect(nextJob.id).not.toBe(firstJob.id);
      expect(nextJob.definitionId).toBe('shell.command');
      expect(f.counts()).toEqual({ effects: 1, reviews: 4 });
      await f.approve(nextJob, 'approve_once');
      expect((await work).status).toBe('completed');
      expect(f.counts()).toEqual({ effects: 2, reviews: 4 });
      expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe('printf same\nprintf same\n');
    } finally {
      await f.close();
    }
  });

test('generic checker fallback cannot turn domain nonreusable Shell material into cross-call reuse', async () => {
  const f = await fixture({ genericCheck: true });
  try {
    expect((await f.run()).status).toBe('completed');
    expect(f.counts()).toEqual({ effects: 2, reviews: 2 });
    const checks = (await f.store.listExecutions('s')).filter(
      (row) => row.kind === 'model' && row.definitionId === 'reviewer',
    );
    expect(checks).toHaveLength(2);
  } finally {
    await f.close();
  }
});
