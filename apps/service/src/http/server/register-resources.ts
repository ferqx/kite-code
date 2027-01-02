import { AgentError } from '@kite-ai/agent';
import { inlineRequest } from '@kite-ai/trajectory';
import { createArtifactStream } from '../../artifact-stream';
import { outputOriginHeader } from '../../configuration/document-origin';
import { modelInputResponse, modelOutputResponse } from '../../model-input-response';
import { resolveSessionExecutionRoot } from '../../session-execution-root';
import { registerTraceExtensionRoutes } from '../../trace-extensions/http';
import { webSearchTestActionId, webSearchTestExtensionId } from '../../web-search-test';
import { HttpFailure, sessionExportQuery } from '../request-validation';
import { apiSchemas, schemas } from '../schema';
import { parseOutputLibraryCursor } from '../schema/output-files';
import { PdfSnapshotRequest } from '../schema/pdf-snapshot';
import { SessionLogPageSchema, SessionLogQuerySchema } from '../schema/session-logs';
import type { createServer } from './create-server';
import { publicCommand, readBody } from './shared';

export function registerResources(serviceHost: ReturnType<typeof createServer>) {
  const {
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
    streaming,
    artifactCleanupErrors,
    webSearchManagement,
  } = serviceHost;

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
    const workspaceId = permissionScopeId(context.req.param('id'));
    const result = await permissionManagement().setTrust({ ...input, subjectId, workspaceId });
    if (result.state === 'applied') {
      const owner = options.pluginAuthorization?.connections;
      if (!input.trusted) await owner?.deactivateWorkspace(workspaceId);
      else
        void owner
          ?.activateWorkspace(workspaceId, 'workspace-trust', subjectId, input.expectedStoreId)
          .catch(() => {});
    }
    return context.json(schemas.PermissionMutation.parse(result));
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
          ...(query.data.generatedImagesOnly === 'true' ? { generatedImagesOnly: true } : {}),
          ...(query.data.includePathKey === 'true' ? { includePathKey: true } : {}),
          ...(query.data.runId && context.req.header('x-kite-reply-links') === '1'
            ? { includeReplyKeys: true }
            : {}),
          ...(options.desktopPaired &&
          query.data.runId &&
          context.req.header('x-kite-staging-link') === '1'
            ? { includeStagingKey: true }
            : {}),
          ...(query.data.includeContentHash === 'true' ? { includeContentHash: true } : {}),
        }),
      ),
    );
  });
  if (options.desktopPaired && options.inlineEditor)
    app.post('/v1/sessions/:id/inline-edit', async (context) => {
      context.header('cache-control', 'no-store');
      const input = await readBusinessBody(context.req.raw, inlineRequest, 160 * 1024);
      if (input.sessionId !== context.req.param('id'))
        throw new HttpFailure('output_file_scope_denied', 403);
      const pref = await runtime.readLatestBusinessModelPreference({
        expectedStoreId: input.expectedStoreId,
        sessionId: input.sessionId,
        subjectId,
      });
      const controller = new AbortController();
      subscribers.add(controller);
      const signal = AbortSignal.any([
        controller.signal,
        context.req.raw.signal,
        AbortSignal.timeout(45000),
      ]);
      try {
        const session = await runtime.getSession(input.sessionId);
        if (!session || session.deletedAt !== null || session.parentSessionId !== null)
          throw Error('inline_invalid_session');
        const result = await options.inlineEditor!(
          input,
          pref?.modelId,
          signal,
          subjectId,
          (total, cached) => context.header('x-kite-inline-cache', `${cached}/${total}`),
        );
        return context.json(result);
      } catch (error) {
        if (signal.aborted && signal.reason?.name === 'TimeoutError')
          throw new HttpFailure('inline_timeout', 503);
        const code = error instanceof Error ? error.message : '';
        switch (code) {
          case 'inline_permission_denied':
          case 'inline_invalid_session':
            throw new HttpFailure(code, 403);
          case 'inline_invalid_result':
          case 'inline_no_changes':
          case 'inline_model_unavailable':
          case 'inline_incomplete':
          case 'inline_output_limit':
            throw new HttpFailure(code, 503);
          default:
            throw new HttpFailure('inline_edit_failed', 503);
        }
      } finally {
        subscribers.delete(controller);
      }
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
    const originHeader =
      context.req.header('x-kite-output-origin') === '1'
        ? 'x-kite-output-origin'
        : context.req.header('x-kite-slide-origin') === '1' && /\.pptx$/i.test(record.name)
          ? 'x-kite-slide-origin'
          : undefined;
    if (
      options.desktopPaired &&
      originHeader &&
      target.locator.kind === 'delivery' &&
      record.fileId === target.fileId &&
      record.reference.storeId === target.storeId &&
      record.reference.sessionId === target.sessionId &&
      record.reference.subjectId === subjectId &&
      record.reference.scope.kind === 'session' &&
      record.reference.scope.id === target.sessionId
    ) {
      context.header('cache-control', 'no-store');
      try {
        const session = await runtime.getSession(target.sessionId);
        if (session && session.parentSessionId === null && session.deletedAt === null) {
          const { root, binding } = await resolveSessionExecutionRoot(runtime, {
            sessionId: target.sessionId,
          });
          if (binding.workspaceId === session.workspaceId) {
            const origin = await outputOriginHeader(
              runtime,
              { workspace: root, expectedStoreId },
              target.sessionId,
              record,
            );
            if (origin) context.header(originHeader, origin);
          }
        }
      } catch {
        // Historical artifacts remain readable when their source cannot be proven.
      }
    }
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
        if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
        const next = await reader.read();
        // Service cancellation can resolve a pending read as done. It is not the
        // request's EOF, even when the received bytes match the declared digest.
        if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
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
    if (
      !query.success ||
      !query.data.storeId ||
      (query.data.credentialModelId !== undefined && !query.data.checkModelCredential)
    )
      throw new HttpFailure('invalid_request', 400);
    return context.json(
      schemas.ModelSettingsView.parse(
        await management().readModels({
          ...location(context.req.param('scope'), query.data.workspaceId),
          expectedStoreId: query.data.storeId,
          includeModelBinding: query.data.includeModelBinding === 'true',
          ...(query.data.checkModelCredential === 'true'
            ? { checkModelCredential: { modelId: query.data.credentialModelId } }
            : {}),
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
  return { management, permissionScopeId };
}
