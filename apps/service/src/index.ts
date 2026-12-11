import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import { Hono } from 'hono';
import type { z } from 'zod';
import { createArtifactStream } from './artifact-stream';
import type { ConfigurationManagementPort } from './configuration-management';
import {
  type DesktopShellSettingsPort,
  desktopShellSaveSchema,
  desktopShellSettingsPath,
  desktopShellSettingsSchema,
} from './desktop-shell';
import {
  desktopStartupWorktreePath,
  type StartupWorktreePort,
  startupWorktreeReceiptSchema,
  startupWorktreeRequestSchema,
} from './desktop-startup-worktree';
import {
  type DesktopWorktreeSettingsPort,
  desktopWorktreeSaveSchema,
  desktopWorktreeSettingsPath,
  desktopWorktreeSettingsSchema,
} from './desktop-worktree-settings';
import { createEventWatermark } from './event-watermark';
import { listenFetch } from './fetch-listener';
import { type HostStatusSource, unavailableHostStatus } from './host-status';
import {
  apiSchemas,
  CommandRequestSchema,
  ForkSessionResponseSchema,
  IncludeResultResponseSchema,
  JobReconcileCommandSchema,
  PendingInputPageSchema,
  PendingInputQueueSchema,
  RecoverSessionResponseSchema,
  ResumeJobReportResponseSchema,
  ResumeRunResponseSchema,
  SelectContextResponseSchema,
  SelectedContextPageSchema,
  SessionMutationResponseSchema,
  SessionViewSchema,
  schemas,
} from './http/schema';
import { FileCheckpointListQuerySchema } from './http/schema/file-checkpoints';
import { HostStatusQuerySchema, HostStatusSchema } from './http/schema/host-status';
import { parseOutputLibraryCursor } from './http/schema/output-files';
import { PdfSnapshotRequest } from './http/schema/pdf-snapshot';
import { SessionLogPageSchema, SessionLogQuerySchema } from './http/schema/session-logs';
import {
  PluginReadinessQuerySchema,
  PluginReadinessSchema,
  SkillCataloguePageSchema,
  SkillCatalogueQuerySchema,
  UserSkillCataloguePageSchema,
  UserSkillCatalogueQuerySchema,
  UserSkillDocumentQuerySchema,
  UserSkillDocumentSchema,
  userSkillEnablementErrors,
  userSkillEnablementPath,
  userSkillEnablementSchema,
} from './http/schema/skill-catalogue';
import { createHttpLifecycle } from './lifecycle';
import {
  type MarketplacePublicationPort,
  marketplacePublicationErrors,
  marketplacePublicationPath,
  marketplacePublicationRequestSchema,
} from './marketplace-publication';
import { executionResponse, messageResponses } from './message-response';
import { modelInputResponse, modelOutputResponse } from './model-input-response';
import {
  nativeFileCheckpointResponse,
  supportsFileRecovery,
} from './native-file-checkpoint-response';
import type { PermissionManagementPort } from './permission-management';
import {
  type RegistryMcpCredentialPort,
  registryMcpCredentialPath,
  registryMcpCredentialRequestSchema,
  registryMcpCredentialResponseSchema,
} from './registry-mcp-credentials';
import {
  type RegistryPackageConfigurationPort,
  registryPackageConfigurationErrors,
  registryPackageConfigurationPath,
  registryPackageConfigurationRequestSchema,
  registryPackageConfigurationResponseSchema,
} from './registry-mcp-package-config';
import {
  type RegistryPythonPort,
  registryPythonErrors,
  registryPythonPath,
  registryPythonRequestSchema,
  registryPythonResponseSchema,
} from './registry-python-runtime';
import { executionRootUnavailable, resolveSessionExecutionRoot } from './session-execution-root';
import type { SessionLogsSource } from './session-logs';
import {
  type SkillCatalogueSource,
  unavailableSkillCatalogue,
  unavailableUserSkillCatalogue,
} from './skill-catalogue';
import type { TraceHost } from './trace-extensions/host';
import { registerTraceExtensionRoutes } from './trace-extensions/http';
import type { TrajectorySource } from './trajectory';
import type { UserMcpManagementPort } from './user-mcp-management';
import { webSearchTestActionId, webSearchTestExtensionId } from './web-search-test';

export interface ServiceOptions {
  /** Missing only when the explicit host could not open its Store. */
  runtime?: AgentRuntime;
  /** Trusted paired launch only. */
  desktopPaired?: boolean;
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
  userMcpManagement?: UserMcpManagementPort;
  permissionManagement?: PermissionManagementPort;
  diagnosticSource?: HostStatusSource;
  skillCatalogue?: SkillCatalogueSource;
  readyPluginMcp?(
    storeId: string,
    workspace: NonNullable<Awaited<ReturnType<AgentRuntime['getWorkspace']>>>,
    signal: AbortSignal,
  ): Promise<readonly string[]>;
  sessionLogs?: SessionLogsSource;
  trajectory?: TrajectorySource;
  traceHost?: TraceHost;
  outputPreviews?: ReturnType<typeof import('./output-previews').createOutputPreviews>;
  profile: { dataRoot: string; name: string; accessKey: string };
  buildId: string;
  token?: string;
  instanceId?: string;
  capabilities?: string[];
  subjectId?: string;
  maxBodyBytes?: number;
  sseMaxBufferedBytes?: number;
}

