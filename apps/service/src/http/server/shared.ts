import type { AgentRuntime } from '@kite-ai/agent';
import type { z } from 'zod';
import type { ConfigurationManagementPort } from '../../configuration-management';
import type { DesktopShellSettingsPort } from '../../desktop-shell';
import type { StartupWorktreePort } from '../../desktop-startup-worktree';
import type { DesktopWorktreeSettingsPort } from '../../desktop-worktree-settings';
import type { HostStatusSource } from '../../host-status';
import type { MarketplacePublicationPort } from '../../marketplace-publication';
import type { PermissionManagementPort } from '../../permission-management';
import type { RegistryMcpCredentialPort } from '../../registry-mcp-credentials';
import type { RegistryPackageConfigurationPort } from '../../registry-mcp-package-config';
import type { RegistryPythonPort } from '../../registry-python-runtime';
import type { SessionLogsSource } from '../../session-logs';
import type { SkillCatalogueSource } from '../../skill-catalogue';
import type { TraceHost } from '../../trace-extensions/host';
import type { TrajectorySource } from '../../trajectory';
import type { UserMcpManagementPort } from '../../user-mcp-management';
import { HttpFailure } from '../request-validation';
import { type apiSchemas, RecoverSessionResponseSchema, schemas } from '../schema';

export interface ServiceOptions {
  /** Missing only when the explicit host could not open its Store. */
  runtime?: AgentRuntime;
  /** Trusted paired launch only. */
  replyPreviews?: ReturnType<typeof import('../../desktop-reply-preview').desktopReplyPreviews>;
  desktopPaired?: boolean;
  inlineEditor?: import('../../inline-ai').InlineEditor;
  /** Trusted host cleanup after HTTP admission seals, before Runtime resources close. */
  beforeResourceClose?: () => Promise<void>;
  /** Trusted host release after confirmed Runtime/resource drain, before the listener closes. */
  afterResourceClose?: () => Promise<void>;
  configurationManagement?: ConfigurationManagementPort;
  /** The original Windows Desktop paired caller; no public settings or configuration endpoint. */
  desktopShell?: DesktopShellSettingsPort;
  /** Operator-initiated first sends are available only on the paired Desktop host. */
  startupWorktree?: StartupWorktreePort;
  desktopWorktreeSettings?: DesktopWorktreeSettingsPort;
  /** Paired Desktop only. Registry secrets do not enter public configuration or actions. */
  registryMcpCredential?: RegistryMcpCredentialPort;
  pluginCatalogue?: import('../../plugin-catalogue').PluginCataloguePort;
  pluginAuthorization?: ReturnType<
    typeof import('../../plugin-authorization-handler').createPluginAuthorization
  >;
  registryPackageConfiguration?: RegistryPackageConfigurationPort;
  registryPython?: RegistryPythonPort;
  marketplacePublication?: MarketplacePublicationPort;
  userSkillEnablement?: SkillCatalogueSource['setUserEnabled'];
  /** The host dispatches an explicit test through its durable, permission-checked Session command. */
  webSearchTest?: {
    run(
      input: z.infer<typeof apiSchemas.WebSearchTestRequest> & {
        subjectId: string;
        signal: AbortSignal;
      },
    ): Promise<NonNullable<Awaited<ReturnType<AgentRuntime['getCommand']>>>>;
  };
  googleWorkspace?: import('../../google-workspace-contract').GoogleWorkspacePort;
  userMcpManagement?: UserMcpManagementPort;
  permissionManagement?: PermissionManagementPort;
  diagnosticSource?: HostStatusSource;
  skillCatalogue?: SkillCatalogueSource;
  readyPluginMcp?(
    storeId: string,
    workspace: NonNullable<Awaited<ReturnType<AgentRuntime['getWorkspace']>>>,
    signal: AbortSignal,
    refreshServerId?: string,
    warmOnly?: boolean,
  ): Promise<readonly string[]>;
  sessionLogs?: SessionLogsSource;
  trajectory?: TrajectorySource;
  traceHost?: TraceHost;
  outputPreviews?: ReturnType<typeof import('../../output-previews').createOutputPreviews>;
  profile: { dataRoot: string; name: string; accessKey: string };
  buildId: string;
  token?: string;
  instanceId?: string;
  capabilities?: string[];
  subjectId?: string;
  maxBodyBytes?: number;
  sseMaxBufferedBytes?: number;
}

