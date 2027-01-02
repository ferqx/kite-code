import { sealCompressor } from '../context';
import { createContextObservationCounter } from '../context-estimate';
import {
  type ScopedBindings,
  type StandaloneScope,
  type ToolScope,
  UnifiedExecution,
} from '../execution';
import { ChangeWaits } from '../execution/change-waits';
import { ChildSlots } from '../execution/child-slots';
import { ControlObservation } from '../execution/control-observation';
import { ExecutionResources, hostResourceBudget, Semaphore } from '../execution/resources';
import type { Extension, JobDefinition, ToolDefinition } from '../extensions';
import { ExtensionHost } from '../extensions/host';
import { LifecycleObservers, modelSettledEvent, modelStartedEvent } from '../extensions/lifecycle';
import { inputFileReferences } from '../input-files';
import type { WorkingInputRecord } from '../input-working-files';
import { canonicalJson } from '../json';
import type { InputFileImport } from '../storage/input-file-imports';
import type { TurnContextEstimate } from '../storage/port';
import {
  AgentError,
  type ChildConfiguration,
  type CommandRecord,
  type Json,
  type JsonSchema,
  type OwnerRef,
  type RunRecord,
} from '../storage/types';
import { createToolBehaviorRegistry } from '../tool-behavior';
import { TurnContextWork } from '../turn-context-work';
import * as artifactsOps from './artifacts';
import * as authorizationOps from './authorization';
import * as capabilitiesOps from './capabilities';
import * as childAgentsOps from './child-agents';
import * as commandsOps from './commands';
import { deliverConfirmedMail } from './confirmed-mail';
import * as contextEstimatesOps from './context-estimates';
import {
  ConfigurationPreparationCleanupError,
  type RunBinding,
  type RuntimeLifecycleState,
  type RuntimeOptions,
  rejectRetiredChecker,
  sealExtension,
  sealSources,
} from './contracts';
import * as executeRunOps from './execute-run';
import * as jobReportsOps from './job-reports';
import * as modelEvidenceOps from './model-evidence';
import * as modelHistoryOps from './model-history';
import * as modelResultsOps from './model-results';
import * as modelStorageOps from './model-storage';
import * as outputsAndTitlesOps from './outputs-and-titles';
import * as recoveryOps from './recovery';
import * as resumeOps from './resume';
import * as runBindingOps from './run-binding';
import * as sessionsOps from './sessions';
import * as shutdownOps from './shutdown';