class HttpFailure extends Error {
  readonly code: string;
  readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 503;
  constructor(code: string, status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 503) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/** Public history and POST receipts use the same projection; internal recovery fences stay private. */
function publicCommand(command: NonNullable<Awaited<ReturnType<AgentRuntime['getCommand']>>>) {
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

function publicRecoveryReport(report: {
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

function sequence(value: string | undefined): string {
  if (!value || !/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new HttpFailure('invalid_cursor', 400);
  return value;
}

function deferredHistoryText<T extends { content: string; outputBody?: unknown }>(message: T) {
  const bytes = Buffer.byteLength(message.content);
  if (message.outputBody || bytes <= 64 * 1024) return message;
  let preview = message.content.slice(0, 2048);
  if (/[\uD800-\uDBFF]$/.test(preview)) preview = preview.slice(0, -1);
  return {
    ...message,
    content: preview,
    deferredText: {
      bytes: String(bytes),
      sha256: createHash('sha256').update(message.content).digest('hex'),
    },
  };
}

function sessionExportQuery<T>(queries: Record<string, string[]>, schema: z.ZodType<T>): T {
  const raw: Record<string, unknown> = {};
  for (const [key, values] of Object.entries(queries)) {
    if (values.length !== 1) throw new HttpFailure('invalid_request', 400);
    const value = values[0]!;
    if (key === 'manifest') {
      if (new TextEncoder().encode(value).byteLength > 32768)
        throw new HttpFailure('request_too_large', 413);
      try {
        raw[key] = JSON.parse(value);
      } catch {
        throw new HttpFailure('invalid_request', 400);
      }
    } else raw[key] = ['limit', 'byteLimit', 'limitBytes'].includes(key) ? Number(value) : value;
  }
  const checked = schema.safeParse(raw);
  if (!checked.success) throw new HttpFailure('invalid_request', 400);
  return checked.data;
}

async function readBody<T>(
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

function isTrajectoryRead(method: string, path: string): boolean {
  return (
    method === 'POST' &&
    /^\/v1\/sessions\/[^/]+\/trajectory\/(?:open|events|evidence\/(?:open|read|close))$/.test(path)
  );
}

/** Thin HTTP projection of the public Agent API. No execution loop lives here. */
export async function startService(options: ServiceOptions) {
  // Authenticated business routes are rejected by middleware in diagnostic mode.
  const runtime = options.runtime as AgentRuntime;
  const token = options.token ?? `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const subjectId = options.subjectId ?? 'local-user';
  const selectDesktopShell = options.desktopShell?.selection.bind(options.desktopShell);
  const sessionLogs = options.sessionLogs;
  const trajectory = options.trajectory;
  let traceClose: Promise<void> | undefined;
  const closeTrace = () => (traceClose ??= options.traceHost?.close() ?? Promise.resolve());
  const instanceId = options.instanceId ?? crypto.randomUUID();
  const app = new Hono();
  let endpoint = '';
  let closing = false;
  const lifecycle = createHttpLifecycle(options.runtime, async () => {
    await closeTrace();
    trajectory?.evidence?.dispose();
    await options.userMcpManagement?.close();
    await options.skillCatalogue?.dispose?.();
    await options.beforeResourceClose?.();
  });
  const bodyReaders = new Set<ReadableStreamDefaultReader<Uint8Array>>();
  const cancelKinds = ['command.cancel', 'run.cancel', 'execution.cancel', 'session.cancel'];
  const readBusinessBody = async <T>(
    request: Request,
    schema: z.ZodType<T>,
    maxBytes: number,
    allowCancel = false,
  ): Promise<T> => {
    const input = await readBody(request, schema, maxBytes, { readers: bodyReaders });
    if (
      lifecycle.sealed ||
      (closing && !(allowCancel && cancelKinds.includes((input as { kind: string }).kind)))
    )
      throw new HttpFailure('service_draining', 503);
    return input;
  };
  const subscribers = new Set<AbortController>();
  const eventWatermark = createEventWatermark(
    () => runtime.getMetadata(),
    () => lifecycle.state().busy,
  );
  const streaming = new Set<Promise<void>>();
  const artifactCleanupErrors = new Set<unknown>();
  const capabilities = (
    options.capabilities ?? [
      'service_lifecycle',
      'sessions',
      'session_directory_activity',
      'commands',
      'events',
      'history',
      'message_changes',
      'interactions',
      'inputs',
      'context',
      'model_inputs',
      'model_outputs',
      'extensions_actions',
      'extension_queries',
      'public_views',
      'session_exports',
      ...(options.configurationManagement ? ['configuration_management'] : []),
      ...(options.permissionManagement ? ['permission_controls', 'permission_grants'] : []),
    ]
  ).filter(
    (capability) =>
      ![
        'host_status',
        'skill_catalogue',
        'user_skill_catalogue',
        'user_skill_document',
        'web_search_evidence',
        'web_search_settings',
        'web_search_test',
        'user_mcp_settings',
        'run_skill_selection',
        'run_extension_inputs',
        'job_report_resume',
        'job_reconcile',
        'run_resume',
        'session_recovery',
        'session_reconciliation',
        'session_state',
        'pending_input_queue',
        'session_logs',
        'file_recovery',
        'desktop_startup_worktree',
      ].includes(capability),
  );
  if (options.startupWorktree) capabilities.push('desktop_startup_worktree');
  if (options.runtime && typeof options.runtime.resumeJobReport === 'function')
    capabilities.push('job_report_resume');
  if (options.runtime && typeof options.runtime.reconcileJob === 'function')
    capabilities.push('job_reconcile');
  if (options.runtime && typeof options.runtime.resumeRun === 'function')
    capabilities.push('run_resume');
  if (options.runtime && typeof options.runtime.recoverSession === 'function')
    capabilities.push('session_recovery');
  if (options.runtime && typeof options.runtime.reconcileSession === 'function')
    capabilities.push('session_reconciliation');
  if (typeof options.runtime?.getSessionState === 'function') capabilities.push('session_state');
  if (typeof options.runtime?.readConversationWindow === 'function')
    capabilities.push(
      'conversation_window',
      'conversation_window_latest',
      'conversation_window_anchor',
    );
  if (
    options.runtime &&
    typeof options.runtime.getPendingInputQueue === 'function' &&
    typeof options.runtime.withdrawPendingInput === 'function' &&
    typeof options.runtime.reorderPendingInputs === 'function'
  )
    capabilities.push('pending_input_queue');
  if (options.runtime?.supportsSelectedSkills) capabilities.push('run_skill_selection');
  if (options.runtime?.supportsInputImages) capabilities.push('input_images');
  if (options.runtime?.supportsInputFiles) capabilities.push('input_files');
  if (options.runtime?.supportsArtifactStreams) {
    capabilities.push('output_files', 'output_file_path_keys', 'output_file_content_hashes');
    if (typeof options.runtime.listOutputLibrary === 'function') {
      capabilities.push('output_library');
      if (typeof options.runtime.removeOutputLibraryFile === 'function')
        capabilities.push('output_library_removal');
    }
  }
  if (options.runtime?.supportsExtensionInputs) capabilities.push('run_extension_inputs');
  if (options.diagnosticSource) capabilities.push('host_status');
  if (typeof options.runtime?.readWebSearchEvidence === 'function')
    capabilities.push('web_search_evidence');
  const searchManager = options.configurationManagement;
  const webSearchManagement =
    options.runtime &&
    typeof searchManager?.readWebSearch === 'function' &&
    typeof searchManager.updateWebSearch === 'function'
      ? {
          read: searchManager.readWebSearch.bind(searchManager),
          update: searchManager.updateWebSearch.bind(searchManager),
        }
      : undefined;
  if (webSearchManagement) capabilities.push('web_search_settings');
  if (options.runtime && options.webSearchTest) capabilities.push('web_search_test');
  if (options.userMcpManagement) capabilities.push('user_mcp_settings');
  if (options.skillCatalogue) capabilities.push('skill_catalogue');
  if (options.skillCatalogue?.listUser) capabilities.push('user_skill_catalogue');
  if (options.skillCatalogue?.readUserDocument) capabilities.push('user_skill_document');
  if (sessionLogs) capabilities.push('session_logs');
  if (trajectory) capabilities.push('trajectory');
  if (trajectory?.evidence) capabilities.push('trajectory_evidence');
  if (options.traceHost) capabilities.push('trace_extensions');
  if (supportsFileRecovery(options.runtime)) capabilities.push('file_recovery');
  schemas.ServerInfo.parse({
    instanceId,
    buildId: options.buildId,
    apiMajor: 1,
    capabilities,
    profile: options.profile,
    dataAvailability: 'unavailable',
  });
  const serverInfo = async () => {
    const base = {
      instanceId,
      subjectId,
      buildId: options.buildId,
      apiMajor: 1,
      capabilities,
      profile: options.profile,
    };
    if (!options.runtime)
      return schemas.ServerInfo.parse({ ...base, dataAvailability: 'unavailable' });
    try {
      return schemas.ServerInfo.parse({
        ...base,
        dataAvailability: 'available',
        storeId: (await runtime.getMetadata()).storeId,
      });
    } catch {
      return schemas.ServerInfo.parse({ ...base, dataAvailability: 'unavailable' });
    }
  };
  app.use('*', async (context, next) => {
    if (
      /^\/v1\/(?:sessions\/[^/]+\/(?:execution-root|logs|file-checkpoints(?:\/[^/]+(?:\/recovery-boundary|\/restores\/[^/]+)?)?|permission-(?:mode|grants)|export\/(?:manifest|records|text|verify))|workspaces\/[^/]+\/trust|permissions\/mutations\/[^/]+)$/.test(
        context.req.path,
      )
    ) {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
    }
    if (
      /^\/v1\/(?:config\/user\/web-search(?:\/test)?|sessions\/[^/]+\/executions\/[^/]+\/web-search-evidence)$/.test(
        context.req.path,
      )
    ) {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
    }
    if (context.req.header('host') !== new URL(endpoint).host)
      throw new HttpFailure('invalid_host', 403);
    const origin = context.req.header('origin');
    if (origin && origin !== endpoint) throw new HttpFailure('invalid_origin', 403);
    if (
      context.req.path !== '/health/live' &&
      context.req.header('authorization') !== `Bearer ${token}`
    )
      throw new HttpFailure('unauthorized', 401);
    if (context.req.path.startsWith('/v1/lifecycle')) {
      context.header('cache-control', 'no-store');
      if (origin !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
    }
    if (
      closing &&
      context.req.method !== 'GET' &&
      !isTrajectoryRead(context.req.method, context.req.path) &&
      context.req.path !== '/v1/lifecycle/shutdown' &&
      !(context.req.method === 'POST' && /^\/v1\/sessions\/[^/]+\/commands$/.test(context.req.path))
    )
      throw new HttpFailure('service_draining', 503);
    if (
      !options.runtime &&
      ![
        '/health/live',
        '/v1/server',
        '/v1/diagnostics/host-status',
        '/v1/lifecycle',
        '/v1/lifecycle/shutdown',
      ].includes(context.req.path) &&
      !(
        options.configurationManagement &&
        context.req.method === 'GET' &&
        context.req.path === '/v1/config/user'
      )
    )
      throw new HttpFailure('data_unavailable', 503);
    const independent = ['/health/live', '/v1/lifecycle', '/v1/lifecycle/shutdown'].includes(
      context.req.path,
    );
    const mutation =
      context.req.method !== 'GET' && !isTrajectoryRead(context.req.method, context.req.path);
    const finish = independent
      ? () => {}
      : (() => {
          try {
            return lifecycle.enter(mutation);
          } catch {
            throw new HttpFailure('service_draining', 503);
          }
        })();
    try {
      if (mutation) eventWatermark.wake();
      await next();
      if (mutation && context.res.ok) eventWatermark.wake();
    } finally {
      finish();
    }
  });
  app.onError((error, context) => {
    const code =
      error instanceof HttpFailure || error instanceof AgentError
        ? error.code
        : 'service_unavailable';
    const status =
      error instanceof HttpFailure
        ? error.status
        : code === 'interaction_too_large'
          ? 413
          : code === 'interaction_limit' || code === 'trajectory_evidence_busy'
            ? 429
            : [
                  'permission_denied',
                  'web_search_test_scope_invalid',
                  'host_mutation_scope_denied',
                  'host_control_scope_denied',
                  'permission_authority_external',
                  'artifact_scope_denied',
                  'output_scope_denied',
                  'output_file_scope_denied',
                  'input_file_scope_denied',
                  'input_preparation_scope_denied',
                  'interaction_scope_denied',
                  'group_root_required',
                  'context_scope_denied',
                  'context_result_scope_denied',
                  'model_input_scope_denied',
                  'directory_scope_denied',
                  'export_scope_denied',
                  'session_log_scope_denied',
                  'trajectory_scope_denied',
                  'execution_group_scope_denied',
                ].includes(code)
              ? 403
              : [
                    'invalid_cursor',
                    'invalid_trajectory_request',
                    'trajectory_evidence_offset_invalid',
                    'invalid_page',
                    'artifact_scope_invalid',
                    'output_target_invalid',
                    'output_page_invalid',
                    'output_cursor_invalid',
                    'output_run_invalid',
                    'input_preparation_invalid',
                    'output_pdf_page_invalid',
                    'invalid_configuration_scope',
                    'invalid_jsonc',
                    'invalid_configuration',
                    'invalid_host_mutation',
                    'invalid_host_control',
                    'invalid_permission_revision',
                    'invalid_permission_request',
                    'permission_control_invalid',
                    'invalid_credential',
                    'unsupported_configuration_field',
                    'credential_reference_required',
                    'configuration_repair_not_required',
                    'model_settings_default_disable_denied',
                    'model_settings_model_missing',
                    'model_settings_model_unconfigured',
                    'model_settings_model_disabled',
                    'model_settings_default_unconfigured',
                    'model_settings_override',
                    'web_search_connection_invalid',
                    'web_search_configuration_invalid',
                    'web_search_settings_override',
                    'invalid_query_arguments',
                    'invalid_action_arguments',
                    'invalid_public_view',
                    'interaction_answer_invalid',
                    'interaction_filter_invalid',
                    'invalid_revision',
                    'invalid_input_request',
                    'input_image_invalid',
                    'input_image_scope_mismatch',
                    'invalid_input_cursor',
                    'invalid_input_revision',
                    'invalid_input_operation',
                    'invalid_context_cursor',
                    'invalid_model_input_cursor',
                    'context_boundary_invalid',
                    'message_edit_attachment_unavailable',
                    'context_boundary_unpaired',
                    'invalid_fork',
                    'invalid_compression_request',
                    'invalid_session_revision',
                    'invalid_session_title',
                    'export_invalid_page',
                    'invalid_page_bounds',
                  ].includes(code)
                ? 400
                : code === 'context_item_too_large' ||
                    code === 'fork_history_too_large' ||
                    code === 'export_record_too_large' ||
                    code === 'session_log_page_too_large' ||
                    code === 'trajectory_page_too_large' ||
                    code === 'trajectory_event_too_large'
                  ? 413
                  : code === 'cursor_expired' ||
                      code === 'history_unavailable' ||
                      code === 'trajectory_evidence_read_closed'
                    ? 410
                    : code.endsWith('_not_found') ||
                        code === 'trajectory_evidence_unavailable' ||
                        code === 'trajectory_evidence_read_missing' ||
                        code === 'definition_missing' ||
                        code === 'workspace_missing'
                      ? 404
                      : [
                            'cursor_ahead',
                            'conversation_window_changed',
                            'directory_changed',
                            'directory_identity_conflict',
                            'configuration_conflict',
                            'configuration_read_set_conflict',
                            'web_search_binding_changed',
                            'host_mutation_conflict',
                            'host_control_conflict',
                            'permission_control_changed',
                            'execution_root_changed',
                            'workspace_identity_changed',
                            'workspace_scope_changed',
                            'host_mutation_terminal_conflict',
                            'configuration_busy',
                            'mutation_incomplete',
                            'store_mismatch',
                            'store_identity_mismatch',
                            'command_conflict',
                            'startup_worktree_changed',
                            'startup_worktree_intent_conflict',
                            'output_retry_unavailable',
                            'output_collector_unsettled',
                            'output_collection_inherited',
                            'output_allocation_conflict',
                            'output_collector_conflict',
                            'output_set_conflict',
                            'output_file_conflict',
                            'input_preparation_changed',
                            'input_preparation_conflict',
                            'input_file_content_mismatch',
                            'session_revision_changed',
                            'session_deleted',
                            'session_busy',
                            'owner_busy',
                            'owner_changed',
                            'run_resume_busy',
                            'run_not_active',
                            'run_resume_checkpoint_unavailable',
                            'resume_checkpoint_unavailable',
                            'run_resume_checkpoint_changed',
                            'run_resume_cancelled',
                            'run_configuration_changed',
                            'run_configuration_mismatch',
                            'run_initialization_incomplete',
                            'run_initialization_state_changed',
                            'run_recovery_binding_unavailable',
                            'cancelled_before_dispatch',
                            'job_reconciliation_busy',
                            'job_reconciliation_unavailable',
                            'result_revision_conflict',
                            'recovery_required',
                            'compression_execution_outcome_unknown',
                            'recovery_manifest_changed',
                            'recovery_lease_changed',
                            'report_recovery_busy',
                            'report_configuration_mismatch',
                            'recovery_configuration_changed',
                            'report_recovery_unavailable',
                            'report_unverifiable',
                            'context_refresh_required',
                            'extension_record_format_unavailable',
                            'operation_definition_unavailable',
                            'interaction_answer_conflict',
                            'interaction_revision_conflict',
                            'interaction_not_active',
                            'interaction_binding_changed',
                            'input_queue_changed',
                            'input_queue_steer_compression_active',
                            'input_queue_members_changed',
                            'input_already_consumed',
                            'input_not_editable',
                            'input_pending',
                            'input_not_ready',
                            'input_target_stopped',
                            'input_target_changed',
                            'context_selection_changed',
                            'context_execution_unsettled',
                            'context_selection_too_complex',
                            'context_source_unverifiable',
                            'context_receipt_invalid',
                            'compression_conflict',
                            'compression_changed',
                            'compression_reset_unsafe',
                            'result_revision_conflict',
                            'input_busy',
                            'context_rewound',
                            'result_not_pending',
                            'result_delivery_cancelled',
                            'export_changed',
                          ].includes(code)
                        ? 409
                        : 503;
    return context.json(
      schemas.Problem.parse({
        code,
        message: code,
        scope: 'request',
        requestId: crypto.randomUUID(),
        retryable: error instanceof AgentError && error.retryable,
      }),
      status,
    );
  });
  registerTraceExtensionRoutes(app, {
    host: options.traceHost,
    readBody: (request, schema, maximum) =>
      readBody(request, schema, maximum, { requireStoreId: false, readers: bodyReaders }),
    fail(code, status): never {
      throw new HttpFailure(code, status);
    },
  });
  app.get('/v1/sessions/:id/export/manifest', async (context) => {
    const { storeId } = sessionExportQuery(
      context.req.queries(),
      apiSchemas.BeginSessionExportQuery,
    );
    return context.json(
      apiSchemas.SessionExportManifest.parse(
        await runtime.beginSessionExport({
          expectedStoreId: storeId,
          sessionId: context.req.param('id'),
          subjectId,
        }),
      ),
    );
  });
  app.get('/v1/sessions/:id/export/records', async (context) => {
    const { storeId, ...input } = sessionExportQuery(
      context.req.queries(),
      apiSchemas.SessionExportPageQuery,
    );
    return context.json(
      apiSchemas.SessionExportPage.parse(
        await runtime.readSessionExportPage({
          ...input,
          expectedStoreId: storeId,
          sessionId: context.req.param('id'),
          subjectId,
        }),
      ),
    );
  });
  app.get('/v1/sessions/:id/export/text', async (context) => {
    const { storeId, ...input } = sessionExportQuery(
      context.req.queries(),
      apiSchemas.SessionExportTextQuery,
    );
    return context.json(
      apiSchemas.SessionExportTextPage.parse(
        await runtime.readSessionExportText({
          ...input,
          expectedStoreId: storeId,
          sessionId: context.req.param('id'),
          subjectId,
        }),
      ),
    );
  });
  app.get('/v1/sessions/:id/export/verify', async (context) => {
    const { storeId, ...input } = sessionExportQuery(
      context.req.queries(),
      apiSchemas.VerifySessionExportQuery,
    );
    return context.json(
      apiSchemas.SessionExportCompletion.parse(
        await runtime.verifySessionExport({
          ...input,
          expectedStoreId: storeId,
          sessionId: context.req.param('id'),
          subjectId,
        }),
      ),
    );
  });
  const management = () => {
    if (!options.configurationManagement) throw new HttpFailure('configuration_unavailable', 503);
    return options.configurationManagement;
  };
  const permissionManagement = () => {
    if (!options.permissionManagement)
      throw new HttpFailure('permission_controls_unavailable', 503);
    return options.permissionManagement;
  };
  const permissionQuery = (queries: Record<string, string[]>) => {
    const parsed = schemas.PermissionControlQuery.safeParse(
      Object.fromEntries(
        Object.entries(queries).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!parsed.success) throw new HttpFailure('invalid_request', 400);
    return parsed.data.storeId;
  };
  const permissionScopeId = (value: string) => {
    if (!schemas.Session.shape.id.safeParse(value).success)
      throw new HttpFailure('invalid_request', 400);
    return value;
  };
  app.get('/v1/sessions/:id/permission-mode', async (context) =>
    context.json(
      schemas.PermissionModeState.parse(
        await permissionManagement().readMode({
          expectedStoreId: permissionQuery(context.req.queries()),
          subjectId,
          sessionId: permissionScopeId(context.req.param('id')),
        }),
      ),
    ),
  );
  app.post('/v1/sessions/:id/permission-mode', async (context) => {
    const input = await readBusinessBody(context.req.raw, schemas.SetPermissionModeRequest, 4096);
    return context.json(
      schemas.PermissionMutation.parse(
        await permissionManagement().setMode({
          ...input,
          subjectId,
          sessionId: permissionScopeId(context.req.param('id')),
        }),
      ),
    );
  });
  app.get('/v1/sessions/:id/permission-grants', async (context) => {
    const raw = context.req.queries();
    const parsed = schemas.PermissionGrantQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [
          key,
          values.length !== 1 ? values : key === 'limit' ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!parsed.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...page } = parsed.data;
    return context.json(
      schemas.PermissionGrantPage.parse(
        await permissionManagement().readGrants({
          expectedStoreId: storeId,
          subjectId,
          sessionId: permissionScopeId(context.req.param('id')),
          ...page,
        }),
      ),
    );
  });
  app.post('/v1/sessions/:id/permission-grants', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.ClearPermissionGrantsRequest,
      4096,
    );
    return context.json(
      schemas.PermissionMutation.parse(
        await permissionManagement().clearGrants({
          ...input,
          subjectId,
          sessionId: permissionScopeId(context.req.param('id')),
        }),
      ),
    );
  });
  app.get('/v1/workspaces/:id/trust', async (context) =>
    context.json(
      schemas.WorkspaceTrustState.parse(
        await permissionManagement().readTrust({
          expectedStoreId: permissionQuery(context.req.queries()),
          subjectId,
          workspaceId: permissionScopeId(context.req.param('id')),
        }),
      ),
    ),
  );
  app.post('/v1/workspaces/:id/trust', async (context) => {
    const input = await readBusinessBody(context.req.raw, schemas.SetWorkspaceTrustRequest, 4096);
    return context.json(
      schemas.PermissionMutation.parse(
        await permissionManagement().setTrust({
          ...input,
          subjectId,
          workspaceId: permissionScopeId(context.req.param('id')),
        }),
      ),
    );
  });
  app.get('/v1/permissions/mutations/:id', async (context) => {
    const result = await permissionManagement().getMutation({
      expectedStoreId: permissionQuery(context.req.queries()),
      subjectId,
      commandId: permissionScopeId(context.req.param('id')),
    });
    if (!result) throw new HttpFailure('permission_mutation_not_found', 404);
    return context.json(schemas.PermissionMutation.parse(result));
  });
  const location = (scope: string, workspaceId?: string) => {
    if (scope !== 'user' && scope !== 'workspace')
      throw new HttpFailure('invalid_configuration_scope', 400);
    return { scope, ...(workspaceId === undefined ? {} : { workspaceId }) } as const;
  };
  app.get('/v1/sessions/:id/logs', async (context) => {
    if (!sessionLogs) throw new HttpFailure('capability_unavailable', 503);
    const query = SessionLogQuerySchema.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length !== 1 ? values : key === 'limit' ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...pagination } = query.data;
    const signal = context.req.raw.signal;
    signal.throwIfAborted();
    const page = await sessionLogs(
      {
        expectedStoreId: storeId,
        sessionId: context.req.param('id'),
        subjectId,
        ...pagination,
      },
      { signal },
    );
    signal.throwIfAborted();
    const result = SessionLogPageSchema.parse(page);
    if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 512 * 1024)
      throw new HttpFailure('session_log_page_too_large', 413);
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    return context.json(result);
  });
  app.post('/v1/sessions/:id/trajectory/open', async (context) => {
    if (!trajectory) throw new HttpFailure('capability_unavailable', 503);
    const input = await readBody(context.req.raw, apiSchemas.TrajectoryScope, 8192, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    if (input.sessionId !== context.req.param('id')) throw new HttpFailure('invalid_request', 400);
    const signal = context.req.raw.signal;
    const snapshot = await trajectory.open({ ...input, subjectId }, { signal });
    signal.throwIfAborted();
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    return context.json(apiSchemas.TrajectorySnapshot.parse(snapshot));
  });
  app.post('/v1/sessions/:id/trajectory/events', async (context) => {
    if (!trajectory) throw new HttpFailure('capability_unavailable', 503);
    const input = await readBody(context.req.raw, apiSchemas.TrajectoryReadRequest, 8192, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    if (input.sessionId !== context.req.param('id')) throw new HttpFailure('invalid_request', 400);
    const signal = context.req.raw.signal;
    const page = await trajectory.readEvents({ ...input, subjectId }, { signal });
    signal.throwIfAborted();
    const result = apiSchemas.TrajectoryPage.parse(page);
    if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 512 * 1024)
      throw new HttpFailure('trajectory_page_too_large', 413);
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    return context.json(result);
  });
  app.post('/v1/sessions/:id/trajectory/evidence/open', async (context) => {
    if (!trajectory?.evidence) throw new HttpFailure('capability_unavailable', 503);
    const input = await readBody(context.req.raw, apiSchemas.TrajectoryEvidenceOpen, 8192, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    if (input.sessionId !== context.req.param('id')) throw new HttpFailure('invalid_request', 400);
    const value = await trajectory.evidence.open({ ...input, subjectId }, context.req.raw.signal);
    context.header('cache-control', 'no-store');
    return context.json(apiSchemas.TrajectoryEvidenceDescriptor.parse(value));
  });
  app.post('/v1/sessions/:id/trajectory/evidence/read', async (context) => {
    if (!trajectory?.evidence) throw new HttpFailure('capability_unavailable', 503);
    const input = await readBody(context.req.raw, apiSchemas.TrajectoryEvidenceReadRequest, 8192, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    if (input.sessionId !== context.req.param('id')) throw new HttpFailure('invalid_request', 400);
    const value = await trajectory.evidence.read(input, subjectId, context.req.raw.signal);
    context.header('cache-control', 'no-store');
    return context.json(apiSchemas.TrajectoryEvidenceChunk.parse(value));
  });
  app.post('/v1/sessions/:id/trajectory/evidence/close', async (context) => {
    if (!trajectory?.evidence) throw new HttpFailure('capability_unavailable', 503);
    const input = await readBody(context.req.raw, apiSchemas.TrajectoryEvidenceCloseRequest, 8192, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    if (input.sessionId !== context.req.param('id')) throw new HttpFailure('invalid_request', 400);
    trajectory.evidence.close(input.readId, subjectId, input.storeId, input.sessionId);
    context.header('cache-control', 'no-store');
    return context.json({ closed: true as const });
  });
  app.get('/v1/sessions/:id/model-inputs', async (context) => {
    const raw = context.req.queries();
    const query = schemas.ModelInputQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [
          key,
          values.length !== 1 ? values : key === 'limit' ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...pagination } = query.data;
    const page = await runtime.listModelInputs({
      expectedStoreId: storeId,
      sessionId: context.req.param('id'),
      subjectId,
      ...pagination,
    });
    return context.json(schemas.ModelInputPage.parse(page));
  });
  app.get('/v1/sessions/:id/executions/:executionId/model-input', async (context) => {
    const raw = context.req.queries();
    const query = schemas.ModelInputQuery.pick({ storeId: true }).safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const snapshot = await runtime.readModelInput({
      expectedStoreId: query.data.storeId,
      sessionId: context.req.param('id'),
      executionId: context.req.param('executionId'),
      subjectId,
      signal: context.req.raw.signal,
    });
    return modelInputResponse(snapshot, context.req.raw.signal);
  });

  app.get('/v1/sessions/:id/executions/:executionId/web-search-evidence', async (context) => {
    if (!capabilities.includes('web_search_evidence'))
      throw new HttpFailure('capability_unavailable', 503);
    const { storeId } = sessionExportQuery(context.req.queries(), schemas.HostMutationQuery);
    const sessionId = context.req.param('id');
    const executionId = context.req.param('executionId');
    if (
      ![sessionId, executionId].every((value) => schemas.Session.shape.id.safeParse(value).success)
    )
      throw new HttpFailure('invalid_scope', 400);
    try {
      const value = await runtime.readWebSearchEvidence({
        expectedStoreId: storeId,
        sessionId,
        executionId,
        subjectId,
        signal: context.req.raw.signal,
      });
      if (
        value.storeId !== storeId ||
        value.sessionId !== sessionId ||
        value.executionId !== executionId
      )
        throw new HttpFailure('web_search_evidence_unavailable', 404);
      return context.json(apiSchemas.WebSearchEvidence.parse(value));
    } catch (error) {
      if (error instanceof AgentError && error.code === 'web_search_evidence_unavailable')
        throw new HttpFailure(error.code, 404);
      throw error;
    }
  });
  app.get('/v1/sessions/:id/executions/:executionId/model-output', async (context) => {
    const query = schemas.ModelOutputQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const snapshot = await runtime.readModelOutput({
      expectedStoreId: query.data.storeId,
      sessionId: context.req.param('id'),
      executionId: context.req.param('executionId'),
      subjectId,
      signal: context.req.raw.signal,
    });
    return modelOutputResponse(snapshot, context.req.raw.signal);
  });
  app.get('/v1/sessions/:id/interactions', async (context) => {
    const raw = context.req.queries();
    if (Object.values(raw).some((values) => values.length !== 1))
      throw new HttpFailure('invalid_request', 400);
    const query = schemas.InteractionListQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [
          key,
          key === 'limit' ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...pagination } = query.data;
    const page = await runtime.listInteractions({
      expectedStoreId: storeId,
      sessionId: context.req.param('id'),
      ...pagination,
    });
    return context.json(schemas.InteractionPage.parse(page));
  });
  app.get('/v1/sessions/:id/interactions/:interactionId', async (context) => {
    const raw = context.req.queries();
    const query = schemas.InteractionListQuery.pick({ storeId: true, origin: true }).safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const result = await runtime.getInteraction({
      expectedStoreId: query.data.storeId,
      sessionId: context.req.param('id'),
      interactionId: context.req.param('interactionId'),
      origin: query.data.origin,
    });
    if (!result) throw new HttpFailure('interaction_not_found', 404);
    return context.json(schemas.Interaction.parse(result));
  });
  app.post('/v1/sessions/:id/interactions/:interactionId/answer', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.AnswerInteractionRequest,
      Math.min(options.maxBodyBytes ?? 1024 * 1024, 65536),
    );
    const receipt = await runtime.answerInteraction({
      ...input,
      presentationSessionId: context.req.param('id'),
      interactionId: context.req.param('interactionId'),
      subjectId,
    });
    return context.json(schemas.Command.parse(receipt), 202);
  });
  app.get('/v1/output-library', async (context) => {
    if (!capabilities.includes('output_library'))
      throw new HttpFailure('output_library_unavailable', 404);
    const query = schemas.OutputLibraryQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, search, category, before: cursor } = query.data;
    const before = cursor === undefined ? undefined : parseOutputLibraryCursor(cursor);
    if (cursor !== undefined && !before) throw new HttpFailure('invalid_request', 400);
    const page = await runtime.listOutputLibrary({
      expectedStoreId: storeId,
      subjectId,
      search,
      category,
      before,
    });
    return context.json(schemas.OutputLibraryPage.parse(page));
  });
  app.post('/v1/output-library/remove', async (context) => {
    if (!capabilities.includes('output_library_removal'))
      throw new HttpFailure('output_library_unavailable', 404);
    const { target, expectedStoreId } = await readBusinessBody(
      context.req.raw,
      schemas.OutputFileResolveRequest,
      4096,
    );
    if (expectedStoreId !== target.storeId) throw new HttpFailure('store_identity_mismatch', 409);
    const removed = await runtime.removeOutputLibraryFile({
      expectedStoreId,
      sessionId: target.sessionId,
      subjectId,
      target,
    });
    return context.json(schemas.OutputLibraryRemoval.parse({ target: removed }));
  });
  app.get('/v1/sessions/:id/output-files', async (context) => {
    const query = schemas.OutputFilesQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    return context.json(
      schemas.OutputFilesPage.parse(
        await runtime.queryOutputFiles({
          expectedStoreId: query.data.storeId,
          sessionId: context.req.param('id'),
          subjectId,
          ...(query.data.runId ? { runId: query.data.runId } : {}),
          ...(query.data.beforeKey ? { beforeKey: query.data.beforeKey } : {}),
          ...(query.data.collectionBeforeKey
            ? { collectionBeforeKey: query.data.collectionBeforeKey }
            : {}),
          ...(query.data.limit ? { limit: Number(query.data.limit) } : {}),
          ...(query.data.includePathKey === 'true' ? { includePathKey: true } : {}),
          ...(query.data.includeContentHash === 'true' ? { includeContentHash: true } : {}),
        }),
      ),
    );
  });
  app.post('/v1/sessions/:id/preview/pdf-snapshot', async (context) => {
    const input = await readBusinessBody(context.req.raw, PdfSnapshotRequest, 90 * 1024 * 1024);
    if (input.sessionId !== context.req.param('id'))
      throw new HttpFailure('output_file_scope_denied', 403);
    if (!options.outputPreviews) throw new HttpFailure('output_preview_unavailable', 503);
    const controller = new AbortController();
    subscribers.add(controller);
    const signal = AbortSignal.any([
      controller.signal,
      context.req.raw.signal,
      AbortSignal.timeout(60000),
    ]);
    try {
      return context.json(
        schemas.OutputPdfPage.parse(await options.outputPreviews.renderPdfSnapshot(input, signal)),
      );
    } finally {
      subscribers.delete(controller);
    }
  });
  app.post('/v1/sessions/:id/output-files/pdf-page', async (context) => {
    const input = await readBusinessBody(context.req.raw, schemas.OutputPdfPageRequest, 4096);
    if (
      input.target.sessionId !== context.req.param('id') ||
      input.expectedStoreId !== input.target.storeId
    )
      throw new HttpFailure('output_file_scope_denied', 403);
    if (!options.outputPreviews) throw new HttpFailure('output_preview_unavailable', 503);
    const controller = new AbortController();
    subscribers.add(controller);
    const signal = AbortSignal.any([
      controller.signal,
      context.req.raw.signal,
      AbortSignal.timeout(60000),
    ]);
    try {
      return context.json(
        schemas.OutputPdfPage.parse(
          await options.outputPreviews.renderPdfPage(input.target, input.page, signal),
        ),
      );
    } finally {
      subscribers.delete(controller);
    }
  });
  app.post('/v1/sessions/:id/output-files/resolve', async (context) => {
    const { target, expectedStoreId } = await readBusinessBody(
      context.req.raw,
      schemas.OutputFileResolveRequest,
      4096,
    );
    if (expectedStoreId !== target.storeId) throw new HttpFailure('store_identity_mismatch', 409);
    if (target.sessionId !== context.req.param('id'))
      throw new HttpFailure('output_file_scope_denied', 403);
    const record = await runtime.resolveOutputFile({
      expectedStoreId: target.storeId,
      sessionId: target.sessionId,
      subjectId,
      target,
    });
    return context.json(
      schemas.OutputFileResolution.parse({
        summary: {
          ...target,
          ownerRunId: record.sourceRunId,
          name: record.name,
          mediaType: record.mediaType,
          size: record.size,
          publishedAt: record.publishedAt,
        },
        reference: record.reference,
      }),
    );
  });
  app.post('/v1/sessions/:id/output-files/retry', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.OutputCollectionRetryRequest,
      4096,
    );
    const collection = await runtime.retryOutputCollection({
      ...input,
      sessionId: context.req.param('id'),
      subjectId,
    });
    return context.json(
      schemas.OutputFilesPage.parse(
        await runtime.queryOutputFiles({
          expectedStoreId: input.expectedStoreId,
          sessionId: context.req.param('id'),
          subjectId,
          runId: collection.source.runId,
        }),
      ),
    );
  });
  app.post('/v1/sessions/:id/input-files/from-output', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.PrepareInputFromOutputRequest,
      8192,
    );
    if (input.targetSessionId !== context.req.param('id'))
      throw new HttpFailure('input_file_scope_denied', 403);
    return context.json(
      schemas.InputFileReference.parse(
        await runtime.prepareInputFromOutput({
          ...input,
          subjectId,
          signal: context.req.raw.signal,
        }),
      ),
    );
  });
  app.post('/v1/sessions/:id/input-files/prepare-working', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.PrepareWorkingInputsRequest,
      256 * 1024,
    );
    if (input.targetSessionId !== context.req.param('id'))
      throw new HttpFailure('input_file_scope_denied', 403);
    return context.json(
      schemas.WorkingInputsResponse.parse(
        await runtime.prepareWorkingInputs({ ...input, subjectId, signal: context.req.raw.signal }),
      ),
    );
  });
  app.post('/v1/sessions/:id/input-files', async (context) => {
    const query = schemas.InputFileUploadQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (
      !query.success ||
      context.req.header('content-type') !== 'application/octet-stream' ||
      !context.req.raw.body
    )
      throw new HttpFailure('invalid_request', 400);
    const input = query.data;
    const reader = context.req.raw.body.getReader();
    bodyReaders.add(reader);
    async function* chunks() {
      for (;;) {
        if (closing) throw new HttpFailure('service_draining', 503);
        const next = await reader.read();
        // Service cancellation can resolve a pending read as done. It is not the
        // request's EOF, even when the received bytes match the declared digest.
        if (closing) throw new HttpFailure('service_draining', 503);
        if (next.done) return;
        yield next.value;
      }
    }
    try {
      const file = await runtime.uploadInputFile({
        ...input,
        sessionId: context.req.param('id'),
        subjectId,
        content: chunks(),
        expectedContent: { size: input.size, hash: input.hash },
        signal: context.req.raw.signal,
      });
      return context.json(schemas.InputFileReference.parse(file), 201);
    } finally {
      bodyReaders.delete(reader);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  });
  app.get('/v1/sessions/:id/input-files/:importId', async (context) => {
    const query = schemas.HostMutationQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const file = await runtime.getInputFileImport({
      expectedStoreId: query.data.storeId,
      sessionId: context.req.param('id'),
      subjectId,
      id: context.req.param('importId'),
    });
    if (!file) throw new HttpFailure('input_file_not_found', 404);
    return context.json(schemas.InputFileImport.parse(file));
  });
  app.post('/v1/sessions/:id/input-files/:importId/release', async (context) => {
    const input = await readBusinessBody(context.req.raw, schemas.InputFileReleaseRequest, 1024);
    return context.json(
      schemas.InputFileImport.parse(
        await runtime.releaseInputFileImport({
          ...input,
          sessionId: context.req.param('id'),
          subjectId,
          id: context.req.param('importId'),
        }),
      ),
    );
  });
  app.post('/v1/sessions/:id/input-images', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.InputImageUploadRequest,
      Math.min(options.maxBodyBytes ?? 24 * 1024 * 1024, 24 * 1024 * 1024),
    );
    const image = await runtime.uploadInputImage({
      ...input,
      sessionId: context.req.param('id'),
      subjectId,
    });
    return context.json(schemas.InputImage.parse(image), 201);
  });
  app.get('/v1/sessions/:id/artifacts/:refId', async (context) => {
    const query = context.req.queries();
    if (
      Object.keys(query).some((key) => !['storeId', 'scopeKind', 'scopeId'].includes(key)) ||
      Object.values(query).some((values) => values.length !== 1)
    )
      throw new HttpFailure('artifact_scope_invalid', 400);
    const input = schemas.ArtifactRef.shape.scope
      .unwrap()
      .safeParse({ kind: context.req.query('scopeKind'), id: context.req.query('scopeId') });
    const expectedStoreId = context.req.query('storeId');
    if (!input.success || !expectedStoreId) throw new HttpFailure('artifact_scope_invalid', 400);
    const controller = new AbortController();
    const abort = () => controller.abort(context.req.raw.signal.reason);
    context.req.raw.signal.addEventListener('abort', abort, { once: true });
    if (context.req.raw.signal.aborted) abort();
    const request = {
      expectedStoreId,
      sessionId: context.req.param('id'),
      refId: context.req.param('refId'),
      subjectId,
      scope: input.data,
      signal: controller.signal,
    };
    let artifact: Awaited<ReturnType<typeof runtime.readArtifactStream>>;
    try {
      artifact = runtime.supportsArtifactStreams
        ? await runtime.readArtifactStream(request)
        : await runtime.readArtifact(request).then(({ reference, content }) => ({
            reference,
            content: {
              async *[Symbol.asyncIterator]() {
                yield content;
              },
            },
          }));
    } catch (error) {
      context.req.raw.signal.removeEventListener('abort', abort);
      throw error;
    }
    const { reference } = artifact;
    subscribers.add(controller);
    let finish!: () => void;
    const completed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    streaming.add(completed);
    const body = createArtifactStream({
      content: artifact.content,
      controller,
      settled(error, cleanupUnknown) {
        if (cleanupUnknown && error !== undefined) artifactCleanupErrors.add(error);
        subscribers.delete(controller);
        streaming.delete(completed);
        context.req.raw.signal.removeEventListener('abort', abort);
        finish();
      },
    });
    return new Response(body, {
      headers: {
        'content-type': reference.mediaType,
        'content-length': reference.size,
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${reference.id}"`,
        'x-artifact-id': reference.id,
        'x-artifact-store-id': reference.storeId,
        'x-artifact-hash': reference.hash,
        'x-artifact-size': reference.size,
        'x-content-type-options': 'nosniff',
      },
    });
  });

  app.get('/v1/config/user/web-search', async (context) => {
    if (!webSearchManagement) throw new HttpFailure('capability_unavailable', 503);
    const { storeId } = sessionExportQuery(context.req.queries(), schemas.HostMutationQuery);
    if ((await runtime.getMetadata()).storeId !== storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    const view = await webSearchManagement.read({ expectedStoreId: storeId });
    if (view.storeId !== storeId) throw new HttpFailure('store_identity_mismatch', 409);
    return context.json(apiSchemas.WebSearchSettingsView.parse(view));
  });
  app.put('/v1/config/user/web-search', async (context) => {
    if (!webSearchManagement) throw new HttpFailure('capability_unavailable', 503);
    if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
    const input = await readBusinessBody(
      context.req.raw,
      apiSchemas.WebSearchSettingsRequest,
      options.maxBodyBytes ?? 1048576,
    );
    if ((await runtime.getMetadata()).storeId !== input.expectedStoreId)
      throw new HttpFailure('store_identity_mismatch', 409);
    return context.json(
      schemas.HostMutation.parse(await webSearchManagement.update({ ...input, subjectId })),
    );
  });
  app.post('/v1/config/user/web-search/test', async (context) => {
    if (!options.webSearchTest || !capabilities.includes('web_search_test'))
      throw new HttpFailure('capability_unavailable', 503);
    if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
    const input = await readBusinessBody(context.req.raw, apiSchemas.WebSearchTestRequest, 4096);
    if ((await runtime.getMetadata()).storeId !== input.expectedStoreId)
      throw new HttpFailure('store_identity_mismatch', 409);
    if (input.expectedReadSet.workspaceEtag !== null) throw new HttpFailure('invalid_request', 400);
    const command = await options.webSearchTest.run({
      ...input,
      subjectId,
      signal: context.req.raw.signal,
    });
    const request = command.request;
    if (
      !request ||
      typeof request !== 'object' ||
      Array.isArray(request) ||
      request.extensionId !== webSearchTestExtensionId ||
      request.actionId !== webSearchTestActionId ||
      command.kind !== 'extension.invoke' ||
      command.originStoreId !== input.expectedStoreId ||
      command.sessionId !== input.sessionId ||
      command.id !== input.commandId ||
      command.subjectId !== subjectId
    )
      throw new HttpFailure('command_conflict', 409);
    return context.json(publicCommand(command));
  });
  app.get('/v1/config/user/providers', async (context) => {
    const raw = context.req.queries();
    const query = schemas.HostMutationQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    return context.json(
      schemas.ProviderSettingsView.parse(
        await management().readProviders({ expectedStoreId: query.data.storeId }),
      ),
    );
  });
  app.post('/v1/config/user/providers/discover', async (context) => {
    context.header('cache-control', 'no-store');
    const input = await readBusinessBody(
      context.req.raw,
      schemas.ProviderDiscoveryRequest,
      options.maxBodyBytes ?? 1048576,
    );
    try {
      return context.json(
        schemas.ProviderDiscoveryView.parse(
          await management().discoverProviders({ ...input, signal: context.req.raw.signal }),
        ),
      );
    } catch (error) {
      if (error instanceof AgentError && error.code.startsWith('provider_discovery_'))
        throw new HttpFailure(error.code, 400);
      throw error;
    }
  });
  app.post('/v1/config/user/providers', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.ProviderSettingsRequest,
      options.maxBodyBytes ?? 1048576,
    );
    return context.json(
      schemas.HostMutation.parse(await management().updateProviders({ ...input, subjectId })),
    );
  });
  app.get('/v1/config/:scope/models', async (context) => {
    const raw = context.req.queries();
    const query = schemas.ModelSettingsReadQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
      ),
    );
    if (!query.success || !query.data.storeId) throw new HttpFailure('invalid_request', 400);
    return context.json(
      schemas.ModelSettingsView.parse(
        await management().readModels({
          ...location(context.req.param('scope'), query.data.workspaceId),
          expectedStoreId: query.data.storeId,
          includeModelBinding: query.data.includeModelBinding === 'true',
        }),
      ),
    );
  });
  app.post('/v1/config/:scope/models', async (context) => {
    const input = await readBusinessBody(context.req.raw, schemas.ModelSettingsRequest, 4096);
    return context.json(
      schemas.HostMutation.parse(
        await management().updateModels({
          ...input,
          ...location(context.req.param('scope'), input.workspaceId),
          subjectId,
        }),
      ),
    );
  });
  app.get('/v1/config/:scope', async (context) => {
    const raw = context.req.queries();
    const query = schemas.ConfigurationReadQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    return context.json(
      schemas.ConfigurationView.parse(
        await management().read({
          ...location(context.req.param('scope'), query.data.workspaceId),
          expectedStoreId: query.data.storeId,
        }),
      ),
    );
  });
  app.patch('/v1/config/:scope', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.ConfigurationPatchRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    const result = await management().patch({
      ...input,
      ...location(context.req.param('scope'), input.workspaceId),
      subjectId,
    });
    return context.json(schemas.HostMutation.parse(result));
  });
  app.post('/v1/config/:scope/repair', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.ConfigurationRepairRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    return context.json(
      schemas.HostMutation.parse(
        await management().repair({
          ...input,
          ...location(context.req.param('scope'), input.workspaceId),
          subjectId,
        }),
      ),
    );
  });
  app.post('/v1/credentials', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.CredentialPutRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    return context.json(
      schemas.HostMutation.parse(await management().putCredential({ ...input, subjectId })),
    );
  });
  app.post('/v1/credentials/:opaqueRef/revoke', async (context) => {
    const input = await readBusinessBody(
      context.req.raw,
      schemas.CredentialRevokeRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    const ref = context.req.param('opaqueRef');
    if (!/^credential:[0-9a-f-]{36}$/.test(ref)) throw new HttpFailure('invalid_request', 400);
    return context.json(
      schemas.HostMutation.parse(
        await management().revokeCredential({ ...input, opaqueRef: ref, subjectId }),
      ),
    );
  });
  app.get('/v1/host-mutations/:id', async (context) => {
    const raw = context.req.queries();
    const query = schemas.HostMutationQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const result = await management().getMutation({
      expectedStoreId: query.data.storeId,
      commandId: permissionScopeId(context.req.param('id')),
      subjectId,
    });
    if (!result) throw new HttpFailure('host_mutation_not_found', 404);
    return context.json(schemas.HostMutation.parse(result));
  });
  app.notFound((context) =>
    context.json(
      {
        code: 'not_found',
        message: 'not_found',
        scope: 'request',
        requestId: crypto.randomUUID(),
        retryable: false,
      },
      404,
    ),
  );
  const lifecycleView = async () => {
    const observed = await serverInfo();
    return schemas.ServiceLifecycle.parse({
      lifecycleVersion: 1,
      profile: options.profile,
      instanceId,
      buildId: options.buildId,
      apiMajor: 1,
      capabilities,
      dataAvailability: observed.dataAvailability,
      ...lifecycle.state(),
    });
  };
  const beginShutdown = (
    mode: 'if_idle' | 'cancel',
    desktopParentLost = false,
    desktopQuit = false,
  ) =>
    lifecycle.begin(
      mode,
      () => {
        closing = true;
        trajectory?.evidence?.dispose();
        void closeTrace().catch(() => {});
        for (const subscriber of subscribers) subscriber.abort();
        for (const reader of bodyReaders) void reader.cancel().catch(() => {});
      },
      async () => {
        await Promise.allSettled(streaming);
        if (artifactCleanupErrors.size)
          throw new AggregateError(
            [...artifactCleanupErrors],
            'artifact_stream_cleanup_unconfirmed',
          );
        for (const reader of bodyReaders) void reader.cancel().catch(() => {});
        await options.afterResourceClose?.();
        // Business resources have drained; unread transport output must not retain the process.
        await server.stop(true);
      },
      {
        desktopParentLost,
        ...((desktopQuit || desktopParentLost) && options.desktopPaired && runtime
          ? {
              workspaceUnavailable: async (session) => {
                const workspace = await runtime.getWorkspace(session.workspaceId);
                return (
                  !!workspace && executionRootUnavailable(runtime, session.id, workspace.rootUri)
                );
              },
            }
          : {}),
      },
    );
  app.get('/v1/lifecycle', async (context) => context.json(await lifecycleView()));
  app.post('/v1/lifecycle/shutdown', async (context) => {
    const input = await readBody(context.req.raw, schemas.ShutdownServiceRequest, 16384, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    if (
      input.expectedInstanceId !== instanceId ||
      Object.keys(options.profile).some(
        (key) =>
          input.expectedProfile[key as keyof typeof input.expectedProfile] !==
          options.profile[key as keyof typeof options.profile],
      )
    )
      throw new HttpFailure('lifecycle_identity_mismatch', 409);
    const result = beginShutdown(input.mode, false, input.mode === 'cancel');
    if (!result.accepted) throw new HttpFailure('lifecycle_busy', 409);
    return context.json(
      schemas.ShutdownServiceResponse.parse({
        lifecycleVersion: 1,
        accepted: true,
        lifecycle: await lifecycleView(),
      }),
      202,
    );
  });
  app.get('/health/live', (context) => context.json({ status: closing ? 'draining' : 'live' }));
  app.get('/v1/server', async (context) => context.json(await serverInfo()));
  if (options.desktopWorktreeSettings) {
    const settings = options.desktopWorktreeSettings;
    app.on(['GET', 'PUT'], desktopWorktreeSettingsPath, async (context) => {
      context.header('cache-control', 'no-store');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      const query = new URL(context.req.url).searchParams;
      if (context.req.method === 'GET') {
        const storeId = desktopWorktreeSettingsSchema.shape.storeId.safeParse(query.get('storeId'));
        if (!storeId.success || query.size !== 1) throw new HttpFailure('invalid_request', 400);
        return context.json(await settings.read(storeId.data));
      }
      if (query.size) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, desktopWorktreeSaveSchema, 32768);
      try {
        return context.json(await settings.save(input.expectedStoreId, input.directory));
      } catch (error) {
        if (error instanceof AgentError && error.code === 'desktop_worktree_directory_invalid')
          throw new HttpFailure(error.code, 400);
        throw error;
      }
    });
  }
  if (options.desktopShell) {
    const settings = options.desktopShell;
    app.on(['GET', 'PUT'], desktopShellSettingsPath, async (context) => {
      context.header('cache-control', 'no-store');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      const query = new URL(context.req.url).searchParams;
      if (context.req.method === 'GET') {
        const storeId = desktopShellSettingsSchema.shape.storeId.safeParse(query.get('storeId'));
        if (!storeId.success || query.size !== 1) throw new HttpFailure('invalid_request', 400);
        return context.json(await settings.read(storeId.data));
      }
      if (query.size) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, desktopShellSaveSchema, 1024);
      return context.json(await settings.save(input.expectedStoreId, input.preference));
    });
  }
  if (options.marketplacePublication) {
    const publishMarketplace = options.marketplacePublication;
    app.post(marketplacePublicationPath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(
        context.req.raw,
        marketplacePublicationRequestSchema,
        4096,
      );
      try {
        await publishMarketplace(input, context.req.raw.signal);
        return context.body(null, 204);
      } catch (error) {
        if (!(error instanceof Error)) throw new HttpFailure('plugin_update_unavailable', 503);
        let code = 'code' in error && typeof error.code === 'string' ? error.code : error.message;
        if (code === 'store_publication_active_work') code = 'plugin_update_active_work';
        if (code === 'store_publication_busy') code = 'plugin_update_busy';
        if (code === 'store_publication_outcome_unknown') code = 'plugin_update_outcome_unknown';
        if (code === 'ENOSPC' || code === 'EDQUOT') code = 'plugin_disk_full';
        if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
          code = 'plugin_store_write_denied';
        if (!marketplacePublicationErrors.includes(code))
          throw new HttpFailure('plugin_update_unavailable', 503);
        throw new HttpFailure(code, 409);
      }
    });
  }
  if (options.registryPython) {
    const managePython = options.registryPython;
    app.post(registryPythonPath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, registryPythonRequestSchema, 4096);
      try {
        return context.json(
          registryPythonResponseSchema.parse(await managePython(input, context.req.raw.signal)),
        );
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'session_not_found' || code === 'workspace_missing')
          throw new HttpFailure('mcp_registry_python_scope_changed', 409);
        if (typeof code === 'string' && registryPythonErrors.includes(code))
          throw new HttpFailure(code, 409);
        throw new HttpFailure('mcp_registry_python_unavailable', 503);
      }
    });
  }
  if (options.startupWorktree) {
    const startupWorktree = options.startupWorktree;
    app.post(desktopStartupWorktreePath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(
        context.req.raw,
        startupWorktreeRequestSchema,
        options.maxBodyBytes ?? 8 * 1024 * 1024,
      );
      return context.json(startupWorktreeReceiptSchema.parse(await startupWorktree(input)));
    });
  }
  if (options.registryMcpCredential) {
    const manageCredential = options.registryMcpCredential;
    app.post(registryMcpCredentialPath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(
        context.req.raw,
        registryMcpCredentialRequestSchema,
        16 * 1024,
      );
      try {
        const result = await manageCredential(input, context.req.raw.signal);
        return context.json(registryMcpCredentialResponseSchema.parse(result));
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'session_not_found' || code === 'workspace_missing')
          throw new HttpFailure('mcp_registry_credential_scope_changed', 409);
        if (
          code === 'store_identity_mismatch' ||
          code === 'mcp_registry_credential_scope_changed' ||
          code === 'mcp_registry_credential_observation_changed' ||
          code === 'mcp_registry_credential_busy'
        )
          throw new HttpFailure(code, 409);
        if (code === 'mcp_registry_credential_outcome_unknown') throw new HttpFailure(code, 503);
        throw new HttpFailure('mcp_credential_store_unavailable', 503);
      }
    });
  }
  if (options.registryPackageConfiguration) {
    const managePackage = options.registryPackageConfiguration;
    app.post(registryPackageConfigurationPath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(
        context.req.raw,
        registryPackageConfigurationRequestSchema,
        16 * 1024,
      );
      try {
        const result = await managePackage(input, context.req.raw.signal);
        return context.json(registryPackageConfigurationResponseSchema.parse(result));
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (typeof code === 'string' && registryPackageConfigurationErrors.includes(code))
          throw new HttpFailure(code, 409);
        if (code === 'session_not_found' || code === 'workspace_missing')
          throw new HttpFailure('mcp_registry_package_config_scope_changed', 409);
        throw new HttpFailure(
          input.operation === 'status'
            ? 'mcp_registry_package_config_unavailable'
            : 'mcp_registry_package_config_outcome_unknown',
          503,
        );
      }
    });
  }
  const userMcp = () => {
    if (!options.userMcpManagement) throw new HttpFailure('user_mcp_settings_unavailable', 503);
    return options.userMcpManagement;
  };
  const userMcpIdentity = async (storeId: string) => {
    if ((await runtime.getMetadata()).storeId !== storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    return { expectedStoreId: storeId, subjectId };
  };
  const userMcpCommandId = (commandId: string) => {
    if (!schemas.Session.shape.id.safeParse(commandId).success)
      throw new HttpFailure('invalid_request', 400);
    return commandId;
  };
  const userMcpResult = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      const code = error instanceof AgentError ? error.code : '';
      if (
        [
          'mcp_tools_snapshot_stale',
          'mcp_source_conflict',
          'configuration_read_set_conflict',
          'store_mismatch',
          'host_mutation_conflict',
        ].includes(code)
      )
        throw new HttpFailure(code, 409);
      if (code === 'mcp_operation_not_found') throw new HttpFailure(code, 404);
      if (
        [
          'mcp_tools_cursor_invalid',
          'mcp_source_mutation_invalid',
          'mcp_transport_unavailable',
          'invalid_host_mutation',
        ].includes(code)
      )
        throw new HttpFailure(code, 400);
      if (code === 'mcp_settings_subject_mismatch') throw new HttpFailure(code, 403);
      if (code === 'mcp_tools_metadata_limit') throw new HttpFailure(code, 413);
      throw error;
    }
  };
  app.get('/v1/config/user/mcp', async (context) => {
    context.header('cache-control', 'no-store');
    const query = sessionExportQuery(context.req.queries(), apiSchemas.UserMcpSettingsQuery);
    const identity = await userMcpIdentity(query.storeId);
    return context.json(
      apiSchemas.UserMcpSettingsView.parse(await userMcpResult(() => userMcp().read(identity))),
    );
  });
  app.post('/v1/config/user/mcp', async (context) => {
    const input = await readBody(context.req.raw, apiSchemas.UserMcpSettingsRequest, 16384, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    const identity = await userMcpIdentity(input.storeId);
    return context.json(
      apiSchemas.UserMcpOperationResult.parse(
        await userMcpResult(() =>
          userMcp().mutate({
            ...identity,
            commandId: input.commandId,
            expectedReadSet: input.expectedReadSet,
            operation: input.operation,
          }),
        ),
      ),
    );
  });
  app.get('/v1/config/user/mcp/operations/:commandId', async (context) => {
    context.header('cache-control', 'no-store');
    const query = sessionExportQuery(context.req.queries(), apiSchemas.UserMcpOperationQuery);
    const identity = await userMcpIdentity(query.storeId);
    const commandId = userMcpCommandId(context.req.param('commandId'));
    return context.json(
      apiSchemas.UserMcpOperationResult.parse(
        await userMcpResult(() => userMcp().lookup({ ...identity, commandId })),
      ),
    );
  });
  app.post('/v1/config/user/mcp/operations/:commandId/cancel', async (context) => {
    const input = await readBody(context.req.raw, apiSchemas.UserMcpOperationQuery, 1024, {
      requireStoreId: false,
      readers: bodyReaders,
    });
    const identity = await userMcpIdentity(input.storeId);
    const commandId = userMcpCommandId(context.req.param('commandId'));
    return context.json(
      apiSchemas.UserMcpOperationResult.parse(
        await userMcpResult(() => userMcp().cancel({ ...identity, commandId })),
      ),
    );
  });
  app.get('/v1/config/user/mcp/tools', async (context) => {
    context.header('cache-control', 'no-store');
    const query = sessionExportQuery(context.req.queries(), apiSchemas.UserMcpToolsQuery);
    const identity = await userMcpIdentity(query.storeId);
    return context.json(
      apiSchemas.UserMcpToolsPage.parse(
        await userMcpResult(() =>
          userMcp().tools({
            ...identity,
            serverId: query.serverId,
            generation: query.generation,
            ...(query.afterIndex === undefined ? {} : { afterIndex: query.afterIndex }),
          }),
        ),
      ),
    );
  });
  if (options.userSkillEnablement) {
    const setUserEnabled = options.userSkillEnablement;
    app.post(userSkillEnablementPath, async (context) => {
      context.header('cache-control', 'no-store');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const { expectedStoreId, ...input } = await readBusinessBody(
        context.req.raw,
        userSkillEnablementSchema,
        1024,
      );
      try {
        await setUserEnabled({ ...input, storeId: expectedStoreId, runtime, subjectId });
        return context.body(null, 204);
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (typeof code === 'string' && userSkillEnablementErrors.includes(code))
          throw new HttpFailure(code, 409);
        throw new HttpFailure('skill_enablement_unavailable', 503);
      }
    });
  }
  app.get('/v1/config/user/skills/document', async (context) => {
    context.header('cache-control', 'no-store');
    const query = sessionExportQuery(context.req.queries(), UserSkillDocumentQuerySchema);
    if ((await runtime.getMetadata()).storeId !== query.storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    if (!options.skillCatalogue?.readUserDocument)
      throw new HttpFailure('capability_unavailable', 404);
    const document = await options.skillCatalogue
      .readUserDocument({ ...query, subjectId, runtime })
      .catch((error: unknown) => {
        const code = (error as { code?: string })?.code;
        if (code === 'skill_catalogue_changed' || code === 'skill_version_changed')
          throw new HttpFailure(code, 409);
        if (code === 'skill_not_discovered' || code === 'skill_unavailable')
          throw new HttpFailure('skill_unavailable', 404);
        if (code === 'skill_text_limit') throw new HttpFailure(code, 413);
        throw error;
      });
    if (
      document.storeId !== query.storeId ||
      document.skillId !== query.skillId ||
      document.skillVersion !== query.skillVersion ||
      document.revision !== query.revision
    )
      throw new HttpFailure('skill_catalogue_identity_mismatch', 409);
    const verified = UserSkillDocumentSchema.parse(document);
    if (Buffer.byteLength(verified.body) > 1048576) throw new HttpFailure('skill_text_limit', 413);
    return context.json(verified);
  });
  app.get('/v1/config/user/skills', async (context) => {
    context.header('cache-control', 'no-store');
    const query = sessionExportQuery(context.req.queries(), UserSkillCatalogueQuerySchema);
    if ((await runtime.getMetadata()).storeId !== query.storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    if (query.afterId && !query.revision)
      throw new HttpFailure('invalid_skill_catalogue_query', 400);
    const page = await (options.skillCatalogue?.listUser
      ? options.skillCatalogue.listUser({ ...query, subjectId, runtime })
      : Promise.resolve(unavailableUserSkillCatalogue(query, 'skill_catalogue_source_unavailable'))
    ).catch((error: unknown) => {
      const code = error instanceof AgentError ? error.code : '';
      if (code === 'skill_catalogue_changed') throw new HttpFailure(code, 409);
      if (code === 'invalid_skill_catalogue_query') throw new HttpFailure(code, 400);
      if (code === 'skill_catalogue_page_too_small') throw new HttpFailure(code, 413);
      throw error;
    });
    if (page.storeId !== query.storeId || page.scope !== 'user')
      throw new HttpFailure('skill_catalogue_identity_mismatch', 409);
    if (query.revision && page.revision !== query.revision)
      throw new HttpFailure('skill_catalogue_changed', 409);
    return context.json(UserSkillCataloguePageSchema.parse(page));
  });
  app.get('/v1/workspaces/:id/plugin-readiness', async (context) => {
    context.header('cache-control', 'no-store');
    const { storeId } = sessionExportQuery(context.req.queries(), PluginReadinessQuerySchema);
    const workspaceId = context.req.param('id');
    if (!schemas.Workspace.shape.id.safeParse(workspaceId).success)
      throw new HttpFailure('invalid_request', 400);
    if ((await runtime.getMetadata()).storeId !== storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    const workspace = await runtime.getWorkspace(workspaceId);
    if (!workspace) throw new HttpFailure('workspace_not_found', 404);
    if (!options.readyPluginMcp || !options.permissionManagement)
      throw new HttpFailure('plugin_readiness_unavailable', 503);
    const readTrust = () =>
      options.permissionManagement!.readTrust({
        expectedStoreId: storeId,
        subjectId,
        workspaceId,
      });
    if (!(await readTrust()).trusted) throw new HttpFailure('workspace_untrusted', 403);
    const readyServerIds = await options
      .readyPluginMcp(storeId, workspace, context.req.raw.signal)
      .catch(() => {
        throw new HttpFailure('plugin_readiness_unavailable', 503);
      });
    if (!(await readTrust()).trusted) throw new HttpFailure('workspace_untrusted', 403);
    return context.json(PluginReadinessSchema.parse({ storeId, workspaceId, readyServerIds }));
  });
  app.get('/v1/workspaces/:id/skills', async (context) => {
    context.header('cache-control', 'no-store');
    const query = sessionExportQuery(context.req.queries(), SkillCatalogueQuerySchema);
    const workspaceId = context.req.param('id');
    const target = schemas.Workspace.shape.id.safeParse(workspaceId);
    if (!target.success) throw new HttpFailure('invalid_request', 400);
    if ((await runtime.getMetadata()).storeId !== query.storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    if (query.afterId && !query.revision)
      throw new HttpFailure('invalid_skill_catalogue_query', 400);
    if (!(await runtime.getWorkspace(workspaceId)))
      throw new HttpFailure('workspace_not_found', 404);
    const readPage = async () =>
      options.skillCatalogue
        ? options.skillCatalogue.list({
            ...query,
            workspaceId,
            subjectId,
            runtime,
            permissions: options.permissionManagement,
          })
        : unavailableSkillCatalogue(
            { ...query, workspaceId },
            'skill_catalogue_source_unavailable',
          );
    const page = await readPage().catch((error: unknown) => {
      const code = error instanceof AgentError ? error.code : '';
      if (code === 'workspace_untrusted' || code === 'permission_controls_unavailable')
        throw new HttpFailure(code, 403);
      if (code === 'workspace_not_found') throw new HttpFailure(code, 404);
      if (code === 'skill_catalogue_changed') throw new HttpFailure(code, 409);
      if (code === 'invalid_skill_catalogue_query') throw new HttpFailure(code, 400);
      if (code === 'skill_catalogue_page_too_small') throw new HttpFailure(code, 413);
      throw error;
    });
    if (page.storeId !== query.storeId || page.workspaceId !== workspaceId)
      throw new HttpFailure('skill_catalogue_identity_mismatch', 409);
    if (query.revision && page.revision !== query.revision)
      throw new HttpFailure('skill_catalogue_changed', 409);
    return context.json(SkillCataloguePageSchema.parse(page));
  });
  app.get('/v1/diagnostics/host-status', async (context) => {
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    const query = sessionExportQuery(context.req.queries(), HostStatusQuerySchema);
    const info = await serverInfo();
    if (info.dataAvailability === 'available') {
      if (query.workspaceId && !(await runtime.getWorkspace(query.workspaceId)))
        throw new HttpFailure('workspace_not_found', 404);
      if (query.sessionId) {
        const selected = await runtime.getSession(query.sessionId);
        if (!selected || selected.deletedAt !== null)
          throw new HttpFailure('session_not_found', 404);
        if (query.workspaceId && selected.workspaceId !== query.workspaceId)
          throw new HttpFailure('diagnostic_scope_mismatch', 409);
      }
    }
    const facts = options.diagnosticSource
      ? await options.diagnosticSource.snapshot({
          runtime: options.runtime,
          permissions: options.permissionManagement,
          subjectId,
          storeId: info.storeId ?? null,
          ...query,
        })
      : unavailableHostStatus();
    return context.json(
      HostStatusSchema.parse({
        version: 1,
        identity: {
          instanceId: info.instanceId,
          buildId: info.buildId,
          apiMajor: info.apiMajor,
          profileAccessKey: info.profile.accessKey,
          dataAvailability: info.dataAvailability,
          storeId: info.storeId ?? null,
        },
        scope: { workspaceId: query.workspaceId ?? null, sessionId: query.sessionId ?? null },
        ...facts,
      }),
    );
  });
  const checkpointRoutes = [
    ['/v1/sessions/:id/file-checkpoints', 'list'],
    ['/v1/sessions/:id/file-checkpoints/:pointId', 'detail'],
    ['/v1/sessions/:id/file-checkpoints/:pointId/restores/:restoreId', 'status'],
    ['/v1/sessions/:id/file-checkpoints/:pointId/recovery-boundary', 'boundary'],
  ] as const;
  for (const [path, operation] of checkpointRoutes)
    app.get(path, async (context) => {
      const sessionId = context.req.param('id'),
        pointId = context.req.param('pointId'),
        restoreId = context.req.param('restoreId');
      if (
        !schemas.Session.shape.id.safeParse(sessionId).success ||
        (operation !== 'list' && !/^[a-f0-9]{64}$/.test(pointId ?? '')) ||
        (operation === 'status' && !schemas.Session.shape.id.safeParse(restoreId).success)
      )
        throw new HttpFailure('invalid_scope', 400);
      const query =
        operation === 'list'
          ? sessionExportQuery(context.req.queries(), FileCheckpointListQuerySchema)
          : (() => {
              if (Object.keys(context.req.queries()).length)
                throw new HttpFailure('invalid_request', 400);
              return {};
            })();
      const input =
        operation === 'list'
          ? query
          : operation === 'status'
            ? { checkpointId: pointId!, restoreId: restoreId! }
            : { pointId: pointId! };
      return context.json(
        await nativeFileCheckpointResponse(
          runtime,
          subjectId,
          sessionId,
          operation,
          input,
          context.req.raw.signal,
        ),
      );
    });
  app.get('/v1/extensions', (context) =>
    context.json(apiSchemas.ExtensionList.parse(runtime.getExtensionCatalogue())),
  );
  app.get('/v1/sessions/:id/extensions/:extensionId/queries/:queryId', async (context) => {
    const sessionId = context.req.param('id');
    const extensionId = context.req.param('extensionId');
    const queryId = context.req.param('queryId');
    if (
      !schemas.Session.shape.id.safeParse(sessionId).success ||
      !apiSchemas.ExtensionCatalogue.shape.extensionId.safeParse(extensionId).success ||
      !apiSchemas.ExtensionCatalogue.shape.queries.element.shape.id.safeParse(queryId).success
    )
      throw new HttpFailure('invalid_scope', 400);
    let rawInputs: string[];
    try {
      rawInputs = new URL(context.req.url).search
        .slice(1)
        .split('&')
        .filter((part) => decodeURIComponent(part.split('=')[0]!.replaceAll('+', ' ')) === 'input')
        .map((part) => part.slice(part.indexOf('=') + 1));
    } catch {
      throw new HttpFailure('invalid_query_arguments', 400);
    }
    if (rawInputs.length > 1 || (rawInputs[0]?.length ?? 0) > 8192)
      throw new HttpFailure('invalid_query_arguments', 400);
    let input: unknown;
    try {
      input = JSON.parse(context.req.query('input') ?? '{}');
    } catch {
      throw new HttpFailure('invalid_query_arguments', 400);
    }
    const parsed = schemas.ExtensionCommandRequest.shape.input.safeParse(input);
    if (!parsed.success) throw new HttpFailure('invalid_query_arguments', 400);
    return context.json(
      apiSchemas.QueryResponse.parse(
        await runtime.queryExtension({
          sessionId,
          extensionId,
          queryId,
          subjectId,
          input: parsed.data,
        }),
      ),
    );
  });
  app.post('/v1/workspaces/:id/remove', async (context) => {
    const request = await readBusinessBody(context.req.raw, schemas.RemoveWorkspaceRequest, 4096);
    return context.json(
      schemas.WorkspaceRemoval.parse(
        await runtime.removeWorkspace({
          ...request,
          workspaceId: context.req.param('id'),
          subjectId,
        }),
      ),
    );
  });
  app.get('/v1/workspaces/:id/removals/:commandId', async (context) => {
    const parsed = schemas.PermissionControlQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!parsed.success) throw new HttpFailure('invalid_request', 400);
    const result = await runtime.getWorkspaceRemoval({
      expectedStoreId: parsed.data.storeId,
      workspaceId: context.req.param('id'),
      commandId: context.req.param('commandId'),
      subjectId,
    });
    if (!result) throw new HttpFailure('workspace_removal_not_found', 404);
    context.header('cache-control', 'no-store');
    return context.json(schemas.WorkspaceRemoval.parse(result));
  });
  app.post('/v1/workspaces', async (context) => {
    const request = await readBusinessBody(
      context.req.raw,
      schemas.CreateWorkspaceRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    return context.json(schemas.Workspace.parse(await runtime.createWorkspace(request)), 201);
  });
  app.get('/v1/background-executions', async (context) => {
    const parsed = apiSchemas.BackgroundExecutionQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!parsed.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...page } = parsed.data;
    return context.json(
      apiSchemas.BackgroundExecutionPage.parse(
        await runtime.listBackgroundExecutions({ expectedStoreId: storeId, subjectId, ...page }),
      ),
    );
  });
  app.get('/v1/workspace-directory', async (context) => {
    const parsed = apiSchemas.WorkspaceDirectoryQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!parsed.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...page } = parsed.data;
    return context.json(
      apiSchemas.WorkspaceDirectoryPage.parse(
        await runtime.listWorkspaceDirectory({ expectedStoreId: storeId, ...page }),
      ),
    );
  });
  app.get('/v1/session-directory', async (context) => {
    const parsed = apiSchemas.SessionDirectoryQuery.safeParse(
      Object.fromEntries(
        Object.entries(context.req.queries()).map(([key, values]) => [
          key,
          values.length === 1 ? values[0] : values,
        ]),
      ),
    );
    if (!parsed.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...page } = parsed.data;
    return context.json(
      apiSchemas.SessionDirectoryPage.parse(
        await runtime.listSessionDirectory({ expectedStoreId: storeId, subjectId, ...page }),
      ),
    );
  });
  app.get('/v1/workspaces', async (context) =>
    context.json(
      (await runtime.listWorkspaces()).map((workspace) => schemas.Workspace.parse(workspace)),
    ),
  );
  app.get('/v1/workspaces/:id', async (context) => {
    const result = await runtime.getWorkspace(context.req.param('id'));
    if (!result) throw new HttpFailure('workspace_not_found', 404);
    return context.json(schemas.Workspace.parse(result));
  });
  app.post('/v1/sessions', async (context) => {
    const request = await readBusinessBody(
      context.req.raw,
      schemas.CreateSessionRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    return context.json(
      schemas.Session.parse(
        await runtime.createSession({ ...request, subjectId }, selectDesktopShell),
      ),
      201,
    );
  });
  app.get('/v1/sessions', async (context) =>
    context.json((await runtime.listSessions()).map((session) => schemas.Session.parse(session))),
  );
  app.get('/v1/sessions/:id/view', async (context) => {
    const { includeMessages } = sessionExportQuery(context.req.queries(), schemas.SessionViewQuery);
    const view = await runtime.getView(
      context.req.param('id'),
      includeMessages === 'false' ? { includeMessages: false } : undefined,
    );
    context.req.raw.signal.throwIfAborted();
    return context.json(
      SessionViewSchema.parse({
        ...view,
        messages:
          includeMessages === 'false'
            ? []
            : await messageResponses(runtime, view.messages, view.storeId, subjectId),
        executions: view.executions.map(executionResponse),
      }),
    );
  });
  app.get('/v1/sessions/:id/execution-root', async (context) => {
    if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
    const sessionId = context.req.param('id');
    if (!schemas.Session.shape.id.safeParse(sessionId).success)
      throw new HttpFailure('invalid_request', 400);
    const query = sessionExportQuery(context.req.queries(), schemas.SessionExecutionRootQuery);
    if ((await runtime.getMetadata()).storeId !== query.storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    const session = await runtime.getSession(sessionId);
    if (!session) throw new HttpFailure('session_not_found', 404);
    if (session.deletedAt !== null) throw new HttpFailure('session_deleted', 409);
    if (session.workspaceId !== query.workspaceId)
      throw new HttpFailure('execution_root_scope_mismatch', 409);
    context.req.raw.signal.throwIfAborted();
    const selected = await resolveSessionExecutionRoot(runtime, { sessionId });
    if (
      selected.binding.sessionId !== sessionId ||
      selected.binding.workspaceId !== query.workspaceId ||
      (await runtime.getMetadata()).storeId !== query.storeId
    )
      throw new HttpFailure('execution_root_scope_mismatch', 409);
    context.req.raw.signal.throwIfAborted();
    return context.json(
      schemas.SessionExecutionRoot.parse({
        storeId: query.storeId,
        sessionId,
        workspaceId: query.workspaceId,
        rootUri: pathToFileURL(selected.root).href,
        revision: selected.revision,
      }),
    );
  });
  app.get('/v1/sessions/:id/state', async (context) => {
    const state = await runtime.getSessionState(context.req.param('id'));
    return context.json(
      SessionViewSchema.parse({
        ...state,
        executions: state.executions.map(executionResponse),
      }),
    );
  });
  app.get('/v1/sessions/:id/history-entries', async (context) => {
    const values = context.req.queries();
    if (Object.values(values).some((items) => items.length !== 1))
      throw new HttpFailure('invalid_request', 400);
    const query = apiSchemas.SessionHistoryEntriesQuery.safeParse(
      Object.fromEntries(Object.entries(values).map(([key, items]) => [key, items[0]])),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, upperSeq, afterSeq } = query.data;
    if (storeId !== (await runtime.getMetadata()).storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    const sessionId = context.req.param('id');
    return context.json(
      apiSchemas.SessionHistoryEntries.parse({
        storeId,
        sessionId,
        upperSeq,
        entries: await runtime.listSessionHistoryEntries(sessionId, upperSeq, afterSeq),
      }),
    );
  });
  app.get('/v1/sessions/:id/messages', async (context) => {
    const limit = Number(context.req.query('limit') ?? '100');
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
      throw new HttpFailure('invalid_page', 400);
    const afterSeq = sequence(context.req.query('afterSeq') ?? '0');
    const upper = context.req.query('upperSeq');
    const direction = context.req.query('direction');
    const previews = context.req.query('previews');
    if (direction !== undefined && direction !== 'older')
      throw new HttpFailure('invalid_page', 400);
    const messages = await runtime.listMessages(context.req.param('id'), {
      limit,
      afterSeq,
      ...(upper ? { upperSeq: sequence(upper) } : {}),
      ...(direction === 'older' ? { newestFirst: true } : {}),
    });
    return context.json(
      (
        await messageResponses(runtime, messages, (await runtime.getMetadata()).storeId, subjectId)
      ).map((message) =>
        schemas.Message.parse(
          direction === 'older' || previews === 'true' ? deferredHistoryText(message) : message,
        ),
      ),
    );
  });
  app.get('/v1/sessions/:id/conversation-window', async (context) => {
    if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
    const {
      storeId,
      limit = 48,
      ...query
    } = sessionExportQuery(context.req.queries(), apiSchemas.ConversationWindowQuery);
    if (
      (query.beforeSeq !== undefined &&
        (query.anchor !== undefined ||
          query.upperSeq === undefined ||
          query.beforeSeq === '0' ||
          BigInt(query.beforeSeq) > BigInt(query.upperSeq))) ||
      (query.childDispatchId === undefined) !== (query.parentSessionId === undefined)
    )
      throw new HttpFailure('invalid_page', 400);
    const snapshot = await runtime.readConversationWindow({
      ...query,
      expectedStoreId: storeId,
      sessionId: context.req.param('id'),
      limit,
      ...(query.beforeSeq === undefined &&
      context.req.header('x-kite-conversation-output-files') === '1'
        ? { outputSubjectId: subjectId }
        : {}),
    });
    context.req.raw.signal.throwIfAborted();
    const pageIds = new Set(snapshot.messages.map(({ id }) => id));
    const openingIds = new Set(snapshot.openingInputs.map(({ id }) => id));
    const projected = await messageResponses(
      runtime,
      [...snapshot.messages, ...snapshot.openingInputs.filter(({ id }) => !pageIds.has(id))],
      storeId,
      subjectId,
    );
    const tools = new Map(snapshot.tools.map((tool) => [tool.id, tool]));
    const deferred = new Map(snapshot.deferredTools.map((tool) => [tool.id, tool]));
    const runs = new Map(snapshot.runs.map((run) => [run.id, run]));
    const pageByteLimit = (query.anchor && snapshot.messages.length > limit ? 2304 : 1536) * 1024;
    const page = {
      storeId,
      session: schemas.Session.parse(snapshot.session),
      snapshotCursor: snapshot.snapshotCursor,
      highWaterSeq: snapshot.highWaterSeq,
      nextBeforeSeq: null as string | null,
      messages: [] as z.infer<typeof schemas.Message>[],
      runs: [] as z.infer<typeof schemas.Run>[],
      models: [] as z.infer<typeof schemas.Execution>[],
      reviews: [] as z.infer<typeof schemas.Interaction>[],
      tools: [] as z.infer<typeof apiSchemas.ConversationWindow>['tools'],
    };
    const includedRuns = new Set<string>();
    const runKey = (message: (typeof page.messages)[number]) => {
      const origin = message.originMessage;
      const runId = origin ? origin.runId : message.runId;
      return (
        runId &&
        JSON.stringify([origin?.storeId ?? storeId, origin?.sessionId ?? message.sessionId, runId])
      );
    };
    const openingByRun = new Map(
      projected.flatMap((raw) => {
        if (!openingIds.has(raw.id)) return [];
        const input = schemas.Message.parse(deferredHistoryText(raw));
        const key = runKey(input);
        return key && input.contentFormat !== 'unsupported' ? [[key, input] as const] : [];
      }),
    );
    const openingInputs = new Map<
      string,
      { message: (typeof page.messages)[number]; bytes: number }
    >();
    const reviewsByExecution = new Map<string, typeof page.reviews>();
    for (const raw of snapshot.reviews) {
      if (raw.subjectId !== subjectId) continue;
      const review = schemas.Interaction.parse(raw);
      const previous = reviewsByExecution.get(review.executionId);
      if (previous) previous.push(review);
      else reviewsByExecution.set(review.executionId, [review]);
    }
    let bytes = 0;
    for (const raw of projected.slice(0, snapshot.messages.length)) {
      const message = schemas.Message.parse(deferredHistoryText(raw));
      const origin = message.originMessage;
      const source = message.sourceIds?.[0] ?? '';
      const candidate = tools.get(source) ?? deferred.get(source);
      const execution =
        message.role === 'tool' &&
        message.status === 'complete' &&
        message.contentFormat !== 'unsupported' &&
        message.sourceIds?.length === 1 &&
        candidate?.originStoreId === (origin?.storeId ?? storeId) &&
        candidate.sessionId === (origin?.sessionId ?? message.sessionId) &&
        candidate.runId === (origin ? origin.runId : message.runId)
          ? candidate
          : undefined;
      const tool = execution
        ? {
            messageId: message.id,
            execution: schemas.Execution.parse(executionResponse(execution)),
            ...(deferred.has(source) ? { deferred: true as const } : {}),
          }
        : undefined;
      const runId = execution?.runId ?? message.runId;
      const run = runId && !includedRuns.has(runId) ? runs.get(runId) : undefined;
      const runView =
        run &&
        run.sessionId === (origin?.sessionId ?? message.sessionId) &&
        run.originStoreId === (origin?.storeId ?? storeId)
          ? schemas.Run.parse({
              ...run,
              configuration:
                Buffer.byteLength(JSON.stringify(run.configuration ?? null)) <= 32 * 1024
                  ? run.configuration
                  : undefined,
            })
          : undefined;
      const reviews = tool && !origin ? reviewsByExecution.get(tool.execution.id) : undefined;
      const size = Buffer.byteLength(JSON.stringify([message, tool, runView, reviews]));
      const key = runKey(message);
      const input = key ? openingByRun.get(key) : undefined;
      const reserve =
        input && BigInt(input.seq) < BigInt(message.seq) && !openingInputs.has(input.id)
          ? { message: input, bytes: Buffer.byteLength(JSON.stringify(input)) + 1 }
          : undefined;
      // The input stays in the same byte budget when it moves into the contiguous page.
      const nextBytes =
        bytes + size + (reserve?.bytes ?? 0) - (openingInputs.get(message.id)?.bytes ?? 0);
      if (nextBytes > pageByteLimit) {
        if (!page.messages.length) throw new HttpFailure('response_too_large', 413);
        break;
      }
      bytes = nextBytes;
      openingInputs.delete(message.id);
      if (reserve) openingInputs.set(reserve.message.id, reserve);
      page.messages.push(message);
      if (tool) page.tools.push(tool);
      if (reviews) page.reviews.push(...reviews);
      if (runView) {
        includedRuns.add(runView.id);
        page.runs.push(runView);
      }
    }
    if (page.messages.length < snapshot.messages.length || snapshot.hasEarlier)
      page.nextBeforeSeq = page.messages.at(-1)?.seq ?? null;
    page.messages.reverse();
    const visiblePage = openingInputs.size
      ? {
          ...page,
          openingInputs: [...openingInputs.values()]
            .map(({ message }) => message)
            .sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1)),
        }
      : page;
    for (const model of snapshot.models) {
      if (!model.runId || !includedRuns.has(model.runId)) continue;
      const view = schemas.Execution.parse(executionResponse(model));
      bytes += Buffer.byteLength(JSON.stringify(view));
      if (bytes > pageByteLimit) break;
      page.models.push(view);
    }
    const outputs =
      snapshot.outputs === undefined
        ? undefined
        : apiSchemas.ConversationWindow.shape.outputs.safeParse(
            snapshot.outputs.filter((source) => includedRuns.has(source.turnRunId)),
          ).data;
    const outputBytes = outputs ? Buffer.byteLength(JSON.stringify(outputs)) : 0;
    context.header('cache-control', 'no-store');
    return context.json(
      outputs && outputBytes <= 48 * 1024 && bytes + outputBytes <= pageByteLimit
        ? { ...visiblePage, outputs }
        : visiblePage,
    );
  });
  app.get('/v1/sessions/:id/messages/:messageId/text', async (context) => {
    const raw = context.req.queries();
    if (Object.values(raw).some((values) => values.length !== 1))
      throw new HttpFailure('invalid_request', 400);
    const parsed = apiSchemas.MessageTextQuery.safeParse(
      Object.fromEntries(Object.entries(raw).map(([key, values]) => [key, values[0]])),
    );
    if (!parsed.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, seq, sha256, offset } = parsed.data;
    if (storeId !== (await runtime.getMetadata()).storeId)
      throw new HttpFailure('store_identity_mismatch', 409);
    const sessionId = context.req.param('id');
    const messageId = context.req.param('messageId');
    if (seq === '0') throw new HttpFailure('invalid_cursor', 400);
    const messages = await runtime.listMessages(sessionId, {
      afterSeq: String(BigInt(seq) - 1n),
      upperSeq: seq,
      limit: 1,
    });
    const [message] = (await messageResponses(runtime, messages, storeId, subjectId)).map((row) =>
      schemas.Message.parse(row),
    );
    if (message?.id !== messageId || message.seq !== seq || message.contentFormat === 'unsupported')
      throw new HttpFailure('message_not_found', 404);
    const bytes = Buffer.from(message.content);
    if (
      createHash('sha256').update(bytes).digest('hex') !== sha256 ||
      BigInt(offset) >= BigInt(bytes.length)
    )
      throw new HttpFailure('message_text_changed', 409);
    const start = Number(offset);
    const end = Math.min(start + 64 * 1024, bytes.length);
    context.header('cache-control', 'no-store');
    return context.json(
      apiSchemas.MessageTextChunk.parse({
        storeId,
        sessionId,
        messageId,
        seq,
        sha256,
        bytes: String(bytes.length),
        offset,
        nextOffset: String(end),
        data: bytes.subarray(start, end).toString('base64'),
      }),
    );
  });
  app.get('/v1/sessions/:id/message-changes', async (context) => {
    const raw = context.req.queries();
    if (Object.values(raw).some((values) => values.length !== 1))
      throw new HttpFailure('invalid_request', 400);
    const query = apiSchemas.MessageChangesQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [
          key,
          key === 'limit' ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, previews, ...pagination } = query.data;
    const page = await runtime.listMessageChanges({
      expectedStoreId: storeId,
      sessionId: context.req.param('id'),
      ...pagination,
    });
    return context.json(
      apiSchemas.MessageChangesPage.parse({
        ...page,
        messages: (await messageResponses(runtime, page.messages, storeId, subjectId)).map(
          (message) => (previews ? deferredHistoryText(message) : message),
        ),
      }),
    );
  });
  app.get('/v1/sessions/:id/context', async (context) => {
    const raw = context.req.queries();
    if (Object.values(raw).some((values) => values.length !== 1))
      throw new HttpFailure('invalid_request', 400);
    const numeric = ['messageLimit', 'sourceLimit', 'byteLimit'];
    const query = schemas.ContextQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [
          key,
          numeric.includes(key) ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...pagination } = query.data;
    const page = await runtime.getSelectedContext({
      expectedStoreId: storeId,
      sessionId: context.req.param('id'),
      ...pagination,
    });
    return context.json(
      SelectedContextPageSchema.parse({
        ...page,
        messages: await messageResponses(runtime, page.messages, storeId, subjectId),
      }),
    );
  });
  app.get('/v1/sessions/:id/context/estimate', async (context) => {
    if (Object.values(context.req.queries()).some((values) => values.length !== 1))
      throw new HttpFailure('invalid_request', 400);
    const query = schemas.ContextEstimateQuery.safeParse(context.req.query());
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const estimate = await runtime.readContextEstimate({
      expectedStoreId: query.data.storeId,
      executionId: query.data.executionId,
      atTurnEnd: query.data.atTurnEnd === 'true',
      includeBreakdown: query.data.includeBreakdown === 'true',
      sessionId: context.req.param('id'),
      subjectId,
      signal: context.req.raw.signal,
    });
    const { modelBindingDigest, ...usage } = estimate;
    return context.json(
      apiSchemas.ContextEstimate.parse(
        query.data.includeModelBinding === 'true' ? { ...usage, modelBindingDigest } : usage,
      ),
    );
  });
  app.post('/v1/sessions/:id/context/select', async (context) => {
    if (closing) throw new HttpFailure('service_draining', 503);
    const request = await readBusinessBody(
      context.req.raw,
      schemas.SelectContextRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    return context.json(
      SelectContextResponseSchema.parse(
        await runtime.selectContext({
          ...request,
          sessionId: context.req.param('id'),
          subjectId,
        }),
      ),
    );
  });
  for (const operation of ['compress', 'reset'] as const)
    app.post(
      operation === 'compress'
        ? '/v1/sessions/:id/context/compress'
        : '/v1/sessions/:id/context/compression/reset',
      async (context) => {
        context.header('cache-control', 'no-store');
        if (closing) throw new HttpFailure('service_draining', 503);
        const result =
          operation === 'compress'
            ? await runtime.compressContext({
                ...(await readBusinessBody(
                  context.req.raw,
                  schemas.CompressContextRequest,
                  options.maxBodyBytes ?? 1024 * 1024,
                )),
                sessionId: context.req.param('id'),
                subjectId,
              })
            : await runtime.resetCompressionContext({
                ...(await readBusinessBody(context.req.raw, schemas.ResetCompressionRequest, 4096)),
                sessionId: context.req.param('id'),
                subjectId,
              });
        return context.json(schemas.Command.parse(result), 202);
      },
    );
  app.post('/v1/sessions/:id/results/:executionId/include', async (context) => {
    if (closing) throw new HttpFailure('service_draining', 503);
    const request = await readBusinessBody(
      context.req.raw,
      schemas.IncludeResultRequest,
      options.maxBodyBytes ?? 1024 * 1024,
    );
    return context.json(
      IncludeResultResponseSchema.parse(
        await runtime.includeResult({
          ...request,
          sessionId: context.req.param('id'),
          executionId: context.req.param('executionId'),
          subjectId,
        }),
      ),
    );
  });
  app.post('/v1/sessions/:id/fork', async (context) => {
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    if (closing) throw new HttpFailure('service_draining', 503);
    const request = await readBusinessBody(context.req.raw, schemas.ForkSessionRequest, 4096);
    return context.json(
      ForkSessionResponseSchema.parse(
        await runtime.forkSession(
          { ...request, sourceSessionId: context.req.param('id'), subjectId },
          selectDesktopShell,
        ),
      ),
    );
  });
  for (const operation of ['rename', 'delete'] as const)
    app.post(`/v1/sessions/:id/${operation}`, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (closing) throw new HttpFailure('service_draining', 503);
      const result =
        operation === 'rename'
          ? await runtime.renameSession({
              ...(await readBusinessBody(context.req.raw, schemas.RenameSessionRequest, 8192)),
              sessionId: context.req.param('id'),
              subjectId,
            })
          : await runtime.deleteSession({
              ...(await readBusinessBody(context.req.raw, schemas.DeleteSessionRequest, 4096)),
              sessionId: context.req.param('id'),
              subjectId,
            });
      return context.json(SessionMutationResponseSchema.parse(result));
    });
  app.get('/v1/sessions/:id/inputs', async (context) => {
    const raw = context.req.queries();
    if (Object.values(raw).some((values) => values.length !== 1))
      throw new HttpFailure('invalid_request', 400);
    const query = schemas.InputListQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [
          key,
          key === 'limit' ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...pagination } = query.data;
    return context.json(
      PendingInputPageSchema.parse(
        await runtime.listPendingInputs({
          expectedStoreId: storeId,
          sessionId: context.req.param('id'),
          ...pagination,
        }),
      ),
    );
  });
  app.get('/v1/sessions/:id/input-queue', async (context) => {
    if (!capabilities.includes('pending_input_queue'))
      throw new HttpFailure('capability_unavailable', 409);
    const raw = context.req.queries();
    if (
      Object.values(raw).some((values) => values.length !== 1) ||
      (raw.limit !== undefined && !/^[1-9][0-9]*$/.test(raw.limit[0]!))
    )
      throw new HttpFailure('invalid_request', 400);
    const query = schemas.PendingInputQueueQuery.safeParse(
      Object.fromEntries(
        Object.entries(raw).map(([key, values]) => [
          key,
          key === 'limit' ? Number(values[0]) : values[0],
        ]),
      ),
    );
    if (!query.success) throw new HttpFailure('invalid_request', 400);
    const { storeId, ...pagination } = query.data;
    return context.json(
      PendingInputQueueSchema.parse(
        await runtime.getPendingInputQueue({
          expectedStoreId: storeId,
          sessionId: context.req.param('id'),
          ...pagination,
        }),
      ),
    );
  });
  for (const operation of ['withdraw', 'reorder'] as const)
    app.post(`/v1/sessions/:id/input-queue/${operation}`, async (context) => {
      if (!capabilities.includes('pending_input_queue'))
        throw new HttpFailure('capability_unavailable', 409);
      const result =
        operation === 'withdraw'
          ? await runtime.withdrawPendingInput({
              ...(await readBusinessBody(
                context.req.raw,
                schemas.WithdrawPendingInputRequest,
                4096,
              )),
              sessionId: context.req.param('id'),
              subjectId,
            })
          : await runtime.reorderPendingInputs({
              ...(await readBusinessBody(
                context.req.raw,
                schemas.ReorderPendingInputsRequest,
                1048576,
              )),
              sessionId: context.req.param('id'),
              subjectId,
            });
      return context.json(schemas.Command.parse(result));
    });
  app.post('/v1/sessions/:id/job-reports/:reportCommandId/resume', async (context) => {
    const target = schemas.ResumeJobReportTarget.safeParse({
      sessionId: context.req.param('id'),
      reportCommandId: context.req.param('reportCommandId'),
    });
    if (!target.success) throw new HttpFailure('invalid_request', 400);
    const request = await readBusinessBody(context.req.raw, schemas.ResumeJobReportRequest, 4096);
    if (closing) throw new HttpFailure('service_draining', 503);
    const command = await runtime.resumeJobReport({ ...request, ...target.data, subjectId });
    return context.json(ResumeJobReportResponseSchema.parse(command), 202);
  });
  app.post('/v1/sessions/:id/reconcile', async (context) => {
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    if (closing) throw new HttpFailure('service_draining', 503);
    const target = schemas.ReconcileSessionTarget.safeParse({ sessionId: context.req.param('id') });
    if (!target.success) throw new HttpFailure('invalid_request', 400);
    const request = await readBusinessBody(context.req.raw, schemas.ReconcileSessionRequest, 4096);
    const result = await runtime.reconcileSession({
      ...request,
      sessionId: target.data.sessionId,
      subjectId,
    });
    return context.json(
      apiSchemas.SessionReconciliation.parse({
        ...result,
        report: result.report ? publicRecoveryReport(result.report) : null,
      }),
    );
  });
  app.post('/v1/sessions/:id/commands', async (context): Promise<Response> => {
    const request = await readBusinessBody(
      context.req.raw,
      CommandRequestSchema,
      options.maxBodyBytes ?? 8 * 1024 * 1024,
      true,
    );
    if (
      closing &&
      !['command.cancel', 'run.cancel', 'execution.cancel', 'session.cancel'].includes(request.kind)
    )
      throw new HttpFailure('service_draining', 503);
    const identity = {
      expectedStoreId: request.expectedStoreId,
      commandId: request.commandId,
      sessionId: context.req.param('id'),
      subjectId,
    };
    let command: Awaited<ReturnType<typeof runtime.submitCommand>>;
    switch (request.kind) {
      case 'input.steer':
        command = await runtime.submitCommand({
          ...identity,
          request: {
            kind: request.kind,
            content: request.content,
            targetRunId: request.targetRunId,
            ...(request.images === undefined ? {} : { images: request.images }),
            ...(request.files === undefined ? {} : { files: request.files }),
            contextSelectionId: request.contextSelectionId,
            ...(request.modelId === undefined ? {} : { modelId: request.modelId }),
            ...(request.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: request.reasoningEffort }),
            ...(request.queuedInputCommandId
              ? { queuedInputCommandId: request.queuedInputCommandId }
              : {}),
          },
        });
        break;
      case 'input.follow_up':
        command = await runtime.submitCommand({
          ...identity,
          request: {
            kind: request.kind,
            content: request.content,
            afterRunId: request.afterRunId,
            ...(request.images === undefined ? {} : { images: request.images }),
            ...(request.files === undefined ? {} : { files: request.files }),
            contextSelectionId: request.contextSelectionId,
            ...(request.modelId === undefined ? {} : { modelId: request.modelId }),
            ...(request.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: request.reasoningEffort }),
            ...(request.selectedSkills === undefined
              ? {}
              : { selectedSkills: request.selectedSkills }),
            ...(request.extensionInputs === undefined
              ? {}
              : { extensionInputs: request.extensionInputs }),
          },
        });
        break;
      case 'command.cancel':
        command = await runtime.cancelCommand({
          ...identity,
          targetCommandId: request.targetCommandId,
        });
        break;
      case 'run.cancel':
        command = await runtime.cancelRun({ ...identity, runId: request.runId });
        break;
      case 'run.resume': {
        const target = schemas.ResumeRunTarget.safeParse({ sessionId: identity.sessionId });
        if (!target.success) throw new HttpFailure('invalid_request', 400);
        const prior = await runtime.getCommand(identity.commandId);
        const session = await runtime.getSession(identity.sessionId);
        if (!session) throw new HttpFailure('session_not_found', 404);
        // Preserve the original internal fence when replaying the same public intent.
        const priorRequest = prior?.request;
        const expectedOwnerGeneration =
          prior?.kind === 'run.resume' &&
          priorRequest !== null &&
          typeof priorRequest === 'object' &&
          !Array.isArray(priorRequest) &&
          typeof priorRequest.expectedOwnerGeneration === 'string'
            ? priorRequest.expectedOwnerGeneration
            : session.ownerGeneration;
        command = await runtime
          .resumeRun({
            ...identity,
            runId: request.runId,
            expectedOwnerGeneration,
            ...(request.modelSelection ? { modelSelection: request.modelSelection } : {}),
          })
          .catch((error: unknown) => {
            if (
              error instanceof AgentError &&
              ['operation_unverifiable', 'model_source_invalid'].includes(error.code)
            )
              throw new HttpFailure(error.code, 409);
            throw error;
          });
        return context.json(ResumeRunResponseSchema.parse(publicCommand(command)), 202);
      }
      case 'session.recover': {
        const target = schemas.RecoverSessionTarget.safeParse({ sessionId: identity.sessionId });
        if (!target.success) throw new HttpFailure('invalid_request', 400);
        const prior = await runtime.getCommand(identity.commandId);
        const session = await runtime.getSession(identity.sessionId);
        if (!session) throw new HttpFailure('session_not_found', 404);
        const original = prior?.request;
        const expectedOwnerGeneration =
          prior?.kind === 'session.recover' &&
          original !== null &&
          typeof original === 'object' &&
          !Array.isArray(original) &&
          typeof original.expectedOwnerGeneration === 'string'
            ? original.expectedOwnerGeneration
            : session.ownerGeneration;
        await runtime.recoverSession({
          ...identity,
          expectedOwnerGeneration,
          decision: request.decision,
        });
        const recovered = await runtime.getCommand(identity.commandId);
        if (!recovered) throw new HttpFailure('command_not_found', 404);
        return context.json(publicCommand(recovered), 202);
      }
      case 'job.reconcile': {
        const target = schemas.ReconcileJobTarget.safeParse({ sessionId: identity.sessionId });
        if (!target.success) throw new HttpFailure('invalid_request', 400);
        command = await runtime.reconcileJob({
          ...identity,
          executionId: request.executionId,
          expectedResultRevision: request.expectedResultRevision,
        });
        return context.json(JobReconcileCommandSchema.parse(command), 202);
      }
      case 'execution.cancel':
        command = await runtime.cancelExecution({ ...identity, executionId: request.executionId });
        break;
      case 'session.cancel':
        command = await runtime.cancelSession({
          ...identity,
          includeBackground: request.includeBackground,
        });
        break;
      case 'extension.invoke':
        command = await runtime.submitCommand({
          ...identity,
          request: {
            kind: request.kind,
            extensionId: request.extensionId,
            actionId: request.actionId,
            definitionVersion: request.definitionVersion,
            input: request.input,
          },
        });
        break;
      case 'run.start':
        command = await runtime.submitCommand(
          {
            ...identity,
            request: {
              kind: request.kind,
              content: request.content,
              ...(request.edit === undefined ? {} : { edit: request.edit }),
              ...(request.images === undefined ? {} : { images: request.images }),
              ...(request.files === undefined ? {} : { files: request.files }),
              ...(request.modelId ? { modelId: request.modelId } : {}),
              ...(request.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: request.reasoningEffort }),
              ...(request.selectedSkills === undefined
                ? {}
                : { selectedSkills: request.selectedSkills }),
              ...(request.extensionInputs === undefined
                ? {}
                : { extensionInputs: request.extensionInputs }),
            },
          },
          request.edit === undefined ? undefined : context.req.raw.signal,
        );
        break;
    }
    return context.json(publicCommand(command), 202);
  });
  app.get('/v1/commands/:id', async (context) => {
    const result = await runtime.getCommand(context.req.param('id'));
    if (!result) throw new HttpFailure('command_not_found', 404);
    return context.json(publicCommand(result));
  });
  app.get('/v1/runs/:id', async (context) => {
    const result = await runtime.getRun(context.req.param('id'));
    if (!result) throw new HttpFailure('run_not_found', 404);
    return context.json(schemas.Run.parse(result));
  });
  app.get('/v1/executions/:id', async (context) => {
    const result = await runtime.getExecution(context.req.param('id'));
    if (!result) throw new HttpFailure('execution_not_found', 404);
    return context.json(schemas.Execution.parse(executionResponse(result)));
  });
  app.get('/v1/executions/:id/output', async (context) => {
    const executionId = context.req.param('id');
    const limitText = context.req.query('limit') ?? '100';
    if (!/^[1-9][0-9]*$/.test(limitText) || Number(limitText) > 200)
      throw new HttpFailure('invalid_page', 400);
    const afterSeq = sequence(context.req.query('afterSeq') ?? '0');
    const upper = context.req.query('upperSeq');
    const upperSeq = upper === undefined ? undefined : sequence(upper);
    if (upperSeq !== undefined && BigInt(upperSeq) < BigInt(afterSeq))
      throw new HttpFailure('invalid_page', 400);
    if (!(await runtime.getExecution(executionId)))
      throw new HttpFailure('execution_not_found', 404);
    return context.json(
      schemas.ExecutionOutputPage.parse(
        await runtime.listExecutionOutput({
          executionId,
          afterSeq,
          limit: Number(limitText),
          ...(upperSeq === undefined ? {} : { upperSeq }),
        }),
      ),
    );
  });
  app.get('/v1/events', async (context) => {
    if (closing) throw new HttpFailure('service_draining', 503);
    const storeId = context.req.query('storeId');
    if (!storeId) throw new HttpFailure('store_id_required', 400);
    let scanCursor = sequence(context.req.query('after') ?? '0');
    const sessionIds = context.req.queries('sessionId');
    if (
      sessionIds &&
      (sessionIds.length > 32 ||
        sessionIds.some((id) => !schemas.Session.shape.id.safeParse(id).success))
    )
      throw new HttpFailure('invalid_scope', 400);
    const scope = sessionIds ? { sessionIds } : {};
    const baseline = await runtime.getChanges({ after: scanCursor, limit: 100, ...scope });
    if (baseline.metadata.storeId !== storeId) throw new HttpFailure('store_changed', 410);
    server.noIdleTimeout(context.req.raw);
    const abort = new AbortController();
    subscribers.add(abort);
    const onDisconnect = () => abort.abort();
    context.req.raw.signal.addEventListener('abort', onDisconnect, { once: true });
    if (context.req.raw.signal.aborted) abort.abort();
    const budget = options.sseMaxBufferedBytes ?? 256 * 1024;
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          const send = (event: string, data: unknown, id?: string) => {
            const frame = new TextEncoder().encode(
              `${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
            );
            if (frame.byteLength > budget || (controller.desiredSize ?? 0) < frame.byteLength) {
              abort.abort();
              return false;
            }
            controller.enqueue(frame);
            return true;
          };
          const task = (async () => {
            try {
              if (
                !send(
                  'ready',
                  schemas.StreamReady.parse({
                    storeId,
                    replayFloor: baseline.metadata.replayFloor,
                    highWaterCursor: baseline.metadata.lastChangeCursor,
                  }),
                )
              )
                return;
              let page = baseline;
              let heartbeatAt = Date.now();
              while (!abort.signal.aborted) {
                if (page.metadata.storeId !== storeId) {
                  send('reset', { code: 'store_changed' });
                  break;
                }
                for (const change of page.events) {
                  if (
                    abort.signal.aborted ||
                    !send('change', schemas.Change.parse(change), change.cursor)
                  )
                    break;
                  scanCursor = change.cursor;
                }
                if (abort.signal.aborted) break;
                if (Date.now() - heartbeatAt >= 15_000) {
                  if (!send('heartbeat', {})) break;
                  heartbeatAt = Date.now();
                }
                if (page.events.length < 100) {
                  if (scanCursor !== page.metadata.lastChangeCursor) {
                    if (
                      !send(
                        'checkpoint',
                        schemas.StreamCheckpoint.parse({
                          storeId,
                          cursor: page.metadata.lastChangeCursor,
                        }),
                        page.metadata.lastChangeCursor,
                      )
                    )
                      break;
                    scanCursor = page.metadata.lastChangeCursor;
                  }
                  const head = await eventWatermark.next(abort.signal);
                  if (!head) break;
                  if (head.storeId !== storeId || head.lastChangeCursor === scanCursor) {
                    page = { metadata: head, events: [] };
                    continue;
                  }
                }
                if (!abort.signal.aborted)
                  page = await runtime.getChanges({ after: scanCursor, limit: 100, ...scope });
              }
            } catch (error) {
              if (!abort.signal.aborted)
                send('reset', {
                  code: error instanceof AgentError ? error.code : 'events_unavailable',
                });
            } finally {
              subscribers.delete(abort);
              context.req.raw.signal.removeEventListener('abort', onDisconnect);
              try {
                controller.close();
              } catch {
                /* Consumer already cancelled. */
              }
            }
          })();
          streaming.add(task);
          void task.finally(() => streaming.delete(task));
        },
        cancel() {
          abort.abort();
        },
      },
      { highWaterMark: budget, size: (chunk) => chunk?.byteLength ?? 0 },
    );
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'x-accel-buffering': 'no',
      },
    });
  });
  const server = await listenFetch({ fetch: (request) => app.fetch(request) });
  endpoint = `http://127.0.0.1:${server.port}`;
  const info = await serverInfo().catch(async (error) => {
    await server.stop(true);
    throw error;
  });
  const bootstrap = { endpoint, token, ...info };
  return {
    endpoint,
    bootstrap,
    closedPromise: lifecycle.closedPromise,
    close({ desktopParentLost = false }: { desktopParentLost?: boolean } = {}) {
      const result = beginShutdown('cancel', desktopParentLost);
      if (!result.accepted) throw Error('lifecycle_busy');
      return result.completion;
    },
  };
}
