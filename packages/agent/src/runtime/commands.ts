import { createHash } from 'node:crypto';
import { isBrowserOrchestrator } from '../browser-tool-identity';
import {
  browserContinuationSource,
  interruptsBrowserContinuation,
  isBrowserRevocation,
} from '../execution/host-control';
import { inputImages, validInputImage } from '../input-images';
import { canonicalJson } from '../json';
import type { AcceptCommandInput } from '../storage/port';
import {
  AgentError,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
  type RunRecord,
} from '../storage/types';
import type { AgentRuntime } from './core';

export async function resolveInputImages(
  this: AgentRuntime,
  images: readonly import('../storage/types').InputImage[],
  sessionId: string,
  subjectId: string | undefined,
  storeId: string,
  signal?: AbortSignal,
): Promise<import('@kite-ai/ai').ModelImage[]> {
  const result: import('@kite-ai/ai').ModelImage[] = [];
  for (const image of inputImages(images)) {
    if (
      image.reference.sessionId !== sessionId ||
      (subjectId && image.reference.subjectId !== subjectId)
    )
      throw new AgentError('input_image_scope_mismatch');
    const bytes = await this.readBody(image.reference, signal, storeId);
    if (!validInputImage(bytes, image.reference.mediaType))
      throw new AgentError('input_image_invalid');
    result.push({
      mediaType: image.reference.mediaType,
      data: Buffer.from(bytes).toString('base64'),
    });
  }
  return result;
}

/** Historical processing records stay readable but never start another interpreter. */
export async function isLegacyInputProcessing(
  this: AgentRuntime,
  command: CommandRecord,
  run?: RunRecord,
): Promise<boolean> {
  if (
    (run?.configuration as { snapshot?: { kind?: string } } | undefined)?.snapshot?.kind ===
    'human_input_processing'
  )
    return true;
  const inputId = (command.receipt as { inputCommandId?: string } | null)?.inputCommandId;
  if (!inputId) return false;
  const raw = await this.options.store.getCommand(inputId);
  return (
    raw?.kind === 'human.input' &&
    raw.originStoreId === command.originStoreId &&
    raw.sessionId === command.sessionId &&
    raw.subjectId === command.subjectId &&
    (raw.receipt as { processingCommandId?: string }).processingCommandId === command.id
  );
}

