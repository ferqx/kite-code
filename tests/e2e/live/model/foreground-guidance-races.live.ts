import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { NativeCaller } from '../../../../apps/desktop/electron/native-caller';
import type { NativeState } from '../../../../apps/desktop/src/native-bridge';
import { nativeTextIntent } from '../../../../apps/desktop/src/native-input';
import { memoryPrivateData } from '../../../../apps/desktop/test/private-data.fixture';
import { temporaryDirectory } from '../../../fixtures/test-filesystem';
import { createLiveModelFixture } from './live-model-fixture';

const output = Bun.argv[2];
if (process.env.KITE_RUN_LIVE_CODEX_GUIDANCE !== '1' || !output || !isAbsolute(output))
  throw Error('Use KITE_RUN_LIVE_CODEX_GUIDANCE=1 and a new absolute evidence directory.');
mkdirSync(output, { mode: 0o700 });
const live = await createLiveModelFixture({
  model: 'gpt-6-luna',
  reasoningEffort: 'medium',
  requestLimit: 25,
  timeoutMs: 600_000,
});
const scenarios = [
  'model-response-in-flight',
  'finished-before-prepare',
  'finished-before-post',
  'receipt-connection-lost',
  'cancel-accepted-guidance',
  'selection-changed',
  'attachment-and-next-run-options',
  'identical-text-distinct-inputs',
  'repeat-click-and-second-guidance',
  'cancel-original-with-pending-guidance',
] as const;
const selectedCases = Bun.argv
  .find((value) => value.startsWith('--cases='))
  ?.slice(8)
  .split(',');
assert(selectedCases?.every((value) => scenarios.some((entry) => entry === value)) ?? true);
const results: Record<string, unknown>[] = [];

