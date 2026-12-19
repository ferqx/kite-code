import { createHash } from 'node:crypto';
import { type AgentRuntime, readExecutionToolOwner } from '@kite-ai/agent';
import {
  isVisualRevision,
  isVisualTemplate,
  type VisualTemplate,
  visualObject,
  visualOwner,
  visualTool,
} from '@kite-ai/client/visualize';

export type VisualRuntime = Pick<
  AgentRuntime,
  | 'getSession'
  | 'getSessionState'
  | 'readConversationWindow'
  | 'listSessionHistoryEntries'
  | 'getRun'
  | 'getCommand'
  | 'getExecution'
  | 'readArtifact'
>;

export type ForkPublication = {
  storeId: string;
  subjectId: string;
  sessionId: string;
  runId: string;
  executionId: string;
};

// A Fork copies messages, not the original extension's execution authority.
// Only pair a copied tool receipt with a sealed final reply from that same run.
// The requested source is never supplied by the renderer or the model.
export async function forkPublications(
  runtime: Pick<VisualRuntime, 'getSessionState' | 'readConversationWindow' | 'getExecution'>,
  sessionId: string,
  scope: Readonly<{ storeId: string; subjectId: string }>,
  selection: string,
) {
  const view = await runtime.getSessionState(sessionId);
  if (!view.forkOrigin) return [];
  const { storeId, session, forkOrigin } = view;
  const { subjectId } = scope;
  if (
    storeId !== scope.storeId ||
    session.id !== sessionId ||
    session.contextSelectionId !== selection ||
    session.parentSessionId
  )
    throw Error('visual_history_changed');
  const replies = new Set<string>();
  const tools = new Map<string, ForkPublication>();
  let beforeSeq: string | undefined;
  for (;;) {
    const page = await runtime.readConversationWindow({
      expectedStoreId: storeId,
      sessionId,
      contextSelectionId: selection,
      upperSeq: forkOrigin.sourceUpperSeq,
      beforeSeq,
      limit: 128,
      messageSubjectId: subjectId,
    });
    const origins = new Map(page.origins?.map((m) => [m.id, m]));
    const executions = new Map([...page.tools, ...page.deferredTools].map((e) => [e.id, e]));
    for (const message of page.messages) {
      const origin = origins.get(message.id);
      if (
        !origin ||
        'unsupported' in origin ||
        origin.storeId !== storeId ||
        !origin.message.runId ||
        origin.message.sessionId === sessionId ||
        message.sessionId !== sessionId ||
        message.status !== 'complete' ||
        message.runId !== null
      )
        continue;
      const { sessionId: original, runId } = origin.message;
      const key = JSON.stringify([original, runId]);
      if (message.role === 'assistant' && origin.completedReply) replies.add(key);
      if (message.role !== 'tool' || message.sourceIds?.length !== 1) continue;
      const tool = executions.get(message.sourceIds[0]!);
      if (
        !tool ||
        tool.definitionId !== visualTool ||
        tool.definitionVersion !== '1' ||
        tool.kind !== 'tool' ||
        tool.status !== 'succeeded' ||
        tool.originStoreId !== storeId ||
        tool.sessionId !== original ||
        tool.runId !== runId
      )
        continue;
      const execution = tool.result ? tool : await runtime.getExecution(tool.id);
      if (
        !execution ||
        !visualObject(execution.result) ||
        !visualObject(execution.result.details) ||
        execution.result.details.kind !== 'published'
      )
        continue;
      if (tools.has(key)) throw Error('visual_history_duplicate');
      tools.set(key, { storeId, subjectId, sessionId: original, runId, executionId: tool.id });
    }
    if (!page.hasEarlier) break;
    const first = page.messages.at(-1)?.seq;
    if (!first || (beforeSeq && BigInt(first) >= BigInt(beforeSeq)))
      throw Error('visual_history_cursor');
    beforeSeq = first;
  }
  return [...tools].flatMap(([key, source]) => (replies.has(key) ? [source] : []));
}

// Forks retain the original execution and immutable artifact, not a new
// namespace record. Never interpret the human-visible tool text as a design.
export async function readForkRevision(
  runtime: VisualRuntime,
  source: ForkPublication,
  matches?: (candidate: { template: VisualTemplate; title?: string }) => boolean,
) {
  const run = await runtime.getRun(source.runId);
  if (
    !run ||
    run.sessionId !== source.sessionId ||
    run.originStoreId !== source.storeId ||
    run.isActive ||
    run.status !== 'completed'
  )
    throw Error('invalid_visual_run');
  const execution = await runtime.getExecution(source.executionId);
  if (
    !execution ||
    execution.sessionId !== source.sessionId ||
    execution.originStoreId !== source.storeId ||
    execution.runId !== source.runId ||
    execution.kind !== 'tool' ||
    execution.definitionId !== visualTool ||
    execution.definitionVersion !== '1' ||
    execution.status !== 'succeeded' ||
    !execution.authorization?.dispatched ||
    (await readExecutionToolOwner(runtime, execution)) !== visualOwner
  )
    throw Error('invalid_visual_execution');
  const result = execution.result;
  if (
    !visualObject(result) ||
    !visualObject(result.details) ||
    result.details.kind !== 'published' ||
    typeof result.details.materialId !== 'string' ||
    typeof result.details.hash !== 'string' ||
    result.details.revisionId !==
      createHash('sha256').update(execution.id).digest('hex').slice(0, 16)
  )
    throw Error('invalid_visual_execution');
  // Only a verified original call can rule out a material before opening it.
  // A revision may omit its base's name, so unknown names must stay in scope.
  const input = execution.input;
  if (!visualObject(input) || !isVisualTemplate(input.template))
    throw Error('invalid_visual_execution');
  const title =
    input.intent === 'create' && typeof input.title === 'string' ? input.title : undefined;
  if (matches && !matches({ template: input.template, title })) return;
  const { reference, content } = await runtime.readArtifact({
    expectedStoreId: source.storeId,
    subjectId: source.subjectId,
    sessionId: source.sessionId,
    refId: result.details.materialId,
    scope: { kind: 'execution', id: execution.id },
  });
  if (
    reference.id !== result.details.materialId ||
    reference.mediaType !== 'application/json' ||
    reference.storeId !== source.storeId ||
    reference.sessionId !== source.sessionId ||
    reference.subjectId !== source.subjectId ||
    reference.scope.kind !== 'execution' ||
    reference.scope.id !== execution.id ||
    content.length > 16384 ||
    reference.size !== String(content.length) ||
    createHash('sha256').update(content).digest('hex') !== result.details.hash
  )
    throw Error('invalid_visual_material');
  const row: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content));
  if (
    !isVisualRevision(row) ||
    row.runId !== source.runId ||
    row.id !== result.details.revisionId ||
    row.template !== input.template ||
    (title !== undefined && row.title !== title)
  )
    throw Error('invalid_visual_material');
  return row;
}