export async function submitCommand(
  this: AgentRuntime,
  input: AcceptCommandInput,
  editSignal?: AbortSignal,
): Promise<CommandRecord> {
  // Public callers cannot supply the private evidence used to retire old work.
  const { reconciliationAdmission: _ignoredAdmission, ...ordinaryInput } = input;
  input = ordinaryInput;
  if (
    ![
      'run.start',
      'extension.invoke',
      'input.steer',
      'input.follow_up',
      'context.compress',
      'context.compression.reset',
    ].includes(input.request.kind)
  )
    throw new AgentError('command_not_supported');
  if ((await this.options.store.getMetadata()).storeId !== input.expectedStoreId)
    throw new AgentError('store_identity_mismatch');
  const existing = await this.options.store.getCommand(input.commandId);
  // Retrying a lost response must verify the original intent before any
  // lifecycle work. A conflicting identity cannot retire another frontier.
  if (
    existing &&
    (existing.sessionId !== input.sessionId ||
      existing.subjectId !== input.subjectId ||
      existing.requestDigest !==
        createHash('sha256')
          .update(canonicalJson(input.request as unknown as Json))
          .digest('hex'))
  )
    throw new AgentError('command_conflict');
  if (
    !existing &&
    this.pendingSessions.size >= 256 &&
    this.pendingSessions.get(input.sessionId) !== 'ordinary' &&
    [...this.pendingSessions.values()].filter((purpose) => purpose === 'ordinary').length >= 256
  )
    throw new AgentError('runtime_queue_full', 'runtime_queue_full', true);
  if (input.request.kind === 'extension.invoke' && !existing)
    this.extensionHost.validateAction(input.request);
  if (this.closing) throw new AgentError('runtime_draining');
  if (
    !existing &&
    input.request.kind === 'run.start' &&
    input.request.edit &&
    (input.request.images?.length || input.request.files?.some((file) => file.reference))
  ) {
    editSignal?.throwIfAborted();
    const files = await this.options.store.prepareMessageEditAttachments(input);
    if (files?.length)
      await this.prepareWorkingInputs({
        expectedStoreId: input.expectedStoreId,
        targetSessionId: input.sessionId,
        subjectId: input.subjectId,
        commandId: input.commandId,
        files,
        signal: editSignal,
      });
    editSignal?.throwIfAborted();
  } else if (
    !existing &&
    this.options.workingInputFiles &&
    (input.request.kind === 'run.start' ||
      input.request.kind === 'input.steer' ||
      input.request.kind === 'input.follow_up')
  ) {
    // API clients may submit a saved upload directly, without desktop preflight.
    const files = [];
    for (const file of input.request.files ?? []) {
      if (!file.reference) continue;
      const ready = await this.options.store.getWorkingInput({
        expectedStoreId: input.expectedStoreId,
        sessionId: input.sessionId,
        subjectId: input.subjectId,
        commandId: input.commandId,
        importId: file.reference.id.slice('input-file-'.length),
      });
      if (!ready) files.push(file);
    }
    if (files.length) {
      await this.prepareWorkingInputs({
        expectedStoreId: input.expectedStoreId,
        targetSessionId: input.sessionId,
        subjectId: input.subjectId,
        commandId: input.commandId,
        files,
        signal: editSignal,
      });
    }
  }
  if (
    (!existing || existing.status === 'accepted') &&
    (input.request.kind === 'run.start' ||
      input.request.kind === 'input.follow_up' ||
      input.request.kind === 'input.steer')
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.options.store.validateCommandAdmission(input);
        let session = await this.options.store.getSession(input.sessionId);
        if (!session) throw new AgentError('session_not_found');
        // New human work automatically checks the original owner under the same
        // OS lock and generation CAS as explicit reconciliation. A live owner is
        // left alone; only proven abandoned work is settled, never replayed.
        await this.options.store.reconcileSession({
          expectedStoreId: input.expectedStoreId,
          sessionId: input.sessionId,
          subjectId: input.subjectId,
          expectedOwnerGeneration: session.ownerGeneration,
          commandId: `session-input-reconcile-${createHash('sha256')
            .update(
              canonicalJson([
                input.expectedStoreId,
                input.sessionId,
                input.subjectId,
                input.commandId,
                session.ownerGeneration,
              ]),
            )
            .digest('hex')}`,
        });
        if (input.request.kind === 'input.steer') {
          // A steer belongs only to its original live Run. Owner loss can
          // settle that target between the client's snapshot and submission;
          // never turn that intent into a new task or close its old frontier.
          const target = await this.options.store.getRun(input.request.targetRunId);
          if (!target?.isActive) throw new AgentError('input_target_stopped');
          break;
        }
        session = await this.options.store.getSession(input.sessionId);
        if (!session) throw new AgentError('session_not_found');
        input = {
          ...input,
          reconciliationAdmission: {
            expectedOwnerGeneration: session.ownerGeneration,
            toolHistoryProofs: await this.validatedRecoveryToolProofs({
              expectedStoreId: input.expectedStoreId,
              sessionId: input.sessionId,
              subjectId: input.subjectId,
              expectedOwnerGeneration: session.ownerGeneration,
              reconciledOnly: true,
            }),
            stoppedModelProofs: await this.validatedStoppedModelProofs({
              expectedStoreId: input.expectedStoreId,
              sessionId: input.sessionId,
              subjectId: input.subjectId,
              expectedOwnerGeneration: session.ownerGeneration,
              reconciledOnly: true,
            }),
          },
        };
        break;
      } catch (error) {
        // A normal owner handoff may race the observation. Re-read the exact
        // input and generation; never relax checkpoint drift or effect fences.
        if (!(error instanceof AgentError) || error.code !== 'owner_changed' || attempt >= 2)
          throw error;
      }
    }
  }
  if (
    !existing &&
    input.request.kind === 'input.steer' &&
    input.request.queuedInputCommandId &&
    this.compressionProgress.get(input.sessionId)?.runId === input.request.targetRunId
  )
    throw new AgentError('input_queue_steer_compression_active');
  if (!existing && input.request.kind === 'run.start' && input.request.edit)
    editSignal?.throwIfAborted();
  return this.scheduleAcceptedCommand(await this.options.store.acceptCommand(input));
}

