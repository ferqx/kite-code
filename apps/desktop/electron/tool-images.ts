import { ClientError, type Execution } from '@kite-ai/client';
import { nativeText } from './native-copy';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export function nativeLocalToolImageType(value: unknown) {
  return value === 'image/png' ||
    value === 'image/jpeg' ||
    value === 'image/webp' ||
    value === 'image/gif'
    ? value
    : undefined;
}

/** MCP delivery marker is host-produced, and the image reader additionally binds
 * every reference to the observed original execution, session and Store. */
export function nativeMcpImageReceipt(execution: Execution): boolean {
  const result = object(execution.result);
  return (
    execution.kind === 'tool' &&
    execution.authorization?.dispatched === true &&
    /^(?:mcp\.[^.]+\.[a-f0-9]{32}|mcp\.resources\.read|mcp\.prompts\.get)$/.test(
      execution.definitionId,
    ) &&
    object(result?.details)?.mcpDelivery === 1
  );
}

/** Display metadata from exact successful image receipts, never model-authored paths. */
export function nativeToolImages(execution: Execution) {
  const result = object(execution.result);
  const generated =
    execution.definitionId === 'image.generate' && execution.definitionVersion === '1';
  const mcp = nativeMcpImageReceipt(execution);
  const references =
    mcp && Array.isArray(result?.artifactRefs)
      ? result.artifactRefs.filter((item) => nativeLocalToolImageType(object(item)?.mediaType))
      : generated
        ? result?.artifactRefs
        : result?.modelImages;
  if (
    !(
      generated ||
      mcp ||
      (execution.definitionId === 'files.read' && execution.definitionVersion === '5') ||
      (execution.definitionId === 'files.view_images' && execution.definitionVersion === '1')
    ) ||
    execution.status !== 'succeeded' ||
    result?.outcome !== 'succeeded' ||
    references === undefined
  )
    return [];
  const local = execution.definitionId === 'files.view_images';
  if (
    !Array.isArray(references) ||
    references.length > (mcp ? 60 : local ? 10 : 4) ||
    (generated && (references.length !== 1 || result.modelImages !== undefined)) ||
    !Array.isArray(result.artifactRefs)
  )
    throw new ClientError('tool_images_invalid');
  let pages: unknown[] = [];
  let imageNames: (string | undefined)[] = [];
  let dimensions: { width: number; height: number } | undefined;
  try {
    const body = JSON.parse(String(result.content));
    if (
      generated &&
      typeof body.attachment === 'string' &&
      /^image-[a-f0-9]{12}\.png$/.test(body.attachment) &&
      body.mediaType === 'image/png' &&
      String(body.bytes) === object(references[0])?.size &&
      Number.isSafeInteger(body.width) &&
      body.width > 0 &&
      body.width <= 16384 &&
      Number.isSafeInteger(body.height) &&
      body.height > 0 &&
      body.height <= 16384
    ) {
      imageNames = [body.attachment];
      dimensions = { width: body.width, height: body.height };
    }
    if (Array.isArray(body.pages)) pages = body.pages;
    if (local) {
      const images = Array.isArray(body.images) ? body.images : [body];
      imageNames = images.map((image: unknown) => {
        const path = object(image)?.path;
        return typeof path === 'string' ? path.split(/[\\/]/).at(-1)?.slice(0, 512) : undefined;
      });
    }
  } catch {}
  let total = 0n;
  if (
    (local || generated) &&
    (!references.length ||
      imageNames.length !== references.length ||
      imageNames.some((name) => !name))
  )
    throw new ClientError('tool_images_invalid');
  return references.map((value, index) => {
    const ref = object(value),
      scope = object(ref?.scope);
    const mediaType =
      local || mcp
        ? nativeLocalToolImageType(ref?.mediaType)
        : ref?.mediaType === 'image/png'
          ? 'image/png'
          : undefined;
    if (
      !ref ||
      typeof ref.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(ref.id) ||
      !mediaType ||
      typeof ref.size !== 'string' ||
      !/^[1-9][0-9]{0,8}$/.test(ref.size) ||
      ((local || mcp) && BigInt(ref.size) > 8n * 1024n * 1024n) ||
      scope?.kind !== 'execution' ||
      scope.id !== execution.id ||
      !(result.artifactRefs as unknown[]).some((candidate) => {
        const other = object(candidate),
          otherScope = object(other?.scope);
        return (
          other?.id === ref.id &&
          other?.mediaType === ref.mediaType &&
          other?.size === ref.size &&
          otherScope?.kind === 'execution' &&
          otherScope.id === execution.id
        );
      })
    )
      throw new ClientError('tool_images_invalid');
    total += BigInt(ref.size);
    if (!mcp && total > 16n * 1024n * 1024n) throw new ClientError('tool_images_invalid');
    const page = object(pages[index])?.number ?? pages[index];
    return {
      ...(dimensions ? { dimensions } : {}),
      name:
        (mcp ? `MCP ${index + 1}.${mediaType.split('/')[1]}` : imageNames[index]) ??
        (Number.isSafeInteger(page) && Number(page) > 0
          ? `PDF ${nativeText('page', { n: Number(page) })}`
          : nativeText('pdfPageImage', { n: index + 1 })),
      reference: {
        id: ref.id,
        mediaType,
        size: ref.size,
        scope: { kind: 'execution' as const, id: execution.id },
        sessionId: execution.sessionId,
        storeId: execution.originStoreId,
      },
    };
  });
}

export function receiptImages(execution: Execution) {
  try {
    return nativeToolImages(execution);
  } catch (error) {
    // A damaged generated attachment must not suppress its receipt or its
    // neighbours. Grant no preview, and leave the original reader fail-closed.
    if (
      ((execution.definitionId === 'image.generate' && execution.definitionVersion === '1') ||
        nativeMcpImageReceipt(execution)) &&
      error instanceof ClientError &&
      error.code === 'tool_images_invalid'
    )
      return [];
    throw error;
  }
}
