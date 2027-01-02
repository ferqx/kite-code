import { dirname, isAbsolute } from 'node:path';
import { frozenModelInputLimit } from '../../context-estimate';
import type {
  ActionContext,
  AuthorizationRequest,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../extensions';
import { type FileEditBatchPlan, fileEditBatchPlans } from '../../file-edit-batch-plan';
import { canonicalJson, semanticDigest } from '../../json';
import { modelToolArgumentError } from '../../model-tools';
import { grantDigest } from '../../permission-grants';
import { searchArgumentError } from '../../runtime/tool-discovery';
import { type FileEditBatchSeal, fileEditBatchSeal } from '../../storage/file-edit-batch';
import { exactToolCancellation } from '../../storage/tool-cancellation';
import { AgentError, type ExecutionRecord, type Json, type ToolCall } from '../../storage/types';
import {
  isObservationOnlyExecutor,
  mcpLabel,
  type PreparedToolExecution,
  toolInputValidator,
} from '../../tool-behavior';
import { toolImages } from '../../tool-images';
import { AuthorizationCheckUnavailableError } from '../authorization-check-feedback';
import {
  FileEditBatchRequiresIndependentReview,
  InstructionRefresh,
} from '../authorization-refresh';
import {
  AuthorizationCheckRejectedError,
  InteractionGate,
  isPublicAuthorizationDeniedError,
} from '../interactions';
import { createProgressWriter } from '../progress';
import {
  fileAdmission,
  independentRead,
  ToolDispatchCancelledError,
} from '../tool-dispatch-admission';
import {
  authorizationDeniedContent,
  DesktopWebApprovalPaused,
  type ExecutionScope,
  identity,
  PendingUserCancellation,
  type ResultArtifactValidation,
  type ToolExecutionResult,
  type ToolScope,
  toolResultSnapshot,
} from './contracts';
import type { UnifiedExecution } from './core';
import { captureCheckoutIdentity, captureWorktreeObservation } from './worktree-observation';

export async function tool(
  this: UnifiedExecution,
  scope: ToolScope,
  definition: ToolDefinition | undefined,
  call: ToolCall,
  stepId: string,
  sourceExecutionId: string,
  decisionSource?: Json,
  planned?: ExecutionRecord,
): Promise<ToolResult> {
  return (
    await this.toolExecution(
      scope,
      definition,
      call,
      stepId,
      sourceExecutionId,
      decisionSource,
      planned,
    )
  ).result;
}

export async function fileEditBatchExecution(
  this: UnifiedExecution,
  scope: ExecutionScope,
  definition: ToolDefinition | undefined,
  calls: readonly ToolCall[],
  stepId: string,
  modelExecutionId: string,
  onSplit: (executions: ReadonlyMap<string, ExecutionRecord>) => void,
): Promise<ReadonlyMap<string, ToolExecutionResult> | null> {
  if (
    !definition ||
    definition.id !== 'files.edit' ||
    definition.version !== '2' ||
    !scope.bindings?.extensions.some(
      (extension) =>
        extension.id === 'builtin.files' &&
        extension.version === '1' &&
        extension.tools?.some(
          (tool) => tool.id === definition.id && tool.version === definition.version,
        ),
    ) ||
    !this.options.toolContext
  )
    return null;
  const prepareTarget = scope.bindings.toolBehaviors?.find(
    (behavior) =>
      behavior.capability.kind === 'tool' &&
      behavior.capability.definitionId === definition.id &&
      behavior.capability.definitionVersion === definition.version,
  )?.fileEditBatchTarget;
  if (!prepareTarget) return null;
  const model = await this.options.store.getExecution(modelExecutionId);
  if (
    model?.kind !== 'model' ||
    model.status !== 'succeeded' ||
    model.modelDispatched !== true ||
    model.runId !== scope.run.id ||
    model.sessionId !== scope.run.sessionId ||
    model.originStoreId !== scope.run.originStoreId ||
    model.stepId !== stepId
  )
    throw new AgentError('file_edit_batch_binding_changed');
  const base: Record<string, Json> = {
    kind: 'model_decision',
    modelExecutionId,
    sources: JSON.parse(JSON.stringify(scope.decisionSources ?? [])) as Json,
  };
  const context = await this.options.toolContext(scope, definition, modelExecutionId, base);
  const plans = await fileEditBatchPlans(modelExecutionId, calls, async (_call, input) => {
    if (!this.validator.compile(definition.inputSchema)(input)) return null;
    try {
      return await prepareTarget(
        {
          kind: 'tool',
          definitionId: definition.id,
          definitionVersion: definition.version,
          sessionId: scope.run.sessionId,
          runId: scope.run.id,
          executionId: modelExecutionId,
          input,
          signal: scope.signal,
        },
        context,
      );
    } catch {
      scope.signal.throwIfAborted();
      return null;
    }
  });
  let plan: FileEditBatchPlan | undefined = plans.length === 1 ? plans[0] : undefined;
  if (!plan || plan.members.length !== calls.length) return null;
  try {
    const verified = await prepareTarget(
      {
        kind: 'tool',
        definitionId: definition.id,
        definitionVersion: definition.version,
        sessionId: scope.run.sessionId,
        runId: scope.run.id,
        executionId: modelExecutionId,
        input: plan.members[0]!.input,
        signal: scope.signal,
      },
      context,
      plan.members.map(({ input }) => input),
    );
    if (!verified || verified.slot !== plan.slot || verified.baseline !== plan.baseline)
      return null;
    if (verified.counts) plan = Object.freeze({ ...plan, counts: Object.freeze(verified.counts) });
  } catch {
    scope.signal.throwIfAborted();
    return null;
  }
  const ids = calls.map(() => crypto.randomUUID());
  const seal: FileEditBatchSeal = {
    kind: 'file_edit_batch@1',
    modelExecutionId,
    leaderExecutionId: ids[0]!,
    digest: plan.digest,
    members: plan.members.map(({ id, input }) => ({
      callId: id,
      inputDigest: grantDigest(input),
    })),
  };
  let source: Json = { ...base, fileEditBatch: seal as unknown as Json };
  if (this.options.sealSource) source = await this.options.sealSource(scope, source);
  const executions = await Promise.all(
    plan.members.map((member, index) =>
      this.prepare(scope, {
        executionId: ids[index]!,
        stepId,
        callId: member.id,
        kind: 'tool',
        definitionId: definition.id,
        definitionVersion: definition.version,
        input: member.input,
        decisionSource: source,
      }),
    ),
  );
  if (executions.some((execution, index) => execution.id !== ids[index]))
    throw new AgentError('file_edit_batch_binding_changed');
  let split = false;
  const leader = await this.toolExecution(
    {
      ...scope,
      fileEditBatch: plan,
      releaseFileEditBatch: (originals) => {
        split = true;
        onSplit(originals);
      },
      checkIndependentFileEditFreshness: () => scope.checkFreshness?.(ids[0]!) ?? Promise.resolve(),
      checkFreshness: async (executionId) => {
        await scope.checkFreshness?.(executionId);
        const policies = await Promise.all(
          executions.map((execution) =>
            (scope.bindings?.permissions ?? this.options.permissions).authorize({
              kind: 'tool',
              definitionId: definition.id,
              definitionVersion: definition.version,
              sessionId: scope.run.sessionId,
              runId: scope.run.id,
              executionId: execution.id,
              input: execution.input,
              signal: scope.signal,
            }),
          ),
        );
        const first = policies[0]!;
        if (first.check) throw new FileEditBatchRequiresIndependentReview();
        if (
          policies.some(
            (policy) =>
              policy.check ||
              (!policy.allowed && !policy.approval) ||
              policy.allowed !== first.allowed ||
              Boolean(policy.approval) !== Boolean(first.approval) ||
              canonicalJson((policy.controlReads ?? []) as unknown as Json) !==
                canonicalJson((first.controlReads ?? []) as unknown as Json),
          )
        )
          throw new AgentError('file_edit_batch_requires_independent_policy_review');
      },
    },
    definition,
    calls[0]!,
    stepId,
    modelExecutionId,
    source,
    executions[0],
  );
  const results = new Map<string, ToolExecutionResult>([[calls[0]!.id, leader]]);
  if (split) return results;
  for (const selected of executions.slice(1)) {
    const member = await this.options.store.getExecution(selected.id);
    if (member?.status !== leader.result.outcome || !member.result)
      throw new AgentError('file_edit_batch_receipt_incomplete');
    results.set(member.callId, {
      result: member.result as unknown as ToolResult,
      dispatched: false,
    });
  }
  return results;
}

export async function toolExecution(
  this: UnifiedExecution,
  scope: ToolScope,
  definition: ToolDefinition | undefined,
  call: ToolCall,
  stepId: string,
  sourceExecutionId: string,
  decisionSource?: Json,
  planned?: ExecutionRecord,
): Promise<ToolExecutionResult> {
  const executionId = planned?.id ?? crypto.randomUUID();
  const toolScope =
    'run' in scope && scope.checkFreshness
      ? { ...scope, checkFreshness: () => scope.checkFreshness!(executionId) }
      : scope;
  let outcome: ToolExecutionResult | undefined, failure: unknown;
  try {
    outcome = await this.liveScope(toolScope, executionId, (bound) =>
      this.performTool(
        bound,
        definition,
        call,
        stepId,
        sourceExecutionId,
        executionId,
        planned?.decisionSource ?? decisionSource,
        planned,
      ),
    );
    return outcome;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if ('run' in scope)
      scope.toolAdmission?.settled(
        outcome?.result,
        failure,
        outcome?.dispatched,
        outcome?.exactUndispatchedRetirement,
      );
  }
}

export async function performTool(
  this: UnifiedExecution,
  scope: ToolScope,
  definition: ToolDefinition | undefined,
  call: ToolCall,
  stepId: string,
  sourceExecutionId: string,
  executionId: string,
  decisionSource?: Json,
  planned?: ExecutionRecord,
): Promise<ToolExecutionResult> {
  const work = identity(scope);
  let source: Json = decisionSource ?? {
    kind: 'model_decision',
    modelExecutionId: sourceExecutionId,
    sources: JSON.parse(
      JSON.stringify('run' in scope ? (scope.decisionSources ?? []) : []),
    ) as Json,
  };
  const label = !planned && definition && mcpLabel(definition);
  if (label) source = { ...(source as Record<string, Json>), mcpLabel: label };
  // A runless nested operation is bound to its parent's exact decision source.
  // Only a model Run can recover a planned tool using its own recovery version.
  if (!planned && 'run' in scope && definition?.recovery && definition.resume)
    source = {
      ...(source as Record<string, Json>),
      toolRecoveryVersion: definition.recovery.version,
    };
  if (!planned && this.options.sealSource) source = await this.options.sealSource(scope, source);
  let input: Json | undefined;
  try {
    input = JSON.parse(call.arguments) as Json;
  } catch {
    // Rejections still record a result for invalid input under the original call ID.
  }
  const unavailableVersion = 'run' in scope ? scope.unavailableRecoveryVersion : undefined;
  if (unavailableVersion) {
    scope.signal.throwIfAborted();
    if (planned && (planned.status !== 'planned' || planned.authorization?.dispatched))
      throw new AgentError('resume_checkpoint_unavailable');
    return {
      result: await this.recordRejectedTool(
        scope,
        executionId,
        call,
        stepId,
        source,
        input ?? null,
        'workspace_unavailable',
        unavailableVersion,
      ),
      dispatched: false,
    };
  }
  if (input === undefined) {
    return {
      result: await this.recordRejectedTool(
        scope,
        executionId,
        call,
        stepId,
        source,
        null,
        'invalid_tool_arguments',
        definition?.version,
        'Arguments must be valid JSON matching the declared tool schema.',
      ),
      dispatched: false,
    };
  }
  const validateInput = definition && toolInputValidator(definition);
  if (call.model?.error)
    return {
      result: await this.recordRejectedTool(
        scope,
        executionId,
        call,
        stepId,
        source,
        input,
        call.model.error,
        definition?.version,
        call.model.error === 'invalid_tool_arguments' && definition && !validateInput
          ? modelToolArgumentError(
              definition,
              call,
              scope.bindings?.extensions.find((extension) =>
                extension.tools?.some(
                  (tool) => tool.id === definition.id && tool.version === definition.version,
                ),
              )?.id,
            )
          : call.model.name === 'search_tools' && call.model.error === 'invalid_tool_arguments'
            ? searchArgumentError(input)
            : undefined,
      ),
      dispatched: false,
    };
  if (!definition)
    return {
      result: await this.recordRejectedTool(
        scope,
        executionId,
        call,
        stepId,
        source,
        input,
        'tool_not_available',
      ),
      dispatched: false,
    };
  const validation = validateInput
    ? await validateInput(input, scope.signal)
    : this.validator.compile(definition.inputSchema)(input)
      ? 'valid'
      : 'invalid';
  if (validateInput) scope.signal.throwIfAborted();
  if (validation !== 'valid')
    return {
      result: await this.recordRejectedTool(
        scope,
        executionId,
        call,
        stepId,
        source,
        input,
        validation === 'invalid' ? 'invalid_tool_arguments' : 'tool_input_validation_unavailable',
        definition.version,
        validation === 'invalid' && !validateInput
          ? modelToolArgumentError(definition, call)
          : undefined,
      ),
      dispatched: false,
    };
  const resuming = planned && ['dispatching', 'running'].includes(planned.status);
  const continued = resuming ? await this.options.store.getExecution(executionId) : undefined;
  if (
    resuming &&
    (!definition.resume ||
      !definition.recovery?.version ||
      (source as Record<string, Json>).toolRecoveryVersion !== definition.recovery.version ||
      continued?.ownerGeneration !== scope.owner.generation ||
      continued.status !== planned.status)
  )
    throw new AgentError('tool_continuation_unavailable');
  const execution = resuming
    ? continued!
    : await this.prepare(scope, {
        executionId,
        stepId,
        callId: call.id,
        kind: 'tool',
        definitionId: definition.id,
        definitionVersion: definition.version,
        input,
        decisionSource: source,
      });
  if (!('run' in scope)) scope = { ...scope, requirements: execution.requirements };
  let release: (() => void) | undefined;
  let dispatched = Boolean(resuming);
  let attempted = false;
  let cancelledBeforeAdapter = false;
  let startingCheckout: string | undefined;
  let preparedTool: PreparedToolExecution | null = null;
  let result: ToolResult;
  const progress = createProgressWriter((content) =>
    this.options.store.appendExecutionOutput({
      expectedStoreId: work.originStoreId,
      owner: scope.owner,
      executionId,
      stream: 'progress',
      content,
    }),
  );
  try {
    const admission = 'run' in scope ? scope.toolAdmission : undefined;
    if (!resuming && admission?.review && !admission.read)
      await admission.review.wait(scope.signal);
    else if (!admission?.read || resuming) await admission?.wait();
    if (!resuming && 'run' in scope && scope.fileDependencyCancelled)
      throw new AgentError('tool_dependency_cancelled');
    const batchSeal = fileEditBatchSeal(source);
    if (batchSeal && (!('run' in scope) || scope.fileEditBatch?.digest !== batchSeal.digest))
      throw new AgentError('file_edit_batch_binding_changed');
    if (!resuming) {
      let references = 'run' in scope ? undefined : scope.requirements;
      for (const extension of scope.bindings?.extensions ?? []) {
        const governance = extension.mutationGovernance;
        if (
          !governance?.definitions.some(
            (value) => value.id === definition.id && value.version === definition.version,
          )
        )
          continue;
        if ('run' in scope && references === undefined)
          references = (await this.options.store.getRun(scope.run.id))?.requirements;
        const reference = references?.find(
          (ref) =>
            ref.extensionId === extension.id && ref.requirementId === governance.requirementId,
        );
        if (!reference) throw new AgentError('mutation_policy_missing');
        await this.options.store.registerMutationIntent({
          expectedStoreId: work.originStoreId,
          owner: scope.owner,
          executionId,
          requirement: reference,
          descriptor: await governance.describe({
            definitionId: definition.id,
            definitionVersion: definition.version,
            input: structuredClone(input),
          }),
        });
      }
    }
    // A trusted read may privately freeze bytes before an optional reviewer sees
    // metadata. This is not dispatch: first evaluate the complete inherited policy
    // and necessary conditions, and never call an arbitrary extension preflight.
    const behavior = (scope.bindings?.toolBehaviors ?? this.options.toolBehaviors ?? []).find(
      (value) =>
        value.capability.kind === 'tool' &&
        value.capability.definitionId === definition.id &&
        value.capability.definitionVersion === definition.version,
    );
    if (!resuming && behavior?.prepareTool) {
      const request: AuthorizationRequest = {
        kind: 'tool',
        sessionId: work.sessionId,
        runId: work.runId,
        executionId,
        definitionId: definition.id,
        definitionVersion: definition.version,
        input,
        signal: scope.signal,
      };
      const permissions = scope.bindings?.permissions ?? this.options.permissions;
      let policy = await permissions.authorize(request);
      const ordinaryRead =
        behavior.workspaceRead &&
        definition.id === 'files.read' &&
        definition.version === '5' &&
        independentRead(policy, definition.id, definition.version);
      if (
        !ordinaryRead &&
        admission?.read &&
        !(admission.review && fileAdmission(policy, definition.id, definition.version).ready)
      ) {
        await admission.wait();
        policy = await permissions.authorize(request);
      }
      if (!ordinaryRead && (policy.allowed || policy.approval || policy.check)) {
        await this.requirements(scope, 'dispatch', executionId);
        await scope.checkFreshness?.();
        scope.signal.throwIfAborted();
        const current = await this.options.store.getExecution(executionId);
        if (
          current?.status !== 'planned' ||
          current.ownerGeneration !== scope.owner.generation ||
          current.attempt !== execution.attempt ||
          current.cancelRequestedAt !== null
        )
          throw new AgentError('tool_preparation_unavailable');
        preparedTool = await behavior.prepareTool(request, policy);
        scope.signal.throwIfAborted();
      }
    }
    const prepareContext = async () => {
      scope.signal.throwIfAborted();
      return this.options.toolContext
        ? this.options.toolContext(scope, definition, executionId, source)
        : this.unavailableContext(work.sessionId, executionId, scope.signal);
    };
    let context: ActionContext;
    let dispatchAuthorization: Awaited<ReturnType<UnifiedExecution['dispatch']>> | undefined;
    const resources = definition.resources;
    if (resuming) {
      release = await this.options.resources.acquire(
        resources,
        { sessionId: work.sessionId, workspaceId: scope.workspaceId },
        scope.signal,
      );
      context = await prepareContext();
    } else {
      const acquired = await this.acquireDispatch(
        scope,
        executionId,
        definition.id,
        definition.version,
        input,
        source,
        resources,
        { prepare: prepareContext },
      );
      release = acquired.release;
      dispatchAuthorization = acquired.authorization;
      context = acquired.prepared!;
    }
    dispatched = true;
    if ('run' in scope) scope.toolAdmission?.dispatched();
    const requestInteractionWithReceipt = this.interactionRequesterWithReceipt(
      scope,
      executionId,
      resources,
    );
    const requestInteraction = async (input: {
      kind: 'question' | 'plan_review';
      request: Json;
    }) => {
      const { answer } = await requestInteractionWithReceipt(input);
      return answer.kind === 'question' ? answer.answers : (answer as unknown as Json);
    };
    scope.signal.throwIfAborted();
    attempted = true;
    if (!resuming && 'run' in scope && ['files.write', 'files.edit'].includes(definition.id)) {
      const path = (input as Record<string, Json> | null)?.path;
      if (typeof path === 'string' && isAbsolute(path))
        startingCheckout = captureCheckoutIdentity(scope.bindings?.sources, dirname(path));
    }
    result = toolResultSnapshot(
      await (async () => {
        const toolContext: ToolContext = {
          ...context,
          ...((mcpLabel(definition) ||
            [
              'mcp.resources.list',
              'mcp.resources.read',
              'mcp.prompts.list',
              'mcp.prompts.get',
            ].includes(definition.id)) && {
            verifyDispatch: async (args: Json) => {
              await scope.checkFreshness?.();
              await this.options.store.verifyDispatchedTool({
                expectedStoreId: work.originStoreId,
                owner: scope.owner,
                executionId,
                sessionId: work.sessionId,
                runId: work.runId,
                definitionId: definition.id,
                definitionVersion: definition.version,
                inputDigest: await semanticDigest(args),
              });
            },
          }),
          ...('run' in scope && scope.decisionBatch ? { decisionBatch: scope.decisionBatch } : {}),
          ...('run' in scope && scope.fileCaptureGroup
            ? { fileCaptureGroup: scope.fileCaptureGroup }
            : {}),
          ...(definition.id === 'mcp.sources.list' && scope.bindings?.capabilitySnapshot
            ? { mcpDirectorySnapshot: scope.bindings.capabilitySnapshot }
            : {}),
          ...([
            'skills.search',
            'mcp.sources.list',
            'mcp.tools.search',
            'mcp.connect',
            'mcp.resources.list',
            'mcp.prompts.list',
          ].includes(definition.id) &&
          (call.model?.name === 'search_mcp' || call.model?.name === 'search_tools') &&
          call.model.mcpEnvelope
            ? {
                mcpSearch: JSON.parse(call.model.mcpEnvelope),
                ...('run' in scope && call.model.name === 'search_tools'
                  ? { discovery: scope.sessionPrefix?.catalogue }
                  : {}),
              }
            : {}),
          resourceCapacity: this.options.resources.capacity,
          dispatchAuthorization,
          runId: work.runId,
          ...('run' in scope && scope.fileEditBatch ? { fileEditBatch: scope.fileEditBatch } : {}),
          modelInputTokenLimit:
            'run' in scope ? frozenModelInputLimit(scope.run.configuration) : undefined,
          reportProgress: progress.report,
          requestInput: (request) => requestInteraction({ kind: 'question', request }),
          ...('run' in scope &&
          scope.run.sessionId === scope.owner.sessionId &&
          definition.id === 'ask_user' &&
          definition.version === '1' &&
          scope.bindings?.extensions.some(
            (extension) =>
              extension.id === 'builtin.ask-user' &&
              extension.version === '1' &&
              extension.tools?.some((tool) => tool === definition),
          )
            ? this.postRootQuestion(scope, executionId, resources)
            : {}),
          requestInteraction,
          requestInteractionWithReceipt,
        };
        return preparedTool
          ? preparedTool.execute(toolContext)
          : (resuming ? definition.resume! : definition.execute).call(
              definition,
              input,
              toolContext,
            );
      })(),
    );
    let validation: ResultArtifactValidation | undefined;
    if (result.modelImages !== undefined) {
      if (!this.options.validateArtifacts) throw new AgentError('artifact_references_unavailable');
      validation = { verified: new Map() };
      await this.options.validateArtifacts(
        scope,
        toolImages(result.modelImages, executionId, definition),
        validation,
      );
    }
    if (result.modelContent || result.artifactRefs?.length)
      await this.validateResultArtifacts(scope, result, validation);
  } catch (cause) {
    const pause = scope.signal.reason;
    if (
      !dispatched &&
      !attempted &&
      !resuming &&
      pause instanceof DesktopWebApprovalPaused &&
      pause.executionIds.has(executionId)
    ) {
      try {
        preparedTool?.dispose();
        await progress.finish();
      } finally {
        release?.();
      }
      throw pause;
    }
    let error = cause;
    if (
      !dispatched &&
      !attempted &&
      !scope.signal.aborted &&
      'run' in scope &&
      scope.fileEditBatch &&
      scope.releaseFileEditBatch &&
      cause instanceof FileEditBatchRequiresIndependentReview
    ) {
      const request: AuthorizationRequest = {
        kind: 'tool',
        sessionId: work.sessionId,
        runId: work.runId,
        executionId,
        definitionId: definition.id,
        definitionVersion: definition.version,
        input,
        signal: scope.signal,
      };
      const permissions = scope.bindings?.permissions ?? this.options.permissions;
      let independent: ExecutionRecord | undefined;
      try {
        const current = await permissions.authorize(request);
        if (!current.check) throw cause;
        const owned = await this.options.store.getExecution(executionId);
        if (!owned) throw new AgentError('execution_not_found');
        const gate = new InteractionGate(
          this.options.store,
          permissions,
          this.options.waitForChange,
        );
        await gate.retireFileEditBatchApproval(
          this.interactionScope(scope, executionId),
          owned,
          current,
        );
        const originals = await this.options.store.splitUndispatchedFileEditBatch({
          expectedStoreId: work.originStoreId,
          owner: scope.owner,
          executionId,
          digest: scope.fileEditBatch.digest,
          controlReads: current.controlReads,
        });
        independent = originals[0]!;
        scope.releaseFileEditBatch(new Map(originals.map((member) => [member.callId, member])));
      } catch (splitError) {
        error = splitError;
      }
      if (independent) {
        preparedTool?.dispose();
        await progress.finish();
        this.resetAuthorizationForRefresh(executionId);
        return this.performTool(
          {
            ...scope,
            fileEditBatch: undefined,
            releaseFileEditBatch: undefined,
            checkFreshness: scope.checkIndependentFileEditFreshness,
            checkIndependentFileEditFreshness: undefined,
          },
          definition,
          call,
          stepId,
          sourceExecutionId,
          executionId,
          independent.decisionSource,
          independent,
        );
      }
    }
    cancelledBeforeAdapter =
      !attempted &&
      !resuming &&
      'run' in scope &&
      source !== null &&
      typeof source === 'object' &&
      !Array.isArray(source) &&
      source.kind === 'model_decision' &&
      !(error instanceof AgentError && error.code === 'approval_denied') &&
      (scope.signal.aborted ||
        (error instanceof AgentError &&
          [
            'cancelled_before_dispatch',
            'run_not_active',
            'execution_not_dispatchable',
            'interaction_cancelled',
          ].includes(error.code)));
    let observationCancelled = false;
    if (
      attempted &&
      dispatched &&
      !resuming &&
      !preparedTool &&
      isObservationOnlyExecutor(definition) &&
      scope.signal.aborted &&
      error === scope.signal.reason &&
      error instanceof AgentError &&
      ['cancel_requested', 'execution_cancel_requested', 'child_cancel_requested'].includes(
        error.code,
      )
    ) {
      try {
        if (error instanceof PendingUserCancellation) await error.persisted;
        const current = await this.options.store.getExecution(executionId);
        observationCancelled = Boolean(
          current?.id === executionId &&
            current.kind === 'tool' &&
            current.definitionId === definition.id &&
            current.definitionVersion === definition.version &&
            current.sessionId === work.sessionId &&
            current.runId === work.runId &&
            current.originStoreId === work.originStoreId &&
            current.originCommandId === work.originCommandId &&
            current.ownerGeneration === scope.owner.generation &&
            current.authorization?.dispatched === true &&
            current.cancelRequestedAt !== null &&
            ['dispatching', 'running'].includes(current.status),
        );
      } catch {
        // No durable proof: keep the original conservative result.
      }
    }
    result = {
      outcome: observationCancelled
        ? 'cancelled'
        : attempted
          ? 'outcome_unknown'
          : error instanceof AgentError && error.code === 'approval_denied'
            ? 'failed'
            : error instanceof AgentError && error.code === 'superseded_by_user_input'
              ? 'cancelled'
              : scope.signal.aborted
                ? 'cancelled'
                : 'failed',
      content:
        !attempted &&
        !dispatched &&
        error instanceof AgentError &&
        error.code === 'mcp_unchanged_review_refusal'
          ? 'An identical MCP request was previously rejected. No new evidence was supplied. This tool was not executed. Do not resubmit the unchanged request.'
          : !attempted && !dispatched && error instanceof AuthorizationCheckUnavailableError
            ? error.message
            : !attempted &&
                !dispatched &&
                isPublicAuthorizationDeniedError(error) &&
                error instanceof AuthorizationCheckRejectedError
              ? `Automatic approval did not authorize this tool; it was not executed. Reason: ${error.reason}\nContinue only the originally authorized work. Do not bypass this refusal through another tool or path.`
              : !attempted &&
                  !dispatched &&
                  isPublicAuthorizationDeniedError(error) &&
                  error.reason === 'plan_approval_required'
                ? `Plan mode is read-only. This Tool was not dispatched. No file was written by this call. Reason: ${error.reason}`
                : !attempted && !dispatched && isPublicAuthorizationDeniedError(error)
                  ? authorizationDeniedContent(
                      'tool',
                      error.reason,
                      error.code === 'permission_denied' &&
                        error.reason === 'file_full_access_required' &&
                        ((definition.id === 'files.write' && definition.version === '3') ||
                          (definition.id === 'files.edit' && definition.version === '2')) &&
                        scope.bindings?.extensions.some(
                          (extension) =>
                            extension.id === 'builtin.files' &&
                            extension.version === '1' &&
                            extension.tools?.some(
                              (tool) =>
                                tool.id === definition.id && tool.version === definition.version,
                            ),
                        ) === true,
                    )
                  : !attempted &&
                      !dispatched &&
                      error instanceof AgentError &&
                      error.code === 'tool_dependency_cancelled'
                    ? 'This tool was not executed because an earlier operation it may depend on was cancelled.'
                    : error instanceof ToolDispatchCancelledError
                      ? error.code
                      : error instanceof AgentError
                        ? error.code
                        : 'tool_failed',
      details: {
        code:
          error instanceof AgentError || error instanceof ToolDispatchCancelledError
            ? error.code
            : 'tool_failed',
        ...(error instanceof InstructionRefresh ? { instructionRefresh: true } : {}),
        dispatchCommitted: dispatched,
        adapterAttempted: attempted,
        ...(error instanceof AuthorizationCheckUnavailableError
          ? { authorizationCheck: error.check }
          : {}),
        ...(!attempted && !dispatched && isPublicAuthorizationDeniedError(error)
          ? { reason: error.reason }
          : {}),
      },
    };
  }
  preparedTool?.dispose();
  preparedTool = null;
  const progressFailure = await progress.finish();
  try {
    if (
      result.content === 'input_pending' ||
      result.content === 'superseded_by_user_input' ||
      result.content === 'cancelled_before_dispatch'
    ) {
      await scope.checkpoint?.();
      const stored = await this.options.store.getExecution(executionId);
      if (
        stored?.status === 'cancelled' &&
        stored.result &&
        typeof stored.result === 'object' &&
        !Array.isArray(stored.result) &&
        stored.result.content === 'superseded_by_user_input'
      )
        return {
          result: stored.result as unknown as ToolResult,
          dispatched: stored.authorization?.dispatched,
        };
    }
    if (cancelledBeforeAdapter && scope.signal.reason instanceof PendingUserCancellation)
      await scope.signal.reason.persisted;
    const worktreeObservation =
      dispatched && attempted && 'run' in scope
        ? captureWorktreeObservation(scope.bindings?.sources, definition.id, result)
        : undefined;
    const finished = await this.finishTool(sourceExecutionId, {
      expectedStoreId: work.originStoreId,
      owner: scope.owner,
      executionId,
      status: result.outcome,
      ...(cancelledBeforeAdapter ? { cancelledBeforeAdapter: true } : {}),
      result: {
        ...result,
        ...(worktreeObservation &&
        (definition.id === 'git.worktree' || worktreeObservation === startingCheckout)
          ? { worktreeObservation }
          : {}),
        ...(progressFailure
          ? { progressPersistence: { state: 'failed', code: progressFailure } }
          : {}),
      } as unknown as Json,
      ...(work.runId && (decisionSource as Record<string, Json> | undefined)?.review !== true
        ? {
            message: {
              role:
                decisionSource &&
                typeof decisionSource === 'object' &&
                !Array.isArray(decisionSource) &&
                decisionSource.kind === 'completion_decision'
                  ? ('user' as const)
                  : ('tool' as const),
              content:
                decisionSource &&
                typeof decisionSource === 'object' &&
                !Array.isArray(decisionSource) &&
                decisionSource.kind === 'completion_decision'
                  ? `<execution_result trust="untrusted" executionId="${executionId}">${result.content}</execution_result>`
                  : result.content,
              ...(decisionSource &&
              typeof decisionSource === 'object' &&
              !Array.isArray(decisionSource) &&
              decisionSource.kind === 'completion_decision'
                ? {}
                : { toolCallId: call.id }),
              sourceIds: [executionId],
            },
          }
        : {}),
    });
    const persisted = finished.result as unknown as ToolResult | null;
    if (definition.id === 'task.message' && finished.status === 'succeeded' && 'run' in scope)
      await this.options.onConfirmedMail?.(scope, finished);
    const stop = scope.signal.reason;
    let exactUndispatchedRetirement = false;
    if (
      cancelledBeforeAdapter &&
      !dispatched &&
      !attempted &&
      'run' in scope &&
      scope.toolAdmission?.allowsExactRetirement &&
      !scope.fileEditBatch &&
      stop instanceof PendingUserCancellation &&
      stop.code === 'execution_cancel_requested' &&
      stop.exact?.executionId === executionId &&
      finished.id === executionId &&
      finished.sessionId === work.sessionId &&
      finished.originStoreId === work.originStoreId &&
      finished.runId === work.runId &&
      finished.ownerGeneration === scope.owner.generation
    ) {
      // The local abort can be raised before persistence, and its error can be
      // propagated to siblings. Only the original applied exact command and
      // its own durable zero-dispatch receipt may retire this admission.
      const command = await this.options.store.getCommand(stop.exact.commandId).catch(() => null);
      exactUndispatchedRetirement =
        command?.id === stop.exact.commandId &&
        exactToolCancellation(finished, command, stop.exact.subjectId);
    }

    const persistedActivation =
      definition.id === 'git.worktree' &&
      definition.version === '1' &&
      result.details &&
      typeof result.details === 'object' &&
      !Array.isArray(result.details) &&
      result.details.activationStatus === 'activated' &&
      persisted?.details &&
      typeof persisted.details === 'object' &&
      !Array.isArray(persisted.details) &&
      persisted.details.activationStatus === 'unconfirmed';
    return {
      result: cancelledBeforeAdapter || persistedActivation ? persisted! : result,
      dispatched,
      ...(exactUndispatchedRetirement ? { exactUndispatchedRetirement: true as const } : {}),
    };
  } finally {
    release?.();
  }
}

export function unavailableContext(
  this: UnifiedExecution,
  sessionId: string,
  executionId: string,
  signal: AbortSignal,
): ActionContext {
  const unavailable = async (): Promise<never> => {
    throw new AgentError('scoped_operations_unavailable');
  };
  return {
    sessionId,
    executionId,
    signal,
    getRun: unavailable,
    getExecution: unavailable,
    records: { get: unavailable, list: unavailable, write: unavailable },
    operations: {
      ensure: unavailable,
      get: unavailable,

      readAgent: unavailable,
      sendAgentInput: unavailable,
      waitAny: unavailable,
      readOutput: unavailable,
      wait: unavailable,

      cancel: unavailable,
    },
  };
}