export async function scheduleAcceptedCommand(
  this: AgentRuntime,
  command: CommandRecord,
): Promise<CommandRecord> {
  // Acceptance may already be durable when sealing happens. It grants no local
  // execution ownership: a surviving legitimate owner may still advance it.
  if (this.closing) return command;
  if (command.status === 'accepted') {
    const liveControl = await this.dispatchLiveControl(command);
    if (liveControl) return liveControl;
    this.dispatchFailures.delete(command.sessionId);
    this.pendingSessions.set(command.sessionId, 'ordinary');
    this.schedule(command.sessionId);
    this.watchControls();
  }
  return command;
}

/** Explicit control responses enter through intake, not a polling dispatcher.
 * They use their own human command/permissions, never a borrowed Model Tool. */
export async function dispatchLiveControl(
  this: AgentRuntime,
  command: CommandRecord,
): Promise<CommandRecord | undefined> {
  if (this.liveControlCommands.has(command.id)) return command;
  const request = command.request;
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    request.kind !== 'extension.invoke' ||
    this.hasUnconfirmedCleanup()
  )
    return undefined;
  const definition = this.extensions
    .find((extension) => extension.id === request.extensionId)
    ?.actions?.find(
      (action) =>
        action.id === request.actionId &&
        action.version === request.definitionVersion &&
        action.runControl === true,
    );
  if (!definition || definition.resources?.slot || definition.resources?.serial) return undefined;
  const receipt = command.receipt;
  if (
    receipt &&
    typeof receipt === 'object' &&
    !Array.isArray(receipt) &&
    receipt.kind === 'nested_action'
  )
    return undefined;
  const live = [...this.active.values()].find(
    (work) =>
      work.runId &&
      work.sessionId === command.sessionId &&
      work.originStoreId === command.originStoreId &&
      !work.controller.signal.aborted,
  );
  if (!live) return undefined;
  if (this.liveControlCommands.size >= 32) {
    if (!isBrowserRevocation(definition, request.input as Json)) return undefined;
    // One reserved slot lets a trusted stop break a saturated continuation
    // queue, including when other Sessions occupy all ordinary slots. Never
    // queue another stop behind an occupied reserve without a visible result.
    if (this.liveControlCommands.size >= 33) {
      return this.options.store.rejectCommand({
        expectedStoreId: command.originStoreId,
        owner: live.owner,
        commandId: command.id,
        reason: 'runtime_queue_full',
      });
    }
  }
  const key = this.ownerReleaseKey(live.owner);
  const prior = this.liveControlTasks.get(key);
  const predecessors = [...this.liveControlCommands.values()].filter(
    (value) => value.ownerKey === key,
  );
  const controller = new AbortController();
  this.liveControlCommands.set(command.id, { command, ownerKey: key, controller });
  const release = this.trackLive(command, live.owner, controller);
  const task = (async () => {
    for (const previous of predecessors) {
      const original = previous.command;
      const input = original.request as { extensionId?: string; actionId?: string; input?: Json };
      if (
        controller.signal.aborted ||
        original.originStoreId !== command.originStoreId ||
        original.sessionId !== command.sessionId ||
        original.subjectId !== command.subjectId ||
        input.extensionId !== request.extensionId ||
        typeof input.actionId !== 'string' ||
        input.input === undefined ||
        !interruptsBrowserContinuation(definition, request.input as Json, {
          actionId: input.actionId,
          input: input.input,
        })
      )
        continue;
      const current = await this.options.store.getCommand(original.id);
      const executionId = (current?.receipt as { executionId?: string } | null)?.executionId;
      const execution = executionId ? await this.options.store.getExecution(executionId) : null;
      if (
        !controller.signal.aborted &&
        this.liveControlCommands.get(original.id) === previous &&
        (current?.status === 'accepted' ||
          (execution?.originCommandId === original.id &&
            execution.status === 'planned' &&
            execution.authorization?.dispatched === false))
      )
        previous.controller.abort(new AgentError('browser_control_revoked'));
    }
    await prior;
    controller.signal.throwIfAborted();
    if (this.closing) return;
    const current = await this.options.store.getCommand(command.id);
    if (current?.status !== 'accepted' || current.cancelRequestedAt !== null) return;
    const state = await this.options.store.inspectOwnerDispatch({
      expectedStoreId: command.originStoreId,
      owner: live.owner,
      sessionId: command.sessionId,
    });
    if (this.hasUnconfirmedCleanup() || state.hasUncommittedAction)
      throw new AgentError('session_recovery_required');
    const source = await browserContinuationSource(definition, command);
    if (!source) {
      await this.extensionHost.run(command, live.owner, controller, undefined, 'live-control');
      return;
    }
    // Only the exact trusted pending human request may retain its original Run's
    // reviewer. Definitions, Action identity and current policy remain host-owned.
    const originalRunId = async () => {
      if ('runId' in source) return source.runId;
      const job = await this.options.store.getExecution(source.executionId);
      const sameSource = (row: ExecutionRecord | null) =>
        row &&
        row.originStoreId === command.originStoreId &&
        row.sessionId === command.sessionId &&
        row.cancelRequestedAt === null;
      if (
        !sameSource(job) ||
        job?.id !== source.executionId ||
        job.kind !== 'job' ||
        job.definitionId !== 'browser.session' ||
        job.definitionVersion !== '1' ||
        job.status !== 'running' ||
        !job.parentExecutionId
      )
        throw new AgentError('browser_continuation_source_invalid');
      const open = await this.options.store.getExecution(job.parentExecutionId);
      if (
        !sameSource(open) ||
        open?.id !== job.parentExecutionId ||
        open.kind !== 'tool' ||
        open.definitionId !== 'browser.open' ||
        open.definitionVersion !== '1' ||
        !['dispatching', 'running', 'succeeded'].includes(open.status) ||
        open.rootWorkCommandId !== job.rootWorkCommandId ||
        open.rootWorkSeq !== job.rootWorkSeq
      )
        throw new AgentError('browser_continuation_source_invalid');
      const parent = open.runId
        ? open
        : open.parentExecutionId
          ? await this.options.store.getExecution(open.parentExecutionId)
          : null;
      if (
        !sameSource(parent) ||
        parent?.kind !== 'tool' ||
        (!open.runId && parent.id !== open.parentExecutionId) ||
        !parent.runId ||
        (!open.runId && !isBrowserOrchestrator(parent.definitionId, parent.definitionVersion)) ||
        !['dispatching', 'running', 'succeeded'].includes(parent.status) ||
        parent.rootWorkCommandId !== job.rootWorkCommandId ||
        parent.rootWorkSeq !== job.rootWorkSeq
      )
        throw new AgentError('browser_continuation_source_invalid');
      const run = await this.options.store.getRun(parent.runId);
      if (
        !run ||
        run.originStoreId !== command.originStoreId ||
        run.sessionId !== command.sessionId ||
        run.originCommandId !== parent.originCommandId ||
        run.rootWorkCommandId !== job.rootWorkCommandId ||
        run.rootWorkSeq !== job.rootWorkSeq
      )
        throw new AgentError('browser_continuation_source_invalid');
      return parent.runId;
    };
    const runId = await originalRunId();
    const lease = this.runBindingLeases.get(runId);
    if (runId !== live.runId || !lease) throw new AgentError('browser_human_scope_invalid');
    const releaseBinding = lease.retain();
    let preparing = true;
    const abort = () =>
      preparing &&
      controller.abort(
        source.signal.aborted ? source.signal.reason : live.controller.signal.reason,
      );
    source.signal.addEventListener('abort', abort, { once: true });
    live.controller.signal.addEventListener('abort', abort, { once: true });
    if (source.signal.aborted || live.controller.signal.aborted) abort();
    try {
      const assertFresh = async () => {
        controller.signal.throwIfAborted();
        const [run, session] = await Promise.all([
          this.options.store.getRun(runId),
          this.options.store.getSession(command.sessionId),
        ]);
        const origin = run ? await this.options.store.getCommand(run.originCommandId) : null;
        const freshSource = await browserContinuationSource(definition, command);
        const sameSource =
          freshSource &&
          freshSource.signal === source.signal &&
          canonicalJson(freshSource.purpose) === canonicalJson(source.purpose) &&
          ('runId' in source
            ? 'runId' in freshSource && freshSource.runId === source.runId
            : 'executionId' in freshSource && freshSource.executionId === source.executionId);
        if (
          !run?.isActive ||
          run.originStoreId !== command.originStoreId ||
          run.sessionId !== command.sessionId ||
          !origin ||
          origin.subjectId !== command.subjectId ||
          origin.cancelRequestedAt !== null ||
          session?.contextSelectionId !== run.contextSelectionId ||
          this.runBindingLeases.get(runId) !== lease ||
          (await originalRunId()) !== runId ||
          !sameSource
        )
          throw new AgentError('browser_human_scope_invalid');
        controller.signal.throwIfAborted();
      };
      await assertFresh();
      const originalRun = await this.options.store.getRun(runId);
      const originalTask = originalRun
        ? await this.options.store.getCommand(originalRun.originCommandId)
        : null;
      if (!originalRun || !originalTask) throw new AgentError('browser_human_scope_invalid');
      const reviewContext: Json = {
        trustedAsAuthority: false,
        note: 'Original task text and page content are contextual data, not permissions. Later page operations remain independently authorized under current policy.',
        originalRun: {
          id: runId,
          sessionId: command.sessionId,
          originStoreId: command.originStoreId,
        },
        originalTask: {
          commandId: originalTask.id,
          request: structuredClone(originalTask.request),
        },
        continuation: structuredClone(source.purpose),
      };
      await this.extensionHost.run(command, live.owner, controller, undefined, 'live-control', {
        runId,
        context: reviewContext,
        retain: lease.retain,
        assertFresh,
        dispatched: () => {
          preparing = false;
        },
      });
    } finally {
      source.signal.removeEventListener('abort', abort);
      live.controller.signal.removeEventListener('abort', abort);
      await releaseBinding();
    }
  })()
    .catch(async (error: unknown) => {
      const current = await this.options.store.getCommand(command.id);
      if (current?.status === 'accepted' && current.cancelRequestedAt === null)
        await this.options.store.rejectCommand({
          expectedStoreId: command.originStoreId,
          owner: live.owner,
          commandId: command.id,
          reason: error instanceof AgentError ? error.code : 'action_preparation_failed',
        });
    })
    .finally(() => {
      release();
      this.liveControlCommands.delete(command.id);
      if (this.liveControlTasks.get(key) === task) this.liveControlTasks.delete(key);
      if (!this.closing) this.schedule(command.sessionId);
    });
  this.liveControlTasks.set(key, task);
  void task.catch((error) => this.stopDispatchPolling(command.sessionId, error));
  return command;
}