export class AgentRuntime {
  readonly lifecycleObservers = new LifecycleObservers();
  readonly countContextObservationChunk = createContextObservationCounter();
  // Bound concurrent history materialization independently of Provider dispatch.
  readonly desktopModelPreparation: { main: Semaphore; child: Semaphore };
  readonly supportsSelectedSkills: boolean;
  readonly supportsInputImages: boolean;
  readonly supportsInputFiles: boolean;
  readonly supportsArtifactStreams: boolean;
  readonly supportsExtensionInputs: boolean;
  readonly instanceId: string;
  readonly tools = new Map<string, ToolDefinition>();
  /** One actual compression per active Session, available to admission and observation. */
  readonly compressionProgress = new Map<
    string,
    {
      runId: string;
      originStoreId: string;
      executionId?: string;
      phase: 'preparing' | 'summarizing' | 'validating';
    }
  >();
  readonly extensions: readonly Extension[];
  readonly toolExtensions = new Map<string, string>();
  readonly childConfigurations = new Map<
    string,
    { binding: RunBinding; configuration: ChildConfiguration; inputSchema: JsonSchema }
  >();
  readonly configurationReleases: (() => Promise<void>)[] = [];
  // Only a resource with no verified owner can fence every root. Shutdown
  // always includes both shared and root-owned cleanup debts.
  sharedCleanupFailed = false;
  readonly cleanupFailures = new Set<string>();
  readonly childRetainers = new Map<string, () => () => Promise<void>>();
  readonly internalModelTasks = new Set<Promise<unknown>>();
  readonly runBindingLeases = new Map<
    string,
    { binding: RunBinding; retain: () => () => Promise<void>; release: () => Promise<void> }
  >();
  readonly reportBindings = new Map<
    string,
    { binding: RunBinding; release: () => Promise<void> }
  >();
  readonly deferredReports = new Map<
    string,
    { controller: AbortController; task: Promise<void> }
  >();
  readonly childSlots = new ChildSlots();
  readonly childSlotsBySession = new Map<string, number>();
  readonly childAdmissions = new WeakMap<
    JobDefinition,
    (scope: StandaloneScope) => Promise<() => void>
  >();
  readonly execution: UnifiedExecution;
  readonly extensionHost: ExtensionHost;
  readonly tasks = new Map<string, Promise<void>>();
  readonly reportRecoveryPreparations = new Set<AbortController>();
  readonly jobReconcileControllers = new Map<string, AbortController>();
  readonly runResumeControllers = new Map<string, AbortController>();
  readonly active = new Map<
    string,
    {
      sessionId: string;
      runId?: string;
      originStoreId: string;
      owner: OwnerRef;
      controller: AbortController;
      subjectId: string;
      resumableRun?: true;
    }
  >();
  readonly steerableModels = new Map<string, () => void>();
  readonly activeExecutions = new Map<
    string,
    {
      sessionId: string;
      originStoreId: string;
      owner: OwnerRef;
      controller: AbortController;
      subjectId: string;
      scope: ToolScope;
    }
  >();
  readonly automaticTitleExecutions = new Set<string>();
  readonly titleModelOwners = new Map<string, OwnerRef>();
  readonly titleCleanupFailures = new Map<
    string,
    { error: unknown; dispose: () => Promise<void>; owner: OwnerRef | undefined }
  >();
  readonly nestedActions = new Map<string, { fingerprint: string; work: Promise<CommandRecord> }>();
  readonly liveControlTasks = new Map<string, Promise<void>>();
  readonly liveControlCommands = new Map<
    string,
    {
      revocation: boolean;
      reserved: boolean;
      command: CommandRecord;
      ownerKey: string;
      controller: AbortController;
    }
  >();
  readonly wakeups = new Set<string>();
  readonly pendingSessions = new Map<string, 'ordinary' | 'output-collections'>();
  startupRecovery?: Promise<void>;
  readonly contextWork = new TurnContextWork();
  readonly contextForecasts = new Map<
    string,
    { revision: string; estimate: TurnContextEstimate }
  >();
  pendingContextDrain?: Promise<void>;
  pendingContextWake = false;
  readonly dispatchFailures = new Map<string, { code: string; instanceId: string }>();
  readonly ownerReleaseFailures = new Map<string, { owner: OwnerRef; error: unknown }>();
  readonly nextDispatchPoll = new Map<string, number>();
  readonly changeWaits: ChangeWaits;
  readonly controlObservation: ControlObservation;
  controlTimer?: ReturnType<typeof setTimeout>;
  controlTask?: Promise<void>;
  closing = false;
  lifecycleState: RuntimeLifecycleState['state'] = 'accepting';
  admissions = 0;
  resourceUsers = 0;
  resourceAdmissionClosed = false;
  readonly admissionWaiters = new Set<() => void>();
  readonly resourceWaiters = new Set<() => void>();
  closeTask?: Promise<void>;
  shutdownCancellation?: Promise<void>;
  readonly options: RuntimeOptions;
  constructor(options: RuntimeOptions) {
    const budget = hostResourceBudget();
    const preparationSlots = options.modelPreparationConcurrency ?? budget.modelPreparation;
    if (!Number.isInteger(preparationSlots) || preparationSlots < 1)
      throw new AgentError('invalid_capacity');
    this.desktopModelPreparation = {
      main: new Semaphore(preparationSlots),
      child: new Semaphore(preparationSlots),
    };
    this.options = {
      ...options,
      toolBehaviors: createToolBehaviorRegistry({
        extensions: options.extensions ?? [],
        behaviors: options.toolBehaviors,
      }).behaviors,
    };
    if (options.sessionInputMetadata)
      this.options.sessionInputMetadata = Object.freeze({
        preserve: options.sessionInputMetadata.preserve.bind(options.sessionInputMetadata),
      });
    this.supportsInputImages = !!options.artifacts;
    this.supportsInputFiles = !!options.artifacts?.publishStream;
    this.supportsArtifactStreams = !!options.artifacts?.readStream;
    this.supportsSelectedSkills =
      options.supportsSelectedSkills === true && !!options.resolveRunConfiguration;
    this.supportsExtensionInputs =
      options.supportsExtensionInputs === true && !!options.resolveRunConfiguration;
    this.changeWaits = new ChangeWaits(options.store);
    this.controlObservation = new ControlObservation(options.store);
    rejectRetiredChecker(options);
    this.instanceId = options.instanceId ?? crypto.randomUUID();
    this.extensions = Object.freeze((options.extensions ?? []).map(sealExtension));
    const extensions = new Set<string>();
    for (const extension of this.extensions) {
      if (extension.apiMajor !== 1) throw new AgentError('extension_api_incompatible');
      if (extensions.has(extension.id)) throw new AgentError('extension_definition_conflict');
      extensions.add(extension.id);
      for (const tool of extension.tools ?? []) {
        if (this.tools.has(tool.id)) throw new AgentError('tool_definition_conflict');
        this.tools.set(tool.id, tool);
        this.toolExtensions.set(tool.id, extension.id);
      }
    }
    this.childLimit(options.maxConcurrentSubagents);
    if ((options.childConfigurations?.length ?? 0) > 128)
      throw new AgentError('invalid_child_configuration');
    for (const configuration of options.childConfigurations ?? []) {
      if (
        !/^[A-Za-z0-9_.-]{1,128}$/.test(configuration.id) ||
        !configuration.version ||
        this.childConfigurations.has(configuration.id)
      )
        throw new AgentError('invalid_child_configuration');
      const captured = this.runDefinitions(
        configuration.extensions,
        configuration.toolIds,
        configuration.modelHiddenToolIds,
        configuration.toolBehaviors,
      );
      const definitions = captured.definitions;
      let users = 1;
      let disposed = false;
      const release = async () => {
        if (--users === 0 && !disposed) {
          disposed = true;
          await configuration.dispose?.();
        }
      };
      this.configurationReleases.push(release);
      this.childRetainers.set(configuration.id, () => {
        users++;
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          await release();
        };
      });
      rejectRetiredChecker(configuration);
      this.childConfigurations.set(configuration.id, {
        binding: {
          model: configuration.model,
          modelId: configuration.modelId,
          definitions,
          modelHiddenToolIds:
            configuration.modelHiddenToolIds &&
            Object.freeze([...configuration.modelHiddenToolIds]),
          extensions: captured.extensions,
          jobs: captured.jobs,
          toolBehaviors: captured.toolBehaviors,
          sources: sealSources(configuration.sources),
          compressor: sealCompressor(configuration.compressor ?? options.compressor),
          dispose: configuration.dispose,
          readStepCapabilities: configuration.readStepCapabilities,
          nativeWebSearch: configuration.nativeWebSearch,
          afterTurn: configuration.afterTurn ?? options.afterTurn,
          permissions: configuration.permissions,
          conditions: configuration.conditions,
          initializeRequirements: configuration.initializeRequirements,
        },
        configuration: {
          id: configuration.id,
          version: configuration.version,
          snapshot: this.configurationSnapshot(
            configuration.modelId,
            configuration.snapshot,
            definitions,
            configuration.maxConcurrentSubagents,
            captured.extensionIds,
            captured.extensions,
            configuration.permissions,
            captured.toolBehaviors,
          ),
        },
        inputSchema: structuredClone(
          configuration.inputSchema ?? {
            type: 'object',
            required: ['content'],
            additionalProperties: false,
            properties: {
              content: { type: 'string' },
              name: { type: 'string', minLength: 1, maxLength: 256 },
            },
          },
        ),
      });
    }
    this.execution = new UnifiedExecution({
      store: options.store,
      reviewDefinition: (scope, request) =>
        request.kind === 'tool'
          ? (scope.bindings?.tools ?? this.tools).get(request.definitionId)
          : request.kind === 'job'
            ? scope.bindings
              ? scope.bindings.jobs.get(request.definitionId)
              : this.extensions
                  .flatMap((extension) => extension.jobs ?? [])
                  .find((job) => job.id === request.definitionId)
            : undefined,
      dispatchAdmission: (signal) =>
        this.shutdownCancellation?.then(() => {
          signal.throwIfAborted();
          throw new AgentError('service_shutdown');
        }),
      artifacts: options.artifacts,
      openReplyPreview: options.openReplyPreview,
      openModelStream: options.openModelStream,
      toolBehaviors: this.options.toolBehaviors,
      sealModelInput: (scope, request) => this.sealModelInput(scope, request),
      sealModelMetadata: (scope, metadata, request, sealedInput) =>
        this.sealModelMetadata(scope, metadata, request, sealedInput),
      publishModelOutput: options.artifacts
        ? (scope, executionId, value) => this.publishModelOutput(scope, executionId, value)
        : undefined,
      openModelInput: (scope, input) => this.openModelInput(scope, input),
      sealSource: (scope, source) => this.sealSource(scope, source),
      sealApprovalRequest: (scope, executionId, request) =>
        this.sealApprovalRequest(scope, executionId, request),
      verifyApprovalRequest: (scope, executionId, saved, actual) =>
        this.verifyApprovalRequest(scope, executionId, saved, actual),
      prepareExecutionConfirmation: (scope, request, execution) =>
        this.prepareExecutionConfirmation(scope, request, execution),
      authorizeParent: (scope, request, decision, parentId) =>
        this.authorizeParent(scope, request, decision, parentId),

      waitForChange: (cursor, signal, timeoutMs) => {
        const waiting = this.changeWaits.wait(cursor, signal, timeoutMs);
        this.watchControls();
        return waiting;
      },
      permissions: options.permissions,
      conditions: options.conditions,
      conditionContext: (scope, reference, onRecord, boundaryExecutionId) =>
        this.extensionHost.conditionContext(scope, reference, onRecord, boundaryExecutionId),
      resources: new ExecutionResources(
        options.modelConcurrency,
        options.processConcurrency ?? budget.process,
      ),
      toolContext: (scope, definition, executionId, source) =>
        this.extensionHost.toolContext(scope, definition, executionId, source),
      onConfirmedMail: (scope, sender) => deliverConfirmedMail(this, scope, sender),
      onLiveExecution: (id, scope, controller) => this.trackExecution(id, scope, controller),
      onModelStart: (scope, execution) => {
        const extensions = scope.bindings?.extensions ?? this.extensions;
        if (!extensions.some((extension) => extension.lifecycle?.onModelStart)) return;
        const event = modelStartedEvent(execution);
        for (const extension of extensions) {
          const observer = extension.lifecycle?.onModelStart;
          if (observer) this.lifecycleObservers.publish(observer, event);
        }
      },
      onModelSettled: (scope, execution) => {
        const extensions = scope.bindings?.extensions ?? this.extensions;
        if (!extensions.some((extension) => extension.lifecycle?.onModelEnd)) return;
        const event = modelSettledEvent(execution);
        if (!event) return;
        for (const extension of extensions) {
          const observer = extension.lifecycle?.onModelEnd;
          if (observer) this.lifecycleObservers.publish(observer, event);
        }
      },
      jobAdmission: (definition) => this.childAdmissions.get(definition),
      validateArtifacts: async (scope, references, validation) => {
        if (!validation.origin) {
          const command =
            'run' in scope
              ? await options.store.getCommand(scope.run.originCommandId)
              : scope.command;
          if (!command) throw new AgentError('command_not_found');
          // The immutable origin identity belongs to this result only.
          validation.origin = {
            expectedStoreId: command.originStoreId,
            sessionId: command.sessionId,
            subjectId: command.subjectId,
          };
        }
        const { origin, verified } = validation;
        if (references.length > 64) throw new AgentError('artifact_references_too_large');
        for (const ref of references) {
          if (!ref.scope) throw new AgentError('artifact_scope_required');
          // Only reuse Store metadata verified for this result, never the adapter's object.
          const prior = verified.get(ref.id);
          if (
            prior &&
            prior.storeId === origin.expectedStoreId &&
            prior.sessionId === origin.sessionId &&
            prior.subjectId === origin.subjectId &&
            prior.scope.kind === ref.scope.kind &&
            prior.scope.id === ref.scope.id &&
            prior.mediaType === ref.mediaType &&
            prior.size === ref.size
          )
            continue;
          const original = await options.store.getArtifactReference({
            ...origin,
            refId: ref.id,
            scope: ref.scope,
          });
          if (!original || original.mediaType !== ref.mediaType || original.size !== ref.size)
            throw new AgentError('artifact_reference_invalid');
          verified.set(original.id, original);
        }
      },
    });
    const actionCatalogue = this.runDefinitions();
    const actionBindings: ScopedBindings = Object.freeze({
      toolBehaviors: actionCatalogue.toolBehaviors,
      extensions: actionCatalogue.extensions,
      tools: actionCatalogue.definitions,
      jobs: actionCatalogue.jobs,
      permissions: this.options.permissions,
      conditions: this.options.conditions,
      // Global trusted definitions live until Runtime resource cleanup. Descendant
      // operations retain that same lifecycle; per-Run resolver assets are absent.
      retain: () => {
        if (this.resourceAdmissionClosed) throw new AgentError('runtime_draining');
        this.resourceUsers++;
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          if (--this.resourceUsers === 0) {
            for (const wake of this.resourceWaiters) wake();
            this.resourceWaiters.clear();
          }
        };
      },
    });
    const queryExtensions = (options.queryExtensions ?? []).map(
      ({ id, version, apiMajor, queries }) => {
        if (apiMajor !== 1 || !queries?.length || extensions.has(id))
          throw new AgentError('extension_definition_conflict');
        extensions.add(id);
        return sealExtension({ id, version, apiMajor, queries });
      },
    );
    this.extensionHost = new ExtensionHost({
      store: options.store,
      execution: this.execution,
      extensions: [...this.extensions, ...queryExtensions],
      tools: this.tools,
      sources: sealSources(options.sources),
      artifacts: options.artifacts,
      forkSourceReaders: {
        readModelInput: (input) => this.readModelInput(input),
        readModelOutput: (input) => this.readModelOutput(input),
        readArtifact: (input) => this.readArtifact(input),
      },
      actionBindings,
      reserveChildCapacity: options.readMaxConcurrentSubagents !== undefined,
      authorizeAfterTurn: (scope, id, configuration) =>
        this.authorizeAfterTurn(scope, id, configuration),
      onJobSettled: (scope, id) => this.onJobSettled(scope, id),
      requirementRun: async (execution) => (await this.nearestParentRun(execution)).run,
      resolveAgent: (
        configurationId,
        parent,
        executionId,
        source,
        continuation,
        originalExecutionId,
      ) =>
        this.resolveChildDefinition(
          configurationId,
          parent,
          executionId,
          source,
          continuation,
          originalExecutionId,
        ),
      live: (command, owner, controller) => this.trackLive(command, owner, controller),
      waitForChange: (cursor, signal, timeoutMs) => {
        this.watchControls();
        return this.changeWaits.wait(cursor, signal, timeoutMs);
      },
      onActivity: (sessionId) => this.schedule(sessionId),
      assertAcceptingWork: () => {
        if (this.closing) throw new AgentError('runtime_draining');
      },
    });
    // A closed, finite list of public entries accounts for their first async boundary.
    // Observations protect resource lifetime without making an otherwise idle Runtime busy.
    this.createWorkspace = this.accountEntry(this.createWorkspace, 'admission');
    this.createSession = this.accountEntry(this.createSession, 'admission');
    this.beginHostMutation = this.accountEntry(this.beginHostMutation, 'admission');
    this.clearPermissionGrants = this.accountEntry(this.clearPermissionGrants, 'admission');
    this.selectContext = this.accountEntry(this.selectContext, 'admission');
    this.compressContext = this.accountEntry(this.compressContext, 'admission');
    this.resetCompressionContext = this.accountEntry(this.resetCompressionContext, 'admission');
    this.renameSession = this.accountEntry(this.renameSession, 'admission');
    this.deleteSession = this.accountEntry(this.deleteSession, 'admission');
    this.removeWorkspace = this.accountEntry(this.removeWorkspace, 'admission');
    this.getWorkspaceRemoval = this.accountEntry(this.getWorkspaceRemoval, 'observation');
    this.forkSession = this.accountEntry(this.forkSession, 'admission');
    this.includeResult = this.accountEntry(this.includeResult, 'admission');
    this.answerInteraction = this.accountEntry(this.answerInteraction, 'admission');
    this.recoverSession = this.accountEntry(this.recoverSession, 'admission');
    this.reconcileSession = this.accountEntry(this.reconcileSession, 'admission');
    this.resumeJobReport = this.accountEntry(this.resumeJobReport, 'admission');
    this.reconcileJob = this.accountEntry(this.reconcileJob, 'admission');
    this.resumeRun = this.accountEntry(this.resumeRun, 'admission');
    this.submitCommand = this.accountEntry(this.submitCommand, 'admission');
    this.uploadInputFile = this.accountEntry(this.uploadInputFile, 'admission');
    this.releaseInputFileImport = this.accountEntry(this.releaseInputFileImport, 'admission');
    this.getInputFileImport = this.accountEntry(this.getInputFileImport, 'observation');
    this.prepareInputFromOutput = this.accountEntry(this.prepareInputFromOutput, 'admission');
    this.prepareWorkingInputs = this.accountEntry(this.prepareWorkingInputs, 'admission');
    this.reserveStartupWorktree = this.accountEntry(this.reserveStartupWorktree, 'admission');
    this.admitStartupWorktree = this.accountEntry(this.admitStartupWorktree, 'admission');
    this.commitStartupWorktree = this.accountEntry(this.commitStartupWorktree, 'admission');
    this.advanceStartupWorktree = this.accountEntry(this.advanceStartupWorktree, 'control');
    this.cancelStartupWorktree = this.accountEntry(this.cancelStartupWorktree, 'control');
    this.cleanupStartupWorktreeWorkingInputs = this.accountEntry(
      this.cleanupStartupWorktreeWorkingInputs,
      'control',
    );
    this.getStartupWorktree = this.accountEntry(this.getStartupWorktree, 'observation');
    this.listStartupWorktrees = this.accountEntry(this.listStartupWorktrees, 'observation');
    this.hasWorktreeCreation = this.accountEntry(this.hasWorktreeCreation, 'observation');
    this.resolveInputFile = this.accountEntry(this.resolveInputFile, 'observation');
    this.getMetadata = this.accountEntry(this.getMetadata, 'observation');
    this.queryOutputFiles = this.accountEntry(this.queryOutputFiles, 'observation');
    this.listOutputLibrary = this.accountEntry(this.listOutputLibrary, 'observation');
    this.removeOutputLibraryFile = this.accountEntry(this.removeOutputLibraryFile, 'control');
    this.resolveOutputFile = this.accountEntry(this.resolveOutputFile, 'observation');
    this.retryOutputCollection = this.accountEntry(this.retryOutputCollection, 'admission');
    this.readWorkEligibility = this.accountEntry(this.readWorkEligibility, 'observation');
    this.readRunExtensionRecord = this.accountEntry(this.readRunExtensionRecord, 'observation');
    this.readSessionExportText = this.accountEntry(this.readSessionExportText, 'observation');
    this.beginSessionExport = this.accountEntry(this.beginSessionExport, 'observation');
    this.readSessionExportPage = this.accountEntry(this.readSessionExportPage, 'observation');
    this.verifySessionExport = this.accountEntry(this.verifySessionExport, 'observation');
    this.listModelInputs = this.accountEntry(this.listModelInputs, 'observation');
    this.readModelInput = this.accountEntry(this.readModelInput, 'observation');
    this.readModelOutput = this.accountEntry(this.readModelOutput, 'observation');
    this.readWebSearchEvidence = this.accountEntry(this.readWebSearchEvidence, 'observation');
    this.readTrajectoryEvidence = this.accountEntry(this.readTrajectoryEvidence, 'observation');
    this.readExecutionEvidence = this.accountEntry(this.readExecutionEvidence, 'observation');
    this.readArtifact = this.accountEntry(this.readArtifact, 'observation');
    this.readArtifactStream = this.accountEntry(this.readArtifactStream, 'observation');
    this.readHostControl = this.accountEntry(this.readHostControl, 'observation');
    this.listPermissionGrants = this.accountEntry(this.listPermissionGrants, 'observation');
    this.readUserMcpDecisions = this.accountEntry(this.readUserMcpDecisions, 'observation');
    this.getHostMutation = this.accountEntry(this.getHostMutation, 'observation');
    this.getInteraction = this.accountEntry(this.getInteraction, 'observation');
    this.listInteractions = this.accountEntry(this.listInteractions, 'observation');
    this.listPendingInputs = this.accountEntry(this.listPendingInputs, 'observation');
    this.getPendingInputQueue = this.accountEntry(this.getPendingInputQueue, 'observation');
    this.withdrawPendingInput = this.accountEntry(this.withdrawPendingInput, 'control');
    this.reorderPendingInputs = this.accountEntry(this.reorderPendingInputs, 'control');
    this.readOriginalRunSelection = this.accountEntry(this.readOriginalRunSelection, 'observation');
    this.readOriginalAgentReport = this.accountEntry(this.readOriginalAgentReport, 'observation');
    this.getSelectedContext = this.accountEntry(this.getSelectedContext, 'observation');
    this.readContextEstimate = this.accountEntry(this.readContextEstimate, 'observation');
    this.getCompressionOrigin = this.accountEntry(this.getCompressionOrigin, 'observation');
    this.getMessageOrigin = this.accountEntry(this.getMessageOrigin, 'observation');
    this.getWorkspace = this.accountEntry(this.getWorkspace, 'observation');
    this.getSessionExecutionRoot = this.accountEntry(this.getSessionExecutionRoot, 'observation');
    this.listSessionExecutionRoots = this.accountEntry(
      this.listSessionExecutionRoots,
      'observation',
    );
    this.getSessionExecutionRootPreparation = this.accountEntry(
      this.getSessionExecutionRootPreparation,
      'observation',
    );
    this.prepareSessionExecutionRoot = this.accountEntry(
      this.prepareSessionExecutionRoot,
      'admission',
    );
    this.listWorkspaces = this.accountEntry(this.listWorkspaces, 'observation');
    this.listBackgroundExecutions = this.accountEntry(this.listBackgroundExecutions, 'observation');
    this.listSessionDirectory = this.accountEntry(this.listSessionDirectory, 'observation');
    this.listWorkspaceDirectory = this.accountEntry(this.listWorkspaceDirectory, 'observation');
    this.listSessions = this.accountEntry(this.listSessions, 'observation');
    this.getCommand = this.accountEntry(this.getCommand, 'observation');
    this.getRun = this.accountEntry(this.getRun, 'observation');
    this.getExecution = this.accountEntry(this.getExecution, 'observation');
    this.listExecutionOutput = this.accountEntry(this.listExecutionOutput, 'observation');
    this.listMessages = this.accountEntry(this.listMessages, 'observation');
    this.listMessageChanges = this.accountEntry(this.listMessageChanges, 'observation');
    this.readConversationWindow = this.accountEntry(this.readConversationWindow, 'observation');
    this.getChanges = this.accountEntry(this.getChanges, 'observation');
    this.getView = this.accountEntry(this.getView, 'observation');
    this.getSessionState = this.accountEntry(this.getSessionState, 'observation');
    this.listSessionHistoryEntries = this.accountEntry(
      this.listSessionHistoryEntries,
      'observation',
    );
    this.getSession = this.accountEntry(this.getSession, 'observation');
    this.queryExtension = this.accountEntry(this.queryExtension, 'observation');
    this.waitForCommand = this.accountEntry(this.waitForCommand, 'observation');
    this.finishHostMutation = this.accountEntry(this.finishHostMutation, 'control');
    this.cancelCommand = this.accountEntry(this.cancelCommand, 'control');
    this.cancelRun = this.accountEntry(this.cancelRun, 'control');
    this.cancelExecution = this.accountEntry(this.cancelExecution, 'control');
    this.cancelSession = this.accountEntry(this.cancelSession, 'control');
  }
  accountEntry<A extends unknown[], R>(
    operation: (...args: A) => Promise<R>,
    kind: 'admission' | 'observation' | 'control',
  ): (...args: A) => Promise<R> {
    return (...args) => {
      if (this.resourceAdmissionClosed || (kind === 'admission' && this.closing))
        return Promise.reject(new AgentError('runtime_draining'));
      this.resourceUsers++;
      if (kind !== 'observation') this.admissions++;
      const release = () => {
        if (kind !== 'observation' && --this.admissions === 0) {
          for (const wake of this.admissionWaiters) wake();
          this.admissionWaiters.clear();
        }
        if (--this.resourceUsers === 0) {
          for (const wake of this.resourceWaiters) wake();
          this.resourceWaiters.clear();
        }
      };
      try {
        return Promise.resolve(operation.apply(this, args)).finally(release);
      } catch (error) {
        release();
        return Promise.reject(error);
      }
    };
  }
  trackInternalModelTask<T>(
    task: Promise<T>,
    release?: () => Promise<void>,
    localCleanupFailure?: (error: unknown) => void,
  ): Promise<T> {
    const retained = task.finally(async () => {
      try {
        await release?.();
      } catch (error) {
        if (localCleanupFailure) localCleanupFailure(error);
        else this.sharedCleanupFailed = true;
        throw error;
      }
    });
    this.internalModelTasks.add(retained);
    void retained.then(
      () => this.internalModelTasks.delete(retained),
      () => this.internalModelTasks.delete(retained),
    );
    return retained;
  }
  retainPreparationCleanupFailure(rootSessionId: string, error: unknown): boolean {
    if (!(error instanceof ConfigurationPreparationCleanupError)) return false;
    this.cleanupFailures.add(rootSessionId);
    // The retained rejection owns the original resources and errors; never replay a host disposer.
    const failed = Promise.reject<void>(error);
    void failed.catch(() => {});
    this.configurationReleases.push(() => failed);
    return true;
  }
  async resolvePreparation<T>(rootSessionId: string, resolve: () => Promise<T>): Promise<T> {
    try {
      return await resolve();
    } catch (error) {
      this.retainPreparationCleanupFailure(rootSessionId, error);
      throw error;
    }
  }
  preparationDisposer(resources: { dispose?: () => Promise<void> }): () => Promise<void> {
    let result: Promise<void> | undefined;
    return () => (result ??= Promise.resolve().then(() => resources.dispose?.()));
  }
  preparationCleanupError(
    rootSessionId: string,
    originalError: unknown,
    cleanupError: unknown,
    resources: object,
  ): ConfigurationPreparationCleanupError {
    const error = new ConfigurationPreparationCleanupError({
      originalError,
      cleanupError,
      resources,
    });
    this.retainPreparationCleanupFailure(rootSessionId, error);
    return error;
  }
  getLifecycleState() {
    return capabilitiesOps.getLifecycleState.call(this);
  }

  tryBeginShutdown(...args: Parameters<typeof capabilitiesOps.tryBeginShutdown>) {
    return capabilitiesOps.tryBeginShutdown.call(this, ...args);
  }

  childLimit(...args: Parameters<typeof capabilitiesOps.childLimit>) {
    return capabilitiesOps.childLimit.call(this, ...args);
  }

  captureSessionChildCapacity() {
    return capabilitiesOps.captureSessionChildCapacity.call(this);
  }

  sealedSessionChildCapacity(
    ...args: Parameters<typeof capabilitiesOps.sealedSessionChildCapacity>
  ) {
    return capabilitiesOps.sealedSessionChildCapacity.call(this, ...args);
  }

  childLimitFromRun(...args: Parameters<typeof capabilitiesOps.childLimitFromRun>) {
    return capabilitiesOps.childLimitFromRun.call(this, ...args);
  }

  sessionChildCapacity(...args: Parameters<typeof capabilitiesOps.sessionChildCapacity>) {
    return capabilitiesOps.sessionChildCapacity.call(this, ...args);
  }

  occupySessionChildSlot(sessionId: string, limit?: number) {
    return capabilitiesOps.occupySessionChildSlot.call(this, sessionId, limit);
  }

  childCapacityMessage(...args: Parameters<typeof capabilitiesOps.childCapacityMessage>) {
    return capabilitiesOps.childCapacityMessage.call(this, ...args);
  }

  selectedTools(...args: Parameters<typeof capabilitiesOps.selectedTools>) {
    return capabilitiesOps.selectedTools.call(this, ...args);
  }

  runDefinitions(...args: Parameters<typeof capabilitiesOps.runDefinitions>) {
    return capabilitiesOps.runDefinitions.call(this, ...args);
  }

  configurationSnapshot(...args: Parameters<typeof capabilitiesOps.configurationSnapshot>) {
    return capabilitiesOps.configurationSnapshot.call(this, ...args);
  }

  authorizeParent(...args: Parameters<typeof capabilitiesOps.authorizeParent>) {
    return capabilitiesOps.authorizeParent.call(this, ...args);
  }

  reviewBinding(...args: Parameters<typeof capabilitiesOps.reviewBinding>) {
    return capabilitiesOps.reviewBinding.call(this, ...args);
  }

  prepareExecutionConfirmation(
    ...args: Parameters<typeof authorizationOps.prepareExecutionConfirmation>
  ) {
    return authorizationOps.prepareExecutionConfirmation.call(this, ...args);
  }

  childPermissions(...args: Parameters<typeof childAgentsOps.childPermissions>) {
    return childAgentsOps.childPermissions.call(this, ...args);
  }

  nearestParentRun(...args: Parameters<typeof childAgentsOps.nearestParentRun>) {
    return childAgentsOps.nearestParentRun.call(this, ...args);
  }

  resolveChildDefinition(...args: Parameters<typeof childAgentsOps.resolveChildDefinition>) {
    return childAgentsOps.resolveChildDefinition.call(this, ...args);
  }

  childDefinition(...args: Parameters<typeof childAgentsOps.childDefinition>) {
    return childAgentsOps.childDefinition.call(this, ...args);
  }

  trackLive(...args: Parameters<typeof childAgentsOps.trackLive>) {
    return childAgentsOps.trackLive.call(this, ...args);
  }

  trackExecution(...args: Parameters<typeof childAgentsOps.trackExecution>) {
    return childAgentsOps.trackExecution.call(this, ...args);
  }

  queryOutputFiles(...args: Parameters<typeof outputsAndTitlesOps.queryOutputFiles>) {
    return outputsAndTitlesOps.queryOutputFiles.call(this, ...args);
  }

  listOutputLibrary(...args: Parameters<typeof outputsAndTitlesOps.listOutputLibrary>) {
    return outputsAndTitlesOps.listOutputLibrary.call(this, ...args);
  }

  removeOutputLibraryFile(...args: Parameters<typeof outputsAndTitlesOps.removeOutputLibraryFile>) {
    return outputsAndTitlesOps.removeOutputLibraryFile.call(this, ...args);
  }

  resolveOutputFile(...args: Parameters<typeof outputsAndTitlesOps.resolveOutputFile>) {
    return outputsAndTitlesOps.resolveOutputFile.call(this, ...args);
  }

  retryOutputCollection(...args: Parameters<typeof outputsAndTitlesOps.retryOutputCollection>) {
    return outputsAndTitlesOps.retryOutputCollection.call(this, ...args);
  }

  prepareOutputCollection(...args: Parameters<typeof outputsAndTitlesOps.prepareOutputCollection>) {
    return outputsAndTitlesOps.prepareOutputCollection.call(this, ...args);
  }

  shellOutputScope(...args: Parameters<typeof outputsAndTitlesOps.shellOutputScope>) {
    return outputsAndTitlesOps.shellOutputScope.call(this, ...args);
  }

  requiredProjectRevision(producerExecutionId: string, source: string) {
    return this.options.store.requiredProjectRevision({
      ...this.shellOutputScope(producerExecutionId),
      producerExecutionId,
      source,
    });
  }

  allocateShellOutput(...args: Parameters<typeof outputsAndTitlesOps.allocateShellOutput>) {
    return outputsAndTitlesOps.allocateShellOutput.call(this, ...args);
  }

  mutateShellOutput(...args: Parameters<typeof outputsAndTitlesOps.mutateShellOutput>) {
    return outputsAndTitlesOps.mutateShellOutput.call(this, ...args);
  }

  /** Internal host permission fact; never exposed as a model or Service operation. */
  getOutputCollectorAuthorization(
    ...args: Parameters<typeof outputsAndTitlesOps.getOutputCollectorAuthorization>
  ) {
    return outputsAndTitlesOps.getOutputCollectorAuthorization.call(this, ...args);
  }

  verifyOutputCollectionAction(
    ...args: Parameters<typeof outputsAndTitlesOps.verifyOutputCollectionAction>
  ) {
    return outputsAndTitlesOps.verifyOutputCollectionAction.call(this, ...args);
  }

  publishShellOutput(...args: Parameters<typeof outputsAndTitlesOps.publishShellOutput>) {
    return outputsAndTitlesOps.publishShellOutput.call(this, ...args);
  }

  /** Trusted first-input metadata only; the Store verifies eligibility atomically. */
  claimAutomaticSessionTitle(
    ...args: Parameters<typeof outputsAndTitlesOps.claimAutomaticSessionTitle>
  ) {
    return outputsAndTitlesOps.claimAutomaticSessionTitle.call(this, ...args);
  }

  /** Exact live default naming Job; never exposed through Model/observer capabilities. */
  openAutomaticSessionTitle(
    ...args: Parameters<typeof outputsAndTitlesOps.openAutomaticSessionTitle>
  ) {
    return outputsAndTitlesOps.openAutomaticSessionTitle.call(this, ...args);
  }

  /** Stop confirmation only; a terminal ledger cannot certify an unresolved disposer. */
  automaticSessionTitleResourcesStopped(
    ...args: Parameters<typeof outputsAndTitlesOps.automaticSessionTitleResourcesStopped>
  ) {
    return outputsAndTitlesOps.automaticSessionTitleResourcesStopped.call(this, ...args);
  }

  retainAutomaticSessionTitleCleanup(
    ...args: Parameters<typeof outputsAndTitlesOps.retainAutomaticSessionTitleCleanup>
  ) {
    return outputsAndTitlesOps.retainAutomaticSessionTitleCleanup.call(this, ...args);
  }

  disposeAutomaticSessionTitleConfiguration(
    ...args: Parameters<typeof outputsAndTitlesOps.disposeAutomaticSessionTitleConfiguration>
  ) {
    return outputsAndTitlesOps.disposeAutomaticSessionTitleConfiguration.call(this, ...args);
  }

  /** Trusted title operation only; not exposed to Model tools or child task creation. */
  runInternalModel(...args: Parameters<typeof outputsAndTitlesOps.runInternalModel>) {
    return outputsAndTitlesOps.runInternalModel.call(this, ...args);
  }

  createWorkspace(...args: Parameters<typeof outputsAndTitlesOps.createWorkspace>) {
    return outputsAndTitlesOps.createWorkspace.call(this, ...args);
  }

  getMetadata() {
    return outputsAndTitlesOps.getMetadata.call(this);
  }

  readLatestBusinessModelPreference(
    ...args: Parameters<typeof outputsAndTitlesOps.readLatestBusinessModelPreference>
  ) {
    return outputsAndTitlesOps.readLatestBusinessModelPreference.call(this, ...args);
  }

  readFirstSessionRun(...args: Parameters<typeof outputsAndTitlesOps.readFirstSessionRun>) {
    return outputsAndTitlesOps.readFirstSessionRun.call(this, ...args);
  }

  readSessionExportText(...args: Parameters<typeof outputsAndTitlesOps.readSessionExportText>) {
    return outputsAndTitlesOps.readSessionExportText.call(this, ...args);
  }

  beginSessionExport(...args: Parameters<typeof outputsAndTitlesOps.beginSessionExport>) {
    return outputsAndTitlesOps.beginSessionExport.call(this, ...args);
  }

  readSessionExportPage(...args: Parameters<typeof outputsAndTitlesOps.readSessionExportPage>) {
    return outputsAndTitlesOps.readSessionExportPage.call(this, ...args);
  }

  verifySessionExport(...args: Parameters<typeof outputsAndTitlesOps.verifySessionExport>) {
    return outputsAndTitlesOps.verifySessionExport.call(this, ...args);
  }

  listModelInputs(...args: Parameters<typeof outputsAndTitlesOps.listModelInputs>) {
    return outputsAndTitlesOps.listModelInputs.call(this, ...args);
  }

  readModelInput(...args: Parameters<typeof modelEvidenceOps.readModelInput>) {
    return modelEvidenceOps.readModelInput.call(this, ...args);
  }

  publicModelInput(...args: Parameters<typeof modelEvidenceOps.publicModelInput>) {
    return modelEvidenceOps.publicModelInput.call(this, ...args);
  }

  readOriginalModelInput(...args: Parameters<typeof modelEvidenceOps.readOriginalModelInput>) {
    return modelEvidenceOps.readOriginalModelInput.call(this, ...args);
  }

  readSealedModelInput(...args: Parameters<typeof modelEvidenceOps.readSealedModelInput>) {
    return modelEvidenceOps.readSealedModelInput.call(this, ...args);
  }

  /** Historical Evidence expands only the checkpoint sealed by its original event. */
  readTrajectoryEvidence(...args: Parameters<typeof modelEvidenceOps.readTrajectoryEvidence>) {
    return modelEvidenceOps.readTrajectoryEvidence.call(this, ...args);
  }

  readExecutionEvidence(...args: Parameters<typeof modelEvidenceOps.readExecutionEvidence>) {
    return modelEvidenceOps.readExecutionEvidence.call(this, ...args);
  }

  readWebSearchEvidence(...args: Parameters<typeof modelEvidenceOps.readWebSearchEvidence>) {
    return modelEvidenceOps.readWebSearchEvidence.call(this, ...args);
  }

  /** Trusted producer. HTTP observers can only read an existing execution's evidence. */
  publishWebSearchEvidence(...args: Parameters<typeof artifactsOps.publishWebSearchEvidence>) {
    return artifactsOps.publishWebSearchEvidence.call(this, ...args);
  }

  readModelOutput(...args: Parameters<typeof artifactsOps.readModelOutput>) {
    return artifactsOps.readModelOutput.call(this, ...args);
  }

  readSealedModelOutput(...args: Parameters<typeof artifactsOps.readSealedModelOutput>) {
    return artifactsOps.readSealedModelOutput.call(this, ...args);
  }

  uploadInputFile(...args: Parameters<typeof artifactsOps.uploadInputFile>) {
    return artifactsOps.uploadInputFile.call(this, ...args);
  }

  prepareInputFromOutput(...args: Parameters<typeof artifactsOps.prepareInputFromOutput>) {
    return artifactsOps.prepareInputFromOutput.call(this, ...args);
  }

  prepareWorkingInputs(...args: Parameters<typeof artifactsOps.prepareWorkingInputs>) {
    return artifactsOps.prepareWorkingInputs.call(this, ...args);
  }

  getInputFileImport(...args: Parameters<typeof artifactsOps.getInputFileImport>) {
    return artifactsOps.getInputFileImport.call(this, ...args);
  }

  /** Reproduce the attachment text from durable original bindings without inspecting current files. */
  projectModelInputFileContent(
    ...args: Parameters<typeof artifactsOps.projectModelInputFileContent>
  ) {
    return artifactsOps.projectModelInputFileContent.call(this, ...args);
  }

  /** Resolve only selected human attachments, including sealed Fork sources. A Blob path alone
   * cannot expose private model bodies or any other unselected session reference. */
  resolveInputFile(...args: Parameters<typeof artifactsOps.resolveInputFile>) {
    return artifactsOps.resolveInputFile.call(this, ...args);
  }

  /** A working filename alone grants nothing; match the exact bound attachment
   * in the actual Run's selected context and the host's original preparation. */
  resolveWorkingInputFile(...args: Parameters<typeof artifactsOps.resolveWorkingInputFile>) {
    return artifactsOps.resolveWorkingInputFile.call(this, ...args);
  }

  selectedWorkingInputs(...args: Parameters<typeof artifactsOps.selectedWorkingInputs>) {
    return artifactsOps.selectedWorkingInputs.call(this, ...args);
  }
  async findSelectedInputFile<T>(
    input: {
      expectedStoreId: string;
      sessionId: string;
      subjectId: string;
      contextSelectionId?: string;
      workingInputsOnly?: boolean;
      signal?: AbortSignal;
    },
    match: (
      imported: InputFileImport,
      inheritedWorking?: WorkingInputRecord | null,
    ) => T | null | Promise<T | null>,
  ): Promise<T | null> {
    const scope = {
      expectedStoreId: input.expectedStoreId,
      sessionId: input.sessionId,
      subjectId: input.subjectId,
    };
    let afterSeq = '0',
      afterSourceId = '';
    let contextSelectionId = input.contextSelectionId,
      upperSeq: string | undefined;
    for (;;) {
      input.signal?.throwIfAborted();
      const page = await (input.contextSelectionId
        ? this.options.store.getModelContext.bind(this.options.store)
        : this.options.store.getExpandedContext.bind(this.options.store))({
        expectedStoreId: input.expectedStoreId,
        sessionId: input.sessionId,
        afterSeq,
        afterSourceId,
        ...(contextSelectionId ? { contextSelectionId } : {}),
        ...(input.workingInputsOnly !== undefined && input.contextSelectionId
          ? { workingInputsOnly: input.workingInputsOnly }
          : {}),
        ...(upperSeq ? { upperSeq } : {}),
        messageLimit: 200,
        sourceLimit: 100,
        byteLimit: 8 * 1024 * 1024,
      });
      contextSelectionId ??= page.selection.id;
      upperSeq ??= page.highWaterSeq;
      for (const selected of page.messages) {
        if (selected.status !== 'complete' || selected.role !== 'user') continue;

        const origin =
          selected.runId === null
            ? await this.options.store.getMessageOrigin({
                ...scope,
                messageId: selected.id,
                ...(input.contextSelectionId && selected.files !== undefined
                  ? { forkInputSelectionId: page.selection.id }
                  : {}),
              })
            : undefined;
        const message = origin?.message ?? selected;
        for (const [index, file] of inputFileReferences(message.files ?? []).entries()) {
          if (
            !file.reference ||
            file.reference.sessionId !== message.sessionId ||
            file.reference.subjectId !== input.subjectId
          )
            continue;
          const inherited = origin?.boundInputFiles?.[index];
          const imported =
            inherited?.imported ??
            (await this.options.store.getInputFileImport({
              ...scope,
              sessionId: message.sessionId,
              id: file.reference.id.slice('input-file-'.length),
            }));
          if (
            imported?.state === 'bound' &&
            imported.name === file.name &&
            canonicalJson(imported.reference as unknown as Json) ===
              canonicalJson(file.reference as unknown as Json)
          ) {
            const selected = await match(imported, inherited?.working);
            input.signal?.throwIfAborted();
            if (selected !== null) return selected;
          }
        }
      }
      if (page.nextAfterSeq === null && page.nextAfterSourceId === null) return null;
      const nextSeq = page.nextAfterSeq ?? upperSeq;
      const nextSourceId = page.nextAfterSourceId ?? page.resultSources.at(-1)?.id ?? afterSourceId;
      if (nextSeq === afterSeq && nextSourceId === afterSourceId)
        throw new AgentError('input_file_scope_denied');
      afterSeq = nextSeq;
      afterSourceId = nextSourceId;
    }
  }
  releaseInputFileImport(...args: Parameters<typeof artifactsOps.releaseInputFileImport>) {
    return artifactsOps.releaseInputFileImport.call(this, ...args);
  }

  uploadInputImage(...args: Parameters<typeof artifactsOps.uploadInputImage>) {
    return artifactsOps.uploadInputImage.call(this, ...args);
  }

  listSelectedImageSources(...args: Parameters<typeof artifactsOps.listSelectedImageSources>) {
    return artifactsOps.listSelectedImageSources.call(this, ...args);
  }

  readSelectedImageMembers(...args: Parameters<typeof artifactsOps.readSelectedImageMembers>) {
    return artifactsOps.readSelectedImageMembers.call(this, ...args);
  }

  readArtifact(...args: Parameters<typeof artifactsOps.readArtifact>) {
    return artifactsOps.readArtifact.call(this, ...args);
  }

  /** Exact public-ref validation is identical to readArtifact. Consumption holds Runtime resources. */
  readArtifactStream(...args: Parameters<typeof artifactsOps.readArtifactStream>) {
    return artifactsOps.readArtifactStream.call(this, ...args);
  }

  beginHostMutation(...args: Parameters<typeof artifactsOps.beginHostMutation>) {
    return artifactsOps.beginHostMutation.call(this, ...args);
  }

  finishHostMutation(...args: Parameters<typeof artifactsOps.finishHostMutation>) {
    return artifactsOps.finishHostMutation.call(this, ...args);
  }

  readHostControl(...args: Parameters<typeof artifactsOps.readHostControl>) {
    return artifactsOps.readHostControl.call(this, ...args);
  }

  listPermissionGrants(...args: Parameters<typeof artifactsOps.listPermissionGrants>) {
    return artifactsOps.listPermissionGrants.call(this, ...args);
  }

  clearPermissionGrants(...args: Parameters<typeof artifactsOps.clearPermissionGrants>) {
    return artifactsOps.clearPermissionGrants.call(this, ...args);
  }

  readUserMcpDecisions(...args: Parameters<typeof artifactsOps.readUserMcpDecisions>) {
    return artifactsOps.readUserMcpDecisions.call(this, ...args);
  }

  getHostMutation(...args: Parameters<typeof artifactsOps.getHostMutation>) {
    return artifactsOps.getHostMutation.call(this, ...args);
  }

  getInteraction(...args: Parameters<typeof artifactsOps.getInteraction>) {
    return artifactsOps.getInteraction.call(this, ...args);
  }

  listInteractions(...args: Parameters<typeof artifactsOps.listInteractions>) {
    return artifactsOps.listInteractions.call(this, ...args);
  }

  listPendingInputs(...args: Parameters<typeof artifactsOps.listPendingInputs>) {
    return artifactsOps.listPendingInputs.call(this, ...args);
  }

  getPendingInputQueue(...args: Parameters<typeof artifactsOps.getPendingInputQueue>) {
    return artifactsOps.getPendingInputQueue.call(this, ...args);
  }

  withdrawPendingInput(...args: Parameters<typeof artifactsOps.withdrawPendingInput>) {
    return artifactsOps.withdrawPendingInput.call(this, ...args);
  }

  reorderPendingInputs(...args: Parameters<typeof artifactsOps.reorderPendingInputs>) {
    return artifactsOps.reorderPendingInputs.call(this, ...args);
  }

  readOriginalRunSelection(...args: Parameters<typeof artifactsOps.readOriginalRunSelection>) {
    return artifactsOps.readOriginalRunSelection.call(this, ...args);
  }

  readOriginalAgentReport(...args: Parameters<typeof artifactsOps.readOriginalAgentReport>) {
    return artifactsOps.readOriginalAgentReport.call(this, ...args);
  }

  getSelectedContext(...args: Parameters<typeof artifactsOps.getSelectedContext>) {
    return artifactsOps.getSelectedContext.call(this, ...args);
  }

  /** Read-only forecast from complete selected history and the last recorded source layout. No fresh sources or Provider work. */
  readContextEstimate(...args: Parameters<typeof artifactsOps.readContextEstimate>) {
    return artifactsOps.readContextEstimate.call(this, ...args);
  }

  forecastContextEstimate(...args: Parameters<typeof contextEstimatesOps.forecastContextEstimate>) {
    return contextEstimatesOps.forecastContextEstimate.call(this, ...args);
  }

  matchesReconciledToolHistory(
    ...args: Parameters<typeof contextEstimatesOps.matchesReconciledToolHistory>
  ) {
    return contextEstimatesOps.matchesReconciledToolHistory.call(this, ...args);
  }

  materializeTurnContext(...args: Parameters<typeof contextEstimatesOps.materializeTurnContext>) {
    return contextEstimatesOps.materializeTurnContext.call(this, ...args);
  }

  schedulePendingTurnContexts() {
    return contextEstimatesOps.schedulePendingTurnContexts.call(this);
  }

  captureTurnContext(...args: Parameters<typeof contextEstimatesOps.captureTurnContext>) {
    return contextEstimatesOps.captureTurnContext.call(this, ...args);
  }

  projectContextEstimate(...args: Parameters<typeof contextEstimatesOps.projectContextEstimate>) {
    return contextEstimatesOps.projectContextEstimate.call(this, ...args);
  }

  inputTokenBaseline(...args: Parameters<typeof contextEstimatesOps.inputTokenBaseline>) {
    return contextEstimatesOps.inputTokenBaseline.call(this, ...args);
  }

  tokenRunAtExecution(...args: Parameters<typeof contextEstimatesOps.tokenRunAtExecution>) {
    return contextEstimatesOps.tokenRunAtExecution.call(this, ...args);
  }

  readTokenBaseline(...args: Parameters<typeof contextEstimatesOps.readTokenBaseline>) {
    return contextEstimatesOps.readTokenBaseline.call(this, ...args);
  }

  /** Trusted complete original compression proof; no activation or Model work. */
  getCompressionOrigin(...args: Parameters<typeof contextEstimatesOps.getCompressionOrigin>) {
    return contextEstimatesOps.getCompressionOrigin.call(this, ...args);
  }

  selectContext(...args: Parameters<typeof contextEstimatesOps.selectContext>) {
    return contextEstimatesOps.selectContext.call(this, ...args);
  }

  compressContext(...args: Parameters<typeof contextEstimatesOps.compressContext>) {
    return contextEstimatesOps.compressContext.call(this, ...args);
  }

  resetCompressionContext(...args: Parameters<typeof contextEstimatesOps.resetCompressionContext>) {
    return contextEstimatesOps.resetCompressionContext.call(this, ...args);
  }

  renameSession(...args: Parameters<typeof contextEstimatesOps.renameSession>) {
    return contextEstimatesOps.renameSession.call(this, ...args);
  }

  deleteSession(...args: Parameters<typeof sessionsOps.deleteSession>) {
    return sessionsOps.deleteSession.call(this, ...args);
  }

  removeWorkspace(...args: Parameters<typeof sessionsOps.removeWorkspace>) {
    return sessionsOps.removeWorkspace.call(this, ...args);
  }

  getWorkspaceRemoval(...args: Parameters<typeof sessionsOps.getWorkspaceRemoval>) {
    return sessionsOps.getWorkspaceRemoval.call(this, ...args);
  }

  getMessageOrigin(...args: Parameters<typeof sessionsOps.getMessageOrigin>) {
    return sessionsOps.getMessageOrigin.call(this, ...args);
  }

  forkSession(...args: Parameters<typeof sessionsOps.forkSession>) {
    return sessionsOps.forkSession.call(this, ...args);
  }

  includeResult(...args: Parameters<typeof sessionsOps.includeResult>) {
    return sessionsOps.includeResult.call(this, ...args);
  }

  answerInteraction(...args: Parameters<typeof sessionsOps.answerInteraction>) {
    return sessionsOps.answerInteraction.call(this, ...args);
  }

  getWorkspace(...args: Parameters<typeof sessionsOps.getWorkspace>) {
    return sessionsOps.getWorkspace.call(this, ...args);
  }

  listSessionExecutionRoots(...args: Parameters<typeof sessionsOps.listSessionExecutionRoots>) {
    return sessionsOps.listSessionExecutionRoots.call(this, ...args);
  }

  getSessionExecutionRoot(...args: Parameters<typeof sessionsOps.getSessionExecutionRoot>) {
    return sessionsOps.getSessionExecutionRoot.call(this, ...args);
  }

  getSessionExecutionRootPreparation(
    ...args: Parameters<typeof sessionsOps.getSessionExecutionRootPreparation>
  ) {
    return sessionsOps.getSessionExecutionRootPreparation.call(this, ...args);
  }

  prepareSessionExecutionRoot(...args: Parameters<typeof sessionsOps.prepareSessionExecutionRoot>) {
    return sessionsOps.prepareSessionExecutionRoot.call(this, ...args);
  }

  listWorkspaces(...args: Parameters<typeof sessionsOps.listWorkspaces>) {
    return sessionsOps.listWorkspaces.call(this, ...args);
  }

  createSession(...args: Parameters<typeof sessionsOps.createSession>) {
    return sessionsOps.createSession.call(this, ...args);
  }

  sessionProjectInstructions(...args: Parameters<typeof sessionsOps.sessionProjectInstructions>) {
    return sessionsOps.sessionProjectInstructions.call(this, ...args);
  }

  reserveStartupWorktree(...args: Parameters<typeof sessionsOps.reserveStartupWorktree>) {
    return sessionsOps.reserveStartupWorktree.call(this, ...args);
  }

  getStartupWorktree(...args: Parameters<typeof sessionsOps.getStartupWorktree>) {
    return sessionsOps.getStartupWorktree.call(this, ...args);
  }

  listStartupWorktrees(...args: Parameters<typeof sessionsOps.listStartupWorktrees>) {
    return sessionsOps.listStartupWorktrees.call(this, ...args);
  }

  hasWorktreeCreation(...args: Parameters<typeof sessionsOps.hasWorktreeCreation>) {
    return sessionsOps.hasWorktreeCreation.call(this, ...args);
  }
  admitStartupWorktree(...args: Parameters<typeof sessionsOps.admitStartupWorktree>) {
    return sessionsOps.admitStartupWorktree.call(this, ...args);
  }

  advanceStartupWorktree(...args: Parameters<typeof sessionsOps.advanceStartupWorktree>) {
    return sessionsOps.advanceStartupWorktree.call(this, ...args);
  }

  commitStartupWorktree(...args: Parameters<typeof sessionsOps.commitStartupWorktree>) {
    return sessionsOps.commitStartupWorktree.call(this, ...args);
  }

  cancelStartupWorktree(...args: Parameters<typeof sessionsOps.cancelStartupWorktree>) {
    return sessionsOps.cancelStartupWorktree.call(this, ...args);
  }

  cleanupStartupWorktreeWorkingInputs(
    ...args: Parameters<typeof sessionsOps.cleanupStartupWorktreeWorkingInputs>
  ) {
    return sessionsOps.cleanupStartupWorktreeWorkingInputs.call(this, ...args);
  }

  listBackgroundExecutions(...args: Parameters<typeof sessionsOps.listBackgroundExecutions>) {
    return sessionsOps.listBackgroundExecutions.call(this, ...args);
  }

  listSessionDirectory(...args: Parameters<typeof sessionsOps.listSessionDirectory>) {
    return sessionsOps.listSessionDirectory.call(this, ...args);
  }

  listWorkspaceDirectory(...args: Parameters<typeof sessionsOps.listWorkspaceDirectory>) {
    return sessionsOps.listWorkspaceDirectory.call(this, ...args);
  }

  listSessions(...args: Parameters<typeof sessionsOps.listSessions>) {
    return sessionsOps.listSessions.call(this, ...args);
  }

  getCommand(...args: Parameters<typeof sessionsOps.getCommand>) {
    return sessionsOps.getCommand.call(this, ...args);
  }

  getRun(...args: Parameters<typeof sessionsOps.getRun>) {
    return sessionsOps.getRun.call(this, ...args);
  }

  /** Trusted host observation of one actual Run namespace; does not confer execution permission. */
  readRunExtensionRecord(...args: Parameters<typeof sessionsOps.readRunExtensionRecord>) {
    return sessionsOps.readRunExtensionRecord.call(this, ...args);
  }

  getExecution(...args: Parameters<typeof sessionsOps.getExecution>) {
    return sessionsOps.getExecution.call(this, ...args);
  }

  listExecutionOutput(...args: Parameters<typeof sessionsOps.listExecutionOutput>) {
    return sessionsOps.listExecutionOutput.call(this, ...args);
  }

  listMessages(...args: Parameters<typeof sessionsOps.listMessages>) {
    return sessionsOps.listMessages.call(this, ...args);
  }

  listMessageChanges(...args: Parameters<typeof sessionsOps.listMessageChanges>) {
    return sessionsOps.listMessageChanges.call(this, ...args);
  }

  readConversationWindow(...args: Parameters<typeof sessionsOps.readConversationWindow>) {
    return sessionsOps.readConversationWindow.call(this, ...args);
  }

  conversationReader(...args: Parameters<typeof sessionsOps.conversationReader>) {
    return sessionsOps.conversationReader.call(this, ...args);
  }

  publicMessage(...args: Parameters<typeof sessionsOps.publicMessage>) {
    return sessionsOps.publicMessage.call(this, ...args);
  }

  publicAgentMailMessage(...args: Parameters<typeof sessionsOps.publicAgentMailMessage>) {
    return sessionsOps.publicAgentMailMessage.call(this, ...args);
  }

  getChanges(...args: Parameters<typeof sessionsOps.getChanges>) {
    return sessionsOps.getChanges.call(this, ...args);
  }

  getEventWatermark() {
    return sessionsOps.getEventWatermark.call(this);
  }

  getView(...args: Parameters<typeof sessionsOps.getView>) {
    return sessionsOps.getView.call(this, ...args);
  }

  getSessionState(...args: Parameters<typeof sessionsOps.getSessionState>) {
    return sessionsOps.getSessionState.call(this, ...args);
  }

  listSessionHistoryEntries(...args: Parameters<typeof sessionsOps.listSessionHistoryEntries>) {
    return sessionsOps.listSessionHistoryEntries.call(this, ...args);
  }

  withCompressionProgress<
    T extends { runs: readonly Pick<RunRecord, 'id' | 'originStoreId' | 'isActive'>[] },
  >(
    state: T,
    progress: AgentRuntime['compressionProgress'] extends Map<string, infer V>
      ? V | undefined
      : never,
  ) {
    return progress &&
      state.runs.some(
        (run) =>
          run.id === progress.runId && run.originStoreId === progress.originStoreId && run.isActive,
      )
      ? { ...state, compressionProgress: { ...progress } }
      : state;
  }
  getSession(...args: Parameters<typeof sessionsOps.getSession>) {
    return sessionsOps.getSession.call(this, ...args);
  }

  /** Trusted read of the existing work-control proof; it grants no dispatch authority. */
  readWorkEligibility(...args: Parameters<typeof sessionsOps.readWorkEligibility>) {
    return sessionsOps.readWorkEligibility.call(this, ...args);
  }

  getExtensionCatalogue() {
    return sessionsOps.getExtensionCatalogue.call(this);
  }

  queryExtension(...args: Parameters<typeof sessionsOps.queryExtension>) {
    return sessionsOps.queryExtension.call(this, ...args);
  }

  /** Trusted desktop startup, independent of the selected view and ordinary history reads. */
  startDesktopRecovery(...args: Parameters<typeof sessionsOps.startDesktopRecovery>) {
    return sessionsOps.startDesktopRecovery.call(this, ...args);
  }

  recoverDesktopWork(...args: Parameters<typeof recoveryOps.recoverDesktopWork>) {
    return recoveryOps.recoverDesktopWork.call(this, ...args);
  }

  reconcileSession(...args: Parameters<typeof recoveryOps.reconcileSession>) {
    return recoveryOps.reconcileSession.call(this, ...args);
  }

  recoverSession(...args: Parameters<typeof recoveryOps.recoverSession>) {
    return recoveryOps.recoverSession.call(this, ...args);
  }

  validatedRecoveryProofs(...args: Parameters<typeof recoveryOps.validatedRecoveryProofs>) {
    return recoveryOps.validatedRecoveryProofs.call(this, ...args);
  }

  validatedStoppedModelProofs(...args: Parameters<typeof recoveryOps.validatedStoppedModelProofs>) {
    return recoveryOps.validatedStoppedModelProofs.call(this, ...args);
  }

  readResumeModelSource(...args: Parameters<typeof recoveryOps.readResumeModelSource>) {
    return recoveryOps.readResumeModelSource.call(this, ...args);
  }

  recoveryParentBindings(...args: Parameters<typeof recoveryOps.recoveryParentBindings>) {
    return recoveryOps.recoveryParentBindings.call(this, ...args);
  }

  prepareRunCheckpoint(...args: Parameters<typeof recoveryOps.prepareRunCheckpoint>) {
    return recoveryOps.prepareRunCheckpoint.call(this, ...args);
  }

  webApprovalFrontier(...args: Parameters<typeof recoveryOps.webApprovalFrontier>) {
    return recoveryOps.webApprovalFrontier.call(this, ...args);
  }

  webRecoveryPermissions(...args: Parameters<typeof recoveryOps.webRecoveryPermissions>) {
    return recoveryOps.webRecoveryPermissions.call(this, ...args);
  }

  resumeRun(...args: Parameters<typeof resumeOps.resumeRun>) {
    return resumeOps.resumeRun.call(this, ...args);
  }

  reconcileJob(...args: Parameters<typeof resumeOps.reconcileJob>) {
    return resumeOps.reconcileJob.call(this, ...args);
  }

  resumeJobReport(...args: Parameters<typeof resumeOps.resumeJobReport>) {
    return resumeOps.resumeJobReport.call(this, ...args);
  }

  resolveInputImages(...args: Parameters<typeof commandsOps.resolveInputImages>) {
    return commandsOps.resolveInputImages.call(this, ...args);
  }

  isRetiredInputProcessing(...args: Parameters<typeof commandsOps.isRetiredInputProcessing>) {
    return commandsOps.isRetiredInputProcessing(...args);
  }

  submitCommand(...args: Parameters<typeof commandsOps.submitCommand>) {
    return commandsOps.submitCommand.call(this, ...args);
  }

  scheduleAcceptedCommand(...args: Parameters<typeof commandsOps.scheduleAcceptedCommand>) {
    return commandsOps.scheduleAcceptedCommand.call(this, ...args);
  }

  dispatchLiveControl(...args: Parameters<typeof commandsOps.dispatchLiveControl>) {
    return commandsOps.dispatchLiveControl.call(this, ...args);
  }

  /** Trusted host port for an ordinary Action requested by an exact live Model Tool.
   * It retains that Tool's permission ceiling rather than re-entering the Session pump. */
  invokeActionFromTool(...args: Parameters<typeof commandsOps.invokeActionFromTool>) {
    return commandsOps.invokeActionFromTool.call(this, ...args);
  }

  dispatchNestedAction(...args: Parameters<typeof commandsOps.dispatchNestedAction>) {
    return commandsOps.dispatchNestedAction.call(this, ...args);
  }

  watchControls() {
    return commandsOps.watchControls.call(this);
  }

  pollControls() {
    return commandsOps.pollControls.call(this);
  }

  schedule(...args: Parameters<typeof commandsOps.schedule>) {
    return commandsOps.schedule.call(this, ...args);
  }

  stopDispatchPolling(...args: Parameters<typeof commandsOps.stopDispatchPolling>) {
    return commandsOps.stopDispatchPolling.call(this, ...args);
  }

  hasUnconfirmedCleanup(rootSessionId?: string) {
    return (
      this.sharedCleanupFailed ||
      (rootSessionId === undefined
        ? this.cleanupFailures.size > 0
        : this.cleanupFailures.has(rootSessionId)) ||
      this.extensionHost.hasUnconfirmedCleanup(rootSessionId)
    );
  }

  releaseOwner(...args: Parameters<typeof commandsOps.releaseOwner>) {
    return commandsOps.releaseOwner.call(this, ...args);
  }

  ownerReleaseKey(...args: Parameters<typeof commandsOps.ownerReleaseKey>) {
    return commandsOps.ownerReleaseKey.call(this, ...args);
  }

  pump(...args: Parameters<typeof jobReportsOps.pump>) {
    return jobReportsOps.pump.call(this, ...args);
  }

  pumpOwned(...args: Parameters<typeof jobReportsOps.pumpOwned>) {
    return jobReportsOps.pumpOwned.call(this, ...args);
  }

  authorizeAfterTurn(...args: Parameters<typeof jobReportsOps.authorizeAfterTurn>) {
    return jobReportsOps.authorizeAfterTurn.call(this, ...args);
  }

  onJobSettled(...args: Parameters<typeof jobReportsOps.onJobSettled>) {
    return jobReportsOps.onJobSettled.call(this, ...args);
  }

  watchDeferredReport(...args: Parameters<typeof jobReportsOps.watchDeferredReport>) {
    return jobReportsOps.watchDeferredReport.call(this, ...args);
  }

  releaseReportBinding(...args: Parameters<typeof jobReportsOps.releaseReportBinding>) {
    return jobReportsOps.releaseReportBinding.call(this, ...args);
  }

  receiveResultWithReceipt(...args: Parameters<typeof jobReportsOps.receiveResultWithReceipt>) {
    return jobReportsOps.receiveResultWithReceipt.call(this, ...args);
  }

  carriedAgentMessageIds(...args: Parameters<typeof jobReportsOps.carriedAgentMessageIds>) {
    return jobReportsOps.carriedAgentMessageIds.call(this, ...args);
  }

  authorizeJobReport(...args: Parameters<typeof jobReportsOps.authorizeJobReport>) {
    return jobReportsOps.authorizeJobReport.call(this, ...args);
  }

  runJobReport(...args: Parameters<typeof jobReportsOps.runJobReport>) {
    return jobReportsOps.runJobReport.call(this, ...args);
  }

  runLifecycleActions(...args: Parameters<typeof runBindingOps.runLifecycleActions>) {
    return runBindingOps.runLifecycleActions.call(this, ...args);
  }

  run(...args: Parameters<typeof runBindingOps.run>) {
    return runBindingOps.run.call(this, ...args);
  }

  readRunCapabilities(...args: Parameters<typeof runBindingOps.readRunCapabilities>) {
    return runBindingOps.readRunCapabilities.call(this, ...args);
  }

  matchesStoredExecutionRoot(...args: Parameters<typeof runBindingOps.matchesStoredExecutionRoot>) {
    return runBindingOps.matchesStoredExecutionRoot.call(this, ...args);
  }

  retainRunBinding(...args: Parameters<typeof runBindingOps.retainRunBinding>) {
    return runBindingOps.retainRunBinding.call(this, ...args);
  }

  scopedRunBinding(...args: Parameters<typeof runBindingOps.scopedRunBinding>) {
    return runBindingOps.scopedRunBinding.call(this, ...args);
  }

  prepareSteeredModel(...args: Parameters<typeof runBindingOps.prepareSteeredModel>) {
    return runBindingOps.prepareSteeredModel.call(this, ...args);
  }

  rebuildRunBinding(...args: Parameters<typeof runBindingOps.rebuildRunBinding>) {
    return runBindingOps.rebuildRunBinding.call(this, ...args);
  }

  executeRun(...args: Parameters<typeof runBindingOps.executeRun>) {
    return runBindingOps.executeRun.call(this, ...args);
  }

  executeRunWithThread(...args: Parameters<typeof executeRunOps.executeRunWithThread>) {
    return executeRunOps.executeRunWithThread.call(this, ...args);
  }

  stopOwnedBeforeCancellationWrite(
    ...args: Parameters<typeof shutdownOps.stopOwnedBeforeCancellationWrite>
  ) {
    return shutdownOps.stopOwnedBeforeCancellationWrite.call(this, ...args);
  }

  cancelCommand(...args: Parameters<typeof shutdownOps.cancelCommand>) {
    return shutdownOps.cancelCommand.call(this, ...args);
  }

  cancelRun(...args: Parameters<typeof shutdownOps.cancelRun>) {
    return shutdownOps.cancelRun.call(this, ...args);
  }

  cancelExecution(...args: Parameters<typeof shutdownOps.cancelExecution>) {
    return shutdownOps.cancelExecution.call(this, ...args);
  }

  cancelSession(...args: Parameters<typeof shutdownOps.cancelSession>) {
    return shutdownOps.cancelSession.call(this, ...args);
  }

  cancelWork(...args: Parameters<typeof shutdownOps.cancelWork>) {
    return shutdownOps.cancelWork.call(this, ...args);
  }

  observeOwnedCancellation(steering = false) {
    return shutdownOps.observeOwnedCancellation.call(this, steering);
  }

  waitForCommand(...args: Parameters<typeof shutdownOps.waitForCommand>) {
    return shutdownOps.waitForCommand.call(this, ...args);
  }

  close() {
    return shutdownOps.close.call(this);
  }

  pausePendingWebApprovals(...args: Parameters<typeof shutdownOps.pausePendingWebApprovals>) {
    return shutdownOps.pausePendingWebApprovals.call(this, ...args);
  }

  drain(...args: Parameters<typeof shutdownOps.drain>) {
    return shutdownOps.drain.call(this, ...args);
  }

  consumeJobResults(...args: Parameters<typeof shutdownOps.consumeJobResults>) {
    return shutdownOps.consumeJobResults.call(this, ...args);
  }

  readBody(...args: Parameters<typeof modelStorageOps.readBody>) {
    return modelStorageOps.readBody.call(this, ...args);
  }

  sealApprovalRequest(...args: Parameters<typeof modelStorageOps.sealApprovalRequest>) {
    return modelStorageOps.sealApprovalRequest.call(this, ...args);
  }

  verifyApprovalRequest(...args: Parameters<typeof modelStorageOps.verifyApprovalRequest>) {
    return modelStorageOps.verifyApprovalRequest.call(this, ...args);
  }

  publishBody(...args: Parameters<typeof modelStorageOps.publishBody>) {
    return modelStorageOps.publishBody.call(this, ...args);
  }

  publishModelOutput(...args: Parameters<typeof modelStorageOps.publishModelOutput>) {
    return modelStorageOps.publishModelOutput.call(this, ...args);
  }

  sealModelMetadata(...args: Parameters<typeof modelStorageOps.sealModelMetadata>) {
    return modelStorageOps.sealModelMetadata.call(this, ...args);
  }

  sealModelInput(...args: Parameters<typeof modelStorageOps.sealModelInput>) {
    return modelStorageOps.sealModelInput.call(this, ...args);
  }

  openModelInput(...args: Parameters<typeof modelStorageOps.openModelInput>) {
    return modelStorageOps.openModelInput.call(this, ...args);
  }

  sealSource(...args: Parameters<typeof modelStorageOps.sealSource>) {
    return modelStorageOps.sealSource.call(this, ...args);
  }

  expandAuthorizationCheckRequest(
    ...args: Parameters<typeof modelStorageOps.expandAuthorizationCheckRequest>
  ) {
    return modelStorageOps.expandAuthorizationCheckRequest.call(this, ...args);
  }

  resultModelContent(...args: Parameters<typeof modelResultsOps.resultModelContent>) {
    return modelResultsOps.resultModelContent.call(this, ...args);
  }

  resultModelBody(...args: Parameters<typeof modelResultsOps.resultModelBody>) {
    return modelResultsOps.resultModelBody.call(this, ...args);
  }

  modelResultPresentation(...args: Parameters<typeof modelResultsOps.modelResultPresentation>) {
    return modelResultsOps.modelResultPresentation.call(this, ...args);
  }

  modelAgentTarget(...args: Parameters<typeof modelResultsOps.modelAgentTarget>) {
    return modelResultsOps.modelAgentTarget.call(this, ...args);
  }

  formatModelResult(...args: Parameters<typeof modelResultsOps.formatModelResult>) {
    return modelResultsOps.formatModelResult.call(this, ...args);
  }

  modelMessages(...args: Parameters<typeof modelHistoryOps.modelMessages>) {
    return modelHistoryOps.modelMessages.call(this, ...args);
  }
}
