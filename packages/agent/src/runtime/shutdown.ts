import { DesktopWebApprovalPaused, PendingUserCancellation } from '../execution';
import { semanticDigest } from '../json';
import type { CancelCommandInput, CancelWorkBase, CancelWorkInput } from '../storage/port';
import { isStorageTransactionUnconfirmed } from '../storage/transaction-state';
import {
  AgentError,
  type CommandRecord,
  type OwnerRef,
  type PendingRunIntake,
  type RunRecord,
} from '../storage/types';
import type { RuntimeShutdownOptions } from './contracts';
import type { AgentRuntime } from './core';

export async function stopOwnedBeforeCancellationWrite(
  this: AgentRuntime,
  input: CancelCommandInput | CancelWorkInput,
  persisted: Promise<void>,
) {
  const owned = (live: { originStoreId: string; subjectId: string }) =>
    live.originStoreId === input.expectedStoreId && live.subjectId === input.subjectId;
  const stop = (live: { controller: AbortController }) =>
    // This is only the exact local shrinking action. The API still awaits the
    // original durable cancellation write and reports persistence errors honestly.
    live.controller.abort(new PendingUserCancellation('cancel_requested', persisted));
  if ('targetCommandId' in input) {
    const live = this.active.get(input.targetCommandId);
    if (live && owned(live) && live.sessionId === input.sessionId) stop(live);
    const preparation =
      this.jobReconcileControllers.get(input.targetCommandId) ??
      this.runResumeControllers.get(input.targetCommandId);
    if (preparation) {
      try {
        const command = await this.options.store.getCommand(input.targetCommandId);
        if (
          command &&
          command.originStoreId === input.expectedStoreId &&
          command.sessionId === input.sessionId &&
          command.subjectId === input.subjectId
        )
          preparation.abort(new PendingUserCancellation('cancel_requested', persisted));
      } catch {
        // Without the exact original identity, only durable cancellation may stop it.
      }
    }
    return;
  }
  if (input.kind === 'execution.cancel') {
    const live = this.activeExecutions.get(input.executionId);
    if (live && owned(live) && live.sessionId === input.sessionId)
      live.controller.abort(
        new PendingUserCancellation('execution_cancel_requested', persisted, {
          executionId: input.executionId,
          commandId: input.commandId,
          subjectId: input.subjectId,
        }),
      );
    return;
  }
  if (input.kind === 'run.cancel') {
    for (const live of this.active.values())
      if (owned(live) && live.sessionId === input.sessionId && live.runId === input.runId)
        stop(live);
    return;
  }
  const target = input.includeBackground
    ? await this.options.store.getSession(input.sessionId).catch(() => null)
    : undefined;
  const withinSession = async (sessionId: string, owner: OwnerRef) => {
    if (sessionId === input.sessionId) return true;
    if (!input.includeBackground) return false;
    try {
      if (!target || target.rootSessionId !== owner.sessionId) return false;
      if (target.id === owner.sessionId) return true;
      let node = await this.options.store.getSession(sessionId);
      const seen = new Set<string>();
      while (node && !seen.has(node.id)) {
        if (node.rootSessionId !== target.rootSessionId || node.workspaceId !== target.workspaceId)
          return false;
        if (node.id === target.id) return true;
        seen.add(node.id);
        node = node.parentSessionId
          ? await this.options.store.getSession(node.parentSessionId)
          : null;
      }
    } catch {
      // Failed ancestry observation cannot grant a broader local stop, and cannot
      // prevent the original durable cancellation from validating its own scope.
    }
    return false;
  };
  for (const live of this.active.values())
    if (
      owned(live) &&
      (input.includeBackground || live.runId !== undefined) &&
      (await withinSession(live.sessionId, live.owner))
    )
      stop(live);
  if (input.includeBackground)
    for (const live of this.activeExecutions.values())
      if (owned(live) && (await withinSession(live.sessionId, live.owner))) stop(live);
}

export async function cancelCommand(
  this: AgentRuntime,
  { ...input }: CancelCommandInput,
): Promise<CommandRecord> {
  const persisted = Promise.withResolvers<void>();
  let receipt: CommandRecord;
  try {
    receipt = await this.options.store.cancelCommand({ ...input, userInitiated: true }, () =>
      this.stopOwnedBeforeCancellationWrite(input, persisted.promise),
    );
  } catch (error) {
    // Shrinking safety action only for this Runtime's verified live handle.
    const active = this.active.get(input.targetCommandId);
    const code = error instanceof AgentError ? error.code : '';
    if (
      active &&
      active.sessionId === input.sessionId &&
      active.originStoreId === input.expectedStoreId &&
      active.subjectId === input.subjectId &&
      [
        'storage_error',
        'worker_unavailable',
        'store_closed',
        'SQLITE_FULL',
        'SQLITE_READONLY',
        'SQLITE_IOERR',
        'storage_queue_full',
      ].includes(code)
    ) {
      active.controller.abort(new AgentError('cancel_requested_not_durable'));
      throw new AgentError('cancel_requested_not_durable');
    }
    throw error;
  } finally {
    persisted.resolve();
  }
  await this.observeOwnedCancellation();
  return receipt;
}

