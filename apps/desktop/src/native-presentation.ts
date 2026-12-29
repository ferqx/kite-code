import type { Message } from '@kite-ai/client';
import type { Message as DesktopMessage, WorkspaceSummary } from '@kite-ai/ui/desktop';
import { currentLanguage, displayText } from '@kite-ai/ui/desktop/messages';
import { nativeAskReplyRows, nativeAskReplyText } from './native-ask-reply-display';
import type { NativeDirectory, NativeSelection, NativeState } from './native-bridge';
import { isNativeAskUserQuestion, nativeAskUserInSelection } from './native-input';
import { visualPlainText } from './visualize/legacy';

type SessionSummary = WorkspaceSummary['sessions'][number];
type WorktreeRows = NonNullable<NativeState['conversationWorktrees']>;
type WorktreeActivity = Map<
  string,
  Pick<WorktreeRows[number], 'workspaceId' | 'status' | 'continuation'>
>;

function desktopSessionSummary(
  directory: NativeDirectory,
  session: NativeDirectory['sessions'][number],
  selection?: NativeSelection,
  worktrees?: WorktreeActivity,
  compressionActive = false,
): SessionSummary {
  const worktree = worktrees?.get(session.id);
  const worktreePreparation: SessionSummary['worktreePreparation'] =
    worktree?.workspaceId === session.workspaceId &&
    (worktree.status === 'creating' || worktree.status === 'cancelling')
      ? worktree.continuation
        ? 'continuing'
        : worktree.status
      : undefined;
  const observed = selection?.storeId === directory.storeId && selection.session.id === session.id;
  const observedPending = observed
    ? selection.interactions.filter(
        (card) =>
          card.state === 'pending' &&
          (!isNativeAskUserQuestion(card) || nativeAskUserInSelection(card, selection)),
      )
    : undefined;
  // Pending questions are still actionable in the conversation footer, but a
  // V2 ask receipt doesn't make the session wait or hide its actual Run state.
  const passiveQuestions =
    observedPending?.filter(
      (card) =>
        isNativeAskUserQuestion(card) && card.policyRevision === 'information-async-question-2',
    ).length ?? 0;
  if (session.activity) {
    const { run, queued, pendingInteractions, updatedAt } = session.activity;
    const sidebarTime = run?.sortAt ?? (run?.isActive ? null : updatedAt);
    const idleStatus = compressionActive ? 'running' : queued ? 'queued' : (run?.status ?? 'idle');
    const unconfirmed =
      session.activity.executionOwner === 'unheld' || session.activity.executionOwner === 'unknown';
    return {
      sessionId: session.id,
      displayName: session.title || displayText('activity', 'newChat'),
      ...(run?.isActive || queued || compressionActive ? { active: true } : {}),
      ...(worktreePreparation && { worktreePreparation }),
      status: directory.unavailable
        ? displayText('activity', 'lastConfirmedState')
        : unconfirmed
          ? displayText('activity', 'executionStatusUnverified')
          : run?.isActive
            ? run.status === 'waiting_interaction'
              ? 'waiting'
              : run.status === 'waiting_execution'
                ? 'waiting_execution'
                : run.status === 'cancelling'
                  ? displayText('activity', 'stopping')
                  : run.status
            : idleStatus,
      ...(sidebarTime !== null ? { updatedAt: new Date(sidebarTime).toISOString() } : {}),
      ...(!directory.unavailable && !unconfirmed ? { pendingInteractions } : {}),
    };
  }
  const active = observed ? selection.runs.find((run) => run.isActive) : undefined;
  return {
    sessionId: session.id,
    displayName: session.title || displayText('activity', 'newChat'),
    ...(active || compressionActive ? { active: true } : {}),
    ...(worktreePreparation && { worktreePreparation }),
    status: !observed
      ? displayText('activity', 'awaitingStatus')
      : directory.unavailable || (selection.permissionUnavailable && !selection.viewLoading)
        ? displayText('activity', 'lastConfirmedState')
        : active?.status === 'waiting_interaction'
          ? 'waiting'
          : active?.status === 'waiting_execution'
            ? 'waiting_execution'
            : active?.status === 'cancelling'
              ? displayText('activity', 'stopping')
              : (active?.status ?? (compressionActive ? 'running' : 'idle')),
    ...(observedPending ? { pendingInteractions: observedPending.length - passiveQuestions } : {}),
  };
}

