import {
  type Interaction,
  type Message,
  type ModelOutputSnapshot,
  readApprovalOptions,
  requiresInteractionAttachment,
  type SessionView,
} from '@kite-ai/client';
import { Box, Static, useApp, useInput, usePaste, useStdout } from 'ink';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { TuiApprovalPanel } from './approval-panel';
import { interactionKey } from './cards';
import {
  hasPendingRootCancellation,
  type TuiChromeFacts,
  TuiFooter,
  TuiHeader,
  TuiOverlayFrame,
  TuiRecordedPhaseTime,
} from './chrome';
import { additionalTuiCommands, fixedTuiCommands } from './commands';
import { ComposerBuffer, composerDisplay } from './composer';
import { isCtrlCBatch, TuiComposer } from './composer-input';
import {
  activity,
  currentActivityVerified,
  type TuiController,
  type TuiSnapshot,
  terminalText,
  tuiModelOutputReadKey,
} from './controller';
import { TuiExecutionPanel } from './execution-panel';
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
import type { FileToken } from './file-candidates';
import { TuiFileRecoveryPanel } from './file-recovery-panel';
import { TuiHelpPanel } from './help-panel';
import CompactionProgress from './ink/CompactionProgress';
import { type MarkdownParseCache, updateMarkdownParseCache } from './ink/MarkdownBlock';
import { wrapDisplayLines } from './ink/soft-wrap';
import UserMessageBlock from './ink/UserMessageBlock';
import { useInkWindowSize } from './ink/window-size';
import { partitionLiveMarkdown } from './live-markdown';
import { TuiManagementRequestsPanel } from './management-requests-panel';
import { TerminalMarkdown } from './markdown';
import { TuiMcpPanel } from './mcp-panel';
import { isMcpProviderQuestion } from './mcp-provider-question';
import { isMcpSourceQuestion, sourceDecisions } from './mcp-source-question';
import { TuiModelPanel } from './model-panel';
import {
  advanceInkModelStream,
  type InkModelStreamState,
  inkModelStreamVisibility,
  observedModelRetry,
  settleInkModelStream,
} from './model-stream-presentation';
import { TuiOnboarding } from './onboarding-panel';
import { TuiPanelViewport } from './panel-viewport';
import { TuiPermissionPanel } from './permission-panel';
import { TuiPlanReviewPanel } from './plan-review-panel';
import { TuiPreferencePanel } from './preference-panel';
import { TuiText as Text, TuiPresentationProvider, useTuiPresentation } from './presentation';
import {
  type QuestionDraft,
  questionAnswer,
  questionDraft,
  questionEditingText,
  questionForm,
  questionValue,
  toggleQuestionChoice,
} from './question';
import {
  QuestionMaterial,
  QuestionPanel,
  questionInputWidth,
  TuiAnswerInput,
} from './question-panel';
import { TuiRecoveryPanel } from './recovery-panel';
import { TuiResult } from './result';
import { TuiSessionChooser } from './session-chooser';
import { TuiSkillsPanel } from './skills-panel';
import { TuiStatusPanel } from './status-panel';
import { type SubagentLayout, subagentLayouts } from './subagent-layout';
import {
  projectTuiMessages,
  TuiThoughtPhase,
  TuiToolCalls,
  TuiToolResult,
  type TuiTranscriptMessage,
} from './transcript';

export * from './controller';
export { TuiErrorBoundary } from './error-boundary';
export { useInkWindowSize } from './ink/window-size';
export { TerminalMarkdown } from './markdown';
export * from './mcp-auth';
export * from './mcp-connection';
export * from './mcp-reconnection';
export * from './mcp-source';
export * from './mcp-source-mutation';
export type {
  TuiOnboardingConnection,
  TuiOnboardingPort,
  TuiOnboardingResult,
  TuiOnboardingSnapshot,
} from './onboarding';
export { TuiOnboarding } from './onboarding-panel';
export { translateTuiLabel } from './presentation';

