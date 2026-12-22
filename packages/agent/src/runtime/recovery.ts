import { createHash } from 'node:crypto';
import type { ContextOverflowRecovery } from '../compression-window';
import { assertContextSource, type ContextSource, type SourceRequest } from '../context';
import { contextCounter, contextEncoding, estimateModelContext } from '../context-estimate';
import type { ScopedBindings } from '../execution';
import type { Permissions } from '../extensions';
import { canonicalJson, semanticDigest } from '../json';
import { recordToolOutcome, type ToolFailureStreak } from '../loop';
import { type ModelRetrySource, modelRetryLimit } from '../model-attempt';
import { bodyReference, jsonBody } from '../model-body';
import {
  contextRefreshCancellation,
  isOrdinaryContextRefreshRequest,
  matchesModelRequestIdentity,
} from '../model-request-identity';
import { type GrantOffer, parseGrantOffer, sameCapability } from '../permission-grants';
import { readSourceRequestJournal } from '../source-request-journal';
import type { AcceptCommandInput, Store } from '../storage/port';
import {
  AgentError,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
  type RunRecord,
} from '../storage/types';
import {
  type ModelOutputSnapshot,
  type RunBinding,
  type RunExecutionCheckpoint,
  rejectedContextOverflow,
} from './contracts';
import type { AgentRuntime } from './core';

export async function recoverDesktopWork(this: AgentRuntime, subjectId: string): Promise<void> {
  const { storeId: expectedStoreId } = await this.options.store.getMetadata();
  const stableId = (kind: string, ...identity: string[]) =>
    `desktop-startup-${kind}-${createHash('sha256')
      .update(canonicalJson([expectedStoreId, subjectId, ...identity]))
      .digest('hex')}`;
  type Target = Awaited<ReturnType<Store['listStartupRecoveryTargets']>>[number];
  const waiting = new Map<string, Target>();
  const recover = async (target: Target) => {
    const { sessionId, runId } = target;
    const identity = { expectedStoreId, subjectId, sessionId };
    let generation = target.ownerGeneration;
    // Retain this startup's exact Run while the previous Service drains. Never
    // adopt a replacement Run from a later input during the same startup.
    if (runId) {
      const run = await this.options.store.getRun(runId);
      if (!run || (!run.isActive && run.reason !== 'owner_lost')) return;
    }
    for (let attempt = 0; !this.closing; attempt++) {
      try {
        const [pending] = await this.options.store.listAcceptedCommands(
          sessionId,
          1,
          undefined,
          true,
        );
        if (!runId && !pending) return;
        const result = await this.reconcileSession({
          ...identity,
          expectedOwnerGeneration: generation,
          commandId: stableId('reconcile', sessionId, generation),
        });
        if (result.outcome === 'owner_held') {
          waiting.set(sessionId, { ...target, ownerGeneration: generation });
          return;
        }
        if (pending || !runId || this.closing) return;
        const resumeGeneration = result.report?.generation ?? generation;
        await this.resumeRun({
          ...identity,
          runId,
          expectedOwnerGeneration: resumeGeneration,
          commandId: stableId('resume', sessionId, runId, resumeGeneration),
        });
        return;
      } catch (error) {
        if (error instanceof AgentError && ['owner_busy', 'run_resume_busy'].includes(error.code)) {
          waiting.set(sessionId, { ...target, ownerGeneration: generation });
          return;
        }
        // Native activation can close the same abandoned frontier first.
        if (!(error instanceof AgentError) || error.code !== 'owner_changed' || attempt >= 2)
          throw error;
        const session = await this.options.store.getSession(sessionId);
        if (!session || session.ownerGeneration === generation) throw error;
        generation = session.ownerGeneration;
      }
    }
  };
  const recoverAndQueueArchives = async (target: Target) => {
    try {
      await recover(target);
    } finally {
      const { sessionId } = target;
      // A normal input takes over this pump if it arrives during startup observation.
      if (!this.closing && !waiting.has(sessionId) && !this.pendingSessions.has(sessionId)) {
        const [archive] = await this.options.store.listAcceptedCommands(
          sessionId,
          1,
          undefined,
          'output-collections',
        );
        if (archive && !this.closing && !this.pendingSessions.has(sessionId)) {
          this.pendingSessions.set(sessionId, 'output-collections');
          this.schedule(sessionId);
          this.watchControls();
          await this.tasks.get(sessionId);
        }
      }
    }
  };
  let afterId = '';
  while (!this.closing) {
    const targets = await this.options.store.listStartupRecoveryTargets({
      expectedStoreId,
      subjectId,
      afterId,
      limit: 8,
    });
    if (!targets.length) break;
    await Promise.allSettled(targets.map(recoverAndQueueArchives));
    afterId = targets.at(-1)!.sessionId;
  }
  while (!this.closing && waiting.size) {
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
    if (this.closing) break;
    const targets = [...waiting.values()];
    waiting.clear();
    for (let offset = 0; offset < targets.length && !this.closing; offset += 8)
      await Promise.allSettled(targets.slice(offset, offset + 8).map(recoverAndQueueArchives));
  }
}

