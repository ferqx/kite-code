import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  Extension,
  ExtensionRecord,
  Json,
  ReadContext,
  ToolContext,
  ToolResult,
} from '@kite-ai/agent/extensions';
import {
  isVisualRevision,
  type VisualRevision,
  visualHistory,
  visualObject,
  visualOwner,
  visualTool,
  visualType,
} from '@kite-ai/client/visualize';
import { forkPublications, type VisualRuntime as Runtime, readForkRevision } from './fork';
import {
  description,
  inputSchema,
  parseInput,
  resolveVisual,
  sameTarget,
  type VisualInput,
} from './resolve';

const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const keyFor = (run: string) => `revision-${sha(run)}`;
const fail = (content: string): ToolResult => ({ outcome: 'failed', content });
const messages: Record<string, string> = {
  base_required: '新建独立设计使用 create。修改或对比时，请在 sources 中指定一份匹配的基稿。',
  invalid_reference: '请指定参考稿，并把需要借鉴的同名字段设为 @reference。',
  missing_data: '请提供图表的真实数据。',
  duplicate_title: '同类设计已有这个名称。请向用户确认要修改的设计或使用独立名称。',
  comparison_only: '对比需要两份设计，不能包含修改。',
};

// Editing cuts the visible timeline. Compression does not. Local runs are
// indexed by identity, while Forks need the original sealed message evidence.
async function visibleRuns(runtime: Runtime, context: ReadContext) {
  const { sessionId, visualHistoryScope } = context;
  const session = await runtime.getSession(sessionId);
  if (!session || session.deletedAt !== null || session.historyPurgedAt != null)
    throw Error('visual_history_unavailable');
  const visible = new Set<string>();
  let hasUnownedMessages = false;
  let cursor = '0';
  for (;;) {
    const entries = await runtime.listSessionHistoryEntries(sessionId, session.nextSeq, cursor);
    for (const entry of entries) {
      if (entry.runId) visible.add(entry.runId);
      else hasUnownedMessages = true;
    }
    const last = entries.at(-1);
    if (!last) break;
    if (BigInt(last.lastSeq) <= BigInt(cursor)) throw Error('visual_history_unavailable');
    cursor = last.lastSeq;
    if (entries.length < 256) break;
  }
  const inherited =
    visualHistoryScope && hasUnownedMessages
      ? await forkPublications(runtime, sessionId, visualHistoryScope, session.contextSelectionId)
      : [];
  return { visible, inherited };
}
async function verified(record: ExtensionRecord, context: ReadContext) {
  const value = record.value;
  if (
    record.extensionId !== visualOwner ||
    record.contentType !== visualType ||
    record.contentVersion !== 1 ||
    record.sessionId !== context.sessionId ||
    record.forkProvenance ||
    !visualObject(value) ||
    typeof value.executionId !== 'string' ||
    !isVisualRevision(value.row) ||
    record.key !== keyFor(value.row.runId)
  )
    throw Error('invalid_visual_record');
  const row = value.row;
  const run = await context.getRun(row.runId);
  if (!run || run.isActive || run.status !== 'completed') return;
  const execution = await context.getExecution(value.executionId);
  if (execution?.status !== 'succeeded') return;
  const result = execution.result;
  if (
    !run.originStoreId ||
    (record.originStoreId !== null && run.originStoreId !== record.originStoreId) ||
    execution.originStoreId !== run.originStoreId ||
    run.sessionId !== context.sessionId ||
    execution.sessionId !== context.sessionId ||
    execution.runId !== run.id ||
    execution.kind !== 'tool' ||
    execution.extensionId !== visualOwner ||
    execution.definitionId !== visualTool ||
    execution.definitionVersion !== '1' ||
    execution.authorization?.dispatched !== true ||
    !visualObject(result) ||
    !visualObject(result.details) ||
    result.details.kind !== 'published' ||
    result.details.revisionId !== row.id ||
    sha(execution.id).slice(0, 16) !== row.id
  )
    throw Error('invalid_visual_execution');
  const ref: unknown = value.reference;
  if (
    !visualObject(ref) ||
    typeof ref.id !== 'string' ||
    ref.id !== result.details.materialId ||
    ref.mediaType !== 'application/json' ||
    typeof ref.size !== 'string' ||
    !visualObject(ref.scope) ||
    ref.scope.kind !== 'execution' ||
    ref.scope.id !== execution.id ||
    !context.artifacts ||
    Number(ref.size) > 16384
  )
    throw Error('invalid_visual_material');
  const scope = { kind: 'execution' as const, id: execution.id };
  const bytes = await context.artifacts.read({
    id: ref.id,
    mediaType: ref.mediaType,
    size: ref.size,
    scope,
  });
  if (sha(bytes) !== result.details.hash || String(bytes.length) !== ref.size)
    throw Error('invalid_visual_material');
  const material: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!isVisualRevision(material) || !isDeepStrictEqual(material, row))
    throw Error('invalid_visual_material');
  return row;
}