/** Adapt public facts to the retained desktop view model; missing facts stay missing. */
export function desktopDirectory(
  directory: NativeDirectory,
  selection?: NativeSelection,
  worktrees?: WorktreeActivity,
  compressionSessionId?: string,
): WorkspaceSummary[] {
  const groups = new Map<string, SessionSummary[]>();
  for (const session of directory.sessions) {
    if (session.deletedAt) continue;
    const items = groups.get(session.workspaceId) ?? [];
    items.push(
      desktopSessionSummary(
        directory,
        session,
        selection,
        worktrees,
        session.id === compressionSessionId,
      ),
    );
    groups.set(session.workspaceId, items);
  }
  const paged =
    directory.paging &&
    new Map(directory.paging.workspaces.map((page) => [page.workspaceId, page]));
  const workspaces: WorkspaceSummary[] = directory.workspaces.map((workspace) => {
    const items = groups.get(workspace.id) ?? [];
    groups.delete(workspace.id);
    return {
      id: workspace.id,
      label: workspace.name,
      rootUri: workspace.rootUri,
      muted: workspace.rootUnavailable,
      sessions: items,
      sessionCount: items.length,
      ...(paged?.get(workspace.id)?.more ? { hasMoreSessions: true } : {}),
      state: paged && !paged.has(workspace.id) ? 'idle' : 'loaded',
    };
  });
  // The two complete reads can straddle a newly registered Workspace. Keep its original Session visible.
  for (const [id, sessions] of groups)
    workspaces.push({
      id,
      label: displayText('activity', 'projectChatsAwaitingLoad'),
      sessions,
      sessionCount: sessions.length,
      state: 'unavailable',
    });
  return workspaces;
}

function sameSessionSummary(left: SessionSummary | undefined, right: SessionSummary | undefined) {
  return (
    left === right ||
    (!!left &&
      !!right &&
      left.sessionId === right.sessionId &&
      left.displayName === right.displayName &&
      left.status === right.status &&
      left.active === right.active &&
      left.updatedAt === right.updatedAt &&
      left.worktreePreparation === right.worktreePreparation &&
      left.pendingInteractions === right.pendingInteractions)
  );
}

function sameItems<T>(left: readonly T[], right: readonly T[]) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** One window's current immutable directory projection, without retaining old Stores or snapshots. */
export class NativeDirectoryProjection {
  private directory?: NativeDirectory;
  private locale = currentLanguage();
  private worktrees: WorktreeActivity = new Map();
  private sources = new Map<string, NativeDirectory['sessions'][number]>();
  private summaries = new Map<string, SessionSummary>();
  private workspaces: WorkspaceSummary[] = [];
  private observed?: SessionSummary;

  private selectionSummary(
    directory: NativeDirectory,
    selection?: NativeSelection,
    compressionSessionId?: string,
  ) {
    const source =
      selection?.storeId === directory.storeId ? this.sources.get(selection.session.id) : undefined;
    const compressionActive = !!source && source.id === compressionSessionId;
    return source && (!source.activity || compressionActive)
      ? desktopSessionSummary(directory, source, selection, this.worktrees, compressionActive)
      : undefined;
  }

