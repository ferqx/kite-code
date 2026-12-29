import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { Store } from '@kite-ai/agent/storage';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from './live-permission-fixture';

export const settings = {
  agent: { model: 'owned:fixture' },
  providers: {
    owned: {
      type: 'ollama',
      baseURL: 'http://127.0.0.1:1/v1',
      models: { fixture: { enabled: true } },
    },
  },
};
const finish = (reason: 'tool_calls' | 'stop'): ModelEvent => ({
  type: 'finish',
  reason,
  usage: { inputTokens: 1, outputTokens: 1 },
});
export function hostFor(profile: ReturnType<typeof selectProfile>) {
  return createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    ordinaryHostTools: true,
    localCodex: false,
    browser: false,
    credentialBackend: createTemporaryCredentialBackend(),
    authorizationCheck: {
      id: 'owned-exact-review',
      version: '1',
      modelId: 'fixture',
      model: {
        async *stream() {
          yield {
            type: 'text_delta',
            text: JSON.stringify({ decision: 'approve_once', reason: 'Owned fixture' }),
          };
          yield finish('stop');
        },
      },
    },
  });
}
export async function crashChild(directory: string) {
  const profile = selectProfile({ dataRoot: join(directory, 'data'), profile: 'owned' });
  const workspace = join(directory, 'work');
  privateDirectory(workspace);
  privateDirectory(profile.profilePath);
  writeFileSync(join(profile.profilePath, 'config.jsonc'), JSON.stringify(settings));
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const host = hostFor(profile);
  const identity = { expectedStoreId, subjectId: 'owner', sessionId: 'root' };
  let target = '';
  let hold = false;
  let rootDispatches = 0;
  let parentHeld: { id: string; runId: string } | undefined;
  let childHeld: { id: string; runId: string; sessionId: string } | undefined;
  let ready = false;
  async function emitReady() {
    if (ready || !parentHeld || !childHeld) return;
    ready = true;
    const original = await store.getRun(childHeld.runId);
    if (!original?.carrierExecutionId) throw Error('missing child carrier');
    const session = (await store.getSession('root'))!;
    writeFileSync(
      join(directory, 'ready.tmp'),
      JSON.stringify({
        expectedStoreId,
        sessionId: 'root',
        subjectId: 'owner',
        runId: parentHeld.runId,
        expectedOwnerGeneration: session.ownerGeneration,
        parentExecutionId: parentHeld.id,
        childExecutionId: childHeld.id,
        childRunId: childHeld.runId,
        childSessionId: childHeld.sessionId,
        childCarrierId: original.carrierExecutionId,
      }),
    );
    renameSync(join(directory, 'ready.tmp'), join(directory, 'ready.json'));
  }
  const wrapped = new Proxy(store, {
    get(target, key) {
      if (key === 'markDispatching')
        return async (input: Parameters<Store['markDispatching']>[0]) => {
          const execution = await store.getExecution(input.executionId);
          if (hold && execution?.kind === 'model' && execution.runId) {
            if (execution.sessionId !== 'root') {
              childHeld = {
                id: execution.id,
                runId: execution.runId,
                sessionId: execution.sessionId,
              };
              await emitReady();
              await new Promise<void>(() => {});
            } else if (++rootDispatches > 1) {
              parentHeld = { id: execution.id, runId: execution.runId };
              await emitReady();
              await new Promise<void>(() => {});
            }
          }
          return store.markDispatching(input);
        };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Store;
  let first = false;
  const parent: ModelAdapter = {
    async *stream() {
      if (!first) {
        first = true;
        yield {
          type: 'tool_call',
          id: 'spawn',
          name: 'spawn_agent',
          arguments: JSON.stringify({
            task_name: 'Read original',
            message: 'Inspect first task',
            agent_type: 'explore',
          }),
        };
        yield finish('tool_calls');
      } else if (hold && rootDispatches === 1) {
        yield {
          type: 'tool_call',
          id: 'follow',
          name: 'follow_up_agent',
          arguments: JSON.stringify({ target, message: 'Inspect later task' }),
        };
        yield finish('tool_calls');
      } else {
        yield { type: 'text_delta', text: 'Parent finished initial task.' };
        yield finish('stop');
      }
    },
  };
  const child: ModelAdapter = {
    async *stream() {
      yield { type: 'text_delta', text: 'Child finished initial task.' };
      yield finish('stop');
    },
  };
  const runtime = createRuntime({
    ...host,
    store: wrapped,
    permissions: host.permissions!,
    artifacts: createArtifactStore({ profile, store: wrapped }),
    async resolveRunConfiguration(input) {
      return { ...(await host.resolveRunConfiguration!(input)), model: parent };
    },
    async resolveChildRunConfiguration(input) {
      return { ...(await host.resolveChildRunConfiguration!(input)), model: child };
    },
  });
  host.permissionManagement!(runtime);
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({
    ...identity,
    commandId: 'create',
    workspaceId: 'w',
    title: 'Owned child',
  });
  await initializeLivePermissionFixture({
    ...identity,
    runtime,
    profile,
    workspaceId: 'w',
    mode: 'auto',
    trusted: true,
  });
  await runtime.submitCommand({
    ...identity,
    commandId: 'first',
    request: { kind: 'run.start', modelId: routeId('owned', 'fixture'), content: 'first' },
  });
  await runtime.waitForCommand('first', { timeoutMs: 7000 });
  const deadline = Date.now() + (process.platform === 'win32' ? 30000 : 7000);
  while (!target) {
    const original = (
      await store.listStableAgents({ ...identity, extensionId: 'builtin.task' })
    ).items.find(({ state }) => state === 'idle');
    if (original) {
      await runtime.waitForCommand(`child-start-${original.ref.executionId}`, { timeoutMs: 7000 });
      target = `a${original.seq}`;
    }
    if (Date.now() > deadline) throw Error('original child never completed');
    await Bun.sleep(10);
  }
  hold = true;
  await runtime.submitCommand({
    ...identity,
    commandId: 'second',
    request: { kind: 'run.start', modelId: routeId('owned', 'fixture'), content: 'second' },
  });
  await new Promise<void>(() => {});
}
if (import.meta.main) await crashChild(process.argv[2]!);
