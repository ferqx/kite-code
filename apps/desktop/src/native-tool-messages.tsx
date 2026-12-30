import type { Execution, Message } from '@kite-ai/client';
import {
  type Message as DesktopMessage,
  ToolRow,
  useDesktopDiagnostics,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useMemo, useRef, useState } from 'react';
import { latestSessionShellEnvironmentFact } from './desktop/session-execution-environment';
import { nativeLiveAgentWaitDispatchIds } from './native-agent-activity';
import type { NativeBridge, NativeResult, NativeSelection } from './native-bridge';
import { NativeDisplayCache, sameNativeDisplayValue } from './native-display-cache';
import type { NativeHistoryWindow } from './native-history';
import { historyPublication } from './native-history-publication';
import { nativeReadDeadline } from './native-read-deadline';
import {
  emptyToolFacts,
  groupNativeToolMessages,
  indexModelSources,
  liveToolMessages,
  modelSourceScope,
  previousModel,
  sameToolHistory,
  sameToolReceipt,
  shellCallCompatible,
  shellInputMissing,
  toolInputRevision,
  withoutToolInput,
} from './native-tool-facts';
import type { NativeToolExecution, NativeToolMessageFact } from './tool-messages-bridge';
import {
  nativeAgentWaitHasEmptyInput,
  nativeShellCommandChunkBytes,
  nativeShellJobMatches,
} from './tool-messages-bridge';

/** Admit whole tool rows independently; a pending sibling never hides a complete one. */
export function completeNativeToolMessages(
  messages: readonly DesktopMessage[],
  facts: readonly NativeToolMessageFact[],
  pendingMessageIds?: ReadonlySet<string>,
): DesktopMessage[] {
  const complete = new Set(
    facts
      .filter((fact) => !fact.inputPending && !pendingMessageIds?.has(fact.messageId))
      .map((fact) => fact.messageId),
  );
  return messages.filter((message) => message.role !== 'tool' || complete.has(message.id));
}

export function nativeLiveToolPresentationReady(
  entry: {
    message: DesktopMessage;
    execution: NativeToolExecution & Partial<Pick<Execution, 'toolInput'>>;
  },
  facts: readonly NativeToolMessageFact[],
): boolean {
  const { message, execution } = entry;
  if (
    message.toolName === 'wait_agent_events' &&
    execution.kind === 'tool' &&
    execution.definitionId === 'task.events' &&
    execution.definitionVersion === '1' &&
    nativeAgentWaitHasEmptyInput(execution.toolInput) &&
    !message.settled &&
    !message.approval &&
    !message.toolStopping
  )
    return nativeLiveAgentWaitDispatchIds(execution) !== undefined;
  if (!message.shell) return execution.inputReady === true || execution.toolInput !== undefined;
  return facts.some(
    (fact) =>
      fact.messageId === entry.message.id &&
      fact.executionId === entry.execution.id &&
      !fact.inputPending &&
      fact.shellInput !== undefined &&
      fact.shellInput.commandNextOffset == null,
  );
}

// Only a verified, contiguous partial command can keep the previous row.
// A missing or conflicting original input must still revoke it immediately.
const commandPrefixes = new WeakMap<NativeToolMessageFact, string>();
function continuesCommand(prior: NativeToolMessageFact, next: NativeToolMessageFact) {
  const input = next.shellInput;
  const prefix =
    commandPrefixes.get(next) ??
    (!next.inputPending && input?.commandOffset === 0 && input.commandNextOffset
      ? input.command
      : undefined);
  return (
    !!prefix &&
    prior.executionId === next.executionId &&
    prior.definitionId === next.definitionId &&
    prior.definitionVersion === next.definitionVersion &&
    prior.resultRevision === next.resultRevision &&
    prior.status === next.status &&
    prior.shellInput?.operation === input?.operation &&
    prior.shellInput?.shellId === input?.shellId &&
    prior.shellInput?.commandNextOffset === null &&
    prior.shellInput.command?.startsWith(prefix)
  );
}

type CompleteToolPresentation = {
  message: DesktopMessage;
  rendered?: DesktopMessage;
  fact?: NativeToolMessageFact;
  agentWaitDispatchIds?: readonly string[];
};

function withImageGenerationClock(message: DesktopMessage, prior?: DesktopMessage): DesktopMessage {
  if (message.toolName !== 'generate_image') return message;
  // Only the scoped live row can start the estimate. Keep its origin while a
  // successful execution waits for the saved PNG, even across a view refresh.
  const observedAt = prior?.imageGenerationObservedAt;
  if (message.status === 'completed' && observedAt !== undefined)
    return { ...message, imageGenerationObservedAt: observedAt };
  if (message.status !== 'running' || !message.dispatchCommitted) return message;
  if (observedAt === undefined && (message.executionUnconfirmed || message.toolStopping))
    return message;
  return { ...message, imageGenerationObservedAt: observedAt ?? performance.now() };
}

/** Retain only previously complete, exact-identity rows while replacement metadata loads. */
export class NativeToolPresentation {
  private scope: string | undefined;
  private complete = new Map<string, CompleteToolPresentation>();
  private liveOrder = new Map<string, number>();
  private nextLiveOrder = 0;
  private started = new Map<string, number>();
  private nextStart = 0;
  private readonly cached = new NativeDisplayCache<{
    complete: readonly [string, CompleteToolPresentation][];
    liveOrder: readonly string[];
    started: readonly [string, number][];
  }>();
  private savedRows?: {
    sources: readonly DesktopMessage[];
    facts: readonly NativeToolMessageFact[];
    result: DesktopMessage[];
  };
  private boundary: string | undefined;
  private bridge: unknown;

  /** Previously admitted display facts only, never a fresh read or control capability. */
  retainedFact(message: DesktopMessage): NativeToolMessageFact | undefined {
    const prior = this.complete.get(message.presentationKey ?? message.id);
    return prior?.message.id === message.id ? prior.fact : undefined;
  }