  project(
    directory: NativeDirectory,
    selection?: NativeSelection,
    worktreeRows?: WorktreeRows,
    compressionSessionId?: string,
  ): WorkspaceSummary[] {
    if (selection?.storeId !== directory.storeId || selection.session.id !== compressionSessionId)
      compressionSessionId = undefined;
    const worktrees: WorktreeActivity = new Map();
    if (!directory.unavailable)
      for (const row of worktreeRows ?? [])
        if (row.status === 'creating' || row.status === 'cancelling')
          worktrees.set(row.sessionId, row);
    const worktreeChanged =
      worktrees.size !== this.worktrees.size ||
      [...worktrees].some(([id, row]) => {
        const previous = this.worktrees.get(id);
        return (
          previous?.workspaceId !== row.workspaceId ||
          previous.status !== row.status ||
          !!previous.continuation !== !!row.continuation
        );
      });
    const locale = currentLanguage();
    if (directory !== this.directory || worktreeChanged || locale !== this.locale) {
      this.locale = locale;
      this.worktrees = worktrees;
      if (directory.storeId !== this.directory?.storeId) {
        this.summaries.clear();
        this.workspaces = [];
      }
      const summaries = new Map<string, SessionSummary>();
      const previousWorkspaces = new Map(
        this.workspaces.map((workspace) => [workspace.id, workspace]),
      );
      const projected = desktopDirectory(directory, selection, worktrees, compressionSessionId).map(
        (workspace) => {
          const previous = previousWorkspaces.get(workspace.id);
          const items = workspace.sessions.map((summary) => {
            const retained = this.summaries.get(summary.sessionId);
            const value = sameSessionSummary(retained, summary) ? retained! : summary;
            summaries.set(value.sessionId, value);
            return value;
          });
          const sessions =
            previous && sameItems(previous.sessions, items) ? previous.sessions : items;
          return previous &&
            previous.label === workspace.label &&
            previous.rootUri === workspace.rootUri &&
            previous.muted === workspace.muted &&
            previous.state === workspace.state &&
            previous.hasMoreSessions === workspace.hasMoreSessions &&
            previous.sessionCount === workspace.sessionCount &&
            sessions === previous.sessions
            ? previous
            : { ...workspace, sessions };
        },
      );
      this.sources = new Map(
        directory.sessions
          .filter((session) => !session.deletedAt)
          .map((session) => [session.id, session]),
      );
      this.summaries = summaries;
      this.directory = directory;
      if (!sameItems(this.workspaces, projected)) this.workspaces = projected;
      this.observed = this.selectionSummary(directory, selection, compressionSessionId);
      return this.workspaces;
    }
    const observed = this.selectionSummary(directory, selection, compressionSessionId);
    if (sameSessionSummary(this.observed, observed)) return this.workspaces;
    const changedWorkspaces = new Set<string>();
    for (const id of new Set([this.observed?.sessionId, observed?.sessionId])) {
      const source = id ? this.sources.get(id) : undefined;
      if (!source) continue;
      const summary = desktopSessionSummary(
        directory,
        source,
        selection,
        this.worktrees,
        source.id === compressionSessionId,
      );
      if (sameSessionSummary(this.summaries.get(source.id), summary)) continue;
      this.summaries.set(source.id, summary);
      changedWorkspaces.add(source.workspaceId);
    }
    this.observed = observed;
    if (changedWorkspaces.size)
      this.workspaces = this.workspaces.map((workspace) =>
        changedWorkspaces.has(workspace.id)
          ? {
              ...workspace,
              sessions: workspace.sessions.map((session) => this.summaries.get(session.sessionId)!),
            }
          : workspace,
      );
    return this.workspaces;
  }
}

/** Keep one complete business message at the original input's position in this reading. */
export function desktopConversationMessages(messages: readonly Message[]): Message[] {
  if (!messages.some((message) => message.humanInput?.duplicateOfMessageId))
    return messages.slice();
  const byId = new Map(messages.map((message) => [message.id, message]));
  const replacements = new Map<string, Message>();
  const relocated = new Set<string>();
  for (const message of messages) {
    const input = message.humanInput;
    if (
      message.role !== 'user' ||
      !input?.duplicateOfMessageId ||
      input.duplicateOfMessageId === message.id
    )
      continue;
    const replacement = byId.get(input.duplicateOfMessageId);
    if (
      replacement?.role === 'user' &&
      replacement.sessionId === message.sessionId &&
      replacement.originMessage?.storeId === message.originMessage?.storeId &&
      replacement.originMessage?.sessionId === message.originMessage?.sessionId &&
      replacement.humanInput?.inputCommandId === input.inputCommandId &&
      replacement.humanInput.publicCommandId === input.publicCommandId &&
      !replacement.humanInput.duplicateOfMessageId
    ) {
      replacements.set(message.id, replacement);
      relocated.add(replacement.id);
    }
  }
  const emitted = new Set<string>();
  return messages.flatMap((message) => {
    const replacement = replacements.get(message.id);
    if (!replacement) return relocated.has(message.id) ? [] : [message];
    if (emitted.has(replacement.id)) return [];
    emitted.add(replacement.id);
    // Keep the business identity, Run, seq and attachments. Display position and
    // creation time belong to the original human input, including an unknown time.
    return [
      message.createdAt === replacement.createdAt
        ? replacement
        : { ...replacement, createdAt: message.createdAt },
    ];
  });
}