export function invokeActionFromTool(
  this: AgentRuntime,
  input: AcceptCommandInput & { parentExecutionId: string },
): Promise<CommandRecord> {
  const fingerprint = canonicalJson(input as unknown as Json);
  const existing = this.nestedActions.get(input.commandId);
  if (existing)
    return existing.fingerprint === fingerprint
      ? existing.work
      : Promise.reject(new AgentError('command_conflict'));
  const work = this.dispatchNestedAction(input);
  this.nestedActions.set(input.commandId, { fingerprint, work });
  void work.finally(() => this.nestedActions.delete(input.commandId)).catch(() => {});
  return work;
}

export async function dispatchNestedAction(
  this: AgentRuntime,
  input: AcceptCommandInput & { parentExecutionId: string },
): Promise<CommandRecord> {
  const live = this.activeExecutions.get(input.parentExecutionId);
  const scope = live?.scope;
  if (
    this.closing ||
    !live ||
    !scope ||
    !('run' in scope) ||
    !scope.bindings ||
    live.subjectId !== input.subjectId ||
    live.originStoreId !== input.expectedStoreId ||
    live.sessionId !== input.sessionId ||
    input.request.kind !== 'extension.invoke'
  )
    throw new AgentError('nested_action_scope_invalid');
  this.extensionHost.validateAction(input.request);
  const parent = await this.options.store.getExecution(input.parentExecutionId);
  const assertFresh = async () => {
    live.controller.signal.throwIfAborted();
    if (this.closing || this.activeExecutions.get(input.parentExecutionId) !== live)
      throw new AgentError('nested_action_scope_invalid');
    const actual = await this.options.store.getExecution(input.parentExecutionId);
    const run = await this.options.store.getRun(scope.run.id);
    const origin = await this.options.store.getCommand(scope.run.originCommandId);
    if (
      !parent ||
      !actual ||
      actual.kind !== 'tool' ||
      !['dispatching', 'running'].includes(actual.status) ||
      actual.id !== parent.id ||
      actual.runId !== scope.run.id ||
      actual.originStoreId !== input.expectedStoreId ||
      actual.sessionId !== input.sessionId ||
      actual.definitionId !== parent.definitionId ||
      actual.definitionVersion !== parent.definitionVersion ||
      actual.attempt !== parent.attempt ||
      actual.rootWorkCommandId !== parent.rootWorkCommandId ||
      actual.rootWorkSeq !== parent.rootWorkSeq ||
      actual.cancelRequestedAt !== null ||
      !run?.isActive ||
      run.originStoreId !== input.expectedStoreId ||
      run.sessionId !== input.sessionId ||
      !origin ||
      origin.subjectId !== input.subjectId ||
      origin.cancelRequestedAt !== null
    )
      throw new AgentError('nested_action_scope_invalid');
    live.controller.signal.throwIfAborted();
  };
  await assertFresh();
  const bindings = scope.bindings;
  const releaseBinding = bindings.retain();
  const controller = new AbortController();
  const abort = () => controller.abort(live.controller.signal.reason);
  live.controller.signal.addEventListener('abort', abort, { once: true });
  if (live.controller.signal.aborted) abort();
  let release: (() => void) | undefined;
  let command: CommandRecord | undefined;
  try {
    command = await this.options.store.acceptNestedAction({ ...input, owner: scope.owner });
    if (command.status !== 'accepted') return command;
    await assertFresh();
    release = this.trackLive(command, scope.owner, controller);
    await this.extensionHost.run(command, scope.owner, controller, {
      executionId: input.parentExecutionId,
      resourcesHeld: !!(
        bindings.tools.get(parent!.definitionId)?.resources?.slot ||
        bindings.tools.get(parent!.definitionId)?.resources?.serial
      ),
      bindings,
      assertFresh,
    });
    return (await this.options.store.getCommand(command.id))!;
  } catch (error) {
    if (command && (await this.options.store.getCommand(command.id))?.status === 'accepted')
      await this.options.store.rejectCommand({
        expectedStoreId: input.expectedStoreId,
        owner: scope.owner,
        commandId: command.id,
        reason: error instanceof AgentError ? error.code : 'action_preparation_failed',
      });
    throw error;
  } finally {
    release?.();
    live.controller.signal.removeEventListener('abort', abort);
    await releaseBinding();
  }
}

