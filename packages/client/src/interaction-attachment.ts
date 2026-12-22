import type { Interaction } from './generated/api';

export interface InteractionAttachment {
  readonly key: string;
  readonly originStoreId: string;
  readonly sessionId: string;
  readonly reference: {
    id: string;
    mediaType: string;
    size: string;
    scope: { kind: 'session' | 'execution' | 'message'; id: string };
  };
}
export type AttachmentReader = (
  attachment: InteractionAttachment,
  options: { signal: AbortSignal },
) => Promise<{
  reference: InteractionAttachment['reference'] & { hash: string };
  content: Uint8Array;
}>;
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
/** Detect only the actual public complete attachment envelope, never guesses from text. */
export function interactionAttachment(interaction: Interaction): InteractionAttachment | null {
  const policy = object(object(interaction.request)?.policy);
  const review = object(policy?.check ?? policy?.review);
  if (review?.kind !== 'artifact') return null;
  const ref = object(review.reference),
    scope = object(ref?.scope);
  if (
    review.complete !== true ||
    !ref ||
    !scope ||
    typeof ref.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(ref.id) ||
    typeof ref.mediaType !== 'string' ||
    typeof ref.size !== 'string' ||
    !/^(0|[1-9][0-9]*)$/.test(ref.size) ||
    !['session', 'execution', 'message'].includes(String(scope.kind)) ||
    typeof scope.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(scope.id)
  )
    throw new Error('attachment_invalid');
  const reference = {
    id: ref.id,
    mediaType: ref.mediaType,
    size: ref.size,
    scope: { kind: scope.kind as 'session' | 'execution' | 'message', id: scope.id },
  };
  return {
    key: JSON.stringify([
      interaction.originStoreId,
      interaction.sessionId,
      interaction.presentationSessionId,
      interaction.id,
      interaction.revision,
      interaction.executionId,
      interaction.attempt,
      interaction.inputDigest,
      interaction.policyRevision,
      reference,
    ]),
    originStoreId: interaction.originStoreId,
    sessionId: interaction.sessionId,
    reference,
  };
}
export function requiresInteractionAttachment(interaction: Interaction): boolean {
  try {
    return interactionAttachment(interaction) !== null;
  } catch {
    return true;
  }
}
