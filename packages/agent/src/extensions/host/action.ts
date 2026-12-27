import { createHash } from 'node:crypto';
import { PendingUserCancellation, type StandaloneScope } from '../../execution';
import { observationSliceMs, observeShell } from '../../execution-runtime/observation';
import { canonicalJson, semanticDigest } from '../../json';
import {
  type AgentCommandReceipt,
  type AgentMailboxEvent,
  agentControlCommandId,
} from '../../storage/agent-collaboration';
import type { Store } from '../../storage/port';
import {
  AgentError,
  type ExtensionRecordWrite,
  type Json,
  type OperationRef,
  type RunRecord,
} from '../../storage/types';
import { executionArtifactId } from '../artifact-id';
import type {
  ActionContext,
  ActionDefinition,
  ArtifactRef,
  Extension,
  PublicExecution,
  ReadContext,
  ToolDefinition,
} from '../index';
import type { OperationOutputOptions, OutputOperations } from '../output';
import { childPreparationFailure } from '../task/preparation-failure';
import {
  isAgentCreationTaskTool,
  isAgentFollowUpTaskTool,
  isAgentMessageTaskTool,
  isRootAgentObservationTaskTool,
} from '../task/roles';
import { AgentStartCancelledAfterAdmission } from '../task/start-cancellation';
import { type ExtensionHostOptions, publicExecution, publicRun, terminal } from './contracts';
import type { ExtensionHost } from './core';

