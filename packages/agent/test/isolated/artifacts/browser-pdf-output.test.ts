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
import { browserOutputReferences } from '../../../src/storage/sqlite/browser-pdf-output';

const scope = { expectedStoreId: 'store', sessionId: 's', subjectId: 'owner' };
function browserPdfReference(result: ToolResult, executionId: string) {
  return browserOutputReferences(result, executionId, scope)[0]?.ref ?? null;
}

// Resolve the Worker reply before invoking a matcher. Bun's parallel runner
// can block Worker message delivery inside a chained rejection matcher.
async function denied(request: Promise<unknown>, expected = 'output_scope_denied') {
  const code = await request.then(
    () => null,
    (error: unknown) => (error as { code?: string }).code,
  );
  expect(code).toBe(expected);
}
const pdf = Buffer.from('%PDF-1.7\nfixture\n%%EOF\n');
const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
function receipt(ref: ArtifactRef) {
  return { artifactId: ref.id, name: 'page.pdf', bytes: ref.size };
}

test('browser PDF receipt must match one execution-scoped PDF, never a name in script output', () => {
  const ref: ArtifactRef = {
    id: 'pdf',
    size: '23',
    scope: { kind: 'execution', id: 'exec' },
    mediaType: 'application/pdf',
  };
  const browserPdf = receipt(ref);
  const result: ToolResult = {
    outcome: 'succeeded',
    content: JSON.stringify({ browserPdf }),
    artifactRefs: [ref],
  };
  expect(browserPdfReference(result, 'exec')).toBeNull();
  result.details = { browserPdf };
  expect(browserPdfReference(result, 'exec')).toBe(ref);
  for (const invalid of [
    { ...browserPdf, artifactId: 'foreign' },
    { ...browserPdf, name: '../file.pdf' },
    { ...browserPdf, bytes: 23 },
    { ...browserPdf, bytes: '24' },
    { ...browserPdf, path: 'override' },
    { ...browserPdf, bytes: '4194305' },
  ]) {
    expect(() =>
      browserPdfReference({ ...result, details: { browserPdf: invalid } }, 'exec'),
    ).toThrow('output_reference_invalid');
  }
  const invalidRefs: ArtifactRef[][] = [
    [],
    [ref, ref],
    [ref, { ...ref, id: 'other' }],
    [ref, { ...ref, mediaType: 'image/png' }],
    [{ ...ref, mediaType: 'application/json' }],
    [{ ...ref, scope: { kind: 'session', id: 'exec' } }],
  ];
  for (const artifactRefs of invalidRefs)
    expect(() => browserPdfReference({ ...result, artifactRefs }, 'exec')).toThrow(
      'output_reference_invalid',
    );
  expect(() => browserPdfReference(result, 'other')).toThrow('output_reference_invalid');
});

