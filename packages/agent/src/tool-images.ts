import type { ArtifactRef } from './extensions';
import { isLocalImageMediaType } from './input-images';
import { isMcpResultDefinition } from './mcp-result-presentation';
import { AgentError } from './storage/types';

export const toolImageByteLimit = 16 * 1024 * 1024;

/** Closed result metadata; the store must still validate each original reference. */
export function toolImages(
  value: unknown,
  executionId: string,
  definition?: { readonly id: string; readonly version: string },
): ArtifactRef[] {
  if (value === undefined) return [];
  const local = definition?.id === 'files.view_images' && definition.version === '1';
  const localReinspection =
    definition?.id === 'files.reinspect_images' && definition.version === '1';
  const mcp = isMcpResultDefinition(definition?.id);
  if (!Array.isArray(value) || value.length > (local ? 10 : 4))
    throw new AgentError('tool_images_invalid');
  let size = 0;
  for (const ref of value) {
    if (
      !ref ||
      Object.keys(ref).sort().join(',') !== 'id,mediaType,scope,size' ||
      typeof ref.id !== 'string' ||
      !ref.id ||
      (local || localReinspection || mcp
        ? !isLocalImageMediaType(ref.mediaType)
        : ref.mediaType !== 'image/png') ||
      typeof ref.size !== 'string' ||
      !/^[1-9][0-9]{0,7}$/.test(ref.size) ||
      ((local || localReinspection || mcp) && Number(ref.size) > 8 * 1024 * 1024) ||
      !ref.scope ||
      Object.keys(ref.scope).sort().join(',') !== 'id,kind' ||
      ref.scope.kind !== 'execution' ||
      ref.scope.id !== executionId
    )
      throw new AgentError('tool_images_invalid');
    size += Number(ref.size);
  }
  if (size > toolImageByteLimit) throw new AgentError('tool_images_too_large');
  return value;
}