// Only read materials that can belong to this lookup. Revisions of the base
// object are also needed to allocate a new number when branching from an old one.
function relevant(
  row: Pick<VisualRevision, 'template'> & Partial<Pick<VisualRevision, 'title' | 'version'>>,
  request: VisualInput,
) {
  if (request.template === row.template) {
    if (request.intent === 'create' && (row.title === undefined || request.title === row.title))
      return true;
    const base = request.sources.find((s) => s.purpose === 'base');
    if (
      request.intent !== 'create' &&
      (!base?.name || row.title === undefined || base.name === row.title)
    )
      return true;
  }
  return request.sources.some(
    (s) =>
      s.purpose === 'reference' &&
      s.template === row.template &&
      (!s.name || row.title === undefined || s.name === row.title) &&
      (s.version <= 0 || row.version === undefined || s.version === row.version),
  );
}

async function readHistory(
  context: ReadContext,
  runtime: Runtime,
  query: { afterKey?: string } | { request: VisualInput },
) {
  const rows: VisualRevision[] = [];
  const unavailable: string[] = [];
  const { visible, inherited } = await visibleRuns(runtime, context);
  const sources = new Map(inherited.map((source) => [keyFor(source.runId), source]));
  const matches = (row: Parameters<typeof relevant>[0]) =>
    !('request' in query) || relevant(row, query.request);
  const limit = 64;
  let cursor = 'request' in query ? undefined : query.afterKey;
  for (;;) {
    const records = await context.records.list({
      contentType: visualType,
      afterKey: cursor,
      limit,
    });
    // Local and inherited records share one stable cursor, even when a
    // branch's own revisions interleave with the inherited keys.
    const local = new Map(records.map((record) => [record.key, record]));
    const keys = [...local.keys(), ...[...sources.keys()].filter((key) => !cursor || key > cursor)]
      .sort()
      .slice(0, limit);
    for (const key of keys) {
      const source = sources.get(key);
      const record = local.get(key);
      let runId = source?.runId;
      if (source && record) throw Error('visual_history_duplicate');
      try {
        if (source) {
          const row = await readForkRevision(runtime, source, matches);
          if (row && matches(row)) rows.push(row);
          continue;
        }
        if (!record || !visualObject(record.value) || !isVisualRevision(record.value.row))
          throw Error('invalid_visual_record');
        const candidate = record.value.row;
        if (!visible.has(candidate.runId)) continue;
        if (record.sessionId !== context.sessionId || key !== keyFor(candidate.runId))
          throw Error('invalid_visual_record');
        runId = candidate.runId;
        if (!matches(candidate)) continue;
        const row = await verified(record, context);
        if (row) rows.push(row);
      } catch (error) {
        // Do not silently reuse a missing version number during a model call.
        if ('request' in query || !runId) throw error;
        unavailable.push(runId);
      }
    }
    if (keys.length < limit) break;
    const key = keys.at(-1)!;
    if (key === cursor) throw Error('visual_history_unavailable');
    cursor = key;
    if (!('request' in query)) return { rows, unavailable, next: cursor };
  }
  return { rows, unavailable, next: null };
}
// Siblings in one model response cannot see each other's results. Dispatch
// can finish out of order, so use the original response order, not a race
// over the first persisted revision or a scan of the session transcript.
async function firstVisualCall(runtime: Runtime, ctx: ToolContext, runId: string) {
  const run = await runtime.getRun(runId);
  if (!run || run.sessionId !== ctx.sessionId || !run.isActive) throw Error('invalid_visual_run');
  const [command, tool] = await Promise.all([
    runtime.getCommand(run.originCommandId),
    runtime.getExecution(ctx.executionId),
  ]);
  if (
    !command ||
    command.sessionId !== ctx.sessionId ||
    command.originStoreId !== run.originStoreId ||
    !tool ||
    tool.kind !== 'tool' ||
    tool.runId !== runId ||
    tool.sessionId !== ctx.sessionId ||
    tool.originStoreId !== run.originStoreId ||
    tool.definitionId !== visualTool ||
    tool.definitionVersion !== '1' ||
    tool.authorization?.dispatched !== true ||
    !visualObject(tool.decisionSource) ||
    tool.decisionSource.kind !== 'model_decision' ||
    typeof tool.decisionSource.modelExecutionId !== 'string'
  )
    throw Error('invalid_visual_run');
  const model = await runtime.getExecution(tool.decisionSource.modelExecutionId);
  if (
    model?.kind !== 'model' ||
    model.status !== 'succeeded' ||
    model.modelDispatched !== true ||
    model.runId !== runId ||
    model.stepId !== tool.stepId ||
    model.sessionId !== ctx.sessionId ||
    model.originStoreId !== run.originStoreId ||
    !visualObject(model.result)
  )
    throw Error('invalid_visual_decision');
  const calls = model.result.modelOutput ? model.result.modelToolCalls : model.result.toolCalls;
  if (!Array.isArray(calls)) throw Error('invalid_visual_decision');
  const first = calls.find((call) => visualObject(call) && call.name === visualTool);
  return visualObject(first) && first.id === tool.callId;
}
async function execute(raw: Json, ctx: ToolContext, runtime: Runtime): Promise<ToolResult> {
  const { runId, signal, artifacts } = ctx;
  if (!runId || signal.aborted || !artifacts) return fail('当前会话无法保存设计。');
  const key = keyFor(runId);
  if (await ctx.records.get(key)) return fail('本轮已有设计，不能重复发布。');
  if (!(await firstVisualCall(runtime, ctx, runId)))
    return fail('一条回复只处理第一次可视化调用。请先查看该次结果。');
  const previous = await ctx.readDecisionToolResults?.(
    (e) => e.runId !== runId || e.status === 'succeeded',
  );
  const last = previous?.find(({ execution: e }) => e.runId === runId && e.status === 'succeeded')
    ?.execution.result;
  const guard = visualObject(last) && visualObject(last.details) ? last.details : null;
  if (guard?.kind === 'multiple_matches') return fail('有多份匹配，请向用户确认后再继续。');
  if (guard?.kind === 'compare') return fail('本轮只对比，不生成新稿。');
  let input: VisualInput;
  try {
    input = parseInput(raw);
    if (guard?.kind === 'no_match' && !sameTarget(parseInput(guard.request), input))
      return fail('没有匹配时不能换稿或改为新建，请和用户确认。');
  } catch {
    return fail(
      '参数不合法。每个来源只能出现一次。对比时 sources 需要一份 base 和一份 reference，changes 和 data 都填 []。',
    );
  }
  const { rows } = await readHistory(ctx, runtime, { request: input });
  signal.throwIfAborted();
  let next: ReturnType<typeof resolveVisual>;
  try {
    next = resolveVisual(input, rows, runId, sha(ctx.executionId).slice(0, 16));
  } catch (error) {
    return fail(
      '未发布。' +
        (error instanceof Error && Object.hasOwn(messages, error.message)
          ? messages[error.message]
          : '请核对来源、字段及取值，无法确定时请向用户澄清。'),
    );
  }
  const contentResult = JSON.stringify(next.response);
  if (next.kind !== 'published')
    return {
      outcome: 'succeeded',
      content: contentResult,
      details: next.kind === 'no_match' ? { kind: next.kind, request: raw } : { kind: next.kind },
    };
  const bytes = new TextEncoder().encode(JSON.stringify(next.row));
  const ref = await artifacts.publish({
    key: 'visual-state',
    mediaType: 'application/json',
    content: bytes,
  });
  if (
    ref.scope?.kind !== 'execution' ||
    ref.scope.id !== ctx.executionId ||
    ref.size !== String(bytes.length)
  )
    throw Error('invalid_visual_material');
  signal.throwIfAborted();
  // This is private backing data for the revision, not a general-purpose file
  // attachment. A top-level artifactRefs entry would be replayed as content_refs.
  await ctx.records.write({
    key,
    expectedRevision: null,
    contentType: visualType,
    contentVersion: 1,
    value: {
      executionId: ctx.executionId,
      row: next.row,
      reference: { ...ref, scope: { ...ref.scope } },
    },
  });
  signal.throwIfAborted();
  return {
    outcome: 'succeeded',
    content: contentResult,
    details: { kind: 'published', hash: sha(bytes), revisionId: next.row.id, materialId: ref.id },
  };
}

