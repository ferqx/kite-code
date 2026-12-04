import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { CODEX_BASE_URL, createCodexLocalSource } from '../../../../apps/service/src/codex-auth';
import { initializeLivePermissionFixture } from '../../../../apps/service/test/fixtures/live-permission-fixture';
import { userConfigurationPath } from '../../../../apps/service/test/fixtures/user-configuration-fixture';

export async function prepareCollaborationCodexHome(input: {
  home: string;
  workspace: string;
  sessions: { id: string; title: string }[];
  mode?: 'accept_edits' | 'auto' | 'full';
  trusted?: boolean;
  codexHome?: string;
}) {
  const { home, workspace, sessions, trusted = true, mode = 'auto' } = input;
  const codex = createCodexLocalSource({ codexHome: input.codexHome }).discover();
  if (!codex) throw Error('existing Codex login unavailable');
  mkdirSync(home, { mode: 0o700 });
  const profile = selectProfile({
    dataRoot: join(home, '.kite-code', 'unified-agent'),
    profile: 'default',
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const runtime = createRuntime({
    store,
    permissions: {
      authorize: async () => ({ allowed: false, reason: 'setup_only', revision: 'setup' }),
    },
  });
  const workspaceId = 'work';
  const expectedStoreId = (await store.getMetadata()).storeId;
  const subjectId = 'local-user';
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: workspaceId,
      name: '月结与退款发布',
      rootUri: pathToFileURL(workspace).href,
    });
    for (const { id: sessionId, title } of sessions) {
      await runtime.createSession({
        expectedStoreId,
        subjectId,
        workspaceId,
        sessionId,
        title,
        commandId: `create-${sessionId}`,
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        expectedStoreId,
        workspaceId,
        sessionId,
        subjectId,
        mode,
        trusted,
      });
    }
  } finally {
    await runtime.close();
  }
  writeFileSync(
    userConfigurationPath(home),
    JSON.stringify({
      modelId: 'gpt-6-luna',
      models: [
        {
          id: 'gpt-6-luna',
          provider: 'codex',
          providerName: codex.alias,
          model: 'gpt-6-luna',
          protocol: 'responses',
          baseURL: CODEX_BASE_URL,
          options: { reasoningEffort: 'medium' },
        },
      ],
    }),
    { mode: 0o600, flag: 'wx' },
  );
  return { storeId: expectedStoreId, database: profile.databasePath };
}