  pendingTurns(
    messages: readonly DesktopMessage[],
    presented: readonly DesktopMessage[],
    pendingMessageIds?: ReadonlySet<string>,
  ) {
    if (!pendingMessageIds?.size) return undefined;
    const admitted = new Set(
      presented.flatMap((row) =>
        !pendingMessageIds.has(row.id) || this.retainedFact(row)
          ? [row.presentationKey ?? row.id]
          : [],
      ),
    );
    return new Set(
      messages.flatMap((row) =>
        row.turnId && pendingMessageIds.has(row.id) && !admitted.has(row.presentationKey ?? row.id)
          ? [row.turnId]
          : [],
      ),
    );
  }

  retainsLiveRow(message: DesktopMessage) {
    return (
      message.executionUnconfirmed === true &&
      message.id.startsWith('native-execution:') &&
      this.complete.get(message.presentationKey ?? message.id)?.message.id === message.id
    );
  }

  retainedAgentWaitDispatchIds(message: DesktopMessage) {
    if (!message.presentationKey) return undefined;
    const retained = this.complete.get(message.presentationKey);
    return message.executionUnconfirmed ||
      ((message.toolStopping || message.status === 'cancelled') &&
        retained?.message.id === message.id)
      ? retained?.agentWaitDispatchIds
      : undefined;
  }

