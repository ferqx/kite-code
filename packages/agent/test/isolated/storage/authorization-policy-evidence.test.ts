import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureGrant as basicFixtureGrant } from '../../../../../tests/fixtures/permission-grant';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { InteractionGate } from '../../../src/execution/interactions';
import type { PermissionDecision } from '../../../src/extensions';
import { semanticDigest } from '../../../src/json';
import { approvalOptions, type GrantOffer } from '../../../src/permission-grants';
import { shellRiskInstructions } from '../../../src/shell-risk-review';
import { openSqliteStore } from '../../../src/sqlite';
import type { AutoAuthorizationEvidence } from '../../../src/storage/port';
import { authorizationTaskContext } from '../../../src/storage/sqlite/authorization-check-context';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';
import type { InteractionRecord, Json } from '../../../src/storage/types';
import {
  ensureFixtureAuthorizationCheck,
  resolveFixtureAutoAuthorization,
} from '../../fixtures/review-behavior';
import { shellGrantEvidenceCases } from './shell-grant-evidence.cases';

const fixtureGrant: typeof basicFixtureGrant = (...args) => {
  const offer = basicFixtureGrant(...args);
  return {
    ...offer,
    policyBindings: offer.policyBindings.map((binding) => ({
      ...binding,
      satisfiesCheck: true as const,
      requireApproval: false,
    })),
  };
};
const checker = { id: 'checker', version: '1', modelId: 'reviewer' };
const operationKey = 'a'.repeat(64);
async function rejects(promise: Promise<unknown>, code: string) {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code });
}
function decision(kind: 'tool' | 'job' = 'tool'): PermissionDecision {
  return {
    allowed: false,
    revision: `policy-${kind}`,
    check: {
      request: {
        task: 'authorized fixture',
        context: { reviewInput: 'task_authorization', task: { availability: 'available' } },
      },
      timeoutScope: { filesystem: 'full_access', network: 'internet' },
    },
    snapshot: {
      namespace: 'builtin.permissions',
      version: '1',
      data: {
        mode: 'auto',
        workspaceTrust: true,
        policyRevision: 'stable-control',
        capability: {
          kind,
          definitionId: kind === 'tool' ? 'shell.execute' : 'shell.command',
          definitionVersion: '1',
          hardAllowed: true,
          autoReviewKey: operationKey,
          effects:
            kind === 'tool' ? ['process', 'unknown', 'record_write'] : ['process', 'unknown'],
          executionScope: { filesystem: 'full_access', network: 'internet' },
        },
      },
    },
  };
}