export function createVisualizeExtension(runtime: () => Runtime): Extension {
  return {
    id: visualOwner,
    version: '1',
    apiMajor: 1,
    records: [
      {
        contentType: visualType,
        contentVersion: 1,
        schema: {
          type: 'object',
          properties: {
            executionId: { type: 'string' },
            row: { type: 'object' },
            reference: { type: 'object' },
          },
          required: ['executionId', 'row', 'reference'],
          additionalProperties: false,
        },
      },
    ],
    tools: [
      {
        id: visualTool,
        version: '1',
        model: { name: visualTool, resultVersion: '1' },
        formatModelResult({ result }) {
          return result.content;
        },
        description,
        inputSchema,
        resources: { serial: { scope: 'session', key: 'visualize' } },
        async execute(input, context) {
          try {
            return await execute(input, context, runtime());
          } catch (error) {
            if (context.signal.aborted) throw error;
            return fail('设计稿读取或保存失败，本轮未发布。请重试。');
          }
        },
      },
    ],
    queries: [
      {
        id: visualHistory,
        version: '1',
        description: '读取本会话内已发布的交互设计。',
        inputSchema: {
          type: 'object',
          properties: { afterKey: { type: 'string', pattern: '^revision-[a-f0-9]{64}$' } },
          additionalProperties: false,
        },
        outputSchema: { type: 'array', items: { type: 'object' } },
        async execute(input, context) {
          const after =
            visualObject(input) && typeof input.afterKey === 'string' ? input.afterKey : undefined;
          const page = await readHistory(context, runtime(), { afterKey: after });
          return [
            {
              extensionId: visualOwner,
              contentType: visualType,
              contentVersion: 1,
              summary: '设计稿',
              payload: { sessionId: context.sessionId, ...page },
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      },
    ],
  };
}