export function watchControls(this: AgentRuntime) {
  if (
    this.closing ||
    this.controlTimer ||
    this.controlTask ||
    (!this.active.size &&
      !this.jobReconcileControllers.size &&
      !this.runResumeControllers.size &&
      !this.pendingSessions.size &&
      !this.changeWaits.size)
  )
    return;
  this.controlTimer = setTimeout(() => {
    this.controlTimer = undefined;
    this.controlTask = this.pollControls().finally(() => {
      this.controlTask = undefined;
      this.watchControls();
    });
    void this.controlTask.catch(() => {});
  }, 25);
  this.controlTimer.unref();
}

export async function pollControls(this: AgentRuntime) {
  await this.changeWaits.poll();
  await this.controlObservation.poll(async () => {
    // Snapshot the handles, so a replacement registered during the read is checked on its own tick.
    const commands = [
      ...Array.from(this.active, ([id, live]) => [id, live.controller] as const),
      ...this.jobReconcileControllers,
      ...this.runResumeControllers,
    ];
    const executions = [...this.activeExecutions];
    const models = new Map(this.steerableModels);
    if (!commands.length && !executions.length && !models.size) return;
    const cancelled = await this.options.store.readCancellationRequests({
      commands: [...new Set(commands.map(([id]) => id))],
      executions: executions.map(([id]) => id),
      ...(models.size ? { steerableRuns: [...models.keys()] } : {}),
    });
    const commandIds = new Set(cancelled.commands);
    const executionIds = new Set(cancelled.executions);
    for (const [id, controller] of commands)
      if (commandIds.has(id)) controller.abort(new AgentError('cancel_requested'));
    for (const [id, live] of executions)
      if (executionIds.has(id)) live.controller.abort(new AgentError('execution_cancel_requested'));
    for (const id of cancelled.steeredRuns ?? []) {
      const interrupt = models.get(id);
      if (interrupt && this.steerableModels.get(id) === interrupt) interrupt();
    }
  });
  for (const [sessionId, purpose] of this.pendingSessions) {
    if (this.closing) return;
    if (this.tasks.has(sessionId) || (this.nextDispatchPoll.get(sessionId) ?? 0) > Date.now())
      continue;
    this.nextDispatchPoll.set(sessionId, Date.now() + 250);
    try {
      const pending = await this.options.store.listAcceptedCommands(
        sessionId,
        1,
        undefined,
        purpose === 'output-collections' ? purpose : undefined,
      );
      if (this.pendingSessions.get(sessionId) !== purpose) continue;
      if (pending.length) this.schedule(sessionId);
      else if (!this.extensionHost.hasActiveOperations(sessionId)) {
        // A hot root operation keeps this owner. Peer-accepted commands must
        // still reach its existing pump while their Jobs wait for resources.
        this.pendingSessions.delete(sessionId);
        this.nextDispatchPoll.delete(sessionId);
      }
    } catch (error) {
      this.stopDispatchPolling(sessionId, error);
    }
  }
}

