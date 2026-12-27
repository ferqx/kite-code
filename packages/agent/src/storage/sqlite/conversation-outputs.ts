import type { ConversationOutputPage } from '../../output-files';
import { AgentError, type RunRecord, type SessionRecord } from '../types';
import { readBackgroundExecutions } from './background-directory';
import type { SqliteOperations } from './operations';
import { readOpeningOutputPage } from './output-collection';

/** Bounded optional metadata inside the conversation window's existing SQLite transaction. */
export function readConversationOutputs(
  db: SqliteOperations,
  session: SessionRecord,
  storeId: string,
  subjectId: string,
  runs: readonly RunRecord[],
  includeReplyKeys = false,
): ConversationOutputPage[] {
  const visibleRuns = runs.filter((run) => run.sessionId === session.id).slice(-8);
  if (!visibleRuns.length) return [];
  const visibleIds = new Set(visibleRuns.map(({ id }) => id));
  const pages: ConversationOutputPage[] = [];
  const add = (source: Omit<ConversationOutputPage, 'items' | 'nextCursor'>) => {
    try {
      const page = readOpeningOutputPage(
        db,
        {
          expectedStoreId: storeId,
          subjectId,
          sessionId: source.sessionId,
          runId: source.runId,
          includeReplyKeys,
        },
        6,
      );
      if (page && (!source.child || page.items.length || page.nextCursor))
        pages.push({ ...source, ...page });
    } catch (error) {
      // The independent output reader can recover or report a rejected source.
      if (!(error instanceof AgentError || error instanceof SyntaxError)) throw error;
    }
  };
  for (const run of visibleRuns) add({ turnRunId: run.id, runId: run.id, sessionId: session.id });

  if (
    session.parentSessionId !== null ||
    !db.row(
      `SELECT 1 FROM session s JOIN extension_record d ON d.scope_id=s.id
       WHERE s.root_id=? AND s.id<>? AND s.delete_requested=0
         AND d.extension_id='builtin.files' AND d.scope_kind='session'
         AND ((d.key>='delivery/' AND d.key<'delivery0') OR
              (d.key>='output-operation/' AND d.key<'output-operation0')) LIMIT 1`,
      session.id,
      session.id,
    )
  )
    return pages;

  try {
    const { items } = readBackgroundExecutions(
      db,
      {
        expectedStoreId: storeId,
        subjectId,
        rootSessionId: session.id,
        projection: 'children',
        limit: 32,
      },
      [...new Set(visibleRuns.map((run) => run.rootWorkCommandId))],
    );
    const byChildRun = new Map(
      items.flatMap((item) => (item.childRun ? [[item.childRun.id, item] as const] : [])),
    );
    for (const item of items) {
      const { childRun, childSession, execution } = item;
      if (pages.length === 16) break;
      if (!childRun || !childSession || childSession.deletedAt !== null || !item.run) continue;
      // Retained nested children require an unbroken chain of exact Run/carrier pairs.
      let parent = item;
      const visited = new Set([childRun.id]);
      while (parent.session.id !== session.id) {
        const runId = parent.run?.id;
        const original = runId && byChildRun.get(runId);
        if (!original || visited.has(runId) || original.childSession?.id !== parent.session.id)
          break;
        visited.add(runId);
        parent = original;
      }
      if (parent.session.id !== session.id || !parent.run || !visibleIds.has(parent.run.id))
        continue;
      add({
        turnRunId: parent.run.id,
        sessionId: childSession.id,
        runId: childRun.id,
        child: { carrierExecutionId: execution.id, name: childSession.title || '子 Agent' },
      });
    }
  } catch (error) {
    if (!(error instanceof AgentError || error instanceof SyntaxError)) throw error;
  }
  return pages;
}