export function actionContext(
  this: ExtensionHost,
  read: ReadContext,
  scope: StandaloneScope,
  extension: Extension,
  definition: ActionDefinition | ToolDefinition,
  executionId: string,
  source: Json,
): ActionContext {
  const { artifacts: artifactReader, ...projection } = read;
  const binding = { extensionId: extension.id, id: definition.id, version: definition.version };
  // Tool callback lifetimes are owned by UnifiedExecution; this observer is only exposed
  // through Host-owned prepare/execute/query callbacks with an explicit close boundary.
  if (!('prepare' in definition)) {
    delete projection.readForkRecordSources;
    delete projection.openForkSourceProjection;
  }
  projection.readExecutionGroupSafety = () =>
    this.options.store.readExecutionGroupSafety({
      expectedStoreId: scope.command.originStoreId,
      subjectId: scope.command.subjectId,
      sessionId: scope.command.sessionId,
      boundaryCommandId: scope.command.id,
      ...((source as { guard?: Json }).guard ? { excludeExecutionId: executionId } : {}),
    });
  projection.requireExecutionGroupQuiescent = async () => {
    if (!(source as { guard?: Json }).guard)
      throw new AgentError('execution_group_guard_boundary_invalid');
    const fact = await projection.readExecutionGroupSafety!();
    if (!fact.quiescent) throw new AgentError('execution_group_not_quiescent');
    return fact;
  };
  projection.readRunExecutionSafety = (runId) =>
    this.options.store.readRunExecutionSafety({
      expectedStoreId: scope.command.originStoreId,
      subjectId: scope.command.subjectId,
      sessionId: scope.command.sessionId,
      runId,
      excludeExecutionId: executionId,
    });
  const write = async (value: ExtensionRecordWrite) => {
    scope.signal.throwIfAborted();
    const schema = extension.records?.find(
      (record) =>
        record.contentType === value.contentType && record.contentVersion === value.contentVersion,
    );
    if (!schema || !this.validator.compile(schema.schema)(value.value))
      throw new AgentError('extension_record_format_unavailable');
    const prior = await read.records.get(value.key);
    if (
      prior &&
      (prior.contentType !== value.contentType || prior.contentVersion !== value.contentVersion)
    )
      throw new AgentError('extension_record_format_unavailable');
    return this.options.store.writeExtensionRecord({
      expectedStoreId: scope.command.originStoreId,
      owner: scope.owner,
      extensionId: extension.id,
      sessionId: scope.command.sessionId,
      originCommandId: scope.command.id,
      originExecutionId: executionId,
      write: value,
    });
  };
  const get = async (ref: OperationRef) => {
    if (ref.extensionId !== extension.id || ref.sessionId !== scope.command.sessionId)
      throw new AgentError('permission_denied');
    const original = await this.options.store.getOperation({
      extensionId: extension.id,
      sessionId: scope.command.sessionId,
      key: ref.key,
      originStoreId: ref.originStoreId,
      subjectId: scope.command.subjectId,
    });
    if (!original || original.commandId !== ref.commandId)
      throw new AgentError('operation_not_found');
    return original.executionId
      ? publicExecution(await this.options.store.getExecution(original.executionId))
      : null;
  };
  const readOutput = async (ref: OperationRef, options: OperationOutputOptions) => {
    if (
      ref.originStoreId !== scope.command.originStoreId ||
      (await this.options.store.getMetadata()).storeId !== scope.command.originStoreId
    )
      throw new AgentError('store_identity_mismatch');
    const execution = await get(ref);
    if (
      !execution ||
      execution.id !== ref.executionId ||
      execution.sessionId !== scope.command.sessionId
    )
      throw new AgentError('operation_not_found');
    if (
      Object.keys(options).some((key) => !['afterSeq', 'upperSeq', 'limit'].includes(key)) ||
      (options.limit !== undefined &&
        (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 200))
    )
      throw new AgentError('invalid_output_page');
    // Read state before the page so a terminal observation includes its persisted tail.
    const page = await this.options.store.listExecutionOutput({
      executionId: execution.id,
      ...options,
    });
    return { execution, page };
  };

  const readAgent = async (ref: OperationRef) => {
    if (
      ref.originStoreId !== scope.command.originStoreId ||
      (await this.options.store.getMetadata()).storeId !== scope.command.originStoreId
    )
      throw new AgentError('store_identity_mismatch');
    const projection = await get(ref);
    if (!projection || projection.id !== ref.executionId)
      throw new AgentError('operation_not_found');
    const carrier = await this.options.store.getExecution(projection.id);
    if (
      !carrier?.childSessionId ||
      carrier.kind !== 'job' ||
      (ref.childSessionId !== undefined && ref.childSessionId !== carrier.childSessionId)
    )
      throw new AgentError('invalid_child_execution');
    const session = await this.options.store.getSession(carrier.childSessionId);
    if (!session || session.parentSessionId !== scope.command.sessionId)
      throw new AgentError('invalid_child_execution');
    const handle = carrier.reference;
    const runId =
      handle &&
      typeof handle === 'object' &&
      !Array.isArray(handle) &&
      typeof handle.runId === 'string'
        ? handle.runId
        : null;
    const run = runId ? await this.options.store.getRun(runId) : null;
    if (run) {
      const command = await this.options.store.getCommand(run.originCommandId);
      const request = command?.request;
      if (
        run.sessionId !== carrier.childSessionId ||
        run.originStoreId !== carrier.originStoreId ||
        run.rootWorkCommandId !== carrier.rootWorkCommandId ||
        run.rootWorkSeq !== carrier.rootWorkSeq ||
        !request ||
        typeof request !== 'object' ||
        Array.isArray(request) ||
        run.originCommandId !== `child-start-${carrier.id}` ||
        !['child.start', 'input.follow_up'].includes(String(request.kind)) ||
        (request.kind === 'child.start' && request.parentExecutionId !== carrier.id)
      )
        throw new AgentError('operation_unverifiable');
    }
    return {
      execution: projection,
      childSessionId: session.id,
      contextSelectionId: session.contextSelectionId,
      run: run ? { ...publicRun(run)!, deadlineAt: run.deadlineAt } : null,
    };
  };
  const waitForAgent = async (
    ref: OperationRef,
    ready: (agent: Awaited<ReturnType<typeof readAgent>>) => boolean,
  ) => {
    let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
    let supervisionEnded = false;
    for (;;) {
      scope.signal.throwIfAborted();
      const agent = await readAgent(ref);
      if (ready(agent) || terminal.has(agent.execution.status)) return agent;
      if (supervisionEnded) throw new AgentError('operation_unverifiable');
      if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
      const task = this.operations.get(ref.commandId);
      const controller = new AbortController();
      try {
        const signal = AbortSignal.any([scope.signal, controller.signal]);
        const waiting = this.options.waitForChange(cursor, signal, 30000);
        const events = task
          ? await Promise.race([
              waiting,
              task.then(
                () => [],
                () => [],
              ),
            ])
          : await waiting;
        cursor = events.at(-1)?.cursor ?? (await this.options.store.getMetadata()).lastChangeCursor;
        supervisionEnded = !!task && !this.operations.has(ref.commandId);
      } finally {
        controller.abort();
      }
    }
  };
  const confirmAgentStart = async (ref: OperationRef) => {
    try {
      const { execution, run } = await waitForAgent(ref, (agent) => agent.run !== null);
      if (run) return ref;
      if (execution.status === 'outcome_unknown') throw new AgentError('operation_needs_review');
      if (execution.status === 'cancelled') throw new AgentError('command_cancelled');
      const result = execution.result as { details?: { code?: string } } | null;
      if (['permission_denied', 'approval_denied'].includes(result?.details?.code ?? ''))
        throw new AgentError('permission_denied');
      throw new AgentError('agent_start_failed');
    } catch (error) {
      if (
        isAgentCreationTaskTool(binding) &&
        error instanceof AgentError &&
        ['cancel_requested', 'command_cancelled'].includes(error.code)
      ) {
        // A local Abort can precede the Stop write, whose completion alone is not proof.
        const cancellation = scope.signal.reason;
        if (cancellation instanceof PendingUserCancellation) await cancellation.persisted;
        const stopped = await this.options.store
          .confirmCancelledAgentStart({
            expectedStoreId: scope.command.originStoreId,
            ref,
            subjectId: scope.command.subjectId,
            toolExecutionId: executionId,
          })
          .catch(() => false);
        if (stopped) throw new AgentStartCancelledAfterAdmission();
      }
      throw error;
    }
  };
  const recoverAgentAdmission = async <T>(
    error: unknown,
    readOriginal: () => Promise<T | null>,
  ) => {
    if (
      scope.signal.aborted ||
      (error instanceof AgentError &&
        [
          'cancel_requested',
          'command_cancelled',
          'input_cancelled',
          'configuration_cleanup_unconfirmed',
        ].includes(error.code))
    )
      throw error;
    // A concurrent request may have accepted the same identity during preparation.
    const original = await readOriginal();
    if (original) return original;
    scope.signal.throwIfAborted();
    throw childPreparationFailure(error);
  };
  const hasPendingInput = async (run: RunRecord) => {
    // The public human-input bridge registers raw intent and later creates
    // its exact business input without emitting legacy command.accepted.
    // Snapshot after the change cursor so both existing and racing input
    // wake this accurate Run; ordinary terminal-only wait stays unchanged.
    const pending = await this.options.store.listPendingInputs({
      expectedStoreId: scope.command.originStoreId,
      sessionId: run.sessionId,
      targetRunId: run.id,
      kind: 'input.steer',
    });
    if (pending.commands.length) return true;
    const session = await this.options.store.getSession(run.sessionId);
    if (session?.parentSessionId === null) {
      const human = await this.options.store.readHumanWorkState({
        expectedStoreId: scope.command.originStoreId,
        sessionId: run.sessionId,
        subjectId: scope.command.subjectId,
      });
      for (const id of human.pendingInputIds) {
        const raw = await this.options.store.getCommand(id);
        const body = raw?.request as {
          observedRunId?: string;
          contextSelectionId?: string;
        } | null;
        const fact = raw?.receipt as { state?: string } | null;
        if (
          raw?.kind === 'human.input' &&
          raw.originStoreId === scope.command.originStoreId &&
          raw.sessionId === run.sessionId &&
          raw.subjectId === scope.command.subjectId &&
          raw.cancelRequestedAt === null &&
          body?.observedRunId === run.id &&
          body.contextSelectionId === run.contextSelectionId &&
          (fact?.state === 'pending' || fact?.state === 'unresolved')
        )
          return true;
      }
    }
    return false;
  };
  const waitAny = async (
    refs: readonly OperationRef[],
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
    observeUpdates = true,
  ) => {
    if (
      !Array.isArray(refs) ||
      !refs.length ||
      refs.length > 64 ||
      new Set(refs.map((ref) => ref.commandId)).size !== refs.length
    )
      throw new AgentError('invalid_wait_targets');
    const timeout = options.timeoutMs ?? 30000;
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 30000)
      throw new AgentError('invalid_wait_timeout');
    const originExecution = await this.options.store.getExecution(executionId);
    const run = originExecution?.runId
      ? await this.options.store.getRun(originExecution.runId)
      : null;
    const current = run;
    const runDeadline = current?.deadlineAt ?? Number.MAX_SAFE_INTEGER;
    const startedAt = Date.now();
    let deadline = Math.min(startedAt + timeout, runDeadline);
    const signal = options.signal ? AbortSignal.any([scope.signal, options.signal]) : scope.signal;
    const terminalShellTargets =
      extension.id === 'builtin.shell' &&
      (!observeUpdates || definition.id === 'shell.execute' || definition.id === 'shell.read')
        ? new Set([
            scope.command.sessionId,
            scope.owner.sessionId,
            ...refs.flatMap(({ commandId, executionId }) =>
              executionId === null ? [commandId] : [commandId, executionId],
            ),
          ])
        : undefined;
    const initialShellWait =
      terminalShellTargets && definition.id === 'shell.execute' && timeout > 0;
    let awaitingAuthorization = false;
    let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
    for (;;) {
      signal.throwIfAborted();
      const executions = await Promise.all(
        refs.map(async (ref) => {
          if (ref.originStoreId !== scope.command.originStoreId)
            throw new AgentError('store_identity_mismatch');
          const actual = await get(ref);
          if (!actual || (ref.executionId !== null && actual.id !== ref.executionId))
            throw new AgentError('operation_unverifiable');
          return actual;
        }),
      );
      if (executions.some((item) => terminal.has(item.status)))
        return { reason: 'terminal' as const, executions };
      const job = executions[0]!;
      if (initialShellWait && job.kind === 'job' && job.parentExecutionId === executionId) {
        // The Job may remain planned while queued behind another process. Count
        // that queue against wait_ms once authorization has actually settled.
        const settledAt = this.options.execution.jobAuthorizationTime(job.id);
        awaitingAuthorization = job.status === 'planned' && settledAt === null;
        deadline = awaitingAuthorization
          ? runDeadline
          : Math.min(Math.max(startedAt, settledAt ?? startedAt) + timeout, runDeadline);
      }
      for (const ref of observeUpdates ? refs : []) {
        if (ref.childSessionId) {
          const summary = await this.options.store.getAgentSummary({
            expectedStoreId: scope.command.originStoreId,
            ref,
            subjectId: scope.command.subjectId,
          });
          if (summary.waitingInteractionId) return { reason: 'interaction' as const, executions };
        }
      }
      if (observeUpdates && run && (await hasPendingInput(run)))
        return { reason: 'input' as const, executions };
      if (Date.now() >= deadline) return { reason: 'timeout' as const, executions };
      if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
      let events: Awaited<ReturnType<NonNullable<ExtensionHostOptions['waitForChange']>>>;
      do {
        // Admission to a resource queue may change only in memory, without a
        // durable dispatch event. Keep the Run deadline and cancellation active.
        const remaining = Math.max(0, deadline - Date.now());
        events = await this.options.waitForChange(
          cursor,
          signal,
          awaitingAuthorization ? Math.min(250, remaining) : remaining,
        );
        if (events.length) cursor = events.at(-1)!.cursor;
        else cursor = (await this.options.store.getMetadata()).lastChangeCursor;
        // A Shell yield waits for the original terminal receipt. Output-only or
        // unrelated writes cannot change that receipt. An empty wake still forces
        // a fresh Store read for the deadline or a trimmed notification range.
      } while (
        terminalShellTargets &&
        !awaitingAuthorization &&
        events.length &&
        Date.now() < deadline &&
        !events.some(
          ({ type, objectId, sessionId }) =>
            type !== 'execution.output' &&
            ((observeUpdates && sessionId === scope.command.sessionId) ||
              terminalShellTargets.has(objectId) ||
              (type.startsWith('session.') &&
                sessionId !== null &&
                terminalShellTargets.has(sessionId))),
        )
      );
      for (const event of observeUpdates ? events : []) {
        if (
          event.type === 'command.accepted' &&
          event.sessionId === scope.command.sessionId &&
          run
        ) {
          const input = await this.options.store.getCommand(event.objectId);
          const body = input?.request;
          if (
            body &&
            typeof body === 'object' &&
            !Array.isArray(body) &&
            (body.kind === 'input.steer' || body.kind === 'result.include') &&
            body.targetRunId === run.id
          )
            return { reason: 'input' as const, executions };
        }
        // The host handles the Job's approval while launch is pending. Its card
        // can arrive after subscription and must not end the foreground wait.
        if (
          !initialShellWait &&
          (event.type === 'interaction.created' || event.type === 'interaction.requested')
        ) {
          const interaction = await this.options.store.getInteraction({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            interactionId: event.objectId,
          });
          if (
            interaction &&
            refs.some(
              (ref) =>
                ref.executionId === interaction.executionId ||
                (ref.childSessionId !== undefined &&
                  interaction.ancestry.includes(ref.childSessionId)),
            )
          )
            return { reason: 'interaction' as const, executions };
        }
      }
    }
  };
  const requestInteractionWithReceipt = this.options.execution.interactionRequesterWithReceipt(
    scope,
    executionId,
    definition.resources,
  );
  const requestInteraction = async (input: { kind: 'question' | 'plan_review'; request: Json }) => {
    const { answer } = await requestInteractionWithReceipt(input);
    return answer.kind === 'question' ? answer.answers : (answer as unknown as Json);
  };
  return {
    ...projection,
    executionId,
    signal: scope.signal,
    requestInput: (request) => requestInteraction({ kind: 'question', request }),
    requestInteraction,
    requestInteractionWithReceipt,
    requirements: {
      register: async (references) => {
        scope.signal.throwIfAborted();
        const current = await this.options.store.getExecution(executionId);
        const actualRunId =
          current?.runId ?? (current && (await this.options.requirementRun?.(current)))?.id;
        if (!actualRunId) throw new AgentError('requirement_run_required');
        if (!Array.isArray(references)) throw new AgentError('invalid_requirement');
        await scope.checkFreshness?.();
        const before = await this.options.store.getRun(actualRunId);
        if (!before) throw new AgentError('run_not_found');
        const run = await this.options.store.registerRunRequirements({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          runId: actualRunId,
          requirements: references.map((reference) => {
            if (
              Object.keys(reference).some(
                (key) =>
                  ![
                    'definitionVersion',
                    'requirementId',
                    'revision',
                    'phase',
                    'executionId',
                    'attempt',
                    'recordKey',
                  ].includes(key),
              )
            )
              throw new AgentError('invalid_requirement');
            return {
              ...reference,
              ...(extension.conditions ? { evaluationProvider: 'extension' as const } : {}),
              extensionId: extension.id,
              sessionId: scope.command.sessionId,
              runId: actualRunId,
            };
          }),
        });
        if (scope.onRequirementsRegistered) {
          if (!current) throw new AgentError('execution_not_found');
          await scope.onRequirementsRegistered({
            extensionId: extension.id,
            executionId,
            attempt: current.attempt,
            runId: actualRunId,
            before: before.requirements,
            after: run.requirements,
          });
        }
        return run.requirements.filter((reference) => reference.extensionId === extension.id);
      },
    },
    ...(this.options.artifacts
      ? {
          artifacts: {
            read:
              artifactReader?.read ??
              (async () => {
                throw new AgentError('artifact_content_unavailable');
              }),
            publish: async (input: { key: string; content: Uint8Array; mediaType: string }) => {
              scope.signal.throwIfAborted();
              if (!/^[A-Za-z0-9_.-]{1,128}$/.test(input.key))
                throw new AgentError('artifact_key_invalid');
              const ref = await this.options.artifacts!.publish({
                expectedStoreId: scope.command.originStoreId,
                sessionId: scope.command.sessionId,
                subjectId: scope.command.subjectId,
                refId: await executionArtifactId(
                  scope.command.originStoreId,
                  scope.command.sessionId,
                  executionId,
                  extension.id,
                  input.key,
                ),
                scope: { kind: 'execution', id: executionId },
                content: input.content,
                mediaType: input.mediaType,
              });
              return { id: ref.id, mediaType: ref.mediaType, size: ref.size, scope: ref.scope };
            },
          },
        }
      : {}),
    mutationFacts: {
      list: async (requirementId, options) => {
        const execution = await this.options.store.getExecution(executionId);
        const run = execution?.runId ? await this.options.store.getRun(execution.runId) : null;
        const reference = run?.requirements.find(
          (ref) =>
            ref.extensionId === extension.id &&
            ref.requirementId === requirementId &&
            ref.runId === run.id,
        );
        if (!reference) throw new AgentError('requirement_scope_mismatch');
        return this.options.store.listMutationFacts({
          expectedStoreId: scope.command.originStoreId,
          requirement: reference,
          ...options,
        });
      },
      commit: async (input) => {
        const execution = await this.options.store.getExecution(executionId);
        const run = execution?.runId ? await this.options.store.getRun(execution.runId) : null;
        const reference = run?.requirements.find(
          (ref) =>
            ref.extensionId === extension.id &&
            ref.requirementId === input.requirementId &&
            ref.runId === run.id,
        );
        if (!reference) throw new AgentError('requirement_scope_mismatch');
        await this.options.store.commitMutationCheck({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          requirement: reference,
          executionId,
          mutationExecutionId: input.mutationExecutionId,
          headRevision: input.headRevision,
          outcome: input.outcome,
          evidence: input.evidence,
        });
      },
    },
    records: { ...read.records, write },
    operations: {
      ensure: async (options) => {
        if (scope.controlOnly) throw new AgentError('control_action_new_work_denied');
        this.options.assertAcceptingWork?.();
        scope.signal.throwIfAborted();
        if ('resultRequirement' in options) throw new AgentError('invalid_operation_options');
        if (
          options.continuation &&
          (options.continuation.kind !== 'agent_completion' || options.request.kind !== 'agent')
        )
          throw new AgentError('invalid_operation_continuation');
        const admission = (options as { admission?: unknown }).admission;
        const confirmStart =
          isAgentCreationTaskTool(binding) && options.request.kind === 'agent'
            ? confirmAgentStart
            : (ref: OperationRef) => ref;
        if (
          options.resultDelivery !== undefined &&
          (options.resultDelivery !== 'caller' ||
            options.request.kind !== 'agent' ||
            options.continuation !== undefined)
        )
          throw new AgentError('invalid_operation_result_delivery');
        if (
          admission !== undefined &&
          (admission !== 'fail_if_full' || options.request.kind !== 'agent')
        )
          throw new AgentError('invalid_operation_admission');
        if (definition.resources?.serial || definition.resources?.slot)
          throw new AgentError('nested_resource_unsupported');
        const readAgentOperation = async () => {
          if (options.request.kind !== 'agent') return null;
          const prior = await this.options.store.getOperation({
            extensionId: extension.id,
            sessionId: scope.command.sessionId,
            key: options.key,
            subjectId: scope.command.subjectId,
            originStoreId: scope.command.originStoreId,
          });
          if (prior) {
            const command = await this.options.store.getCommand(prior.commandId);
            const request = command?.request;
            if (
              !request ||
              typeof request !== 'object' ||
              Array.isArray(request) ||
              request.kind !== 'operation.agent' ||
              request.parentExecutionId !== executionId ||
              request.configurationId !== options.request.configurationId ||
              canonicalJson(request.input as Json) !== canonicalJson(options.request.input) ||
              request.cancellation !== (options.cancellation ?? 'attached') ||
              (request.resultDelivery ?? null) !== (options.resultDelivery ?? null)
            )
              throw new AgentError('operation_conflict');
          }
          return prior;
        };
        const prior = await readAgentOperation();
        if (prior) return confirmStart(prior);
        if (options.request.kind === 'agent') {
          const session = await this.options.store.getSession(scope.command.sessionId);
          if (!session) throw new AgentError('child_parent_binding_unavailable');
          if (session.parentSessionId !== null)
            throw childPreparationFailure(new AgentError('child_agent_creation_denied'));
        }
        let agent:
          | Awaited<ReturnType<NonNullable<ExtensionHostOptions['resolveAgent']>>>
          | undefined;
        if (options.request.kind === 'agent') {
          try {
            agent = await this.options.resolveAgent?.(
              options.request.configurationId,
              scope,
              executionId,
              source,
            );
          } catch (error) {
            return confirmStart(await recoverAgentAdmission(error, readAgentOperation));
          }
        }
        try {
          if (
            admission === 'fail_if_full' ||
            (this.options.reserveChildCapacity && options.request.kind === 'agent')
          ) {
            if (!agent?.reserveForCreation) throw new AgentError('agent_admission_unavailable');
            try {
              await agent.reserveForCreation();
            } catch (error) {
              const original = await readAgentOperation();
              if (original) {
                await agent.disposeUnused();
                return confirmStart(original);
              }
              throw error;
            }
          }
          const kind = options.request.kind === 'agent' ? 'job' : options.request.kind;
          const child =
            agent?.definition ??
            (options.request.kind === 'job'
              ? (scope.bindings?.jobs ?? this.jobs).get(options.request.definitionId)
              : options.request.kind === 'tool'
                ? (scope.bindings?.tools ?? this.options.tools).get(options.request.definitionId)
                : undefined);
          if (
            !child ||
            (options.request.kind !== 'agent' &&
              child.version !== options.request.definitionVersion) ||
            !this.validator.compile(child.inputSchema)(options.request.input)
          )
            throw new AgentError('operation_definition_unavailable');
          const afterTurnAuthorization = options.continuation
            ? await (async () => {
                try {
                  return await this.options.authorizeAfterTurn?.(
                    scope,
                    executionId,
                    agent!.configuration,
                  );
                } catch (error) {
                  if (
                    !(error instanceof AgentError) ||
                    !['after_turn_not_authorized', 'after_turn_scope_unsupported'].includes(
                      error.code,
                    )
                  )
                    throw error;
                  return undefined;
                }
              })()
            : undefined;
          const ref = await this.options.store
            .ensureOperation({
              expectedStoreId: scope.command.originStoreId,
              owner: scope.owner,
              sessionId: scope.command.sessionId,
              extensionId: extension.id,
              originCommandId: scope.command.id,
              parentExecutionId: executionId,
              operationKey: options.key,
              request: options.request,
              ...(afterTurnAuthorization ? { afterTurnAuthorization } : {}),
              ...(options.continuation?.kind === 'agent_completion'
                ? { collaborationCompletion: true }
                : {}),

              cancellation: options.cancellation ?? 'attached',
              ...(options.resultDelivery ? { resultDelivery: options.resultDelivery } : {}),
              ...(agent ? { childConfiguration: agent.configuration } : {}),
              ...(options.planRecordKey ? { planRecordKey: options.planRecordKey } : {}),
            })
            .catch(async (error: unknown) => {
              if (options.continuation?.kind !== 'agent_completion') throw error;
              const original = await this.options.store
                .getOperation({
                  extensionId: extension.id,
                  sessionId: scope.command.sessionId,
                  key: options.key,
                  subjectId: scope.command.subjectId,
                  originStoreId: scope.command.originStoreId,
                })
                .catch(() => null);
              const command = original
                ? await this.options.store.getCommand(original.commandId).catch(() => null)
                : null;
              const request = command?.request as Record<string, Json> | undefined;
              if (
                !original ||
                !request ||
                request.parentExecutionId !== executionId ||
                request.configurationId !==
                  (options.request as { configurationId: string }).configurationId ||
                canonicalJson(request.input!) !== canonicalJson(options.request.input)
              )
                throw error;
              return original;
            });
          const plannedJob =
            ref.executionId &&
            kind === 'job' &&
            (await this.options.store.getExecution(ref.executionId))?.status === 'planned';
          if ((!ref.executionId || plannedJob) && !this.operations.has(ref.commandId)) {
            const releaseBinding = scope.bindings?.retain();
            const task = this.performOperation(
              ref,
              scope,
              executionId,
              source,
              child,
              kind,
            ).finally(async () => {
              try {
                await releaseBinding?.();
                await agent?.disposeUnused();
              } catch (error) {
                this.cleanupFailed = true;
                throw error;
              }
            });
            this.operations.set(ref.commandId, task);
            this.operationSessions.set(ref.commandId, scope.owner.sessionId);
            void task
              .finally(() => {
                this.operations.delete(ref.commandId);
                this.operationSessions.delete(ref.commandId);
                this.options.onActivity?.(scope.owner.sessionId);
              })
              .catch(() => {});
          } else await agent?.disposeUnused();
          return confirmStart(ref);
        } catch (error) {
          await agent?.disposeUnused();
          throw error;
        }
      },
      get,
      sendAgentInput: async (ref, input) => {
        this.options.assertAcceptingWork?.();
        scope.signal.throwIfAborted();
        if (input.mode === 'follow_up') {
          if (
            Object.keys(input).some(
              (key) =>
                !['mode', 'key', 'afterRunId', 'contextSelectionId', 'content'].includes(key),
            ) ||
            !/^[A-Za-z0-9_.-]{1,128}$/.test(input.key) ||
            !input.content ||
            new TextEncoder().encode(input.content).length > 1024 * 1024
          )
            throw new AgentError('invalid_agent_input');
          const view = await readAgent(ref);
          if (
            !view.run ||
            view.run.id !== input.afterRunId ||
            view.contextSelectionId !== input.contextSelectionId
          )
            throw new AgentError('input_target_changed');
          const previous = await this.options.store.getExecution(view.execution.id);
          const configurationId = previous?.childConfiguration?.id;
          if (!configurationId) throw new AgentError('operation_unverifiable');
          const prepared: Json = {
            content: canonicalJson({
              kind: 'agent_message',
              sourceSessionId: scope.command.sessionId,
              sourceExecutionId: executionId,
              carrierExecutionId: view.execution.id,
              content: input.content,
            }),
          };
          const prior = await this.options.store.getOperation({
            extensionId: extension.id,
            sessionId: scope.command.sessionId,
            key: input.key,
            subjectId: scope.command.subjectId,
            originStoreId: scope.command.originStoreId,
          });
          if (prior) {
            const command = await this.options.store.getCommand(prior.commandId);
            const request = command?.request;
            if (
              !request ||
              typeof request !== 'object' ||
              Array.isArray(request) ||
              request.kind !== 'operation.agent' ||
              request.parentExecutionId !== executionId ||
              request.configurationId !== configurationId ||
              canonicalJson(request.input as Json) !== canonicalJson(prepared) ||
              canonicalJson(request.followUp as Json) !==
                canonicalJson({
                  previousCommandId: ref.commandId,
                  previousExecutionId: view.execution.id,
                  childSessionId: view.childSessionId,
                  afterRunId: input.afterRunId,
                  contextSelectionId: input.contextSelectionId,
                })
            )
              throw new AgentError('operation_conflict');
            return {
              commandId: prior.commandId,
              status: command!.status,
              receipt: { ref: prior } as unknown as Json,
            };
          }

          const agent = await this.options.resolveAgent?.(
            configurationId,
            scope,
            executionId,
            source,
            { executionId: view.execution.id, afterRunId: input.afterRunId },
          );
          if (!agent) throw new AgentError('child_configuration_unavailable');
          try {
            if (!this.validator.compile(agent.definition.inputSchema)(prepared))
              throw new AgentError('operation_definition_unavailable');
            if (this.options.reserveChildCapacity) {
              if (!agent.reserveForCreation) throw new AgentError('agent_admission_unavailable');
              await agent.reserveForCreation();
            }

            const next = await this.options.store.ensureAgentFollowUp({
              expectedStoreId: scope.command.originStoreId,
              owner: scope.owner,
              sessionId: scope.command.sessionId,
              extensionId: extension.id,
              originCommandId: scope.command.id,
              parentExecutionId: executionId,
              operationKey: input.key,
              request: { kind: 'agent', configurationId, input: prepared },
              cancellation: 'detached',
              childConfiguration: agent.configuration,

              previous: ref,
              afterRunId: input.afterRunId,
              contextSelectionId: input.contextSelectionId,
            });
            const planned =
              next.executionId &&
              (await this.options.store.getExecution(next.executionId))?.status === 'planned';
            if (planned && !this.operations.has(next.commandId)) {
              const release = scope.bindings?.retain();
              const task = this.performOperation(
                next,
                scope,
                executionId,
                source,
                agent.definition,
                'job',
              ).finally(async () => {
                try {
                  await release?.();
                  await agent.disposeUnused();
                } catch (error) {
                  this.cleanupFailed = true;
                  throw error;
                }
              });
              this.operations.set(next.commandId, task);
              this.operationSessions.set(next.commandId, scope.owner.sessionId);
              void task
                .finally(() => {
                  this.operations.delete(next.commandId);
                  this.operationSessions.delete(next.commandId);
                  this.options.onActivity?.(scope.owner.sessionId);
                })
                .catch(() => {});
            } else await agent.disposeUnused();
            return {
              commandId: next.commandId,
              status: 'applied',
              receipt: { ref: next } as unknown as Json,
            };
          } catch (error) {
            await agent.disposeUnused();
            throw error;
          }
        }
        if (
          input.mode !== 'steer' ||
          Object.keys(input).some(
            (key) => !['mode', 'key', 'targetRunId', 'contextSelectionId', 'content'].includes(key),
          )
        )
          throw new AgentError('invalid_agent_input');
        await get(ref);
        const commandId = `agent-input-${await semanticDigest({ storeId: scope.command.originStoreId, sessionId: scope.command.sessionId, extensionId: extension.id, key: input.key })}`;
        const command = await this.options.store.acceptAgentInput({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          sessionId: scope.command.sessionId,
          extensionId: extension.id,
          originCommandId: scope.command.id,
          parentExecutionId: executionId,
          commandId,
          ref,
          key: input.key,
          targetRunId: input.targetRunId,
          contextSelectionId: input.contextSelectionId,
          content: input.content,
        });
        return { commandId: command.id, status: command.status, receipt: command.receipt };
      },
      readAgent,
      readAgentMessageTarget: (target) =>
        this.options.store.readAgentMessageTarget({
          expectedStoreId: scope.command.originStoreId,
          sourceExecutionId: executionId,
          extensionId: extension.id,
          subjectId: scope.command.subjectId,
          target,
        }),
      sendAgentMessage: async (target, input) => {
        this.options.assertAcceptingWork?.();
        scope.signal.throwIfAborted();
        if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
        if (
          !input ||
          Object.keys(input).some(
            (key) => !['key', 'content', 'contextSelectionId', 'targetRunId'].includes(key),
          ) ||
          !/^[A-Za-z0-9_.-]{1,128}$/.test(input.key) ||
          typeof input.content !== 'string' ||
          !input.content.trim() ||
          Buffer.byteLength(input.content) > 1048576
        )
          throw new AgentError('invalid_agent_message');
        let targetSessionId: string;
        let targetCarrierExecutionId: string | undefined;
        if (target === 'parent') {
          const current = await this.options.store.getSession(scope.command.sessionId);
          if (!current?.parentSessionId) throw new AgentError('agent_message_relation_invalid');
          targetSessionId = current.parentSessionId;
        } else {
          if (target.extensionId !== extension.id || target.sessionId !== scope.command.sessionId)
            throw new AgentError('permission_denied');
          const actual = await this.options.store.getAgentSummary({
            expectedStoreId: scope.command.originStoreId,
            subjectId: scope.command.subjectId,
            ref: target,
          });
          targetSessionId = actual.childSessionId;
          targetCarrierExecutionId = actual.executionId;
        }
        const commandId = `agent-mail-${await semanticDigest({ storeId: scope.command.originStoreId, sessionId: scope.command.sessionId, extensionId: extension.id, key: input.key })}`;
        const body = await this.options.artifacts.publish({
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          subjectId: scope.command.subjectId,
          refId: commandId,
          scope: { kind: 'execution', id: executionId },
          mediaType: 'text/plain; charset=utf-8',
          content: new TextEncoder().encode(input.content),
        });
        const command = await this.options.store.queueAgentMessage({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          commandId,
          originCommandId: scope.command.id,
          sourceExecutionId: executionId,
          extensionId: extension.id,
          key: input.key,
          targetSessionId,
          ...(targetCarrierExecutionId === undefined ? {} : { targetCarrierExecutionId }),
          contextSelectionId: input.contextSelectionId,
          ...(input.targetRunId === undefined ? {} : { targetRunId: input.targetRunId }),
          body,
        });
        return { commandId: command.id, status: command.status, receipt: command.receipt };
      },
      sendStableAgentMessage: async (target, content) => {
        this.options.assertAcceptingWork?.();
        scope.signal.throwIfAborted();
        if (
          !this.options.artifacts ||
          typeof content !== 'string' ||
          !content.trim() ||
          Buffer.byteLength(content) > 1048576
        )
          throw new AgentError('invalid_agent_message');
        const commandId = `agent-mail-${await semanticDigest({
          storeId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          executionId,
          extensionId: extension.id,
        })}`;
        const prior = await this.options.store.getCommand(commandId);
        if (prior) {
          const body = prior.request as Record<string, Json>;
          const artifact = body.body as Record<string, Json>;
          if (
            body.stableTarget !== target ||
            artifact.hash !== createHash('sha256').update(content).digest('hex')
          )
            throw new AgentError('operation_conflict');
          return;
        }
        // The Store verifies the sender's child carrier before publishing to its parent.
        if (isAgentMessageTaskTool(binding) && target !== 'parent')
          throw new AgentError('agent_message_relation_invalid');
        let ref: OperationRef | 'parent' = 'parent';
        let recipientSeq: string | undefined;
        if (target !== 'parent') {
          const page = await this.options.store.listStableAgents({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
            agentIds: [target],
          });
          const recipient = page.items[0];
          if (!recipient) throw new AgentError('agent_unavailable');
          ref = recipient.ref;
          recipientSeq = recipient.seq;
        }
        const selected = await this.options.store.readAgentMessageTarget({
          expectedStoreId: scope.command.originStoreId,
          sourceExecutionId: executionId,
          extensionId: extension.id,
          subjectId: scope.command.subjectId,
          target: ref,
          ...(recipientSeq && extension.id === 'builtin.task' ? { recipientDisplay: true } : {}),
        });
        const body = await this.options.artifacts.publish({
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          subjectId: scope.command.subjectId,
          refId: commandId,
          scope: { kind: 'execution', id: executionId },
          mediaType: 'text/plain; charset=utf-8',
          content: new TextEncoder().encode(content),
        });
        await this.options.store
          .queueAgentMessage({
            expectedStoreId: scope.command.originStoreId,
            owner: scope.owner,
            commandId,
            originCommandId: scope.command.id,
            sourceExecutionId: executionId,
            extensionId: extension.id,
            key: commandId,
            targetSessionId: selected.sessionId,
            contextSelectionId: selected.contextSelectionId,
            ...(ref === 'parent' ? {} : { targetCarrierExecutionId: ref.executionId! }),
            ...(ref === 'parent' || selected.targetRunId === null
              ? {}
              : { targetRunId: selected.targetRunId }),
            stableTarget: target,
            body,
          })
          .catch(async (error: unknown) => {
            const original = await this.options.store.getCommand(commandId).catch(() => null);
            const request = original?.request as Record<string, Json> | undefined;
            if (
              !original ||
              !request ||
              request.stableTarget !== target ||
              request.sourceExecutionId !== executionId ||
              canonicalJson(request.body!) !== canonicalJson(body as unknown as Json)
            )
              throw error;
            return original;
          });
        return recipientSeq && selected.recipient
          ? { ...selected.recipient, seq: recipientSeq }
          : undefined;
      },
      listAgentMessages: async (options = {}) => {
        if (Object.keys(options).some((key) => !['afterSeq', 'upperSeq', 'limit'].includes(key)))
          throw new AgentError('invalid_mail_cursor');
        const page = await this.options.store.listAgentMessages({
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          subjectId: scope.command.subjectId,
          ...options,
        });
        return { ...page, items: page.items.map(({ body: _body, ...item }) => item) };
      },
      waitAgentMessages: async (options = {}) => {
        if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
        const timeout = options.timeoutMs ?? 30000;
        if (
          !Number.isInteger(timeout) ||
          timeout < 0 ||
          timeout > 30000 ||
          Object.keys(options).some((key) => !['afterSeq', 'timeoutMs', 'signal'].includes(key))
        )
          throw new AgentError('invalid_wait_timeout');
        const current = await this.options.store.getExecution(executionId);
        const run = current?.runId ? await this.options.store.getRun(current.runId) : null;
        const signal = options.signal
          ? AbortSignal.any([scope.signal, options.signal])
          : scope.signal;
        const deadline = Math.min(Date.now() + timeout, run?.deadlineAt ?? Number.MAX_SAFE_INTEGER);
        let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
        for (;;) {
          signal.throwIfAborted();
          const page = await this.options.store.listAgentMessages({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            subjectId: scope.command.subjectId,
            afterSeq: options.afterSeq ?? '0',
            confirmedOnly: true,
            limit: 100,
          });
          const ready = page.items.filter((mail) => ['accepted', 'received'].includes(mail.state));
          if (ready.length)
            return {
              reason: 'mail' as const,
              messageIds: ready.map((mail) => mail.id),
              highWaterSeq: page.highWaterSeq,
            };
          if (Date.now() >= deadline)
            return {
              reason: 'timeout' as const,
              messageIds: [],
              highWaterSeq: page.highWaterSeq,
            };
          const events = await this.options.waitForChange(cursor, signal, deadline - Date.now());
          if (events.length) cursor = events.at(-1)!.cursor;
          for (const event of events) {
            if (event.sessionId !== scope.command.sessionId) continue;
            if (event.type === 'agent.message_ready') {
              const mail = await this.options.store.getAgentMessage({
                expectedStoreId: scope.command.originStoreId,
                sessionId: scope.command.sessionId,
                subjectId: scope.command.subjectId,
                messageId: event.objectId,
              });
              if (
                mail?.targetSessionId === scope.command.sessionId &&
                ['accepted', 'received'].includes(mail.state)
              )
                return {
                  reason: 'mail' as const,
                  messageIds: [mail.id],
                  highWaterSeq:
                    BigInt(mail.seq) > BigInt(page.highWaterSeq) ? mail.seq : page.highWaterSeq,
                };
            }
            if (event.type === 'command.accepted' && run) {
              const input = await this.options.store.getCommand(event.objectId);
              const request = input?.request;
              if (
                request &&
                typeof request === 'object' &&
                !Array.isArray(request) &&
                (request.kind === 'input.steer' || request.kind === 'result.include') &&
                request.targetRunId === run.id
              )
                return {
                  reason: 'input' as const,
                  messageIds: [],
                  highWaterSeq: page.highWaterSeq,
                };
            }
            if (event.type === 'interaction.requested' || event.type === 'interaction.created')
              return {
                reason: 'interaction' as const,
                messageIds: [],
                highWaterSeq: page.highWaterSeq,
              };
          }
        }
      },
      getAgentRef: async (key) => {
        if (!/^[A-Za-z0-9_.-]{1,128}$/.test(key)) throw new AgentError('invalid_operation_key');
        const actual = await this.options.store.getOperation({
          extensionId: extension.id,
          sessionId: scope.command.sessionId,
          key,
          originStoreId: scope.command.originStoreId,
          subjectId: scope.command.subjectId,
        });
        if (actual)
          await this.options.store.getAgentSummary({
            expectedStoreId: scope.command.originStoreId,
            ref: actual,
            subjectId: scope.command.subjectId,
          });
        return actual;
      },
      readAgentTargets: (options) =>
        this.options.store.readAgentTargets({
          ...options,
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          extensionId: extension.id,
          subjectId: scope.command.subjectId,
        }),
      listStableAgents: async (options = {}) => {
        const page = await this.options.store.listStableAgents({
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          extensionId: extension.id,
          subjectId: scope.command.subjectId,
          callerRootWorkCommandId: scope.command.rootWorkCommandId,
          callerRootWorkSeq: scope.command.rootWorkSeq,
          ...options,
        });
        // The builtin directory consumes persisted status and work identities.
        if (
          extension.id === 'builtin.task' &&
          definition.id === 'task.list' &&
          definition.version === '1'
        )
          return page;
        for (const item of page.items) {
          if (!item.lastResultSource) continue;
          const result = JSON.parse(item.lastResultSource.content) as {
            content?: string;
            modelContent?: { kind: string; encoding: string; reference: ArtifactRef };
          } | null;
          const body = result?.modelContent;
          if (body) {
            const reference = body.reference;
            const sourceExecution =
              reference?.scope?.kind === 'execution'
                ? await this.options.store.getExecution(reference.scope.id)
                : null;
            if (
              !this.options.artifacts ||
              body.kind !== 'artifact' ||
              body.encoding !== 'utf-8' ||
              !sourceExecution ||
              sourceExecution.originStoreId !== scope.command.originStoreId ||
              sourceExecution.sessionId !== scope.command.sessionId ||
              sourceExecution.childSessionId !== item.agentId ||
              !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
                sourceExecution.status,
              )
            )
              throw new AgentError('task_result_unverifiable');
            const bytes = await this.options.artifacts.read({
              expectedStoreId: scope.command.originStoreId,
              refId: reference.id,
              sessionId: scope.command.sessionId,
              subjectId: scope.command.subjectId,
              scope: reference.scope!,
              signal: scope.signal,
            });
            if (String(bytes.byteLength) !== reference.size)
              throw new AgentError('task_result_unverifiable');
            item.lastResultSource = {
              content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
            };
          } else if (typeof result?.content === 'string')
            item.lastResultSource = { content: result.content };
        }
        return page;
      },
      applyAgentCommand: async (input) => {
        this.options.assertAcceptingWork?.();
        scope.signal.throwIfAborted();
        const immediate = input.kind === 'follow_up' && isAgentFollowUpTaskTool(binding);
        const confirmReceipt = async (
          receipt: AgentCommandReceipt,
        ): Promise<AgentCommandReceipt> => {
          if (!immediate || receipt.mode !== 'new_turn') return receipt;
          await confirmAgentStart(receipt.ref);
          return { ...receipt, state: 'running' };
        };
        const commandId = await agentControlCommandId(
          scope.command.originStoreId,
          scope.command.sessionId,
          executionId,
          extension.id,
        );
        // Recovery reads the original immutable receipt before resolving any current target.
        const readAgentCommand = async () => {
          const prior = await this.options.store.getCommand(commandId);
          if (prior) {
            const body = prior.request as Record<string, Json>;
            if (
              body.action !== input.kind ||
              body.agentId !== input.agentId ||
              body.content !== (input.content ?? null) ||
              canonicalJson(body.expectedWork ?? null) !==
                canonicalJson((input.expectedWork ?? null) as unknown as Json) ||
              body.sourceExecutionId !== executionId
            )
              throw new AgentError('operation_conflict');
          }
          return prior;
        };
        const prior = await readAgentCommand();
        if (prior) return confirmReceipt(prior.receipt as unknown as AgentCommandReceipt);
        if (immediate) {
          const session = await this.options.store.getSession(scope.command.sessionId);
          if (session?.parentSessionId !== null) throw new AgentError('permission_denied');
        }
        const page = await this.options.store.listStableAgents({
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          extensionId: extension.id,
          subjectId: scope.command.subjectId,
          agentIds: [input.agentId],
        });
        const observed = page.items[0];
        if (!observed) throw new AgentError('agent_unavailable');
        const sourceOperation = await this.options.store.getExecution(observed.ref.executionId!);
        if (!sourceOperation?.childConfiguration) throw new AgentError('operation_unverifiable');
        const observedWork = immediate
          ? { ref: observed.ref, runId: observed.runId, active: observed.state !== 'idle' }
          : undefined;
        let agent:
          | Awaited<ReturnType<NonNullable<ExtensionHostOptions['resolveAgent']>>>
          | undefined;
        let prepareTurn =
          input.kind === 'follow_up' &&
          (observed.state === 'idle' || (!immediate && observed.runId !== null));
        try {
          for (;;) {
            if (prepareTurn) {
              try {
                agent = await this.options.resolveAgent?.(
                  observed.configurationId,
                  scope,
                  executionId,
                  source,
                  observed.runId
                    ? { executionId: observed.ref.executionId!, afterRunId: observed.runId }
                    : undefined,
                  sourceOperation.id,
                );
              } catch (error) {
                const original = await recoverAgentAdmission(error, readAgentCommand);
                return confirmReceipt(original.receipt as unknown as AgentCommandReceipt);
              }
            }
            let afterTurnAuthorization:
              | import('../../storage/types').AfterTurnAuthorization
              | undefined;
            if (agent && this.options.authorizeAfterTurn) {
              try {
                afterTurnAuthorization = await this.options.authorizeAfterTurn(
                  scope,
                  executionId,
                  agent.configuration,
                );
              } catch (error) {
                if (
                  !(error instanceof AgentError) ||
                  !['after_turn_not_authorized', 'after_turn_scope_unsupported'].includes(
                    error.code,
                  )
                )
                  throw error;
              }
            }
            if (agent && this.options.reserveChildCapacity) {
              if (!agent.reserveForCreation) throw new AgentError('agent_admission_unavailable');
              try {
                await agent.reserveForCreation();
              } catch (error) {
                const original = await readAgentCommand();
                if (!original) throw error;
                await agent.disposeUnused();
                return confirmReceipt(original.receipt as unknown as AgentCommandReceipt);
              }
            }
            let command: Awaited<ReturnType<Store['applyAgentCommand']>>;
            try {
              command = await this.options.store.applyAgentCommand({
                expectedStoreId: scope.command.originStoreId,
                owner: scope.owner,
                sessionId: scope.command.sessionId,
                extensionId: extension.id,
                originCommandId: scope.command.id,
                parentExecutionId: executionId,
                commandId,
                operationKey: commandId,
                agentId: input.agentId,
                kind: input.kind,
                ...(input.expectedWork ? { expectedWork: input.expectedWork } : {}),
                ...(observedWork ? { observedWork } : {}),
                newTurnPrepared: agent !== undefined,
                ...(input.content === undefined ? {} : { content: input.content }),
                request: {
                  kind: 'agent',
                  configurationId: observed.configurationId,
                  input: { content: input.content ?? '' },
                },
                childConfiguration: agent?.configuration ?? sourceOperation.childConfiguration,
                cancellation: 'attached',
                collaborationCompletion: true,
                ...(afterTurnAuthorization ? { afterTurnAuthorization } : {}),
              });
            } catch (error) {
              const original = await readAgentCommand();
              if (original) {
                const receipt = original.receipt as unknown as AgentCommandReceipt;
                command = { receipt, start: receipt.mode === 'new_turn' };
              } else if (immediate && !prepareTurn && error instanceof AgentError) {
                if (error.code === 'agent_target_settling') {
                  const predecessor = await waitForAgent(observed.ref, () => false);
                  if (predecessor.execution.status === 'outcome_unknown')
                    throw new AgentError('operation_needs_review');
                  if (predecessor.execution.status !== 'succeeded')
                    throw new AgentError('input_target_stopped');
                } else if (error.code !== 'agent_target_needs_preparation') throw error;
                prepareTurn = true;
                continue;
              } else throw error;
            }
            if (command.start) {
              const ref = command.receipt.ref;
              const planned = await this.options.store.getExecution(ref.executionId!);
              if (planned?.status === 'planned' && !this.operations.has(ref.commandId)) {
                if (!agent) throw new AgentError('child_configuration_unavailable');
                const child = agent;
                const release = scope.bindings?.retain();
                const task = this.performOperation(
                  ref,
                  scope,
                  executionId,
                  source,
                  child.definition,
                  'job',
                ).finally(async () => {
                  await release?.();
                  await child.disposeUnused();
                });
                agent = undefined;
                this.operations.set(ref.commandId, task);
                this.operationSessions.set(ref.commandId, scope.owner.sessionId);
                void task
                  .finally(() => {
                    this.operations.delete(ref.commandId);
                    this.operationSessions.delete(ref.commandId);
                    this.options.onActivity?.(scope.owner.sessionId);
                  })
                  .catch(() => {});
              }
            }
            await agent?.disposeUnused();
            return confirmReceipt(command.receipt);
          }
        } catch (error) {
          await agent?.disposeUnused();
          throw error;
        }
      },
      waitAgentEvents: async (options = {}) => {
        const builtinWait = isRootAgentObservationTaskTool({
          extensionId: extension.id,
          id: definition.id,
          version: definition.version,
        });
        if (builtinWait) {
          const session = await this.options.store.getSession(scope.command.sessionId);
          if (!session || session.parentSessionId !== null)
            throw new AgentError('permission_denied');
        }
        if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
        const duration = options.waitMs;
        if (
          duration !== undefined &&
          duration !== null &&
          (!Number.isSafeInteger(duration) || duration < 0)
        )
          throw new AgentError('invalid_wait_timeout');
        const current = await this.options.store.getExecution(executionId);
        const run = current?.runId ? await this.options.store.getRun(current.runId) : null;
        const waitForAll = options.waitForAll === true;
        if (
          waitForAll &&
          (!builtinWait || !run || options.workRefs?.length === 0 || options.afterSeq !== undefined)
        )
          throw new AgentError('invalid_request');
        const targets =
          options.workRefs ??
          (waitForAll
            ? await this.options.store.listRunAgentWaitRefs({
                expectedStoreId: scope.command.originStoreId,
                sessionId: scope.command.sessionId,
                subjectId: scope.command.subjectId,
                executionId,
              })
            : undefined);
        let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
        if (waitForAll && targets?.length === 0)
          return { reason: 'completed', events: [], dispatches: [], nextSeq: cursor };
        const observation =
          builtinWait && options.afterSeq === undefined && run
            ? {
                contextSelectionId: run.contextSelectionId,
                targets: targets?.map((ref) => {
                  if (!ref.executionId || !ref.childSessionId)
                    throw new AgentError('invalid_agent_work_reference');
                  return { executionId: ref.executionId, childSessionId: ref.childSessionId };
                }),
              }
            : undefined;
        const observationEnd =
          duration === null ||
          duration === undefined ||
          duration > Number.MAX_SAFE_INTEGER - Date.now()
            ? Number.MAX_SAFE_INTEGER
            : Date.now() + duration;
        const deadline = Math.min(observationEnd, run?.deadlineAt ?? Number.MAX_SAFE_INTEGER);
        const callerSession = await this.options.store.getSession(scope.command.sessionId);
        const humanScope =
          !waitForAll && callerSession?.parentSessionId === null
            ? {
                expectedStoreId: scope.command.originStoreId,
                sessionId: scope.command.sessionId,
                subjectId: scope.command.subjectId,
              }
            : null;
        const initialHuman = humanScope
          ? await this.options.store.readHumanWorkState(humanScope)
          : null;
        let afterSeq = options.afterSeq;
        let historyGap = false;
        let ready: 'completed' | 'events' | undefined;
        let dispatches: { ref: OperationRef; status: PublicExecution['status'] }[] | undefined;
        const completions: AgentMailboxEvent[] = [];
        for (;;) {
          scope.signal.throwIfAborted();
          const page = await this.options.store.listAgentEvents({
            expectedStoreId: scope.command.originStoreId,
            sessionId: scope.command.sessionId,
            extensionId: extension.id,
            subjectId: scope.command.subjectId,
            ...(afterSeq === undefined ? {} : { afterSeq }),
            ...(observation ? { observation } : {}),
          });
          afterSeq = page.nextSeq;
          historyGap ||= page.historyGap === true;
          const events =
            targets && !observation
              ? page.events.filter((event) =>
                  targets.some((ref) =>
                    event.kind === 'completed'
                      ? event.workRef?.executionId === ref.executionId
                      : event.agentId === ref.childSessionId,
                  ),
                )
              : page.events;
          const finishObservation = (
            reason: 'events' | 'completed' | 'input' | 'timeout' | 'message',
          ) => ({
            reason,
            events: waitForAll ? completions : events,
            nextSeq: page.nextSeq,
            ...(dispatches ? { dispatches } : {}),
            ...(page.observation ? { observation: page.observation } : {}),
            ...(historyGap ? { historyGap: true as const } : {}),
          });
          if (waitForAll) {
            completions.push(...events.filter((event) => event.kind === 'completed'));
            if (ready) {
              if (page.events.length) continue;
              return finishObservation(ready);
            }
          } else {
            if (events.length) return finishObservation('events');
            if (ready) return finishObservation(ready);
          }
          if (targets) {
            const selected = await Promise.all(
              targets.map(async (ref) => ({
                ref,
                status: (await readAgent(ref)).execution.status,
              })),
            );
            if (waitForAll) dispatches = selected;
            if (
              waitForAll &&
              selected.some(({ status }) => status !== 'succeeded' && terminal.has(status))
            )
              ready = 'events';
            else if (selected.every(({ status }) => terminal.has(status))) ready = 'completed';
          } else if (duration !== 0) {
            let directoryAfter: string | undefined;
            let directoryUpper: string | undefined;
            let active = false;
            do {
              scope.signal.throwIfAborted();
              const directory = await this.options.store.listStableAgents({
                expectedStoreId: scope.command.originStoreId,
                sessionId: scope.command.sessionId,
                extensionId: extension.id,
                subjectId: scope.command.subjectId,
                ...(directoryAfter === undefined ? {} : { afterSeq: directoryAfter }),
                ...(directoryUpper === undefined ? {} : { upperSeq: directoryUpper }),
              });
              directoryUpper = directory.upperSeq;
              active = directory.items.some((item) => item.state !== 'idle');
              directoryAfter = directory.nextAfterSeq ?? undefined;
            } while (!active && directoryAfter !== undefined);
            if (!active) ready = 'completed';
          }
          if (ready) {
            if (!observation) return finishObservation(ready);
            // A completion can commit between the event read and the status check.
            continue;
          }
          if (run) {
            const [inputs, human] = await Promise.all([
              this.options.store.listPendingInputs({
                expectedStoreId: scope.command.originStoreId,
                sessionId: scope.command.sessionId,
                kind: 'input.steer',
                targetRunId: run.id,
                limit: 1,
              }),
              humanScope
                ? this.options.store.readHumanWorkState(humanScope)
                : Promise.resolve(null),
            ]);
            const latest = human?.latestInputCommandId
              ? await this.options.store.getCommand(human.latestInputCommandId)
              : null;
            const receipt = latest?.receipt as Record<string, Json> | null;
            if (
              inputs.commands.length ||
              human?.pendingInputIds.length ||
              receipt?.applicationState === 'queued' ||
              (human &&
                initialHuman &&
                (human.latestInputCommandId !== initialHuman.latestInputCommandId ||
                  human.controlRevision !== initialHuman.controlRevision))
            )
              return finishObservation('input');
            if (waitForAll) {
              // Use the receiver's pending-mail scope. Completion mail belongs to the
              // original dispatch and must not wake the model on a partial success.
              let mailAfter: string | undefined;
              let mailUpper: string | undefined;
              do {
                scope.signal.throwIfAborted();
                const mail = await this.options.store.listAgentMessages({
                  expectedStoreId: scope.command.originStoreId,
                  sessionId: scope.command.sessionId,
                  subjectId: scope.command.subjectId,
                  runId: run.id,
                  pendingOnly: true,
                  ...(mailAfter === undefined ? {} : { afterSeq: mailAfter }),
                  ...(mailUpper === undefined ? {} : { upperSeq: mailUpper }),
                });
                if (mail.items.some((item) => item.kind === 'message' && item.state === 'accepted'))
                  return finishObservation('message');
                mailAfter = mail.nextAfterSeq ?? undefined;
                mailUpper = mail.upperSeq;
              } while (mailAfter !== undefined);
            }
          }
          if (Date.now() >= deadline) return finishObservation('timeout');
          if (page.events.length) continue;
          // Streaming text cannot complete a dispatch or deliver mail. Keep the
          // original recheck deadline even under continuous streaming.
          const recheckAt = Math.min(deadline, Date.now() + 30000);
          let updates: Awaited<ReturnType<NonNullable<ExtensionHostOptions['waitForChange']>>>;
          do {
            updates = await this.options.waitForChange(
              cursor,
              scope.signal,
              recheckAt - Date.now(),
            );
            if (!updates.length) break;
            const previous = BigInt(cursor);
            cursor = updates.at(-1)!.cursor;
            if (
              !updates.every(
                (event, index) =>
                  event.type === 'message.updated' &&
                  BigInt(event.cursor) === previous + BigInt(index + 1),
              )
            )
              break;
          } while (Date.now() < recheckAt);
          for (const event of updates) {
            if (event.sessionId !== scope.command.sessionId) continue;
            if (!waitForAll && event.type === 'human.input_registered')
              return finishObservation('input');
            if (event.type !== 'command.accepted') continue;
            const command = await this.options.store.getCommand(event.objectId);
            const body = command?.request as Record<string, Json> | undefined;
            if (
              body &&
              (body.kind === 'input.steer' || body.kind === 'result.include') &&
              body.targetRunId === run?.id
            )
              return finishObservation('input');
          }
        }
      },
      listAgents: async (options = {}) => {
        if (Object.keys(options).some((key) => !['afterSeq', 'upperSeq', 'limit'].includes(key)))
          throw new AgentError('invalid_agent_page');
        return this.options.store.listAgentSummaries({
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          extensionId: extension.id,
          subjectId: scope.command.subjectId,
          ...options,
        });
      },
      interruptAgent: async (ref, input) => {
        scope.signal.throwIfAborted();
        if (
          Object.keys(input).some((key) => !['commandId', 'targetRunId'].includes(key)) ||
          !/^[A-Za-z0-9_.-]{1,128}$/.test(input.commandId) ||
          !input.targetRunId
        )
          throw new AgentError('invalid_agent_interrupt');
        if (ref.extensionId !== extension.id || ref.sessionId !== scope.command.sessionId)
          throw new AgentError('permission_denied');
        const view = await this.options.store.getAgentSummary({
          expectedStoreId: scope.command.originStoreId,
          ref,
          subjectId: scope.command.subjectId,
        });
        if (!view.run || view.run.id !== input.targetRunId)
          throw new AgentError('input_target_changed');
        const command = await this.options.store.interruptAgent({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          sessionId: scope.command.sessionId,
          extensionId: extension.id,
          originCommandId: scope.command.id,
          parentExecutionId: executionId,
          ref,
          commandId: input.commandId,
          targetRunId: input.targetRunId,
        });
        return { commandId: command.id, status: command.status, receipt: command.receipt };
      },
      readOutput: async (ref, options = {}) => (await readOutput(ref, options)).page,
      waitForOutput: async (ref, { timeoutMs, listening, ...options }) => {
        const shellRead = extension.id === 'builtin.shell' && definition.id === 'shell.read';
        if (
          timeoutMs === undefined
            ? !shellRead
            : !Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > observationSliceMs
        )
          throw new AgentError('invalid_wait_timeout');
        const signal = scope.signal;
        signal.throwIfAborted();
        if (timeoutMs === 0) return readOutput(ref, options);
        const startedAt = Date.now();
        const origin = await this.options.store.getExecution(executionId);
        const run = origin?.runId ? await this.options.store.getRun(origin.runId) : null;
        const deadline = Math.min(startedAt + (timeoutMs ?? Infinity), run?.deadlineAt ?? Infinity);
        if (shellRead) {
          const snapshot = await readOutput(ref, options);
          if (terminal.has(snapshot.execution.status)) return snapshot;
          const job = await this.options.store.getExecution(snapshot.execution.id);
          const access = (job?.input as { access?: { service?: string; network?: string } } | null)
            ?.access;
          // Managed previews publish their first output only after binding.
          // A previously delivered address must not turn into a wait for exit.
          if (access?.service || access?.network === 'preview') {
            if (options.afterSeq !== '0' && timeoutMs === undefined) return snapshot;
          } else {
            const parent =
              listening && job?.parentExecutionId
                ? await this.options.store.getExecution(job.parentExecutionId)
                : null;
            const background =
              (parent?.input as { background?: boolean } | null)?.background === true;
            await observeShell(
              waitAny,
              ref,
              signal,
              timeoutMs,
              deadline,
              background ? listening : undefined,
            );
            signal.throwIfAborted();
            return readOutput(ref, options);
          }
        }
        // Snapshot after the change cursor to include writes between the read and wait.
        let cursor = (await this.options.store.getMetadata()).lastChangeCursor;
        for (;;) {
          signal.throwIfAborted();
          const snapshot = await readOutput(ref, options);
          signal.throwIfAborted();
          if (
            snapshot.page.items.length ||
            terminal.has(snapshot.execution.status) ||
            Date.now() >= deadline ||
            (shellRead && run && (await hasPendingInput(run)))
          )
            return snapshot;
          if (!this.options.waitForChange) throw new AgentError('wait_unavailable');
          while (Date.now() < deadline) {
            const events = await this.options.waitForChange(
              cursor,
              signal,
              Math.min(observationSliceMs, Math.max(0, deadline - Date.now())),
            );
            const latest = events.at(-1);
            if (!latest) {
              cursor = (await this.options.store.getMetadata()).lastChangeCursor;
              break;
            }
            cursor = latest.cursor;
            if (
              events.some(
                ({ sessionId, objectId, type }) =>
                  sessionId === ref.sessionId &&
                  (objectId === ref.executionId || (shellRead && type !== 'execution.output')),
              )
            )
              break;
          }
        }
      },
      cancel: async (ref, options = {}) => {
        await get(ref);
        await this.options.store.cancelCommand({
          expectedStoreId: scope.command.originStoreId,
          sessionId: scope.command.sessionId,
          commandId: options.commandId ?? crypto.randomUUID(),
          targetCommandId: ref.commandId,
          subjectId: scope.command.subjectId,
        });
      },
      waitAny,
      wait: async (ref, options = {}) => {
        const timeout = options.timeoutMs ?? 10000;
        if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 30000)
          throw new AgentError('invalid_wait_timeout');
        const deadline = Date.now() + timeout;
        for (;;) {
          const result = await waitAny(
            [ref],
            {
              ...options,
              timeoutMs: Math.max(0, Math.min(30000, deadline - Date.now())),
            },
            false,
          );
          if (result.reason === 'terminal') return result.executions[0]!;
          if (result.reason === 'timeout' || Date.now() >= deadline)
            throw new AgentError('wait_timeout');
          // Single-target wait keeps its terminal contract. Accepted input stays in the
          // ledger for the calling Tool's next safe boundary; it does not imply that
          // this already-dispatched Tool or its child has stopped. The absolute
          // deadline is retained across input and human-interaction wake-ups.
        }
      },
    } as OutputOperations,
  };
}
