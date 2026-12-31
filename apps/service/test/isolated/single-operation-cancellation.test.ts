import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { InteractionRecord } from '@kite-ai/agent/storage';
import { createFixedModel } from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { fixture } from './full-external-files.fixture';

const authority = { sessionId: 's', subjectId: 'owner' };
const file = (root: string, id: string) => join(root, 'external', `${id}.txt`);
async function until(check: () => boolean | Promise<boolean>) {
  const limit = Date.now() + 10000;
  while (!(await check())) {
    if (Date.now() >= limit) throw Error('original cancellation checkpoint unavailable');
    await Bun.sleep(10);
  }
}
type Scenario = 'list' | 'images' | 'same-path' | 'missing-parent' | 'run-stop' | 'restart';
async function start(scenario: Scenario, fixtureParent?: string) {
  const cards = new Map<string, InteractionRecord>();
  const images = scenario === 'images';
  let observedSibling = 0;
  const f = await fixture({
    fixtureParent,
    images,
    mode: 'accept_edits',
    ...(scenario === 'missing-parent'
      ? {
          async afterAuthorize(request, _decision, { root }) {
            if (
              request.definitionId === 'files.write' &&
              (request.input as { path?: string }).path === file(root, 'b')
            )
              observedSibling++;
          },
        }
      : {}),
    program(_body, step, _actor, { root }) {
      if (step !== 0) return null;
      const write = (id: string) => ({
        name: 'write_file',
        input: { path: file(root, id), content: id },
      });
      if (images)
        return [
          { name: 'view_images', input: { paths: [join(root, 'external', 'a.png')] } },
          write('b'),
        ];
      return [
        write('a'),
        ...(scenario === 'restart' || scenario === 'missing-parent'
          ? []
          : [{ name: 'list_agents', input: {} }]),
        write(scenario === 'same-path' ? 'a' : 'b'),
      ];
    },
    batchAnswer(card) {
      cards.set(card.executionId, card);
      return 'hold';
    },
  });
  if (scenario !== 'missing-parent') mkdirSync(join(f.root, 'external'));
  if (images)
    writeFileSync(
      join(f.root, 'external', 'a.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xLgAAAAASUVORK5CYII=',
        'base64',
      ),
    );
  const work = f.run();
  const tools = async () =>
    (await f.store.listExecutions('s'))
      .filter((row) => row.kind === 'tool')
      .sort((a, b) => a.callId.localeCompare(b.callId));
  try {
    await until(() => cards.size === (scenario === 'restart' ? 2 : 1));
    const first = (await tools())[0]!;
    const card = cards.get(first.id)!;
    expect(card.state).toBe('pending');
    expect(first.authorization?.dispatched).toBe(false);
    if (scenario === 'missing-parent') {
      await until(() => observedSibling > 0);
      expect(cards.size).toBe(1);
      expect(existsSync(join(f.root, 'external'))).toBe(false);
    }
    const scope = { ...authority, expectedStoreId: f.storeId };
    if (scenario === 'run-stop')
      await f.runtime.cancelRun({ ...scope, commandId: 'stop-run', runId: card.runId! });
    else {
      const stop = { ...scope, commandId: 'stop-one', executionId: card.executionId };
      const receipt = await f.runtime.cancelExecution(stop);
      expect(receipt.receipt).toEqual({
        kind: 'execution.cancel',
        executionId: first.id,
        outcome: 'cancel_requested',
        affectedCount: 1,
      });
      await until(async () => (await f.store.getExecution(first.id))?.status === 'cancelled');
      expect(await f.runtime.cancelExecution(stop)).toEqual(receipt);
    }
    return { ...f, tools, work, first, card, cards, observations: () => observedSibling };
  } catch (error) {
    await f.close();
    throw error;
  }
}