export function nativeReasoningSource(message: Message): string | undefined {
  if (
    message.role !== 'assistant' ||
    message.compression ||
    message.agentMessage ||
    message.agentResult ||
    message.contentFormat === 'unsupported' ||
    message.outputBody?.readAvailability === 'unsupported' ||
    message.sourceIds?.length !== 1
  )
    return;
  if (message.outputBody)
    return message.outputBody.reasoningBytes !== '0' &&
      message.outputBody.executionId === message.sourceIds[0]
      ? message.sourceIds[0]
      : undefined;
  return message.firstOutput === 'reasoning' ? message.sourceIds[0] : undefined;
}

const preparedHistoryMessages = new WeakMap<Message, DesktopMessage>();

/** The queued, pending and stored representations must agree during handoff. */
export function desktopUserText(content: string) {
  return visualPlainText(content, 'history');
}

export function rememberDesktopHistoryMessages(
  messages: readonly Message[],
  projected: readonly DesktopMessage[],
) {
  const originals = new Map(messages.map((message) => [message.id, message]));
  for (const row of projected) {
    const message = originals.get(row.id);
    // Compression titles are generated in the active renderer locale, never the worker locale.
    if (message && !message.compression && message.inputKind !== 'interaction.answer')
      preparedHistoryMessages.set(message, row);
  }
}

function isChildBatchSummaryMessage(message: Message) {
  const summary = message.childBatchSummary;
  if (!summary) return false;
  const counts = summary.counts;
  const statuses = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'] as const;
  return (
    /^child-batch-summary-[a-f0-9]{64}$/.test(message.id) &&
    message.role === 'system' &&
    message.status === 'complete' &&
    message.runId === null &&
    message.content === '' &&
    !message.originMessage &&
    !message.originCommandId &&
    !message.sourceIds &&
    !message.toolCalls &&
    !message.toolCallId &&
    !message.images &&
    !message.files &&
    !message.agentMessage &&
    !message.agentResult &&
    !message.compression &&
    !message.outputBody &&
    !message.humanInput &&
    !message.inputKind &&
    summary.parentRunId.length > 0 &&
    summary.members.length >= 2 &&
    new Set(summary.members.map(({ executionId }) => executionId)).size ===
      summary.members.length &&
    counts.succeeded > 0 &&
    counts.outcome_unknown > 0 &&
    statuses.every((outcome) => {
      const shown = summary.members.filter((member) => member.outcome === outcome).length;
      const count = counts[outcome];
      return Number.isSafeInteger(count) && count === shown;
    }) &&
    summary.members.every(
      ({ outcome, content, contentTruncated, reason }) =>
        (content === undefined || (outcome === 'succeeded' && content.length <= 2048)) &&
        (!contentTruncated || outcome === 'succeeded') &&
        (!reason || (outcome !== 'succeeded' && /^[a-z][a-z0-9_]{0,80}$/.test(reason))),
    ) &&
    new TextEncoder().encode(summary.members.map(({ content }) => content ?? '').join('')).length <=
      32768
  );
}

/** A View-only result paired with a normal Model output at the same sequence. */
export function isContextOptimization(message: Message) {
  return (
    message.role === 'system' &&
    message.compression?.trigger === 'automatic' &&
    message.compression.status === 'completed' &&
    !!message.compression.accounting &&
    message.id === message.compression.id &&
    message.id.startsWith('optimization-')
  );
}

