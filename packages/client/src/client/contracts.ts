import { ClientError, decodeResponse, validateRequest } from '../decode';
import type {
  Change,
  ExtensionCommandRequest,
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

export type { AttachmentReader, InteractionAttachment } from '../interaction-attachment';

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