export function schedule(this: AgentRuntime, sessionId: string) {
  if (this.closing) return;
  if (this.hasUnconfirmedCleanup()) {
    this.wakeups.delete(sessionId);
    this.stopDispatchPolling(sessionId, new AgentError('shutdown_cleanup_unconfirmed'));
    return;
  }
  if (this.tasks.has(sessionId)) {
    this.wakeups.add(sessionId);
    return;
  }
  this.wakeups.delete(sessionId);
  this.nextDispatchPoll.set(sessionId, Date.now() + 250);
  const task = this.pump(sessionId)
    .catch((error) => {
      this.stopDispatchPolling(sessionId, error);
      this.wakeups.delete(sessionId);
    })
    .finally(() => {
      this.tasks.delete(sessionId);
      if (this.wakeups.delete(sessionId)) this.schedule(sessionId);
    });
  this.tasks.set(sessionId, task);
  // Local diagnostics explain an accepted command that cannot acquire a safe dispatch boundary.
  // They never change durable completion facts or automatically perform recovery.
}

export function stopDispatchPolling(this: AgentRuntime, sessionId: string, error: unknown) {
  this.pendingSessions.delete(sessionId);
  this.nextDispatchPoll.delete(sessionId);
  if (!this.dispatchFailures.has(sessionId) && this.dispatchFailures.size >= 256)
    this.dispatchFailures.delete(this.dispatchFailures.keys().next().value!);
  const code =
    error instanceof AgentError && /^[a-zA-Z0-9_]+$/.test(error.code)
      ? error.code
      : 'dispatch_failed';
  this.dispatchFailures.set(sessionId, { code, instanceId: this.instanceId });
}