  project(
    scope: string,
    messages: readonly DesktopMessage[],
    facts: readonly NativeToolMessageFact[],
    live: readonly {
      message: DesktopMessage;
      execution: NativeToolExecution & Partial<Pick<Execution, 'toolInput'>>;
    }[],
    boundary?: { bridge: unknown; key: string },
    pendingMessageIds?: ReadonlySet<string>,
    creationKeys?: ReadonlySet<string>,
    { showPendingReceipts = false }: { showPendingReceipts?: boolean } = {},
  ): DesktopMessage[] {
    if (boundary && (boundary.bridge !== this.bridge || boundary.key !== this.boundary)) {
      this.bridge = boundary.bridge;
      this.boundary = boundary.key;
      this.savedRows = undefined;
      this.cached.clear();
      this.complete.clear();
      this.scope = undefined;
    }
    if (this.scope !== scope) {
      this.savedRows = undefined;
      this.scope = scope;
      const saved = this.cached.get(scope);
      this.complete = new Map(saved?.complete);
      this.liveOrder = new Map(saved?.liveOrder.map((key, index) => [key, index]));
      this.nextLiveOrder = this.liveOrder.size;
      this.started = new Map(saved?.started);
      this.nextStart = 0;
      for (const order of this.started.values()) this.nextStart = Math.max(this.nextStart, order);
    }
    // A View refresh can carry only new cursor/usage observations. Only reuse
    // fully settled receipt rows, with no live, pending or creation membership.
    const saved = this.savedRows;
    const reusable =
      !live.length && !pendingMessageIds?.size && !creationKeys?.size && facts.length > 0;
    if (
      reusable &&
      saved &&
      saved.facts.length === facts.length &&
      saved.sources.length === messages.length &&
      facts.every((fact, i) => fact === saved.facts[i]) &&
      messages.every((message, i) => message === saved.sources[i])
    )
      return saved.result.slice();
    this.savedRows = undefined;
    let snapshotDirty = false;
    const remember = (
      key: string,
      value: CompleteToolPresentation,
      previous: CompleteToolPresentation | undefined,
    ) => {
      if (
        previous &&
        previous.fact === value.fact &&
        sameNativeDisplayValue(previous.message, value.message) &&
        sameNativeDisplayValue(previous.rendered, value.rendered) &&
        sameNativeDisplayValue(previous.agentWaitDispatchIds, value.agentWaitDispatchIds)
      )
        return;
      this.complete.set(key, value);
      snapshotDirty = true;
    };
    const factsByMessage = new Map<string, NativeToolMessageFact[]>();
    const complete = new Map<string, NativeToolMessageFact>();
    const pendingExecutions = new Set<string>();
    for (const fact of facts) {
      const group = factsByMessage.get(fact.messageId);
      if (group) group.push(fact);
      else factsByMessage.set(fact.messageId, [fact]);
      if (fact.inputPending) pendingExecutions.add(fact.executionId);
      else if (!complete.has(fact.messageId)) complete.set(fact.messageId, fact);
    }
    const liveById = new Map(live.map((entry) => [entry.message.id, entry]));
    for (const { message, execution } of live) {
      if (execution.status !== 'running' || execution.authorization?.dispatched === false) continue;
      const key = message.presentationKey ?? message.id;
      if (!this.started.has(key)) {
        this.started.set(key, ++this.nextStart);
        snapshotDirty = true;
      }
    }
    const keep = new Set<string>();
    const result = [...messages, ...live.map((entry) => entry.message)].flatMap((source) => {
      if (source.role !== 'tool') return [source];
      const key = source.presentationKey ?? source.id;
      keep.add(key);
      const entry = liveById.get(source.id);
      if (entry && !this.liveOrder.has(key)) {
        this.liveOrder.set(key, this.nextLiveOrder++);
        snapshotDirty = true;
      }
      const previous = this.complete.get(key);
      const message = entry ? withImageGenerationClock(source, previous?.message) : source;
      const replacements = factsByMessage.get(message.id);
      const assembling =
        !entry &&
        previous?.fact &&
        replacements?.length === 1 &&
        continuesCommand(previous.fact, replacements[0]!);
      const ready = entry
        ? (message.toolName === 'generate_image' &&
            (message.settled || message.imageGenerationObservedAt !== undefined) &&
            previous?.message.toolName === message.toolName &&
            previous?.message.id === message.id) ||
          nativeLiveToolPresentationReady(entry, factsByMessage.get(message.id) ?? [])
        : !assembling && complete.has(message.id);
      if (ready) {
        const fact = complete.get(message.id);
        // The Store stops issuing live wait targets when cancellation is requested.
        // A prior confirmation still describes the original stopped Tool in this window.
        const retainedWait = entry
          ? (message.toolStopping || message.executionUnconfirmed) &&
            previous?.message.id === message.id
          : fact?.status === 'cancelled' &&
            fact.definitionId === 'task.events' &&
            fact.definitionVersion === '1' &&
            !fact.agentWaitDispatchIds &&
            (previous?.message.id === message.id ||
              previous?.message.id === `native-execution:${fact.executionId}`);
        const started = this.started.get(key);
        const rendered = started === undefined ? message : { ...message, toolStartOrder: started };
        const previousRendered = previous?.rendered ?? previous?.message;
        const stable =
          !entry &&
          message.settled &&
          fact &&
          fact.status !== 'outcome_unknown' &&
          previous?.fact === fact &&
          previousRendered &&
          sameNativeDisplayValue(previousRendered, rendered)
            ? previousRendered
            : rendered;
        remember(
          key,
          {
            message:
              started === undefined
                ? stable
                : previous && stable === previousRendered
                  ? previous.message
                  : message,
            ...(started !== undefined ? { rendered: stable } : {}),
            fact,
            agentWaitDispatchIds:
              (entry && nativeLiveAgentWaitDispatchIds(entry.execution)) ??
              (retainedWait ? previous?.agentWaitDispatchIds : undefined),
          },
          previous,
        );
        return [stable];
      }
      const prior = previous?.message;
      if (
        entry &&
        prior?.id === message.id &&
        previous?.agentWaitDispatchIds !== undefined &&
        (message.settled || message.executionUnconfirmed)
      ) {
        // View can retire the scoped input before the original receipt is readable.
        const retained = { ...message, executionUnconfirmed: true, toolStopping: false };
        remember(key, { ...previous, message: retained }, previous);
        return [retained];
      }
      if (
        !entry &&
        message.presentationKey &&
        prior?.id.startsWith('native-execution:') &&
        pendingMessageIds?.has(message.id)
      ) {
        // The receipt owns the same execution, but its input may span multiple pages.
        // Keep the previously verified row mounted until the complete receipt takes over.
        return [{ ...prior, executionUnconfirmed: true, toolStopping: false }];
      }
      if (
        !entry &&
        message.settled &&
        prior?.settled &&
        prior.id === message.id &&
        previous?.fact &&
        (!replacements || assembling)
      ) {
        // An already confirmed receipt keeps its display as well as its fact
        // when the scoped reader temporarily has no replacement.
        const retained = previous.rendered ?? prior;
        return [
          {
            ...retained,
            turnId: message.turnId,
            presentationGroupId: message.presentationGroupId,
            executionUnconfirmed: true,
            retainedVerifiedReceipt: true as const,
          },
        ];
      }
      // Creation membership is independently verified by the View or original
      // Model batch. Preserve its slot while the request or receipt is read.
      if (message.turnId && (message.toolName === 'spawn_agent' || creationKeys?.has(key)))
        return entry
          ? [message]
          : [
              {
                ...message,
                toolName: 'spawn_agent',
                presentation: 'standalone' as const,
                title: displayText('activity', 'createSubagent'),
                text: '',
                status: undefined,
                executionUnconfirmed: true,
              },
            ];
      const pending =
        factsByMessage.get(message.id)?.some((fact) => fact.inputPending) ||
        (entry && pendingExecutions.has(entry.execution.id));
      if (!entry && !prior && showPendingReceipts && pendingMessageIds?.has(message.id)) {
        // The saved receipt already owns its place and disclosure. Its typed
        // result will replace the pending details under the same presentation key.
        return [{ ...message, text: '', status: undefined, executionUnconfirmed: true }];
      }
      if (pending) {
        if (this.complete.delete(key)) snapshotDirty = true;
        return [];
      }
      if (entry) {
        if (this.complete.delete(key)) snapshotDirty = true;
        return [];
      }
      if (!prior) return [];
      return [
        {
          ...prior,
          id: message.id,
          turnId: message.turnId,
          presentationGroupId: message.presentationGroupId,
          settled: message.settled,
          status: prior.settled ? prior.status : undefined,
          executionUnconfirmed: true,
        },
      ];
    });
    for (const key of this.complete.keys())
      if (!keep.has(key) && this.complete.delete(key)) snapshotDirty = true;
    for (const key of this.liveOrder.keys())
      if (!keep.has(key) && this.liveOrder.delete(key)) snapshotDirty = true;
    for (const key of this.started.keys())
      if (!keep.has(key) && this.started.delete(key)) snapshotDirty = true;
    // Preserve observed live tool order through receipt handoff. Archived
    // tools use their persisted positions, regardless of the page read order.
    const positions: { key: string | undefined; indices: number[] }[] = [];
    if (this.liveOrder.size)
      groupNativeToolMessages(result).forEach((message, index) => {
        if (message.role !== 'tool') return;
        // Even an archived tool from another turn separates the two live groups.
        const key = message.presentationGroupId;
        if (positions.at(-1)?.key !== key) positions.push({ key, indices: [] });
        if (key && this.liveOrder.has(message.presentationKey ?? message.id))
          positions.at(-1)!.indices.push(index);
      });
    for (const { indices } of positions) {
      if (indices.length < 2) continue;
      const tools = indices
        .map((index) => result[index]!)
        .sort(
          (left, right) =>
            this.liveOrder.get(left.presentationKey ?? left.id)! -
            this.liveOrder.get(right.presentationKey ?? right.id)!,
        );
      indices.forEach((index, offset) => {
        result[index] = tools[offset]!;
      });
    }
    // Charge only a changed tool snapshot while its view is active. Returning
    // to a settled view restores that snapshot without remeasuring its neighbour.
    if (snapshotDirty)
      this.cached.set(scope, {
        complete: [...this.complete],
        liveOrder: [...this.liveOrder.keys()],
        started: [...this.started],
      });
    if (
      reusable &&
      result.length === messages.length &&
      result.every(
        (row) =>
          row.role !== 'tool' || (row.settled && !row.executionUnconfirmed && complete.has(row.id)),
      )
    )
      this.savedRows = { sources: messages.slice(), facts: facts.slice(), result: result.slice() };
    return result;
  }
}
export function NativeLiveToolMessage({
  message,
  execution,
  unavailable,
}: {
  message: DesktopMessage;
  execution: NativeToolExecution;
  unavailable: boolean;
}) {
  const uiText = useTranslation('activity');

  const diagnostics = useDesktopDiagnostics();
  return (
    <>
      <ToolRow message={message} />
      {!message.executionUnconfirmed && execution.cancelRequestedAt !== null ? (
        <p role="status">{uiText('stopRequestedWaitingForTheResult')}</p>
      ) : unavailable && diagnostics ? (
        <p role="status">{uiText('lastConfirmedState')}</p>
      ) : null}
    </>
  );
}

