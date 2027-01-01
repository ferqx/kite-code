import {
  type Interaction,
  mcpApprovalIdentity,
  readApprovalOptions,
  requiresInteractionAttachment,
  visibleApprovalCards,
} from '@kite-ai/client';
import { Box, useInput, usePaste, useStdout } from 'ink';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { TuiApprovalPanel } from './approval-panel';
import { interactionKey } from './cards';
import {
  hasPendingRootCancellation,
  TuiFooter,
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
  terminalText,
  tuiModelOutputReadKey,
} from './controller';
import { TuiExecutionPanel } from './execution-panel';
import { projectInkChild } from './execution-projection';
import type { FileToken } from './file-candidates';
import { TuiFileRecoveryPanel } from './file-recovery-panel';
import { TuiHelpPanel } from './help-panel';
import { useInkWindowSize } from './ink/window-size';
import { TuiManagementRequestsPanel } from './management-requests-panel';
import { TerminalMarkdown } from './markdown';
import { TuiMcpPanel } from './mcp-panel';
import { isMcpProviderQuestion } from './mcp-provider-question';
import { isMcpSourceQuestion, sourceDecisions } from './mcp-source-question';
import { TuiModelPanel } from './model-panel';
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
import { QuestionPanel, questionInputWidth, TuiAnswerInput } from './question-panel';
import { TuiRecoveryPanel } from './recovery-panel';
import { TuiResult } from './result';
import { TuiSessionChooser } from './session-chooser';
import { TuiSkillsPanel } from './skills-panel';
import { TuiStatusPanel } from './status-panel';
import {
  chromeFacts,
  executionDisplayKey,
  longQuestionMaterial,
  TuiHistory,
  titleJob,
  verifiedModelContext,
} from './TuiHistory';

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
          sessionModelId={state.sessionModelId ?? state.snapshot?.environment?.modelId}
          onReady={(modelId) => {
            if (!state.sessionId || controller.state.sessionId !== state.sessionId) return;
            if (modelId) controller.selectSessionModel(state.sessionId, modelId);
            setAdmittedWorkspace(workspaceId);
            // A read-only observer already owns the saved selection. Re-selecting it
            // here would retire the reads rebuilding the event stream baseline.
            if (!state.snapshot?.environment?.observer) void controller.select(state.sessionId);
          }}
          onExit={onQuit ?? (() => void controller.routeCommand('/exit'))}
        />
      ) : (
        <TuiSessionView controller={controller} onQuit={onQuit} availableRows={availableRows} />
      )}
    </TuiPresentationProvider>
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
  function approvalTarget(item: Interaction) {
    const request = item.request;
    if (!request || typeof request !== 'object' || Array.isArray(request)) return item.definitionId;
    if (item.definitionId.startsWith('mcp.')) {
      const identity = mcpApprovalIdentity(request.policy);
      return identity
        ? [identity.serverName, identity.toolName].filter(Boolean).join(' · ')
        : 'MCP';
    }
    const target = readApprovalOptions(request, item).find((option) => option.access)?.target;
    if (target) return item.definitionId + ' · ' + target;
    const input = request.input;
    const path = input && typeof input === 'object' && !Array.isArray(input) && input.path;
    return typeof path === 'string' ? item.definitionId + ' · ' + path : item.definitionId;
  }
  const cards = visibleApprovalCards(
    state.snapshot?.interactions.filter((i) => i.state === 'pending') ?? [],
    (item) => interactionKey(item) === selectedCard,
  );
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
  const offeredApprovalOptions =
    card?.kind === 'approval' ? readApprovalOptions(card.request, card) : [];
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
      hideLive={cardChooser || chooser || state.panel === 'executions'}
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
          {state.observationState === 'unknown' ? t(' · Stale') : ''}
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
                ) : item.kind === 'approval' ? (
                  <>
                    {t('Approval')} · {terminalText(approvalTarget(item))}
                  </>
                ) : (
                  <>
                    {t(item.kind === 'plan_review' ? 'Plan review' : 'Question')} ·{' '}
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
                {nextContext && !nextContext.forecastUnavailable && (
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
                    {nextContext.contextWindowTokens !== undefined &&
                      nextContext.contextWindowTokens > 0 && (
                        <Text>
                          {t('Full-window occupancy:')}{' '}
                          {Math.round(
                            (nextContext.totalInputTokens / nextContext.contextWindowTokens) * 100,
                          )}
                          %
                        </Text>
                      )}
                    <Text dimColor>
                      {t(
                        'Based on recorded sources and selected history; future input may differ.',
                      )}
                    </Text>
                  </Box>
                )}
                {(!nextContext || nextContext.forecastUnavailable) && (
                  <Text dimColor>{t('Next request context estimate unavailable')}</Text>
                )}
                <Text>
                  {t('Last request actual input:')}{' '}
                  {(
                    nextContext?.lastActualInput?.inputTokens ??
                    verifiedContext?.reportedInputTokens
                  )?.toLocaleString() ?? t('unavailable')}
                </Text>
                {(nextContext?.lastActualInput?.inputTokens ??
                  verifiedContext?.reportedInputTokens) !== undefined && (
                  <Text dimColor>
                    {t('Reported by the Provider for this request; future input may differ.')}
                  </Text>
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