export function cancelRun(this: AgentRuntime, input: CancelWorkBase & { runId: string }) {
  return this.cancelWork({ ...input, kind: 'run.cancel' });
}

export function cancelExecution(
  this: AgentRuntime,
  input: CancelWorkBase & { executionId: string },
) {
  return this.cancelWork({ ...input, kind: 'execution.cancel' });
}

export function cancelSession(
  this: AgentRuntime,
  input: CancelWorkBase & { includeBackground: boolean },
) {
  return this.cancelWork({ ...input, kind: 'session.cancel' });
}

export async function cancelWork(
  this: AgentRuntime,
  { ...input }: CancelWorkInput,
): Promise<CommandRecord> {
  const persisted = Promise.withResolvers<void>();
  let receipt: CommandRecord;
  try {
    receipt = await this.options.store.cancelWork({ ...input, userInitiated: true }, () =>
      this.stopOwnedBeforeCancellationWrite(input, persisted.promise),
    );
  } catch (error) {
    const code = error instanceof AgentError ? error.code : '';
    if (
      ![
        'storage_error',
        'worker_unavailable',
        'store_closed',
        'SQLITE_FULL',
        'SQLITE_READONLY',
        'SQLITE_IOERR',
        'storage_queue_full',
      ].includes(code)
    )
      throw error;
    const targets =
      input.kind === 'execution.cancel'
        ? [this.activeExecutions.get(input.executionId)]
        : input.kind === 'run.cancel'
          ? [...this.active.values()].filter((live) => live.runId === input.runId)
          : [...this.active.values()].filter(
              (live) => input.includeBackground || live.runId !== undefined,
            );
    const owned = targets.filter(
      (live) =>
        live?.sessionId === input.sessionId &&
        live.originStoreId === input.expectedStoreId &&
        live.subjectId === input.subjectId,
    );
    if (!owned.length) throw error;
    for (const live of owned)
      live!.controller.abort(new AgentError('cancel_requested_not_durable'));
    throw new AgentError('cancel_requested_not_durable');
  } finally {
    persisted.resolve();
  }
  await this.observeOwnedCancellation();
  return receipt;
}

export async function observeOwnedCancellation(
  this: AgentRuntime,
  steering = false,
): Promise<void> {
  // Snapshot the handles, so a replacement registered during the read is checked on its own tick.
  const commands = [
    ...Array.from(this.active, ([id, live]) => [id, live.controller] as const),
    ...this.jobReconcileControllers,
    ...this.runResumeControllers,
  ];
  const executions = [...this.activeExecutions];
  const models = new Map(steering ? this.steerableModels : []);
  if (!commands.length && !executions.length && !models.size) return;
  const cancelled = await this.options.store
    .readCancellationRequests({
      commands: [...new Set(commands.map(([id]) => id))],
      executions: executions.map(([id]) => id),
      ...(models.size ? { steerableRuns: [...models.keys()] } : {}),
    })
    .catch((error) => {
      if (steering) throw error;
      // The cancellation is already durable. A failed advisory refresh must
      // leave the observer dirty so it retries, without changing the receipt.
      this.controlObservation.markDirty();
      this.watchControls();
      return null;
    });
  if (!cancelled) return;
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
}