function useNativeLiveToolInputs({
  bridge,
  generation,
  selection,
  messages,
  historyEpoch,
  retryRevision,
  suspended,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  messages: readonly Message[];
  historyEpoch: number;
  retryRevision: number;
  suspended: boolean;
}) {
  const scope = JSON.stringify([
    generation,
    selection?.storeId,
    selection?.session.id,
    selection?.viewSelection ?? selection?.viewGeneration,
    historyEpoch,
  ]);
  const targets = liveToolMessages(selection, messages).filter(
    (item) =>
      !!item.message.shell ||
      (!item.execution.mcpDisplay &&
        /^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/.test(item.execution.definitionId)),
  );
  const identity = JSON.stringify(
    targets.map(({ execution }) => [
      execution.id,
      execution.runId,
      execution.originStoreId,
      execution.sessionId,
      execution.definitionId,
      execution.definitionVersion,
      selection?.executions.find((item) => item.id === execution.id)?.toolCallId,
    ]),
  );
  const cache = useRef({
    scope,
    retryRevision,
    failed: false,
    facts: new Map<string, NativeToolMessageFact | undefined>(),
    commandPending: new Set<string>(),
    keys: new Map<string, string>(),
  });
  const [state, setState] = useState<{
    scope: string;
    facts: NativeToolMessageFact[];
    error?: string;
  }>({
    scope,
    facts: [],
  });
  const available = !!selection && !suspended && !selection.permissionUnavailable;
  const latest = useRef({ selection, targets, generation, historyEpoch });
  latest.current = { selection, targets, generation, historyEpoch };
  useEffect(() => {
    const { selection, targets, generation, historyEpoch } = latest.current;
    if (cache.current.scope !== scope || cache.current.retryRevision !== retryRevision)
      cache.current = {
        scope,
        retryRevision,
        failed: false,
        facts: new Map(),
        commandPending: new Set(),
        keys: new Map(),
      };
    const current = cache.current;
    const publish = () =>
      setState({
        scope,
        facts: [...current.facts.values()].flatMap((fact) => (fact ? [fact] : [])),
        error: current.failed
          ? displayText('activity', 'someToolStatesCouldNotBeVerified')
          : undefined,
      });
    if (!bridge || !selection || !available) return;
    if (identity === '[]') {
      publish();
      return;
    }
    let active = true,
      readId: string | undefined;
    const { storeId, session } = selection;
    const viewSelection = selection.viewSelection ?? selection.viewGeneration;
    const key = (execution: NativeToolExecution) =>
      JSON.stringify([
        execution.id,
        execution.originStoreId,
        execution.sessionId,
        execution.runId,
        execution.definitionId,
        execution.definitionVersion,
        selection.executions.find((item) => item.id === execution.id)?.toolCallId,
      ]);
    // A changed target list cancels this effect and discards its local fragments.
    // Restart incomplete commands at offset zero; complete siblings stay cached.
    const pending = targets.filter(
      (target) =>
        !current.facts.has(target.execution.id) ||
        current.commandPending.has(target.execution.id) ||
        current.keys.get(target.execution.id) !== key(target.execution),
    );
    void (async () => {
      for (let index = 0; index < pending.length; index += 32) {
        let batch = pending.slice(index, index + 32);
        const commands = new Map<string, string>();
        let commandOffsets: Record<string, number> | undefined;
        try {
          do {
            readId = crypto.randomUUID();
            const page: NativeResult = await nativeReadDeadline(
              bridge.request({
                method: 'toolMessages.list',
                generation,
                viewSelection,
                historyEpoch,
                readId,
                messageIds: [],
                executionIds: batch.map((item) => item.execution.id),
                ...(commandOffsets ? { commandOffsets } : {}),
              }),
            );
            if (!active) return;
            if (
              !page ||
              !('kind' in page) ||
              !('entries' in page) ||
              page.kind !== 'toolMessages.page' ||
              page.readId !== readId ||
              page.scope.generation !== generation ||
              page.scope.storeId !== storeId ||
              page.scope.sessionId !== session.id ||
              page.scope.workspaceId !== session.workspaceId ||
              page.scope.viewSelection !== viewSelection ||
              page.scope.historyEpoch !== historyEpoch ||
              new Set(page.entries.map((fact) => fact.executionId)).size !== page.entries.length ||
              page.entries.some(
                (fact) =>
                  !batch.some(
                    ({ execution }) =>
                      fact.executionId === execution.id &&
                      fact.messageId === `native-execution:${execution.id}` &&
                      fact.definitionId === execution.definitionId &&
                      fact.definitionVersion === execution.definitionVersion &&
                      fact.inputSource?.storeId === storeId &&
                      fact.inputSource.sessionId === session.id &&
                      fact.inputSource.runId === execution.runId,
                  ),
              )
            )
              throw Error('tool_message_identity_mismatch');
            const next: Record<string, number> = {};
            for (const item of batch) {
              const id = item.execution.id;
              let fact = page.entries.find((entry) => entry.executionId === id);
              const input = fact?.shellInput;
              if (input?.command !== undefined) {
                const offset = commandOffsets?.[fact!.messageId] ?? 0;
                if (
                  input.commandOffset !== offset ||
                  new TextEncoder().encode(JSON.stringify(input.command)).length >
                    nativeShellCommandChunkBytes + 2 ||
                  (input.commandNextOffset !== null &&
                    (input.commandNextOffset !== offset + input.command.length ||
                      !input.command.length))
                )
                  throw Error('tool_message_command_offset_invalid');
                const command = (commands.get(id) ?? '') + input.command;
                if (command.length > 524288) throw Error('tool_message_command_offset_invalid');
                commands.set(id, command);
                if (input.commandNextOffset !== null) {
                  next[fact!.messageId] = input.commandNextOffset!;
                  fact = {
                    ...fact!,
                    inputPending: true,
                    shellInput: { operation: input.operation, shellId: input.shellId },
                  };
                } else fact = { ...fact!, shellInput: { ...input, command, commandOffset: 0 } };
              } else if (commandOffsets?.[`native-execution:${id}`] !== undefined)
                throw Error('tool_message_command_offset_invalid');
              current.facts.set(id, fact);
              if (Object.hasOwn(next, `native-execution:${id}`)) current.commandPending.add(id);
              else current.commandPending.delete(id);
              current.keys.set(id, key(item.execution));
            }
            publish();
            commandOffsets = next;
            batch = batch.filter((item) =>
              Object.hasOwn(next, `native-execution:${item.execution.id}`),
            );
          } while (batch.length && active);
        } catch {
          if (!active) return;
          current.failed = true;
          for (const item of batch) {
            current.commandPending.delete(item.execution.id);
            if (
              !current.facts.has(item.execution.id) ||
              current.keys.get(item.execution.id) !== key(item.execution)
            )
              current.facts.set(item.execution.id, undefined);
            current.keys.set(item.execution.id, key(item.execution));
          }
          publish();
        }
      }
    })();
    publish();
    return () => {
      active = false;
      if (readId)
        void bridge.request({ method: 'toolMessages.close', generation, readId }).catch(() => {});
    };
  }, [bridge, scope, identity, retryRevision, available]);
  return state.scope === scope
    ? { facts: state.facts, error: state.error }
    : { facts: emptyToolFacts };
}