/** Public history and POST receipts use the same projection; internal recovery fences stay private. */
export function publicCommand(
  command: NonNullable<Awaited<ReturnType<AgentRuntime['getCommand']>>>,
) {
  const inputReceipt = command.receipt;
  if (
    [
      'human.input',
      'human.input.decision',
      'job.report.continue',
      'job.report.qualification',
    ].includes(command.kind) ||
    (['run.start', 'input.steer', 'input.follow_up'].includes(command.kind) &&
      inputReceipt &&
      typeof inputReceipt === 'object' &&
      !Array.isArray(inputReceipt) &&
      (String(inputReceipt.outcome).startsWith('human_input_') ||
        [
          'inputCommandId',
          'humanInputCommandId',
          'decisionCommandId',
          'businessCommandId',
          'continuationRunId',
        ].some((key) => Object.hasOwn(inputReceipt, key))))
  )
    throw new HttpFailure('input_processing_removed', 400);
  if (
    (command.kind === 'input.steer' || command.kind === 'run.resume') &&
    command.receipt &&
    typeof command.receipt === 'object' &&
    !Array.isArray(command.receipt)
  ) {
    const {
      modelConfigurationBefore: _private,
      modelConfigurationApplied: _applied,
      ...receipt
    } = command.receipt;
    return schemas.Command.parse({ ...command, receipt });
  }
  if (command.kind !== 'session.recover' && command.kind !== 'session.reconcile')
    return schemas.Command.parse(command);
  const report = command.receipt;
  if (
    !report ||
    typeof report !== 'object' ||
    Array.isArray(report) ||
    report.sessionId !== command.sessionId ||
    report.storeId !== command.originStoreId
  )
    throw new HttpFailure('recovery_receipt_invalid', 503);
  if (command.kind === 'session.reconcile')
    return schemas.Command.parse({
      ...command,
      receipt: { kind: 'session_reconciled', ...publicRecoveryReport(report) },
    });
  return RecoverSessionResponseSchema.parse({
    ...command,
    receipt: {
      kind: 'session_interrupted',
      sessionId: report.sessionId,
      storeId: report.storeId,
      interruptedRunIds: report.interruptedRunIds,
      settledExecutionIds: report.settledExecutionIds,
      unknownExecutionIds: report.unknownExecutionIds,
      cancelledExecutionIds: report.cancelledExecutionIds,
      partialMessageIds: report.partialMessageIds,
      snapshotCursor: report.snapshotCursor,
    },
  });
}

export function publicRecoveryReport(report: {
  sessionId?: unknown;
  storeId?: unknown;
  interruptedRunIds?: unknown;
  settledExecutionIds?: unknown;
  unknownExecutionIds?: unknown;
  cancelledExecutionIds?: unknown;
  partialMessageIds?: unknown;
  snapshotCursor?: unknown;
}) {
  return RecoverSessionResponseSchema.shape.receipt.omit({ kind: true }).parse({
    sessionId: report.sessionId,
    storeId: report.storeId,
    interruptedRunIds: report.interruptedRunIds,
    settledExecutionIds: report.settledExecutionIds,
    unknownExecutionIds: report.unknownExecutionIds,
    cancelledExecutionIds: report.cancelledExecutionIds,
    partialMessageIds: report.partialMessageIds,
    snapshotCursor: report.snapshotCursor,
  });
}

export function sequence(value: string | undefined): string {
  if (!value || !/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new HttpFailure('invalid_cursor', 400);
  return value;
}

export async function readBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes: number,
  options: {
    requireStoreId?: boolean;
    readers?: Set<ReadableStreamDefaultReader<Uint8Array>>;
  } = {},
): Promise<T> {
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > maxBytes)
    throw new HttpFailure('request_too_large', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new HttpFailure('invalid_request', 400);
  options.readers?.add(reader);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new HttpFailure('request_too_large', 413);
      }
      chunks.push(chunk.value);
    }
  } finally {
    options.readers?.delete(reader);
    reader.releaseLock();
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw new HttpFailure('invalid_request', 400);
  }
  if (
    options.requireStoreId !== false &&
    json &&
    typeof json === 'object' &&
    !('expectedStoreId' in json)
  )
    throw new HttpFailure('expected_store_id_required', 400);
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new HttpFailure('invalid_request', 400);
  return parsed.data;
}

export function isTrajectoryRead(method: string, path: string): boolean {
  return (
    method === 'POST' &&
    /^\/v1\/sessions\/[^/]+\/trajectory\/(?:open|events|evidence\/(?:open|read|close))$/.test(path)
  );
}
