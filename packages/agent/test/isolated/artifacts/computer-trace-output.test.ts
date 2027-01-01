import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import type { ArtifactRef, ToolResult } from '../../../src/extensions';
import { executionArtifactId } from '../../../src/extensions/artifact-id';
import { openSqliteStore } from '../../../src/sqlite';
import { computerTraceReferences } from '../../../src/storage/sqlite/computer-trace-output';
import { createComputerTool } from '../../../src/tools/computer';
import { ComputerTrace } from '../../../src/tools/computer-trace';

test('computer delivery accepts only one exact verified trace address, separate from model images', async () => {
  const scope = { expectedStoreId: 'store', sessionId: 's', subjectId: 'owner' };
  const id = await executionArtifactId('store', 's', 'exec', 'builtin.shell', 'computer-trace');
  const ref: ArtifactRef = {
    id,
    size: '120',
    mediaType: 'application/json',
    scope: { kind: 'execution', id: 'exec' },
  };
  const png: ArtifactRef = { ...ref, id: 'screenshot', mediaType: 'image/png' };
  const computerTrace = { name: 'computer-trace.json', bytes: ref.size, artifactId: id };
  const result: ToolResult = {
    outcome: 'succeeded',
    content: JSON.stringify(computerTrace),
    artifactRefs: [png, ref],
    modelImages: [png],
    details: { computerTrace },
  };
  const read = (value: ToolResult) => computerTraceReferences(value, 'exec', scope);
  expect(read(result)).toEqual([{ ref, name: 'computer-trace.json' }]);
  expect(read({ ...result, details: {} })).toEqual([]);
  expect(() =>
    computerTraceReferences(result, 'exec', { ...scope, sessionId: 'foreign' }),
  ).toThrow();
  for (const invalid of [
    { ...result, artifactRefs: [ref, ref] },
    { ...result, modelImages: [ref] },
    { ...result, artifactRefs: [{ ...ref, scope: { kind: 'execution' as const, id: 'other' } }] },
    { ...result, artifactRefs: [{ ...ref, mediaType: 'text/plain' }] },
    { ...result, details: { computerTrace: { ...computerTrace, name: 'other.json' } } },
    { ...result, details: { computerTrace: { ...computerTrace, bytes: '999' } } },
    {
      ...result,
      artifactRefs: [{ ...ref, id: 'other' }],
      details: { computerTrace: { ...computerTrace, artifactId: 'other' } },
    },
  ])
    expect(() => read(invalid)).toThrow('output_reference_invalid');
});

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
for (const mode of ['verified', 'foreign', 'failed'] as const)
  test(`computer trace terminal publication: ${mode}`, async () => {
    const root = temporaryDirectory('kite-trace-test-');
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const model = createFixedModel([
      [
        {
          type: 'tool_call',
          name: 'computer_execute',
          id: 'trace',
          arguments: JSON.stringify({ app: 'Fixture', code: 'private-script' }),
        },
        { ...finish, reason: 'tool_calls' },
      ],
      [finish],
    ]);
    const tool = createComputerTool(
      async () => ({
        async execute({ call }) {
          const receipt = await call('traceExport', { limit: 1 });
          return { value: receipt, output: '' };
        },
        async close() {
          return { confirmed: true };
        },
      }),
      { desktopEnabled: () => true, desktopAccess: async () => true },
    );
    const runtime = createRuntime({
      store,
      model,
      modelId: 'fixed',
      artifacts,
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'test' };
        },
      },
      extensions: [
        {
          id: mode === 'foreign' ? 'foreign.extension' : 'builtin.shell',
          version: '1',
          apiMajor: 1,
          tools: [
            mode === 'verified'
              ? tool
              : {
                  ...tool,
                  async execute(_input, context) {
                    const trace = new ComputerTrace(context, 'win32');
                    const value = await trace.run(
                      'traceExport',
                      {},
                      async () => null,
                      async () => {},
                    );
                    const result = trace.attach({
                      outcome: 'succeeded',
                      content: JSON.stringify(value),
                    });
                    if (mode === 'failed') result.outcome = 'failed';
                    return result;
                  },
                },
          ],
        },
      ],
    });
    try {
      const expectedStoreId = (await store.getMetadata()).storeId;
      const scope = { expectedStoreId, subjectId: 'owner', sessionId: 's' };
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'Fixture',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...scope,
        workspaceId: 'w',
        commandId: 'create',
        title: 'Fixture',
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'run',
        request: { kind: 'run.start', content: 'Trace' },
      });
      await runtime.waitForCommand('run', { timeoutMs: 7000 });
      const execution = (await store.listExecutions('s')).find(
        (row) => row.definitionId === 'computer.execute',
      )!;
      expect(execution.status).toBe(mode === 'failed' ? 'failed' : 'succeeded');
      const output = await store.queryOutputFiles(scope);
      expect(output.items).toHaveLength(mode === 'verified' ? 1 : 0);
      if (mode !== 'verified') return;
      const target = output.items[0]!;
      expect(target.name).toBe('computer-trace.json');
      const record = await store.resolveOutputFile({ ...scope, target });
      expect(record.reference.scope).toEqual({ kind: 'execution', id: execution.id });
      const text = Buffer.from(
        await artifacts.readReference({ expectedStoreId, reference: record.reference }),
      ).toString();
      expect(JSON.parse(text)).toEqual({
        source: 'kite.computer.execute',
        totalEvents: 0,
        matchedEvents: 0,
        truncated: false,
        events: [],
      });
      expect((await store.listOutputLibrary(scope)).items[0]?.fileId).toBe(target.fileId);
      expect((await store.queryOutputFiles({ ...scope, generatedImagesOnly: true })).items).toEqual(
        [],
      );
      const denied = await store
        .resolveOutputFile({ ...scope, subjectId: 'other', target })
        .catch((error: unknown) => error);
      expect(denied).toMatchObject({ code: 'output_scope_denied' });
    } finally {
      await runtime.close();
      removeTemporaryDirectory(root);
    }
  }, 30000);