const approve = (expectedStoreId: string, card: InteractionRecord) => ({
  expectedStoreId,
  subjectId: 'owner',
  commandId: 'approve-only-b',
  presentationSessionId: card.presentationSessionId,
  interactionId: card.id,
  expectedRevision: card.revision,
  answer: { kind: 'approval' as const, decision: 'approve' as const, optionId: 'once' },
});
for (const scenario of ['list', 'images', 'same-path', 'missing-parent', 'run-stop'] as const)
  test(`single operation cancellation retains exact mixed dependencies: ${scenario}`, async () => {
    const f = await start(scenario);
    try {
      const independent =
        scenario === 'list' || scenario === 'images' || scenario === 'missing-parent';
      if (independent) {
        await Promise.race([until(() => f.cards.size === 2), f.work]);
        expect(f.cards.size).toBe(2);
        if (scenario === 'missing-parent') {
          expect(f.observations()).toBeGreaterThanOrEqual(2);
          expect(existsSync(join(f.root, 'external'))).toBe(false);
        }
        const second = (await f.tools()).at(-1)!;
        expect(second).toMatchObject({ status: 'planned', authorization: { dispatched: false } });
        expect(existsSync(file(f.root, 'b'))).toBe(false);
        const decision = await f.runtime.answerInteraction(
          approve(f.storeId, f.cards.get(second.id)!),
        );
        expect(decision.receipt).toMatchObject({ outcome: 'answer_saved', cancelled: false });
      }
      await f.work;
      const rows = await f.tools();
      expect(rows).toHaveLength(scenario === 'images' || scenario === 'missing-parent' ? 2 : 3);
      expect(rows[0]).toMatchObject({
        id: f.first.id,
        status: 'cancelled',
        authorization: { dispatched: false },
      });
      expect(existsSync(file(f.root, 'a'))).toBe(false);
      if (scenario === 'same-path' || scenario === 'list')
        expect(rows[1]).toMatchObject({ definitionId: 'task.list', status: 'succeeded' });
      if (independent) {
        expect(rows.at(-1)).toMatchObject({
          status: 'succeeded',
          authorization: { dispatched: true },
        });
        expect(readFileSync(file(f.root, 'b'), 'utf8')).toBe('b');
      } else {
        expect(f.cards.size).toBe(1);
        expect(rows.at(-1)?.authorization?.dispatched).toBe(false);
        expect(existsSync(file(f.root, 'b'))).toBe(false);
        if (scenario === 'same-path')
          expect(rows.at(-1)?.result).toMatchObject({
            details: { code: 'tool_dependency_cancelled' },
          });
        else expect(rows.every((tool) => tool.status === 'cancelled')).toBe(true);
      }
      expect((await f.store.getRun(f.card.runId!))?.status).toBe(
        scenario === 'run-stop' ? 'cancelled' : 'completed',
      );
      const receipts = (await f.store.listMessages('s')).filter(
        (message) => message.role === 'tool',
      );
      expect(receipts.map((m) => m.toolCallId).sort()).toEqual(rows.map((r) => r.callId));
    } finally {
      await f.close();
    }
  }, 25000);

const childName = 'capture two original external approvals after exact cancellation';
const parent = process.env.KITE_TEST_SINGLE_CANCEL_PARENT;
if (parent)
  test(childName, async () => {
    const f = await start('restart', parent);
    try {
      const [a, b] = await f.tools();
      expect(a!.status).toBe('cancelled');
      expect(b!.status).toBe('planned');
      const ready = join(parent, 'ready.json');
      writeFileSync(
        `${ready}.tmp`,
        JSON.stringify({
          pid: process.pid,
          root: f.root,
          storeId: f.storeId,
          runId: f.card.runId,
          generation: (await f.store.getSession('s'))!.ownerGeneration,
          a: a!.id,
          b: b!.id,
          card: f.cards.get(b!.id),
        }),
      );
      renameSync(`${ready}.tmp`, ready);
      await f.work;
    } finally {
      await f.close();
    }
  }, 20000);

