import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentClient, OutputFileSummary } from '@kite-ai/client';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { exportGeneratedImage, listGeneratedImages } from '../../host/image-export';

test('terminal saves the exact image across pages, refusing changed lists, other scopes and cancelled reads', async () => {
  const root = temporaryDirectory('kite-export-image-');
  const scope = { storeId: 'store', sessionId: 'fork' };
  const id = 'original-tool';
  const name = `image-${createHash('sha256').update(id).digest('hex').slice(0, 12)}.png`;
  const file: OutputFileSummary = {
    ...scope,
    locator: {
      kind: 'delivery',
      key: `delivery/00000000000000000001/${id}/${'a'.repeat(64)}`,
    },
    fileId: 'a'.repeat(64),
    name,
    mediaType: 'image/png',
    size: '3',
    ownerRunId: 'run',
    publishedAt: '',
  };
  const reference = {
    scope: { kind: 'execution', id },
    id: 'original',
    sessionId: 'source',
    storeId: 'store',
    mediaType: 'image/png',
    size: file.size,
    hash: 'b'.repeat(64),
  };
  let changed = false,
    reads = 0;
  const client = {
    async queryOutputFiles(input: {
      scope: typeof scope;
      generatedImagesOnly?: boolean;
      beforeKey?: string;
    }) {
      expect(input.scope).toEqual(scope);
      expect(input.generatedImagesOnly).toBe(true);
      return input.beforeKey
        ? { revision: changed ? '2' : '1', items: [file] }
        : { revision: '1', nextCursor: 'next', items: [{ ...file, name: 'different.png' }] };
    },
    async resolveOutputFile(target: unknown) {
      expect(target).toEqual(file);
      return { summary: file, reference };
    },
    async readArtifact(sessionId: string, input: unknown, options: unknown) {
      reads++;
      expect(sessionId).toBe('source');
      expect(input).toEqual({
        expectedStoreId: scope.storeId,
        refId: 'original',
        scope: reference.scope,
      });
      expect(options).toMatchObject({ expectedReference: reference });
      return { content: new Uint8Array([11, 22, 33]) };
    },
  } as unknown as AgentClient;
  const abort = new AbortController();
  const save = () => exportGeneratedImage(client, root, scope, name, abort.signal);
  try {
    expect(await listGeneratedImages(client, scope, abort.signal)).toEqual([file]);
    const { path } = await save();
    expect(dirname(path)).toBe(root);
    expect(Array.from(readFileSync(path))).toEqual([11, 22, 33]);
    reference.scope.id = 'unrelated';
    await expect(save()).rejects.toThrow('image_output_invalid');
    changed = true;
    await expect(save()).rejects.toThrow('image_list_changed');
    abort.abort();
    await expect(save()).rejects.toThrow();
    expect(readdirSync(root)).toHaveLength(1);
    expect(reads).toBe(1);
  } finally {
    removeTemporaryDirectory(root);
  }
});