/** Saved transcript facts do not grant a current-view checkout binding. */
function needsCurrentCheckout(fact: NativeToolMessageFact, activityMessageId?: string) {
  return (
    (fact.messageId === activityMessageId && !!fact.shellExecutionEnvironment) ||
    (fact.status === 'succeeded' && ['files.write', 'files.edit'].includes(fact.definitionId))
  );
}

/** Exact history metadata, including receipts beyond the bounded current View. */
export function useNativeToolMessages({
  bridge,
  generation,
  selection,
  savedSelection = selection,
  historyEpoch,
  messages,
  observationRevision,
  executions = selection?.executions,
  finishedShellJobs,
  window,
  suspended = false,
}: {
  bridge?: NativeBridge;
  generation: number;
  selection?: NativeSelection;
  savedSelection?: NativeSelection;
  historyEpoch: number;
  messages: readonly Message[];
  observationRevision: number;
  executions?: readonly NativeToolExecution[];
  finishedShellJobs?: readonly (readonly [string, string])[];
  window?: NativeHistoryWindow;
  suspended?: boolean;
}) {
  const storeId = savedSelection?.storeId,
    sessionId = savedSelection?.session.id,
    workspaceId = savedSelection?.session.workspaceId;
  const viewSelection = savedSelection?.viewSelection ?? savedSelection?.viewGeneration;
  const scope = JSON.stringify([generation, storeId, sessionId, viewSelection, historyEpoch]);
  const unavailable =
    suspended ||
    !savedSelection ||
    savedSelection.viewLoading ||
    savedSelection.permissionUnavailable;
  const toolHistory = useRef(messages);
  if (!sameToolHistory(toolHistory.current, messages)) toolHistory.current = messages;
  const toolHistoryRows = toolHistory.current;
  const candidates = useMemo(
    () =>
      toolHistoryRows.filter(
        (message) =>
          message.role === 'tool' &&
          message.status === 'complete' &&
          message.sourceIds?.length === 1 &&
          message.contentFormat !== 'unsupported',
      ),
    [toolHistoryRows],
  );
  const receiptCache = useRef(candidates);
  if (
    receiptCache.current !== candidates &&
    (receiptCache.current.length !== candidates.length ||
      candidates.some((message, index) => !sameToolReceipt(message, receiptCache.current[index]!)))
  )
    receiptCache.current = candidates;
  const eligible = receiptCache.current;
  const windowTools = useMemo(() => {
    if (!window?.tools.length || !storeId || !sessionId)
      return new Map<string, NativeToolMessageFact>();
    const receipts = new Map(window.messages.map((message) => [message.id, message]));
    const verified = new Map(window.tools.map((fact) => [fact.messageId, fact]));
    return new Map(
      eligible.flatMap((message) => {
        const previous = receipts.get(message.id);
        const fact = verified.get(message.id);
        return previous &&
          fact &&
          // The bounded window omits both input and result for large executions.
          // Load Shell receipts through Main before treating them as complete.
          !(fact.deferredReceipt && fact.definitionId.startsWith('shell.')) &&
          message.sessionId === sessionId &&
          sameToolReceipt(previous, message)
          ? [
              [
                message.id,
                fact.shellExecutionEnvironment
                  ? {
                      ...fact,
                      shellExecutionEnvironment: { cwd: fact.shellExecutionEnvironment.cwd },
                    }
                  : fact,
              ] as const,
            ]
          : [];
      }),
    );
  }, [eligible, sessionId, storeId, window]);
  // Only the newest trusted activity (in original starter order) needs a
  // Shell checkout read. Older receipts remain static transcript data.
  const windowActivityId = useMemo(() => {
    if (!sessionId) return;
    return latestSessionShellEnvironmentFact(sessionId, eligible, [...windowTools.values()])
      ?.messageId;
  }, [eligible, sessionId, windowTools]);
  const [retryRevision, setRetryRevision] = useState(0);
  const liveRead = useNativeLiveToolInputs({
    bridge,
    generation,
    selection,
    messages: toolHistoryRows,
    historyEpoch,
    retryRevision,
    suspended,
  });
  const liveInputs = liveRead.facts;
  const cache = useRef({
    scope,
    retryRevision,
    read: new Map<
      string,
      {
        message: Message;
        fact?: NativeToolMessageFact;
        observationRevision: number;
        commandPending?: boolean;
        inputRevision?: string;
        callRevision?: string;
        inputReadFailed?: boolean;
        shellJobRevision?: string;
        unboundWindowActivity?: true;
      }
    >(),
  });
  const [state, setState] = useState<{
    scope: string;
    entries: NativeToolMessageFact[];
    error?: string;
  }>({ scope, entries: [] });
  const hasReceipts = eligible.length > 0;
  const modelSources = useMemo(
    () => (hasReceipts ? indexModelSources(toolHistoryRows) : undefined),
    [hasReceipts, toolHistoryRows],
  );
  const liveByCall = useMemo(() => {
    const index = new Map<string, NativeToolMessageFact>();
    for (const fact of liveInputs) {
      const key = JSON.stringify([fact.executionId, fact.inputSource?.toolCallId]);
      if (fact.shellInput?.command !== undefined && !index.has(key)) index.set(key, fact);
    }
    return index;
  }, [liveInputs]);
  // Published reads can prove the same original Shell command even as its
  // Model call materializes. Reconsider the proof on publication, not on prose.
  // biome-ignore lint/correctness/useExhaustiveDependencies: state publishes changes to the read cache; its fields are not input evidence.
  const revisions = useMemo(
    () =>
      new Map(
        eligible.map((message) => {
          const previous =
            cache.current.scope === scope ? cache.current.read.get(message.id) : undefined;
          const live = liveByCall.size
            ? liveByCall.get(JSON.stringify([message.sourceIds?.[0], message.toolCallId]))
            : undefined;
          const fact = previous?.fact;
          const proof = fact?.inputSource
            ? fact.shellInput?.command !== undefined
              ? fact
              : (live ?? fact)
            : undefined;
          const source = message.toolCallId
            ? modelSources?.get(modelSourceScope(message))
            : undefined;
          const seq = BigInt(message.seq);
          const matches = (source?.byCall.get(message.toolCallId ?? '') ?? []).filter(
            (item) => item.seq < seq,
          );
          return [
            message.id,
            proof && previous && shellCallCompatible(message, matches, proof)
              ? { call: previous.callRevision, omission: previous.inputRevision }
              : toolInputRevision(message, matches, previousModel(source?.ordered, seq)),
          ] as const;
        }),
      ),
    [eligible, scope, modelSources, liveByCall, state],
  );
  const revisionIdentity = useMemo(() => JSON.stringify([...revisions]), [revisions]);
  const revisionCache = useRef({ identity: revisionIdentity, revisions });
  if (revisionCache.current.identity !== revisionIdentity)
    revisionCache.current = { identity: revisionIdentity, revisions };
  const inputRevisions = revisionCache.current.revisions;
  const knownJobIds = new Set<string>();
  if (cache.current.scope === scope && cache.current.retryRevision === retryRevision)
    for (const message of eligible) {
      const receipt = cache.current.read.get(message.id);
      const id = receipt?.fact?.shellJobExecutionId;
      if (id && sameToolReceipt(receipt.message, message)) knownJobIds.add(id);
    }
  const completions = new Map((finishedShellJobs ?? []).filter(([id]) => knownJobIds.has(id)));
  const terminalJobs = (executions ?? []).filter(
    (job) =>
      knownJobIds.has(job.id) &&
      !completions.has(job.id) &&
      job.kind === 'job' &&
      job.definitionId === 'shell.command' &&
      job.definitionVersion === '1' &&
      job.originStoreId === storeId &&
      job.sessionId === sessionId &&
      ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(job.status),
  );
  const jobIdentity = JSON.stringify([
    storeId,
    sessionId,
    terminalJobs.map(({ id, runId, parentExecutionId, status, resultRevision }) => [
      id,
      runId,
      parentExecutionId,
      status,
      resultRevision,
    ]),
    [...completions],
  ]);
  const jobCache = useRef({
    identity: '',
    jobs: new Map<string, NativeToolExecution>(),
    completions: new Map<string, string>(),
  });
  if (jobCache.current.identity !== jobIdentity)
    jobCache.current = {
      identity: jobIdentity,
      jobs: new Map(terminalJobs.map((job) => [job.id, job])),
      completions,
    };
  const observedJobs = jobCache.current;
  useEffect(() => {
    if (cache.current.scope !== scope || cache.current.retryRevision !== retryRevision)
      cache.current = { scope, retryRevision, read: new Map() };
    const current = cache.current;
    let active = true,
      readId: string | undefined;
    const publish = (error?: string) => {
      const next = {
        scope,
        entries: [...current.read.values()].flatMap((item) => (item.fact ? [item.fact] : [])),
        error:
          error ??
          ([...current.read.values()].some((item) => item.inputReadFailed)
            ? displayText('activity', 'someToolStatesCouldNotBeVerified')
            : undefined),
      };
      // A View revision can finish with no new tool evidence. Keep the published
      // collection (including pending membership) stable across that refresh.
      setState((previous) =>
        previous.scope === scope &&
        previous.error === next.error &&
        previous.entries.length === next.entries.length &&
        previous.entries.every((fact, i) => fact === next.entries[i]) &&
        !hasRequests
          ? previous
          : next,
      );
    };
    if (
      !bridge ||
      !storeId ||
      !sessionId ||
      !workspaceId ||
      viewSelection === undefined ||
      unavailable
    )
      return;
    if (!eligible.length && !current.read.size) {
      setState((previous) =>
        previous.entries.length || previous.error ? { scope, entries: [] } : previous,
      );
      return;
    }
    const shellJobRevision = (message: Message, fact: NativeToolMessageFact | undefined) => {
      if (
        message.originMessage ||
        message.sessionId !== sessionId ||
        !message.runId ||
        !fact?.shellJobExecutionId ||
        fact.status !== 'succeeded' ||
        !fact.shellResultVerified ||
        (fact.shellInput?.operation !== 'launch' && !fact.shellSession)
      )
        return;
      const jobExecutionId = fact.shellJobExecutionId;
      const job = observedJobs.jobs.get(jobExecutionId);
      if (
        nativeShellJobMatches(job, {
          executionId: fact.executionId,
          jobExecutionId,
          originStoreId: storeId,
          sessionId,
          runId: message.runId,
        })
      )
        return JSON.stringify([job.id, job.status, job.resultRevision]);
      // A previously watched Job can leave the bounded View when it finishes.
      // Only its exact completion event merits a read; absence alone proves nothing.
      const completion = observedJobs.completions.get(jobExecutionId);
      return completion ? JSON.stringify([jobExecutionId, 'finished', completion]) : undefined;
    };
    // A terminal Tool receipt is immutable, but the separately owned Job can settle later.
    // A settlement-only read keeps the verified command and does not page it again.
    const settlementOnly = new Map<string, string>();
    const pending = eligible.filter((message) => {
      const previous = current.read.get(message.id);
      const inWindow = windowTools.get(message.id);
      if (
        !previous &&
        inWindow &&
        inWindow.status !== 'outcome_unknown' &&
        (inWindow.label ||
          !/^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(inWindow.definitionId)) &&
        // Shell cwd and file mutation receipts need a fresh current-view binding.
        !needsCurrentCheckout(inWindow, windowActivityId) &&
        !inWindow.shellJobExecutionId &&
        (!inWindow.shellInput?.commandNextOffset || !!message.deferredText)
      ) {
        current.read.set(message.id, {
          message,
          fact: inWindow,
          ...(inWindow.shellExecutionEnvironment ? { unboundWindowActivity: true } : {}),
          observationRevision,
          callRevision: inputRevisions.get(message.id)?.call,
          inputRevision: inputRevisions.get(message.id)?.omission,
        });
        return false;
      }
      if (
        !previous ||
        (previous.unboundWindowActivity && message.id === windowActivityId) ||
        previous.commandPending ||
        (!previous.inputReadFailed &&
          previous.fact &&
          (!previous.fact.definitionId.startsWith('shell.') || previous.fact.shellInput) &&
          (previous.callRevision !== inputRevisions.get(message.id)?.call ||
            (shellInputMissing(previous.fact) &&
              previous.inputRevision !== inputRevisions.get(message.id)?.omission))) ||
        (previous.fact?.status === 'outcome_unknown' &&
          previous.observationRevision !== observationRevision) ||
        !sameToolReceipt(previous.message, message)
      )
        return true;
      const revision = shellJobRevision(message, previous.fact);
      if (!revision || previous.fact?.shellJobSettlement || previous.shellJobRevision === revision)
        return false;
      settlementOnly.set(message.id, revision);
      return true;
    });
    const hasRequests = pending.length > 0;
    // Mark the new read as pending now; retaining the last error would report
    // loading=false and let background recovery restart this in-flight request.
    if (pending.length) publish();
    let readError = false;
    const publication = historyPublication(() => {
      if (active)
        publish(
          readError ? displayText('activity', 'someToolStatesCouldNotBeVerified') : undefined,
        );
    });
    void (async () => {
      const batches: Message[][] = [];
      const activityIndex = pending.findIndex((message) => message.id === windowActivityId);
      if (activityIndex !== -1) batches.push(pending.splice(activityIndex, 1));
      if (savedSelection?.canReadHistoryPreviews) {
        pending.reverse();
        // Publish the visible tail before requests for older receipts.
        if (pending.length) batches.push(pending.splice(0, 4));
      }
      for (let index = 0; index < pending.length; index += 32)
        batches.push(pending.slice(index, index + 32));
      for (const messages of batches) {
        let batch = messages;
        const assembled = new Map<string, { command: string; fact: NativeToolMessageFact }>();
        let commandOffsets: Record<string, number> | undefined;
        try {
          do {
            readId = crypto.randomUUID();
            const page: NativeResult = await nativeReadDeadline(
              bridge.request({
                method: 'toolMessages.list',
                generation,
                viewSelection,
                historyEpoch,
                readId,
                messageIds: batch.map((message) => message.id),
                ...(commandOffsets ? { commandOffsets } : {}),
              }),
            );
            if (!active) return;
            if (
              !page ||
              !('entries' in page) ||
              !('kind' in page) ||
              page.kind !== 'toolMessages.page' ||
              page.readId !== readId ||
              page.scope.generation !== generation ||
              page.scope.storeId !== storeId ||
              page.scope.sessionId !== sessionId ||
              page.scope.workspaceId !== workspaceId ||
              page.scope.viewSelection !== viewSelection ||
              page.scope.historyEpoch !== historyEpoch ||
              new Set(page.entries.map((entry) => entry.messageId)).size !== page.entries.length ||
              page.entries.some(
                (entry) =>
                  !batch.some(
                    (message) =>
                      message.id === entry.messageId &&
                      message.sourceIds?.[0] === entry.executionId,
                  ),
              )
            )
              throw Error('tool_message_identity_mismatch');
            const next: Record<string, number> = {};
            for (const message of batch) {
              let fact = page.entries.find((entry) => entry.messageId === message.id);
              const settlementRevision = settlementOnly.get(message.id);
              const previous = current.read.get(message.id);
              if (settlementRevision && previous?.fact) {
                const saved = previous.fact;
                current.read.set(message.id, {
                  ...previous,
                  shellJobRevision: settlementRevision,
                  fact:
                    fact?.shellJobSettlement &&
                    fact.shellJobExecutionId === saved.shellJobExecutionId &&
                    fact.executionId === saved.executionId &&
                    fact.resultRevision === saved.resultRevision &&
                    fact.definitionId === saved.definitionId &&
                    fact.definitionVersion === saved.definitionVersion &&
                    fact.status === saved.status
                      ? { ...saved, shellJobSettlement: fact.shellJobSettlement }
                      : saved,
                });
                continue;
              }
              const input = fact?.shellInput;
              let inputReadFailed = false;
              try {
                if (input?.command !== undefined) {
                  const offset = commandOffsets?.[message.id] ?? 0;
                  const previous = assembled.get(message.id);
                  if (
                    input.commandOffset !== offset ||
                    new TextEncoder().encode(JSON.stringify(input.command)).length >
                      nativeShellCommandChunkBytes + 2 ||
                    (input.commandNextOffset !== null &&
                      (input.commandNextOffset !== offset + input.command.length ||
                        !input.command.length)) ||
                    (previous &&
                      (previous.fact.executionId !== fact!.executionId ||
                        previous.fact.status !== fact!.status ||
                        previous.fact.resultRevision !== fact!.resultRevision ||
                        previous.fact.definitionId !== fact!.definitionId ||
                        previous.fact.definitionVersion !== fact!.definitionVersion ||
                        previous.fact.shellInput?.shellId !== input.shellId ||
                        previous.fact.shellInput?.operation !== input.operation))
                  )
                    throw Error('tool_message_command_offset_invalid');
                  const command = (previous?.command ?? '') + input.command;
                  if (command.length > 524288) throw Error('tool_message_command_offset_invalid');
                  if (previous)
                    fact = {
                      ...fact!,
                      shellDisplay: previous.fact.shellDisplay,
                      shellOutputError: previous.fact.shellOutputError,
                      shellJobSettlement:
                        fact!.shellJobSettlement ?? previous.fact.shellJobSettlement,
                    };
                  assembled.set(message.id, { command, fact: fact! });
                  if (input.commandNextOffset !== null) {
                    next[message.id] = input.commandNextOffset!;
                    fact = {
                      ...fact!,
                      inputPending: true,
                      shellInput: { operation: input.operation, shellId: input.shellId },
                    };
                    commandPrefixes.set(fact, command);
                  } else fact = { ...fact!, shellInput: { ...input, command, commandOffset: 0 } };
                } else if (commandOffsets?.[message.id] !== undefined) {
                  throw Error('tool_message_command_offset_invalid');
                }
              } catch {
                readError = true;
                inputReadFailed = true;
                delete next[message.id];
                const previous = current.read.get(message.id);
                fact =
                  previous && sameToolReceipt(previous.message, message)
                    ? previous.fact &&
                      (previous.callRevision !== inputRevisions.get(message.id)?.call
                        ? withoutToolInput(previous.fact)
                        : previous.fact)
                    : fact && {
                        ...fact,
                        ...(input
                          ? { shellInput: { operation: input.operation, shellId: input.shellId } }
                          : {}),
                      };
              }
              current.read.set(message.id, {
                message,
                fact,
                observationRevision,
                commandPending: Object.hasOwn(next, message.id),
                inputRevision: inputRevisions.get(message.id)?.omission,
                callRevision: inputRevisions.get(message.id)?.call,
                inputReadFailed,
                shellJobRevision: shellJobRevision(message, fact),
              });
            }
            if (
              Object.keys(next).length ||
              (savedSelection?.canReadHistoryPreviews &&
                messages === batches[0] &&
                !commandOffsets &&
                batches.length > 1)
            )
              publication.flush();
            else publication.schedule();
            commandOffsets = next;
            batch = batch.filter((message) => Object.hasOwn(next, message.id));
          } while (batch.length && active);
        } catch (error) {
          if (!active) return;
          if (
            !commandOffsets &&
            batch.length > 1 &&
            error instanceof Error &&
            ['tool_message_page_too_large', 'native_response_too_large'].includes(error.message)
          ) {
            const middle = Math.ceil(batch.length / 2);
            batches.push(batch.slice(0, middle), batch.slice(middle));
            continue;
          }
          readError ||= batch.some((message) => !settlementOnly.has(message.id));
          // A command continuation cannot invalidate metadata already checked on its first page.
          for (const message of batch) {
            const previous = current.read.get(message.id);
            const settlementRevision = settlementOnly.get(message.id);
            if (settlementRevision && previous) {
              current.read.set(message.id, { ...previous, shellJobRevision: settlementRevision });
              continue;
            }
            current.read.set(message.id, {
              message,
              fact:
                previous && sameToolReceipt(previous.message, message)
                  ? previous.fact &&
                    (previous.callRevision !== inputRevisions.get(message.id)?.call
                      ? withoutToolInput(previous.fact)
                      : previous.fact)
                  : undefined,
              observationRevision,
              commandPending: false,
              inputRevision: inputRevisions.get(message.id)?.omission,
              callRevision: inputRevisions.get(message.id)?.call,
              inputReadFailed: true,
            });
          }
          publication.flush();
        }
      }
      publication.flush();
    })().catch(() => {
      publication.cancel();
      if (active) publish(displayText('activity', 'someToolStatesCouldNotBeVerified'));
    });
    return () => {
      active = false;
      publication.cancel();
      if (readId)
        void bridge.request({ method: 'toolMessages.close', generation, readId }).catch(() => {});
    };
  }, [
    bridge,
    scope,
    generation,
    storeId,
    sessionId,
    workspaceId,
    viewSelection,
    historyEpoch,
    retryRevision,
    unavailable,
    savedSelection?.canReadHistoryPreviews,
    observationRevision,
    eligible,
    inputRevisions,
    observedJobs,
    windowTools,
    windowActivityId,
  ]);
  const error = state.scope === scope ? state.error : undefined;
  const pendingMessageIds = useMemo(() => {
    if (state.scope === scope && state.error) return new Set<string>();
    return new Set(
      eligible
        .filter((message) => {
          const inWindow = windowTools.get(message.id);
          if (inWindow && !needsCurrentCheckout(inWindow, windowActivityId)) return false;
          if (cache.current.scope !== scope || cache.current.retryRevision !== retryRevision)
            return true;
          const previous = cache.current.read.get(message.id);
          return (
            !previous ||
            (previous.unboundWindowActivity && message.id === windowActivityId) ||
            previous.commandPending ||
            !sameToolReceipt(previous.message, message)
          );
        })
        .map((message) => message.id),
    );
  }, [eligible, retryRevision, scope, state, windowTools, windowActivityId]);
  return {
    pendingMessageIds,
    entries: useMemo(() => {
      if (state.scope !== scope) return [...liveInputs, ...windowTools.values()];
      const messagesById = new Map(eligible.map((message) => [message.id, message]));
      const facts = new Map(windowTools);
      for (const fact of state.entries) {
        const record = cache.current.read.get(fact.messageId);
        const original = record?.message;
        const current = messagesById.get(fact.messageId);
        if (!original || !current || !sameToolReceipt(original, current)) continue;
        facts.set(
          fact.messageId,
          record.callRevision !== inputRevisions.get(fact.messageId)?.call
            ? withoutToolInput(fact)
            : fact,
        );
      }
      return [...liveInputs, ...facts.values()];
    }, [state, scope, eligible, inputRevisions, liveInputs, windowTools]),
    loading: pendingMessageIds.size > 0,
    error: error ?? liveRead.error,
    retry: () => setRetryRevision((value) => value + 1),
  };
}
export {
  agentFollowUpTitle,
  agentInterruptTitle,
  agentMessageDeliveryLabel,
  authorizationApproval,
  desktopToolMessage,
  desktopToolPresentation,
  groupNativeToolMessages,
  liveToolMessages,
  NativeToolMessage,
  nativeShellInputPresentation,
  nativeToolPresentationKey,
  PLAN_PROGRESS_TOOL,
  readNativeAgentMessageBody,
  sameToolReceipt,
  verifiedNativeAgentControl,
  verifiedNativeAgentUnstartedSpawn,
} from './native-tool-facts';
