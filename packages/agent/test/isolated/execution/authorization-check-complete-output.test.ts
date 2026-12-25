import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import { openSqliteStore } from '../../../src/sqlite';

type Shape = 'small' | 'sealed_large' | 'whitespace' | 'invalid_decision' | 'extra_field';
for (const shape of [
  'small',
  'sealed_large',
  'whitespace',
  'invalid_decision',
  'extra_field',
] as const satisfies readonly Shape[])
  test(`a runless action cannot obtain a legacy ${shape} approval or archive a review`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-review-complete-output-')));
    const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const reason = shape === 'small' ? 'Original scoped operation' : 'r'.repeat(6000);
    const reasoning = shape === 'small' ? 'Thought' : '思'.repeat(24000);
    const answer =
      (shape === 'whitespace' ? ' '.repeat(70000) : '') +
      JSON.stringify({
        decision: shape === 'invalid_decision' ? 'allow_everything' : 'approve_once',
        reason,
        ...(shape === 'extra_field' ? { grant: true } : {}),
      });
    let effects = 0;
    let reviews = 0;
    const ordinary = createFixedModel([]);
    const dispatch = store.markDispatching.bind(store);
    let targetProof: Parameters<typeof dispatch>[0]['authorization'] | null = null;
    store.markDispatching = async (input) => {
      const result = await dispatch(input);
      if (result.definitionId === 'fixture/guarded') targetProof = { ...input.authorization };
      return result;
    };
    const runtime = createRuntime({
      store,
      artifacts,
      model: ordinary,
      modelId: 'ordinary',
      modelConcurrency: 1,
      authorizationCheck: {
        id: 'checker',
        version: '1',
        modelId: 'check-model',
        model: {
          async *stream(input) {
            reviews++;
            expect(input.tools).toEqual([]);
            for (let offset = 0; offset < reasoning.length; offset += 4096)
              yield { type: 'reasoning_delta', text: reasoning.slice(offset, offset + 4096) };
            for (let offset = 0; offset < answer.length; offset += 1024)
              yield { type: 'text_delta', text: answer.slice(offset, offset + 1024) };
            yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
          },
        },
      },
      permissions: {
        async authorize(request) {
          return request.definitionId === 'fixture/guarded'
            ? {
                allowed: false,
                revision: 'p1',
                check: { request: { task: 'exact guarded operation' }, requireApproval: true },
              }
            : { allowed: true, revision: 'trusted' };
        },
      },
      extensions: [
        {
          id: 'fixture',
          version: '1',
          apiMajor: 1,
          actions: [
            {
              id: 'guarded',
              version: '1',
              description: 'Owned complete check result',
              inputSchema: { type: 'object', additionalProperties: false },
              async prepare(_input, context) {
                await context.requireExecutionGroupQuiescent!();
                return {};
              },
              async execute() {
                effects++;
                return { outcome: 'succeeded', content: 'effect once' };
              },
            },
          ],
        },
      ],
    });
    const expectedStoreId = (await store.getMetadata()).storeId;
    const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'owned',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...base,
        commandId: 'create',
        workspaceId: 'w',
        title: 'owned',
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'guarded',
        request: {
          kind: 'extension.invoke',
          extensionId: 'fixture',
          actionId: 'guarded',
          definitionVersion: '1',
          input: {},
        },
      });
      await runtime.waitForCommand('guarded');
      expect(reviews).toBe(0);
      expect(effects).toBe(0);
      expect(targetProof).toBeNull();
      expect(ordinary.requests).toHaveLength(0);
      const rows = await store.listExecutions('s');
      expect(rows.filter((row) => row.kind === 'model')).toHaveLength(0);
      expect(rows.find((row) => row.definitionId === 'fixture/guarded')?.status).toBe('failed');
      expect((await runtime.listInteractions(base)).interactions).toHaveLength(0);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
