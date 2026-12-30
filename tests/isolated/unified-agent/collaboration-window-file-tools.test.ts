import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime, type RunConfiguration } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ExecutionRecord, InteractionRecord } from '@kite-ai/agent/storage';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { createDefaultProcessConfiguration } from '../../../apps/service/src/configuration';
import { routeId } from '../../../apps/service/src/user-configuration';
import { assignmentReply } from '../../../apps/service/test/fixtures/history-review';
import { initializeLivePermissionFixture } from '../../../apps/service/test/fixtures/live-permission-fixture';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../fixtures/test-filesystem';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (name: string, input: object): ModelEvent => ({
  type: 'tool_call',
  id: crypto.randomUUID(),
  name,
  arguments: JSON.stringify(input),
});
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

// Real default policies and native file engine, not paid live providers or UI.
// Active-parent continuation and independent public input roots are separate cases.
const cases = (['accept_edits', 'auto'] as const).flatMap((mode) =>
  (['active_parent', 'run.start', 'input.follow_up'] as const).map((followupKind) => ({
    mode,
    followupKind,
  })),
);
for (const { mode, followupKind } of cases) {
  test(`current window file tools preserve exact two-child approvals: ${mode}, ${followupKind}`, async () => {
    const root = temporaryDirectory('kite-window-file-tools-');
    const workspace = join(root, 'workspace');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
    privateDirectory(workspace);
    privateDirectory(profile.profilePath);
    const targets = ['A', 'B', 'C'].map((label) => join(root, `external-${label}.txt`));
    const bodies = ['A', 'B', 'C'].map((label) => `exact-${label}-${crypto.randomUUID()}\n`);
    const configPath = join(profile.profilePath, 'config.jsonc');
    writeFileSync(
      configPath,
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: 'http://127.0.0.1:1/v1',
            models: { controlled: {} },
          },
        },
        agent: {
          tools: {
            mode: 'selected',
            include: ['files.write', 'task.spawn', 'task.follow_up', 'task.events'],
          },
        },
      }),
    );
    const reviews: string[] = [];
    const decisions = new Map<string, { path: string; resolve(approved: boolean): void }>();
    const reviewer: ModelAdapter = {
      async *stream(request) {
        expect(request.tools).toEqual([]);
        const packet = request.messages.at(-1)!.content;
        if (packet.startsWith('Recorded events\n')) {
          const operation = JSON.parse(packet.split('\n').at(-1)!);
          expect(operation.domain).toBe('delegation');
          reviews.push(operation.operation);
          yield { type: 'text_delta', text: assignmentReply() };
        } else {
          const proposal = JSON.parse(packet);
          expect(proposal).toMatchObject({
            purpose: 'tool_action',
            domain: 'files',
            operation: 'write',
            target: { definitionId: 'files.write' },
          });
          const path = proposal.observations.path;
          expect(targets).toContain(path);
          expect(packet).not.toContain(bodies[targets.indexOf(path)]!);
          const id = request.requestId.slice('action-review-'.length);
          expect(request.requestId).toBe('action-review-' + id);
          expect(decisions.has(id)).toBe(false);
          const decision = Promise.withResolvers<boolean>();
          decisions.set(id, { path, resolve: decision.resolve });
          reviews.push('files.write');
          const approve = await decision.promise;
          yield {
            type: 'text_delta',
            text: JSON.stringify({
              risk: 'medium',
              authorization: 'high',
              scopeMatch: approve ? 'matched' : 'limit_violated',
              prohibited: !approve,
              reason: 'Controlled file decision.',
              recommendation: 'Check the intended target.',
            }),
          };
        }
        yield finish;
      },
    };
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: configPath,
      localCodex: false,
      browser: false,
      credentialBackend: createTemporaryCredentialBackend(),
    });
    const store = await openSqliteStore(profile);
    const locks = createWorkspaceSerialLocks(profile);
    host.bindWorkspaceSerialLocks?.(locks);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const identity = { expectedStoreId, subjectId: 'owner' };
    const modelSteps = new Map<string, number>();
    let childA = '',
      targetA = '';
    let followupDispatched = false;
    let parentPaused = false;
    let releaseFollowup!: () => void;
    const followupReady = new Promise<void>((resolve) => {
      releaseFollowup = resolve;
    });
    const seenInputs: { path: string; input: object }[] = [];
    const model: ModelAdapter = {
      async *stream(request, context) {
        const execution = (await store.getExecution(request.requestId))!;
        const runId = execution.runId!;
        const step = modelSteps.get(runId) ?? 0;
        modelSteps.set(runId, step + 1);
        expect(step).toBeLessThan(12);
        const tools = request.tools.map((tool) => tool.id);
        expect(tools).not.toContain('write_user_file');
        if (execution.sessionId !== 'parent') {
          expect(tools).toContain('write_file');
          expect(tools).not.toContain('spawn_agent');
          const users = request.messages.filter((message) => message.role === 'user');
          const marker = users.at(-1)!.content;
          const index = marker.includes('WRITE:C') ? 2 : marker.includes('WRITE:A') ? 0 : 1;
          if (step === 0) {
            const write = request.tools.find((tool) => tool.id === 'write_file')!;
            expect(object(write.inputSchema.properties)).not.toHaveProperty('base_ref');
            expect(object(write.inputSchema.properties)).not.toHaveProperty('base');
            const input = { path: targets[index]!, content: bodies[index]! };
            seenInputs.push({ path: input.path, input });
            yield call('write_file', input);
            yield { ...finish, reason: 'tool_calls' };
          } else {
            const result = request.messages.filter((message) => message.role === 'tool').at(-1)!;
            if (index === 1)
              expect(result.content).toContain(
                mode === 'auto' ? 'Controlled file decision.' : 'approval_denied',
              );

            yield { type: 'text_delta', text: `WROTE ${bodies[index]}` };
            yield finish;
          }
          return;
        }
        if (step === 0 && execution.originCommandId === 'second') {
          expect(
            request.messages.some(
              (message) =>
                message.role === 'user' &&
                message.content === 'Continue the same child with WRITE:C.' &&
                message.sourceIds?.includes('second'),
            ),
          ).toBe(true);
          followupDispatched = true;
          yield call('follow_up_agent', { target: targetA, message: 'WRITE:C' });
          yield { ...finish, reason: 'tool_calls' };
          return;
        }
        if (step === 0) {
          yield call('spawn_agent', { message: 'WRITE:A', task_name: 'A' });
          yield call('spawn_agent', { message: 'WRITE:B', task_name: 'B' });
          yield { ...finish, reason: 'tool_calls' };
          return;
        }
        await until(async () => {
          context.signal.throwIfAborted();
          const carriers = (await store.listExecutions('parent')).filter((e) => e.childSessionId);
          return carriers.length === (followupDispatched ? 3 : 2) &&
            carriers.every((e) => ['succeeded', 'failed', 'cancelled'].includes(e.status))
            ? true
            : undefined;
        });
        if (!followupDispatched && followupKind !== 'active_parent') {
          yield finish;
        } else if (!followupDispatched) {
          parentPaused = true;
          await new Promise<void>((resolve, reject) => {
            const aborted = () => reject(context.signal.reason);
            context.signal.addEventListener('abort', aborted, { once: true });
            void followupReady.then(() => {
              context.signal.removeEventListener('abort', aborted);
              resolve();
            });
            if (context.signal.aborted) aborted();
          });
          context.signal.throwIfAborted();
          followupDispatched = true;
          yield call('follow_up_agent', { target: targetA, message: 'WRITE:C' });
          yield { ...finish, reason: 'tool_calls' };
        } else yield finish;
      },
    };
    const inject = (binding: RunConfiguration) => {
      if (binding.permissions?.shellReviewer) binding.permissions.shellReviewer.model = reviewer;
      return { ...binding, model };
    };
    const runtime = createRuntime({
      ...host,
      store,
      permissions: host.permissions!,
      artifacts: createArtifactStore({ profile, store }),
      workspaceSerialLocks: locks,
      modelConcurrency: 4,
      async resolveRunConfiguration(input) {
        return inject(await host.resolveRunConfiguration!(input));
      },
      async resolveChildRunConfiguration(input) {
        return inject(await host.resolveChildRunConfiguration!(input));
      },
    });
    const controls = host.permissionManagement!(runtime);
    const until = async <T>(read: () => Promise<T | undefined>) => {
      const deadline = Date.now() + 12000;
      for (;;) {
        const value = await read();
        if (value !== undefined) return value;
        if (Date.now() >= deadline) throw Error('window_file_tools_deadline');
        await Bun.sleep(5);
      }
    };
    const pending = async () =>
      (await runtime.listInteractions({ expectedStoreId, sessionId: 'parent', state: 'pending' }))
        .interactions;
    const answer = (card: InteractionRecord, approve: boolean) =>
      runtime.answerInteraction({
        ...identity,
        commandId: `answer-${card.id}`,
        presentationSessionId: 'parent',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: approve
          ? { kind: 'approval', decision: 'approve', optionId: 'once' }
          : { kind: 'approval', decision: 'deny' },
      });
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'owned',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...identity,
        commandId: 'create',
        sessionId: 'parent',
        workspaceId: 'w',
        title: 'Window tools',
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        ...identity,
        sessionId: 'parent',
        workspaceId: 'w',
        mode,
        trusted: true,
      });
      await runtime.submitCommand({
        ...identity,
        commandId: 'first',
        sessionId: 'parent',
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'controlled'),
          content: 'Two exact child writes.',
        },
      });
      // The human and automatic gates both bind an original execution. Only
      // the human path has an Interaction and an answer command.
      type Write = { tool: ExecutionRecord; card?: InteractionRecord };
      const pendingWrites = async (cards: readonly InteractionRecord[]): Promise<Write[]> => {
        if (mode === 'auto') {
          expect(cards).toHaveLength(0);
          const tools = await Promise.all(
            [...decisions.keys()].map((id) => store.getExecution(id)),
          );
          return tools
            .filter((tool): tool is ExecutionRecord => tool?.status === 'planned')
            .map((tool) => ({ tool }));
        }
        expect(cards.every((card) => card.definitionId === 'files.write')).toBe(true);
        return Promise.all(
          cards.map(async (card) => ({
            tool: (await store.getExecution(card.executionId))!,
            card,
          })),
        );
      };
      const writes = await until(async () => {
        const value = await pendingWrites(await pending());
        return value.length === 2 ? value : undefined;
      });
      const byPath = (write: Write) => String(object(write.tool.input).path);
      const decide = async (write: Write, approved: boolean) => {
        if (write.card) await answer(write.card, approved);
        else decisions.get(write.tool.id)!.resolve(approved);
      };
      const assertStillPending = async (write: Write) => {
        const current = await store.getExecution(write.tool.id);
        expect(current?.status).toBe('planned');
        expect(current?.authorization?.dispatched).not.toBe(true);
        if (write.card) {
          expect(
            (
              await runtime.getInteraction({
                expectedStoreId,
                sessionId: 'parent',
                interactionId: write.card.id,
              })
            )?.state,
          ).toBe('pending');
        } else {
          expect(decisions.get(write.tool.id)?.path).toBe(byPath(write));
          expect(current?.authorization?.check).toMatchObject({
            executionId: write.tool.id,
            status: 'running',
            requireApproval: false,
          });
          expect(current?.authorization?.human).toBeUndefined();
        }
      };
      const a = writes.find((write) => byPath(write) === targets[0])!;
      const b = writes.find((write) => byPath(write) === targets[1])!;
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a.tool.sessionId).not.toBe(b.tool.sessionId);
      expect((await store.getView('parent')).runs.some((run) => run.isActive)).toBe(true);
      expect(targets.every((target) => !existsSync(target))).toBe(true);
      const originalCarriers = (await store.listExecutions('parent')).filter(
        (entry) => entry.childSessionId,
      );
      expect(originalCarriers).toHaveLength(2);
      for (const write of writes) {
        const { tool, card } = write;
        await assertStillPending(write);
        if (card) {
          expect(card).toMatchObject({
            definitionId: 'files.write',
            definitionVersion: '3',
            presentationSessionId: 'parent',
            originStoreId: expectedStoreId,
          });
          expect(tool.sessionId).toBe(card.sessionId);
          expect(tool.runId).toBe(card.runId);
        }
        expect(tool).toMatchObject({
          definitionId: 'files.write',
          definitionVersion: '3',
          originStoreId: expectedStoreId,
          status: 'planned',
        });
        expect(tool.authorization?.dispatched).not.toBe(true);
        expect(tool.input).toEqual({
          path: byPath(write),
          content: bodies[targets.indexOf(byPath(write))]!,
        });
        if (card) expect(object(card.request).input).toEqual(tool.input);
        expect((await store.getSession(tool.sessionId))?.parentSessionId).toBe('parent');
        const carrier = originalCarriers.find((entry) => entry.childSessionId === tool.sessionId)!;
        const spawn = (await store.getExecution(carrier.parentExecutionId!))!;
        expect(spawn).toMatchObject({
          sessionId: 'parent',
          definitionId: 'task.spawn',
          definitionVersion: '1',
          status: 'succeeded',
        });
        expect(object(carrier.reference).runId).toBe(tool.runId);
        expect(carrier.rootWorkCommandId).toBe(tool.rootWorkCommandId);
        expect(carrier.rootWorkSeq).toBe(tool.rootWorkSeq);
      }
      expect((await controls.readMode({ ...identity, sessionId: 'parent' })).mode).toBe(mode);
      await decide(a, true);
      await until(async () =>
        (await store.getExecution(a.tool.id))?.status === 'succeeded' ? true : undefined,
      );
      expect(readFileSync(targets[0]!, 'utf8')).toBe(bodies[0]!);
      await assertStillPending(b);
      expect((await store.getExecution(b.tool.id))?.authorization?.dispatched).not.toBe(true);
      expect(existsSync(targets[1]!)).toBe(false);
      await decide(b, false);
      await until(async () => {
        const settled = await Promise.all(
          originalCarriers.map((entry) => store.getExecution(entry.id)),
        );
        return settled.every(
          (entry) => entry && ['succeeded', 'failed', 'cancelled'].includes(entry.status),
        )
          ? true
          : undefined;
      });
      const denied = (await store.getExecution(b.tool.id))!;
      if (mode === 'auto') {
        expect(denied.authorization?.check?.decision).toBe('reject');
        expect(denied.authorization?.dispatched).toBe(false);
        expect((await store.getExecution(a.tool.id))?.authorization?.check?.decision).toBe(
          'approve_once',
        );
      } else expect(denied.result).toMatchObject({ content: 'approval_denied' });
      expect(existsSync(targets[1]!)).toBe(false);
      const originalCarrier = originalCarriers.find(
        (entry) => entry.childSessionId === a.tool.sessionId,
      )!;
      const originalSource = (await store.getExecution(originalCarrier.parentExecutionId!))!;
      const originalParentRunId = originalSource.runId!;
      if (followupKind === 'active_parent') {
        await until(async () => (parentPaused ? true : undefined));
      } else {
        await runtime.waitForCommand('first', { timeoutMs: 10000 });
        await until(async () =>
          (await store.getView('parent')).runs.every((run) => !run.isActive) ? true : undefined,
        );
      }
      const oldParentRun = await store.getRun(originalParentRunId);
      const oldChildRun = await store.getRun(a.tool.runId!);
      const oldCarrier = (await store.getExecution(originalCarrier.id))!;
      const checkOriginal = async () => {
        const current = (await store.getExecution(originalCarrier.id))!;
        if (oldCarrier!.delivery === 'pending' && current.delivery === 'consumed') {
          expect(current.resultAcceptance).not.toBeNull();
          expect(current).toEqual({
            ...oldCarrier,
            delivery: 'consumed',
            resultAcceptance: current.resultAcceptance,
          });
        } else expect(current).toEqual(oldCarrier);
      };
      const oldTool = await store.getExecution(a.tool.id);
      const originalCard = () =>
        a.card &&
        runtime.getInteraction({
          expectedStoreId,
          sessionId: 'parent',
          interactionId: a.card.id,
        });
      const oldCard = await originalCard();
      childA = a.tool.sessionId;
      targetA =
        'a' +
        (
          await store.listStableAgents({
            ...identity,
            sessionId: 'parent',
            extensionId: 'builtin.task',
          })
        ).items.find((e) => e.agentId === childA)!.seq;
      if (followupKind === 'active_parent') {
        releaseFollowup();
      } else {
        expect(oldParentRun).toMatchObject({ status: 'completed', isActive: false });
        await runtime.submitCommand({
          ...identity,
          commandId: 'second',
          sessionId: 'parent',
          request:
            followupKind === 'input.follow_up'
              ? {
                  kind: 'input.follow_up',
                  content: 'Continue the same child with WRITE:C.',
                  afterRunId: originalParentRunId,
                  contextSelectionId: (await store.getView('parent')).session.contextSelectionId,
                }
              : {
                  kind: 'run.start',
                  modelId: routeId('local', 'controlled'),
                  content: 'Continue the same child with WRITE:C.',
                },
        });
      }
      let delegationCard: InteractionRecord | undefined;
      const next = await until(async () => {
        const value = await pending();
        for (const card of value)
          if (card.definitionId === 'task.follow_up') {
            expect(mode).toBe('accept_edits');
            delegationCard = card;
            expect(object(object(card.request).input)).toMatchObject({
              agentId: targetA,
              content: 'WRITE:C',
            });
            await answer(card, true);
            return undefined;
          }
        return (await pendingWrites(value)).find((write) => byPath(write) === targets[2]);
      });
      expect(next.tool).toMatchObject({
        sessionId: childA,
        definitionId: 'files.write',
        definitionVersion: '3',
      });
      if (next.card) {
        expect(next.card).toMatchObject({
          sessionId: childA,
          definitionId: 'files.write',
          definitionVersion: '3',
          presentationSessionId: 'parent',
        });
        expect(next.card.id).not.toBe(a.card!.id);
      }
      expect(next.tool.runId).not.toBe(a.tool.runId);
      expect(next.tool.id).not.toBe(a.tool.id);
      if (next.card)
        expect(object(next.card.request).input).toEqual({ path: targets[2], content: bodies[2] });
      expect(next.tool.input).toEqual({ path: targets[2]!, content: bodies[2]! });
      expect(existsSync(targets[2]!)).toBe(false);
      expect((await store.getExecution(next.tool.id))?.authorization?.dispatched).not.toBe(true);
      expect(await store.getExecution(a.tool.id)).toEqual(oldTool);
      expect(await originalCard()).toEqual(oldCard);
      // Repeating the original answer receipt cannot approve a later child call.
      await decide(a, true);
      await assertStillPending(next);
      expect(existsSync(targets[2]!)).toBe(false);
      const nextCarrier = (await store.listExecutions('parent')).find(
        (entry) => object(entry.reference).runId === next.tool.runId,
      )!;
      const source = (await store.getExecution(nextCarrier.parentExecutionId!))!;
      const parentRun = (await store.getRun(source.runId!))!;
      const parentCommand = (await store.getCommand(parentRun.originCommandId))!;
      const childRun = (await store.getRun(next.tool.runId!))!;
      const childCommand = (await store.getCommand(childRun.originCommandId))!;
      const nextTool = (await store.getExecution(next.tool.id))!;
      expect(nextCarrier.id).not.toBe(originalCarrier.id);
      expect(nextCarrier.childSessionId).toBe(childA);
      expect(source).toMatchObject({
        sessionId: 'parent',
        definitionId: 'task.follow_up',
        definitionVersion: '1',
        status: 'succeeded',
        input: { agentId: targetA, content: 'WRITE:C' },
      });
      if (mode === 'auto') {
        expect(delegationCard).toBeUndefined();
        expect(source.authorization?.human).toBeUndefined();
        expect(source.authorization?.check?.decision).toBe('approve_once');
      } else {
        expect(delegationCard).toBeDefined();
        const delegationAnswer = (await runtime.getInteraction({
          expectedStoreId,
          sessionId: 'parent',
          interactionId: delegationCard!.id,
        }))!;
        expect(delegationAnswer).toMatchObject({
          state: 'answered',
          executionId: source.id,
          runId: parentRun.id,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
        expect(delegationAnswer.acceptedDecisionRevision).not.toBeNull();
        expect(source.interactionBinding).toEqual({
          interactionId: delegationAnswer.id,
          decisionRevision: delegationAnswer.acceptedDecisionRevision,
        });
        expect(source.authorization?.human).toMatchObject({
          interactionId: delegationAnswer.id,
          accepted: true,
          decision: 'approve',
          optionId: 'once',
        });
      }
      expect(childRun.carrierExecutionId).toBe(nextCarrier.id);
      expect(childCommand).toMatchObject({
        id: `child-start-${nextCarrier.id}`,
        sessionId: childA,
        kind: 'input.follow_up',
        request: { kind: 'input.follow_up', afterRunId: a.tool.runId, content: 'WRITE:C' },
      });
      for (const fact of [source, parentRun, nextCarrier, childRun, childCommand, nextTool]) {
        expect(fact.originStoreId).toBe(expectedStoreId);
        expect(fact.rootWorkCommandId).toBe(parentCommand.id);
        expect(fact.rootWorkSeq).toBe(parentCommand.seq);
      }
      if (followupKind === 'active_parent') {
        expect(parentRun.id).toBe(originalParentRunId);
        expect(parentCommand.id).toBe('first');
      } else {
        expect(parentRun.id).not.toBe(originalParentRunId);
        expect(parentCommand).toMatchObject({
          id: 'second',
          kind: followupKind,
          sessionId: 'parent',
          status: 'applied',
          rootWorkCommandId: 'second',
          receipt: { runId: parentRun.id },
          request: { kind: followupKind, content: 'Continue the same child with WRITE:C.' },
        });
        if (followupKind === 'input.follow_up') {
          expect(parentCommand.request).toMatchObject({
            afterRunId: originalParentRunId,
            contextSelectionId: oldParentRun!.contextSelectionId,
          });
        }
        expect(parentCommand.rootWorkCommandId).not.toBe(originalCarrier.rootWorkCommandId);
        expect(parentCommand.rootWorkSeq).not.toBe(originalCarrier.rootWorkSeq);
        expect(await store.getRun(originalParentRunId)).toEqual(oldParentRun);
      }
      expect(await store.getRun(a.tool.runId!)).toEqual(oldChildRun);
      await checkOriginal();
      await decide(next, true);
      await runtime.waitForCommand(followupKind === 'active_parent' ? 'first' : 'second', {
        timeoutMs: 10000,
      });
      expect(await store.getExecution(a.tool.id)).toEqual(oldTool);
      expect(await store.getRun(a.tool.runId!)).toEqual(oldChildRun);
      await checkOriginal();
      expect(await originalCard()).toEqual(oldCard);
      if (followupKind !== 'active_parent')
        expect(await store.getRun(originalParentRunId)).toEqual(oldParentRun);
      const completedCarrier = (await store.getExecution(nextCarrier.id))!;
      expect(completedCarrier.status).toBe('succeeded');
      expect(completedCarrier.resultAcceptance).toMatchObject({
        runId: parentRun.id,
        resultRevision: completedCarrier.resultRevision,
        selectionId: parentRun.contextSelectionId,
      });
      expect(String(object(completedCarrier.result).content)).toContain(bodies[2]!);
      expect(readFileSync(targets[2]!, 'utf8')).toBe(bodies[2]!);
      expect(
        (await store.listExecutions(childA)).filter(
          (entry) => entry.definitionId === 'files.write',
        ),
      ).toHaveLength(2);
      expect(
        (await store.listExecutions('parent')).filter((entry) => entry.childSessionId),
      ).toHaveLength(3);
      expect(seenInputs).toHaveLength(3);
      expect(
        seenInputs.every(
          ({ input }) => !Object.hasOwn(input, 'base') && !Object.hasOwn(input, 'base_ref'),
        ),
      ).toBe(true);
      expect((await controls.readMode({ ...identity, sessionId: 'parent' })).mode).toBe(mode);
      if (mode === 'auto') {
        expect(reviews.sort()).toEqual([
          'files.write',
          'files.write',
          'files.write',
          'task.follow_up',
          'task.spawn',
          'task.spawn',
        ]);
        expect((await store.getExecution(next.tool.id))?.authorization?.check?.decision).toBe(
          'approve_once',
        );
        expect(await pending()).toHaveLength(0);
      } else expect(reviews).toHaveLength(0);
    } finally {
      for (const decision of decisions.values()) decision.resolve(false);
      await runtime.close();
      releaseFollowup();
      await locks.close();
      await store.close();
      removeTemporaryDirectory(root);
    }
  }, 40000);
}