async function fixture(
  options: {
    risk?: boolean;
    reusable?: boolean;
    missingPreparation?: boolean;
    builtin?: boolean;
  } = {},
) {
  const behavior = {
    capability: { kind: 'tool' as const, definitionId: 'shell.execute', definitionVersion: '1' },
    contractRef: 'builtin.shell.risk-and-command',
    configurationDigest: 'a'.repeat(64),
  };
  const preparation = options.missingPreparation
    ? null
    : {
        instructions: shellRiskInstructions,
        evidence: { commandDigest: 'e'.repeat(64), environmentDigest: 'a'.repeat(64) },
        material: {
          cwd: '/fixture',
          command: 'printf fixture',
          material: { command: 'printf fixture', literalArgv: ['printf', 'fixture'] },
        },
        fingerprint: 'b'.repeat(64),
        reusable: options.reusable ?? true,
      };
  const currentDecision = (kind: 'tool' | 'job' = 'tool') => {
    const current = decision(kind);
    if (options.risk) current.check!.request = { reviewPurpose: 'shell_risk' };
    return current;
  };
  const root = temporaryDirectory('kite-auto-policy-');
  const store = await openSqliteStore({ dataRoot: root, profile: 'new' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'Fixture',
  });
  await store.createSession({
    expectedStoreId,
    subjectId: 'owner',
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'Fixture',
  });
  await store.acceptCommand({
    expectedStoreId,
    subjectId: 'owner',
    commandId: 'work',
    sessionId: 's',
    request: { kind: 'run.start', content: 'Authorized fixture task' },
  });
  const owner = (await store.acquireSessionOwner('s', 'host'))!;
  const owned = { expectedStoreId, owner };
  const run = await store.startRun({
    ...owned,
    commandId: 'work',
    configuration: {
      ...(options.builtin ? { toolBehaviors: [behavior] } : {}),
      authorizationCheck: { ...checker, timeoutMs: 3000 },
      tools: [{ id: 'shell.execute', version: '1', extensionId: 'builtin.shell' }],
    },
  });
  const source = { kind: 'host_intent', commandId: 'work' };
  const ids = new Map<string, string>();
  async function plan(
    id: string,
    kind: 'tool' | 'job' = 'tool',
    parentExecutionId?: string,
    command = 'printf fixture',
  ) {
    let executionId = id,
      originCommandId = 'work';
    if (kind === 'job') {
      const ref = await store.ensureOperation({
        ...owned,
        sessionId: 's',
        extensionId: 'builtin.shell',
        originCommandId: 'work',
        parentExecutionId: parentExecutionId!,
        operationKey: id,
        request: {
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
          input: { command, key: id },
        },
      });
      executionId = ref.executionId!;
      originCommandId = ref.commandId;
      ids.set(id, executionId);
    }
    return store.planExecution({
      ...owned,
      executionId,
      sessionId: 's',
      runId: kind === 'job' ? null : run.id,
      originCommandId,
      stepId: kind === 'job' ? `operation-${originCommandId}` : id,
      callId: kind === 'job' ? originCommandId : id,
      kind,
      definitionId: kind === 'tool' ? 'shell.execute' : 'shell.command',
      definitionVersion: '1',
      input: { command, key: id },
      decisionSource: source,
      ...(parentExecutionId ? { parentExecutionId } : {}),
    });
  }
  async function check(
    id: string,
    future = false,
    requireApproval = false,
    stopOnTimeout = false,
    now = Date.now(),
  ) {
    const timeout = { startedAt: now - 50, deadlineAt: future ? now + 60000 : now - 1 };
    return ensureFixtureAuthorizationCheck(store, {
      ...owned,
      targetExecutionId: ids.get(id) ?? id,
      checker,
      policyRevision: 'policy-tool',
      operationKey,
      request: currentDecision().check!.request,
      ...(options.builtin ? { behavior } : {}),
      ...(options.risk ? { review: preparation } : {}),
      timeout,
      requireApproval,
      ...(stopOnTimeout ? { stopOnTimeout: true as const } : {}),
    });
  }
  function resolve(id: string, current = currentDecision(), timedOutCheckId?: string) {
    return resolveFixtureAutoAuthorization(store, {
      ...(options.builtin ? { behavior } : {}),
      ...owned,
      targetExecutionId: ids.get(id) ?? id,
      decision: current,
      checker,
      operationKey,
      ...(options.risk ? { review: preparation } : {}),
      ...(timedOutCheckId ? { timedOutCheckId } : {}),
    });
  }
  async function dispatch(
    id: string,
    proof: AutoAuthorizationEvidence,
    current = currentDecision(),
  ) {
    const target = (await store.getExecution(ids.get(id) ?? id))!;
    return store.markDispatching({
      ...owned,
      executionId: target.id,
      authorization: {
        allowed: true,
        revision: current.revision,
        definitionVersion: '1',
        inputDigest: await semanticDigest(target.input),
        snapshot: proof.snapshot,
        policyEvidenceId: proof.policyEvidenceId,
        ...(proof.materialReviewed ? { materialReviewed: true as const } : {}),
      },
      requirements: [],
      freshness: { checked: true, source },
    });
  }
  async function humanApproval(
    id: string,
    selection: 'approve_once' | 'same_command' = 'approve_once',
    commandDigest?: string,
    coversDefaultCheck = true,
    offered?: GrantOffer,
  ) {
    const target = (await store.getExecution(ids.get(id) ?? id))!;
    const binding = {
      ...owned,
      executionId: target.id,
      attempt: 1,
      definitionId: target.definitionId,
      definitionVersion: target.definitionVersion,
      inputDigest: await semanticDigest(target.input),
      policyRevision: 'policy-tool',
    };
    const scopeOffer =
      offered ??
      (coversDefaultCheck ? fixtureGrant : basicFixtureGrant)(
        target.definitionId!,
        commandDigest ?? target.input,
        target.kind as 'tool' | 'job',
      );
    const interactionId = `card-${id}`;
    await store.requestInteraction({
      ...binding,
      interactionId,
      kind: 'approval',
      requiredRefs: [],
      source: target.decisionSource,
      request: {
        options: approvalOptions([scopeOffer]) as unknown as Json,
      },
    });
    await store.answerInteraction({
      expectedStoreId,
      subjectId: 'owner',
      commandId: `answer-${id}`,
      presentationSessionId: 's',
      interactionId,
      expectedRevision: '1',
      answer: {
        kind: 'approval',
        decision: 'approve',
        optionId: selection === 'same_command' ? `scope-${scopeOffer.scopeDigest}` : 'once',
      },
    });
    await store.acceptInteractionDecision({
      ...binding,
      interactionId,
      decisionRevision: '2',
      requirements: [],
      freshness: { checked: true, source: target.decisionSource },
    });
    return {
      allowed: true as const,
      revision: 'policy-tool',
      definitionVersion: target.definitionVersion,
      inputDigest: binding.inputDigest,
      snapshot: currentDecision().snapshot,
      interactionId,
      decisionRevision: '2',
    };
  }
  return {
    store,
    owned,
    run,
    plan,
    check,
    resolve,
    dispatch,
    humanApproval,
    currentDecision,
    preparation,
    material(id: string) {
      const physical = new Database(join(root, 'new', 'core.db'));
      const operations = new SqliteOperations(physical, true);
      try {
        return authorizationTaskContext(
          operations,
          operations.row('SELECT * FROM execution WHERE id=?', ids.get(id) ?? id)!,
          operationKey,
        ) as Record<string, Json>;
      } finally {
        operations.releaseStatements();
        physical.close();
      }
    },
    close: async () => {
      await store.close();
      removeTemporaryDirectory(root);
    },
  };
}

