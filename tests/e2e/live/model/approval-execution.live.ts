import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter } from '@kite-ai/ai';
import { createDefaultProcessConfiguration } from '../../../../apps/service/src/configuration';
import { initializeLivePermissionFixture } from '../../../../apps/service/test/fixtures/live-permission-fixture';
import { localModelConfiguration } from '../../../../apps/service/test/fixtures/user-configuration-fixture';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../fixtures/test-filesystem';
import { createLiveModelFixture } from './live-model-fixture';

// One opt-in business model. The offline control exercises the same host, store
// and authorization path without loading user credentials or contacting a model.
const offline = Bun.argv.slice(2).join(' ') === '--offline';
if (!offline && (process.env.KITE_RUN_LIVE_APPROVALS !== '1' || Bun.argv.length !== 2))
  throw Error('expected_explicit_live_opt_in_or_offline');
const live = offline ? undefined : await createLiveModelFixture({});
const root = temporaryDirectory('kite-auto-live-');
try {
  const workspace = join(root, 'workspace');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(workspace);
  privateDirectory(profile.profilePath);
  const userConfigurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    userConfigurationPath,
    JSON.stringify(localModelConfiguration('http://127.0.0.1:9/v1', { tools: ['files.read'] })),
  );
  const token = crypto.randomUUID();
  writeFileSync(join(workspace, 'input.txt'), token);
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath,
    localCodex: false,
    browser: false,
    credentialBackend: createTemporaryCredentialBackend(),
  });
  const store = await openSqliteStore(profile);
  try {
    const identity = {
      sessionId: 's',
      subjectId: 'owner',
      expectedStoreId: (await store.getMetadata()).storeId,
    };
    let calls = 0;
    const model: ModelAdapter = {
      async *stream(request, ctx) {
        const execution = await store.getExecution(request.requestId);
        assert(execution?.runId && execution.kind === 'model', 'expected_business_model');
        calls++;
        if (live) {
          for await (const event of live.model.stream({ ...request, modelId: live.modelId }, ctx)) {
            if (event.type === 'tool_call') {
              assert.equal(event.name, 'read_file');
              assert.deepEqual(JSON.parse(event.arguments), { path: 'input.txt' });
            }
            yield event;
          }
          return;
        }
        if (calls === 1)
          yield {
            type: 'tool_call',
            name: 'read_file',
            id: 'controlled',
            arguments: '{"path":"input.txt"}',
          };
        else yield { type: 'text_delta', text: token };
        yield {
          type: 'finish',
          reason: calls === 1 ? 'tool_calls' : 'stop',
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    };
    const runtime = createRuntime({
      ...host,
      store,
      permissions: host.permissions!,
      artifacts: createArtifactStore({ profile, store }),
      resolveRunConfiguration: async (input) => {
        const selected = await host.resolveRunConfiguration!(input);
        assert.equal('authorizationCheck' in selected, false);
        return { ...selected, model };
      },
    });
    try {
      host.permissionManagement!(runtime);
      await runtime.createWorkspace({
        expectedStoreId: identity.expectedStoreId,
        id: 'w',
        name: 'test',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...identity,
        commandId: 'create',
        workspaceId: 'w',
        title: 'Deterministic authorization',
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
        commandId: 'read',
        request: {
          kind: 'run.start',
          content: 'Call read_file once with only path input.txt and return its contents exactly.',
        },
      });
      const result = await runtime.waitForCommand('read', { timeoutMs: offline ? 10000 : 180000 });
      const rows = await store.listExecutions('s');
      assert.equal((await store.getView('s')).runs[0]?.status, 'completed', JSON.stringify(result));
      assert.equal(rows.filter((e) => e.kind === 'model').length, calls);
      assert(!rows.some((e) => e.definitionId === 'authorization.check' || e.authorization?.check));
      assert.equal(
        rows.filter((e) => e.definitionId === 'files.read' && e.status === 'succeeded').length,
        1,
      );
      assert.equal((await store.listInteractions(identity)).interactions.length, 0);
      assert(
        (await store.listMessages('s')).some(
          (m) => m.role === 'assistant' && m.content.includes(token),
        ),
      );
      console.log(JSON.stringify({ offline, businessRequests: calls, reviews: 0, reads: 1 }));
    } finally {
      await runtime.close();
    }
  } finally {
    await store.close();
  }
} finally {
  removeTemporaryDirectory(root);
}