export async function reconcileSession(
  this: AgentRuntime,
  input: Parameters<Store['reconcileSession']>[0],
) {
  const result = await this.options.store.reconcileSession(input);
  if (result.outcome === 'owner_held' || this.closing) return result;
  const [pending] = await this.options.store.listAcceptedCommands(
    input.sessionId,
    1,
    undefined,
    true,
  );
  if (pending?.originStoreId === input.expectedStoreId && pending.subjectId === input.subjectId) {
    try {
      await this.submitCommand({
        expectedStoreId: pending.originStoreId,
        sessionId: pending.sessionId,
        subjectId: pending.subjectId,
        commandId: pending.id,
        request: pending.request as AcceptCommandInput['request'],
      });
    } catch (error) {
      // History remains readable if the original input cannot yet acquire a safe boundary.
      this.stopDispatchPolling(input.sessionId, error);
    }
  }
  return result;
}

export async function recoverSession(
  this: AgentRuntime,
  input: Parameters<Store['recoverSession']>[0],
) {
  // The public caller cannot supply the private full-output observations.
  const original = {
    expectedStoreId: input.expectedStoreId,
    commandId: input.commandId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    expectedOwnerGeneration: input.expectedOwnerGeneration,
    decision: input.decision,
  };
  if (await this.options.store.getCommand(original.commandId))
    return this.options.store.recoverSession(original);
  const toolHistoryProofs = await this.validatedRecoveryToolProofs(original);
  const stoppedModelProofs = await this.validatedStoppedModelProofs(original);
  if (this.closing) throw new AgentError('runtime_draining');
  return this.options.store.recoverSession({
    ...original,
    toolHistoryProofs,
    stoppedModelProofs,
  });
}

export async function validatedRecoveryToolProofs(
  this: AgentRuntime,
  input: Parameters<Store['readRecoveryToolHistory']>[0],
) {
  const histories = await this.options.store.readRecoveryToolHistory(input);
  const outputs = new Map<string, ModelOutputSnapshot>();
  for (const history of histories) {
    let snapshot = outputs.get(history.modelExecutionId);
    if (!snapshot) {
      snapshot = await this.readModelOutput({
        expectedStoreId: input.expectedStoreId,
        sessionId: history.sessionId,
        subjectId: input.subjectId,
        executionId: history.modelExecutionId,
      });
      outputs.set(history.modelExecutionId, snapshot);
    }
    const calls = snapshot.output.toolCalls.filter((call) => call.id === history.callId);
    if (
      !snapshot.output.complete ||
      snapshot.runId !== history.runId ||
      calls.length !== 1 ||
      calls[0]!.name !== history.definitionId ||
      (await semanticDigest(JSON.parse(calls[0]!.arguments) as Json)) !== history.inputDigest
    )
      throw new AgentError('recovery_tool_history_unverifiable');
  }
  return histories.map(({ executionId, bindingDigest }) => ({ executionId, bindingDigest }));
}

export async function validatedStoppedModelProofs(
  this: AgentRuntime,
  input: Parameters<Store['readStoppedModelHistory']>[0],
) {
  const histories = await this.options.store.readStoppedModelHistory(input);
  return Promise.all(
    histories.map(async (history) => {
      const snapshot = await this.readModelOutput({
        expectedStoreId: input.expectedStoreId,
        sessionId: history.sessionId,
        subjectId: input.subjectId,
        executionId: history.executionId,
      });
      if (!snapshot.output.complete || snapshot.runId !== history.runId)
        throw new AgentError('recovery_tool_history_unverifiable');
      return {
        ...history,
        calls: snapshot.output.toolCalls.map(({ id, name }) => ({ id, name })),
      };
    }),
  );
}

export async function readResumeModelSource(
  this: AgentRuntime,
  execution: ExecutionRecord,
  subjectId: string,
  signal: AbortSignal,
): Promise<Record<string, Json>> {
  const sourceBody = bodyReference((execution.decisionSource as Record<string, Json>).sourceBody);
  if (
    sourceBody &&
    (sourceBody.reference.storeId !== execution.originStoreId ||
      sourceBody.reference.sessionId !== execution.sessionId ||
      sourceBody.reference.subjectId !== subjectId ||
      sourceBody.reference.scope.kind !== 'session' ||
      sourceBody.reference.scope.id !== execution.sessionId)
  )
    throw new AgentError('model_source_invalid');
  const source = sourceBody
    ? jsonBody(await this.readBody(sourceBody.reference, signal, execution.originStoreId))
    : structuredClone(execution.decisionSource);
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    !matchesModelRequestIdentity(source, execution.id)
  )
    throw new AgentError('resume_checkpoint_unavailable');
  return source;
}

