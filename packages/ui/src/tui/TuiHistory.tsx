import type { Interaction, Message, ModelOutputSnapshot, SessionView } from '@kite-ai/client';
import { Box, Static, useApp, useStdout } from 'ink';
import {
  type ReactNode,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { supersededInterruptedReplies } from '../model-retry';
import { interactionKey } from './cards';
import { type TuiChromeFacts, TuiHeader } from './chrome';
import {
  currentActivityVerified,
  type TuiController,
  type TuiSnapshot,
  terminalText,
  tuiModelOutputReadKey,
} from './controller';
import {
  frozenBuiltin,
  InkExecution,
  InkExecutionGroupView,
  InkTaskProgress,
  InkThought,
  inkExecutionHistoryMutable,
  inkShellCarrier,
  inkShellParent,
  inkStandaloneJobAnchor,
  projectInkChild,
  projectInkExecutionGroups,
} from './execution-projection';
import { projectInkExplorationPhases } from './exploration-phases';
import CompactionProgress from './ink/CompactionProgress';
import { type MarkdownParseCache, updateMarkdownParseCache } from './ink/MarkdownBlock';
import { wrapDisplayLines } from './ink/soft-wrap';
import UserMessageBlock from './ink/UserMessageBlock';
import { useInkWindowSize } from './ink/window-size';
import { partitionLiveMarkdown } from './live-markdown';
import { TerminalMarkdown } from './markdown';
import {
  advanceInkModelStream,
  type InkModelStreamState,
  inkModelStreamVisibility,
  observedModelRetry,
  settleInkModelStream,
} from './model-stream-presentation';
import { TuiText as Text, useTuiPresentation } from './presentation';
import type { questionForm } from './question';
import { QuestionMaterial } from './question-panel';
import { TuiResult } from './result';
import { type SubagentLayout, subagentLayouts } from './subagent-layout';
import {
  projectTuiMessages,
  TuiThoughtPhase,
  TuiToolCalls,
  TuiToolResult,
  type TuiTranscriptMessage,
} from './transcript';

type Execution = SessionView['executions'][number];
type HistoryItem = {
  key: string;
  version: string;
  node: ReactNode;
  /** Optional finite projection; Static always receives the complete node. */
  liveNode?: ReactNode;
  mutable?: boolean;
  subagentSteps?: readonly number[];
  renderWithLayout?: (layout: SubagentLayout) => ReactNode;
};
const executionLive = (execution: Execution) =>
  ['planned', 'dispatching', 'running'].includes(execution.status);
/** Inline results and the current verified prefix share the original Model identity. */
function displayModelOutputs(
  snapshot: import('./controller').TuiSnapshot | undefined,
  loaded: ReadonlyMap<string, ModelOutputSnapshot['output']>,
): ReadonlyMap<string, ModelOutputSnapshot['output']> {
  const outputs = new Map(loaded);
  if (!snapshot) return outputs;
  for (const message of snapshot.messages) {
    if (message.role !== 'assistant' || outputs.has(message.id)) continue;
    const sourceSession = message.originMessage?.sessionId ?? message.sessionId;
    const sourceRun = message.originMessage ? message.originMessage.runId : message.runId;
    const sourceStore = message.originMessage?.storeId ?? snapshot.storeId;
    const models = snapshot.view.executions.filter(
      (execution) =>
        execution.kind === 'model' &&
        execution.originStoreId === sourceStore &&
        execution.sessionId === sourceSession &&
        execution.runId === sourceRun &&
        (message.sourceIds ?? []).includes(execution.id),
    );
    if (models.length !== 1) continue;
    const execution = models[0]!;
    const live = snapshot.liveModelOutput;
    if (
      message.status === 'incomplete' &&
      live &&
      !message.originMessage &&
      live.storeId === snapshot.storeId &&
      live.sessionId === sourceSession &&
      live.runId === sourceRun &&
      live.executionId === execution.id &&
      !live.output.complete
    ) {
      outputs.set(message.id, live.output);
      continue;
    }
    const result = execution.result;
    if (
      message.outputBody ||
      message.status !== 'complete' ||
      execution.status !== 'succeeded' ||
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      result.content !== message.content ||
      typeof result.reasoning !== 'string' ||
      !Array.isArray(result.toolCalls) ||
      result.toolCalls.some(
        (call) =>
          !call ||
          typeof call !== 'object' ||
          Array.isArray(call) ||
          typeof call.id !== 'string' ||
          typeof call.name !== 'string' ||
          typeof call.arguments !== 'string',
      )
    )
      continue;
    outputs.set(message.id, {
      content: message.content,
      reasoning: result.reasoning,
      toolCalls: result.toolCalls as ModelOutputSnapshot['output']['toolCalls'],
      complete: true,
    });
  }
  return outputs;
}
export function longQuestionMaterial(
  form: ReturnType<typeof questionForm>,
  step: number | undefined,
  columns: number,
  rows: number,
) {
  const field = form?.fields[step ?? 0];
  if (!field) return false;
  const source = [
    form?.description,
    field.description,
    ...field.choices.map((choice) => choice.description),
  ]
    .filter(Boolean)
    .join('\n');
  return wrapDisplayLines(source, Math.max(20, columns - 8)).length > Math.max(6, rows - 14);
}
export const executionDisplayKey = (execution: Execution) =>
  JSON.stringify([execution.originStoreId, execution.sessionId, execution.id]);
export const titleJob = (execution: Execution) =>
  execution.kind === 'job' &&
  execution.runId === null &&
  ['builtin.session-title/fallback', 'builtin.session-title/generate'].includes(
    execution.definitionId,
  );
const isSessionTitleExecution = (execution: Execution, executions: readonly Execution[]) =>
  titleJob(execution) ||
  (execution.kind === 'model' &&
    execution.runId === null &&
    executions.some(
      (parent) =>
        parent.id === execution.parentExecutionId &&
        parent.originStoreId === execution.originStoreId &&
        parent.sessionId === execution.sessionId &&
        titleJob(parent),
    ));

export function verifiedModelContext(snapshot: TuiSnapshot | undefined) {
  const context = snapshot?.environment?.context;
  return context &&
    context.storeId === snapshot?.storeId &&
    context.sessionId === snapshot?.view.session.id &&
    context.runId === snapshot?.environment?.runtimeModel?.runId
    ? context
    : undefined;
}

export function chromeFacts(
  state: Pick<TuiController['state'], 'snapshot' | 'models' | 'permissions' | 'sessionModelId'>,
): TuiChromeFacts {
  const environment = state.snapshot?.environment;
  const selectedId = state.sessionModelId ?? environment?.modelId;
  const selected = state.models?.models.find((model) => model.id === selectedId);
  const nextModelName = selected?.model ?? selected?.id ?? environment?.modelName;
  const nextEffort = selected ? (selected.reasoningEffort ?? undefined) : environment?.effort;
  const current = environment?.runtimeModel;
  const context = verifiedModelContext(state.snapshot);
  const nextModelId = selectedId;
  const forecast = verifiedNextContext(state.snapshot);
  const samePreset =
    current?.active ||
    (!!forecast &&
      forecast.modelId === nextModelId &&
      (!selected ||
        ((selected.reasoningEffort === undefined || selected.reasoningEffort === current?.effort) &&
          (!selected.modelBindingDigest ||
            !forecast.modelBindingDigest ||
            selected.modelBindingDigest === forecast.modelBindingDigest))));
  const nextContext = samePreset ? forecast : undefined;
  return {
    ...environment,
    context,
    nextContext,
    sessionTitle: state.snapshot?.view.session.title,
    nextModelName,
    nextEffort,
    // A transient optional catalogue failure does not invalidate the exact
    // recorded Model or erase native history. The next selection stays unknown.
    modelName: current?.active
      ? (current.modelName ?? nextModelName)
      : (nextModelName ?? current?.modelName),
    effort: (current?.active && current.modelName) || !nextModelName ? current?.effort : nextEffort,
    ...(state.permissions ? { permissionMode: state.permissions.mode.mode } : {}),
  };
}

function verifiedNextContext(snapshot: TuiSnapshot | undefined) {
  const context = verifiedModelContext(snapshot),
    next = snapshot?.environment?.nextContext;
  const view = snapshot?.view;
  const execution = next && view?.executions.find((row) => row.id === next.modelInputExecutionId);
  const matchesModel =
    (execution?.kind === 'model' &&
      execution.originStoreId === next?.storeId &&
      execution.sessionId === next?.sessionId &&
      execution.runId === next?.runId &&
      execution.definitionId === next?.modelId) ||
    (context?.executionId === next?.modelInputExecutionId &&
      context?.runId === next?.runId &&
      context?.modelId === next?.modelId);
  return next &&
    snapshot &&
    next.storeId === snapshot.storeId &&
    next.sessionId === view?.session.id &&
    next.contextSelectionId === view?.session.contextSelectionId &&
    next.runId === snapshot.environment?.runtimeModel?.runId &&
    matchesModel
    ? next
    : undefined;
}

/** Ink owns the emitted bytes; these are only the current immutable render items. */
export function TuiHistory({
  controller,
  card,
  form,
  step,
  collapsed,
  hideLive = false,
}: {
  controller: TuiController;
  card?: Interaction;
  form?: ReturnType<typeof questionForm>;
  step?: number;
  collapsed: ReadonlySet<string>;
  hideLive?: boolean;
}) {
  const state = useSyncExternalStore(controller.subscribe, () => controller.state);
  const { stdout, write } = useStdout();
  const { waitUntilRenderFlush } = useApp();
  const { columns, rows } = useInkWindowSize();
  const { t, testDiagnostics } = useTuiPresentation();
  const { snapshot, models, permissions, sessionModelId } = state;
  const facts = useMemo(() => {
    const facts = chromeFacts({ snapshot, models, permissions, sessionModelId });
    // The static header carries the selection; live Run model details belong in the footer.
    return !testDiagnostics && facts.nextModelName
      ? { ...facts, modelName: facts.nextModelName, effort: facts.nextEffort }
      : facts;
  }, [snapshot, models, permissions, sessionModelId, testDiagnostics]);
  const scope = JSON.stringify([
    state.snapshot?.storeId,
    state.snapshot?.view.session.workspaceId,
    state.sessionId,
    state.preferences.resolvedLanguage,
    // Native terminal history reflows locally. Non-terminal consumers must
    // rebuild their in-memory frame when the layout width changes.
    stdout.isTTY ? null : columns,
    testDiagnostics,
    controller.displayGeneration,
    [...collapsed],
  ]);
  const messages = controller.visibleMessages;
  const loadedOutputs = useMemo(
    () => displayModelOutputs(snapshot, state.loadedOutputBodies),
    [snapshot, state.loadedOutputBodies],
  );
  const executions = controller.visibleExecutions;
  const pendingStart = controller.pendingStartMessage;
  const submittedRunId = controller.submittedRun?.id;
  const displayRefreshing = state.domains?.display?.phase === 'refreshing';
  const startOutcomeUnknown = controller.startOutcomeUnknown;
  const localMessages = state.localMessages ?? [];
  const streams = useRef(new Map<string, InkModelStreamState>());
  const markdownStreams = useRef(new Map<string, MarkdownParseCache>());
  const [streamRender, setStreamRender] = useState(0);
  const items: HistoryItem[] = useMemo(() => {
    void streamRender;
    const results = executions.filter((execution) => {
      if (!testDiagnostics && isSessionTitleExecution(execution, snapshot?.view.executions ?? []))
        return false;
      if (execution.kind === 'model')
        return (
          execution.status === 'failed' &&
          (terminalModelProviderMessage(execution, snapshot?.view) !== undefined ||
            !messages.some(
              (message) =>
                message.sessionId === execution.sessionId &&
                message.runId === execution.runId &&
                (message.outputBody?.executionId === execution.id ||
                  message.sourceIds?.includes(execution.id)),
            ))
        );
      if (
        !testDiagnostics &&
        snapshot &&
        (frozenBuiltin(execution, snapshot, 'builtin.shell', 'shell.launch') ||
          frozenBuiltin(execution, snapshot, 'builtin.shell', 'shell.execute'))
      ) {
        const children = executions.filter(
          (child) =>
            child.kind === 'job' &&
            inkShellCarrier(execution, snapshot)?.id === child.id &&
            child.originStoreId === execution.originStoreId &&
            child.sessionId === execution.sessionId,
        );
        if (children.length === 1) return false;
      }
      return true;
    });
    const modelsById = new Map<string, Execution[]>();
    for (const execution of executions) {
      if (execution.kind !== 'model') continue;
      const sameId = modelsById.get(execution.id);
      if (sameId) sameId.push(execution);
      else modelsById.set(execution.id, [execution]);
    }
    const superseded =
      !testDiagnostics && snapshot
        ? supersededInterruptedReplies({
            messages,
            executions: modelsById,
            runs: new Map(snapshot.view.runs.map((run) => [run.id, run])),
            storeId: snapshot.storeId,
            sessionId: snapshot.view.session.id,
          })
        : undefined;
    const transcript = projectTuiMessages(messages, loadedOutputs);
    const exploration =
      !testDiagnostics && snapshot
        ? projectInkExplorationPhases({ ...snapshot, messages }, loadedOutputs)
        : undefined;
    const streamViews = new Map<
      string,
      ReturnType<typeof inkModelStreamVisibility> & {
        mode: InkModelStreamState['mode'];
        finalReasoning?: string;
      }
    >();
    const currentStreams = new Set<string>();
    const verifyingOriginalOutput = (message: Message) =>
      !!submittedRunId &&
      !message.originMessage &&
      message.runId === submittedRunId &&
      !!message.outputBody?.complete &&
      message.outputBody.readAvailability !== 'unsupported' &&
      message.contentFormat !== 'unsupported' &&
      !!controller.port.readModelOutput &&
      !state.fullOutputs.has(message.id) &&
      !state.outputReadFailures.has(tuiModelOutputReadKey(message));
    const markdownIdentity = (message: Message) =>
      JSON.stringify([snapshot?.storeId, message.sessionId, message.runId, message.id]);
    const visibleMarkdown = new Set(messages.map(markdownIdentity));
    for (const key of markdownStreams.current.keys())
      if (!visibleMarkdown.has(key)) markdownStreams.current.delete(key);
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      const identity = JSON.stringify([
        snapshot?.storeId,
        message.sessionId,
        message.runId,
        message.outputBody?.executionId ?? message.sourceIds,
      ]);
      currentStreams.add(identity);
      const body = loadedOutputs.get(message.id);
      const stream = advanceInkModelStream(streams.current.get(identity), {
        identity,
        content: state.fullOutputs.get(message.id) ?? body?.content ?? message.content,
        reasoning: body?.reasoning ?? '',
        // Producer completion settles the preview stream. Full-body reading
        // keeps its independent EOF, bytes and original-reference checks.
        complete:
          !verifyingOriginalOutput(message) &&
          (body?.complete ??
            (message.status === 'complete' && (message.outputBody?.complete ?? true))),
        firstOutput: message.firstOutput,
        toolCallCount: body?.complete
          ? body.toolCalls.length
          : message.status === 'complete'
            ? (message.outputBody?.toolCallCount ?? message.toolCalls?.length ?? 0)
            : undefined,
        explorationOwner: exploration?.bufferedAnswerMessageIds.has(message.id),
      });
      streams.current.set(identity, stream);
      streamViews.set(message.id, {
        ...inkModelStreamVisibility(stream),
        mode: stream.mode,
        ...(stream.finalReasoningPreview ? { finalReasoning: stream.reasoning } : {}),
      });
    }
    for (const identity of streams.current.keys())
      if (!currentStreams.has(identity)) streams.current.delete(identity);
    const phaseKey = (message: Message) =>
      JSON.stringify([
        message.originMessage?.storeId ?? snapshot?.storeId,
        message.originMessage?.sessionId ?? message.sessionId,
        message.originMessage ? message.originMessage.runId : message.runId,
      ]);
    const lastMessage = new Map(transcript.map((item, index) => [phaseKey(item.message), index]));
    const groups =
      !testDiagnostics && snapshot
        ? projectInkExecutionGroups(snapshot, loadedOutputs, false).filter(
            (group) =>
              group.kind !== 'readonly_tools' &&
              group.executionIds.every((id) => results.some((execution) => execution.id === id)),
          )
        : [];
    const grouped = new Map(
      groups.flatMap((group) => group.executionIds.map((id) => [id, group] as const)),
    );
    const renderedGroups = new Set<string>();
    const placed = new Set<string>();
    const standaloneAnchors = new Map(
      snapshot
        ? results.flatMap((execution) => {
            const anchor = inkStandaloneJobAnchor(execution, snapshot, messages);
            return anchor ? [[execution.id, anchor] as const] : [];
          })
        : [],
    );
    // Diagnostic replay can contain a detached Job without an active parent.
    // Its live state belongs in the background directory, not the transcript.
    const replaying = testDiagnostics && !snapshot?.view.runs.some((run) => run.isActive);
    const historyMutable = (execution: Execution) =>
      !replaying && inkExecutionHistoryMutable(execution, snapshot);
    const phaseByExecution = new Map(
      exploration?.phases.flatMap((phase) =>
        phase.executionIds.map((id) => [id, phase] as const),
      ) ?? [],
    );
    const localItems = (afterMessageId: string | null): HistoryItem[] =>
      localMessages
        .filter(
          (local) =>
            local.sessionId === state.sessionId &&
            (messages.some((message) => message.id === local.afterMessageId)
              ? local.afterMessageId
              : null) === afterMessageId,
        )
        .map((local) => ({
          key: `local:${local.id}`,
          version: JSON.stringify(local),
          node:
            local.role === 'user' ? (
              <UserMessageBlock
                content={terminalText(
                  local.submissionFailure
                    ? `${local.content}\n${
                        !testDiagnostics &&
                        local.submissionFailure.reason === 'input_target_stopped'
                          ? t('This input was not applied; the original Run has ended.')
                          : `${t('Input rejected')}${local.submissionFailure.reason ? `: ${local.submissionFailure.reason}` : ''}`
                      }`
                    : local.content,
                )}
                columns={columns}
              />
            ) : (
              <Text dimColor>{terminalText(local.content)}</Text>
            ),
        }));
    const callOwner = (execution: Execution) => {
      if (execution.runId !== null || !snapshot) return execution;
      const parent = inkShellParent(execution, snapshot);
      return parent && inkShellCarrier(parent, snapshot)?.id === execution.id ? parent : execution;
    };
    const belongsToPending = (execution: Execution) => {
      if (!pendingStart) return false;
      const owner = callOwner(execution);
      return (
        owner.originStoreId === pendingStart.scope.storeId &&
        owner.sessionId === pendingStart.scope.sessionId &&
        ((submittedRunId !== undefined && owner.runId === submittedRunId) ||
          owner.rootWorkCommandId === pendingStart.commandId)
      );
    };
    const belongs = (message: Message, execution: Execution) => {
      // An ordinary Shell Job owns no Run row. Its verified foreground parent
      // locates it in the original Run, never after later unrelated messages.
      const source = callOwner(execution);
      return (
        (source.runId !== null || source.kind !== 'job') &&
        source.sessionId === (message.originMessage?.sessionId ?? message.sessionId) &&
        source.runId === (message.originMessage ? message.originMessage.runId : message.runId) &&
        source.originStoreId === (message.originMessage?.storeId ?? snapshot?.storeId)
      );
    };
    const executionItem = (execution: Execution): HistoryItem => ({
      key: `execution:${execution.id}`,
      version: JSON.stringify([
        execution,
        collapsed.has(executionDisplayKey(execution)),
        snapshot?.executionTimings?.[execution.id],
        snapshot?.childViews?.find((child) => child.executionId === execution.id),
        snapshot?.toolLabels?.filter((label) => label.executionId === execution.id),
        snapshot?.jobTails?.find((tail) => tail.executionId === execution.id),
      ]),
      mutable: historyMutable(execution),
      ...(snapshot && projectInkChild(execution, snapshot, loadedOutputs)
        ? {
            subagentSteps: [projectInkChild(execution, snapshot, loadedOutputs)!.steps.length],
            renderWithLayout: (layout: SubagentLayout) => (
              <TuiExecution
                execution={execution}
                snapshot={snapshot}
                loadedOutputs={loadedOutputs}
                collapsed={collapsed.has(executionDisplayKey(execution))}
                elapsedMs={phaseElapsed(snapshot.executionTimings?.[execution.id])}
                maxVisibleSteps={layout.maxVisibleSteps}
              />
            ),
          }
        : {}),
      node: (
        <TuiExecution
          execution={execution}
          snapshot={snapshot}
          loadedOutputs={loadedOutputs}
          collapsed={collapsed.has(executionDisplayKey(execution))}
          elapsedMs={phaseElapsed(snapshot?.executionTimings?.[execution.id])}
        />
      ),
    });
    const executionItems = (list: readonly Execution[]): HistoryItem[] =>
      list.flatMap((execution) => {
        const phase = phaseByExecution.get(execution.id);
        if (phase) {
          if (renderedGroups.has(phase.key)) return [];
          renderedGroups.add(phase.key);
          const standalone =
            !phase.block.active &&
            !phase.block.hasThinking &&
            phase.block.tools.length === 1 &&
            !['error', 'exhausted', 'rejected', 'cancelled', 'timeout'].includes(
              phase.block.tools[0]!.status,
            )
              ? executionItem(execution)
              : undefined;
          return [
            {
              key: `phase:${phase.key}`,
              version: standalone
                ? JSON.stringify([phase.block, standalone.version])
                : JSON.stringify(phase.block),
              mutable: phase.block.active,
              node: (
                <Box flexDirection="column">
                  <InkExecutionGroupView
                    group={{ ...phase, kind: 'readonly_tools' }}
                    columns={columns}
                  />
                  {standalone?.node}
                </Box>
              ),
            },
          ];
        }
        const group = grouped.get(execution.id);
        if (!group) return [executionItem(execution)];
        if (renderedGroups.has(group.key)) return [];
        renderedGroups.add(group.key);
        return [
          {
            key: `group:${group.key}`,
            version: JSON.stringify(group),
            mutable: group.executionIds.some((id) =>
              results.some((item) => item.id === id && historyMutable(item)),
            ),
            ...(group.kind === 'concurrent_subagents'
              ? {
                  subagentSteps: group.blocks.map((block) => block.steps.length),
                  renderWithLayout: (layout: SubagentLayout) => (
                    <InkExecutionGroupView group={group} columns={columns} {...layout} />
                  ),
                }
              : {}),
            node: <InkExecutionGroupView group={group} columns={columns} />,
          },
        ];
      });
    return [
      {
        key: 'header',
        // The header describes the originally opened Session. The footer owns
        // live Model changes, which must not reset native scrollback mid-turn.
        version: 'header',
        node: <TuiHeader {...facts} />,
      },
      ...localItems(null),
      ...transcript.flatMap((item, index): HistoryItem[] => {
        const message = item.message;
        const before = results.filter(
          (execution) =>
            !placed.has(execution.id) && standaloneAnchors.get(execution.id) === message.id,
        );
        for (const execution of before) placed.add(execution.id);
        const timing =
          message.outputBody && snapshot?.executionTimings?.[message.outputBody.executionId];
        const model = snapshot?.view.executions.find(
          (entry) =>
            entry.kind === 'model' &&
            belongs(message, entry) &&
            (entry.id === message.outputBody?.executionId ||
              (message.sourceIds ?? []).includes(entry.id)),
        );
        const related = results.filter((execution) => {
          const owner = callOwner(execution);
          return (
            !placed.has(execution.id) &&
            belongs(message, execution) &&
            (item.sourceIds.includes(execution.id) ||
              item.sourceIds.includes(owner.id) ||
              (message.outputBody !== undefined &&
                execution.parentExecutionId === message.outputBody.executionId) ||
              (owner.kind === 'tool' &&
                owner.toolCallId !== undefined &&
                item.kind === 'message' &&
                item.toolCalls.some((call) => call.id === owner.toolCallId)))
          );
        });
        if (item.kind === 'message') {
          const order = new Map(item.toolCalls.map((call, position) => [call.id, position]));
          related.sort(
            (first, second) =>
              (order.get(callOwner(first).toolCallId ?? '') ?? Infinity) -
              (order.get(callOwner(second).toolCallId ?? '') ?? Infinity),
          );
        }
        for (const candidate of results) {
          if (
            !placed.has(candidate.id) &&
            belongs(message, candidate) &&
            candidate.parentExecutionId &&
            related.some((parent) => parent.id === candidate.parentExecutionId) &&
            !related.includes(candidate)
          )
            related.push(candidate);
        }
        // Only message source/parent/call facts locate an execution inside a phase.
        // Otherwise it remains explicitly grouped after the Run's messages.
        const lastInRun = lastMessage.get(phaseKey(message)) === index;
        const remainder = lastInRun
          ? results.filter(
              (execution) =>
                !placed.has(execution.id) &&
                !related.includes(execution) &&
                belongs(message, execution),
            )
          : [];
        for (const execution of [...related, ...remainder]) placed.add(execution.id);
        const ownedResult =
          item.kind === 'tool-result' &&
          results.some(
            (execution) =>
              belongs(message, execution) &&
              (item.sourceIds.includes(execution.id) ||
                item.sourceIds.includes(callOwner(execution).id) ||
                callOwner(execution).toolCallId === item.call.id),
          );
        const body = loadedOutputs.get(message.id);
        const stream = streamViews.get(message.id);
        const verifyingOutput = verifyingOriginalOutput(message);
        const outputReadFailed = state.outputReadFailures.has(tuiModelOutputReadKey(message));
        const hideContent =
          !testDiagnostics &&
          (!!exploration?.suppressedNarrationMessageIds.has(message.id) ||
            (stream?.mode !== 'answer' && !!stream?.buffered));
        const suppressThought =
          !testDiagnostics &&
          (stream?.mode === 'answer' || !!exploration?.thoughtConsumedMessageIds.has(message.id));
        const hiddenSettledMessage =
          hideContent &&
          suppressThought &&
          message.status === 'complete' &&
          model?.status === 'succeeded' &&
          !model.modelRetry &&
          (!message.outputBody || body?.complete === true);
        const renderMessage = (hideBody: boolean, hideHeading = false, viewportRows?: number) =>
          item.kind === 'message' ? (
            <TuiMessage
              message={message}
              hideHeading={hideHeading}
              controller={controller}
              fullOutput={state.fullOutputs.get(message.id) ?? body?.content}
              verifyingOutput={verifyingOutput}
              outputReadFailed={outputReadFailed}
              reasoning={item.reasoning || stream?.reasoning}
              transcript={item}
              snapshot={snapshot}
              loadedOutputs={loadedOutputs}
              hasReadGroup={groups.some(
                (group) => group.messageId === message.id && group.kind === 'readonly_tools',
              )}
              modelStatus={currentActivityVerified(snapshot) ? model?.status : undefined}
              modelRetry={observedModelRetry(model, snapshot?.view.executions ?? [])}
              modelError={
                model?.status === 'failed' &&
                model.result &&
                typeof model.result === 'object' &&
                !Array.isArray(model.result) &&
                typeof model.result.code === 'string'
                  ? model.result.code
                  : undefined
              }
              elapsedMs={phaseElapsed(timing || undefined)}
              hideContent={hideBody}
              suppressThought={suppressThought}
              finalReasoning={stream?.finalReasoning}
              viewportRows={viewportRows}
            />
          ) : (
            <TuiToolResult item={item} />
          );
        return [
          ...executionItems(before),
          ...(!testDiagnostics &&
          (ownedResult || hiddenSettledMessage || superseded?.has(message.id))
            ? []
            : [
                {
                  key: `message:${message.id}`,
                  mutable:
                    message.status === 'incomplete' ||
                    verifyingOutput ||
                    (message.runId === submittedRunId && !!model && displayRefreshing) ||
                    stream?.buffered ||
                    (!!model && executionLive(model)) ||
                    related.some(historyMutable),
                  // Completed previews seal in source order. An explicit full
                  // read changes this version and rebuilds the static prefix.
                  version: JSON.stringify([
                    item,
                    state.fullOutputs.get(message.id),
                    body,
                    verifyingOutput,
                    outputReadFailed,
                    related,
                    snapshot?.toolLabels?.filter((label) =>
                      related.some((execution) => execution.id === label.executionId),
                    ),
                    timing,
                    model?.status,
                    model?.modelRetry,
                    model?.result,
                    hideContent,
                    suppressThought,
                    stream?.mode,
                    stream?.finalReasoning,
                  ]),
                  node:
                    item.kind === 'tool-result' ? (
                      <TuiToolResult item={item} />
                    ) : (
                      renderMessage(hideContent)
                    ),
                  liveNode:
                    item.kind === 'message' && message.status === 'incomplete'
                      ? renderMessage(hideContent, false, Math.max(1, rows - 8))
                      : undefined,
                },
              ].flatMap((entry): HistoryItem[] => {
                const identity = markdownIdentity(message);
                const prior = markdownStreams.current.get(identity);
                const content = terminalText(
                  state.fullOutputs.get(message.id) ?? body?.content ?? message.content,
                );
                const eligible =
                  item.kind === 'message' &&
                  message.role === 'assistant' &&
                  !hideContent &&
                  stream?.mode === 'answer' &&
                  !item.toolCalls.length &&
                  (message.outputBody?.toolCallCount ?? 0) === 0 &&
                  (prior !== undefined || message.status === 'incomplete');
                if (!eligible) {
                  markdownStreams.current.delete(identity);
                  return [entry];
                }
                const parsed = updateMarkdownParseCache(prior, content);
                const parts = partitionLiveMarkdown(parsed);
                if (!prior && !parts.stable.length) return [entry];
                // Without an exact live producer, this is a recorded preview version,
                // not a growing Model stream. Publish its bytes without claiming EOF.
                const recordedPreview = !model && !message.outputBody;
                const stableParts =
                  recordedPreview && parts.tail ? [...parts.stable, parts.tail] : parts.stable;
                const liveTail = recordedPreview ? undefined : parts.tail;
                markdownStreams.current.set(identity, parsed);
                const bodyNode = (part: NonNullable<typeof parts.tail>, mutable = false) => (
                  <Box paddingLeft={testDiagnostics ? 0 : 2}>
                    <TerminalMarkdown
                      content=""
                      parsedSlice={part.slice}
                      maxWidth={Math.max(1, columns - (testDiagnostics ? 0 : 2))}
                      viewportRows={mutable ? Math.max(1, rows - 8) : undefined}
                    />
                  </Box>
                );
                const tailNode = (mutable = false) => (
                  <Box flexDirection="column">
                    {liveTail && bodyNode(liveTail, mutable)}
                    {testDiagnostics && <Text dimColor>{message.status}</Text>}
                    {renderMessage(true, true)}
                  </Box>
                );
                return [
                  ...(testDiagnostics
                    ? [
                        {
                          key: `message:${message.id}:heading`,
                          version: JSON.stringify([message.role, message.id]),
                          node: (
                            <Text bold>
                              {message.role} [{terminalText(message.id)}]
                            </Text>
                          ),
                        },
                      ]
                    : []),
                  ...stableParts.map((part) => ({
                    key: `message:${message.id}:body:${part.key}`,
                    version: part.version,
                    node: bodyNode(part),
                  })),
                  {
                    key: `message:${message.id}:tail:${liveTail?.key ?? 'state'}`,
                    version: JSON.stringify([entry.version, liveTail?.version]),
                    mutable: entry.mutable,
                    node: tailNode(),
                    liveNode: entry.mutable ? tailNode(true) : undefined,
                  },
                ];
              })),
          ...executionItems(related),
          ...(remainder.length
            ? [
                {
                  key: `run-results:${message.id}`,
                  version: remainder.map((entry) => entry.id).join(','),
                  node: testDiagnostics ? (
                    <Text dimColor>{t('Recorded executions for this task')}</Text>
                  ) : null,
                  mutable: remainder.some(historyMutable),
                },
                ...executionItems(remainder),
              ]
            : []),
          ...localItems(message.id),
        ];
      }),
      ...executionItems(
        results.filter((execution) => !placed.has(execution.id) && !belongsToPending(execution)),
      ),
      ...(!testDiagnostics && pendingStart
        ? [
            {
              key: `pending-input:${pendingStart.commandId}`,
              mutable: true,
              version: JSON.stringify([pendingStart.content, startOutcomeUnknown]),
              node: (
                <Box flexDirection="column" marginBottom={1}>
                  <UserMessageBlock
                    content={terminalText(pendingStart.content)}
                    columns={columns}
                  />
                  {startOutcomeUnknown && (
                    <Text dimColor>
                      {t('Checking the original request automatically in its Session')}
                    </Text>
                  )}
                </Box>
              ),
            },
          ]
        : []),
      ...executionItems(
        results.filter((execution) => !placed.has(execution.id) && belongsToPending(execution)),
      ),
      ...(state.mcpPromptSelections ?? []).map((selection) => ({
        key: `prompt:${selection.id}`,
        version: selection.command,
        node: (
          <UserMessageBlock content={terminalText(`/${selection.command}`)} columns={columns} />
        ),
      })),
      ...((testDiagnostics || longQuestionMaterial(form, step, columns, rows)) && card
        ? [
            {
              key: `card:${interactionKey(card)}`,
              mutable: true,
              version: JSON.stringify([
                card,
                form,
                step,
                state.attachments.get(interactionKey(card)),
              ]),
              node: (
                <Box flexDirection="column">
                  <Text bold>
                    {testDiagnostics ? (
                      <>
                        {card.kind} [{terminalText(card.id)}
                        {t('] original Session')} {terminalText(card.sessionId)} {t('· revision')}{' '}
                        {card.revision}
                      </>
                    ) : (
                      t(
                        card.kind === 'approval'
                          ? 'Approval'
                          : card.kind === 'plan_review'
                            ? 'Plan review'
                            : 'Question',
                      )
                    )}
                  </Text>
                  {Object.entries(card.request as Record<string, unknown>)
                    .filter(
                      ([key, value]) =>
                        ['title', 'question', 'description'].includes(key) &&
                        typeof value === 'string',
                    )
                    .map(([key, value]) => (
                      <Text key={key}>{terminalText(String(value))}</Text>
                    ))}
                  {form && step !== undefined ? (
                    <QuestionMaterial form={form} step={step} />
                  ) : testDiagnostics ? (
                    <Text>
                      {terminalText(
                        JSON.stringify(
                          Object.fromEntries(
                            Object.entries(card.request as Record<string, unknown>).filter(
                              ([key, value]) =>
                                !(
                                  ['title', 'question', 'description'].includes(key) &&
                                  typeof value === 'string'
                                ),
                            ),
                          ),
                          null,
                          2,
                        ),
                      )}
                    </Text>
                  ) : (
                    <TuiResult value={card.request} />
                  )}
                </Box>
              ),
            },
          ]
        : []),
    ];
  }, [
    messages,
    executions,
    state.fullOutputs,
    state.outputReadFailures,
    loadedOutputs,
    state.attachments,
    state.mcpPromptSelections,
    pendingStart,
    submittedRunId,
    displayRefreshing,
    startOutcomeUnknown,
    localMessages,
    state.sessionId,
    card,
    form,
    step,
    controller,
    t,
    collapsed,
    facts,
    testDiagnostics,
    snapshot,
    columns,
    rows,
    streamRender,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: New timeline items mutate the stream refs and must schedule their final reasoning flush.
  useEffect(() => {
    const pending = [...streams.current.values()].filter((stream) => stream.finalReasoningPreview);
    if (!pending.length) return;
    let current = true;
    void waitUntilRenderFlush()
      .then(() => {
        if (!current) return;
        let settled = false;
        for (const stream of pending) {
          if (streams.current.get(stream.identity) !== stream) continue;
          streams.current.set(stream.identity, settleInkModelStream(stream));
          settled = true;
        }
        if (settled) setStreamRender((version) => version + 1);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [items, waitUntilRenderFlush]);
  // Preserve the original Ink ownership split: immutable prefix goes to native
  // scrollback once; the first mutable item and following rows remain live.
  const mutableIndex = items.findIndex((item) => item.mutable);
  const materialStatic =
    !!card &&
    (card.kind === 'approval' ||
      testDiagnostics ||
      longQuestionMaterial(form, step, columns, rows));
  const sealed = materialStatic || mutableIndex < 0 ? items : items.slice(0, mutableIndex);
  const live = materialStatic || mutableIndex < 0 ? [] : items.slice(mutableIndex);
  const attachment = card && state.attachments.get(interactionKey(card));
  const attachmentItem: HistoryItem | undefined =
    card && attachment !== undefined
      ? {
          key: `attachment:${interactionKey(card)}`,
          version: attachment,
          node: (
            <Box flexDirection="column">
              <Text bold>{t('Approval material')}</Text>
              <Text>{terminalText(attachment)}</Text>
            </Box>
          ),
        }
      : undefined;
  const [committed, setCommitted] = useState({ scope, items: sealed, epoch: 0, materialStatic });
  const replace = committed.scope !== scope;
  let history = committed;
  const changedPrefix = committed.items
    .filter((item) => !item.key.startsWith('attachment:'))
    .some((previous, index) => {
      const next = items[index];
      return (
        !next ||
        previous.key !== next.key ||
        ((!previous.mutable || previous.key.startsWith('card:')) &&
          previous.version !== next.version)
      );
    });
  if (replace || changedPrefix || (committed.materialStatic && !materialStatic)) {
    // Verified late bodies and source-order changes cannot keep an old Static
    // node. Ordinary mutable status updates stay live and never replay history.
    history = {
      scope,
      items: [...sealed, ...(attachmentItem ? [attachmentItem] : [])],
      epoch: committed.epoch + 1,
      materialStatic,
    };
    setCommitted(history);
  } else {
    const committedKeys = new Set(committed.items.map((item) => item.key));
    // Ink owns one Static node. Attachments join that append-only output stream
    // so opening and closing their card cannot detach the transcript's writer.
    const additions = [...sealed, ...(attachmentItem ? [attachmentItem] : [])].filter(
      (item) => !committedKeys.has(item.key),
    );
    if (additions.length || committed.materialStatic !== materialStatic) {
      history = { ...committed, materialStatic, items: [...committed.items, ...additions] };
      setCommitted(history);
    }
  }
  const liveItems = live.filter(
    (item) =>
      !history.items.some((saved) => saved.key === item.key && saved.version === item.version),
  );
  const layouts = subagentLayouts(liveItems, rows, history.items.length > 1);
  useInsertionEffect(() => {
    if (history.epoch && stdout.isTTY) write('\u001b[2J\u001b[3J\u001b[H');
  }, [history.epoch, stdout, write]);
  return (
    <Box
      flexDirection="column"
      flexShrink={1}
      minHeight={0}
      marginBottom={items.length > 1 ? 1 : 0}
    >
      <Box height={0} overflow="hidden">
        {/* Static is absolutely positioned; a long Tool line must not enlarge
            its cell grid beyond the terminal width for every later body row. */}
        <Static key={history.epoch} items={history.items} style={{ width: columns }}>
          {(item) => (
            <Box key={item.key} flexDirection="column">
              {item.node}
            </Box>
          )}
        </Static>
      </Box>
      {!hideLive && liveItems.length > 0 && (
        <Box
          flexDirection="column"
          flexShrink={1}
          minHeight={0}
          maxHeight={Math.max(1, rows - 8)}
          overflowY="hidden"
          justifyContent="flex-end"
        >
          {liveItems.map((item) => (
            <Box key={item.key} flexDirection="column">
              {item.renderWithLayout && layouts.has(item.key)
                ? item.renderWithLayout(layouts.get(item.key)!)
                : (item.liveNode ?? item.node)}
            </Box>
          ))}
        </Box>
      )}
      {!hideLive && snapshot?.planProgress && <InkTaskProgress plan={snapshot.planProgress} />}
      {!hideLive && snapshot?.compactionPhase && (
        <CompactionProgress phase={snapshot.compactionPhase} />
      )}
    </Box>
  );
}
function TuiMessage({
  message,
  controller,
  fullOutput,
  verifyingOutput,
  outputReadFailed,
  reasoning,
  transcript,
  snapshot,
  loadedOutputs,
  modelStatus,
  modelRetry,
  modelError,
  elapsedMs,
  hasReadGroup,
  hideContent = false,
  suppressThought = false,
  finalReasoning,
  hideHeading = false,
  viewportRows,
}: {
  message: Message;
  viewportRows?: number;
  hideHeading?: boolean;
  controller: TuiController;
  fullOutput?: string;
  verifyingOutput?: boolean;
  outputReadFailed?: boolean;
  reasoning?: string;
  transcript: TuiTranscriptMessage;
  snapshot?: import('./controller').TuiSnapshot;
  loadedOutputs?: ReadonlyMap<string, ModelOutputSnapshot['output']>;
  modelStatus?: Execution['status'];
  modelRetry?: Execution['modelRetry'];
  modelError?: string;
  elapsedMs?: number;
  hasReadGroup?: boolean;
  hideContent?: boolean;
  suppressThought?: boolean;
  finalReasoning?: string;
}) {
  const { t, testDiagnostics } = useTuiPresentation();
  const { stdout } = useStdout();
  const paddingLeft = !testDiagnostics && message.role === 'assistant' ? 2 : 0;
  const maxWidth = Math.max(1, (stdout.columns || 80) - paddingLeft);
  // Thought owns its indicator spacing; only message content inherits reply padding.
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box flexDirection="column" paddingLeft={paddingLeft}>
        {!hideHeading &&
          (testDiagnostics ? (
            <Text bold>
              {message.role} {'['}
              {terminalText(message.id)}
              {']'} {message.status}
            </Text>
          ) : (
            message.role !== 'assistant' &&
            message.role !== 'user' && (
              <Text bold>{t(message.role === 'tool' ? 'Tool result' : 'System')}</Text>
            )
          ))}
        {modelRetry && (
          <Text color="yellow">
            {t('Retrying')} {modelRetry.attempt}
            {modelRetry.maxAttempts === null ? '' : `/${modelRetry.maxAttempts}`}
          </Text>
        )}
        {modelError && <Text color="red">{terminalText(modelError)}</Text>}
        {!testDiagnostics &&
          !modelError &&
          message.status === 'incomplete' &&
          !['planned', 'dispatching', 'running', 'succeeded'].includes(modelStatus ?? '') && (
            <Text color="yellow">{t('Incomplete response')}</Text>
          )}
      </Box>
      {message.role === 'assistant' &&
        !suppressThought &&
        (reasoning ||
          transcript.toolCalls.length > 0 ||
          (message.outputBody && message.outputBody.reasoningBytes !== '0')) && (
          <Box flexDirection="column">
            {testDiagnostics ? (
              <TuiThoughtPhase
                reasoning={reasoning}
                toolCount={transcript.toolCalls.length}
                active={modelStatus === 'running' || modelStatus === 'dispatching'}
                settled={
                  !!modelStatus &&
                  ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(modelStatus)
                }
                expanded={false}
                timing={elapsedMs === undefined ? undefined : { elapsedMs }}
              />
            ) : (
              snapshot &&
              !hasReadGroup && (
                <InkThought
                  message={message}
                  snapshot={snapshot}
                  loadedOutputs={loadedOutputs}
                  columns={stdout.columns || 80}
                  finalReasoning={finalReasoning}
                />
              )
            )}
          </Box>
        )}
      <Box flexDirection="column" paddingLeft={paddingLeft}>
        {!hideContent &&
          (!testDiagnostics && message.role === 'user' ? (
            <UserMessageBlock
              content={terminalText(fullOutput ?? message.content)}
              columns={stdout.columns || 80}
            />
          ) : (
            <Box
              marginTop={
                !testDiagnostics &&
                !suppressThought &&
                message.role === 'assistant' &&
                (reasoning || (message.outputBody && message.outputBody.reasoningBytes !== '0'))
                  ? 1
                  : 0
              }
            >
              <TerminalMarkdown
                content={fullOutput ?? message.content}
                maxWidth={maxWidth}
                viewportRows={viewportRows}
                streaming={
                  message.status === 'incomplete' &&
                  ['planned', 'dispatching', 'running'].includes(modelStatus ?? '')
                }
              />
            </Box>
          ))}
        {testDiagnostics && <TuiToolCalls item={transcript} />}

        {message.outputBody && message.outputBody.toolCallCount > transcript.toolCalls.length && (
          <Text dimColor>{t('Tool calls not fully loaded; Ctrl+O reads verified full body')}</Text>
        )}
        {message.outputBody && fullOutput === undefined && !verifyingOutput && (
          <Text>
            {t(
              outputReadFailed
                ? 'Could not read full reply.'
                : 'Recorded Model output preview only;',
            )}{' '}
            {message.outputBody.readAvailability === 'unsupported' ||
            message.contentFormat === 'unsupported'
              ? t('full read unsupported')
              : controller.port.readModelOutput
                ? t('Ctrl+O reads verified full body')
                : t('full reader unavailable')}{' '}
            {testDiagnostics && (
              <>
                {'('}
                {message.outputBody.contentBytes} {t('bytes,')}{' '}
                {message.outputBody.complete ? t('complete') : t('incomplete prefix')}
                {').'}
              </>
            )}
          </Text>
        )}
      </Box>
    </Box>
  );
}
function phaseElapsed(
  timing?: NonNullable<import('./controller').TuiSnapshot['executionTimings']>[string],
): number | undefined {
  return timing?.availability === 'recorded_dispatch' &&
    timing.startedAt !== undefined &&
    timing.finishedAt !== undefined &&
    timing.finishedAt >= timing.startedAt
    ? timing.finishedAt - timing.startedAt
    : undefined;
}

function terminalModelProviderMessage(execution: Execution, view: SessionView | undefined) {
  const result = execution.result;
  const failure =
    result && typeof result === 'object' && !Array.isArray(result) ? result.modelFailure : null;
  const message =
    failure && typeof failure === 'object' && !Array.isArray(failure)
      ? failure.providerMessage
      : null;
  if (
    typeof message !== 'string' ||
    !message.length ||
    message.length > 512 ||
    execution.kind !== 'model' ||
    execution.status !== 'failed' ||
    !view ||
    execution.originStoreId !== view.storeId ||
    execution.sessionId !== view.session.id ||
    !view.runs.some(
      (run) =>
        run.id === execution.runId &&
        run.originStoreId === execution.originStoreId &&
        run.sessionId === execution.sessionId &&
        run.status === 'failed' &&
        !run.isActive &&
        run.reason === 'model_reconnect_exhausted',
    )
  )
    return undefined;
  const latest = view.executions
    .filter(
      (item) =>
        item.kind === 'model' &&
        item.runId === execution.runId &&
        item.sessionId === execution.sessionId &&
        item.originStoreId === execution.originStoreId &&
        !isSessionTitleExecution(item, view.executions),
    )
    .at(-1);
  return latest?.id === execution.id ? message : undefined;
}

function TuiExecution({
  execution,
  snapshot,
  loadedOutputs,
  collapsed,
  elapsedMs,
  maxVisibleSteps,
}: {
  execution: Execution;
  snapshot?: import('./controller').TuiSnapshot;
  loadedOutputs?: ReadonlyMap<string, ModelOutputSnapshot['output']>;
  collapsed: boolean;
  elapsedMs?: number;
  maxVisibleSteps?: number;
}) {
  const { t, testDiagnostics } = useTuiPresentation();
  const { stdout } = useStdout();
  if (execution.kind === 'model' && snapshot) {
    const retry = observedModelRetry(execution, snapshot.view.executions);
    const result = execution.result;
    const providerMessage = terminalModelProviderMessage(execution, snapshot.view);
    return (
      <Box flexDirection="column" marginBottom={1}>
        {retry && (
          <Text color="yellow">
            {t('Retrying')} {retry.attempt}
            {retry.maxAttempts === null ? '' : `/${retry.maxAttempts}`}
          </Text>
        )}
        <Text color="red">
          {terminalText(
            providerMessage ??
              (result &&
              typeof result === 'object' &&
              !Array.isArray(result) &&
              typeof result.code === 'string'
                ? result.code
                : t('Model failed')),
          )}
        </Text>
      </Box>
    );
  }
  if (!testDiagnostics && snapshot)
    return (
      <InkExecution
        execution={execution}
        snapshot={snapshot}
        loadedOutputs={loadedOutputs}
        expanded={collapsed ? false : undefined}
        maxVisibleSteps={maxVisibleSteps}
        columns={stdout.columns || 80}
      />
    );
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text>
        {!testDiagnostics &&
          (execution.status === 'succeeded'
            ? '✓ '
            : execution.status === 'failed'
              ? '✗ '
              : execution.status === 'outcome_unknown'
                ? '! '
                : '⋄ ')}
        {terminalText(execution.definitionId)}{' '}
        {testDiagnostics && (
          <>
            {'['}
            {terminalText(execution.id)}
            {']'}{' '}
          </>
        )}
        {testDiagnostics ? execution.status : t(execution.status)}
        {elapsedMs !== undefined && ` · ${t('Recorded phase')}: ${(elapsedMs / 1000).toFixed(1)}s`}
      </Text>
      {collapsed ? (
        <Text dimColor>{t('Result collapsed')}</Text>
      ) : (
        <Box paddingLeft={testDiagnostics ? 0 : 2}>
          <TuiResult value={execution.result} />
        </Box>
      )}
      {execution.cancelRequestedAt !== null &&
        ['planned', 'dispatching', 'running'].includes(execution.status) && (
          <Text color="yellow">{t(' · cancel requested; cleanup not confirmed')}</Text>
        )}
    </Box>
  );
}
