import { join } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import { saveWindowsSandboxEnabled } from '@kite-ai/agent/config';
import { windowsGuardStatus } from '@kite-ai/agent/jobs/shell';
import { replyPreviewPath, replyPreviewRequest } from '../../desktop-reply-preview';
import {
  desktopSandboxPath,
  desktopSandboxRequest,
  desktopShellSaveSchema,
  desktopShellSettingsPath,
  desktopShellSettingsSchema,
} from '../../desktop-shell';
import {
  desktopStartupWorktreePath,
  startupWorktreeReceiptSchema,
  startupWorktreeRequestSchema,
} from '../../desktop-startup-worktree';
import {
  createStorageReader,
  storageUsagePath,
  storageUsageRequest,
} from '../../desktop-storage-usage';
import {
  desktopWorktreeSaveSchema,
  desktopWorktreeSettingsPath,
  desktopWorktreeSettingsSchema,
} from '../../desktop-worktree-settings';
import {
  googleWorkspacePath,
  googleWorkspaceRequest,
  googleWorkspaceResponse,
} from '../../google-workspace-contract';
import { unavailableHostStatus } from '../../host-status';
import {
  marketplacePublicationErrors,
  marketplacePublicationPath,
  marketplacePublicationRequestSchema,
} from '../../marketplace-publication';
import { nativeFileCheckpointResponse } from '../../native-file-checkpoint-response';
import {
  pluginAuthorizationError,
  pluginAuthorizationPath,
  pluginAuthorizationRequest,
  pluginAuthorizationResult,
} from '../../plugin-authorization';
import {
  pluginCataloguePath,
  pluginCatalogueRequest,
  pluginCatalogueResponse,
} from '../../plugin-catalogue';
import {
  registryMcpCredentialPath,
  registryMcpCredentialRequestSchema,
  registryMcpCredentialResponseSchema,
} from '../../registry-mcp-credentials';
import {
  registryPackageConfigurationErrors,
  registryPackageConfigurationPath,
  registryPackageConfigurationRequestSchema,
  registryPackageConfigurationResponseSchema,
} from '../../registry-mcp-package-config';
import {
  registryPythonErrors,
  registryPythonPath,
  registryPythonRequestSchema,
  registryPythonResponseSchema,
} from '../../registry-python-runtime';
import { executionRootUnavailable } from '../../session-execution-root';
import { unavailableSkillCatalogue, unavailableUserSkillCatalogue } from '../../skill-catalogue';
import { HttpFailure, sessionExportQuery } from '../request-validation';
import { apiSchemas, schemas } from '../schema';
import { FileCheckpointListQuerySchema } from '../schema/file-checkpoints';
import { HostStatusQuerySchema, HostStatusSchema } from '../schema/host-status';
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
} from '../schema/skill-catalogue';
import type { createServer } from './create-server';
import type { registerResources } from './register-resources';
import { readBody } from './shared';