export async function recoveryParentBindings(
  this: AgentRuntime,
  runId: string,
  execution: ExecutionRecord,
  binding: RunBinding,
  subjectId: string,
  signal: AbortSignal,
  originalRun?: RunRecord,
  leaseKey = runId,
): Promise<ScopedBindings> {
  const bindings = this.scopedRunBinding(leaseKey, binding);
  if (!binding.readStepCapabilities) return bindings;
  const run = originalRun ?? (await this.options.store.getRun(runId));
  const session = run && (await this.options.store.getSession(run.sessionId));
  const command = run && (await this.options.store.getCommand(run.originCommandId));
  const modelId = (execution.decisionSource as Record<string, Json>).modelExecutionId;
  const model = typeof modelId === 'string' ? await this.options.store.getExecution(modelId) : null;
  if (
    !run ||
    !session ||
    !command ||
    model?.kind !== 'model' ||
    model.runId !== runId ||
    model.sessionId !== run.sessionId
  )
    throw new AgentError('child_parent_binding_unavailable');
  const source = await this.readResumeModelSource(model, subjectId, signal);
  const original = await this.readOriginalModelInput({
    expectedStoreId: run.originStoreId,
    sessionId: run.sessionId,
    subjectId,
    executionId: model.id,
    signal,
  });
  const current = await this.readRunCapabilities(
    command,
    run,
    session,
    binding,
    signal,
    source.capabilitySnapshot ?? null,
  );
  if (!current) throw new AgentError('child_parent_binding_unavailable');
  const tools = [...current.selected.definitions.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((tool) => ({
      id: tool.id,
      definitionVersion: tool.version,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
  if (
    canonicalJson(current.snapshot) !== canonicalJson(source.capabilitySnapshot ?? null) ||
    (source.toolBehaviorBindings !== undefined &&
      canonicalJson(
        current.selected.toolBehaviors.map((behavior) =>
          this.reviewBinding(behavior),
        ) as unknown as Json,
      ) !== canonicalJson(source.toolBehaviorBindings)) ||
    canonicalJson(tools as unknown as Json) !==
      canonicalJson(original.request.tools as unknown as Json)
  )
    throw new AgentError('capability_refresh_required');
  return {
    ...bindings,
    extensions: current.selected.extensions,
    tools: current.selected.definitions,
    jobs: current.selected.jobs,
    sources: current.sources,
    permissions: current.permissions,
    conditions: current.conditions,
    toolBehaviors: current.selected.toolBehaviors,
    executionRoot: current.executionRoot,
    capabilitySnapshot: current.snapshot,
  };
}

export async function prepareRunCheckpoint(
  this: AgentRuntime,
  state: import('../storage/types').RunResumeState,
  subjectId: string,
  signal: AbortSignal,
): Promise<RunExecutionCheckpoint> {
  const checkpoint = state.checkpoint;
  // The verified resume state may describe an owner-loss frontier whose public
  // ledger has already been settled. Preparation must use that exact original
  // frontier until commit atomically adopts it; ordinary readers keep seeing
  // the durable interrupted/cancelled facts throughout preparation.
  const originalExecutions = new Map(
    state.executions.map((execution) => [execution.id, execution]),
  );
  const executionForResume = (id: string) =>
    originalExecutions.get(id) ?? this.options.store.getExecution(id);

  if (!['run.start', 'input.follow_up', 'child.start'].includes(state.originalCommand.kind))
    throw new AgentError('resume_checkpoint_unavailable');
  if (!checkpoint || checkpoint.initializationState === 'started')
    throw new AgentError('run_initialization_incomplete');
  const models = state.executions.filter(
    (execution) => execution.kind === 'model' && execution.runId === state.run.id,
  );
  const last = models.at(-1);
  const result: RunExecutionCheckpoint = {
    plannedTools: new Map(),
    sourceRequests: [],
    initializationState: checkpoint.initializationState,
  };
  if (!last) return result;
  const scope = {
    expectedStoreId: state.run.originStoreId,
    sessionId: state.run.sessionId,
    subjectId,
  };
  const source = await this.readResumeModelSource(last, subjectId, signal);
  const cancellation =
    last.status === 'cancelled' ? (last.result as Record<string, Json> | null)?.content : undefined;
  // The Store has already verified the source and audited either cancellation proof.
  if (
    state.session.parentSessionId === null &&
    last.modelDispatched === false &&
    (last.status === 'planned' ||
      cancellation === contextRefreshCancellation ||
      cancellation === 'superseded_by_user_input') &&
    isOrdinaryContextRefreshRequest(source, last.id)
  )
    result.allowProjectSkillContentChange = true;
  if (
    state.session.parentSessionId === null &&
    last.modelDispatched &&
    Array.isArray(source.sources)
  ) {
    const skills = (source.sources as unknown as ContextSource[]).filter(
      (entry) =>
        entry?.scope === 'run-knowledge' &&
        (entry.kind === 'skill' || entry.kind === 'skill_catalogue'),
    );
    for (const skill of skills) assertContextSource(skill);
    // An empty sealed set proves that no Skill body or directory was disclosed.
    result.sealedSkillSources = skills;
  }
  // Before removal, an ordinary Run could pause at an in-band input
  // interpreter without a processing Run configuration. Retire that exact
  // verified checkpoint before a fresh-model retry discards its source.
  // Earlier interpretation rows remain audit history, not a recovery barrier.
  if (source.humanInputInterpretation !== undefined)
    throw new AgentError('input_processing_removed');
  const windowRecovery = (await import('../execution/image-window-recovery')).imageWindowRecovery(
    last,
    source,
  );
  const freshModel =
    windowRecovery.rebuild ||
    Boolean(source.compressionId) ||
    // Store recovery proves that a cancelled Model was never dispatched and
    // was superseded by this Run's proven applied steer. Rebuild its history.
    ['failed', 'dispatching', 'running', 'cancelled'].includes(last.status);
  const request = freshModel
    ? undefined
    : (await this.readOriginalModelInput({ ...scope, executionId: last.id, signal })).request;
  if (!freshModel) {
    result.modelSource = source;
    result.modelRequest = request;
  }
  const requests = new Map<string, SourceRequest>();
  const streak: ToolFailureStreak = { signature: null, count: 0 };
  const continuation = source.continuation as Record<string, Json> | undefined;
  const currentContinuation = continuation?.version === 2 || continuation?.version === 3;
  if (continuation) {
    const saved = continuation.toolFailureStreak as Record<string, Json> | null;
    if (
      (continuation.version !== 1 && continuation.version !== 2 && continuation.version !== 3) ||
      continuation.runId !== state.run.id ||
      continuation.contextSelectionId !== state.run.contextSelectionId ||
      (continuation.sourceHistoryUpperSeq !== undefined &&
        (typeof continuation.sourceHistoryUpperSeq !== 'string' ||
          !/^(?:0|[1-9][0-9]{0,18})$/.test(continuation.sourceHistoryUpperSeq))) ||
      (continuation.version === 3
        ? continuation.sourceRequestJournal === undefined
        : !Array.isArray(continuation.sourceRequests)) ||
      !saved ||
      !Number.isSafeInteger(saved.count) ||
      Number(saved.count) < 0 ||
      (saved.count === 0 ? saved.signature !== null : typeof saved.signature !== 'string')
    )
      throw new AgentError('run_continuation_invalid');
    result.sourceHistoryUpperSeq = continuation.sourceHistoryUpperSeq as string | undefined;
    if (currentContinuation) {
      streak.count = Number(saved.count);
      streak.signature = saved.signature as string | null;
    }
    if (continuation.completionGuidance !== undefined) {
      const guidance = continuation.completionGuidance as Record<string, Json>;
      const validEntry = (
        value: Json,
      ): value is Record<string, Json> & { extensionId: string; key: string } =>
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        typeof value.extensionId === 'string' &&
        value.extensionId.length > 0 &&
        typeof value.key === 'string' &&
        value.key.length > 0 &&
        value.key.length <= 512;
      if (
        !guidance ||
        typeof guidance !== 'object' ||
        Array.isArray(guidance) ||
        Object.keys(guidance).some((key) => !['delivered', 'pending'].includes(key)) ||
        !Array.isArray(guidance.delivered) ||
        !guidance.delivered.every(
          (entry) => validEntry(entry) && Object.keys(entry).length === 2,
        ) ||
        new Set(guidance.delivered.map((entry) => (entry as { extensionId: string }).extensionId))
          .size !== guidance.delivered.length ||
        (guidance.pending !== null &&
          (!validEntry(guidance.pending!) ||
            Object.keys(guidance.pending!).length !== 3 ||
            typeof guidance.pending.sourceDigest !== 'string' ||
            !/^[a-f0-9]{64}$/.test(guidance.pending.sourceDigest)))
      )
        throw new AgentError('run_continuation_invalid');
      const delivered = guidance.delivered as { extensionId: string; key: string }[];
      const pending = guidance.pending as {
        extensionId: string;
        key: string;
        sourceDigest: string;
      } | null;
      if (pending) {
        const sources = Array.isArray(source.sources) ? source.sources : [];
        const matches = sources.filter(
          (value) =>
            value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            value.id === `${pending.extensionId}:completion:${state.run.id}`,
        );
        if (matches.length !== 1) throw new AgentError('run_continuation_invalid');
        const original = matches[0] as unknown as ContextSource;
        assertContextSource(original);
        let diagnostic: Record<string, Json>;
        try {
          diagnostic = JSON.parse(original.content);
        } catch {
          throw new AgentError('run_continuation_invalid');
        }
        if (
          original.kind !== 'completion' ||
          original.role !== 'user' ||
          original.scope !== state.run.sessionId ||
          original.digest !== pending.sourceDigest ||
          (await semanticDigest(original.content)) !== pending.sourceDigest ||
          !diagnostic ||
          typeof diagnostic !== 'object' ||
          Array.isArray(diagnostic) ||
          Object.keys(diagnostic).length !== 3 ||
          diagnostic.kind !== 'completion_diagnostic' ||
          diagnostic.key !== pending.key ||
          typeof diagnostic.content !== 'string' ||
          Buffer.byteLength(diagnostic.content) > 32 * 1024
        )
          throw new AgentError('run_continuation_invalid');
        result.continuationSource = structuredClone(original);
        // Preparation alone is not consumption. A succeeded business Model
        // proves dispatch and complete output; the normal resume checks below
        // still verify its original input/output before this checkpoint is used.
        if (last.status === 'succeeded' && !source.compressionId && !windowRecovery.observation) {
          const prior = delivered.find((entry) => entry.extensionId === pending.extensionId);
          if (prior) prior.key = pending.key;
          else delivered.push({ extensionId: pending.extensionId, key: pending.key });
        }
      }
      result.completionGuidance = { delivered, pending };
    }
    const savedRequests =
      continuation.version === 3
        ? await readSourceRequestJournal(
            continuation.sourceRequestJournal!,
            {
              storeId: state.run.originStoreId,
              sessionId: state.run.sessionId,
              subjectId,
              workspaceId: state.session.workspaceId,
              runId: state.run.id,
            },
            async (reference) =>
              jsonBody(await this.readBody(reference, signal, state.run.originStoreId)),
            signal,
          )
        : (continuation.sourceRequests as Json[]);
    if (continuation.version === 3)
      result.sourceRequestJournal =
        continuation.sourceRequestJournal === null
          ? null
          : bodyReference(continuation.sourceRequestJournal)!;
    for (const value of savedRequests) {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        value.sessionId !== state.run.sessionId ||
        value.workspaceId !== state.session.workspaceId ||
        typeof value.definitionId !== 'string' ||
        value.input === undefined
      )
        throw new AgentError('run_continuation_invalid');
      const request = value as unknown as SourceRequest;
      requests.set(`${request.definitionId}:${await semanticDigest(request.input)}`, request);
    }
  }
  let afterRowid = '0';
  // v1 summaries used the old failure classification. Rebuild from trusted
  // dispatch facts rather than either importing that count or clearing it.
  for (; !currentContinuation; ) {
    signal.throwIfAborted();
    const page = await this.options.store.readRunResumeExecutionPage({
      ...scope,
      runId: state.run.id,
      modelExecutionId: last.id,
      kind: 'prior_models',
      afterRowid,
    });
    for (const item of page.items) {
      if (BigInt(item.cursor) <= BigInt(afterRowid))
        throw new AgentError('resume_checkpoint_unavailable');
      afterRowid = item.cursor;
      const priorExecution = await executionForResume(item.executionId);
      if (
        (priorExecution?.decisionSource as Record<string, Json> | null)?.compressionId ||
        (
          (priorExecution?.decisionSource as Record<string, Json> | null)?.imageWindow as
            | Record<string, Json>
            | undefined
        )?.kind === 'observation' ||
        (priorExecution?.status === 'failed' &&
          (priorExecution.result as Record<string, Json> | null)?.incomplete === true)
      )
        continue;
      const prior = await this.readModelOutput({
        ...scope,
        executionId: item.executionId,
        signal,
      });
      if (!prior.output.complete || prior.runId !== state.run.id)
        throw new AgentError('resume_checkpoint_unavailable');
      if (
        (priorExecution?.result as Record<string, Json> | null)?.finishReason === 'length' &&
        (prior.output.toolCalls.length || !prior.output.content.trim())
      )
        throw new AgentError('resume_checkpoint_unavailable');
      const priorTools = new Map<string, ExecutionRecord>();
      if (prior.output.toolCalls.length) {
        let cursor = '0';
        for (;;) {
          const tools = await this.options.store.readRunResumeExecutionPage({
            ...scope,
            runId: state.run.id,
            modelExecutionId: item.executionId,
            kind: 'model_tools',
            afterRowid: cursor,
          });
          for (const tool of tools.items) {
            const execution = await executionForResume(tool.executionId);
            if (execution?.kind !== 'tool' || execution.runId !== state.run.id)
              throw new AgentError('resume_checkpoint_unavailable');
            priorTools.set(execution.callId, execution);
            cursor = tool.cursor;
          }
          if (tools.nextCursor === null) break;
          if (!tools.items.length || tools.nextCursor !== cursor)
            throw new AgentError('resume_checkpoint_unavailable');
        }
      }
      for (const call of prior.output.toolCalls) {
        const tool = priorTools.get(call.id);
        if (!tool || !['succeeded', 'failed', 'cancelled'].includes(tool.status))
          throw new AgentError('resume_checkpoint_unavailable');
        let input: Json = null;
        try {
          input = JSON.parse(call.arguments) as Json;
        } catch {
          /* Original invalid call remains a known result. */
        }
        const decision = tool.decisionSource as Record<string, Json>;
        if (
          tool.definitionId !== call.name ||
          decision.modelExecutionId !== item.executionId ||
          canonicalJson(tool.input) !== canonicalJson(input) ||
          !tool.result ||
          typeof tool.result !== 'object' ||
          Array.isArray(tool.result)
        )
          throw new AgentError('resume_checkpoint_unavailable');
        recordToolOutcome(
          streak,
          call,
          tool.result as unknown as import('../extensions').ToolResult,
          tool.authorization?.dispatched,
        );
        requests.set(`${call.name}:${await semanticDigest(input)}`, {
          sessionId: state.run.sessionId,
          workspaceId: state.session.workspaceId,
          definitionId: call.name,
          input,
        });
      }
    }
    if (page.nextCursor === null) break;
    if (!page.items.length || page.nextCursor !== afterRowid)
      throw new AgentError('resume_checkpoint_unavailable');
  }
  result.sourceRequests = [...requests.values()];
  result.toolFailureStreak = streak;
  let publishedCompression = false;
  if (source.compressionId) {
    if (last.status === 'succeeded') {
      const selected = await this.options.store.getModelContext({
        ...scope,
        messageLimit: 1,
        sourceLimit: 1,
      });
      publishedCompression = selected.compression?.id === source.compressionId;
    }
    if (!publishedCompression)
      result.interruptedCompression =
        last.status === 'planned' ? { unsentSummaryExecutionId: last.id } : {};
  }
  const savedOverflow = source.overflowRecovery as unknown as ContextOverflowRecovery | undefined;
  if (savedOverflow !== undefined && (source.compressionId || last.status !== 'succeeded')) {
    if (
      !savedOverflow ||
      typeof savedOverflow.executionId !== 'string' ||
      !Number.isSafeInteger(savedOverflow.inputTokens) ||
      savedOverflow.inputTokens < 1
    )
      throw new AgentError('run_continuation_invalid');
    const rejected = await executionForResume(savedOverflow.executionId);
    if (
      !rejectedContextOverflow(rejected) ||
      rejected.id === last.id ||
      rejected.runId !== state.run.id ||
      rejected.sessionId !== state.session.id ||
      rejected.originStoreId !== state.run.originStoreId
    )
      throw new AgentError('run_continuation_invalid');
    result.overflow = {
      recovery: savedOverflow,
      stage:
        (last.status === 'planned' && !source.compressionId) || publishedCompression
          ? 'dispatch'
          : 'finished',
    };
  } else if (!source.compressionId && !source.imageWindow && rejectedContextOverflow(last)) {
    const rejected = await this.readOriginalModelInput({
      ...scope,
      executionId: last.id,
      signal,
    });
    result.overflow = {
      stage: 'compress',
      recovery: {
        executionId: last.id,
        inputTokens: estimateModelContext(
          rejected.request,
          undefined,
          undefined,
          contextCounter(contextEncoding(state.run.configuration, rejected.request.modelId)),
        ).estimate.totalInputTokens,
      },
    };
  }
  const previousRetry = source.retry as unknown as ModelRetrySource | undefined;
  if (
    previousRetry &&
    (typeof previousRetry !== 'object' ||
      Array.isArray(previousRetry) ||
      !Number.isSafeInteger(previousRetry.attempt) ||
      previousRetry.attempt < 2 ||
      typeof previousRetry.previousExecutionId !== 'string' ||
      !previousRetry.previousExecutionId ||
      (previousRetry.maxAttempts !== null &&
        (!Number.isSafeInteger(previousRetry.maxAttempts) ||
          previousRetry.maxAttempts < previousRetry.attempt)))
  )
    throw new AgentError('run_continuation_invalid');
  if (freshModel) {
    if (cancellation === contextRefreshCancellation) result.contextRefreshOf = last.id;
    if (
      !result.overflow &&
      !source.compressionId &&
      !source.imageWindow &&
      last.status !== 'cancelled'
    ) {
      const detail = (last.result as { modelFailure?: { detail?: unknown } } | null)?.modelFailure
        ?.detail;
      const maxAttempts = modelRetryLimit(detail);
      const attempt = (previousRetry?.attempt ?? 1) + 1;
      if (maxAttempts !== null && attempt > maxAttempts)
        throw new AgentError('model_reconnect_exhausted');
      result.modelRetry = {
        previousExecutionId: last.id,
        attempt,
        maxAttempts,
        reason: 'stream_incomplete',
      };
    }
    return result;
  }
  if (last.status === 'planned') {
    result.plannedModel = last;
    if (!source.imageWindow) result.modelRetry = previousRetry;
    result.loop = { kind: 'model', request: request!, stepId: last.stepId };
    return result;
  }
  if (last.status !== 'succeeded') throw new AgentError('resume_checkpoint_unavailable');
  const output = (await this.readModelOutput({ ...scope, executionId: last.id, signal })).output;
  if (!output.complete) throw new AgentError('resume_checkpoint_unavailable');
  if (
    (last.result as Record<string, Json> | null)?.finishReason === 'length' &&
    (output.toolCalls.length || !output.content.trim())
  )
    throw new AgentError('resume_checkpoint_unavailable');
  const candidates = new Map<string, ExecutionRecord[]>();
  afterRowid = '0';
  for (;;) {
    signal.throwIfAborted();
    const page = await this.options.store.readRunResumeExecutionPage({
      ...scope,
      runId: state.run.id,
      modelExecutionId: last.id,
      kind: 'model_tools',
      afterRowid,
    });
    for (const item of page.items) {
      if (BigInt(item.cursor) <= BigInt(afterRowid))
        throw new AgentError('resume_checkpoint_unavailable');
      afterRowid = item.cursor;
      const execution = await executionForResume(item.executionId);
      if (
        !execution ||
        execution.originStoreId !== state.run.originStoreId ||
        execution.sessionId !== state.run.sessionId ||
        execution.runId !== state.run.id ||
        execution.kind !== 'tool' ||
        execution.stepId !== last.stepId
      )
        throw new AgentError('resume_checkpoint_unavailable');
      const existing = candidates.get(execution.callId) ?? [];
      existing.push(execution);
      candidates.set(execution.callId, existing);
    }
    if (page.nextCursor === null) break;
    if (!page.items.length || page.nextCursor !== afterRowid)
      throw new AgentError('resume_checkpoint_unavailable');
  }
  const tools = new Map<string, ExecutionRecord>();
  const settled: {
    callId: string;
    result: import('../extensions').ToolResult;
    dispatched?: boolean;
  }[] = [];
  const callIds = new Set<string>();
  for (const call of output.toolCalls) {
    if (callIds.has(call.id)) throw new AgentError('resume_checkpoint_unavailable');
    callIds.add(call.id);
    const matching = candidates.get(call.id) ?? [];
    if (matching.length > 1) throw new AgentError('resume_checkpoint_unavailable');
    const existing = matching[0];
    if (!existing) continue;
    const decision = existing.decisionSource as Record<string, Json>;
    let originalInput: Json = null;
    try {
      originalInput = JSON.parse(call.arguments) as Json;
    } catch {
      /* Invalid original calls record null input. */
    }
    if (existing.definitionId !== call.name || decision.modelExecutionId !== last.id)
      throw new AgentError('resume_checkpoint_unavailable');
    if (canonicalJson(originalInput) !== canonicalJson(existing.input))
      throw new AgentError('resume_checkpoint_unavailable');
    if (
      existing.status === 'planned' ||
      (['dispatching', 'running'].includes(existing.status) &&
        (existing.decisionSource as Record<string, Json>).toolRecoveryVersion)
    ) {
      tools.set(call.id, existing);
    } else if (['succeeded', 'failed', 'cancelled'].includes(existing.status))
      settled.push({
        callId: call.id,
        result: existing.result as unknown as import('../extensions').ToolResult,
        dispatched: existing.authorization?.dispatched,
      });
    else throw new AgentError('resume_checkpoint_unavailable');
  }
  result.plannedTools = tools;
  result.loop = {
    kind: 'response',
    response: {
      content: output.content,
      reasoning: output.reasoning,
      toolCalls: output.toolCalls,
      usage: {},
      executionId: last.id,
      stepId: last.stepId,
      finishReason: (last.result as Record<string, Json> | null)?.finishReason as
        | string
        | undefined,
    },
    settledCalls: settled,
  };
  return result;
}

// Cancellation may win after commitRunResume but before the loop can rejoin
// the original calls. Only the validated checkpoint owns these interrupted
// adapters. Leave never-dispatched calls to the normal stopped-batch transaction.
export async function settleCancelledHandoff(
  store: Store,
  owner: OwnerRef,
  run: RunRecord,
  checkpoint: RunExecutionCheckpoint,
) {
  for (const tool of checkpoint.plannedTools.values()) {
    if (tool.status !== 'dispatching' && tool.status !== 'running') continue;
    const content =
      'The run was cancelled during recovery. The original tool outcome is unknown. Verify its effects before repeating the operation.';
    await store.finishExecution({
      expectedStoreId: run.originStoreId,
      owner,
      executionId: tool.id,
      status: 'outcome_unknown',
      result: {
        outcome: 'outcome_unknown',
        content,
        details: { code: 'recovery_outcome_unknown' },
      },
      message: { role: 'tool', content, toolCallId: tool.callId, sourceIds: [tool.id] },
    });
  }
}

export function webApprovalFrontier(
  this: AgentRuntime,
  state: import('../storage/types').RunResumeState,
  prepared: RunExecutionCheckpoint,
) {
  const response = prepared.loop?.kind === 'response' ? prepared.loop : undefined;
  if (
    !response ||
    !prepared.modelRequest ||
    !prepared.modelSource ||
    state.session.parentSessionId !== null ||
    state.children?.length
  )
    return undefined;
  const queued = response.response.toolCalls.filter(
    (call) => !response.settledCalls.some(({ callId }) => callId === call.id),
  );
  const approvals = new Map<string, import('../storage/types').InteractionRecord>();
  const unavailableCalls = new Map<string, string>();
  const bindings = prepared.modelSource.toolBindings;
  if (!Array.isArray(bindings)) return undefined;
  for (const call of queued) {
    const tool = prepared.plannedTools.get(call.id);
    // The narrow binding has no way to supervise a previously dispatched sibling.
    if (tool && (tool.status !== 'planned' || tool.authorization?.dispatched)) return undefined;
    const extensionId =
      call.name === 'web_fetch'
        ? 'builtin.web'
        : call.name === 'web.search'
          ? 'builtin.web-search'
          : undefined;
    if (
      !extensionId ||
      tool?.definitionVersion !== '1' ||
      !tool.interactionBinding ||
      !bindings.some(
        (entry) =>
          canonicalJson(entry) ===
          canonicalJson({
            id: call.name,
            version: '1',
            extensionId,
          }),
      )
    ) {
      unavailableCalls.set(
        call.id,
        tool?.definitionVersion ??
          prepared.modelRequest.tools.find(({ id }) => id === call.name)?.definitionVersion ??
          'unavailable',
      );
      continue;
    }
    const approval = state.interactions?.find(
      ({ id }) => id === tool.interactionBinding?.interactionId,
    );
    if (
      approval?.kind !== 'approval' ||
      approval.executionId !== tool.id ||
      approval.attempt !== tool.attempt ||
      approval.definitionId !== tool.definitionId ||
      approval.definitionVersion !== tool.definitionVersion ||
      !['pending', 'answered'].includes(approval.state)
    )
      return undefined;
    approvals.set(tool.id, approval);
  }
  return approvals.size ? { approvals, unavailableCalls } : undefined;
}

export function webRecoveryPermissions(
  this: AgentRuntime,
  state: import('../storage/types').RunResumeState,
  permissions: Permissions,
  approvals: ReadonlyMap<string, import('../storage/types').InteractionRecord>,
): Permissions {
  return {
    ...permissions,
    authorize: async (request) => {
      const decision = await permissions.authorize(request);
      const approval = approvals.get(request.executionId);
      if (!approval) return decision;
      if (
        request.kind !== 'tool' ||
        request.sessionId !== state.session.id ||
        request.runId !== state.run.id ||
        request.definitionId !== approval.definitionId ||
        request.definitionVersion !== approval.definitionVersion ||
        (await semanticDigest(request.input)) !== approval.inputDigest
      )
        throw new AgentError('interaction_binding_changed');
      const saved = approval.request as {
        policy?: Json;
        options?: Json;
        approvalControlReads?: import('../storage/port').PermissionControlRead[];
      };
      const reads = saved?.approvalControlReads;
      const root = reads?.find(({ kind }) => kind === 'session.execution_root');
      const rootMatches =
        root?.scope === `session:${state.session.id}` &&
        root.revision ===
          (await this.options.store.getSessionExecutionRoot({ sessionId: state.session.id })).epoch;
      if (
        !reads ||
        !rootMatches ||
        !decision.approval ||
        canonicalJson(decision.approval.request) !== canonicalJson(saved.policy ?? null) ||
        canonicalJson(reads as unknown as Json) !==
          canonicalJson((decision.controlReads ?? []) as unknown as Json)
      )
        throw new AgentError('interaction_binding_changed');
      // The current checks still authorize the same request. Retain the
      // original approval revision and rebind only still-offered single-tool scopes.
      const originalOffers = Array.isArray(saved.options)
        ? saved.options.flatMap((value) =>
            value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'scope'
              ? [parseGrantOffer(value)]
              : [],
          )
        : [];
      const scopeWithPolicy = (offer: GrantOffer) =>
        canonicalJson({
          ...offer,
          policyBindings: offer.policyBindings.map(
            ({ reuseRevision: _revision, ...binding }) => binding,
          ),
        } as unknown as Json);
      const rebound = new Map<string, GrantOffer>();
      for (const offer of decision.grantOffers ?? []) {
        if (offer.bindings.length !== 1 || !sameCapability(offer.bindings[0]!, request)) continue;
        const current = scopeWithPolicy(offer);
        const previous = originalOffers.find(
          (savedOffer) => scopeWithPolicy(savedOffer) === current,
        );
        if (previous) rebound.set(offer.scopeDigest, previous);
      }
      return {
        ...decision,
        revision: approval.policyRevision,
        controlReads: reads,
        ...(rebound.size
          ? {
              grantOffers: decision.grantOffers?.map(
                (offer) => rebound.get(offer.scopeDigest) ?? offer,
              ),
              approval: {
                ...decision.approval,
                options: decision.approval.options?.map((option) => {
                  const offer = option.kind === 'scope' && rebound.get(option.scopeDigest);
                  return offer ? { ...option, policyBindings: offer.policyBindings } : option;
                }),
              },
            }
          : {}),
      };
    },
  };
}
