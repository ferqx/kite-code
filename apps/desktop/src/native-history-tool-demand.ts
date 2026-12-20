import type { Message } from '@kite-ai/client';
import { completeRunReplies } from '@kite-ai/ui';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeHistoryWindow } from './native-history';
import { sameToolHistory } from './native-tool-facts';
import type { NativeRunFact, NativeToolExecution } from './tool-messages-bridge';

type History = {
  messages: readonly Message[];
  runs: readonly NativeRunFact[];
  resolvingRuns: boolean;
  sessionId: string | undefined;
  storeId: string | undefined;
  window?: NativeHistoryWindow;
  executions?: readonly NativeToolExecution[];
  needsShellContext: boolean;
};

const ordinaryReads = new Set([
  'files.read',
  'web.search',
  'web_fetch',
  'skills.load',
  'skills.search',
  'skills.resource',
]);

// Only defer presentation. Never use a model call as a verified tool result.
// Unknown legacy receipts may represent standalone content, so resolve them
// as soon as their owning row enters the virtual window.
export function historyToolDemand({
  messages,
  runs,
  resolvingRuns,
  sessionId,
  storeId,
  window,
  executions,
  needsShellContext,
}: History) {
  const demand = new Map<string, 'visible' | 'open' | 'run'>();
  if (!sessionId || !storeId) return demand;
  const local = runs.filter(
    (run) =>
      run.originStoreId === storeId &&
      run.sessionId === sessionId &&
      !run.transcriptExcluded &&
      !run.compressionReset &&
      !run.agentContinuationOf,
  );
  const observed = new Set(runs.map((run) => run.id));
  const receipts = new Map(window?.tools.map((fact) => [fact.messageId, fact]));
  const calls = new Map<string, Set<string>>();
  const foldable = (name: string) =>
    ordinaryReads.has(name) || (name === 'shell.execute' && !needsShellContext);
  const blocked = new Set<string>();
  const inputs = new Set<string>();
  for (const execution of executions ?? []) {
    if (
      execution.runId &&
      execution.kind === 'tool' &&
      (execution.status !== 'succeeded' || !foldable(execution.definitionId))
    )
      blocked.add(execution.runId);
  }
  for (const message of messages) {
    const id = message.runId;
    if (!id || message.sessionId !== sessionId || message.originMessage) continue;
    if (message.inputKind === 'interaction.answer' || message.inputKind === 'input.steer')
      blocked.add(id);
    if (message.role === 'user') inputs.add(id);
    if (message.agentMessage || message.agentResult || message.compression) blocked.add(id);
    for (const call of message.toolCalls ?? []) {
      if (!foldable(call.name)) blocked.add(id);
      const ids = calls.get(id) ?? new Set<string>();
      if (ids.has(call.id)) blocked.add(id);
      ids.add(call.id);
      calls.set(id, ids);
    }
    if (message.role !== 'tool') continue;
    const fact = receipts.get(message.id);
    if (
      message.status !== 'complete' ||
      message.sourceIds?.length !== 1 ||
      message.contentFormat === 'unsupported' ||
      (fact &&
        (fact.executionId !== message.sourceIds[0] ||
          fact.status !== 'succeeded' ||
          !foldable(fact.definitionId) ||
          fact.shellExecutionEnvironment ||
          fact.shellExecutionEnvironmentReset ||
          fact.shellSession ||
          fact.shellJobExecutionId))
    ) {
      blocked.add(id);
      continue;
    }
    const known = fact || (message.toolCallId && calls.get(id)?.has(message.toolCallId));
    if (!known && (!message.toolCallId || needsShellContext)) blocked.add(id);
    if (!known) demand.set(id, 'visible');
    else if (!demand.has(id)) demand.set(id, 'open');
  }
  if (!demand.size) return demand;
  const complete = new Set(
    [...completeRunReplies({ messages, runs: local, sessionId, copyScope: 'final' }).values()].map(
      (reply) => reply.runId,
    ),
  );
  for (const id of demand.keys()) {
    if (blocked.has(id) || !inputs.has(id)) demand.delete(id);
    else if (!observed.has(id) && resolvingRuns) demand.set(id, 'run');
    else if (!complete.has(id)) demand.delete(id);
  }
  return demand;
}

export function useHistoryToolDemand(scope: string, history: History) {
  const {
    messages,
    runs,
    resolvingRuns,
    sessionId,
    storeId,
    window,
    executions,
    needsShellContext,
  } = history;
  const stable = useRef(messages);
  if (!sameToolHistory(stable.current, messages)) stable.current = messages;
  const source = stable.current;
  const active = useRef({ scope, ids: new Set<string>() });
  useLayoutEffect(() => {
    if (active.current.scope !== scope) active.current = { scope, ids: new Set() };
    for (const run of runs) if (run.isActive) active.current.ids.add(run.id);
  }, [runs, scope]);
  const plan = useMemo(
    () =>
      historyToolDemand({
        messages: source,
        runs,
        resolvingRuns,
        sessionId,
        storeId,
        window,
        executions,
        needsShellContext,
      }),
    [source, runs, resolvingRuns, sessionId, storeId, window, executions, needsShellContext],
  );
  const [read, setRead] = useState<{ scope: string; ids: Set<string> }>();
  const request = useCallback(
    (ids: readonly string[]) => {
      setRead((previous) => {
        const current = previous?.scope === scope ? previous.ids : undefined;
        if (ids.every((id) => current?.has(id))) return previous;
        return { scope, ids: new Set([...(current ?? []), ...ids]) };
      });
    },
    [scope],
  );
  return useMemo(() => {
    const turns = new Map<string, 'open' | 'visible'>();
    const omitted = new Set<string>();
    for (const [runId, mode] of plan) {
      if (active.current.scope === scope && active.current.ids.has(runId)) continue;
      const turnId = JSON.stringify(['native-run', storeId, sessionId, runId]);
      if (read?.scope === scope && read.ids.has(turnId)) continue;
      if (mode !== 'run') turns.set(turnId, mode);
      omitted.add(runId);
    }
    const include = (message: Message) =>
      message.role !== 'tool' ||
      !message.runId ||
      !!message.originMessage ||
      message.sessionId !== sessionId ||
      !omitted.has(message.runId);
    return {
      disclosure: turns.size ? { turns, request } : undefined,
      include,
      hasOmitted: omitted.size > 0,
      messages: omitted.size ? source.filter(include) : source,
    };
  }, [plan, read, scope, source, sessionId, storeId, request]);
}
