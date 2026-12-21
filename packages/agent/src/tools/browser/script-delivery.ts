import type { ArtifactRef, Json, ToolContext, ToolResult } from '../../extensions';
import { modelReference, readModelReference } from '../../model-reference';
import { browserScriptOutputBytes, browserScriptResultBytes } from './executor/limits';

// The threshold controls presentation only. Larger logical results are kept once
// as immutable UTF-8 JSON and can be read without reacquiring or operating a page.
const inlineBytes = 256 * 1024;
const pageChars = 64 * 1024;
const mediaType = 'application/json';
function page(text: string, offset: number) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > text.length ||
    (offset > 0 && offset < text.length && /[\uDC00-\uDFFF]/u.test(text[offset]!))
  )
    throw Error('browser_result_offset_invalid');
  let end = Math.min(offset + pageChars, text.length);
  if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--;
  return {
    text: text.slice(offset, end),
    offset,
    nextOffset: end < text.length ? end : null,
    pageComplete: end === text.length,
    totalChars: text.length,
    format: 'json',
    encoding: 'utf-8',
  };
}
export async function deliverScriptBody(
  value: Json,
  output: string,
  images: ArtifactRef[],
  context: ToolContext,
): Promise<{
  summary: Record<string, Json>;
  details: Record<string, Json>;
  artifactRefs: ArtifactRef[];
}> {
  const bytes = Buffer.from(JSON.stringify({ value, output }));
  if (bytes.length <= inlineBytes)
    return {
      summary: { value, ...(output ? { output } : {}) },
      details: { value, output },
      artifactRefs: images,
    };
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const preview = page(text, 0);
  try {
    if (!context.artifacts) throw Error('browser_result_storage_unavailable');
    const artifact = await context.artifacts.publish({
      key: 'browser-script-result',
      content: bytes,
      mediaType,
    });
    context.signal.throwIfAborted();
    const resultRef = modelReference('artifact', context.executionId, images.length);
    const body = { ...preview, complete: true, resultRef, bytes: bytes.length };
    return {
      summary: { body },
      details: {
        resultBody: { artifactId: artifact.id, bytes: bytes.length, totalChars: text.length },
      },
      artifactRefs: [...images, artifact],
    };
  } catch {
    context.signal.throwIfAborted();
    return {
      summary: {
        body: {
          ...preview,
          complete: false,
          nextOffset: null,
          bytes: bytes.length,
          reason: 'browser_result_storage_unavailable',
          replayAllowed: false,
        },
      },
      details: { resultBodyUnavailable: true, bytes: bytes.length },
      artifactRefs: images,
    };
  }
}
export async function readScriptBody(
  input: Record<string, Json>,
  context: ToolContext,
): Promise<ToolResult> {
  try {
    const { result, reference, execution } = await readModelReference(
      input.resultRef,
      'artifact',
      context,
      'builtin.browser',
      { 'browser.execute': ['1'] },
    );
    const details = result.details as Record<string, Json> | undefined;
    const body = details?.resultBody as Record<string, Json> | undefined;
    const refs = result.artifactRefs as unknown as ArtifactRef[] | undefined;
    const artifact = reference.index !== undefined ? refs?.[reference.index] : undefined;
    if (
      !body ||
      !artifact ||
      artifact.id !== body.artifactId ||
      artifact.scope?.kind !== 'execution' ||
      artifact.scope.id !== execution.id ||
      artifact.mediaType !== mediaType ||
      !context.artifacts ||
      Number(artifact.size) > browserScriptResultBytes + browserScriptOutputBytes * 6 + 1024
    )
      throw Error('browser_result_reference_unavailable');
    const bytes = await context.artifacts.read(artifact);
    context.signal.throwIfAborted();
    if (bytes.byteLength !== body.bytes || String(bytes.byteLength) !== artifact.size)
      throw Error('browser_result_reference_unavailable');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.length !== body.totalChars) throw Error('browser_result_reference_unavailable');
    const resultPage = page(text, typeof input.offset === 'number' ? input.offset : 0);
    return {
      outcome: 'succeeded',
      content: JSON.stringify({
        body: {
          ...resultPage,
          resultRef: input.resultRef,
          complete: true,
          bytes: bytes.byteLength,
        },
      }),
      details: { resultPage: true },
    };
  } catch {
    context.signal.throwIfAborted();
    return { outcome: 'failed', content: 'browser_result_reference_unavailable' };
  }
}
