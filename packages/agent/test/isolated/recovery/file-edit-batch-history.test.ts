import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { fileEditBatchApproval, fileEditBatchPlans } from '../../../src/file-edit-batch-plan';
import { grantDigest } from '../../../src/permission-grants';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import { createWorkspaceFiles } from '../../../src/tools/files';

const phases = [
  'pending',
  'approved-before-dispatch',
  'published',
  'denied',
  'shutdown',
  'leader-only',
  'companion-only',
  'prepared',
] as const;
type Phase = (typeof phases)[number];
const path = 'sample.txt';
const original = 'one\ntwo\n';
const updated = 'first\nsecond\n';
// Keep execution IDs distinct from model call IDs and reverse their lexical order.
const edits = [
  { id: 'z-leader', callId: 'first-call', input: { path, find: 'one', replace: 'first' } },
  { id: 'a-member', callId: 'second-call', input: { path, find: 'two', replace: 'second' } },
];
const editCalls = edits.map(({ callId, input }) => ({
  id: callId,
  name: 'files.edit',
  arguments: JSON.stringify(input),
}));
const thirdCall = { id: 'third-call', name: 'fixture.tool', arguments: '{}' };

/** Leave the original owner before terminal settlement, without changing SQLite rows directly. */
async function abandonBatch(dataRoot: string, phase: Phase) {
  const workspace = join(dataRoot, 'workspace');
  privateDirectory(workspace);
  const profile = { dataRoot: join(dataRoot, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const files = createWorkspaceFiles({ root: workspace });
  try {
    const calls = phase === 'shutdown' ? [...editCalls, thirdCall] : editCalls;
    const { baseline } = await files.write({ path, content: original, base: null });
    const { parent } = await files.inspectIdentity(path);
    const [plan] = await fileEditBatchPlans('model', calls, async () => ({
      slot: grantDigest({ parent: { ...parent }, path }),
      baseline: grantDigest({ ...baseline }),
    }));
    if (!plan) throw Error('expected a shared edit plan');
    const expectedStoreId = (await store.getMetadata()).storeId;
    const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    await store.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'workspace',
      rootUri: pathToFileURL(workspace).href,
    });
    await store.createSession({ ...scope, commandId: 'create', workspaceId: 'w', title: 's' });
    await store.acceptCommand({
      ...scope,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Apply both edits.' },
    });
    const owner = (await store.acquireSessionOwner('s', 'original'))!;
    const owned = { expectedStoreId, owner };
    const run = await store.startRun({
      ...owned,
      commandId: 'work',
      configuration: {
        modelId: 'fixed',
        tools: [
          { id: 'files.edit', version: '2', extensionId: 'builtin.files' },
          { id: thirdCall.name, version: '1', extensionId: 'fixture' },
        ],
      },
    });
    const step = {
      ...owned,
      sessionId: 's',
      runId: run.id,
      originCommandId: 'work',
      stepId: 'original-step',
    };
    const modelSource = { kind: 'model_request', requestId: 'model' };
    const input = { modelId: 'fixed', messages: [] };
    await store.planExecution({
      ...step,
      kind: 'model',
      executionId: 'model',
      callId: 'model-call',
      definitionId: 'fixed',
      definitionVersion: '1',
      decisionSource: modelSource,
      input,
    });
    await store.markDispatching({
      ...owned,
      executionId: 'model',
      authorization: {
        allowed: true,
        revision: 'policy',
        definitionVersion: '1',
        inputDigest: grantDigest(input),
      },
      requirements: [],
      freshness: { checked: true, source: modelSource },
    });
    await store.finishExecution({
      ...owned,
      executionId: 'model',
      status: 'succeeded',
      result: { content: '', toolCalls: calls, finishReason: 'tool_calls' },
      message: { role: 'assistant', content: '', toolCalls: calls, sourceIds: ['model'] },
    });
    const leader = edits[0]!;
    const source = {
      kind: 'model_decision',
      modelExecutionId: 'model',
      fileEditBatch: {
        kind: 'file_edit_batch@1',
        modelExecutionId: 'model',
        leaderExecutionId: leader.id,
        digest: plan.digest,
        members: edits.map(({ input, callId }) => ({ callId, inputDigest: grantDigest(input) })),
      },
    };
    const planned =
      phase === 'leader-only' ? [leader] : phase === 'companion-only' ? [edits[1]!] : edits;
    for (const edit of planned)
      await store.planExecution({
        ...step,
        executionId: edit.id,
        callId: edit.callId,
        kind: 'tool',
        definitionId: 'files.edit',
        definitionVersion: '2',
        decisionSource: source,
        input: edit.input,
      });
    const inputDigest = grantDigest(leader.input);
    if (phase === 'published') {
      await store.markDispatching({
        ...owned,
        executionId: leader.id,
        authorization: { allowed: true, revision: 'policy', definitionVersion: '2', inputDigest },
        requirements: [],
        freshness: { checked: true, source },
      });
      await files.editBatch({
        path,
        base: baseline,
        replacements: edits.map(({ input }) => ({ ...input, occurrences: 1 })),
      });
    } else if (['pending', 'approved-before-dispatch', 'denied', 'shutdown'].includes(phase)) {
      const card = await store.requestInteraction({
        ...owned,
        interactionId: 'batch-approval',
        executionId: leader.id,
        attempt: 1,
        kind: 'approval',
        definitionId: 'files.edit',
        definitionVersion: '2',
        inputDigest,
        policyRevision: 'policy',
        requiredRefs: [],
        source,
        request: {
          fileEditBatch: fileEditBatchApproval(plan),
          options: [
            { optionId: 'once', kind: 'once', presentation: { label: 'Allow once', details: [] } },
          ],
        },
      });
      if (phase === 'denied' || phase === 'approved-before-dispatch') {
        const answer = await store.answerInteraction({
          ...scope,
          commandId: phase === 'denied' ? 'deny' : 'approve',
          presentationSessionId: 's',
          interactionId: card.id,
          expectedRevision: card.revision,
          answer:
            phase === 'denied'
              ? { kind: 'approval', decision: 'deny' }
              : { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
        expect(answer.receipt).toMatchObject({ outcome: 'answer_saved', cancelled: false });
      } else if (phase === 'shutdown') {
        const decisionSource = { kind: 'model_decision', modelExecutionId: 'model' };
        await store.planExecution({
          ...step,
          executionId: 'other',
          callId: thirdCall.id,
          kind: 'tool',
          definitionId: thirdCall.name,
          definitionVersion: '1',
          decisionSource,
          input: {},
        });
        await store.markDispatching({
          ...owned,
          executionId: 'other',
          authorization: {
            allowed: true,
            revision: 'policy',
            definitionVersion: '1',
            inputDigest: grantDigest({}),
          },
          requirements: [],
          freshness: { checked: true, source: decisionSource },
        });
        // Service shutdown reaches Store directly, without a user stop marker.
        await store.cancelCommand({ ...scope, commandId: 'shutdown', targetCommandId: 'work' });
      }
    }
    return {
      profile,
      workspace,
      scope,
      planned,
      calls,
      runId: run.id,
      generation: owner.generation,
      digest: plan.digest,
    };
  } finally {
    await files.close();
    await store.close();
  }
}

for (const scenario of phases)
  test(`fresh run after reconciling a shared file edit: ${scenario}`, async () => {
    const root = temporaryDirectory('kite-file-edit-history-');
    let runtime: ReturnType<typeof createRuntime> | undefined;
    try {
      const { profile, workspace, scope, planned, calls, runId, generation, digest } =
        await abandonBatch(root, scenario);
      const shutdown = scenario === 'shutdown';
      const phase = shutdown || scenario === 'approved-before-dispatch' ? 'pending' : scenario;
      const reconcile = { ...scope, commandId: 'observe', expectedOwnerGeneration: generation };
      // Reopening twice separates the recoverable checkpoint from its final retirement by new input.
      const initial = await openSqliteStore(profile);
      const observation = await initial.reconcileSession(reconcile).finally(() => initial.close());
      expect(observation.outcome).toBe('reconciled');
      const plannedIds = planned.map((e) => e.id).sort();
      if (!observation.report) throw Error('expected a recovery report');
      expect([...observation.report.settledExecutionIds].sort()).toEqual(
        phase === 'denied' ? plannedIds : [],
      );
      expect([...observation.report.unknownExecutionIds].sort()).toEqual(
        phase === 'published' ? plannedIds : shutdown ? ['other'] : [],
      );
      expect([...observation.report.cancelledExecutionIds].sort()).toEqual(
        phase === 'published' || phase === 'denied' ? [] : plannedIds,
      );
      const store = await openSqliteStore(profile);
      const model = createFixedModel([
        [
          { type: 'text_delta', text: 'New task complete.' },
          { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } },
        ],
      ]);
      runtime = createRuntime({
        store,
        model,
        modelId: 'fixed',
        permissions: {
          async authorize(request) {
            if (request.kind !== 'model') throw Error('recovery must not dispatch a tool');
            return { allowed: true, revision: 'policy' };
          },
        },
      });
      expect(await runtime.reconcileSession(reconcile)).toEqual(observation);
      const receipts = async () => (await store.listMessages('s')).filter((m) => m.role === 'tool');
      expect(await receipts()).toEqual([]);
      const status =
        phase === 'published' ? 'outcome_unknown' : phase === 'denied' ? 'failed' : 'cancelled';
      const observed = await Promise.all(planned.map((edit) => store.getExecution(edit.id)));
      expect(observed.map((e) => e?.status)).toEqual(planned.map(() => status));
      const other = shutdown ? await store.getExecution('other') : null;
      if (shutdown)
        expect(other).toMatchObject({
          status: 'outcome_unknown',
          authorization: { dispatched: true },
          result: { code: 'recovery_outcome_unknown', reconciliationCommandId: 'observe' },
        });
      if (scenario === 'approved-before-dispatch')
        expect(observed[0]?.authorization?.human).toMatchObject({
          interactionId: 'batch-approval',
          decision: 'approve',
          accepted: false,
        });
      if (phase === 'denied') {
        expect(observed[0]?.authorization?.human).toMatchObject({
          interactionId: 'batch-approval',
          decision: 'deny',
          state: 'answered',
        });
        for (const edit of observed)
          expect(edit?.result).toMatchObject({
            outcome: 'failed',
            details: { code: 'approval_denied' },
          });
      }
      const next = {
        ...scope,
        commandId: 'next',
        request: { kind: 'run.start' as const, content: 'Start an independent task.' },
      };
      await runtime.submitCommand(next);
      const command = await runtime.waitForCommand('next', { timeoutMs: 10000 });
      expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
      expect(await store.getRun(runId)).toMatchObject({ status: 'interrupted', isActive: false });
      expect(model.requests).toHaveLength(1);
      const tools = (await store.listExecutions('s')).filter((e) => e.kind === 'tool');
      // Even both planned rows do not prove that a shared approval or dispatch was reached.
      const complete = phase === 'pending' || phase === 'published' || phase === 'denied';
      expect(tools).toHaveLength(planned.length + (shutdown ? 1 : 0));
      if (shutdown) expect(await store.getExecution('other')).toEqual(other);
      const messages = await receipts();
      expect(messages.map((m) => m.toolCallId)).toEqual(complete ? editCalls.map((c) => c.id) : []);
      expect(
        (await store.listMessages('s')).find((m) => m.runId === runId && m.role === 'assistant'),
      ).toMatchObject({
        sourceIds: ['model'],
        toolCalls: calls,
      });
      for (const [index, edit] of planned.entries()) {
        const tool = tools.find((e) => e.id === edit.id);
        expect(tool).toMatchObject({
          runId,
          callId: edit.callId,
          status,
          authorization: { dispatched: phase === 'published' && edit === edits[0] },
        });
        if (!complete) continue;
        expect(messages[index]).toMatchObject({ runId, sourceIds: [edit.id], status: 'complete' });
        expect(tool?.result).toEqual(observed[index]?.result);
        expect(tool?.result).toMatchObject({
          outcome: status,
          content: messages[index]!.content,
          details: {
            kind: 'file_edit_batch@1',
            digest,
            leaderExecutionId: edits[0]!.id,
            code: {
              pending: 'cancelled_before_dispatch',
              published: 'recovery_outcome_unknown',
              denied: 'approval_denied',
            }[phase],
          },
        });
        if (edit !== edits[0]) expect(tool?.interactionBinding).toBeNull();
      }
      const selected = (await store.getModelContext(scope)).messages;
      const expectedIds = phase === 'denied' ? calls.map((call) => call.id) : [];
      for (const context of [selected, model.requests[0]!.messages]) {
        const ids = context.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []);
        const returned = context.filter((m) => m.role === 'tool').map((m) => m.toolCallId);
        expect(ids).toEqual(expectedIds);
        expect(returned.sort()).toEqual([...expectedIds].sort());
      }
      const nextTools = model.requests[0]!.messages.filter((m) => m.role === 'tool');
      expect(nextTools.map((m) => m.toolCallId)).toEqual(expectedIds);
      const projected = selected.filter((m) => m.modelStepProjection);
      expect(projected).toHaveLength(phase === 'published' || shutdown ? 1 : 0);
      if (phase === 'published' || shutdown) {
        expect(projected[0]!.content).toContain('outcome_unknown');
        if (shutdown) {
          const { effects } = JSON.parse(projected[0]!.content.split('\n').at(-1)!);
          expect(effects).toHaveLength(1);
          expect(effects[0]).toMatchObject({
            executionId: 'other',
            tool: thirdCall.name,
            status: 'outcome_unknown',
            dispatched: true,
          });
        }
        expect(model.requests[0]!.messages.map((m) => m.content)).toContain(projected[0]!.content);
      } else if (phase === 'denied') {
        expect(nextTools[0]!.content).toContain('denied');
        expect(nextTools[1]!.content).toContain('denied');
      }
      expect(await runtime.reconcileSession(reconcile)).toEqual(observation);
      expect(await runtime.submitCommand(next)).toEqual(command);
      expect(await receipts()).toEqual(messages);
      expect(model.requests).toHaveLength(1);
      expect(readFileSync(join(workspace, path), 'utf8')).toBe(
        phase === 'published' ? updated : original,
      );
    } finally {
      await runtime?.close();
      removeTemporaryDirectory(root);
    }
  }, 20000);