export function desktopMessages(messages: readonly Message[]): DesktopMessage[] {
  const summaries = new Set<string>();
  const visible = messages.filter((message) => {
    if (message.compression?.status === 'running') return false;
    if (!message.childBatchSummary && !message.id.startsWith('child-batch-summary-')) return true;
    if (!isChildBatchSummaryMessage(message) || summaries.has(message.id)) return false;
    summaries.add(message.id);
    return true;
  });
  return visible.map((message) => {
    const prepared = preparedHistoryMessages.get(message);
    if (prepared) return prepared;
    if (message.childBatchSummary)
      return {
        id: message.id,
        ...(message.createdAt === undefined ? {} : { createdAtMs: message.createdAt }),
        role: 'system',
        systemKind: 'child_batch_summary',
        childBatchSummary: message.childBatchSummary,
        text: '',
        settled: true,
      };
    const agentMessage = message.agentMessage;
    if (agentMessage)
      return {
        id: message.id,
        ...(message.createdAt === undefined ? {} : { createdAtMs: message.createdAt }),
        role: 'system',
        systemKind: 'agent_message',
        agentMessage,
        text: message.content,
        settled: true,
      };
    const agentResult = message.agentResult;
    if (agentResult)
      return {
        id: message.id,
        ...(message.createdAt === undefined ? {} : { createdAtMs: message.createdAt }),
        role: 'system',
        systemKind: 'agent_result',
        agentResult,
        text: message.content,
        settled: true,
        ...(agentResult.contentComplete &&
        message.status === 'complete' &&
        message.contentFormat !== 'unsupported' &&
        !message.deferredText
          ? { copyText: message.content }
          : {}),
      };
    // firstOutput identifies the first channel, not the current phase. A
    // reasoning-first response starts rendering as soon as it has actual text.
    const thinking =
      message.role === 'assistant' &&
      message.status === 'incomplete' &&
      message.contentFormat !== 'unsupported' &&
      message.outputBody?.readAvailability !== 'unsupported' &&
      message.content.length === 0 &&
      (!message.outputBody || message.outputBody.contentBytes === '0') &&
      (message.firstOutput === 'reasoning' ||
        (message.firstOutput === undefined &&
          message.outputBody !== undefined &&
          message.outputBody.reasoningBytes !== '0' &&
          message.outputBody.toolCallCount === 0));
    // A streamed tool declaration can remain incomplete in history after its
    // tools are already visible in the View. It has no readable body and must
    // not split that activity until the history reader catches up. An empty
    // preview with nonzero body bytes still needs its original body reader.
    const toolDeclaration =
      message.role === 'assistant' &&
      !message.compression &&
      message.firstOutput === 'tool_calls' &&
      message.content.length === 0 &&
      (!message.outputBody || message.outputBody.contentBytes === '0') &&
      message.contentFormat !== 'unsupported' &&
      message.outputBody?.readAvailability !== 'unsupported' &&
      !message.files?.length &&
      !message.images?.length;
    const optimized = isContextOptimization(message);
    const askReply = nativeAskReplyRows(message);
    return {
      id: message.id,
      ...(message.createdAt === undefined ? {} : { createdAtMs: message.createdAt }),
      role: message.compression ? 'system' : thinking ? 'thinking' : message.role,
      ...(askReply ? { askReply } : {}),
      ...(toolDeclaration ? { presentation: 'hidden' as const } : {}),
      ...(message.role === 'assistant' &&
      message.outputBody &&
      message.outputBody.contentBytes !== '0' &&
      message.outputBody.readAvailability !== 'unsupported' &&
      message.contentFormat !== 'unsupported'
        ? { hasOutputBody: true }
        : {}),
      ...(message.compression
        ? {
            systemKind: 'compaction' as const,
            ...(optimized ? { contextOptimized: true as const } : {}),
            ...(message.compression.status === 'completed' && message.compression.accounting
              ? { compressionAccounting: message.compression.accounting }
              : {}),
            title:
              message.compression.status === 'completed'
                ? optimized
                  ? displayText('activity', 'optimizationSummary')
                  : displayText('activity', 'presentationContextCompacted')
                : displayText('activity', 'contextCompactionFailed'),
            status:
              message.compression.status === 'completed'
                ? ('completed' as const)
                : ('failed' as const),
          }
        : {}),
      text:
        message.compression || thinking
          ? ''
          : message.role === 'user'
            ? askReply
              ? nativeAskReplyText(askReply)
              : desktopUserText(message.content)
            : message.content,
      ...((message.files?.length ?? 0) + (message.images?.length ?? 0) > 0
        ? { hasAttachments: true }
        : {}),
      settled: message.compression ? true : message.status === 'complete',
      // Public Message completion does not establish a final Run reply or legacy tool presentation.
    };
  });
}
