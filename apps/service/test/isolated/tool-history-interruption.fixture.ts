import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createDefaultProcessConfiguration } from '@kite-ai/service/configuration';
import { registerBackgroundContextProjection } from '../../../../packages/agent/src/context-estimate';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

export const original = 'Original tool evidence 1\n'.repeat(2900);
export const partial = 'Interrupted optimized response';
export const marker = 'in retained read execution_id=';
export const work = 'Check the original evidence five times.';
export const correction = 'Use the corrected label C-790 in this answer.';
const identity = { subjectId: 'owner', sessionId: 's' };

export async function openFixture(root: string) {
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  const store = await openSqliteStore(profile);
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    credentialBackend: createTemporaryCredentialBackend(),
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
  });
  const runtime = createRuntime({
    ...host,
    permissions: host.permissions!,
    store,
    artifacts: createArtifactStore({ profile, store }),
  });
  host.permissionManagement!(runtime);
  const scope = { ...identity, expectedStoreId: (await store.getMetadata()).storeId };
  return { profile, store, runtime, scope };
}

async function startHot(root: string, baseURL: string, cut: string) {
  const { profile, store, runtime, scope } = await openFixture(root);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'input.txt'), original);
  writeFileSync(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify({
      agent: {
        model: 'local:fixed',
        compression: { thresholdTokens: 54000 },
        tools: { mode: 'selected', include: ['files.read'] },
      },
      providers: {
        local: {
          type: 'openai-compatible',
          protocol: 'chat-completions',
          baseURL,
          models: { fixed: { contextWindowTokens: 160000, maxOutputTokens: 512 } },
        },
      },
    }),
  );
  await runtime.createWorkspace({
    expectedStoreId: scope.expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({
    ...scope,
    workspaceId: 'w',
    commandId: 'create',
    title: 'Interruption',
  });
  await initializeLivePermissionFixture({
    ...scope,
    runtime,
    profile,
    workspaceId: 'w',
    mode: 'full',
    trusted: true,
  });
  // This hook lives only in the disposable child. The normal Core estimator handles
  // every request except the exact candidate paused before it can be adopted.
  const paused = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const unregister = registerBackgroundContextProjection(async ({ request }, priority, signal) => {
    if (
      cut.endsWith('projection') &&
      priority === 'execution' &&
      request.messages.some((m) => m.role === 'tool' && m.content.includes(marker))
    ) {
      paused.resolve();
      if (signal?.aborted) release.resolve();
      else signal?.addEventListener('abort', () => release.resolve(), { once: true });
      await release.promise;
    }
    return undefined;
  });
  await runtime.submitCommand({
    ...scope,
    commandId: 'work',
    request: { kind: 'run.start', modelId: routeId('local', 'fixed'), content: work },
  });
  if (cut.endsWith('projection'))
    await Promise.race([
      paused.promise,
      runtime.waitForCommand('work', { timeoutMs: 30000 }).then(async (command) => {
        const run = (await store.getView('s')).runs[0];
        throw Error(
          JSON.stringify({
            unexpected: command.status,
            receipt: command.receipt,
            run: run?.status,
            reason: run?.reason,
          }),
        );
      }),
    ]);
  else if (cut.endsWith('stream')) {
    while (
      !(await store.listMessages('s')).some(
        (m) => m.role === 'assistant' && m.status === 'incomplete' && m.content === partial,
      )
    )
      await Bun.sleep(20);
  }
  if (cut === 'steer-projection') {
    const run = (await store.getView('s')).runs[0]!;
    await runtime.submitCommand({
      ...scope,
      commandId: 'correction',
      request: {
        kind: 'input.steer',
        targetRunId: run.id,
        contextSelectionId: run.contextSelectionId,
        content: correction,
      },
    });
    release.resolve();
  }
  if (cut === 'stop-backoff') {
    while (
      !(await store.listExecutions('s')).some((e) => e.kind === 'model' && e.status === 'failed')
    )
      await Bun.sleep(20);
  }
  if (cut.startsWith('crash')) {
    writeFileSync(join(root, 'ready'), cut);
    await new Promise<never>(() => setInterval(() => {}, 1000));
  }
  if (cut.startsWith('stop')) {
    const run = (await store.getView('s')).runs[0]!;
    await runtime.cancelRun({ ...scope, commandId: 'stop', runId: run.id });
  }
  await runtime.waitForCommand('work', { timeoutMs: 30000 });
  unregister();
  await runtime.close();
}

if (import.meta.main) await startHot(process.argv[2]!, process.argv[3]!, process.argv[4]!);
