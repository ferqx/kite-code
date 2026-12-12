import { ClientError, decodeResponse, validateRequest } from '../decode';
import type {
  Change,
  ExtensionCommandRequest,
  Interaction,
  JobReconcileCommand,
  ModelSettingsRequest,
  ProviderSettingsRequest,
  RecoverSessionResponse,
  ResumeJobReportResponse,
  ResumeRunResponse,
  ServerInfo,
  StreamCheckpoint,
  StreamReady,
} from '../generated/api';
import { canonicalModelBody } from '../model-input';

/** Closed, non-secret configuration intent for a Native original-operation journal. */
export function canonicalConfigurationRequest(
  kind: 'model' | 'provider',
  input: ModelSettingsRequest | Omit<ProviderSettingsRequest, 'secret'>,
): string {
  if ('secret' in input) throw new ClientError('invalid_request');
  validateRequest(kind === 'model' ? 'ModelSettingsRequest' : 'ProviderSettingsRequest', input);
  return canonicalModelBody(input);
}
export type Json = ExtensionCommandRequest['input'];

export interface ConnectionExpectation {
  readonly profile: ServerInfo['profile'];
  readonly apiMajor: number;
  readonly requiredCapabilities: readonly string[];
  readonly instanceId?: string;
  readonly buildId?: string;
}
export interface ClientOptions {
  readonly endpoint: string;
  /** Private paired-host transport for committed events, with control-endpoint fallback. */
  readonly eventEndpoint?: string;
  readonly token: string;
  readonly expected: ConnectionExpectation;
  readonly bootstrap?: ServerInfo;
  readonly maxResponseBytes?: number;
}
export interface AppliedCursor {
  readonly storeId: string;
  readonly sequence: string;
}
export interface ObserveOptions {
  readonly cursor?: AppliedCursor;
  /** Explicit boundary after reloading snapshots; reads from it without acknowledging it. */
  readonly startAfter?: AppliedCursor;
  readonly sessionIds?: readonly string[];
  readonly signal?: AbortSignal;
  readonly reconnect?: boolean;
  readonly retryDelayMs?: number;
  readonly onChange: (change: Change) => void | Promise<void>;
  /** Confirms validated stream admission without acknowledging any change. */
  readonly onReady?: (ready: StreamReady) => void | Promise<void>;
  readonly onCheckpoint?: (checkpoint: StreamCheckpoint) => void | Promise<void>;
  readonly onReset?: (reason: string) => void | Promise<void>;
}

export function sameProfile(left: ServerInfo['profile'], right: ServerInfo['profile']): boolean {
  return (
    left.dataRoot === right.dataRoot &&
    left.name === right.name &&
    left.accessKey === right.accessKey
  );
}

export function admit(info: ServerInfo, expected: ConnectionExpectation): void {
  if (!sameProfile(info.profile, expected.profile))
    throw new ClientError('profile_identity_mismatch');
  if (info.apiMajor !== expected.apiMajor) throw new ClientError('api_major_incompatible');
  if (expected.instanceId !== undefined && expected.instanceId !== info.instanceId)
    throw new ClientError('instance_identity_mismatch');
  if (expected.buildId !== undefined && expected.buildId !== info.buildId)
    throw new ClientError('build_identity_mismatch');
  if (expected.requiredCapabilities.some((capability) => !info.capabilities.includes(capability)))
    throw new ClientError('required_capability_missing');
}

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

/** Validate an original reconcile command read without granting recovery authority. */
export function decodeRunResumeCommand(value: unknown): ResumeRunResponse {
  return decodeResponse('ResumeRunResponse', value);
}

export function decodeJobReportResumeCommand(value: unknown): ResumeJobReportResponse {
  return decodeResponse('ResumeJobReportResponse', value);
}

export function decodeSessionRecoveryCommand(value: unknown): RecoverSessionResponse {
  const command = decodeResponse('RecoverSessionResponse', value);
  // Additive public fields stay compatible; private execution authority is never a public receipt.
  if (
    [
      'generation',
      'previousGeneration',
      'ownerGeneration',
      'expectedOwnerGeneration',
      'owner',
      'lease',
    ].some((key) => Object.hasOwn(command, key) || Object.hasOwn(command.receipt, key))
  )
    throw new ClientError('invalid_response', 'Invalid RecoverSessionResponse private authority.');
  return command;
}

export function decodeJobReconcileCommand(value: unknown): JobReconcileCommand {
  return decodeResponse('JobReconcileCommand', value);
}