export function registerLifecycle(
  serviceHost: ReturnType<typeof createServer>,
  resources: ReturnType<typeof registerResources>,
  stopServer: () => Promise<void>,
) {
  const {
    app,
    subjectId,
    serverInfo,
    options,
    instanceId,
    capabilities,
    lifecycle,
    eventFeed,
    trajectory,
    closeTrace,
    subscribers,
    bodyReaders,
    streaming,
    artifactCleanupErrors,
    runtime,
    readBusinessBody,
  } = serviceHost;
  const { management, permissionScopeId } = resources;

  if (options.desktopPaired && runtime) {
    const readStorage = createStorageReader(
      join(options.profile.dataRoot, options.profile.name),
      runtime,
      subjectId,
    );
    app.post(storageUsagePath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const { expectedStoreId } = await readBusinessBody(
        context.req.raw,
        storageUsageRequest,
        4096,
      );
      if (expectedStoreId !== (await runtime.getMetadata()).storeId)
        throw new HttpFailure('store_identity_mismatch', 409);
      return context.json(await readStorage(expectedStoreId));
    });
  }
  if (options.desktopPaired && options.replyPreviews && runtime) {
    const previews = options.replyPreviews;
    app.post(replyPreviewPath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, replyPreviewRequest, 4096);
      // The live dispatch map requires an exact Store, Session, Run and Execution match.
      return context.json(await previews.read(input, context.req.raw.signal));
    });
  }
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
        serviceHost.closing = true;
        serviceHost.eventFeedDrain = eventFeed.close();
        trajectory?.evidence?.dispose();
        void closeTrace().catch(() => {});
        for (const subscriber of subscribers) subscriber.abort();
        for (const reader of bodyReaders) void reader.cancel().catch(() => {});
      },
      async () => {
        await options.pluginAuthorization?.close();
        await Promise.allSettled([...streaming, serviceHost.eventFeedDrain]);
        if (artifactCleanupErrors.size)
          throw new AggregateError(
            [...artifactCleanupErrors],
            'artifact_stream_cleanup_unconfirmed',
          );
        for (const reader of bodyReaders) void reader.cancel().catch(() => {});
        await options.afterResourceClose?.();
        // Business resources have drained; unread transport output must not retain the process.
        await stopServer();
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
  app.get('/health/live', (context) =>
    context.json({ status: serviceHost.closing ? 'draining' : 'live' }),
  );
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
  if (options.desktopPaired && options.desktopShell && runtime && process.platform === 'win32') {
    // Only a successful Main request can change the running client's selection.
    // Status polling must not apply manual configuration edits.
    app.post(desktopSandboxPath, async (context) => {
      context.header('cache-control', 'no-store');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (new URL(context.req.url).search) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, desktopSandboxRequest, 1024);
      if ((await runtime.getMetadata()).storeId !== input.expectedStoreId)
        throw new HttpFailure('store_identity_mismatch', 409);
      if (input.enabled === false) {
        // Revoke the live choice even if persisting the user's refusal fails.
        await windowsGuardStatus(false);
        saveWindowsSandboxEnabled(false);
        return context.json('hidden');
      }
      if (input.enabled) saveWindowsSandboxEnabled(true);
      const status = await windowsGuardStatus(input.enabled);
      if (input.enabled && status !== 'ready')
        throw new HttpFailure('sandbox_guard_unavailable', 503);
      return context.json(status);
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
  if (options.pluginAuthorization || options.userMcpManagement?.start) {
    void runtime
      .getMetadata()
      .then((meta) =>
        Promise.allSettled([
          options.pluginAuthorization?.connections.start(meta.storeId),
          options.userMcpManagement?.start?.(meta.storeId),
        ]),
      )
      .catch(() => {});
  }
  if (options.desktopPaired && options.pluginAuthorization) {
    const authorization = options.pluginAuthorization;
    app.post(pluginAuthorizationPath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, pluginAuthorizationRequest, 8192);
      const verify = async () => {
        if (serviceHost.closing || (await runtime.getMetadata()).storeId !== input.expectedStoreId)
          throw new HttpFailure('mcp_oauth_scope_changed', 409);
      };
      await verify();
      context.req.raw.signal.throwIfAborted();
      try {
        const result = await authorization.handle(input, verify, context.req.raw.signal);
        return context.json(pluginAuthorizationResult.parse(result));
      } catch (error) {
        const code = pluginAuthorizationError.safeParse(
          error instanceof Error && 'code' in error ? error.code : undefined,
        );
        throw new HttpFailure(code.success ? code.data : 'mcp_credential_store_unavailable', 409);
      }
    });
  }
  if (options.pluginCatalogue) {
    const read = options.pluginCatalogue;
    app.post(pluginCataloguePath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, pluginCatalogueRequest, 4096);
      const { expectedStoreId, workspaceId, sessionId, serverId } = input;
      const signal = AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(16000)]);
      const check = async () => {
        signal.throwIfAborted();
        const [metadata, session, workspace] = await Promise.all([
          runtime.getMetadata(),
          runtime.getSession(sessionId),
          runtime.getWorkspace(workspaceId),
        ]);
        if (
          metadata.storeId !== expectedStoreId ||
          !session ||
          session.deletedAt !== null ||
          session.workspaceId !== workspaceId ||
          !workspace ||
          !options.permissionManagement ||
          !options.readyPluginMcp ||
          !(
            await options.permissionManagement.readTrust({
              workspaceOnly: true,
              expectedStoreId,
              subjectId,
              workspaceId,
            })
          ).trusted ||
          !(await options.readyPluginMcp(expectedStoreId, workspace, signal)).includes(serverId)
        )
          throw new HttpFailure('mcp_plugin_catalogue_unavailable', 409);
      };
      try {
        await check();
        const result = pluginCatalogueResponse.parse(await read(input, signal));
        await check();
        return context.json(result);
      } catch (error) {
        throw new HttpFailure(
          error instanceof Error && error.message === 'mcp_plugin_skill_changed'
            ? 'mcp_plugin_skill_changed'
            : 'mcp_plugin_catalogue_unavailable',
          409,
        );
      }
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
  if (options.desktopPaired && options.googleWorkspace) {
    const manageGoogleWorkspace = options.googleWorkspace;
    app.post(googleWorkspacePath, async (context) => {
      context.header('cache-control', 'no-store');
      context.header('x-content-type-options', 'nosniff');
      if (context.req.header('origin') !== undefined) throw new HttpFailure('invalid_origin', 403);
      if (Object.keys(context.req.queries()).length) throw new HttpFailure('invalid_request', 400);
      const input = await readBusinessBody(context.req.raw, googleWorkspaceRequest, 12 * 1024);
      try {
        return context.json(
          googleWorkspaceResponse.parse(await manageGoogleWorkspace(input, context.req.raw.signal)),
        );
      } catch (error) {
        const code = error instanceof AgentError ? error.code : '';
        if (code === 'store_identity_mismatch' || /^google_workspace_[a-z_]+$/.test(code))
          throw new HttpFailure(code, 409);
        throw new HttpFailure('google_workspace_unavailable', 503);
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
    const { storeId, warmOnly, refreshServerId } = sessionExportQuery(
      context.req.queries(),
      PluginReadinessQuerySchema,
    );
    if (warmOnly && refreshServerId) throw new HttpFailure('invalid_request', 400);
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
        workspaceOnly: true,
        expectedStoreId: storeId,
        subjectId,
        workspaceId,
      });
    if (!(await readTrust()).trusted) throw new HttpFailure('workspace_untrusted', 403);
    const readyServerIds = await options
      .readyPluginMcp(
        storeId,
        workspace,
        context.req.raw.signal,
        refreshServerId,
        warmOnly === 'true',
      )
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
            desktopPaired: options.desktopPaired,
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
  return { beginShutdown };
}