export async function waitForCommand(
  this: AgentRuntime,
  commandId: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<CommandRecord> {
  const deadline = Date.now() + (options.timeoutMs ?? 10000);
  while (true) {
    options.signal?.throwIfAborted();
    if (this.closing) throw new AgentError('runtime_draining');
    const command = await this.getCommand(commandId, 'wait');
    if (!command) throw new AgentError('command_not_found');
    if ('dispatchFailure' in command) throw new AgentError(command.dispatchFailure.code);
    if (command.status === 'rejected' || command.status === 'needs_review') return command;
    if (
      (command.kind === 'input.steer' || command.kind === 'result.include') &&
      command.status === 'applied'
    )
      return command;
    const runId = (command.receipt as { runId?: string } | null)?.runId;
    if (runId) {
      const run = await this.options.store.getRun(runId);
      if (run && !run.isActive) return command;
    }
    const executionId = (command.receipt as { executionId?: string } | null)?.executionId;
    if (executionId && command.kind !== 'job.report') {
      const execution = await this.options.store.getExecution(executionId);
      const pendingAttempt = (command.receipt as { preparingNextAttempt?: boolean } | null)
        ?.preparingNextAttempt;
      if (
        execution &&
        ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status) &&
        (!pendingAttempt || command.cancelRequestedAt !== null)
      )
        return command;
    }
    if (Date.now() >= deadline) throw new AgentError('wait_timeout');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export function close(this: AgentRuntime): Promise<void> {
  const result = this.tryBeginShutdown('cancel');
  if (!result.accepted) throw new AgentError('shutdown_not_accepted');
  return result.completion;
}

export async function pausePendingWebApprovals(
  this: AgentRuntime,
  workspaceUnavailable: NonNullable<RuntimeShutdownOptions['workspaceUnavailable']>,
) {
  await Promise.allSettled(
    [...this.active.values()].map(async (live) => {
      if (!live.runId || !live.resumableRun || live.controller.signal.aborted) return;
      const run = await this.options.store.getRun(live.runId);
      if (run?.status !== 'waiting_interaction' || !run.isActive) return;
      const session = await this.options.store.getSession(live.sessionId);
      if (!session || session.parentSessionId !== null || !(await workspaceUnavailable(session)))
        return;
      const state = await this.options.store.verifyRunResume({
        expectedStoreId: live.originStoreId,
        subjectId: live.subjectId,
        sessionId: live.sessionId,
        runId: live.runId,
        expectedOwnerGeneration: live.owner.generation,
        commandId: crypto.randomUUID(),
      });
      const checkpoint = await this.prepareRunCheckpoint(
        state,
        live.subjectId,
        live.controller.signal,
      );
      const frontier = this.webApprovalFrontier(state, checkpoint);
      if (frontier && [...frontier.approvals.values()].every((card) => card.state === 'pending'))
        live.controller.abort(
          new DesktopWebApprovalPaused(
            new Set([...checkpoint.plannedTools.values()].map(({ id }) => id)),
          ),
        );
    }),
  );
}

export async function drain(
  this: AgentRuntime,
  options: RuntimeShutdownOptions,
  cancelled: () => void,
): Promise<void> {
  // Queue durable cancellation in the same turn as the local abort. Otherwise
  // an Action can settle and release its live handle before the Store sees the
  // pending question. Re-scan after admissions for late arrivals only.
  const stopping = new Map<string, Promise<unknown>>();
  const cancelActive = () => {
    for (const [commandId, active] of this.active) {
      if (
        stopping.has(commandId) ||
        active.controller.signal.reason instanceof DesktopWebApprovalPaused ||
        (active.controller.signal.reason as AgentError | undefined)?.code === 'desktop_parent_lost'
      )
        continue;
      if (options.desktopParentLost && active.resumableRun) {
        active.controller.abort(new AgentError('desktop_parent_lost'));
        continue;
      }
      const pending = this.options.store.cancelCommand({
        expectedStoreId: active.originStoreId,
        sessionId: active.sessionId,
        commandId: crypto.randomUUID(),
        targetCommandId: commandId,
        subjectId: active.subjectId,
      });
      stopping.set(
        commandId,
        pending.catch(() => {}),
      );
      active.controller.abort(new AgentError('service_shutdown'));
    }
  };
  try {
    if (options.workspaceUnavailable)
      await this.pausePendingWebApprovals(options.workspaceUnavailable);
  } finally {
    cancelActive();
    for (const controller of this.runResumeControllers.values())
      controller.abort(new AgentError('runtime_draining'));
    for (const live of this.activeExecutions.values())
      live.controller.abort(new AgentError('service_shutdown'));
    cancelled();
  }
  for (const pending of this.deferredReports.values())
    pending.controller.abort(new AgentError('runtime_draining'));
  this.changeWaits.close();
  await this.contextWork.close();
  await this.pendingContextDrain;
  await Promise.allSettled([...this.deferredReports.values()].map((pending) => pending.task));
  if (this.controlTimer) clearTimeout(this.controlTimer);
  this.controlTimer = undefined;
  this.pendingSessions.clear();
  this.nextDispatchPoll.clear();
  this.dispatchFailures.clear();
  await this.controlTask?.catch(() => {});
  await this.startupRecovery?.catch(() => {});
  if (this.admissions) await new Promise<void>((resolve) => this.admissionWaiters.add(resolve));
  cancelActive();
  await Promise.all(stopping.values());
  await Promise.allSettled(this.tasks.values());
  await Promise.allSettled(this.liveControlTasks.values());
  this.wakeups.clear();
  await this.extensionHost.drain();
  // A purpose's bounded wait may finish before its actual Provider call stops.
  // Keep its configuration, output stores, and Model slot alive until that call settles.
  while (this.internalModelTasks.size) await Promise.allSettled([...this.internalModelTasks]);
  for (const retained of this.reportBindings.values()) await retained.release();
  this.reportBindings.clear();
  await this.execution.stopUnconfirmedJobs();
  if (this.runBindingLeases.size || this.hasUnconfirmedCleanup() || this.titleCleanupFailures.size)
    throw new AgentError('shutdown_cleanup_unconfirmed');
  await Promise.all(this.configurationReleases.map((release) => release()));
  // Only the exact trusted lock release is retryable here. Host disposers and
  // business executions have already settled and are never replayed by this retry.
  for (const { owner } of this.ownerReleaseFailures.values())
    await this.releaseOwner(owner).catch(() => false);
  if (
    [...this.ownerReleaseFailures.values()].some(
      ({ error }) => !isStorageTransactionUnconfirmed(error),
    )
  )
    throw new AgentError('shutdown_cleanup_unconfirmed');
  await options.beforeResourceClose?.();
  this.resourceAdmissionClosed = true;
  if (this.resourceUsers) await new Promise<void>((resolve) => this.resourceWaiters.add(resolve));
  this.lifecycleObservers.close();
  await this.options.artifacts?.close();
  await this.options.conversationReads?.close();
  await this.options.store.close();
  // A poisoned transaction cannot commit an owner-release write. Only the exact
  // strict Store/Worker close above may finish its lock cleanup; the original
  // unfinished ledger stays fenced for explicit recovery and is never replayed.
  this.ownerReleaseFailures.clear();
}

export async function consumeJobResults(
  this: AgentRuntime,
  run: RunRecord,
  owner: OwnerRef,
  signal: AbortSignal,
  prefetched?: PendingRunIntake['jobResults'],
): Promise<void> {
  signal.throwIfAborted();
  const intake =
    prefetched && typeof this.options.store.refreshPendingRunJobResults === 'function'
      ? ((await this.options.store.refreshPendingRunJobResults({
          expectedStoreId: run.originStoreId,
          sessionId: run.sessionId,
          prefetchCursor: prefetched.page.snapshotCursor,
        })) ?? prefetched)
      : undefined;
  const selectionId =
    intake?.contextSelectionId ??
    (await this.options.store.getSession(run.sessionId))?.contextSelectionId;
  if (selectionId === undefined) throw new AgentError('session_not_found');
  let afterCursor = '0';
  let upperCursor: string | undefined;
  let page = intake?.page;
  while (true) {
    signal.throwIfAborted();
    page ??= await this.options.store.listPendingJobResults({
      expectedStoreId: run.originStoreId,
      sessionId: run.sessionId,
      afterCursor,
      ...(upperCursor === undefined ? {} : { upperCursor }),
      limit: 100,
    });
    upperCursor ??= page.highWaterCursor;
    for (const result of page.jobs) {
      signal.throwIfAborted();
      // Imported or rewound facts remain historical; observation cannot grant a new delivery.
      if (result.originStoreId !== run.originStoreId || result.contextSelectionId !== selectionId)
        continue;
      try {
        await this.options.store.consumeJobResult({
          expectedStoreId: run.originStoreId,
          owner,
          sessionId: run.sessionId,
          targetRunId: run.id,
          contextSelectionId: result.contextSelectionId,
          executionId: result.executionId,
          resultRevision: result.resultRevision,
          commandId: `consume-${await semanticDigest([
            run.sessionId,
            run.id,
            result.contextSelectionId,
            result.executionId,
            result.resultRevision,
          ])}`,
        });
      } catch (error) {
        if (
          !(error instanceof AgentError) ||
          ![
            'context_rewound',
            'result_not_pending',
            'result_delivery_cancelled',
            'operation_unverifiable',
          ].includes(error.code)
        )
          throw error;
      }
    }
    if (page.nextAfterCursor === null) return;
    if (BigInt(page.nextAfterCursor) <= BigInt(afterCursor))
      throw new AgentError('invalid_context_cursor');
    afterCursor = page.nextAfterCursor;
    page = undefined;
  }
}