/** Ink presentation on public Server ports. Host owns admission and Service lifetime. */
export function TuiSession({
  controller,
  testDiagnostics = false,
  onQuit,
  onReadinessChange,
  availableRows,
}: {
  controller: TuiController;
  testDiagnostics?: boolean;
  onQuit?: () => void;
  onReadinessChange?: (ready: boolean) => void;
  /** Dynamic rows left after Host chrome; native history remains outside this budget. */
  availableRows?: number;
}) {
  const state = useSyncExternalStore(controller.subscribe, () => controller.state);
  const [admittedWorkspace, setAdmittedWorkspace] = useState<string>();
  const workspaceId = state.snapshot?.view.session.workspaceId;
  const gated = controller.port.onboarding && workspaceId && admittedWorkspace !== workspaceId;
  useEffect(() => {
    onReadinessChange?.(!gated && !state.snapshot?.environment?.observer);
  }, [gated, onReadinessChange, state.snapshot?.environment?.observer]);
  return (
    <TuiPresentationProvider
      value={{
        preferences: state.preferences,
        testDiagnostics,
        activityVerified: currentActivityVerified(state.snapshot),
      }}
    >
      {gated ? (
        <TuiOnboarding
          key={workspaceId}
          port={controller.port.onboarding!}
          workspaceId={workspaceId}
          path={state.snapshot!.environment?.workspacePath ?? workspaceId}
          onReady={() => {
            setAdmittedWorkspace(workspaceId);
            if (controller.state.sessionId) void controller.select(controller.state.sessionId);
          }}
          onExit={onQuit ?? (() => void controller.routeCommand('/exit'))}
        />
      ) : (
        <TuiSessionView controller={controller} onQuit={onQuit} availableRows={availableRows} />
      )}
    </TuiPresentationProvider>
  );
}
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
function longQuestionMaterial(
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
const executionDisplayKey = (execution: Execution) =>
  JSON.stringify([execution.originStoreId, execution.sessionId, execution.id]);
const titleJob = (execution: Execution) =>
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

function verifiedModelContext(snapshot: TuiSnapshot | undefined) {
  const context = snapshot?.environment?.context;
  return context &&
    context.storeId === snapshot?.storeId &&
    context.sessionId === snapshot?.view.session.id &&
    context.runId === snapshot?.environment?.runtimeModel?.runId
    ? context
    : undefined;
}

function chromeFacts(
  state: Pick<TuiController['state'], 'snapshot' | 'models' | 'permissions'>,
): TuiChromeFacts {
  const selected = state.models?.models.find((model) => model.id === state.models?.defaultModelId);
  const environment = state.snapshot?.environment;
  const nextModelName = selected?.model ?? selected?.id ?? environment?.modelName;
  const nextEffort = selected ? (selected.reasoningEffort ?? undefined) : environment?.effort;
  const current = environment?.runtimeModel;
  const context = verifiedModelContext(state.snapshot);
  const nextModelId = selected?.id ?? environment?.modelId;
  const sameModel = current?.active || context?.modelId === nextModelId;
  const forecast = verifiedNextContext(state.snapshot);
  const samePreset =
    current?.active ||
    (sameModel &&
      (!selected ||
        selected.reasoningEffort === undefined ||
        selected.reasoningEffort === current?.effort));
  const localInputTokens = forecast?.localInputTokens;
  const usableInputTokens = selected
    ? selected.usableInputTokens
    : environment?.modelUsableInputTokens;
  const nextContext = samePreset
    ? forecast
    : forecast && nextModelId && localInputTokens !== undefined
      ? {
          ...forecast,
          modelId: nextModelId,
          source: 'local_estimate' as const,
          measuredInputTokens: 0,
          estimatedInputTokens: localInputTokens,
          totalInputTokens: localInputTokens,
          baselineExecutionId: undefined,
          usableInputTokens,
          utilization: usableInputTokens ? localInputTokens / usableInputTokens : undefined,
        }
      : undefined;
  return {
    ...environment,
    context: sameModel ? context : undefined,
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
  return context &&
    next &&
    next.storeId === context.storeId &&
    next.sessionId === context.sessionId &&
    next.runId === context.runId &&
    next.modelId === context.modelId &&
    next.contextSelectionId === snapshot?.view.session.contextSelectionId &&
    next.modelInputExecutionId === context.executionId
    ? next
    : undefined;
}

/** Ink owns the emitted bytes; these are only the current immutable render items. */
function TuiHistory({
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
  const { snapshot, models, permissions } = state;
  const facts = useMemo(() => {
    const facts = chromeFacts({ snapshot, models, permissions });
    // The static header carries the selection; live Run model details belong in the footer.
    return !testDiagnostics && facts.nextModelName
      ? { ...facts, modelName: facts.nextModelName, effort: facts.nextEffort }
      : facts;
  }, [snapshot, models, permissions, testDiagnostics]);
  const scope = JSON.stringify([
    state.snapshot?.storeId,
    state.snapshot?.view.session.workspaceId,
    state.sessionId,
    state.preferences.resolvedLanguage,
    facts.modelName,
    facts.effort,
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
    const historyMutable = (execution: Execution) =>
      inkExecutionHistoryMutable(execution, snapshot);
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
        version: JSON.stringify([facts.modelName, facts.effort, facts.workspacePath]),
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
          ...(!testDiagnostics && (ownedResult || hiddenSettledMessage)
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
                      {t('Outcome unknown')} ·{' '}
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

function TuiSessionView({
  controller,
  onQuit,
  availableRows,
}: {
  controller: TuiController;
  onQuit?: () => void;
  availableRows?: number;
}) {
  const { stdout } = useStdout();
  const { rows } = useInkWindowSize();
  const fileQuery = useCallback(
    (token?: FileToken) => {
      void controller.readFileCandidates(token);
    },
    [controller],
  );
  const { t, testDiagnostics } = useTuiPresentation();
  const display = (part: ComposerBuffer['parts'][number]) => composerDisplay(part, t);
  const state = useSyncExternalStore(controller.subscribe, () => controller.state);
  const identityError = [state.observationError, state.error].find((error) =>
    /(?:store_changed|identity_mismatch|connection_not_admitted)$/.test(error ?? ''),
  );
  const visibleError = testDiagnostics
    ? state.error
    : (identityError ?? (state.errorSource ? undefined : state.error));
  const verifiedContext = verifiedModelContext(state.snapshot);
  const nextContext = chromeFacts(state).nextContext;
  const resultScope = JSON.stringify([controller.port.storeId, state.sessionId]);
  const resultExecutions = controller.visibleExecutions.filter(
    (item) => item.kind !== 'model' && (testDiagnostics || !titleJob(item)),
  );
  const resultKeys = new Set(
    state.snapshot?.view.executions
      .filter((item) => item.kind !== 'model')
      .map(executionDisplayKey),
  );
  const tail = resultExecutions.at(-1);
  const [savedDisplay, setResultDisplay] = useState({
    scope: resultScope,
    collapsed: new Set<string>(),
  });
  let resultDisplay = savedDisplay;
  if (savedDisplay.scope !== resultScope) {
    resultDisplay = { scope: resultScope, collapsed: new Set() };
    setResultDisplay(resultDisplay);
  } else if ([...savedDisplay.collapsed].some((key) => !resultKeys.has(key))) {
    resultDisplay = {
      ...savedDisplay,
      collapsed: new Set([...savedDisplay.collapsed].filter((key) => resultKeys.has(key))),
    };
    setResultDisplay(resultDisplay);
  }
  const resultDisplayRef = useRef(resultDisplay);
  resultDisplayRef.current = resultDisplay;
  const jobs =
    state.snapshot?.view.executions.filter(
      (execution) =>
        execution.kind === 'job' &&
        execution.sessionId === state.sessionId &&
        execution.originStoreId === state.snapshot?.storeId,
    ) ?? [];
  const unfinishedJobs = jobs.filter((job) =>
    ['planned', 'dispatching', 'running'].includes(job.status),
  ).length;
  const unknownJobs = jobs.filter((job) => job.status === 'outcome_unknown').length;
  const composers = useRef(new Map<string, ComposerBuffer>());
  const composerScope = JSON.stringify([
    state.snapshot?.storeId,
    state.snapshot?.view.session.workspaceId,
    state.sessionId,
  ]);
  let composer = composers.current.get(composerScope);
  if (!composer) {
    composer = new ComposerBuffer();
    composers.current.set(composerScope, composer);
  }
  composer.commands = [
    ...fixedTuiCommands,
    ...(state.draft.trim().length > 1 ? additionalTuiCommands : []),
    ...[...(state.mcpPromptCommands?.keys() ?? [])].map((name) => `/${name}`),
  ];
  composer.commandDescriptions = Object.fromEntries([
    ...[...(state.mcpPromptCommands?.values() ?? [])].map((entry) => [
      `/${entry.command}`,
      terminalText(
        typeof entry.descriptor.description === 'string' ? entry.descriptor.description : '',
      ),
    ]),
  ]);
  useEffect(() => {
    if (!state.sessionId) return;
    if (controller.port.skills) void controller.refreshSkillCommands();
    if (controller.port.mcp?.readDirectory) void controller.refreshMcpPromptCommands();
  }, [controller, state.sessionId]);
  const [chooser, setChooser] = useState(false);
  const [cardChooser, setCardChooser] = useState(false);
  const [cardIndex, setCardIndex] = useState(0);
  const [cardOptions, setCardOptions] = useState<readonly Interaction[]>([]);
  const [selectedCard, setSelectedCard] = useState<string>();
  const cardDrafts = useRef(new Map<string, ComposerBuffer>());
  const sourceChoiceRef = useRef(new Map<string, number>());
  const approvalChoiceRef = useRef(new Map<string, number>());
  const [sourceChoices, renderSourceChoices] = useState(sourceChoiceRef.current);
  const [approvalChoices, renderApprovalChoices] = useState(approvalChoiceRef.current);
  // Native keys can arrive before React paints the next selection. Enter must
  // use the answer selected by those keys, never a stale approval default.
  const setSourceChoices = useCallback(
    (update: Map<string, number> | ((value: Map<string, number>) => Map<string, number>)) => {
      sourceChoiceRef.current =
        typeof update === 'function' ? update(sourceChoiceRef.current) : update;
      renderSourceChoices(sourceChoiceRef.current);
    },
    [],
  );
  const setApprovalChoices = useCallback(
    (update: Map<string, number> | ((value: Map<string, number>) => Map<string, number>)) => {
      approvalChoiceRef.current =
        typeof update === 'function' ? update(approvalChoiceRef.current) : update;
      renderApprovalChoices(approvalChoiceRef.current);
    },
    [],
  );
  const questionDrafts = useRef(new Map<string, QuestionDraft>());
  const [, renderQuestion] = useState(0);
  const [panelIndex, setPanelIndex] = useState(0);
  const lastCancelKey = useRef<number | undefined>(undefined);
  const cancelTask = (batch = false) => {
    const now = Date.now();
    if (!batch && lastCancelKey.current !== undefined && now - lastCancelKey.current < 1000) {
      lastCancelKey.current = undefined;
      if (onQuit) onQuit();
      else void controller.routeCommand('/exit');
      return;
    }
    lastCancelKey.current = batch ? undefined : now;
    void controller.cancel();
  };
  // A programmatic Session switch must not inherit a previous exit gesture.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on selected Session identity.
  useEffect(() => {
    lastCancelKey.current = undefined;
  }, [state.sessionId]);
  useInput((input, key) => {
    if (key.ctrl && input === 'p' && controller.port.permissions) {
      setChooser(false);
      setCardChooser(false);
      void controller.openPermissions();
    }
  });
  useEffect(() => {
    if (state.chooserRequested) {
      void controller.list();
      setChooser(true);
      controller.closePanel();
    }
  }, [state.chooserRequested, controller]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed selection closes the local chooser.
  useEffect(() => {
    setChooser(false);
  }, [state.sessionId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: selection change resets the finite panel cursor.
  useEffect(() => {
    setPanelIndex(0);
  }, [state.panel, state.sessionId]);
  const cards = state.snapshot?.interactions.filter((i) => i.state === 'pending') ?? [];
  const selectedTarget = selectedCard
    ? JSON.stringify(JSON.parse(selectedCard).slice(0, 4))
    : undefined;
  const card =
    cards.find((i) => interactionKey(i) === selectedCard) ??
    cards.find(
      (i) => JSON.stringify(JSON.parse(interactionKey(i)).slice(0, 4)) === selectedTarget,
    ) ??
    cards.find((item) => {
      const snapshot = state.snapshot;
      return (
        !!snapshot &&
        item.originStoreId === snapshot.storeId &&
        item.sessionId === snapshot.view.session.id &&
        item.presentationSessionId === snapshot.view.session.id &&
        snapshot.view.executions.some(
          (execution) =>
            execution.id === item.executionId &&
            execution.originStoreId === snapshot.storeId &&
            execution.sessionId === item.sessionId &&
            execution.runId === item.runId &&
            ['planned', 'dispatching', 'running'].includes(execution.status),
        ) &&
        (item.runId === null ||
          snapshot.view.runs.some(
            (run) =>
              run.id === item.runId &&
              run.originStoreId === snapshot.storeId &&
              run.sessionId === item.sessionId &&
              run.isActive,
          ))
      );
    });
  // An explicitly opened management page owns focus until its own close/back
  // gesture. Pending cards remain unchanged and become actionable on the main
  // screen; they cannot silently hide a still-mounted navigation stack.
  const blockingPanel = state.panel;
  const fullReadAttempts = useRef(new Set<string>());
  const attachmentReadAttempts = useRef(new Set<string>());
  const submittedRun = controller.submittedRun;
  const finishedModel =
    submittedRun?.status === 'completed'
      ? state.snapshot?.view.executions
          .filter(
            (execution) =>
              execution.kind === 'model' &&
              execution.sessionId === submittedRun.sessionId &&
              execution.originStoreId === submittedRun.originStoreId &&
              execution.runId === submittedRun.id &&
              execution.status === 'succeeded',
          )
          .at(-1)
      : undefined;
  const finishedMessage =
    submittedRun?.status === 'completed'
      ? state.snapshot?.messages
          .filter(
            (message) =>
              message.role === 'assistant' &&
              message.sessionId === submittedRun.sessionId &&
              message.runId === submittedRun.id &&
              !message.originMessage &&
              (finishedModel
                ? message.outputBody?.executionId === finishedModel.id ||
                  message.sourceIds?.includes(finishedModel.id)
                : (message.outputBody?.toolCallCount ?? message.toolCalls?.length ?? 0) === 0),
          )
          .at(-1)
      : undefined;
  const loadingReply =
    submittedRun?.status === 'completed' &&
    (finishedMessage
      ? (finishedMessage.status === 'incomplete' &&
          state.domains?.history?.phase !== 'unavailable') ||
        (!!finishedMessage.outputBody?.complete &&
          finishedMessage.outputBody.readAvailability !== 'unsupported' &&
          finishedMessage.contentFormat !== 'unsupported' &&
          !!controller.port.readModelOutput &&
          !state.outputReadFailures.has(tuiModelOutputReadKey(finishedMessage)) &&
          !state.fullOutputs.has(finishedMessage.id))
      : state.domains?.history?.phase === 'refreshing');
  const settledPresentationId =
    submittedRun &&
    !submittedRun.isActive &&
    !loadingReply &&
    state.domains?.display?.phase !== 'refreshing' &&
    (submittedRun.status !== 'completed' || finishedMessage?.status === 'complete') &&
    controller.composerDraft === state.draft &&
    !(
      state.intent?.commandId === state.startSubmission?.commandId &&
      state.intent?.phase === 'submitting'
    )
      ? submittedRun.id
      : undefined;
  useEffect(() => {
    if (settledPresentationId) controller.finishStartPresentation(settledPresentationId);
  }, [controller, settledPresentationId]);
  useEffect(() => {
    if (testDiagnostics) return;
    const current = new Set<string>();
    for (const message of state.snapshot?.messages ?? []) {
      if (
        !message.outputBody?.complete ||
        message.status !== 'complete' ||
        message.outputBody.readAvailability === 'unsupported' ||
        message.contentFormat === 'unsupported'
      )
        continue;
      const key = tuiModelOutputReadKey(message);
      current.add(key);
      if (
        !controller.port.readModelOutput ||
        state.loadedOutputBodies.has(message.id) ||
        fullReadAttempts.current.has(key)
      )
        continue;
      fullReadAttempts.current.add(key);
      void controller.loadOutput(message);
    }
    for (const key of fullReadAttempts.current)
      if (!current.has(key)) fullReadAttempts.current.delete(key);
  }, [controller, state.snapshot, state.loadedOutputBodies, testDiagnostics]);
  useEffect(() => {
    if (testDiagnostics) return;
    const keys = new Set(
      (state.snapshot?.interactions ?? [])
        .filter((item) => item.state === 'pending')
        .map(interactionKey),
    );
    for (const key of attachmentReadAttempts.current)
      if (!keys.has(key)) attachmentReadAttempts.current.delete(key);
    if (!card || !requiresInteractionAttachment(card) || !controller.port.readAttachment) return;
    const key = interactionKey(card);
    if (state.attachments.has(key) || attachmentReadAttempts.current.has(key)) return;
    attachmentReadAttempts.current.add(key);
    void controller.loadAttachment(card);
  }, [controller, card, state.snapshot, state.attachments, testDiagnostics]);
  const approvalKey = card ? interactionKey(card) : '';
  const answerBuffer = cardDrafts.current.get(approvalKey) ?? new ComposerBuffer();
  if (card && !cardDrafts.current.has(approvalKey))
    cardDrafts.current.set(approvalKey, answerBuffer);
  const answer = answerBuffer.text;
  const sourceQuestion = card && isMcpSourceQuestion(card);
  const providerQuestion =
    !!card &&
    !!state.sessionId &&
    isMcpProviderQuestion(card, controller.port.storeId, state.sessionId);
  const reconnectingCard = card?.definitionId === 'builtin.mcp/mcp.reconnect';
  const connectionDefinition = reconnectingCard
    ? 'builtin.mcp/mcp.reconnect'
    : 'builtin.mcp/mcp.connect';
  const connectionOutcome = reconnectingCard ? state.mcpReconnection : state.mcpConnection;
  const connectionFact = connectionOutcome?.fact;
  const observedConnectionExecutions =
    state.snapshot?.view.executions.filter(
      (execution) =>
        execution.id === card?.executionId &&
        execution.rootWorkCommandId === connectionOutcome?.intent.request.commandId &&
        execution.parentExecutionId === null &&
        execution.runId === null,
    ) ?? [];
  const connectionExecution =
    connectionFact?.execution ??
    (observedConnectionExecutions.length === 1 ? observedConnectionExecutions[0] : undefined);
  const connectionCommand = connectionOutcome?.command;
  const connectionReceipt = connectionCommand?.receipt;
  const connectionReceiptExecution =
    connectionReceipt && typeof connectionReceipt === 'object' && !Array.isArray(connectionReceipt)
      ? connectionReceipt.executionId
      : undefined;
  const originalConnection =
    testDiagnostics &&
    card &&
    connectionOutcome &&
    connectionExecution &&
    ['approval', 'question'].includes(card.kind) &&
    card.state === 'pending' &&
    card.originStoreId === controller.port.storeId &&
    card.sessionId === state.sessionId &&
    card.presentationSessionId === state.sessionId &&
    card.executionId === connectionExecution.id &&
    card.definitionId === connectionDefinition &&
    card.definitionVersion === '1' &&
    connectionOutcome.intent.sessionId === state.sessionId &&
    connectionOutcome.intent.workspaceId === state.snapshot?.view.session.workspaceId &&
    connectionOutcome.intent.request.expectedStoreId === controller.port.storeId &&
    (connectionFact
      ? connectionFact.storeId === controller.port.storeId &&
        connectionFact.sessionId === state.sessionId
      : connectionCommand?.id === connectionOutcome.intent.request.commandId &&
        connectionCommand.originStoreId === controller.port.storeId &&
        connectionCommand.sessionId === state.sessionId &&
        connectionCommand.kind === 'extension.invoke' &&
        (connectionReceiptExecution === connectionExecution.id ||
          (connectionCommand.status === 'accepted' && connectionReceiptExecution === undefined))) &&
    connectionExecution.originStoreId === controller.port.storeId &&
    connectionExecution.sessionId === state.sessionId &&
    connectionExecution.definitionId === card.definitionId &&
    connectionExecution.definitionVersion === '1' &&
    connectionExecution.kind === 'job' &&
    (connectionFact
      ? connectionFact.execution.originCommandId === connectionOutcome.intent.request.commandId
      : observedConnectionExecutions.length === 1)
      ? connectionOutcome.intent.request.commandId
      : undefined;
  const sourceOutcome = state.mcpSourceOutcome;
  const sourceFact = sourceOutcome?.fact;
  const observedSourceExecutions =
    state.snapshot?.view.executions.filter(
      (execution) =>
        execution.id === card?.executionId &&
        execution.rootWorkCommandId === sourceOutcome?.intent.request.commandId &&
        execution.parentExecutionId === null &&
        execution.runId === null,
    ) ?? [];
  const sourceExecution =
    sourceFact?.execution ??
    (observedSourceExecutions.length === 1 ? observedSourceExecutions[0] : undefined);
  const sourceCommand = sourceFact?.command ?? sourceOutcome?.command;
  const sourceReceipt = sourceOutcome?.command?.receipt;
  const sourceReceiptExecution =
    sourceReceipt && typeof sourceReceipt === 'object' && !Array.isArray(sourceReceipt)
      ? sourceReceipt.executionId
      : undefined;
  const originalSourceDecision =
    testDiagnostics &&
    card &&
    sourceOutcome &&
    sourceExecution &&
    sourceCommand &&
    ['approval', 'question'].includes(card.kind) &&
    card.state === 'pending' &&
    card.originStoreId === controller.port.storeId &&
    card.sessionId === state.sessionId &&
    card.presentationSessionId === state.sessionId &&
    card.executionId === sourceExecution.id &&
    card.definitionId === 'builtin.mcp.sources/mcp.source.approve' &&
    card.definitionVersion === '1' &&
    sourceOutcome.intent.sessionId === state.sessionId &&
    sourceOutcome.intent.workspaceId === state.snapshot?.view.session.workspaceId &&
    sourceOutcome.intent.request.expectedStoreId === controller.port.storeId &&
    (!sourceFact ||
      (sourceFact.storeId === controller.port.storeId &&
        sourceFact.sessionId === state.sessionId)) &&
    sourceExecution.originStoreId === controller.port.storeId &&
    sourceExecution.sessionId === state.sessionId &&
    sourceExecution.definitionId === card.definitionId &&
    sourceExecution.definitionVersion === '1' &&
    sourceExecution.kind === 'job' &&
    sourceCommand.kind === 'extension.invoke' &&
    sourceCommand.originStoreId === controller.port.storeId &&
    sourceCommand.sessionId === state.sessionId &&
    (sourceFact?.command
      ? sourceFact.command.executionId === sourceExecution.id
      : sourceReceiptExecution === sourceExecution.id ||
        (sourceCommand.status === 'accepted' && sourceReceiptExecution === undefined)) &&
    sourceCommand.id === sourceOutcome.intent.request.commandId &&
    (sourceFact?.execution
      ? sourceFact.execution.originCommandId === sourceCommand.id
      : observedSourceExecutions.length === 1) &&
    (!sourceFact || sourceFact.serverId === sourceOutcome.intent.request.input.serverId)
      ? sourceCommand.id
      : undefined;
  const form =
    card?.kind === 'question' && !sourceQuestion
      ? questionForm(card.request, card.definitionId === 'ask_user')
      : undefined;
  const questionSubmission = card?.kind === 'question' ? controller.answerPhase(card) : undefined;
  let question = questionDrafts.current.get(approvalKey);
  if (form && !question) {
    question = questionDraft(form);
    if (providerQuestion) question.fields[0]!.selected = 0;
    questionDrafts.current.set(approvalKey, question);
  }
  const questionActive = !!form && !!question && !blockingPanel && !chooser && !cardChooser;
  const jsonQuestion = card?.kind === 'question' && !sourceQuestion && !form;
  const plainAnswerActive =
    !!card &&
    card.kind !== 'plan_review' &&
    !sourceQuestion &&
    !form &&
    !blockingPanel &&
    !chooser &&
    !cardChooser;
  const selectedSource = sourceChoices.get(approvalKey);
  const offeredApprovalOptions = card?.kind === 'approval' ? readApprovalOptions(card.request) : [];
  const approvalAnswers = [
    ...offeredApprovalOptions.map((option) =>
      option.kind === 'once' ? 'approve' : `approve ${option.optionId}`,
    ),
    'deny',
  ];
  const selectedApproval =
    approvalChoices.get(approvalKey) ??
    (card?.kind === 'approval'
      ? Math.max(
          0,
          offeredApprovalOptions.findIndex((option) => option.kind === 'once'),
        )
      : undefined);
  const setAnswer = (value: string | ((previous: string) => string)) => {
    answerBuffer.sync(typeof value === 'function' ? value(answerBuffer.text) : value);
    renderQuestion((n) => n + 1);
  };
  // New revision cannot inherit the old answer or grant selection; other cards retain their drafts.
  useEffect(() => {
    const current = state.snapshot?.interactions;
    if (!current) return;
    const obsolete = (key: string) => {
      const [store, source, presentation, id, revision] = JSON.parse(key);
      const fresh = current.find(
        (item) =>
          item.originStoreId === store &&
          item.sessionId === source &&
          item.presentationSessionId === presentation &&
          item.id === id,
      );
      return fresh
        ? fresh.revision !== revision || fresh.state !== 'pending'
        : presentation === state.snapshot?.view.session.id;
    };
    for (const key of questionDrafts.current.keys()) {
      if (obsolete(key)) questionDrafts.current.delete(key);
    }
    for (const key of cardDrafts.current.keys()) {
      if (obsolete(key)) cardDrafts.current.delete(key);
    }
    setApprovalChoices((previous) => new Map([...previous].filter(([key]) => !obsolete(key))));
    setSourceChoices((previous) => new Map([...previous].filter(([key]) => !obsolete(key))));
  }, [state.snapshot, setApprovalChoices, setSourceChoices]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Leaving the presentation Session clears its explicit Source decision.
  useEffect(() => {
    setSourceChoices(new Map());
  }, [state.sessionId, setSourceChoices]);
  useEffect(() => {
    void controller.list();
  }, [controller]);
  usePaste(
    (text) => {
      if (plainAnswerActive) {
        answerBuffer.insert(text, true);
        renderQuestion((n) => n + 1);
        return;
      }
      const submission = card && controller.answerPhase(card);
      if (!questionActive || !form || !question || (submission && submission !== 'rejected'))
        return;
      const field = form.fields[question.step]!,
        draft = question.fields[question.step]!;
      if (questionEditingText(field, draft)) {
        draft.buffer.insert(text, true);
        draft.skipped = false;
        renderQuestion((n) => n + 1);
      }
    },
    // Keep literal paste on this channel even when a card chooser ignores it.
    // With no listener Ink otherwise forwards paste as native keyboard input.
    { isActive: !blockingPanel },
  );
  useInput(
    (input, key) => {
      const nativeCancel = (key.ctrl && input === 'c') || isCtrlCBatch(input);
      // Original-request and child readers close locally. Main selectors keep
      // the original TUI's whole-task Ctrl+C, even with a hidden approval.
      const readerOnly = ['recovery', 'management_requests', 'executions'].includes(
        state.panel ?? '',
      );
      if (key.tab && key.shift) {
        lastCancelKey.current = undefined;
        controller.togglePlanning();
        return;
      }
      if (nativeCancel && !readerOnly && !sourceQuestion) {
        cancelTask(isCtrlCBatch(input));
        return;
      }
      lastCancelKey.current = undefined;
      if (chooser) return;
      const cancelKey = nativeCancel;
      if (state.panel === 'recovery') return;
      if (state.panel === 'management_requests') return;
      if (state.panel === 'executions') return;
      if (blockingPanel === 'mcp') return;
      if (state.panel === 'skills' || state.panel === 'theme' || state.panel === 'language') return;
      if (state.panel === 'status') {
        if (key.escape || cancelKey) controller.closePanel();
        else if (input.toLowerCase() === 'r') void controller.openStatus();
        return;
      }
      if (state.panel === 'help') return;
      if (cancelKey) {
        if (sourceQuestion) {
          setSourceChoices((previous) => {
            const next = new Map(previous);
            next.delete(approvalKey);
            return next;
          });
          setAnswer('');
          controller.closePanel();
          return;
        }
        if (state.panel === 'rewind') {
          controller.closePanel();
          return;
        }
        if (!card && !chooser && !cardChooser && composer.fileToken) {
          composer.dismissed = true;
          void controller.readFileCandidates();
          return;
        }
        void controller.cancel();
        return;
      }
      if (state.panel === 'permissions' || state.panel === 'models' || state.panel === 'effort')
        return;
      if (state.panel === 'rewind') return;
      if (blockingPanel) {
        const items = state.snapshot?.view.executions.filter((e) => e.resultRevision !== null);
        if (key.escape) controller.closePanel();
        else if (key.upArrow) setPanelIndex((i) => Math.max(0, i - 1));
        else if (key.downArrow)
          setPanelIndex((i) => Math.min(Math.max(0, (items?.length ?? 0) - 1), i + 1));
        else if (state.panel === 'context' && !key.ctrl && !key.meta && input.toLowerCase() === 'k')
          controller.openManagementRequests();
        else if (state.panel === 'context' && input === 'i') {
          const item = state.snapshot?.view.executions.filter((e) => e.resultRevision !== null)[
            panelIndex
          ];
          if (item) void controller.includeExecution(item.id);
        }
        return;
      }
      if (cardChooser) {
        if (key.escape) {
          setCardChooser(false);
          setSelectedCard(undefined);
        } else if (key.upArrow) setCardIndex((n) => Math.max(0, n - 1));
        else if (key.downArrow)
          setCardIndex((n) => Math.min(Math.max(0, cardOptions.length - 1), n + 1));
        else if (key.return && cardOptions[cardIndex]) {
          const key = interactionKey(cardOptions[cardIndex]!);
          if (cards.some((item) => interactionKey(item) === key)) setSelectedCard(key);
          setCardChooser(false);
        }
        return;
      }
      if (key.ctrl && input === 'b') {
        setCardIndex(
          Math.max(
            0,
            cards.findIndex((item) => interactionKey(item) === approvalKey),
          ),
        );
        setCardOptions(cards);
        setCardChooser(true);
        return;
      }
      if (key.ctrl && input === 'r') {
        void controller.list();
        setChooser(true);
        return;
      }
      if (key.ctrl && input === 'o') {
        const message = state.snapshot?.messages.find(
          (m) =>
            m.outputBody &&
            m.outputBody.readAvailability !== 'unsupported' &&
            m.contentFormat !== 'unsupported' &&
            !state.fullOutputs.has(m.id),
        );
        if (message) void controller.loadOutput(message);
        return;
      }
      if (key.ctrl && input === 'a' && card && requiresInteractionAttachment(card)) {
        void controller.loadAttachment(card);
        return;
      }
      if (!card && key.escape) {
        // The editor owns candidate Escape. Its optional callback handles an
        // ordinary Escape once, independent of Ink listener registration order.
        return;
      }
      if (!card && key.ctrl && input === 'e') {
        controller.openExecutions(tail?.id);
        return;
      }
      if (card) {
        if (card.kind === 'plan_review') return;
        if (form && question) {
          const submission = controller.answerPhase(card);
          if (submission && submission !== 'rejected') return;
          if (key.meta && input === 'a' && form.alternative) {
            if (!state.stale && !state.loading)
              void controller.answer(card, JSON.stringify(form.alternative.value));
            return;
          }
          const field = form.fields[question.step]!,
            draft = question.fields[question.step]!;
          const editing = questionEditingText(field, draft);
          const inputLabel = field.textWithChoices ? `[x] ${t('Custom answer')}` : t('Answer');
          if (key.meta && input.toLowerCase() === 's' && !field.required) {
            draft.skipped = !draft.skipped;
            renderQuestion((n) => n + 1);
            return;
          }
          if (key.ctrl || (key.meta && !key.return)) return;
          const choiceArrow = field.choices.length > 0 && (key.upArrow || key.downArrow);
          const inputRow =
            choiceArrow && editing
              ? draft.buffer.row(questionInputWidth(stdout.columns, inputLabel), display)
              : undefined;
          const navigateChoice =
            choiceArrow &&
            (!inputRow ||
              (key.upArrow ? inputRow.index === 0 : inputRow.index === inputRow.lines.length - 1));
          if (key.escape) {
            if (question.step > 0) question.step--;
            else void controller.cancelInteraction(card);
          } else if (key.tab && field.text && field.choices.length) {
            if (field.textWithChoices) {
              draft.editingText = !editing;
              draft.selected = field.choices.length;
              draft.cursor = editing ? 0 : field.choices.length;
            } else if (field.multiple) {
              draft.selected = editing ? undefined : field.choices.length;
              draft.cursor = editing ? 0 : field.choices.length;
              if (!editing) draft.selectedChoices = undefined;
            } else {
              draft.selected = editing ? 0 : field.choices.length;
            }
            draft.skipped = false;
          } else if (key.tab && !field.required) {
            draft.skipped = !draft.skipped;
          } else if (navigateChoice) {
            const count = field.choices.length + (field.text ? 1 : 0);
            const current = field.multiple ? draft.cursor : draft.selected;
            const next =
              current === undefined
                ? key.downArrow
                  ? 0
                  : count - 1
                : (current + (key.downArrow ? 1 : count - 1)) % count;
            if (field.multiple) {
              draft.cursor = next;
              if (field.textWithChoices) draft.editingText = false;
              else if (editing) draft.selected = undefined;
            } else {
              draft.selected = next;
            }
            draft.skipped = false;
          } else if (field.multiple && !editing && input === ' ' && draft.cursor !== undefined) {
            if (draft.cursor === field.choices.length) {
              if (field.textWithChoices) {
                const checked = draft.selected !== draft.cursor;
                draft.selected = checked ? draft.cursor : undefined;
                draft.editingText = checked;
              } else {
                draft.selected = draft.cursor;
                draft.selectedChoices = undefined;
              }
            } else {
              draft.selectedChoices = toggleQuestionChoice(draft.selectedChoices, draft.cursor);
            }
            draft.skipped = false;
          } else if (key.return && !key.shift && !key.meta) {
            if (!questionValue(field, draft)) {
              draft.attempted = true;
              renderQuestion((n) => n + 1);
              return;
            }
            if (question.step < form.fields.length - 1) question.step++;
            else {
              const value = questionAnswer(form, question);
              if (value !== undefined && !state.stale && !state.loading)
                void controller.answer(card, value);
            }
          } else if (editing) {
            const width = questionInputWidth(stdout.columns, inputLabel);
            if (key.leftArrow) draft.buffer.horizontal(-1);
            else if (key.rightArrow) draft.buffer.horizontal(1);
            else if (key.home) draft.buffer.boundary(false, width, display);
            else if (key.end) draft.buffer.boundary(true, width, display);
            else if (key.upArrow) draft.buffer.vertical(-1, width, display);
            else if (key.downArrow) draft.buffer.vertical(1, width, display);
            else if (key.backspace) draft.buffer.remove(true);
            else if (key.delete) draft.buffer.remove(false);
            else if (key.return) draft.buffer.insert('\n');
            else if (input) draft.buffer.insert(input);
            draft.skipped = false;
          }
          renderQuestion((n) => n + 1);
          return;
        }
        if (sourceQuestion && key.escape) {
          setSourceChoices((previous) => {
            const next = new Map(previous);
            next.delete(approvalKey);
            return next;
          });
          setAnswer('');
          return;
        }
        if (sourceQuestion && (key.upArrow || key.downArrow)) {
          setSourceChoices((previous) => {
            const next = new Map(previous),
              selected = previous.get(approvalKey);
            next.set(
              approvalKey,
              selected === undefined
                ? key.downArrow
                  ? 0
                  : 2
                : (selected + (key.downArrow ? 1 : 2)) % 3,
            );
            return next;
          });
          return;
        }
        if (card.kind === 'approval' && (key.upArrow || key.downArrow)) {
          setApprovalChoices((previous) => {
            const next = new Map(previous),
              index = previous.get(approvalKey) ?? 0;
            next.set(
              approvalKey,
              index === undefined
                ? key.downArrow
                  ? 0
                  : approvalAnswers.length - 1
                : (index + (key.downArrow ? 1 : approvalAnswers.length - 1)) %
                    approvalAnswers.length,
            );
            return next;
          });
          return;
        }

        if (key.escape && card.kind === 'approval') {
          void controller.answer(card, 'deny');
          return;
        }
        if (key.return && (!jsonQuestion || (!key.shift && !key.meta))) {
          const currentAnswer = answerBuffer.text;
          const source = sourceChoiceRef.current.get(approvalKey);
          const approval =
            approvalChoiceRef.current.get(approvalKey) ??
            (card.kind === 'approval'
              ? Math.max(
                  0,
                  offeredApprovalOptions.findIndex((option) => option.kind === 'once'),
                )
              : undefined);
          if (card.kind === 'approval' && !currentAnswer.trim() && approval === undefined) return;
          if (currentAnswer.trim().startsWith('/')) {
            void controller.routeCommand(currentAnswer);
            setAnswer('');
          } else
            void controller.answer(
              card,
              (sourceQuestion && source !== undefined
                ? JSON.stringify({ decision: sourceDecisions[source] })
                : currentAnswer) ||
                (card.kind === 'approval' && approval !== undefined
                  ? approvalAnswers[approval]!
                  : ''),
            );
          return;
        }
        if (jsonQuestion) {
          if (key.ctrl || (key.meta && !key.return)) return;
          const width = questionInputWidth(stdout.columns, t('Answer'));
          if (key.leftArrow) answerBuffer.horizontal(-1);
          else if (key.rightArrow) answerBuffer.horizontal(1);
          else if (key.home) answerBuffer.boundary(false, width, display);
          else if (key.end) answerBuffer.boundary(true, width, display);
          else if (key.upArrow) answerBuffer.vertical(-1, width, display);
          else if (key.downArrow) answerBuffer.vertical(1, width, display);
          else if (key.backspace) answerBuffer.remove(true);
          else if (key.delete) answerBuffer.remove(false);
          else if (key.return) answerBuffer.insert('\n');
          else if (input) answerBuffer.insert(input);
          renderQuestion((n) => n + 1);
          return;
        }
        if (key.ctrl || key.meta) return;
        const width = questionInputWidth(stdout.columns, t('Command or private draft'));
        if (key.leftArrow) answerBuffer.horizontal(-1);
        else if (key.rightArrow) answerBuffer.horizontal(1);
        else if (key.home) answerBuffer.boundary(false, width, display);
        else if (key.end) answerBuffer.boundary(true, width, display);
        else if (key.backspace) answerBuffer.remove(true);
        else if (key.delete) answerBuffer.remove(false);
        else if (input) answerBuffer.insert(input);
        renderQuestion((n) => n + 1);
        return;
      }
    },
    { isActive: blockingPanel !== 'mcp' },
  );
  const history = (
    <TuiHistory
      controller={controller}
      card={card}
      form={form}
      step={question?.step}
      collapsed={resultDisplay.collapsed}
      hideLive={cardChooser}
    />
  );
  const withHistory = (panel: ReactNode, fitViewport = false) => (
    <Box
      flexDirection="column"
      maxHeight={
        fitViewport ? Math.max(1, Math.min(rows - 1, availableRows ?? rows - 1)) : undefined
      }
      overflowY={fitViewport ? 'hidden' : undefined}
    >
      {history}
      {panel}
    </Box>
  );
  if (state.panel === 'executions')
    return withHistory(
      <TuiExecutionPanel controller={controller} initialExecutionId={state.executionSelectedId} />,
    );
  if (state.panel === 'rewind')
    return withHistory(<TuiFileRecoveryPanel controller={controller} />);
  if (blockingPanel === 'mcp')
    return withHistory(
      <TuiMcpPanel key={state.sessionId} controller={controller} onCancelTask={cancelTask} />,
    );
  if (state.panel === 'theme' || state.panel === 'language')
    return withHistory(<TuiPreferencePanel key={state.panel} controller={controller} />, true);
  if (state.panel === 'status') return withHistory(<TuiStatusPanel controller={controller} />);
  if (state.panel === 'recovery')
    return withHistory(<TuiRecoveryPanel key={state.sessionId} controller={controller} />);
  if (state.panel === 'management_requests')
    return withHistory(<TuiManagementRequestsPanel controller={controller} />);
  if (state.panel === 'skills')
    return withHistory(<TuiSkillsPanel key={state.sessionId} controller={controller} />);
  if (state.panel === 'help') return withHistory(<TuiHelpPanel controller={controller} />);
  const running = activity(state.snapshot);
  const executionReadable =
    !state.observationError &&
    (state.domains ? state.domains.execution?.phase !== 'unavailable' : !state.snapshotStale);
  const focused = !!card || !!state.panel || chooser || cardChooser;
  const childOwnsActivity =
    !!state.snapshot &&
    state.snapshot.view.executions.some((execution) => {
      if (execution.kind !== 'job') return false;
      const block = projectInkChild(execution, state.snapshot!);
      return (
        block?.kind === 'subagent' && ['creating', 'running', 'suspended'].includes(block.status)
      );
    });
  const currentCancelling = state.snapshot?.view.runs.some(
    (run) =>
      run.isActive &&
      run.status === 'cancelling' &&
      run.originStoreId === controller.port.storeId &&
      run.sessionId === state.sessionId,
  );
  const activeLine =
    !focused && loadingReply && !state.snapshot?.view.runs.some((run) => run.isActive)
      ? ('Loading reply…' as const)
      : !focused && executionReadable
        ? hasPendingRootCancellation(state, controller.port.storeId) &&
          !currentCancelling &&
          running !== 'Cancelling'
          ? ('Cancelling · cancellation requested' as const)
          : currentCancelling || running === 'Cancelling'
            ? ('Cancelling' as const)
            : !childOwnsActivity && ['Working', 'Waiting for required result'].includes(running)
              ? (running as 'Working' | 'Waiting for required result')
              : controller.startingRun
                ? ('Submitting…' as const)
                : undefined
        : undefined;
  const activeModel = (
    currentActivityVerified(state.snapshot) ? state.snapshot?.view.executions : undefined
  )
    ?.filter(
      (item) =>
        item.kind === 'model' &&
        item.runId === state.snapshot?.view.runs.find((run) => run.isActive)?.id &&
        ['running', 'dispatching'].includes(item.status),
    )
    .at(-1);
  const activeTiming = activeModel && state.snapshot?.executionTimings?.[activeModel.id];
  return (
    <Box
      flexDirection="column"
      maxHeight={Math.max(1, Math.min(rows - 1, availableRows ?? rows - 1))}
      overflowY="hidden"
      justifyContent="flex-end"
    >
      {history}
      {testDiagnostics ? (
        <Text bold>
          {t('Session')} {terminalText(state.sessionId ?? t('not selected'))} {'·'}{' '}
          {t(activity(state.snapshot))}
          {state.loading ? t(' · Loading') : ''}
          {state.stale ? t(' · Stale') : ''}
        </Text>
      ) : (
        (state.creatingSession || state.loading) && (
          <Text dimColor>{t(state.creatingSession ? 'Creating conversation…' : 'Loading')}</Text>
        )
      )}
      {testDiagnostics && state.snapshot && !currentActivityVerified(state.snapshot) && (
        <Text color="yellow">
          {t(
            'This connection cannot verify activity; work may still be executing in another owner.',
          )}
        </Text>
      )}
      {state.snapshot &&
        executionReadable &&
        state.snapshot.storeId === controller.port.storeId &&
        state.snapshot.view.session.id === state.sessionId &&
        !state.snapshot.view.runs.some((run) => run.isActive) &&
        state.snapshot.view.runs.at(-1)?.status === 'cancelled' &&
        state.snapshot.view.runs.at(-1)?.originStoreId === controller.port.storeId &&
        state.snapshot.view.runs.at(-1)?.sessionId === state.sessionId && (
          <Text dimColor>
            {t('Current task')} · {t('Cancelled')}
          </Text>
        )}
      {testDiagnostics && (unfinishedJobs > 0 || unknownJobs > 0) && (
        <Text>
          {t('Background Jobs:')} {unfinishedJobs} {t('unfinished')} · {unknownJobs} {t('unknown')}
        </Text>
      )}
      {(state.panel === 'models' || state.panel === 'effort') && (
        <TuiModelPanel key={state.sessionId} controller={controller} />
      )}
      {state.panel === 'permissions' && (
        <TuiPermissionPanel key={state.sessionId} controller={controller} />
      )}
      {chooser && <TuiSessionChooser controller={controller} close={() => setChooser(false)} />}
      {cardChooser && (
        <TuiOverlayFrame
          title={`${t('Pending cards ·')} ${cardOptions.length}`}
          hint={t('· Up/Down, Enter selects original card, Esc closes')}
        >
          {cardOptions
            .slice(Math.max(0, cardIndex - 1), cardIndex + (rows < 32 ? 1 : 3))
            .map((item) => (
              <Text key={interactionKey(item)}>
                {cardOptions[cardIndex] === item ? '› ' : '  '}
                {testDiagnostics ? (
                  <>
                    {item.kind} [{terminalText(item.id)}
                    {t('] original Session')} {terminalText(item.sessionId)} · Store{' '}
                    {terminalText(item.originStoreId)} {t('· revision')} {item.revision}
                  </>
                ) : (
                  <>
                    {t(
                      item.kind === 'approval'
                        ? 'Approval'
                        : item.kind === 'plan_review'
                          ? 'Plan review'
                          : 'Question',
                    )}{' '}
                    ·{' '}
                    {terminalText(
                      String(
                        (item.request &&
                          typeof item.request === 'object' &&
                          !Array.isArray(item.request) &&
                          (item.request.title ?? item.request.description)) ||
                          '',
                      ),
                    )}
                  </>
                )}
                {cards.some((current) => interactionKey(current) === interactionKey(item))
                  ? ''
                  : t(' · changed; reopen to select')}
              </Text>
            ))}
        </TuiOverlayFrame>
      )}
      {card && !cardChooser && !chooser && !blockingPanel && (
        <Box flexDirection="column">
          {form && question && (
            <QuestionPanel
              form={form}
              draft={question}
              submission={questionSubmission}
              providerAction={providerQuestion}
              permissionsAvailable={!!controller.port.permissions}
              compactMaterial={
                testDiagnostics ||
                longQuestionMaterial(form, question.step, stdout.columns || 80, stdout.rows || 24)
              }
            />
          )}
          {card.kind === 'approval' && (
            <TuiApprovalPanel
              card={card}
              choices={approvalAnswers}
              rows={Math.max(
                8,
                Math.min(rows - 1, availableRows ?? rows - 1) - (testDiagnostics ? 4 : 2),
              )}
              selected={selectedApproval}
              busy={
                state.loading ||
                state.stale ||
                ['submitting', 'unknown'].includes(state.intent?.phase ?? '')
              }
              error={state.error}
            />
          )}
          {card.kind === 'plan_review' && (
            <TuiPlanReviewPanel
              key={approvalKey}
              compact={Math.min(rows - 1, availableRows ?? rows - 1) < 28}
              card={card}
              feedback={answerBuffer}
              onAnswer={(text) => void controller.answer(card, text)}
              busy={
                state.loading ||
                state.stale ||
                ['submitting', 'unknown'].includes(state.intent?.phase ?? '')
              }
              error={state.error}
            />
          )}
          {(sourceQuestion || jsonQuestion) && (
            <TuiOverlayFrame title={t('Question')}>
              {sourceQuestion && testDiagnostics && (
                <Text>
                  {t('Up/Down explicit source decision:')}{' '}
                  {selectedSource === undefined
                    ? t('none (Enter has no answer)')
                    : t(sourceDecisions[selectedSource]!)}
                </Text>
              )}
              {sourceQuestion && !testDiagnostics && (
                <Box flexDirection="column">
                  <Text>
                    {selectedSource === undefined ? '❯ ' : '  '}
                    {t('Decide later')}
                  </Text>
                  {sourceDecisions.map((decision, index) => (
                    <Text key={decision}>
                      {selectedSource === index ? '❯ ' : '  '}
                      {t(
                        decision === 'approved'
                          ? 'Approve and connect'
                          : decision === 'rejected'
                            ? 'Reject'
                            : 'Cancel',
                      )}
                    </Text>
                  ))}
                  {selectedSource === undefined && (
                    <Text dimColor>{t('none (Enter has no answer)')}</Text>
                  )}
                </Box>
              )}
              {jsonQuestion && (
                <>
                  <Text>{t('Question: original-schema JSON.')}</Text>
                  <TuiAnswerInput buffer={answerBuffer} />
                  <Text>
                    {t('Arrows/Home/End: edit JSON · Enter: submit · Shift+Enter: newline')}
                  </Text>
                </>
              )}
              {sourceQuestion && <Text>{terminalText(answer)}</Text>}
            </TuiOverlayFrame>
          )}
          {testDiagnostics &&
            card.originStoreId === controller.port.storeId &&
            card.sessionId === state.sessionId &&
            card.presentationSessionId === state.sessionId && (
              <Text>
                {card.kind} [{terminalText(card.id)}] {t('original Session')}{' '}
                {terminalText(card.sessionId)} · {card.state} · {t('revision')} {card.revision}
              </Text>
            )}
          {originalConnection && (
            <Text>
              {t(reconnectingCard ? 'Original forced reconnect:' : 'Original connection:')}{' '}
              {terminalText(originalConnection)}
            </Text>
          )}
          {originalSourceDecision && (
            <Text>
              {t('Original source decision:')} {terminalText(originalSourceDecision)}
            </Text>
          )}
          {requiresInteractionAttachment(card) && !state.attachments.has(approvalKey) && (
            <Text color="yellow">{t('Ctrl+A: read required attachment.')}</Text>
          )}
        </Box>
      )}
      {state.panel === 'context' && (
        <TuiOverlayFrame compact title={t('Context')}>
          <TuiPanelViewport
            rows={Math.max(
              3,
              Math.min(rows - 1, availableRows ?? rows - 1) - (testDiagnostics ? 8 : 4),
            )}
            identity={JSON.stringify([state.sessionId, state.context?.selection.id])}
          >
            <Text>
              {t(
                'Current selected Context projection, not actual Model input Inspector; Esc close',
              )}
            </Text>
            <Text>{t('K: choose an original Context/Session request')}</Text>
            {state.context ? (
              <>
                {testDiagnostics && (
                  <Text>
                    {t('Selection')} {terminalText(state.context.selection.id)}{' '}
                    {t('/ frozen upper')} {state.context.highWaterSeq}
                  </Text>
                )}
                {state.context.messages.map((message) => (
                  <Box key={message.id} flexDirection="column">
                    <Text bold>
                      {testDiagnostics
                        ? `${message.seq} [${terminalText(message.id)}]`
                        : t(
                            message.role === 'user'
                              ? 'User'
                              : message.role === 'assistant'
                                ? 'Assistant'
                                : message.role === 'tool'
                                  ? 'Tool result'
                                  : 'System',
                          )}
                    </Text>
                    <TerminalMarkdown content={message.content} />
                  </Box>
                ))}
                {state.context.resultSources.map((source) => (
                  <Box key={source.id} flexDirection="column">
                    <Text bold>
                      {t('Source')}{' '}
                      {testDiagnostics
                        ? `${terminalText(source.id)} [${terminalText(source.executionId)}]`
                        : terminalText(
                            state.snapshot?.view.executions.find(
                              (item) => item.id === source.executionId,
                            )?.definitionId ?? t('Recorded result'),
                          )}
                    </Text>
                    <TuiResult value={source.result} />
                  </Box>
                ))}
              </>
            ) : (
              <Text>{t('Context reading/unavailable')}</Text>
            )}
            {state.panel === 'context' && (
              <>
                <Text>
                  {t(
                    'Choose exact historical result with arrows; i explicitly includes into displayed active original Run or idle selection.',
                  )}
                </Text>
                {state.snapshot?.view.executions
                  .filter((e) => e.resultRevision !== null)
                  .map((e, i) => ({ e, i }))
                  .slice(Math.max(0, panelIndex - 2), panelIndex + 3)
                  .map(({ e, i }) => (
                    <Text key={e.id}>
                      {panelIndex === i ? '› ' : ''}
                      {testDiagnostics ? (
                        <>
                          {terminalText(e.id)} {t('revision')}{' '}
                          {terminalText(e.resultRevision ?? t('unavailable'))}
                        </>
                      ) : (
                        terminalText(e.definitionId)
                      )}{' '}
                      {'/'} {testDiagnostics ? e.status : t(e.status)}
                    </Text>
                  ))}
                <Text>
                  {t('Target Run')}{' '}
                  {testDiagnostics
                    ? terminalText(state.snapshot?.view.runs.find((r) => r.isActive)?.id ?? 'idle')
                    : t(
                        state.snapshot?.view.runs.some((run) => run.isActive)
                          ? 'Current task'
                          : 'Next task',
                      )}
                </Text>
                {state.snapshot?.environment?.usage && (
                  <Text>
                    {t(
                      state.snapshot.environment.usage.scope === 'observed'
                        ? 'Observed actual usage:'
                        : 'Cumulative actual usage:',
                    )}{' '}
                    {state.snapshot.environment.usage.inputTokens?.toLocaleString() ??
                      t('unavailable')}{' '}
                    {t('input tokens')}
                    {state.snapshot.environment.usage.outputTokens !== undefined &&
                      ` · ${state.snapshot.environment.usage.outputTokens.toLocaleString()} ${t('output tokens')}`}
                  </Text>
                )}
                {state.snapshot?.environment?.usage?.missingInputCount !== undefined && (
                  <Text dimColor>
                    {t('Usage coverage:')}{' '}
                    {state.snapshot.environment.usage.executionCount -
                      state.snapshot.environment.usage.missingInputCount}
                    /{state.snapshot.environment.usage.executionCount} {t('input tokens')}
                    {' · '}
                    {state.snapshot.environment.usage.executionCount -
                      (state.snapshot.environment.usage.missingOutputCount ?? 0)}
                    /{state.snapshot.environment.usage.executionCount} {t('output tokens')}
                  </Text>
                )}
                {nextContext && (
                  <Box flexDirection="column">
                    <Text>
                      {t('Next request context estimate:')}{' '}
                      {nextContext.totalInputTokens.toLocaleString()}
                    </Text>
                    <Text dimColor>
                      {t('Measured baseline:')}{' '}
                      {nextContext.source === 'reported_baseline'
                        ? nextContext.measuredInputTokens.toLocaleString()
                        : t('unavailable')}
                      {' · '}
                      {t(
                        nextContext.source === 'reported_baseline'
                          ? 'Estimated additions:'
                          : 'Full local estimate:',
                      )}{' '}
                      {nextContext.estimatedInputTokens.toLocaleString()}
                    </Text>
                    <Text dimColor>
                      {t(
                        'Based on recorded sources and selected history; future input may differ.',
                      )}
                    </Text>
                  </Box>
                )}
                {!nextContext && (
                  <Text dimColor>{t('Next request context estimate unavailable')}</Text>
                )}
                {verifiedContext ? (
                  <Box flexDirection="column">
                    {verifiedContext.reportedInputTokens === undefined && (
                      <Text>
                        {t('Last request actual input:')} {t('unavailable')}
                      </Text>
                    )}
                    <Text>
                      {t(
                        verifiedContext.reportedInputTokens !== undefined
                          ? 'Reported Model input tokens:'
                          : 'Verified Model context estimate:',
                      )}{' '}
                      {(
                        verifiedContext.reportedInputTokens ??
                        verifiedContext.estimate.totalInputTokens
                      ).toLocaleString()}
                    </Text>
                    {verifiedContext.utilization !== undefined && (
                      <Text>
                        {t('Context usage:')} {Math.round(verifiedContext.utilization * 100)}%
                        {' · '}
                        {t('Usable input:')} {verifiedContext.usableInputTokens!.toLocaleString()}
                      </Text>
                    )}
                    <Text dimColor>
                      {t(
                        verifiedContext.reportedInputTokens !== undefined
                          ? 'Reported by the Provider for this request; future input may differ.'
                          : 'Based on the last verified Model input; future input may differ.',
                      )}
                    </Text>
                    {verifiedContext.utilization === undefined && (
                      <Text dimColor>{t('Context capacity estimate unavailable')}</Text>
                    )}
                  </Box>
                ) : (
                  <Text dimColor>{t('Context capacity estimate unavailable')}</Text>
                )}
              </>
            )}
          </TuiPanelViewport>
        </TuiOverlayFrame>
      )}
      {state.notice && (testDiagnostics || !state.notice.startsWith('/plan [task]')) && (
        <Text>
          {t('Notice:')}{' '}
          {terminalText(
            state.noticeFragments
              ? state.noticeFragments
                  .map((part) => (part.label ? t(part.text) : part.text))
                  .join('')
              : state.notice.startsWith('Exported loaded conversation:')
                ? (testDiagnostics ? t('Exported loaded conversation:') : 'Session exported:') +
                  state.notice.slice('Exported loaded conversation:'.length)
                : state.notice,
          )}
        </Text>
      )}
      {testDiagnostics &&
        state.management &&
        (testDiagnostics ||
          !['applied', 'completed'].includes(state.management.status) ||
          state.management.intent.sessionId !== state.sessionId) && (
          <Text>
            {testDiagnostics || state.management.intent.sessionId !== state.sessionId ? (
              <>
                {t('Original management')} {terminalText(state.management.intent.sessionId)} {'/'}{' '}
                {terminalText(state.management.intent.request.commandId)}{' '}
                {state.management.intent.kind}
              </>
            ) : (
              t('Session operation')
            )}
            {':'} {state.management.status}{' '}
            {state.management.status === 'delete_requested'
              ? t('(stop unconfirmed; files unchanged)')
              : state.management.status === 'accepted' || state.management.status === 'queued'
                ? t('(receipt queued, not completed)')
                : ''}
            {state.management.omittedExtensionState ? t(' · Fork omitted extension state') : ''}
          </Text>
        )}
      {testDiagnostics &&
        state.intent &&
        ((!card && !cardChooser && !chooser) ||
          state.intent.kind === 'interaction.answer' ||
          ['unknown', 'submitting', 'rejected'].includes(state.intent.phase)) && (
          <Text>
            {testDiagnostics || state.intent.sessionId !== state.sessionId ? (
              <>
                {t('Original')} {terminalText(state.intent.sessionId)} {'/'}{' '}
                {terminalText(state.intent.commandId)} {terminalText(state.intent.kind)}
              </>
            ) : (
              t('Submission')
            )}
            {':'}{' '}
            {testDiagnostics
              ? state.intent.phase
              : t(state.intent.phase === 'unknown' ? 'Outcome unknown' : state.intent.phase)}{' '}
            {testDiagnostics && t('(receipt is not dispatch success)')}
            {state.intent.phase === 'unknown' && (
              <>
                {' · '}
                {t('Checking the original request automatically in its Session')}
              </>
            )}
          </Text>
        )}
      {visibleError && (
        <Text color="red">
          {t('Error:')} {terminalText(visibleError)}
        </Text>
      )}
      {testDiagnostics && !card && !cardChooser && !chooser && (
        <Text>
          {t(
            'Ctrl+B pending cards · Ctrl+R sessions · Ctrl+O full output · Ctrl+C cancels exact original Command',
          )}
        </Text>
      )}
      {testDiagnostics && tail && !card && !state.panel && !chooser && !cardChooser && (
        <Text dimColor>
          {t(
            resultDisplay.collapsed.has(executionDisplayKey(tail))
              ? 'Empty Enter expands the current tail result'
              : 'Empty Enter collapses the current tail result',
          )}
        </Text>
      )}
      {testDiagnostics &&
        !focused &&
        !state.stale &&
        activeTiming?.availability === 'recorded_dispatch' &&
        activeTiming.startedAt !== undefined &&
        activeTiming.finishedAt === undefined && (
          <TuiRecordedPhaseTime startedAt={activeTiming.startedAt} label="Thinking" />
        )}
      {testDiagnostics && state.snapshot?.pendingInputsUnavailable && (
        <Text color="yellow">{t('Pending input queue unavailable')}</Text>
      )}
      {state.snapshot?.pendingInputs && state.snapshot.pendingInputs.length > 0 && (
        <Box flexDirection="column">
          {testDiagnostics && (
            <Text dimColor>
              {t(state.stale ? 'Last confirmed pending inputs' : 'Pending inputs')} ·{' '}
              {state.snapshot.pendingInputs.length}
            </Text>
          )}
          {state.snapshot.pendingInputs.map((input, index) => (
            <Box key={input.id} flexDirection="column">
              <Text dimColor>
                ↵{' '}
                {testDiagnostics
                  ? `${index + 1} · ${t(input.kind === 'input.steer' ? 'Guidance pending' : 'Follow-up waiting')} [${terminalText(input.id)}]`
                  : terminalText(input.request.content)}
              </Text>
              {testDiagnostics && <Text>{terminalText(input.request.content)}</Text>}
            </Box>
          ))}
        </Box>
      )}
      <TuiFooter
        {...chromeFacts(state)}
        activity={activeLine}
        planning={state.planning}
        inputActive={!focused}
      >
        {card?.kind === 'approval' &&
          !state.panel &&
          !chooser &&
          !cardChooser &&
          (testDiagnostics ? (
            <Text>{terminalText(answer)}</Text>
          ) : (
            <TuiAnswerInput buffer={answerBuffer} label="Command or private draft" />
          ))}
        {testDiagnostics &&
          !focused &&
          (state.planning || state.snapshot?.view.runs.some((r) => r.isActive)) && (
            <Text dimColor>
              {state.planning ? t('Planning next Run') : t('Add guidance to the current task')}
            </Text>
          )}
        <TuiComposer
          availableRows={Math.max(
            1,
            Math.min(rows - 1, availableRows ?? rows - 1) - (testDiagnostics ? 6 : 2),
          )}
          planning={state.planning}
          buffer={composer}
          files={state.fileCandidates}
          fileScope={`${composerScope}:${state.loading}:${state.snapshotStale}`}
          onFileQuery={fileQuery}
          value={testDiagnostics ? state.draft : controller.composerDraft}
          active={!card && !state.panel && !chooser && !cardChooser}
          label={
            state.planning
              ? state.snapshot?.view.runs.some((r) => r.isActive)
                ? t('Queue Planning after original Run')
                : t('Planning next Run')
              : state.snapshot?.view.runs.some((r) => r.isActive)
                ? ['context.compress', 'context.compression.reset'].includes(
                    state.snapshot.activeCommand?.kind ?? '',
                  )
                  ? t('Queue follow-up after original maintenance Run')
                  : t('Steer original active Run')
                : t('New Run')
          }
          onChange={(text) => controller.setDraft(text)}
          onSubmit={() => {
            void controller.send();
            if (!testDiagnostics) composer.sync(controller.composerDraft);
          }}
          onEscape={() => void controller.cancel()}
          onEmptyEnter={() => {
            const current = controller.visibleExecutions
              .filter((item) => item.kind !== 'model' && (testDiagnostics || !titleJob(item)))
              .at(-1);
            if (
              !tail ||
              !current ||
              controller.state.sessionId !== state.sessionId ||
              executionDisplayKey(current) !== executionDisplayKey(tail)
            )
              return;
            const display = resultDisplayRef.current;
            if (display.scope !== resultScope) return;
            const collapsed = new Set(display.collapsed),
              key = executionDisplayKey(tail);
            if (collapsed.has(key)) collapsed.delete(key);
            else collapsed.add(key);
            const next = { ...display, collapsed };
            resultDisplayRef.current = next;
            setResultDisplay(next);
          }}
        />
      </TuiFooter>
    </Box>
  );
}
