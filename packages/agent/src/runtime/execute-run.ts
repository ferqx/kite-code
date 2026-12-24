import { createHash } from 'node:crypto';
import type { ModelMessage } from '@kite-ai/ai';
import { planImplementationGuidanceForRequest } from '../business/planning/runtime-guidance';
import { type ContextOverflowRecovery, inputTokens } from '../compression-window';
import {
  assertContextSource,
  type ContextCompressor,
  type ContextSource,
  type ContextSourceSelection,
  isSystemContextSource,
  type SourceRequest,
} from '../context';
import { runtimeModelInputLimit } from '../context-estimate';
import { type SkillReceiptCursor, selectedSkillReads } from '../context-skill-receipts';
import { DesktopWebApprovalPaused, PendingUserCancellation } from '../execution';
import { isRegisteredSkillReadTool } from '../execution/definition-owner';
import type { createToolDispatchBatch } from '../execution/tool-dispatch-admission';
import type { ToolDefinition } from '../extensions';
import { runSettledEvent, runStartedEvent } from '../extensions/lifecycle';
import { isAgentCreationTaskTool, isRootAgentObservationTaskTool } from '../extensions/task/roles';
import { canonicalJson, semanticDigest } from '../json';
import { defaultLoop } from '../loop';
import {
  businessProjection,
  deliveryFacts,
  deliveryPlan,
  type LocalImageSource,
  orderedImageSources,
  verifyImageSources,
} from '../model-body/image-delivery';
import {
  assembleModelContext,
  childAgentNamingSource,
  childAgentNamingSourceId,
  childAgentRoleSource,
  modelHistory,
} from '../model-context';
import type { DecodedModelOutput } from '../model-output';
import { isOrdinaryContextRefreshRequest } from '../model-request-identity';
import { sourceRequestJournalNode } from '../source-request-journal';
import {
  AgentError,
  type CommandRecord,
  type Json,
  type OwnerRef,
  type PendingRunIntake,
  type RunRecord,
} from '../storage/types';
import { createCompression, validateResetWindow } from './compression';
import {
  ConfigurationPreparationCleanupError,
  type FileBatch,
  freeze,
  type ImageObservationGuidance,
  ModelHistoryCache,
  type RunBinding,
  type RunExecutionCheckpoint,
  type RunHistorySnapshot,
  type RuntimeOptions,
  type SealedModelSources,
} from './contracts';
import type { AgentRuntime } from './core';
import { decisionNotices } from './decision-input';
import { environmentId, environmentSource, taskWorktreeResolver } from './environment-context';
import { createLoopContext } from './loop-context';
import { settleCancelledHandoff } from './recovery';
import { RunToolProgress } from './run-tool-progress';
import { SessionPrefix } from './session-prefix';