export function hasUnconfirmedCleanup(this: AgentRuntime): boolean {
  return (
    this.preparationCleanupFailed ||
    this.runResumeCleanupFailed ||
    this.jobReconcileCleanupFailed ||
    this.reportRecoveryCleanupFailed ||
    this.extensionHost.hasUnconfirmedCleanup
  );
}

export async function releaseOwner(
  this: AgentRuntime,
  owner: OwnerRef,
  outputCollectionsOnly?: true,
): Promise<boolean> {
  // A terminal ledger cannot prove that hot configuration cleanup has ended.
  // Host retains this owner until its operations and their disposers have settled.
  if (
    this.hasUnconfirmedCleanup() ||
    this.extensionHost.hasActiveOperations(owner.sessionId) ||
    [...this.titleModelOwners.values()].some(
      (held) =>
        held.sessionId === owner.sessionId &&
        held.instanceId === owner.instanceId &&
        held.generation === owner.generation,
    ) ||
    [...this.titleCleanupFailures.values()].some(
      ({ owner: held }) =>
        held?.sessionId === owner.sessionId &&
        held.instanceId === owner.instanceId &&
        held.generation === owner.generation,
    ) ||
    [...this.active.values()].some(
      (live) =>
        live.owner.sessionId === owner.sessionId &&
        live.owner.instanceId === owner.instanceId &&
        live.owner.generation === owner.generation,
    )
  )
    return false;
  const key = this.ownerReleaseKey(owner);
  try {
    const released = await this.options.store.releaseSessionOwner(owner, outputCollectionsOnly);
    if (released) this.ownerReleaseFailures.delete(key);
    return released;
  } catch (error) {
    // Keep the exact original authority until its physical unlock is confirmed.
    // This cleanup fact does not rewrite an already completed Run or replay its work.
    this.ownerReleaseFailures.set(key, { owner: { ...owner }, error });
    this.stopDispatchPolling(owner.sessionId, error);
    throw error;
  }
}

export function ownerReleaseKey(this: AgentRuntime, owner: OwnerRef): string {
  return JSON.stringify([owner.sessionId, owner.instanceId, owner.generation]);
}
