import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { openSqliteStore, resolveProfile } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { NativeCaller } from '../../electron/native-caller';

async function waitUntil(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() >= deadline) throw Error('native_compression_observation_timeout');
    await Bun.sleep(10);
  }
}

test('Native manual compression preserves a finished Shell read and observes a later refusal', async () => {
  const rootPath = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-compression-read-')));
  const selected = { dataRoot: join(rootPath, 'data'), profile: 'new' };
  const store = await openSqliteStore(selected);
  const { storeId } = await store.getMetadata();
  const profile = {
    dataRoot: realpathSync(selected.dataRoot),
    name: selected.profile,
    accessKey: resolveProfile(selected).profileAccessKey,
  };
  const finish = {
    type: 'finish' as const,
    reason: 'stop' as const,
    usage: { inputTokens: 1, outputTokens: 1 },
  };
  const model = createFixedModel([
    [
      { type: 'tool_call', id: 'old-read', name: 'shell.read', arguments: '{}' },
      { ...finish, reason: 'tool_calls' },
    ],
    [{ type: 'text_delta', text: 'The original task has ended.' }, finish],
    [{ type: 'text_delta', text: 'Summary of the original task.' }, finish],
  ]);
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile: selected, store }),
    modelId: 'fixed',
    model,
    compressor: {
      id: 'fixture.compressor',
      version: '1',
      async prepare() {
        return { instructions: 'Summarize the task', snapshot: true };
      },
    },
    extensions: [
      {
        id: 'builtin.shell',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'shell.read',
            version: '1',
            description: 'Simulate an unconfirmed read of an existing Shell result.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            async execute() {
              return { outcome: 'outcome_unknown', content: 'The read had no receipt.' };
            },
          },
        ],
      },
    ],
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'fixture' };
      },
    },
  });
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  let client: ReturnType<typeof createClient> | undefined;
  let caller: NativeCaller | undefined;
  const originalFetch = globalThis.fetch;
  try {
    service = await startService({
      runtime,
      profile,
      buildId: 'native-shell-read',
      subjectId: 'owner',
    });
    const current = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      bootstrap: service.bootstrap,
      expected: { profile, apiMajor: 1, requiredCapabilities: ['context', 'commands'] },
    });
    client = current;
    await current.connect();
    await current.createWorkspace({
      expectedStoreId: storeId,
      id: 'workspace',
      name: 'Workspace',
      rootUri: pathToFileURL(rootPath).href,
    });
    await current.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 'session',
      workspaceId: 'workspace',
      title: 'Historical Shell read',
    });
    await current.startRun('session', {
      kind: 'run.start',
      expectedStoreId: storeId,
      commandId: 'old-task',
      content: 'Read the already available output of the original task.',
    });
    await runtime.waitForCommand('old-task');
    const before = await current.getView('session');
    const oldRead = before.executions.find(({ definitionId }) => definitionId === 'shell.read');
    if (!oldRead?.runId) throw Error('fixture_shell_read_missing');
    expect(oldRead.status).toBe('outcome_unknown');
    expect(await current.getRun(oldRead.runId)).toMatchObject({
      status: 'completed',
      isActive: false,
    });

    const native = new NativeCaller(current, () => {});
    caller = native;
    await native.invoke({ method: 'attach' });
    const { generation } = native.state();
    await native.invoke({ method: 'select', generation, sessionId: 'session' });
    await native.invoke({ method: 'permission.refresh', generation });
    const compact = async (commandId: string) => {
      await waitUntil(() => {
        const { selection } = native.state();
        return (
          selection?.session.id === 'session' &&
          !selection.permissionUnavailable &&
          !selection.viewLoading &&
          selection.runs.every((run) => !run.isActive)
        );
      });
      return native.invoke({
        method: 'context.compressCurrent',
        generation,
        sessionId: 'session',
        viewSelection: native.state().selection!.viewSelection!,
        commandId,
      });
    };
    let dropped = false;
    const posted: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        if (init?.method === 'POST' && String(input).endsWith('/context/compress')) {
          posted.push((JSON.parse(String(init.body)) as { commandId: string }).commandId);
          if (!dropped) {
            dropped = true;
            throw new TypeError('fixture_transport_closed_before_receiving_request');
          }
        }
        return originalFetch(input, init);
      },
      originalFetch,
    );
    const failedPost = await compact('compact').catch((error: unknown) => error);
    expect(failedPost).toMatchObject({ code: 'network_outcome_unknown' });
    expect(await store.getCommand('compact')).toBeNull();
    expect(await compact('repeat-compact')).toMatchObject({ id: 'compact', status: 'accepted' });
    expect(posted).toEqual(['compact', 'compact']);
    expect(await store.getCommand('repeat-compact')).toBeNull();
    globalThis.fetch = originalFetch;
    await runtime.waitForCommand('compact');
    await waitUntil(
      () =>
        native
          .state()
          .compressionSubmissions?.some(
            ({ intent, run }) => intent.commandId === 'compact' && run?.status === 'completed',
          ) === true,
    );
    const point = (await current.getContext('session', { storeId })).compression;
    expect(point).toBeDefined();
    expect(native.state().compressionSubmissions![0]?.run).toMatchObject({ status: 'completed' });
    expect(await current.getExecution(oldRead.id)).toEqual(oldRead);
    expect(model.requests).toHaveLength(3);
    expect(model.requests[2]?.tools).toHaveLength(0);

    const startRun = store.startRun.bind(store);
    store.startRun = async (input) => {
      if (input.commandId === 'refused') throw new AgentError('workspace_identity_unavailable');
      return startRun(input);
    };
    expect(await compact('refused')).toMatchObject({ id: 'refused', status: 'accepted' });
    const rejected = await runtime.waitForCommand('refused');
    expect(rejected).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'workspace_identity_unavailable' },
    });
    const observed = () =>
      native.state().compressionSubmissions?.find(({ intent }) => intent.commandId === 'refused');
    await waitUntil(() => observed()?.phase === 'failed');
    expect(observed()).toMatchObject({
      phase: 'failed',
      command: await current.getCommand('refused'),
    });
    expect((await current.getContext('session', { storeId })).compression).toEqual(point);
    expect(await current.getExecution(oldRead.id)).toEqual(oldRead);
    expect(model.requests).toHaveLength(3);
  } finally {
    globalThis.fetch = originalFetch;
    await caller?.close();
    client?.disposeNetwork();
    try {
      if (service) await service.close();
      else await runtime.close();
    } finally {
      await store.close();
      rmSync(rootPath, { recursive: true, force: true });
    }
  }
}, 20000);