for (const scenario of scenarios) {
  if (selectedCases && !selectedCases.includes(scenario)) continue;
  const withAttachment = scenario === 'attachment-and-next-run-options';
  const identicalText = scenario === 'identical-text-distinct-inputs';
  const repeatedClick = scenario === 'repeat-click-and-second-guidance';
  const cancelledRun = scenario === 'cancel-original-with-pending-guidance';
  const root = temporaryDirectory('kite-real-guidance-race-');
  const profile = { dataRoot: join(root, 'data'), profile: 'live' };
  const store = await openSqliteStore(profile);
  const { storeId: expectedStoreId } = await store.getMetadata();
  const release = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  const requests: ModelRequest[] = [];
  const model: ModelAdapter = {
    describeRequest: live.model.describeRequest,
    async *stream(request, options) {
      const first = requests.length === 0;
      requests.push(structuredClone(request));
      for await (const event of live.model.stream(request, options)) {
        if (first && event.type === 'finish') {
          reached.resolve();
          await release.promise;
        }
        yield event;
      }
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: live.modelId,
    supportsExtensionInputs: true,
    supportsSelectedSkills: true,
    resolveRunConfiguration: async () => ({ model, modelId: live.modelId, snapshot: null }),
    permissions: { authorize: async () => ({ allowed: true, revision: 'isolated-guidance-race' }) },
  });
  const service = await startService({
    runtime,
    profile: { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'guide-race' },
    buildId: 'real-guidance-race',
    subjectId: 'owner',
  });
  const expected = {
    profile: service.bootstrap.profile,
    apiMajor: 1,
    requiredCapabilities: ['commands', 'inputs', 'pending_input_queue', 'run_extension_inputs'],
  };
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected,
  });
  const data = memoryPrivateData();
  let posts = 0;
  let lost: string | undefined;
  const events: string[] = [];
  const relay =
    scenario === 'receipt-connection-lost'
      ? Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          idleTimeout: 0,
          async fetch(request, server) {
            const url = new URL(request.url);
            const headers = new Headers(request.headers);
            headers.set('host', new URL(service.endpoint).host);
            const body = request.method === 'POST' ? await request.text() : undefined;
            const intent = body ? JSON.parse(body) : undefined;
            const response = await fetch(`${service.endpoint}${url.pathname}${url.search}`, {
              method: request.method,
              headers,
              ...(body === undefined ? {} : { body }),
            });
            if (intent?.kind === 'input.steer') {
              posts++;
              assert.equal(response.ok, true);
              await response.arrayBuffer();
              lost = intent.commandId;
              events.push('accepted-before-connection-close');
              void server.stop(true);
            }
            return response;
          },
        })
      : undefined;
  const callerClient = relay
    ? createClient({ endpoint: relay.url.href, token: service.bootstrap.token, expected })
    : client;
  await client.connect();
  if (relay) await callerClient.connect();
  let native = new NativeCaller(callerClient, () => {}, data);
  try {
    await client.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: '合成发货数据',
      rootUri: pathToFileURL(root).href,
    });
    for (const sessionId of ['root', 'aside'])
      await client.createSession({
        expectedStoreId,
        sessionId,
        workspaceId: 'w',
        commandId: `seed-${sessionId}`,
        title: sessionId,
      });
    await client.startRun('root', {
      expectedStoreId,
      commandId: 'original',
      kind: 'run.start',
      content: '发货例行核对。已发 7 箱，待发 3 箱。请写一句给仓库同事的状态，不调用工具。',
    });
    const modelDeadline = AbortSignal.any([AbortSignal.timeout(55_000), live.signal]);
    await Promise.race([
      reached.promise,
      new Promise<never>((_resolve, reject) =>
        modelDeadline.addEventListener('abort', () => reject(modelDeadline.reason), { once: true }),
      ),
    ]);
    const attached = (await native.invoke({ method: 'attach' })) as NativeState;
    const { generation } = attached;
    const state = (await native.invoke({
      method: 'select',
      generation,
      sessionId: 'root',
    })) as NativeState;
    const body = '请给我一条单独的进度回复，回复里注明还剩 3 箱待发。';
    const file = join(root, 'supplier-memo.txt');
    const files = withAttachment
      ? [{ name: 'supplier-memo.txt', uri: pathToFileURL(file).href }]
      : undefined;
    if (files) writeFileSync(file, '收货备注：三箱待发。', { mode: 0o600 });
    const input = {
      ...nativeTextIntent(state.selection!, 'queued', body),
      ...(files ? { files } : {}),
    };
    assert.equal(input.kind, 'input.follow_up');
    if (input.kind !== 'input.follow_up') throw Error('active ordinary input was not queued');
    const oldRun = input.afterRunId!;
    await client.followUp('root', input);
    if (identicalText) await client.followUp('root', { ...input, commandId: 'same-body' });
    const secondBody = '请再补一句，7 箱已经发出。';
    if (repeatedClick)
      await client.followUp('root', { ...input, commandId: 'second-queued', content: secondBody });
    if (withAttachment) {
      const plan = nativeTextIntent(state.selection!, 'plan-option', '请拟订下次备货计划。', true);
      if (plan.kind !== 'input.follow_up') throw Error('planning input did not queue');
      await client.followUp('root', plan);
      await client.followUp('root', {
        ...input,
        commandId: 'skill-option',
        content: '请按已经选择的技能另开一轮。',
        files: undefined,
        selectedSkills: ['fixture-skill'],
      });
    }
    assert.equal(requests.length, 1);
    const queue = async () => {
      const observed = await native.invoke({
        method: 'input.queue.read',
        generation,
        viewSelection: state.selection!.viewSelection!,
        historyEpoch: state.historyEpoch ?? 0,
        readId: crypto.randomUUID(),
      });
      assert(observed && 'observationId' in observed && 'entries' in observed);
      return observed;
    };
    let observed = await queue();
    assert.equal(observed.entries.find(({ id }) => id === input.commandId)?.steerable, true);
    if (withAttachment) {
      for (const id of ['plan-option', 'skill-option']) {
        assert.equal(observed.entries.find((row) => row.id === id)?.steerable, false);
        await assert.rejects(
          () =>
            native.invoke({
              method: 'input.queue.steer',
              generation,
              observationId: observed.observationId,
              targetCommandId: id,
            }),
          { code: 'input_queue_observation_unavailable' },
        );
        assert.equal((await client.getCommand(id)).status, 'accepted');
        await client.cancelCommand('root', {
          expectedStoreId,
          commandId: `cancel-${id}`,
          kind: 'command.cancel',
          targetCommandId: id,
        });
        observed = await queue();
      }
      events.push('plan-and-skill-remained-separate-queued-work');
    }
    const finishOriginal = async () => {
      release.resolve();
      await runtime.waitForCommand('queued', { timeoutMs: 60_000, signal: live.signal });
      assert.equal((await store.getRun(oldRun))?.status, 'completed');
    };
    const steer = client.steer.bind(client);
    if (!relay)
      client.steer = async (...args) => {
        posts++;
        if (scenario === 'finished-before-post') {
          await finishOriginal();
          events.push('original-finished-before-steer-post');
        }
        return steer(...args);
      };
    if (scenario === 'finished-before-prepare') {
      await finishOriginal();
      events.push('original-finished-before-main-prepare');
    }
    if (scenario === 'selection-changed')
      await native.invoke({ method: 'select', generation, sessionId: 'aside' });
    const click = (targetCommandId = input.commandId) =>
      native.invoke({
        method: 'input.queue.steer',
        generation,
        observationId: observed.observationId,
        targetCommandId,
      });
    let deliveredId = input.commandId;
    let secondGuideId: string | undefined;
    let expectedRuns = 2;
    if (scenario === 'selection-changed') {
      await assert.rejects(() => click(), { code: 'input_queue_observation_unavailable' });
      assert.equal((await client.getCommand(input.commandId)).status, 'accepted');
      await finishOriginal();
    } else {
      const result = await click();
      if (scenario.startsWith('finished-')) {
        assert.deepEqual(result, {
          kind: 'input.queue.continuing',
          targetCommandId: input.commandId,
        });
      } else {
        assert(result && 'phase' in result && 'request' in result);
        assert.equal(result.request.kind, 'input.steer');
        deliveredId = result.request.commandId;
        assert.equal(
          requests.length,
          1,
          'no model can receive guidance before the in-flight request finishes',
        );
        if (scenario === 'receipt-connection-lost') {
          assert.equal(result.phase, 'unknown');
          assert.equal(deliveredId, lost);
          await native.disposeNetwork();
          native = new NativeCaller(client, () => {}, data);
          const attached = (await native.invoke({ method: 'attach' })) as NativeState;
          const recovered = await native.invoke({
            method: 'caller.lookup',
            generation: attached.generation,
            commandId: deliveredId,
          });
          assert(recovered && 'phase' in recovered);
          assert.equal(recovered.phase, 'accepted');
          assert.equal(posts, 1);
        } else assert.equal(result.phase, 'accepted');
        if (repeatedClick) {
          await assert.rejects(
            () => click(),
            (error: unknown) => {
              const code = (error as { code?: string })?.code;
              return (
                code === 'input_queue_target_unavailable' ||
                code === 'input_queue_observation_unavailable'
              );
            },
          );
          assert.equal(posts, 1);
          observed = await queue();
          const second = await click('second-queued');
          assert(second && 'phase' in second && second.phase === 'accepted');
          secondGuideId = second.request.commandId;
          assert.equal(requests.length, 1);
          events.push('repeat-click-rejected-and-distinct-guidance-accepted');
        }
        if (scenario === 'cancel-accepted-guidance')
          await client.cancelCommand('root', {
            expectedStoreId,
            commandId: 'withdraw-guidance',
            kind: 'command.cancel',
            targetCommandId: deliveredId,
          });
        if (cancelledRun)
          await client.cancelCommand('root', {
            expectedStoreId,
            commandId: 'stop-original',
            kind: 'command.cancel',
            targetCommandId: 'original',
          });
        expectedRuns = 1;
        release.resolve();
        await runtime.waitForCommand('original', { timeoutMs: 55_000, signal: live.signal });
        if (identicalText) {
          await runtime.waitForCommand('same-body', { timeoutMs: 55_000, signal: live.signal });
          expectedRuns = 2;
        }
      }
    }
    const view = await client.getView('root');
    assert.equal(view.runs.length, expectedRuns);
    assert.ok(
      view.runs.every(({ status }) => status === (cancelledRun ? 'cancelled' : 'completed')),
    );
    const saved = view.messages.filter(({ role, content }) => role === 'user' && content === body);
    const receiving = requests.filter(({ messages }) =>
      messages.some(({ sourceIds }) => sourceIds?.includes(deliveredId)),
    );
    const cancelled = scenario === 'cancel-accepted-guidance' || cancelledRun;
    assert.equal(
      posts,
      scenario === 'finished-before-prepare' || scenario === 'selection-changed'
        ? 0
        : repeatedClick
          ? 2
          : 1,
    );
    assert.equal(saved.length, cancelled ? 0 : identicalText ? 2 : 1);
    assert.equal(receiving.length, cancelled ? 0 : identicalText ? 2 : 1);
    assert.equal(requests.length, cancelled ? 1 : identicalText ? 3 : 2);
    if (!cancelled) {
      assert.equal(saved[0]?.originCommandId, deliveredId);
      assert.equal(saved[0]?.runId === oldRun, expectedRuns === 1 || identicalText);
      const firstDelivery = receiving[0]?.messages.filter(
        ({ role, sourceIds }) => role === 'user' && sourceIds?.includes(deliveredId),
      );
      assert.equal(firstDelivery?.length, 1);
      assert.ok(firstDelivery[0]?.content.includes(body));
      if (files) {
        assert.deepEqual(saved[0]?.files, files);
        const steer = await store.getCommand(deliveredId);
        assert.deepEqual((steer?.request as { files: unknown })?.files, files);
        assert.ok(firstDelivery[0]?.content.includes('supplier-memo.txt'));
      }
      if (identicalText) {
        assert.equal(saved[1]?.originCommandId, 'same-body');
        assert.notEqual(saved[1]?.runId, oldRun);
        assert.equal(
          requests[2]?.messages.filter(
            ({ role, sourceIds }) => role === 'user' && sourceIds?.includes('same-body'),
          ).length,
          1,
        );
      }
      if (secondGuideId) {
        const firstIds = receiving[0]?.messages
          .filter(({ role }) => role === 'user')
          .flatMap(({ sourceIds }) => sourceIds ?? []);
        assert.deepEqual(
          firstIds?.filter((id) => id === deliveredId || id === secondGuideId),
          [deliveredId, secondGuideId],
        );
        const second = view.messages.filter(
          ({ originCommandId }) => originCommandId === secondGuideId,
        );
        assert.equal(second.length, 1);
        assert.equal(second[0]?.runId, oldRun);
        assert.equal(second[0]?.content, secondBody);
      }
    }
    const result = {
      scenario,
      status: 'passed',
      events,
      posts,
      runs: view.runs.length,
      actualRequests: requests.length,
      saved: saved.length,
      providerReceipts: receiving.length,
    };
    results.push(result);
    console.log(JSON.stringify(result));
  } catch (error) {
    const result = {
      scenario,
      status: 'failed',
      error: error instanceof Error ? error.stack : String(error),
      events,
      posts,
      actualRequests: requests.length,
    };
    results.push(result);
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  } finally {
    release.resolve();
    await native.disposeNetwork();
    relay?.stop(true);
    callerClient.disposeNetwork();
    client.disposeNetwork();
    await service.close();
    writeFileSync(
      join(output, 'results.json'),
      JSON.stringify({ model: live.metadata, wire: live.wire, results }, null, 2),
      { mode: 0o600 },
    );
  }
}
