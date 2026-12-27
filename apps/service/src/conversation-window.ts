import type { AgentRuntime } from '@kite-ai/agent';
import type { z } from 'zod';
import { HttpFailure, sessionExportQuery } from './http/request-validation';
import {
  ConversationWindowQuerySchema,
  ConversationWindowSchema,
} from './http/schema/conversation';
import { schemas } from './http/schema/conversation-records';
import { deferredHistoryText } from './message-preview';
import { executionResponse, messageResponse } from './message-response';

/** Same bounded window and projection for the primary and paired child read hosts. */
export async function conversationWindowResponse(
  runtime: Pick<AgentRuntime, 'readConversationWindow'>,
  subjectId: string,
  sessionId: string,
  request: Request,
  childOnly = false,
  signal = request.signal,
) {
  if (request.headers.has('origin')) throw new HttpFailure('invalid_origin', 403);
  const params = new URL(request.url).searchParams;
  const queries = Object.fromEntries(
    [...new Set(params.keys())].map((key) => [key, params.getAll(key)]),
  );
  const {
    storeId,
    limit = 48,
    ...query
  } = sessionExportQuery(queries, ConversationWindowQuerySchema);
  if (
    (query.beforeSeq !== undefined &&
      (query.anchor !== undefined ||
        query.upperSeq === undefined ||
        query.beforeSeq === '0' ||
        BigInt(query.beforeSeq) > BigInt(query.upperSeq))) ||
    (query.childDispatchId === undefined) !== (query.parentSessionId === undefined)
  )
    throw new HttpFailure('invalid_page', 400);
  if (childOnly && !query.childDispatchId) throw new HttpFailure('session_not_found', 404);
  const snapshot = await runtime.readConversationWindow(
    {
      ...query,
      expectedStoreId: storeId,
      sessionId,
      messageSubjectId: subjectId,
      limit,
      ...(query.beforeSeq === undefined &&
      request.headers.get('x-kite-conversation-output-files') === '1'
        ? {
            outputSubjectId: subjectId,
            includeReplyKeys: request.headers.get('x-kite-reply-links') === '1',
          }
        : {}),
    },
    signal,
  );
  signal.throwIfAborted();
  const pageIds = new Set(snapshot.messages.map(({ id }) => id));
  const openingIds = new Set(snapshot.openingInputs.map(({ id }) => id));
  const records = [
    ...snapshot.messages,
    ...snapshot.openingInputs.filter(({ id }) => !pageIds.has(id)),
  ];
  const origins = new Map(snapshot.origins?.map((origin) => [origin.id, origin]));
  const projected = records.map((message) => {
    const origin = origins.get(message.id);
    return origin && 'unsupported' in origin
      ? messageResponse(message, undefined, true)
      : messageResponse(message, origin);
  });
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
    tools: [] as z.infer<typeof ConversationWindowSchema>['tools'],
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
      : ConversationWindowSchema.shape.outputs.safeParse(
          snapshot.outputs.filter((source) => includedRuns.has(source.turnRunId)),
        ).data;
  const outputBytes = outputs ? Buffer.byteLength(JSON.stringify(outputs)) : 0;
  return Response.json(
    outputs && outputBytes <= 48 * 1024 && bytes + outputBytes <= pageByteLimit
      ? { ...visiblePage, outputs }
      : visiblePage,
    { headers: { 'cache-control': 'no-store' } },
  );
}
