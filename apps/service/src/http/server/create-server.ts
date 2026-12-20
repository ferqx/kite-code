import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import { Hono } from 'hono';
import type { z } from 'zod';
import { replyPreviewPath } from '../../desktop-reply-preview';
import { createEventFeed, EventFeedFailure } from '../../event-feed';
import { createHttpLifecycle } from '../../lifecycle';
import { supportsFileRecovery } from '../../native-file-checkpoint-response';
import { HttpFailure } from '../request-validation';
import { schemas } from '../schema';
import { isTrajectoryRead, readBody, type ServiceOptions } from './shared';

export function createServer(options: ServiceOptions) {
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
  const eventFeed = createEventFeed(
    {
      getNotifications: (input) => runtime.getChanges(input),
      getMetadata: () => runtime.getEventWatermark(),
    },
    () => lifecycle.state().busy,
    options.sseMaxBufferedBytes,
  );
  let eventFeedDrain: Promise<void> | undefined;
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
    capabilities.push(
      'output_files',
      'output_file_path_keys',
      'output_file_content_hashes',
      'generated_image_outputs',
    );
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
      context.req.method !== 'GET' &&
      context.req.path !== replyPreviewPath &&
      !isTrajectoryRead(context.req.method, context.req.path);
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
      if (mutation) eventFeed.wake();
      await next();
      if (mutation && context.res.ok) eventFeed.wake();
    } finally {
      finish();
    }
  });
  app.onError((error, context) => {
    const code =
      error instanceof HttpFailure ||
      error instanceof EventFeedFailure ||
      error instanceof AgentError
        ? error.code
        : 'service_unavailable';
    const status =
      error instanceof HttpFailure || error instanceof EventFeedFailure
        ? error.status
        : code === 'interaction_too_large'
          ? 413
          : code === 'interaction_limit' ||
              code === 'trajectory_evidence_busy' ||
              code === 'storage_queue_full'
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
                    'provider_protocol_locked',
                    'model_input_budget_empty',
                    'invalid_model_effort_choices',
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
  return {
    app,
    options,
    bodyReaders,
    runtime,
    subjectId,
    readBusinessBody,
    sessionLogs,
    trajectory,
    capabilities,
    subscribers,
    get closing() {
      return closing;
    },
    set closing(value) {
      closing = value;
    },
    streaming,
    artifactCleanupErrors,
    webSearchManagement,
    serverInfo,
    instanceId,
    lifecycle,
    get eventFeedDrain() {
      return eventFeedDrain;
    },
    set eventFeedDrain(value) {
      eventFeedDrain = value;
    },
    eventFeed,
    closeTrace,
    selectDesktopShell,
    get endpoint() {
      return endpoint;
    },
    set endpoint(value) {
      endpoint = value;
    },
    token,
  };
}
