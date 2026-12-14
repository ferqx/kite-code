import type { Message } from '@kite-ai/client';
import { type VisualRevision, visualTool } from '@kite-ai/client/visualize';
import {
  ConversationActivityContext,
  InitialConversationPresentationContext,
  VisualViewer,
  type VisualViewerState,
} from '@kite-ai/ui/desktop';
import {
  type ContextType,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { NativeBridge, NativeSelection } from '../native-bridge';
import { nativeOutputRunId } from '../native-output-files';
import { nativeReadDeadline } from '../native-read-deadline';
import type { NativeToolMessageFact } from '../tool-messages-bridge';

type Retention = NonNullable<ContextType<typeof ConversationActivityContext>['retention']>;
type SavedVisuals = {
  scope: string;
  rows: VisualRevision[];
  memory: Map<string, VisualViewerState>;
  unregister: () => void;
};
type SessionVisuals = {
  storeId?: string;
  sessionId?: string;
  scope: string;
  visible: boolean;
  saved: WeakMap<Retention, SavedVisuals>;
  rows?: VisualRevision[];
  expected: Set<string>;
  memory?: Map<string, VisualViewerState>;
};
const VisualContext = createContext<SessionVisuals | undefined>(undefined);

export function VisualSession({
  selection,
  restoring,
  bridge,
  generation,
  historyEpoch,
  facts,
  messages,
  children,
}: {
  selection?: NativeSelection;
  restoring?: { storeId: string; sessionId: string };
  bridge?: NativeBridge;
  generation: number;
  historyEpoch: number;
  facts: readonly NativeToolMessageFact[];
  messages: ReadonlyMap<string, Message>;
  children: ReactNode;
}) {
  const storeId = selection?.storeId ?? restoring?.storeId,
    sessionId = selection?.session.id ?? restoring?.sessionId;
  const viewSelection = selection?.viewSelection ?? selection?.viewGeneration;
  // A new selection always needs its own read. Only the admitted conversation
  // tree may reuse a previous display while that read is in flight.
  const scope = JSON.stringify([generation, storeId, sessionId, historyEpoch]);
  const readScope = JSON.stringify([scope, viewSelection]);
  const [saved] = useState(() => new WeakMap<Retention, SavedVisuals>());
  const [history, setHistory] = useState<{
    scope: string;
    rows: VisualRevision[];
    memory?: Map<string, VisualViewerState>;
  }>();
  const loaded = useRef<string | undefined>(undefined);
  const expected = useMemo(() => {
    const runs = new Set<string>();
    if (!selection) return runs;
    const active = new Set(
      selection.runs.filter((r) => r.isActive || r.status !== 'completed').map((r) => r.id),
    );
    for (const fact of facts) {
      if (
        fact.definitionId !== visualTool ||
        fact.definitionVersion !== '1' ||
        fact.status !== 'succeeded'
      )
        continue;
      const message = messages.get(fact.messageId);
      if (message?.runId && !message.originMessage && !active.has(message.runId))
        runs.add(message.runId);
      const origin = message?.originMessage;
      if (
        selection.forkOrigin &&
        origin?.runId &&
        origin.storeId === selection.storeId &&
        origin.sessionId !== selection.session.id &&
        message?.sessionId === selection.session.id &&
        message.role === 'tool' &&
        message.sourceIds?.length === 1 &&
        message.sourceIds[0] === fact.executionId
      )
        runs.add(origin.runId);
    }
    for (const execution of selection.executions) {
      if (
        execution.definitionId === visualTool &&
        execution.kind === 'tool' &&
        execution.status === 'succeeded' &&
        execution.definitionVersion === '1' &&
        execution.runId &&
        !active.has(execution.runId)
      )
        runs.add(execution.runId);
    }
    return runs;
  }, [selection, facts, messages]);
  const revision = expected.size ? JSON.stringify([...expected].sort()) : '';
  const visible =
    !!sessionId &&
    !!storeId &&
    !!bridge &&
    !!selection &&
    !selection.session.parentSessionId &&
    (!selection.permissionUnavailable || selection.viewLoading) &&
    !selection.workspaceUnavailable &&
    selection.canReadExtensions === true;
  const available = !!visible && !selection?.viewLoading;
  useEffect(() => {
    if (!visible) {
      loaded.current = undefined;
      setHistory(undefined);
      return;
    }
    if (!available || !bridge || !sessionId || !storeId || viewSelection === undefined || !revision)
      return;
    const key = JSON.stringify([readScope, revision]);
    if (loaded.current === key) return;
    let disposed = false;
    async function read() {
      const rows: VisualRevision[] = [];
      const pages = new Set<string>();
      const ids = new Set<string>(),
        runs = new Set<string>();
      let afterKey: string | undefined;
      do {
        const result = await nativeReadDeadline(
          bridge!.request({
            method: 'visualize.history',
            generation,
            viewSelection: viewSelection!,
            historyEpoch,
            ...(afterKey ? { afterKey } : {}),
          }),
        );
        if (disposed) return;
        if (
          !result ||
          !('rows' in result) ||
          !('kind' in result) ||
          result.kind !== 'visualize.history' ||
          result.storeId !== storeId ||
          result.sessionId !== sessionId
        )
          throw Error('visual_history_changed');
        for (const row of result.rows) {
          if (ids.has(row.id) || runs.has(row.runId)) throw Error('visual_history_duplicate');
          ids.add(row.id);
          runs.add(row.runId);
          rows.push(row);
        }
        for (const id of result.unavailable) {
          if (runs.has(id)) throw Error('visual_history_duplicate');
          runs.add(id);
        }
        afterKey = result.next ?? undefined;
        if (afterKey && pages.has(afterKey)) throw Error('visual_history_cursor');
        if (afterKey) pages.add(afterKey);
      } while (afterKey);
      loaded.current = key;
      setHistory((previous) => ({
        scope: readScope,
        rows,
        memory: previous?.scope === readScope && previous.memory ? previous.memory : new Map(),
      }));
    }
    void read().catch(() => {
      if (!disposed) setHistory({ scope: readScope, rows: [] });
    });
    return () => {
      disposed = true;
    };
  }, [
    bridge,
    generation,
    viewSelection,
    historyEpoch,
    readScope,
    storeId,
    sessionId,
    available,
    visible,
    revision,
  ]);
  const current = visible && history?.scope === readScope ? history : undefined;
  const display = !!visible || (!selection && !!restoring && !!bridge);
  const value = useMemo<SessionVisuals>(
    () => ({
      storeId,
      sessionId,
      scope,
      visible: display,
      saved,
      expected,
      rows: current?.rows,
      memory: current?.memory,
    }),
    [storeId, sessionId, scope, display, saved, expected, current],
  );
  return <VisualContext.Provider value={value}>{children}</VisualContext.Provider>;
}

function displayRunId(turnId: string, context: SessionVisuals) {
  const { storeId, sessionId } = context;
  if (!storeId || !sessionId) return;
  const local = nativeOutputRunId(turnId, storeId, sessionId);
  if (local) return local;
  try {
    const value: unknown = JSON.parse(turnId);
    if (
      Array.isArray(value) &&
      value.length === 6 &&
      value[0] === 'sealed-run' &&
      value[1] === storeId &&
      value[2] === sessionId &&
      value[3] === storeId &&
      typeof value[4] === 'string' &&
      value[4] &&
      value[4] !== sessionId &&
      typeof value[5] === 'string'
    )
      return value[5];
  } catch {}
  return undefined;
}

export function VisualTurn({ turnId }: { turnId: string }) {
  const context = useContext(VisualContext);
  const { retention, localActive } = useContext(ConversationActivityContext);
  const hold = useContext(InitialConversationPresentationContext);
  const runId = context && displayRunId(turnId, context);
  const saved = retention && context?.saved.get(retention);
  const cached = context?.visible && saved?.scope === context.scope ? saved : undefined;
  const rows = context?.rows ?? (localActive ? cached?.rows : undefined);
  const memory = cached?.memory ?? context?.memory;
  const row = runId && rows?.find((v) => v.runId === runId);
  const waiting = runId && context?.visible && context.expected.has(runId) && !rows;
  useLayoutEffect(() => (waiting ? hold?.() : undefined), [waiting, hold]);

  // Register the shared version list once per retained conversation, not once
  // per turn. This cache never grants permission to issue a new read.
  useLayoutEffect(() => {
    if (!context || !runId || !retention || retention.isPaused()) return;
    const { saved, scope, visible, rows } = context;
    const previous = saved.get(retention);
    if (previous && (!visible || previous.scope !== scope || (rows && rows !== previous.rows))) {
      previous.unregister();
      saved.delete(retention);
    }
    if (!visible || !rows?.length || !memory || saved.has(retention)) return;
    const unregister = retention.retain({
      bytes: JSON.stringify(rows).length * 2,
      release: () => saved.delete(retention),
    });
    saved.set(retention, { scope, rows, memory, unregister });
  }, [context, runId, retention, memory]);

  if (!context?.visible || !runId) return null;
  // The original Tool receipt stays in the transcript if no preview can be verified.
  return row && rows ? (
    <VisualViewer
      key={JSON.stringify([context.scope, row.id])}
      current={row}
      rows={rows}
      memory={memory}
      writeImage={window.kiteNative?.writeClipboardImage}
    />
  ) : null;
}