test('SIGKILL after execution.cancel preserves the original pending sibling through reconciliation and resume', async () => {
  const directory = temporaryDirectory('kite-exact-cancel-');
  const handle = Bun.spawn(
    [process.execPath, 'test', import.meta.path, '--test-name-pattern', childName],
    {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, KITE_TEST_SINGLE_CANCEL_PARENT: directory },
    },
  );
  const stdout = new Response(handle.stdout).text(),
    stderr = new Response(handle.stderr).text();
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let locks: ReturnType<typeof createWorkspaceSerialLocks> | undefined;
  let artifacts: ReturnType<typeof createArtifactStore> | undefined;
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    const ready = join(directory, 'ready.json');
    await until(() => existsSync(ready) || handle.exitCode !== null);
    if (!existsSync(ready)) throw Error((await stdout) + (await stderr));
    const saved = JSON.parse(readFileSync(ready, 'utf8')) as {
      pid: number;
      root: string;
      runId: string;
      storeId: string;
      generation: string;
      a: string;
      b: string;
      card: InteractionRecord;
    };
    expect(saved.pid).toBe(handle.pid);
    handle.kill('SIGKILL');
    expect(await handle.exited).not.toBe(0);
    const profile = selectProfile({ dataRoot: join(saved.root, 'profiles'), profile: 'test' });
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
      hostConfiguration: {
        configuration: {
          tools: [
            'files.read',
            'files.write',
            'files.edit',
            'task.spawn',
            'task.events',
            'task.list',
          ].map((id) => ({ id })),
        },
      },
      localCodex: false,
      credentialBackend: createTemporaryCredentialBackend(),
    });
    store = await openSqliteStore(profile);
    locks = createWorkspaceSerialLocks(profile);
    host.bindWorkspaceSerialLocks?.(locks);
    artifacts = createArtifactStore({ profile, store });
    const model = createFixedModel([
      [
        { type: 'text_delta', text: 'Independent file complete.' },
        { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } },
      ],
    ]);
    runtime = createRuntime({
      ...host,
      store,
      workspaceSerialLocks: locks,
      artifacts,
      permissions: host.permissions!,
      async resolveRecoveryRunConfiguration(input) {
        return { ...(await host.resolveRecoveryRunConfiguration!(input)), model };
      },
    });
    host.permissionManagement!(runtime);
    const scope = { ...authority, expectedStoreId: saved.storeId };
    const original = await store.getExecution(saved.a);
    expect(original).toMatchObject({ status: 'cancelled', authorization: { dispatched: false } });
    const observation = await runtime.reconcileSession({
      ...scope,
      commandId: 'observe',
      expectedOwnerGeneration: saved.generation,
    });
    expect(observation.report?.cancelledExecutionIds).toEqual([saved.b]);
    const resume = {
      ...scope,
      runId: saved.runId,
      commandId: 'resume',
      expectedOwnerGeneration: observation.report!.generation,
    };
    const resumed = await runtime.resumeRun(resume);
    expect(resumed.receipt).toMatchObject({ outcome: 'run_resumed', boundary: 'tool_calls' });
    expect(await store.getInteraction({ ...scope, interactionId: saved.card.id })).toEqual(
      saved.card,
    );
    expect(existsSync(file(saved.root, 'b'))).toBe(false);
    const decision = await runtime.answerInteraction(approve(saved.storeId, saved.card));
    expect(decision.receipt).toMatchObject({ outcome: 'answer_saved', cancelled: false });
    await until(async () => !(await store!.getRun(saved.runId))?.isActive);
    expect(await store.getRun(saved.runId)).toMatchObject({ status: 'completed' });
    expect(await store.getExecution(saved.a)).toEqual(original);
    expect(await store.getExecution(saved.b)).toMatchObject({
      status: 'succeeded',
      authorization: { dispatched: true, human: { accepted: true } },
    });
    expect(existsSync(file(saved.root, 'a'))).toBe(false);
    expect(readFileSync(file(saved.root, 'b'), 'utf8')).toBe('b');
    expect(model.requests).toHaveLength(1);
    expect(
      model.requests[0]!.messages.filter((m) => m.role === 'tool').map((m) => m.toolCallId),
    ).toEqual(['call-root-0-0', 'call-root-0-1']);
    expect(await runtime.resumeRun(resume)).toEqual(resumed);
  } finally {
    if (handle.exitCode === null && handle.signalCode === null) handle.kill('SIGKILL');
    await Promise.allSettled([handle.exited, stdout, stderr]);
    await runtime?.close();
    await locks?.close();
    await artifacts?.close();
    await store?.close();
    removeTemporaryDirectory(directory);
  }
}, 35000);