export async function executeRunWithThread(
  this: AgentRuntime,
  command: CommandRecord,
  owner: OwnerRef,
  run: RunRecord,
  binding: RunBinding,
  controller: AbortController,
  resumed: RunExecutionCheckpoint | undefined,
  thread: {
    open(): ReturnType<NonNullable<RuntimeOptions['openRunLoop']>> | undefined;
    close(): Promise<void>;
  },
): Promise<void> {
  let { model, modelId } = binding;
  const orderedToolAdmission =
    run.configuration !== null &&
    typeof run.configuration === 'object' &&
    !Array.isArray(run.configuration) &&
    run.configuration.toolDispatchOrder === 'model';
  let { release: releaseBinding } = this.retainRunBinding(run.id, binding);
  const release = this.trackLive(command, owner, controller, run.id);
  let completionLifecycleDispatched = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let expiry: Promise<void> | undefined;
  const expire = () => {
    if (expiry) return expiry;
    expiry = (async () => {
      const root = await this.options.store.getSession(owner.sessionId);
      if (root?.ownerInstanceId === owner.instanceId && root.ownerGeneration === owner.generation) {
        await this.options.store.cancelWork({
          expectedStoreId: run.originStoreId,
          commandId: `deadline-${run.id}`,
          sessionId: run.sessionId,
          subjectId: command.subjectId,
          kind: 'run.cancel',
          runId: run.id,
        });
      }
    })();
    // Stop local work at the deadline. Settlement below waits for the exact
    // durable cancellation, including the scoped descendants it fences.
    controller.abort(new AgentError('child_deadline_exceeded'));
    return expiry;
  };
  const armDeadline = () => {
    if (run.deadlineAt === null) return;
    deadlineTimer = setTimeout(
      () => {
        if (Date.now() < run.deadlineAt!) {
          armDeadline();
          return;
        }
        void expire().catch(() => {});
      },
      Math.max(0, run.deadlineAt - Date.now()),
    );
    deadlineTimer.unref();
  };
  armDeadline();
  try {
    if (!resumed) {
      const extensions = binding.extensions ?? this.extensions;
      if (extensions.some((extension) => extension.lifecycle?.onRunStart)) {
        const event = runStartedEvent(run);
        for (const extension of extensions) {
          const observer = extension.lifecycle?.onRunStart;
          if (observer) this.lifecycleObservers.publish(observer, event);
        }
      }
    }
    if (run.deadlineAt !== null && run.deadlineAt <= Date.now()) await expire();
    if ((await this.options.store.getRun(run.id))?.status === 'cancelling') {
      controller.abort(new AgentError('cancel_requested'));
      if (resumed) await settleCancelledHandoff(this.options.store, owner, run, resumed);
    }
    controller.signal.throwIfAborted();
    const session = await this.options.store.getSession(run.sessionId);
    if (!session) throw new AgentError('session_not_found');
    const compressorFor = (current: RunBinding) => {
      const compressors = [
        current.compressor,
        ...(current.extensions ?? this.extensions).map((extension) => extension.compression),
      ].filter((value): value is ContextCompressor => Boolean(value));
      if (compressors.length > 1) throw new AgentError('compression_slot_conflict');
      return compressors[0];
    };
    let selectedCompressor = compressorFor(binding);
    if (command.kind === 'context.compress' && !selectedCompressor)
      throw new AgentError('compression_unavailable');
    if (resumed?.initializationState !== 'completed') {
      await this.options.store.beginRunRequirementsInitialization({
        expectedStoreId: run.originStoreId,
        owner,
        runId: run.id,
      });
      controller.signal.throwIfAborted();
      const references =
        (await binding.initializeRequirements?.({
          command: freeze(structuredClone(command)),
          run: freeze(structuredClone(run)),
          session: freeze(structuredClone(session)),
          forExtension: async (extensionId) => {
            controller.signal.throwIfAborted();
            const extension = (binding.extensions ?? this.extensions).find(
              (candidate) => candidate.id === extensionId,
            );
            if (!extension) throw new AgentError('extension_not_available');
            return this.extensionHost.initializationContext({
              command,
              runId: run.id,
              owner,
              extension,
              signal: controller.signal,
            });
          },
        })) ?? [];
      controller.signal.throwIfAborted();
      run = await this.options.store.registerRunRequirements({
        expectedStoreId: run.originStoreId,
        owner,
        runId: run.id,
        requirements: [...references],
        initialize: true,
      });
    }
    let inputVersion = 0;
    let capturedInputVersion = 0;
    let inboxVersion = 0;
    let capturedInboxVersion = 0;
    let toolBatchActive = false;
    let inputTask:
      | Promise<{ applied: number; jobResults?: PendingRunIntake['jobResults'] }>
      | undefined;
    const receivePendingInputs = (readJobs = false, allowModelSelection = true) => {
      if (inputTask) return inputTask;
      inputTask = (async () => {
        const intake =
          readJobs && typeof this.options.store.readPendingRunIntake === 'function'
            ? await this.options.store.readPendingRunIntake({
                owner,
                expectedStoreId: run.originStoreId,
                sessionId: run.sessionId,
                runId: run.id,
              })
            : undefined;
        let applied = 0;
        // One owner serializes safe checkpoints; the final dispatch/finish transaction closes races.
        // Steer is applied only outside a Tool batch. Keep the mailbox and cancellation checkpoints.
        for (let batch = 0; !toolBatchActive && batch < 4; batch++) {
          const page =
            (batch === 0 ? intake?.inputs : undefined) ??
            (await this.options.store.getPendingInputQueue({
              owner,
              expectedStoreId: run.originStoreId,
              sessionId: run.sessionId,
              kind: 'input.steer',
              targetRunId: run.id,
              limit: 50,
            }));
          for (const input of page.commands) {
            if (toolBatchActive && input.kind === 'input.steer') break;
            const selection = input.request as {
              modelId?: string;
              reasoningEffort?: import('@kite-ai/ai').ReasoningEffort;
            };
            const changesModel =
              input.kind === 'input.steer' &&
              (selection.modelId !== undefined || selection.reasoningEffort !== undefined);
            if (changesModel && !allowModelSelection) break;
            let prepared: Awaited<ReturnType<AgentRuntime['prepareSteeredModel']>> | undefined;
            try {
              if (changesModel) {
                try {
                  prepared = await this.prepareSteeredModel(command, session, run, {
                    modelId: selection.modelId ?? modelId,
                    ...(selection.reasoningEffort === undefined
                      ? {}
                      : { reasoningEffort: selection.reasoningEffort }),
                  });
                } catch (error) {
                  if (
                    !(error instanceof AgentError) ||
                    error instanceof ConfigurationPreparationCleanupError
                  )
                    throw error;
                  await this.options.store.rejectCommand({
                    expectedStoreId: run.originStoreId,
                    owner,
                    commandId: input.id,
                    reason: error.code,
                  });
                  continue;
                }
              }
              controller.signal.throwIfAborted();
              const original = {
                expectedStoreId: run.originStoreId,
                owner,
                commandId: input.id,
                runId: run.id,
              };
              const appliedInput = await this.options.store.applyInput(
                input.kind === 'result.include'
                  ? { ...original, kind: 'result_include' }
                  : {
                      ...original,
                      kind: 'steer',
                      ...(prepared
                        ? {
                            modelConfiguration: {
                              expected: run.configuration,
                              resolved: prepared.configuration,
                            },
                          }
                        : {}),
                    },
              );
              if (prepared) {
                const next = prepared.binding;
                prepared = undefined;
                await activateModelBinding(appliedInput.run, next);
              }
              inputVersion++;
              applied++;
            } catch (error) {
              if (
                !(error instanceof AgentError) ||
                ![
                  'input_cancelled',
                  'input_order_conflict',
                  'input_tools_pending',
                  'input_target_stopped',
                  'context_selection_changed',
                ].includes(error.code)
              )
                throw error;
              if (['input_order_conflict', 'input_tools_pending'].includes(error.code)) break;
              if ((await this.options.store.getCommand(input.id))?.status === 'accepted')
                await this.options.store.rejectCommand({
                  expectedStoreId: run.originStoreId,
                  owner,
                  commandId: input.id,
                  reason: error.code,
                });
            } finally {
              await prepared?.dispose();
            }
          }
          if (!page.nextAfterOrder) break;
        }
        // New child results are mailbox items. Only old unmarked records need
        // the historical report reader; it cannot observe new result mail.
        const legacy = await this.receiveLegacyReports(run, owner, controller.signal);
        if (legacy) inboxVersion++;
        return {
          applied: applied + (await receiveMail()) + legacy,
          jobResults: intake?.jobResults,
        };
      })().finally(() => {
        inputTask = undefined;
      });
      return inputTask;
    };
    let observedMailSeq = '0';
    const receiveMail = async () => {
      let receivedAny = false;
      let receivedSeq = '0';
      let afterSeq = '0';
      let upperSeq: string | undefined;
      for (let batch = 0; batch < 4; batch++) {
        const page = await this.options.store.listAgentMessages({
          expectedStoreId: run.originStoreId,
          sessionId: run.sessionId,
          subjectId: command.subjectId,
          runId: run.id,
          pendingOnly: true,
          afterSeq,
          ...(upperSeq === undefined ? {} : { upperSeq }),
          limit: 50,
        });
        upperSeq ??= page.upperSeq;
        receivedSeq = page.receivedSeq;
        const pending = page.items.filter((mail) => mail.state === 'accepted');
        for (let index = 0; index < pending.length; ) {
          const mail = pending[index++]!;
          if (mail.kind === 'message') {
            const messageIds = [mail.id];
            while (pending[index]?.kind === 'message') messageIds.push(pending[index++]!.id);
            await this.options.store.receiveAgentMessages({
              expectedStoreId: run.originStoreId,
              owner,
              runId: run.id,
              messageIds,
            });
            receivedAny = true;
            continue;
          }
          const command = await this.options.store.getCommand(mail.id);
          const carrier = await this.options.store.getExecution(mail.result.executionId);
          if (!command || !carrier) throw new AgentError('agent_message_unverifiable');
          const carriedMessageIds = await this.carriedAgentMessageIds(
            command,
            carrier,
            controller.signal,
          );
          const input = {
            expectedStoreId: run.originStoreId,
            owner,
            commandId: mail.id,
            carriedMessageIds,
          };
          let received = await this.receiveResultWithReceipt(
            { ...input, authorization: null, activeOnly: true },
            run.id,
          );
          if (
            received.command.status === 'accepted' &&
            (received.command.receipt as { reason?: string }).reason ===
              'linked_report_authorization_required'
          ) {
            const { parentRunId } = command.request as { parentRunId: string };
            const dispatch = await this.options.store.getRun(parentRunId);
            const retained = this.transferContinuedReportBinding(command);
            const authorization = dispatch
              ? await this.authorizeJobReport(
                  command,
                  carrier,
                  dispatch,
                  retained?.binding ?? binding,
                  controller.signal,
                )
              : null;
            received = await this.receiveResultWithReceipt({ ...input, authorization }, run.id);
          }
          this.transferContinuedReportBinding(received.command);
          if (received.command.status === 'accepted') this.watchDeferredReport(received.command);
          else await this.releaseReportBinding(mail.id);
          receivedAny ||= received.command.status === 'applied';
        }
        if (!page.nextAfterSeq) break;
        afterSeq = page.nextAfterSeq;
      }
      const observed = receivedAny
        ? await this.options.store.listAgentMessages({
            expectedStoreId: run.originStoreId,
            sessionId: run.sessionId,
            subjectId: command.subjectId,
            runId: run.id,
            limit: 1,
          })
        : { receivedSeq };
      if (observed.receivedSeq !== observedMailSeq) {
        observedMailSeq = observed.receivedSeq;
        inboxVersion++;
        return 1;
      }
      return 0;
    };
    const checkpoint = async () => {
      // A model selection is applied when building the next decision, never inside a call.
      await receivePendingInputs(false, false);
    };
    const scope = {
      sessionPrefix: undefined as SessionPrefix | undefined,
      run,
      owner,
      workspaceId: session.workspaceId,
      signal: controller.signal,
      checkpoint,
      bindings: this.scopedRunBinding(run.id, binding),
    };
    const activateModelBinding = async (updated: RunRecord, next: RunBinding) => {
      const priorRelease = releaseBinding;
      run = updated;
      binding = next;
      ({ release: releaseBinding } = this.retainRunBinding(run.id, binding, true));
      ({ model, modelId } = binding);
      scope.run = run;
      scope.bindings = this.scopedRunBinding(run.id, binding);
      selectedCompressor = compressorFor(binding);
      windowBudget = selectedCompressor?.windowBudget;
      sourceRequests.set('model', {
        sessionId: session.id,
        workspaceId: session.workspaceId,
        definitionId: modelId,
        input: { kind: 'model_request' },
      });
      await priorRelease();
    };
    let pendingResumeSelection =
      resumed && !session.parentSessionId
        ? await this.options.store.readPendingResumeModelSelection(run.id)
        : null;
    let capabilityFingerprint: string | undefined;
    const identity = { expectedStoreId: run.originStoreId, sessionId: session.id };
    const anchors = scope.bindings.sources?.freezeSessionSystem
      ? await this.options.store.readSessionModelAnchors({
          ...identity,
          workspaceId: session.workspaceId,
          // Child follow-ups preserve history but use their own Run's tool anchor.
          ...(session.parentSessionId && command.kind === 'input.follow_up'
            ? { toolRunId: run.id }
            : {}),
        })
      : null;
    const readCapabilities = (saved?: Json, verify = false) =>
      this.readRunCapabilities(command, run, session, binding, controller.signal, saved, verify);
    const selectCapabilities = async (originalSnapshot?: Json) => {
      const current = await readCapabilities(originalSnapshot);
      if (!current) return;
      capabilityFingerprint = current.fingerprint;
      scope.bindings = {
        nativeWebSearch: binding.nativeWebSearch,
        extensions: current.selected.extensions,
        tools: current.selected.definitions,
        jobs: current.selected.jobs,
        sources: current.sources,
        permissions: current.permissions,
        authorizationCheck: binding.authorizationCheck,
        toolBehaviors: current.selected.toolBehaviors,
        conditions: current.conditions,
        executionRoot: current.executionRoot,
        capabilitySnapshot: current.snapshot,
        retain: this.retainRunBinding(run.id, binding).retain,
      };
    };
    const checkCapabilities = async (fingerprint: string | undefined) => {
      const current = await readCapabilities(undefined, true);
      if (current && current.fingerprint !== fingerprint)
        throw new AgentError('capability_refresh_required');
    };
    let childRole: ContextSource | null = null;
    if (session.parentSessionId !== null) {
      const content = childAgentRoleSource();
      childRole = {
        id: 'agent:child-role',
        kind: 'agent_role',
        scope: session.id,
        role: 'system',
        content,
        digest: createHash('sha256').update(content).digest('hex'),
      };
    }
    const sourceRequests = new Map<string, SourceRequest>();
    const failureStreak = resumed?.toolFailureStreak ?? { signature: null, count: 0 };
    const completionGuidance = new Map(
      resumed?.completionGuidance?.delivered.map(({ extensionId, key }) => [extensionId, key]),
    );
    let continuationDirective = resumed?.completionGuidance?.pending ?? null;
    let continuationSource: ContextSource | null = resumed?.continuationSource ?? null;
    const guidanceOwners = new Set(
      scope.bindings.extensions
        .filter((extension) => extension.completionGovernance)
        .map((extension) => extension.id),
    );
    if (
      [
        ...completionGuidance.keys(),
        ...(continuationDirective ? [continuationDirective.extensionId] : []),
      ].some((id) => !guidanceOwners.has(id))
    )
      throw new AgentError('run_continuation_invalid');
    let sourceRequestJournal = resumed?.sourceRequestJournal ?? null;
    const pendingSourceRequests: SourceRequest[] = [];
    for (const request of resumed?.sourceRequests ?? []) {
      freeze(request);
      sourceRequests.set(`${request.definitionId}:${await semanticDigest(request.input)}`, request);
      if (this.options.artifacts && resumed?.sourceRequestJournal === undefined)
        pendingSourceRequests.push(request);
    }
    sourceRequests.set('model', {
      sessionId: session.id,
      workspaceId: session.workspaceId,
      definitionId: modelId,
      input: { kind: 'model_request' },
    });
    const continuationState = async (): Promise<Json> => {
      const guidance = {
        delivered: [...completionGuidance].map(([extensionId, key]) => ({ extensionId, key })),
        pending: continuationDirective,
      };
      const sourceBoundary: Record<string, Json> =
        historySnapshot.inputHighWaterSeq === undefined
          ? {}
          : { sourceHistoryUpperSeq: historySnapshot.inputHighWaterSeq };
      if (this.options.artifacts) {
        if (pendingSourceRequests.length) {
          sourceRequestJournal = await this.publishBody(
            scope,
            sourceRequestJournalNode(
              {
                storeId: run.originStoreId,
                sessionId: run.sessionId,
                subjectId: command.subjectId,
                workspaceId: session.workspaceId,
                runId: run.id,
              },
              sourceRequestJournal,
              pendingSourceRequests,
            ),
          );
          pendingSourceRequests.length = 0;
        }
        return {
          version: 3,
          runId: run.id,
          contextSelectionId: run.contextSelectionId,
          ...sourceBoundary,
          sourceRequestJournal: sourceRequestJournal as unknown as Json,
          toolFailureStreak: { ...failureStreak },
          completionGuidance: guidance,
        };
      }
      return {
        version: 2,
        runId: run.id,
        contextSelectionId: run.contextSelectionId,
        ...sourceBoundary,
        sourceRequests: [...sourceRequests.entries()]
          .filter(([key]) => key !== 'model')
          .map(([, request]) => request as unknown as Json),
        toolFailureStreak: { ...failureStreak },
        completionGuidance: guidance,
      };
    };
    let sessionSystem: ContextSource[] | undefined;
    let captured: ContextSource[] = [];
    let capturedRequests = new Map<string, SourceRequest>();
    let sourceSelection: ContextSourceSelection | undefined;
    let childNaming: ContextSource | null = null;
    let environment: ContextSource | undefined;
    const restoredPlanProgressId = `builtin.planning:restored_progress:${run.id}`;
    const capture = async (
      requests: Iterable<SourceRequest> = sourceRequests.values(),
      bindings = scope.bindings,
      hostSources?: Map<string, ContextSource>,
      selection = sourceSelection,
    ) => {
      const configuredSources = bindings.sources;
      const sources = new Map<string, ContextSource>();
      const requestList = [...requests].map((request) => ({
        ...request,
        input: structuredClone(request.input),
        runId: run.id,
      }));
      const addHostSources = (values: ContextSource[]) => {
        if (!Array.isArray(values)) throw new AgentError('context_source_invalid');
        addSources(values);
        for (const source of values) hostSources?.set(source.id, source);
      };
      const addSources = (values: ContextSource[]) => {
        for (const source of values) {
          assertContextSource(source);
          const previous = sources.get(source.id);
          if (previous && previous.digest !== source.digest)
            throw new AgentError('context_refresh_required');
          sources.set(source.id, source);
        }
      };
      if (configuredSources?.captureBatch)
        addHostSources(await configuredSources.captureBatch(requestList, selection));
      if (!configuredSources?.captureBatch)
        for (const request of requestList)
          addHostSources((await configuredSources?.capture(request, selection)) ?? []);
      addSources(
        await this.extensionHost.contextSourcesBatch({
          command,
          extensions: bindings.extensions,
          requests: requestList,
        }),
      );
      for (const source of [childRole, childNaming, continuationSource, environment]) {
        if (!source) continue;
        if (sources.has(source.id)) throw new AgentError('context_source_namespace_collision');
        sources.set(source.id, source);
      }
      if (configuredSources?.freezeSessionSystem) {
        // Reuse the original dispatched decision, including an empty system section.
        // Never derive an initial snapshot from a partial workspace-read check.
        if (!sessionSystem && (anchors || !selection?.workspaceRead)) {
          const prefix = new SessionPrefix();
          if (anchors) {
            prefix.nativeSearch = anchors.nativeSearch;
            if (anchors.system === null) {
              const execution = await this.options.store.getExecution(anchors.firstId);
              if (
                !execution ||
                execution.sessionId !== session.id ||
                execution.originStoreId !== run.originStoreId
              )
                throw new AgentError('model_source_invalid');
              const original = await this.readResumeModelSource(
                execution,
                command.subjectId,
                controller.signal,
              );
              if (!Array.isArray(original.sources)) throw new AgentError('model_source_invalid');
              const archived = original.sources as unknown as ContextSource[];
              for (const source of archived) assertContextSource(source);
              sessionSystem = archived.filter(isSystemContextSource);
            }
            const read = (executionId: string) =>
              this.readOriginalModelInput({
                ...identity,
                executionId,
                subjectId: command.subjectId,
                signal: controller.signal,
              });
            await prefix.restoreAnchors(anchors, read);
          }
          scope.sessionPrefix = prefix;
          sessionSystem ??= anchors?.system ?? [...sources.values()].filter(isSystemContextSource);
        }
        if (sessionSystem) {
          const currentRoot = sources.get('agent:contract')?.scope;
          const originalRoot = sessionSystem.find(
            (source) => source.id === 'agent:contract',
          )?.scope;
          if (
            currentRoot &&
            (currentRoot !== originalRoot || scope.sessionPrefix?.hasWorkspaceUpdate)
          ) {
            // Preserve the sealed system prefix. The latest root update carries only
            // this checkout's instructions, including an empty set after a switch.
            const content = JSON.stringify({
              ...(environment?.id !== environmentId && { current_workspace_root: currentRoot }),
              current_project_instructions: [...sources.values()]
                .filter(
                  (source) => source.kind === 'project_instruction' && source.scope === currentRoot,
                )
                .map((source) => source.content),
            });
            addSources([
              {
                id: 'agent:current-workspace',
                kind: 'execution_root',
                scope: currentRoot,
                role: 'user',
                content,
                digest: createHash('sha256').update(content).digest('hex'),
              },
            ]);
          }
          for (const [id, source] of sources) if (isSystemContextSource(source)) sources.delete(id);
          for (const source of sessionSystem) {
            if (selection?.workspaceRead && source.kind === 'skill_catalogue') continue;
            if (sources.has(source.id)) throw new AgentError('context_source_namespace_collision');
            sources.set(source.id, source);
          }
        }
      }
      const result = [...sources.values()].sort((a, b) => a.id.localeCompare(b.id));
      return result;
    };
    const projectToolPath = ({ definitionId, input }: SourceRequest) => {
      if (
        !['files.read', 'files.write', 'files.edit'].includes(definitionId) ||
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        typeof input.path !== 'string'
      )
        return undefined;
      return input.path;
    };
    const sourceProjection = ({
      recentMessages,
      cutoff,
      sealed,
      recentHistoryTokens = windowBudget?.recentHistoryTokens ?? 0,
    }: {
      recentMessages?: readonly ModelMessage[];
      cutoff?: bigint;
      sealed?: SealedModelSources;
      recentHistoryTokens?: number;
    }) => {
      const requests = new Map(sourceRequests);
      if (recentMessages) {
        const recentPaths = new Set<string>();
        for (const message of recentMessages) {
          for (const call of message.toolCalls ?? []) {
            const path = projectToolPath(toolSourceRequest(call));
            if (path !== undefined) recentPaths.add(path);
          }
        }
        for (const [key, request] of requests) {
          const path = projectToolPath(request);
          if (path !== undefined && !recentPaths.has(path)) requests.delete(key);
        }
      }
      let receipts = historySnapshot.skillReads ?? [];
      if (sealed?.upperSeq === undefined && sealed) {
        // A legacy seal without a historical upper bound may rely only on original
        // receipt identities carried by that very request, never later reads.
        const original = new Set(
          sealed.request.messages.flatMap(({ role, content, sourceIds }) =>
            role === 'tool' ||
            (role === 'user' &&
              content.startsWith('Completed Skill read (historical execution data):\n'))
              ? (sourceIds ?? [])
              : [],
          ),
        );
        receipts = receipts.filter(({ executionId }) => original.has(executionId));
      }
      const skillReads = selectedSkillReads(receipts, cutoff);
      if (sealed)
        return {
          requests,
          selection: {
            skillReads,
            skillBodyIds: new Set(
              sealed.sources.filter(({ kind }) => kind === 'skill').map(({ id }) => id),
            ),
            skillResourceIds: new Set(
              sealed.sources.filter(({ kind }) => kind === 'skill_resource').map(({ id }) => id),
            ),
          },
        };
      const resources = skillReads.filter(({ path }) => path !== undefined);
      if (cutoff === undefined || !recentMessages)
        return {
          requests,
          selection: {
            skillReads,
            skillResourceIds: new Set(resources.map(({ sourceId }) => sourceId)),
          },
        };
      const activeResourceIds = new Set(
        resources
          .filter(
            ({ path, seq }) =>
              BigInt(seq) > cutoff ||
              retainedInputMessages.some(({ content }) => content.includes(path!)),
          )
          .map(({ sourceId }) => sourceId),
      );
      const selection: ContextSourceSelection = {
        skillReads,
        skillResourceIds: activeResourceIds,
        coveredSkillResources: {
          ids: resources
            .filter(({ sourceId }) => !activeResourceIds.has(sourceId))
            .reverse()
            .map(({ sourceId }) => sourceId),
          tokens:
            recentHistoryTokens === 0
              ? 0
              : Math.max(0, recentHistoryTokens - inputTokens(recentMessages)),
        },
      };
      return { requests, selection };
    };
    const prepareModelSources = async (
      includeChildNaming: boolean,
      sealed?: SealedModelSources,
    ) => {
      const cutoff =
        historySnapshot.boundedCheckpoint && historySnapshot.previousCoverage
          ? BigInt(historySnapshot.previousCoverage)
          : undefined;
      const recent =
        cutoff === undefined
          ? undefined
          : sealed
            ? modelHistory(sealed.sources, sealed.request.messages)
            : selectedHistory.filter(
                (_, index) => BigInt(historySnapshot.positions![index]!.seq) > cutoff,
              );
      const projection = sourceProjection({
        recentMessages: recent,
        cutoff,
        sealed,
        recentHistoryTokens: historySnapshot.previousRecentHistoryTokens,
      });
      const modelRequest = projection.requests.get('model');
      if (modelRequest)
        projection.requests.set('model', {
          ...modelRequest,
          ...(planImplementationGuidanceForRequest(sealed?.sources, run.id, session.id)
            ? { planImplementationGuidance: true }
            : {}),
          input: {
            kind: 'model_request',
            planStateSources:
              !sealed || sealed.sources.some(({ kind }) => kind === 'planning_reference'),
            restorePlanningProgress:
              historySnapshot.currentRunCompacted === true &&
              (!sealed || sealed.sources.some(({ id }) => id === restoredPlanProgressId)),
          },
        });
      // A Model decision depends on its own request set. Later sibling targets are
      // retained for the next Model, but cannot widen an unrelated Tool's check.
      environment = sealed
        ? sealed.sources.find(({ id }) => id === environmentId || id === 'agent:workspace-paths')
        : await environmentSource(this.options.store, scope.bindings, historySnapshot, run.id);
      capturedRequests = projection.requests;
      sourceSelection = projection.selection;
      const spawn = scope.bindings.tools.get('task.spawn');
      childNaming =
        includeChildNaming &&
        session.parentSessionId === null &&
        spawn &&
        !spawn.model?.hidden &&
        isAgentCreationTaskTool({
          id: spawn.id,
          version: spawn.version,
          extensionId: scope.bindings.extensions.find((extension) =>
            extension.tools?.some((tool) => tool.id === spawn.id),
          )?.id,
        })
          ? childAgentNamingSource(session.id)
          : null;
    };
    const captureModelSources = async (includeChildNaming: boolean) => {
      await prepareModelSources(includeChildNaming);
      return capture(capturedRequests.values());
    };
    let lastAutomaticFailure: string | undefined;
    let retainedInputMessages: ModelMessage[] = [];
    let compressionSummaryMessages: ModelMessage[] = [];
    const skillReceiptCursor: SkillReceiptCursor = { scope: '', upperSeq: 0n, receipts: [] };
    let historySnapshot: RunHistorySnapshot = { mcpVisualReceipt: {} };
    let selectedHistory: readonly ModelMessage[] = [];
    let windowBudget = selectedCompressor?.windowBudget;
    const notices = decisionNotices(session.parentSessionId !== null, () =>
      childNaming && this.options.readMaxConcurrentSubagents
        ? this.childCapacityMessage(run)
        : undefined,
    );
    const localImages = new Map<string, LocalImageSource>();
    const compress = createCompression.call(this, {
      notices,
      command,
      owner,
      get run() {
        return run;
      },
      get binding() {
        return binding;
      },
      controller,
      resumed,
      get model() {
        return model;
      },
      get modelId() {
        return modelId;
      },
      session,
      get selectedCompressor() {
        return selectedCompressor;
      },
      scope,
      continuationState,
      get captured() {
        return captured;
      },
      get capturedRequests() {
        return capturedRequests;
      },
      capture,
      sourceProjection,
      get lastAutomaticFailure() {
        return lastAutomaticFailure;
      },
      set lastAutomaticFailure(value) {
        lastAutomaticFailure = value;
      },
      get retainedInputMessages() {
        return retainedInputMessages;
      },
      get compressionSummaryMessages() {
        return compressionSummaryMessages;
      },
      get historySnapshot() {
        return historySnapshot;
      },
      get selectedHistory() {
        return selectedHistory;
      },
      get windowBudget() {
        return windowBudget;
      },
      localImages,
      windowQuery: () => windowQuery(),
      checkFreshness: () => checkFreshness(),
      modelTools: () => modelTools(),
    });
    const decodedOutputs = this.options.conversationReads
      ? new ModelHistoryCache<DecodedModelOutput>()
      : undefined;
    const toolBodies = this.options.conversationReads ? new ModelHistoryCache<string>() : undefined;
    const windowQuery = async () => {
      const probe = { requestId: 'image-route', modelId, messages: [], tools: [] };
      const described = model?.describeRequest?.(probe);
      return {
        expectedStoreId: run.originStoreId,
        sessionId: run.sessionId,
        subjectId: command.subjectId,
        selectionId: run.contextSelectionId,
        runId: run.id,
        route: await semanticDigest(
          JSON.parse(
            JSON.stringify([
              run.configuration,
              modelId,
              described,
              described?.provider.availability === 'available' ? null : { opaqueRun: run.id },
            ]),
          ) as Json,
        ),
      };
    };
    const imageGuidance: ImageObservationGuidance = {};
    const readSelectedModelHistory = async (
      compressionOnly: boolean,
      upperSeq?: string,
      signal = controller.signal,
    ) => {
      retainedInputMessages = [];
      compressionSummaryMessages = [];
      historySnapshot = {
        ...(windowBudget?.optimizationThresholdTokens && !compressionOnly
          ? { optimizationTools: new Map(), toolProgress: new RunToolProgress() }
          : {}),
        decodedOutputs,
        toolBodies,
        resolveTaskWorktree: taskWorktreeResolver(this.options.store, scope.bindings),
        mcpVisualReceipt: historySnapshot.mcpVisualReceipt,
        ...(windowBudget ? { boundInputs: true } : {}),
        ...(command.kind === 'context.compress' ? { archiveImages: true } : {}),
        skillReceiptCursor,
        executionRoot: (scope.bindings.executionRoot ?? null) as unknown as Json,
        ...(!compressionOnly && upperSeq === undefined ? { agentInterrupts: new Map() } : {}),
      };
      selectedHistory = await this.modelMessages(
        run.sessionId,
        run.originStoreId,
        signal,
        command.subjectId,
        false,
        upperSeq,
        compressionOnly ? undefined : run,
        retainedInputMessages,
        compressionSummaryMessages,
        scope.bindings.tools,
        undefined,
        runtimeModelInputLimit(run.configuration, modelId, windowBudget?.usableInputTokens),
        localImages,
        session.parentSessionId === null ? imageGuidance : undefined,
        historySnapshot,
      );
      return selectedHistory;
    };
    const prepareModelHistory = async (compressionOnly: boolean, signal: AbortSignal) => {
      const preparation =
        session.parentSessionId === null
          ? this.desktopModelPreparation.main
          : this.desktopModelPreparation.child;
      const release = this.options.openRunLoop ? await preparation.acquire(signal) : undefined;
      try {
        const history = await readSelectedModelHistory(compressionOnly, undefined, signal);
        captured = await captureModelSources(!compressionOnly);
        signal.throwIfAborted();
        const assembled = assembleModelContext(captured, history, historySnapshot.skillProjection);
        return (
          scope.sessionPrefix?.append(
            assembled,
            history,
            compressionSummaryMessages[0],
            historySnapshot.optimizationTools,
            signal,
          ) ?? assembled
        );
      } finally {
        release?.();
      }
    };
    const messages = async (
      overflow?: ContextOverflowRecovery,
      skipAutomatic = false,
      signal = controller.signal,
      refusal?: import('../context-estimate').FinalContextBudgetRefusal,
    ): Promise<ModelMessage[]> => {
      signal.throwIfAborted();
      localImages.clear();
      imageGuidance.latest = undefined;
      if (pendingResumeSelection) {
        const pending = pendingResumeSelection;
        const { modelSelection } = pending.request as {
          modelSelection: NonNullable<import('../storage/types').RunResumeInput['modelSelection']>;
        };
        const prepared = await this.prepareSteeredModel(command, session, run, modelSelection);
        let applied: RunRecord;
        try {
          signal.throwIfAborted();
          applied = await this.options.store.applyResumeModelConfiguration({
            expectedStoreId: run.originStoreId,
            owner,
            runId: run.id,
            commandId: pending.id,
            expected: run.configuration,
            resolved: prepared.configuration,
          });
        } catch (error) {
          await prepared.dispose();
          throw error;
        }
        pendingResumeSelection = null;
        await activateModelBinding(applied, prepared.binding);
      }
      const intake = await receivePendingInputs(true);
      await this.consumeJobResults(run, owner, signal, intake.jobResults);
      await selectCapabilities();
      capturedInputVersion = inputVersion;
      capturedInboxVersion = inboxVersion;
      const compressionOnly = ['context.compress', 'context.compression.reset'].includes(
        command.kind,
      );
      const assembled = await prepareModelHistory(compressionOnly, signal);
      if (compressionOnly || skipAutomatic || !selectedCompressor?.shouldCompress) return assembled;
      const compressed = await compress(assembled, 'automatic', overflow, signal, refusal);
      if (Array.isArray(compressed)) return compressed;
      // Admitted input invalidates the old summary: rebuild from persisted correction.
      if (compressed === 'refresh') return messages(overflow, false, signal);
      if (!compressed) {
        if (overflow) throw new AgentError('model_context_overflow');
        return assembled;
      }
      localImages.clear();
      imageGuidance.latest = undefined;
      return prepareModelHistory(false, signal);
    };
    const checkFreshness = async () => {
      if (inputVersion !== capturedInputVersion) throw new AgentError('superseded_by_user_input');
      await checkCapabilities(capabilityFingerprint);
      if (
        (await semanticDigest(
          JSON.parse(JSON.stringify(await capture(capturedRequests.values()))) as Json,
        )) !== (await semanticDigest(JSON.parse(JSON.stringify(captured)) as Json))
      )
        throw new AgentError('context_refresh_required');
    };
    const modelTools = () =>
      [...scope.bindings.tools.values()]
        .filter(
          (tool) =>
            session.parentSessionId === null ||
            ![isAgentCreationTaskTool, isRootAgentObservationTaskTool].some((rootOnly) =>
              rootOnly({
                id: tool.id,
                version: tool.version,
                extensionId: scope.bindings.extensions.find((extension) =>
                  extension.tools?.some((candidate) => candidate.id === tool.id),
                )?.id,
              }),
            ),
        )
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((tool) => ({
          id: tool.id,
          definitionVersion: tool.version,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }));
    const toolSourceRequest = (call: import('../storage/types').ToolCall): SourceRequest => {
      let input: Json = null;
      try {
        input = JSON.parse(call.arguments) as Json;
      } catch {
        /* UnifiedExecution records invalid parameters. */
      }
      return {
        sessionId: session.id,
        workspaceId: session.workspaceId,
        definitionId: call.name,
        input,
      };
    };
    const registerToolRequests = async (calls: readonly import('../storage/types').ToolCall[]) => {
      if (
        !scope.bindings.sources &&
        !scope.bindings.extensions.some((extension) => extension.context)
      )
        return;
      for (const call of calls) {
        const request = toolSourceRequest(call);
        const key = `${call.name}:${await semanticDigest(request.input)}`;
        if (!sourceRequests.has(key)) {
          freeze(request);
          sourceRequests.set(key, request);
          if (this.options.artifacts) pendingSourceRequests.push(request);
        }
      }
    };
    let toolAdmission: ReturnType<typeof createToolDispatchBatch> | undefined;
    let toolBatchSize: number | undefined;
    const fileBatches = new Map<string, FileBatch>();
    let recoveredContextRefreshOf = resumed?.contextRefreshOf;
    let recoveredModelRetry = resumed?.modelRetry;
    let recoveredOverflow = resumed?.overflow;
    const recoveredResponse = resumed?.loop?.kind === 'response' ? resumed.loop : undefined;
    const unsentSummary = resumed?.interruptedCompression?.unsentSummaryExecutionId;
    if (unsentSummary) {
      controller.signal.throwIfAborted();
      await this.options.store.finishExecution({
        expectedStoreId: run.originStoreId,
        owner,
        executionId: unsentSummary,
        status: 'failed',
        result: {
          code: 'compression_summary_not_dispatched',
          dispatchCommitted: false,
          incomplete: true,
          content: '',
          reasoning: '',
        },
      });
    }
    const isSkillRead = (definition: ToolDefinition | undefined, modelExecutionId: string) => {
      if (!definition || !isRegisteredSkillReadTool(definition)) return false;
      if (recoveredResponse?.response.executionId !== modelExecutionId) return true;
      const bindings = resumed?.modelSource?.toolBindings;
      return (
        Array.isArray(bindings) &&
        bindings.some(
          (tool) =>
            tool &&
            typeof tool === 'object' &&
            !Array.isArray(tool) &&
            tool.extensionId === 'builtin.skills' &&
            tool.id === definition.id &&
            tool.version === definition.version,
        )
      );
    };
    const loopContext = createLoopContext.call(this, {
      notices,
      command,
      get run() {
        return run;
      },
      controller,
      resumed,
      get model() {
        return model;
      },
      get modelId() {
        return modelId;
      },
      orderedToolAdmission,
      get inputVersion() {
        return inputVersion;
      },
      get capturedInputVersion() {
        return capturedInputVersion;
      },
      get toolBatchActive() {
        return toolBatchActive;
      },
      set toolBatchActive(value) {
        toolBatchActive = value;
      },
      scope,
      get capabilityFingerprint() {
        return capabilityFingerprint;
      },
      readCapabilities,
      checkCapabilities,
      failureStreak,
      completionGuidance,
      get continuationDirective() {
        return continuationDirective;
      },
      continuationState,
      get captured() {
        return captured;
      },
      get capturedRequests() {
        return capturedRequests;
      },
      get sourceSelection() {
        return sourceSelection;
      },
      get childNaming() {
        return childNaming;
      },
      restoredPlanProgressId,
      capture,
      projectToolPath,
      get compressionSummaryMessages() {
        return compressionSummaryMessages;
      },
      get historySnapshot() {
        return historySnapshot;
      },
      get windowBudget() {
        return windowBudget;
      },
      localImages,
      windowQuery,
      imageGuidance,
      messages,
      checkFreshness,
      modelTools,
      toolSourceRequest,
      registerToolRequests,
      get toolAdmission() {
        return toolAdmission;
      },
      set toolAdmission(value) {
        toolAdmission = value;
      },
      get toolBatchSize() {
        return toolBatchSize;
      },
      set toolBatchSize(value) {
        toolBatchSize = value;
      },
      fileBatches,
      get recoveredContextRefreshOf() {
        return recoveredContextRefreshOf;
      },
      set recoveredContextRefreshOf(value) {
        recoveredContextRefreshOf = value;
      },
      get recoveredModelRetry() {
        return recoveredModelRetry;
      },
      set recoveredModelRetry(value) {
        recoveredModelRetry = value;
      },
      get recoveredOverflow() {
        return recoveredOverflow;
      },
      set recoveredOverflow(value) {
        recoveredOverflow = value;
      },
      recoveredResponse,
      isSkillRead,
    });
    if (resumed?.webApprovalRecovery && resumed.modelSource) {
      await selectCapabilities();
      const originalSources = (resumed.modelSource.sources ?? []) as unknown as ContextSource[];
      if (!Array.isArray(originalSources)) throw new AgentError('run_continuation_invalid');
      for (const source of originalSources) assertContextSource(source);
      captured = originalSources;
      capturedInputVersion = inputVersion;
    } else if (resumed?.modelRequest && resumed.modelSource) {
      await selectCapabilities(resumed.modelSource.capabilitySnapshot ?? null);
      if (
        canonicalJson(
          ((resumed.modelSource.imageWindow as Record<string, Json> | undefined)?.kind ===
          'observation'
            ? []
            : modelTools()) as unknown as Json,
        ) !== canonicalJson(resumed.modelRequest.tools as unknown as Json) ||
        canonicalJson((scope.bindings.capabilitySnapshot ?? null) as Json) !==
          canonicalJson(resumed.modelSource.capabilitySnapshot ?? null) ||
        (resumed.modelSource.toolBehaviorBindings !== undefined &&
          canonicalJson(
            (scope.bindings.toolBehaviors ?? []).map((behavior) =>
              this.reviewBinding(behavior),
            ) as unknown as Json,
          ) !== canonicalJson(resumed.modelSource.toolBehaviorBindings))
      )
        throw new AgentError('capability_refresh_required');
      const originalSources = (resumed.modelSource.sources ?? []) as unknown as ContextSource[];
      if (!Array.isArray(originalSources)) throw new AgentError('run_continuation_invalid');
      for (const source of originalSources) assertContextSource(source);
      const pendingReads = recoveredResponse?.response.toolCalls
        .filter((call) => !recoveredResponse.settledCalls.some(({ callId }) => callId === call.id))
        .map(
          (call) =>
            isSkillRead(
              scope.bindings.tools.get(call.name),
              recoveredResponse.response.executionId,
            ) ||
            (call.name === 'files.read' &&
              scope.bindings.toolBehaviors?.some(
                ({ capability, workspaceRead }) =>
                  capability.kind === 'tool' &&
                  capability.definitionId === call.name &&
                  workspaceRead,
              ) === true),
        );
      // A completed Model can hand off pending Skill reads to their own validation.
      // Already dispatched continuations still need the full original checkpoint proof.
      const checkAtDispatch =
        pendingReads?.some(Boolean) &&
        [...resumed.plannedTools.values()].every((tool) => tool.status === 'planned');
      if (
        !checkAtDispatch ||
        !pendingReads?.every(Boolean) ||
        recoveredResponse?.response.toolCalls.some(({ name }) => name === 'files.read')
      ) {
        await readSelectedModelHistory(false, resumed.sourceHistoryUpperSeq);
        await prepareModelSources(
          originalSources.some(({ id }) => id === childAgentNamingSourceId),
          {
            sources: originalSources,
            request: resumed.modelRequest,
            upperSeq: resumed.sourceHistoryUpperSeq,
          },
        );
        if (!checkAtDispatch) {
          const hostSources = new Map<string, ContextSource>();
          const current = await capture(capturedRequests.values(), scope.bindings, hostSources);
          const old = new Map(originalSources.map((item) => [item.id, item]));
          const next = new Map(current.map((item) => [item.id, item]));
          const equal = (a: ContextSource | undefined, b: ContextSource | undefined) =>
            canonicalJson((a ?? null) as unknown as Json) ===
            canonicalJson((b ?? null) as unknown as Json);
          const changed = [...new Set([...old.keys(), ...next.keys()])].filter(
            (id) =>
              !(recoveredResponse && id === restoredPlanProgressId) &&
              !equal(old.get(id), next.get(id)),
          );
          if (changed.length) {
            const planned = resumed.plannedModel;
            const project = (source: ContextSource | undefined) =>
              !source ||
              (source.id.startsWith(`project:${scope.workspaceId}:`) &&
                source.kind === 'project_instruction' &&
                source.role === 'user' &&
                source.placement === 'after_history');
            const contentOnly = changed.every((id) => {
              const before = old.get(id),
                after = next.get(id);
              if (after && !equal(after, hostSources.get(id))) return false;
              if (project(before) && project(after)) return true;
              if (
                !before ||
                !after ||
                before.kind !== after.kind ||
                before.scope !== 'run-knowledge' ||
                after.scope !== before.scope ||
                before.role !== after.role ||
                before.placement !== after.placement
              )
                return false;
              return before.kind === 'skill' || before.kind === 'skill_resource';
            });
            if (
              !resumed.resumeCommandId ||
              planned?.status !== 'planned' ||
              planned.modelDispatched !== false ||
              session.parentSessionId !== null ||
              !isOrdinaryContextRefreshRequest(resumed.modelSource, planned.id) ||
              !contentOnly ||
              canonicalJson(resumed.modelSource.executionRoot ?? null) !==
                canonicalJson((scope.bindings.executionRoot ?? null) as unknown as Json)
            )
              throw new AgentError('context_refresh_required');
            controller.signal.throwIfAborted();
            const disposition = await this.options.store.retireUnsentModelForContextRefresh({
              expectedStoreId: run.originStoreId,
              owner,
              runId: run.id,
              executionId: planned.id,
              resumeCommandId: resumed.resumeCommandId,
              expectedConfiguration: run.configuration,
              expectedInput: planned.input,
              expectedDecisionSource: planned.decisionSource,
            });
            recoveredContextRefreshOf = disposition === 'steered' ? undefined : planned.id;
            if (disposition === 'steered') inputVersion++;
            loopContext.checkpoint = undefined;
          }
        }
      }
      captured = originalSources;
      capturedInputVersion = inputVersion;
    }

    if (command.kind === 'context.compression.reset') {
      const request = command.request as {
        expectedContextSelectionId: string;
        expectedCompressionId: string | null;
      };
      let expectedHighWaterSeq: string | undefined;
      if (request.expectedCompressionId !== null) {
        await selectCapabilities();
        capturedInputVersion = inputVersion;
        captured = await captureModelSources(false);
        expectedHighWaterSeq = (
          await this.options.store.getExpandedContext({
            expectedStoreId: run.originStoreId,
            sessionId: run.sessionId,
            contextSelectionId: request.expectedContextSelectionId,
            messageLimit: 1,
            sourceLimit: 1,
            byteLimit: 8 * 1024 * 1024,
          })
        ).highWaterSeq;
        const resetImages = new Map<string, LocalImageSource>();
        let expanded = await this.modelMessages(
          run.sessionId,
          run.originStoreId,
          controller.signal,
          command.subjectId,
          true,
          expectedHighWaterSeq,
          undefined,
          undefined,
          undefined,
          scope.bindings.tools,
          undefined,
          runtimeModelInputLimit(run.configuration, modelId, windowBudget?.usableInputTokens),
          resetImages,
        );
        if (resetImages.size) {
          const sources = orderedImageSources(expanded, resetImages);
          const resetScope = await windowQuery();
          await verifyImageSources(this.options.store, resetScope, sources, controller.signal);
          const facts = await deliveryFacts(this.options.store, resetScope, sources);
          const plan = deliveryPlan(sources, facts);
          if (plan.business.length || plan.observe.length)
            throw new AgentError('compression_reset_unsafe');
          expanded = [
            ...businessProjection(
              { requestId: 'reset-preview', modelId, messages: expanded, tools: [] },
              resetImages,
              [],
              facts.confirmed,
              [],
            ).messages,
          ];
        }
        await validateResetWindow(this, selectedCompressor, scope, {
          command,
          run,
          session,
          modelId,
          messages: assembleModelContext(captured, expanded),
          tools: modelTools(),
          sources: captured,
          signal: controller.signal,
        });
        await checkFreshness();
        if (resetImages.size)
          await verifyImageSources(
            this.options.store,
            await windowQuery(),
            orderedImageSources(expanded, resetImages),
            controller.signal,
          );
      }
      await this.options.store.resetCompression({
        expectedStoreId: run.originStoreId,
        owner,
        runId: run.id,
        ...request,
        expectedHighWaterSeq,
        requirements: await this.execution.requirements(scope, 'completion'),
      });
      return;
    }
    if (command.kind === 'context.compress') {
      await compress(await messages(), 'manual');
      return;
    }
    complete: while (true) {
      await this.options.store.setRunResultWait({
        expectedStoreId: run.originStoreId,
        owner,
        runId: run.id,
        executionIds: [],
      });
      const loop = thread.open();
      if (loop) {
        await loop.run(loopContext);
      } else {
        await defaultLoop(loopContext);
      }
      if (
        (await receivePendingInputs()).applied > 0 ||
        inputVersion !== capturedInputVersion ||
        inboxVersion !== capturedInboxVersion
      )
        continue;
      const seenInteractions = new Set<string>();
      for (;;) {
        controller.signal.throwIfAborted();
        const cursor = (await this.options.store.getMetadata()).lastChangeCursor;
        const { evaluations, observation } = await this.execution.requirementEvaluation(
          scope,
          'completion',
          undefined,
          true,
        );
        // A child can settle after the initial read but before evaluation finishes.
        // Admit its exact result before treating that fresh terminal state as a failure.

        if (
          (await receivePendingInputs()).applied > 0 ||
          inputVersion !== capturedInputVersion ||
          inboxVersion !== capturedInboxVersion
        )
          continue complete;
        const blocked = evaluations.filter((evaluation) => evaluation.outcome === 'unsatisfied');
        if (!blocked.length) {
          if (!completionLifecycleDispatched) {
            completionLifecycleDispatched = true;
            await this.runLifecycleActions('beforeRunComplete', command, owner, run, controller);
            controller.signal.throwIfAborted();
          }
          try {
            const turnContext = await this.captureTurnContext(run, command, controller.signal);
            controller.signal.throwIfAborted();
            await this.options.store.finishRun({
              expectedStoreId: command.originStoreId,
              owner,
              runId: run.id,
              status: 'completed',
              requirements: evaluations,
              deferTurnContext: this.options.deferTurnContext,
              ...(turnContext ? { turnContext } : {}),
            });
            this.schedulePendingTurnContexts();
            break complete;
          } catch (error) {
            if (
              error instanceof AgentError &&
              error.code === 'requirement_not_satisfied' &&
              (await this.execution.requirementsChanged(scope, observation))
            )
              // A related fact changed after evaluation. Re-read conditions at
              // this settle boundary; the rejected transaction performed no effect.
              continue;
            if (!(error instanceof AgentError) || error.code !== 'input_pending') throw error;
            if ((await receivePendingInputs()).applied > 0) continue complete;
            continue;
          }
        }
        let directiveApplied = false;
        let continueModel = false;
        const latest = await this.options.store.getRun(run.id);
        for (const extension of scope.bindings.extensions) {
          if (!extension.completionGovernance) continue;
          if (
            (await receivePendingInputs()).applied > 0 ||
            inputVersion !== capturedInputVersion ||
            inboxVersion !== capturedInboxVersion
          )
            continue complete;
          const preparationInputVersion = inputVersion;
          const preparationInboxVersion = inboxVersion;
          const preparationCapabilities = capabilityFingerprint;
          const preparationBindings = scope.bindings;
          const preparationRequests = structuredClone([...capturedRequests.values()]);
          const preparationSources = await capture(preparationRequests, preparationBindings);
          const preparationDigest = await semanticDigest(preparationSources as unknown as Json);
          const references = latest?.requirements ?? [];
          const directive = await extension.completionGovernance.prepare({
            runId: run.id,
            requirements: references,
            evaluations,
            context: {
              boundary: {
                sessionId: run.sessionId,
                runId: run.id,
                executionId: null,
                kind: null,
                definitionId: null,
                definitionVersion: null,
                attempt: null,
              },
              forRequirement: async (reference) => {
                if (
                  reference.extensionId !== extension.id ||
                  !references.some(
                    (ref) =>
                      canonicalJson(ref as unknown as Json) ===
                      canonicalJson(reference as unknown as Json),
                  )
                )
                  throw new AgentError('requirement_scope_mismatch');
                return this.extensionHost.conditionContext(scope, reference, () => {});
              },
            },
          });
          if (
            (await receivePendingInputs()).applied > 0 ||
            inputVersion !== preparationInputVersion ||
            inboxVersion !== preparationInboxVersion
          )
            continue complete;
          const preparedCapabilities = await readCapabilities(undefined, true);
          if (
            (preparedCapabilities &&
              preparedCapabilities.fingerprint !== preparationCapabilities) ||
            (await semanticDigest(
              (await capture(preparationRequests, preparationBindings)) as unknown as Json,
            )) !== preparationDigest
          )
            continue complete;
          if (!directive) continue;
          if (typeof directive.key !== 'string' || !directive.key || directive.key.length > 512)
            throw new AgentError('completion_directive_invalid');
          if (directive.kind === 'continue') {
            if (
              typeof directive.content !== 'string' ||
              Buffer.byteLength(directive.content) > 32 * 1024
            )
              throw new AgentError('completion_directive_invalid');
            // Each owner can revise its diagnostic when its facts change, but
            // the same latest key must not repeatedly buy another Model turn.
            if (completionGuidance.get(extension.id) === directive.key) continue;
            const content = canonicalJson({
              kind: 'completion_diagnostic',
              key: directive.key,
              content: directive.content,
            });
            continuationSource = {
              id: `${extension.id}:completion:${run.id}`,
              kind: 'completion',
              role: 'user',
              scope: session.id,
              digest: await semanticDigest(content),
              content,
            };
            continuationDirective = {
              extensionId: extension.id,
              key: directive.key,
              sourceDigest: continuationSource.digest,
            };
            continueModel = true;
            directiveApplied = true;
            break;
          }
          const planReview = directive.kind === 'plan_review';
          if (planReview && extension.id !== 'builtin.planning')
            throw new AgentError('completion_directive_invalid');
          const definition = scope.bindings.tools.get(
            planReview ? 'planning.review' : directive.definitionId,
          );
          if (
            !definition ||
            definition.version !== (planReview ? '1' : directive.definitionVersion) ||
            !(extension.tools ?? []).some(
              (tool) => tool.id === definition.id && tool.version === definition.version,
            )
          )
            throw new AgentError('completion_tool_unavailable');
          await receivePendingInputs();
          await selectCapabilities();
          const requests: SourceRequest[] = [
            {
              sessionId: session.id,
              workspaceId: session.workspaceId,
              definitionId: modelId,
              input: { kind: 'model_request', ...(planReview ? { planStateSources: true } : {}) },
            },
            {
              sessionId: session.id,
              workspaceId: session.workspaceId,
              definitionId: definition.id,
              input: directive.input,
            },
          ];
          const decisionBindings = preparationBindings;
          const decisionInputVersion = preparationInputVersion;
          const decisionCapabilities = preparationCapabilities;
          const checkSources = await capture(requests, decisionBindings);
          const checkCompletionSources = async () => {
            await checkCapabilities(decisionCapabilities);
            if (
              (await semanticDigest(
                (await capture(preparationRequests, decisionBindings)) as unknown as Json,
              )) !== preparationDigest ||
              (await semanticDigest(checkSources as unknown as Json)) !==
                (await semanticDigest(
                  (await capture(requests, decisionBindings)) as unknown as Json,
                ))
            )
              throw new AgentError('context_refresh_required');
          };
          const reference = references.find(
            (ref) =>
              ref.extensionId === extension.id &&
              ref.requirementId ===
                (planReview ? 'plan.required' : extension.mutationGovernance?.requirementId) &&
              (!planReview || ref.runId === run.id),
          );
          if (!reference) throw new AgentError('mutation_policy_missing');
          const { result, dispatched } = await this.execution.toolExecution(
            {
              ...scope,
              bindings: decisionBindings,
              decisionSources: checkSources,
              checkFreshness: async () => {
                if (inputVersion !== decisionInputVersion)
                  throw new AgentError('superseded_by_user_input');
                await checkCompletionSources();
              },
              checkAcceptedChildFreshness: checkCompletionSources,
            },
            definition,
            {
              id: crypto.randomUUID(),
              name: definition.id,
              arguments: canonicalJson(directive.input),
            },
            crypto.randomUUID(),
            '',
            {
              kind: 'completion_decision',
              ...(planReview ? { review: true } : {}),
              requirement: reference as unknown as Json,
              key: directive.key,
              sources: checkSources as unknown as Json,
            },
          );
          if (result.outcome === 'succeeded' && result.control?.kind === 'stop_work') {
            await this.observeOwnedCancellation();
            controller.signal.throwIfAborted();
          }
          if (result.outcome === 'outcome_unknown') throw new AgentError('operation_unverifiable');
          if (
            dispatched === false &&
            ((result.outcome === 'failed' &&
              ['context_refresh_required', 'capability_refresh_required', 'input_pending'].includes(
                result.content,
              )) ||
              (result.outcome === 'cancelled' &&
                ['superseded_by_user_input', 'cancelled_before_dispatch'].includes(result.content)))
          ) {
            controller.signal.throwIfAborted();
            await receivePendingInputs();
            // The completion directive was never executed. A fresh Model/condition
            // boundary must prepare a new directive instead of reusing its old input.
            continue complete;
          }
          if (result.outcome !== 'succeeded') throw new AgentError(result.content);
          // The review adapter waited for an actual human answer. Resume the
          // ordinary loop after that answer, never to make the card appear.
          if (planReview) continue complete;
          directiveApplied = true;
          break;
        }
        if (directiveApplied) {
          if (continueModel) continue complete;
          continue;
        }
        const ids = [
          ...new Set(blocked.flatMap((evaluation) => evaluation.wait?.executionIds ?? [])),
        ];
        if (blocked.some((evaluation) => !evaluation.wait?.executionIds.length) || !ids.length) {
          const planning = blocked.find(
            (entry) =>
              entry.requirement.extensionId === 'builtin.planning' &&
              entry.requirement.requirementId === 'plan.required' &&
              entry.requirement.runId === run.id,
          );
          const reason = (planning?.evidence as Record<string, Json> | undefined)?.reason;
          if (reason === 'plan_child_pending') {
            // Wait for the existing carrier, including steering and cancellation.
            // Its terminal report must be delivered before consuming the single correction.
            await this.changeWaits.wait(
              cursor,
              controller.signal,
              Math.max(
                0,
                Math.min(30000, (run.deadlineAt ?? Number.MAX_SAFE_INTEGER) - Date.now()),
              ),
            );
            if ((await receivePendingInputs()).applied > 0) continue complete;
            continue;
          }
          throw new AgentError(
            reason === 'plan_progress_unconfirmed' || reason === 'plan_revision_not_reviewed'
              ? reason
              : 'necessary_condition_unsatisfied',
          );
        }
        for (const id of ids) {
          const execution = await this.options.store.getExecution(id);
          const parentRun = execution ? (await this.nearestParentRun(execution)).run : null;
          if (
            execution?.kind !== 'job' ||
            execution.originStoreId !== run.originStoreId ||
            execution.sessionId !== run.sessionId ||
            parentRun?.id !== run.id ||
            execution.rootWorkCommandId !== run.rootWorkCommandId ||
            execution.rootWorkSeq !== run.rootWorkSeq
          )
            throw new AgentError('required_result_unverifiable');
          // A condition can wait for a terminal receipt's exact explicit
          // acceptance. Its registered immutable metadata is checked by Store.
        }
        try {
          await this.options.store.setRunResultWait({
            expectedStoreId: run.originStoreId,
            owner,
            runId: run.id,
            executionIds: ids,
          });
        } catch (error) {
          if (error instanceof AgentError && error.code === 'result_wait_changed') continue;
          throw error;
        }
        const events = await this.changeWaits.wait(
          cursor,
          controller.signal,
          Math.max(0, Math.min(30000, (run.deadlineAt ?? Number.MAX_SAFE_INTEGER) - Date.now())),
        );
        if ((await receivePendingInputs()).applied > 0) continue complete;
        for (const event of events) {
          if (
            seenInteractions.has(event.objectId) ||
            !['interaction.requested', 'interaction.projected'].includes(event.type)
          )
            continue;
          const interaction = await this.options.store.getInteraction({
            expectedStoreId: run.originStoreId,
            sessionId: run.sessionId,
            interactionId: event.objectId,
          });
          if (!interaction) continue;
          const children = await Promise.all(ids.map((id) => this.options.store.getExecution(id)));
          if (children.some((execution) => execution?.childSessionId === interaction.sessionId)) {
            seenInteractions.add(event.objectId);
            continue complete;
          }
        }
      }
    }
  } catch (error) {
    const errors: unknown[] = error instanceof AggregateError ? error.errors : [error];
    if (
      expiry ||
      errors.some(
        (cause) => cause instanceof AgentError && cause.code === 'child_deadline_exceeded',
      )
    )
      await expire();
    // A later independent failure to persist a sibling's result must remain visible even
    // when the first batch failure was an ordinary denial or unknown outcome.
    const failure =
      errors.find(
        (cause) =>
          cause instanceof AgentError &&
          !(error instanceof AggregateError && cause === error.cause),
      ) ?? errors.find((cause) => cause instanceof AgentError);
    if (controller.signal.reason instanceof PendingUserCancellation)
      await controller.signal.reason.persisted;
    if (
      this.closing &&
      ((controller.signal.reason as AgentError | undefined)?.code === 'desktop_parent_lost' ||
        controller.signal.reason instanceof DesktopWebApprovalPaused)
    )
      return; // The next Desktop boot reclaims the original Run after this owner drains.
    const finish = {
      expectedStoreId: command.originStoreId,
      owner,
      runId: run.id,
      status: controller.signal.aborted ? ('cancelled' as const) : ('failed' as const),
      reason:
        controller.signal.reason instanceof AgentError &&
        controller.signal.reason.code === 'cancel_requested'
          ? 'cancel_requested'
          : controller.signal.reason instanceof AgentError &&
              controller.signal.reason.code === 'child_deadline_exceeded'
            ? 'child_deadline_exceeded'
            : failure instanceof AgentError
              ? failure.code
              : error instanceof AggregateError
                ? 'tool_batch_failed'
                : 'execution_failed',
      requirements: [],
    };
    for (let retry = 0; ; retry++) {
      const [stoppedModelOutput] = await this.validatedStoppedModelProofs({
        expectedStoreId: command.originStoreId,
        sessionId: run.sessionId,
        subjectId: command.subjectId,
        runId: run.id,
      });
      try {
        const turnContext = await this.captureTurnContext(run, command);
        await this.options.store.finishRun({
          ...finish,
          stoppedModelOutput,
          deferTurnContext: this.options.deferTurnContext,
          ...(turnContext ? { turnContext } : {}),
        });
        this.schedulePendingTurnContexts();
        break;
      } catch (error) {
        if (
          retry ||
          !(error instanceof AgentError) ||
          error.code !== 'recovery_tool_history_changed'
        )
          throw error;
      }
    }
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    try {
      await thread.close();
    } catch {
      this.runLoopCleanupFailed = true;
    }
    await expiry?.catch(() => {});
    const extensions = binding.extensions ?? this.extensions;
    if (extensions.some((extension) => extension.lifecycle?.onRunEnd)) {
      // Observe the original durable outcome, including early compression returns.
      // Unconfirmed terminal writes must never invent a successful notification.
      try {
        const settled = await this.options.store.getRun(run.id);
        const event = settled ? runSettledEvent(settled) : null;
        if (event) {
          for (const extension of extensions) {
            const observer = extension.lifecycle?.onRunEnd;
            if (observer) this.lifecycleObservers.publish(observer, event);
          }
        }
      } catch {
        // Observation cannot replace the original execution failure.
      }
    }
    release();
    await releaseBinding().catch((error) => {
      if (resumed) this.runResumeCleanupFailed = true;
      return Promise.reject(error);
    });
  }
}