export type AuthorizationFixture = typeof fixture;
shellGrantEvidenceCases(fixture, rejects);

for (const options of [
  {},
  { risk: true },
  { risk: true, builtin: true },
  { risk: true, builtin: true, missingPreparation: true },
  { risk: true, reusable: false },
]) {
  test(`legacy evidence cannot grant a planned tool or renew timeouts ${JSON.stringify(options)}`, async () => {
    const f = await fixture(options);
    try {
      const target = await f.plan('candidate');
      const before = (await f.store.getMetadata()).lastChangeCursor;
      for (const future of [true, false])
        for (const human of [true, false])
          await rejects(f.check(target.id, future, human), 'authorization_check_unavailable');
      for (const check of [undefined, 'timed-out-check'])
        await rejects(
          f.resolve(target.id, f.currentDecision(), check),
          'authorization_check_unavailable',
        );
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(before);
      expect((await f.store.getExecution(target.id))?.status).toBe('planned');
      expect(
        (await f.store.listExecutions('s')).filter((row) => row.kind === 'model'),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
}

test('an actual human denial reaches compact task evidence without consuming an approval grant', async () => {
  const f = await fixture();
  try {
    const target = await f.plan('human-refused');
    await f.plan('after-human-refusal');
    const gate = new InteractionGate(f.store, {
      async authorize() {
        return {
          allowed: false,
          revision: 'policy-tool',
          approval: { request: 'Exact original operation' },
        };
      },
    });
    const outcome = gate
      .authorize(
        {
          ...f.owned,
          executionId: target.id,
          signal: new AbortController().signal,
          requiredRefs: [],
          requirements: async () => [],
        },
        {
          kind: 'tool',
          sessionId: 's',
          runId: f.run.id,
          executionId: target.id,
          definitionId: target.definitionId,
          definitionVersion: target.definitionVersion,
          input: target.input,
          signal: new AbortController().signal,
        },
        target.decisionSource,
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    let card: InteractionRecord | undefined;
    const deadline = Date.now() + 3000;
    do {
      card = (
        await f.store.listInteractions({ expectedStoreId: f.owned.expectedStoreId, sessionId: 's' })
      ).interactions[0];
      if (card) break;
      if (Date.now() >= deadline) throw new Error('human_card_not_created');
      await Bun.sleep(5);
    } while (!card);
    await f.store.answerInteraction({
      expectedStoreId: f.owned.expectedStoreId,
      subjectId: 'owner',
      commandId: 'deny-original',
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    expect(await outcome).toMatchObject({ code: 'cancelled_before_dispatch' });
    await f.store.finishExecution({
      ...f.owned,
      executionId: target.id,
      status: 'failed',
      result: {
        outcome: 'failed',
        content: 'approval_denied',
        details: { code: 'approval_denied', adapterAttempted: false, dispatchCommitted: false },
      },
    });
    expect((await f.store.getExecution(target.id))?.authorization?.human).toMatchObject({
      state: 'answered',
      decision: 'deny',
      accepted: false,
      acceptedDecisionRevision: null,
    });
    expect(f.material('after-human-refusal').refusals).toEqual([
      expect.objectContaining({
        executionId: target.id,
        sessionId: 's',
        decision: 'deny',
        sourceId: card.id,
        input: target.input,
      }),
    ]);
  } finally {
    await f.close();
  }
});