test('browser download is bound to the exact adapter key, MIME, name, size and execution', async () => {
  const id = await executionArtifactId('store', 's', 'exec', 'builtin.browser', 'browser-download');
  for (const [extension, mediaType] of [
    ['jpg', 'image/jpeg'],
    ['png', 'image/png'],
    ['json', 'application/json'],
    ['csv', 'text/csv'],
    ['txt', 'text/plain'],
    ['pdf', 'application/pdf'],
  ] as const) {
    const ref: ArtifactRef = {
      id,
      size: '4194304',
      mediaType,
      scope: { kind: 'execution', id: 'exec' },
    };
    const name = `download.${extension}`;
    const browserDownload = { name, bytes: ref.size, artifactId: id, mediaType };
    const result: ToolResult = {
      outcome: 'succeeded',
      content: '',
      artifactRefs: [ref],
      details: { browserDownload },
    };
    const parse = (r: ToolResult) => browserOutputReferences(r, 'exec', scope);
    expect(parse(result)).toEqual([{ name, ref }]);
    const invalidReceipts: Record<string, string | number>[] = [
      { name: `../${name}` },
      { mediaType: 'text/html' },
      { bytes: '4194305' },
      { bytes: 42 },
      { bytes: '0' },
      { path: 'override' },
    ];
    for (const invalid of invalidReceipts)
      expect(() =>
        parse({
          ...result,
          details: {
            browserDownload: {
              ...browserDownload,
              ...invalid,
            },
          },
        }),
      ).toThrow('output_reference_invalid');
    expect(() => parse({ ...result, artifactRefs: [ref, ref] })).toThrow();
    expect(() =>
      parse({
        ...result,
        artifactRefs: [{ ...ref, id: 'other' }],
        details: { browserDownload: { ...browserDownload, artifactId: 'other' } },
      }),
    ).toThrow();
    expect(() => parse({ ...result, modelImages: [ref] })).toThrow();
    expect(() =>
      parse({ ...result, details: { browserDownload, resultBody: { artifactId: id } } }),
    ).toThrow();
    expect(() =>
      parse({ ...result, details: { browserDownload, browserPdf: receipt(ref) } }),
    ).toThrow();
    expect(() =>
      browserOutputReferences(result, 'exec', { ...scope, sessionId: 'other' }),
    ).toThrow();
  }
});
for (const mode of [
  'browser',
  'both',
  'download image',
  'other extension',
  'no receipt',
  'failed',
  'generated image',
] as const)
  test(`terminal output owner and byte readback: ${mode}`, async () => {
    const root = temporaryDirectory('kite-browser-delivery-');
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const image = mode === 'generated image';
    const name = image ? 'generate_image' : 'browser_execute';
    const toolId = image ? 'image.generate' : 'browser.execute';
    const extension = image
      ? 'builtin.image-generation'
      : mode === 'other extension'
        ? 'third.party'
        : 'builtin.browser';
    const model = createFixedModel([
      [
        { type: 'tool_call', id: 'call', name, arguments: '{}' },
        { ...finish, reason: 'tool_calls' },
      ],
      [finish],
    ]);
    let executionId = '';
    const runtime = createRuntime({
      store,
      model,
      modelId: 'fixed',
      artifacts,
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
      extensions: [
        {
          id: extension,
          version: '1',
          apiMajor: 1,
          tools: [
            {
              id: toolId,
              model: { name },
              version: '1',
              description: 'Fixture',
              inputSchema: { type: 'object' },
              async execute(_input, ctx) {
                executionId = ctx.executionId;
                const png = await ctx.artifacts!.publish({
                  key: 'screenshot',
                  mediaType: 'image/png',
                  content: Buffer.from('image'),
                });
                if (image) return { outcome: 'succeeded', content: 'image', artifactRefs: [png] };
                const ref = await ctx.artifacts!.publish({
                  key: mode === 'browser' ? 'pdf' : 'browser-page-pdf',
                  mediaType: 'application/pdf',
                  content: pdf,
                });
                const body = await ctx.artifacts!.publish({
                  key: 'result',
                  mediaType: 'application/json',
                  content: Buffer.from('{}'),
                });
                const download = await ctx.artifacts!.publish({
                  key: 'browser-download',
                  mediaType: mode === 'download image' ? 'image/png' : 'application/pdf',
                  content: Buffer.from('download bytes'),
                });
                const details = {
                  ...(mode === 'download image' ? {} : { browserPdf: receipt(ref) }),
                  ...(mode === 'browser'
                    ? {}
                    : {
                        browserDownload: {
                          artifactId: download.id,
                          bytes: download.size,
                          mediaType: download.mediaType,
                          name: mode === 'download image' ? 'download.png' : 'download.pdf',
                        },
                      }),
                };
                return {
                  outcome: mode === 'failed' ? 'failed' : 'succeeded',
                  content: JSON.stringify(details),
                  ...(mode === 'no receipt' ? {} : { details }),
                  artifactRefs: [
                    body,
                    ...(mode === 'browser' ? [] : [download]),
                    ...(mode === 'download image' ? [] : [ref]),
                    png,
                  ],
                };
              },
            },
          ],
        },
      ],
    });
    try {
      const expectedStoreId = (await store.getMetadata()).storeId;
      const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'workspace',
        name: 'Test',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...base,
        workspaceId: 'workspace',
        commandId: 'new',
        title: 'Browser',
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'work',
        request: { kind: 'run.start', content: 'Export' },
      });
      await runtime.waitForCommand('work', { timeoutMs: 5000 });
      expect(executionId).not.toBe('');
      const execution = await store.getExecution(executionId);
      expect(execution?.status).toBe(mode === 'failed' ? 'failed' : 'succeeded');
      const files = await store.queryOutputFiles(base);
      const images = await store.queryOutputFiles({ ...base, generatedImagesOnly: true });
      const library = await store.listOutputLibrary({ ...base, category: 'documents' });
      expect(images.items).toHaveLength(image ? 1 : 0);
      if (mode === 'both' || mode === 'download image') {
        const name = mode === 'both' ? 'download.pdf' : 'download.png';
        const listed =
          mode === 'both'
            ? library
            : await store.listOutputLibrary({ ...base, category: 'images' });
        expect(files.items.map((f) => f.name).sort()).toEqual(
          mode === 'both' ? [name, 'page.pdf'] : [name],
        );
        expect(listed.items).toHaveLength(files.items.length);
        for (const item of listed.items) {
          const target = files.items.find((f) => f.fileId === item.fileId)!;
          const resolved = await store.resolveOutputFile({ ...base, target: item });
          expect(await store.resolveOutputFile({ ...base, target })).toEqual(resolved);
          expect(
            Buffer.from(
              await artifacts.readReference({ expectedStoreId, reference: resolved.reference }),
            ),
          ).toEqual(item.name === name ? Buffer.from('download bytes') : pdf);
          await denied(store.resolveOutputFile({ ...base, target: item, subjectId: 'other' }));
        }
        const removed = listed.items.find((item) => item.name === name)!;
        await store.removeOutputLibraryFile({ ...base, target: removed });
        expect(
          (await store.listOutputLibrary({ ...base, category: 'all' })).items.map((i) => i.name),
        ).toEqual(mode === 'both' ? ['page.pdf'] : []);
        expect((await store.queryOutputFiles(base)).items).toHaveLength(files.items.length);
        return;
      }
      expect(files.items).toHaveLength(mode === 'browser' ? 1 : 0);
      expect(library.items).toHaveLength(mode === 'browser' ? 1 : 0);
      if (mode !== 'browser') return;
      const target = files.items[0]!;
      expect(target).toMatchObject({
        name: 'page.pdf',
        mediaType: 'application/pdf',
        size: String(pdf.length),
        ownerRunId: execution!.runId,
      });
      expect(library.items[0]!.fileId).toBe(target.fileId);
      expect((await store.queryOutputFiles({ ...base, runId: target.ownerRunId })).items).toEqual(
        files.items,
      );
      const file = await store.resolveOutputFile({ ...base, target });
      expect(file.reference.scope).toEqual({ kind: 'execution', id: executionId });
      expect(
        Buffer.from(await artifacts.readReference({ expectedStoreId, reference: file.reference })),
      ).toEqual(pdf);
      await denied(store.resolveOutputFile({ ...base, target, subjectId: 'someone-else' }));
      await denied(
        store.resolveOutputFile({ ...base, target: { ...target, fileId: 'different' } }),
        'output_target_invalid',
      );
    } finally {
      try {
        await runtime.close();
      } finally {
        removeTemporaryDirectory(root);
      }
    }
  }, 15000);
