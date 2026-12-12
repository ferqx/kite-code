import { createHash, randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentClient, OutputFileSummary } from '@kite-ai/client';

type ImageReader = Pick<AgentClient, 'queryOutputFiles' | 'resolveOutputFile' | 'readArtifact'>;
type Scope = { storeId: string; sessionId: string };

function generatedImage(file: OutputFileSummary) {
  if (file.locator.kind !== 'delivery' || file.mediaType !== 'image/png') return false;
  const executionId = file.locator.key.split('/')[2];
  return (
    !!executionId &&
    file.name === `image-${createHash('sha256').update(executionId).digest('hex').slice(0, 12)}.png`
  );
}

/** Only resolved immutable deliveries of the selected session, including inherited deliveries. */
export async function listGeneratedImages(client: ImageReader, scope: Scope, signal: AbortSignal) {
  const images: OutputFileSummary[] = [];
  const cursors = new Set<string>();
  let revision: string | undefined;
  let beforeKey: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await client.queryOutputFiles(
      { scope, generatedImagesOnly: true, beforeKey },
      { signal },
    );
    revision ??= page.revision;
    if (page.revision !== revision || (page.nextCursor && cursors.has(page.nextCursor)))
      throw Error('image_list_changed');
    images.push(...page.items.filter(generatedImage));
    beforeKey = page.nextCursor;
    if (beforeKey) cursors.add(beforeKey);
  } while (beforeKey);
  return images;
}

export async function exportGeneratedImage(
  client: ImageReader,
  directory: string,
  scope: Scope,
  name: string,
  signal: AbortSignal,
) {
  const matches = (await listGeneratedImages(client, scope, signal)).filter(
    (item) => item.name === name,
  );
  if (matches.length !== 1) throw Error('image_output_unavailable');
  const file = matches[0]!;
  const { summary, reference } = await client.resolveOutputFile(file, { signal });
  if (
    summary.name !== name ||
    reference.mediaType !== 'image/png' ||
    reference.scope.kind !== 'execution' ||
    file.locator.kind !== 'delivery' ||
    file.locator.key.split('/')[2] !== reference.scope.id ||
    reference.size !== file.size ||
    BigInt(reference.size) > 16n * 1024n * 1024n
  )
    throw Error('image_output_invalid');
  const { content } = await client.readArtifact(
    reference.sessionId,
    {
      expectedStoreId: scope.storeId,
      refId: reference.id,
      scope: reference.scope,
    },
    { signal, expectedReference: reference },
  );
  signal.throwIfAborted();
  // No caller-selected destination and no overwriting existing exports.
  const path = join(directory, `image-${randomUUID()}.png`);
  const output = await open(path, 'wx', 0o600);
  try {
    await output.writeFile(content, { signal });
    await output.sync();
    signal.throwIfAborted();
  } catch (error) {
    await output.close();
    await unlink(path).catch(() => {});
    throw error;
  }
  await output.close();
  return { path };
}
