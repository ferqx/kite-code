import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelAdapter, type ModelEvent } from '@kite-ai/ai';
import { createRuntime, type RuntimeOptions } from '../../../../src';
import type { Permissions } from '../../../../src/extensions';
import { type OpenSqliteStoreOptions, openSqliteStore } from '../../../../src/sqlite';

export const permissionSnapshot = {
  namespace: 'fixture.permissions',
  version: '1',
  data: { mode: 'auto' },
};

export const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
export async function fixture(
  check: ModelAdapter,
  permissions?: Permissions,
  options: Partial<RuntimeOptions> = {},
  storage: Pick<
    OpenSqliteStoreOptions,
    'compactApprovalInputHistory' | 'compactDesktopHistory' | 'leanHistory'
  > = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-auto-review-')));
  const storeProfile = { dataRoot: join(root, 'data'), profile: 'new' };
  const store = await openSqliteStore({ ...storeProfile, ...storage });
  let effects = 0;
  const model = createFixedModel([
    [
      { type: 'tool_call', id: 'call', name: 'fixture.effect', arguments: '{"value":"exact"}' },
      { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
    ],
    [finish],
  ]);
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    modelConcurrency: 1,
    processConcurrency: 1,
    workspaceSerialLocks: {
      async acquire() {
        return () => {};
      },
    },
    authorizationCheck: { id: 'checker', version: '1', modelId: 'check-model', model: check },
    permissions: permissions ?? {
      async authorize(request) {
        return request.kind === 'model'
          ? { allowed: true, revision: 'p1' }
          : {
              allowed: false,
              revision: 'p1',
              snapshot: permissionSnapshot,
              check: { request: { task: 'exact harmless effect', parameters: request.input } },
            };
      },
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.effect',
            version: '1',
            description: 'Harmless counter',
            inputSchema: { type: 'object' },
            resources: { slot: 'process', serial: { scope: 'workspace', key: 'effect' } },
            async execute() {
              effects++;
              return { outcome: 'succeeded', content: 'effect' };
            },
          },
        ],
      },
    ],
    ...options,
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 's',
    subjectId: 'owner',
  });
  await runtime.submitCommand({
    expectedStoreId,
    commandId: 'work',
    sessionId: 's',
    subjectId: 'owner',
    request: { kind: 'run.start', content: 'perform exact harmless effect' },
  });
  return {
    store,
    runtime,
    model,
    expectedStoreId,
    storeProfile,
    effects: () => effects,
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
