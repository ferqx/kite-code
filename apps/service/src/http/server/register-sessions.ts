import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AgentError } from '@kite-ai/agent';
import { conversationWindowResponse } from '../../conversation-window';
import { deferredHistoryText } from '../../message-preview';
import { executionResponse, messageResponses } from '../../message-response';
import { initializeProjectTrust } from '../../permission-management';
import { resolveSessionExecutionRoot } from '../../session-execution-root';
import { HttpFailure, sessionExportQuery } from '../request-validation';
import {
  apiSchemas,
  CommandRequestSchema,
  ForkSessionResponseSchema,
  IncludeResultResponseSchema,
  JobReconcileCommandSchema,
  PendingInputPageSchema,
  PendingInputQueueSchema,
  ResumeJobReportResponseSchema,
  ResumeRunResponseSchema,
  SelectContextResponseSchema,
  SelectedContextPageSchema,
  SessionMutationResponseSchema,
  SessionViewSchema,
  schemas,
} from '../schema';
import type { createServer } from './create-server';
import { publicCommand, publicRecoveryReport, sequence } from './shared';

export function registerSessions(serviceHost: ReturnType<typeof createServer>) {
  const { app, runtime, subjectId, readBusinessBody, options, selectDesktopShell, capabilities } =
    serviceHost;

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
    const workspaceId = context.req.param('id');
    const removed = await runtime.removeWorkspace({ ...request, workspaceId, subjectId });
    await options.pluginAuthorization?.connections.deactivateWorkspace(workspaceId);
    return context.json(schemas.WorkspaceRemoval.parse(removed));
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
    const { projectCommandId, ...registration } = request;
    if (!projectCommandId)
      return context.json(
        schemas.Workspace.parse(await runtime.createWorkspace(registration)),
        201,
      );
    if (!options.permissionManagement)
      throw new HttpFailure('permission_controls_unavailable', 503);
    try {
      registration.rootUri = pathToFileURL(
        await realpath(fileURLToPath(registration.rootUri)),
      ).href;
    } catch {
      throw new HttpFailure('workspace_identity_unavailable', 400);
    }
    const existing = await runtime.getWorkspace(registration.id);
    if (existing && existing.rootUri !== registration.rootUri)
      throw new HttpFailure('workspace_identity_mismatch', 409);
    const workspace = await runtime.createWorkspace({
      ...registration,
      reuseRoot: true,
    });
    await initializeProjectTrust(options.permissionManagement, {
      expectedStoreId: registration.expectedStoreId,
      workspaceId: workspace.id,
      subjectId,
      commandId: projectCommandId,
    });
    return context.json(schemas.Workspace.parse(workspace), 201);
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
    const selected = await resolveSessionExecutionRoot(runtime, {
      sessionId,
      ...(query.executionId && { executionId: query.executionId, requireCurrent: false }),
    });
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
        epoch: selected.binding.epoch,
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
  app.get('/v1/sessions/:id/conversation-window', (context) =>
    conversationWindowResponse(runtime, subjectId, context.req.param('id'), context.req.raw),
  );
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
    const page = await runtime.listMessageChanges(
      {
        expectedStoreId: storeId,
        sessionId: context.req.param('id'),
        ...pagination,
      },
      context.req.raw.signal,
    );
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
    if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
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
        if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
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
    if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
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
    if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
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
      if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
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
    if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
    const command = await runtime.resumeJobReport({ ...request, ...target.data, subjectId });
    return context.json(ResumeJobReportResponseSchema.parse(command), 202);
  });
  app.post('/v1/sessions/:id/reconcile', async (context) => {
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    if (serviceHost.closing) throw new HttpFailure('service_draining', 503);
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
      serviceHost.closing &&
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
              ...(request.continuation === undefined ? {} : { continuation: request.continuation }),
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
    if (!result || String(result.kind) === 'desktop.worktree_handoff')
      throw new HttpFailure('command_not_found', 404);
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
}
