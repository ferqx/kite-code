import type { StandaloneScope } from '../execution';
import { semanticDigest } from '../json';
import { utf8Body } from '../model-body';
import { reportAuthorizedAtDispatch } from '../storage/agent-collaboration';
import type { Store } from '../storage/port';
import {
  AgentError,
  type ChildConfiguration,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
  type RunRecord,
} from '../storage/types';
import { freeze, type RunBinding } from './contracts';
import type { AgentRuntime } from './core';

export async function pump(this: AgentRuntime, sessionId: string): Promise<void> {
  const outputCollectionsOnly =
    this.pendingSessions.get(sessionId) === 'output-collections' ? true : undefined;
  const session = await this.options.store.getSession(sessionId);
  if (!session) throw new AgentError('session_not_found');
  let dispatchCommandId: string | undefined;
  if (sessionId === session.rootSessionId) {
    const [ownerInput] = outputCollectionsOnly
      ? []
      : await this.options.store.listAcceptedCommands(sessionId, 1, undefined, 'owner-inputs');
    dispatchCommandId =
      ownerInput?.id ??
      (
        await this.options.store.listAcceptedCommands(sessionId, 1, undefined, 'output-collections')
      )[0]?.id;
    if (outputCollectionsOnly && !dispatchCommandId) return;
  }
  const owner = await this.options.store.acquireSessionOwner(
    session.rootSessionId,
    this.instanceId,
    dispatchCommandId,
  );
  if (!owner) return;
  try {
    await this.pumpOwned(sessionId, owner, outputCollectionsOnly);
  } finally {
    // An earlier failed release is retained for the explicit drain boundary. Do not
    // silently retry it in finally and then report the original pump as disposed.
    if (!this.ownerReleaseFailures.has(this.ownerReleaseKey(owner)))
      await this.releaseOwner(owner, outputCollectionsOnly).catch((error) =>
        this.stopDispatchPolling(sessionId, error),
      );
  }
}

export async function pumpOwned(
  this: AgentRuntime,
  sessionId: string,
  owner: OwnerRef,
  outputCollectionsOnly?: true,
): Promise<void> {
  while (!this.closing) {
    if (this.hasUnconfirmedCleanup()) throw new AgentError('shutdown_cleanup_unconfirmed');
    // Recovery query receipts never become ordinary model work, including accepted unknowns.
    const commands = (
      await this.options.store.listAcceptedCommands(
        sessionId,
        32,
        sessionId === owner.sessionId ? owner : undefined,
        outputCollectionsOnly ? 'output-collections' : undefined,
      )
    ).filter(
      (command) => command.kind !== 'job.reconcile' && !this.liveControlCommands.has(command.id),
    );
    for (const command of commands) {
      if (this.closing) break;
      if ((await this.options.store.getCommand(command.id))?.status !== 'accepted') continue;
      if (this.liveControlCommands.has(command.id)) continue;
      const dispatch = await this.options.store.inspectOwnerDispatch({
        expectedStoreId: command.originStoreId,
        owner,
        sessionId: command.sessionId,
      });
      if (this.hasUnconfirmedCleanup()) throw new AgentError('shutdown_cleanup_unconfirmed');
      if (dispatch.hasUncommittedAction) throw new AgentError('session_recovery_required');
      if (command.kind === 'input.steer' || command.kind === 'result.include') {
        await this.options.store.rejectCommand({
          expectedStoreId: command.originStoreId,
          owner,
          commandId: command.id,
          reason: 'input_target_stopped',
        });
        continue;
      }
      if (command.kind === 'operation.tool') {
        await this.options.store.rejectCommand({
          expectedStoreId: command.originStoreId,
          owner,
          commandId: command.id,
          reason: 'operation_recovery_required',
          needsReview: true,
        });
        continue;
      }
      if (command.kind === 'job.report' || command.kind === 'job.report.continue') {
        await this.runJobReport(command, owner);
        continue;
      }
      if (command.kind === 'extension.invoke') {
        const receipt = command.receipt;
        if (
          receipt &&
          typeof receipt === 'object' &&
          !Array.isArray(receipt) &&
          receipt.kind === 'nested_action'
        ) {
          await this.options.store.rejectCommand({
            expectedStoreId: command.originStoreId,
            owner,
            commandId: command.id,
            reason: 'nested_action_recovery_required',
            needsReview: true,
          });
          continue;
        }
        const controller = new AbortController();
        const release = this.trackLive(command, owner, controller);
        try {
          await this.extensionHost.run(command, owner, controller);
        } catch (error) {
          const current = await this.options.store.getCommand(command.id);
          if (current?.status === 'accepted' && current.cancelRequestedAt === null)
            await this.options.store.rejectCommand({
              expectedStoreId: command.originStoreId,
              owner,
              commandId: command.id,
              reason: error instanceof AgentError ? error.code : 'action_preparation_failed',
            });
        } finally {
          release();
        }
        continue;
      }
      await this.run(command, owner);
    }
    if (await this.releaseOwner(owner, outputCollectionsOnly)) return;
    if (!commands.length) {
      if (this.extensionHost.hasActiveOperations(owner.sessionId)) return;
      if (
        [...this.active.values()].some(
          (work) =>
            work.owner.sessionId === owner.sessionId && work.owner.generation === owner.generation,
        )
      )
        return;
      // A new exact Session command may have been accepted after the empty list read,
      // causing the atomic release to retain this same owner. Do not classify that
      // normal intake window as recovery; persistent live/unknown work still fails closed.
      const dispatch = await this.options.store.inspectOwnerDispatch({
        expectedStoreId: (await this.options.store.getMetadata()).storeId,
        owner,
        sessionId,
      });
      if (!dispatch.hasUnsettledWork) {
        if (dispatch.hasPendingCommands) continue;
        // The newly accepted command may already have been precisely cancelled.
        // A different Session's accepted work keeps its own scheduling/authority.
        await this.releaseOwner(owner, outputCollectionsOnly);
        return;
      }
      throw new AgentError('session_recovery_required');
    }
  }
}

export async function authorizeAfterTurn(
  this: AgentRuntime,
  scope: StandaloneScope,
  id: string,
  configuration: ChildConfiguration,
) {
  const execution = await this.options.store.getExecution(id);
  const run = execution?.runId ? await this.options.store.getRun(execution.runId) : null;
  const session = await this.options.store.getSession(scope.command.sessionId);
  const retained = run && this.runBindingLeases.get(run.id);
  const policy = retained?.binding.afterTurn;
  if (
    !execution ||
    !run ||
    !session ||
    !['run.start', 'input.follow_up', 'child.start', 'job.report', 'job.report.continue'].includes(
      scope.command.kind,
    ) ||
    !policy ||
    execution.kind !== 'tool' ||
    execution.originCommandId !== scope.command.id ||
    execution.originStoreId !== scope.command.originStoreId
  )
    throw new AgentError('after_turn_not_authorized');
  const decision = await policy.authorize({
    phase: 'request',
    command: freeze(structuredClone(scope.command)),
    run: freeze(structuredClone(run)),
    session: freeze(structuredClone(session)),
    execution: freeze(structuredClone(execution)),
    configuration: freeze(structuredClone(configuration)),
    signal: scope.signal,
  });
  if (!decision.allowed) throw new AgentError('after_turn_not_authorized');
  return {
    revision: decision.revision,
    ...(decision.controlReads ? { controlReads: decision.controlReads } : {}),
    ...(policy.reuseDispatchAuthorization ? { reuseForDelivery: true as const } : {}),
  };
}

export async function onJobSettled(this: AgentRuntime, scope: StandaloneScope, id: string) {
  const execution = await this.options.store.getExecution(id);
  const fact = execution?.afterTurn as { kind?: string; parentRunId?: string } | null;
  if (!execution || fact?.kind !== 'agent_completion' || !fact.parentRunId) return;
  const commandId = `report-${await semanticDigest([execution.originStoreId, id, execution.resultRevision])}`;
  const command = await this.options.store.getCommand(commandId);
  if (
    this.closing ||
    !command ||
    (command.request as { mailboxVersion?: number }).mailboxVersion !== 1
  )
    return;
  const pending: CommandRecord[] = command.status === 'accepted' ? [command] : [];

  let afterSeq = '0';
  for (;;) {
    const page = await this.options.store
      .listAgentMessages({
        expectedStoreId: execution.originStoreId,
        sessionId: execution.sessionId,
        subjectId: command!.subjectId,
        pendingOnly: true,
        afterSeq,
        limit: 100,
      })
      .then(async (page) => ({
        ...page,
        commands: (
          await Promise.all(
            page.items
              .filter((mail) => mail.kind === 'result')
              .map((mail) => this.options.store.getCommand(mail.id)),
          )
        ).filter((item): item is CommandRecord => item !== null),
      }));
    for (const continued of page.commands) {
      if (
        continued.kind === 'job.report.continue' &&
        (continued.request as { originalReportCommandId?: string }).originalReportCommandId ===
          commandId
      )
        pending.push(continued);
    }
    if (page.nextAfterSeq === null) break;
    afterSeq = page.nextAfterSeq;
  }
  const retained = this.runBindingLeases.get(fact.parentRunId);
  if (!retained) return;
  for (const report of pending) {
    if (!this.reportBindings.has(report.id))
      this.reportBindings.set(report.id, {
        binding: retained.binding,
        release: retained.retain(),
      });
  }
  if (pending.length) this.schedule(scope.command.sessionId);
}

export function watchDeferredReport(this: AgentRuntime, command: CommandRecord): void {
  if (this.closing || this.deferredReports.has(command.id)) return;
  const controller = new AbortController();
  const task = (async () => {
    while (!this.closing) {
      controller.signal.throwIfAborted();
      // Read the durable change position before the predicate. A change between
      // these reads remains visible to the next bounded wait.
      const cursor = (await this.options.store.getMetadata()).lastChangeCursor;
      const current = await this.options.store.getCommand(command.id);
      if (current?.status !== 'accepted') {
        const receipt = current?.receipt as { outcome?: string; reason?: string } | undefined;
        // Cancellation or Rewind can settle the command without another report pump.
        // A continuation_admission still transfers this lease to its exact successor.
        if (
          receipt?.outcome === 'cancelled_before_apply' ||
          receipt?.reason === 'context_rewound' ||
          receipt?.outcome === 'context_rewound'
        )
          await this.releaseReportBinding(command.id);
        return;
      }
      const runnable = await this.options.store.listAcceptedCommands(command.sessionId, 200);
      if (runnable.some((item) => item.id === command.id)) {
        this.pendingSessions.set(command.sessionId, 'ordinary');
        this.schedule(command.sessionId);
        return;
      }
      const waiting = this.changeWaits.wait(cursor, controller.signal, 30000);
      this.watchControls();
      await waiting;
    }
  })()
    .catch((error) => {
      if (!this.closing && !controller.signal.aborted)
        this.stopDispatchPolling(command.sessionId, error);
    })
    .finally(() => {
      if (this.deferredReports.get(command.id)?.controller === controller)
        this.deferredReports.delete(command.id);
    });
  this.deferredReports.set(command.id, { controller, task });
}

export function transferContinuedReportBinding(this: AgentRuntime, command: CommandRecord) {
  let retained = this.reportBindings.get(command.id);
  const originalReportCommandId = (command.request as { originalReportCommandId?: string })
    .originalReportCommandId;
  if (!retained && command.kind === 'job.report.continue' && originalReportCommandId) {
    retained = this.reportBindings.get(originalReportCommandId);
    if (retained) {
      this.reportBindings.delete(originalReportCommandId);
      this.reportBindings.set(command.id, retained);
    }
  }
  return retained;
}

export async function releaseReportBinding(this: AgentRuntime, commandId: string) {
  const retained = this.reportBindings.get(commandId);
  if (retained && this.reportBindings.delete(commandId)) await retained.release();
}

/** Mailbox publication and its exact receipt share one durable result identity. */
export async function receiveResultWithReceipt(
  this: AgentRuntime,
  input: Parameters<Store['applyJobReport']>[0],
  targetRunId?: string,
) {
  const receive = async () => {
    const original = await this.options.store.getCommand(input.commandId);
    const version = (original?.request as { mailboxVersion?: number } | undefined)?.mailboxVersion;
    if (version !== 1) throw new AgentError('agent_message_unverifiable');
    await this.options.store.receiveAgentMessages({
      expectedStoreId: input.expectedStoreId,
      owner: input.owner,
      ...(targetRunId === undefined ? {} : { runId: targetRunId }),
      messageIds: [input.commandId],
      resultOptions: {
        authorization: input.authorization,
        activeOnly: input.activeOnly,
        carriedMessageIds: input.carriedMessageIds,
        recovery: input.recovery,
      },
    });
    const command = await this.options.store.getCommand(input.commandId);
    if (!command) throw new AgentError('agent_message_not_found');
    const receipt = command.receipt as { runId?: string; mode?: string };
    const run = receipt.runId ? await this.options.store.getRun(receipt.runId) : null;
    return {
      command,
      run,
      started:
        command.status === 'applied' &&
        receipt.mode === 'idle_new_turn' &&
        run?.isActive === true &&
        run.originCommandId === command.id &&
        !this.runBindingLeases.has(run.id),
    };
  };
  try {
    return await receive();
  } catch (error) {
    // Recover only this invocation's committed receipt. Repeating the same
    // Store admission takes its applied/read-only branch; it cannot choose a
    // different Run or publish another Source.
    const original = await this.options.store.getCommand(input.commandId).catch(() => null);
    if (original?.status !== 'applied') throw error;
    const result = await receive();
    const receipt = result.command.receipt as {
      runId?: string;
      sourceId?: string;
      executionId?: string;
      resultRevision?: string;
      generation?: string;
      mode?: string;
    };
    const execution = receipt.executionId
      ? await this.options.store.getExecution(receipt.executionId)
      : null;
    if (
      !result.run ||
      result.command.id !== original.id ||
      result.command.originStoreId !== input.expectedStoreId ||
      receipt.runId !== result.run.id ||
      receipt.generation !== input.owner.generation ||
      result.run.sessionId !== result.command.sessionId ||
      result.run.originStoreId !== input.expectedStoreId ||
      ((result.run.rootWorkCommandId !== result.command.rootWorkCommandId ||
        result.run.rootWorkSeq !== result.command.rootWorkSeq) &&
        !(
          receipt.mode === 'active' &&
          (execution?.afterTurn as { kind?: string } | null)?.kind === 'agent_completion'
        )) ||
      execution?.resultAcceptance?.runId !== result.run.id ||
      execution.resultAcceptance.sourceId !== receipt.sourceId ||
      execution.resultAcceptance.resultRevision !== receipt.resultRevision ||
      execution.resultRevision !== receipt.resultRevision
    )
      throw new AgentError('report_application_unverifiable');
    return {
      ...result,
      started:
        receipt.mode === 'idle_new_turn' &&
        result.run.isActive &&
        result.run.originCommandId === result.command.id &&
        !this.runBindingLeases.has(result.run.id),
    };
  }
}

export async function carriedAgentMessageIds(
  this: AgentRuntime,
  command: CommandRecord,
  execution: ExecutionRecord,
  signal: AbortSignal,
): Promise<string[]> {
  if (
    !execution.childSessionId ||
    !execution.result ||
    typeof execution.result !== 'object' ||
    Array.isArray(execution.result)
  )
    return [];
  const eligibility = await this.options.store.readHumanWorkEligibility({
    expectedStoreId: command.originStoreId,
    sessionId: command.sessionId,
    subjectId: command.subjectId,
    rootWorkCommandId: command.rootWorkCommandId,
    rootWorkSeq: command.rootWorkSeq,
  });
  if (eligibility.state !== 'eligible') return [];
  const result = execution.result as Record<string, Json>;
  const complete = result.modelContent
    ? await this.resultModelContent(execution, result, command.originStoreId, signal)
    : typeof result.content === 'string'
      ? result.content
      : '';
  if (!complete) return [];
  const ids: string[] = [];
  let afterSeq = '0',
    upperSeq: string | undefined;
  for (;;) {
    const page = await this.options.store.listAgentMessages({
      expectedStoreId: command.originStoreId,
      sessionId: command.sessionId,
      subjectId: command.subjectId,
      confirmedOnly: true,
      pendingOnly: true,
      afterSeq,
      ...(upperSeq === undefined ? {} : { upperSeq }),
      limit: 100,
    });
    upperSeq ??= page.upperSeq;
    for (const mail of page.items) {
      if (
        mail.kind !== 'message' ||
        mail.state !== 'accepted' ||
        mail.sourceSessionId !== execution.childSessionId ||
        mail.targetRunId !== null
      )
        continue;
      const original = await this.options.store.getCommand(mail.id);
      if (
        (original?.request as { carrierExecutionId?: string } | null)?.carrierExecutionId !==
          execution.id ||
        original?.rootWorkCommandId !== execution.rootWorkCommandId ||
        original.rootWorkSeq !== execution.rootWorkSeq
      )
        continue;
      const body = utf8Body(await this.readBody(mail.body, signal, command.originStoreId));
      if (body.length && complete.includes(body)) ids.push(mail.id);
      if (ids.length === 100) return ids;
    }
    if (page.nextAfterSeq === null) return ids;
    afterSeq = page.nextAfterSeq;
  }
}

/** Compatibility for persisted reports created before the shared mailbox protocol. */
export async function receiveLegacyReports(
  this: AgentRuntime,
  run: RunRecord,
  owner: OwnerRef,
  signal: AbortSignal,
): Promise<number> {
  let received = 0,
    afterSeq = '0';
  let upperSeq: string | undefined;
  for (;;) {
    signal.throwIfAborted();
    const page = await this.options.store.listPendingJobReports({
      expectedStoreId: run.originStoreId,
      sessionId: run.sessionId,
      afterSeq,
      ...(upperSeq === undefined ? {} : { upperSeq }),
      limit: 100,
    });
    upperSeq ??= page.upperSeq;
    for (const command of page.commands) {
      const carrier = await this.options.store.getExecution(
        (command.request as { executionId: string }).executionId,
      );
      if (!carrier || (carrier.afterTurn as { kind?: string } | null)?.kind !== 'agent_completion')
        continue;
      const carriedMessageIds = await this.carriedAgentMessageIds(command, carrier, signal);
      const applied = await this.receiveResultWithReceipt({
        expectedStoreId: run.originStoreId,
        owner,
        commandId: command.id,
        authorization: null,
        activeOnly: true,
        carriedMessageIds,
      });
      // Active consumption can precede the report pump. Move the same exact
      // continuation lease before settling or deferring this subscription.
      this.transferContinuedReportBinding(applied.command);
      if (applied.command.status === 'applied') {
        received++;
        await this.releaseReportBinding(command.id);
      } else if (applied.command.status === 'accepted') this.watchDeferredReport(applied.command);
      else await this.releaseReportBinding(command.id);
    }
    if (page.nextAfterSeq === null) return received;
    afterSeq = page.nextAfterSeq;
  }
}

export async function authorizeJobReport(
  this: AgentRuntime,
  command: CommandRecord,
  carrier: ExecutionRecord,
  dispatch: RunRecord,
  binding: RunBinding,
  signal: AbortSignal,
): Promise<import('../storage/types').AfterTurnAuthorization | null> {
  const fact = carrier.afterTurn as {
    sourceExecutionId: string;
    configuration: ChildConfiguration;
  } | null;
  if (!fact || !binding.afterTurn || this.closing || reportAuthorizedAtDispatch(carrier.afterTurn))
    return null;
  const [execution, session] = await Promise.all([
    this.options.store.getExecution(fact.sourceExecutionId),
    this.options.store.getSession(command.sessionId),
  ]);
  const origin = execution && (await this.options.store.getCommand(execution.originCommandId));
  if (!execution || !session || !origin) return null;
  const decision = await binding.afterTurn.authorize({
    phase: 'apply',
    command: freeze(structuredClone(origin)),
    run: freeze(structuredClone(dispatch)),
    session: freeze(structuredClone(session)),
    execution: freeze(structuredClone(execution)),
    configuration: freeze(structuredClone(fact.configuration)),
    signal,
  });
  return decision.allowed
    ? {
        revision: decision.revision,
        ...(decision.controlReads ? { controlReads: decision.controlReads } : {}),
      }
    : null;
}

export async function runJobReport(this: AgentRuntime, command: CommandRecord, owner: OwnerRef) {
  let retained = this.transferContinuedReportBinding(command);
  if (!retained) {
    const parentRunId = (command.request as { parentRunId?: string }).parentRunId;
    const parent = parentRunId && this.runBindingLeases.get(parentRunId);
    if (parent) {
      retained = { binding: parent.binding, release: parent.retain() };
      this.reportBindings.set(command.id, retained);
    }
  }
  const controller = new AbortController();
  const release = this.trackLive(command, owner, controller);
  let deferred = false;
  try {
    const originalCarrier = await this.options.store.getExecution(
      (command.request as { executionId: string }).executionId,
    );
    const subscription = originalCarrier?.afterTurn as
      | { kind?: string; authorization?: unknown }
      | null
      | undefined;
    if (!originalCarrier || subscription?.kind !== 'agent_completion')
      throw new AgentError('report_unverifiable');
    const carriedMessageIds = await this.carriedAgentMessageIds(
      command,
      originalCarrier,
      controller.signal,
    );
    {
      const active = await this.receiveResultWithReceipt({
        expectedStoreId: command.originStoreId,
        owner,
        commandId: command.id,
        authorization: null,
        activeOnly: true,
        carriedMessageIds,
      });
      if (active.command.status !== 'accepted') return;
      const reason = (active.command.receipt as { reason?: string }).reason;
      if (reason !== 'idle_authorization_required') {
        deferred = true;
        this.watchDeferredReport(active.command);
        return;
      }
    }
    // Queue-only results need no retained configuration or automatic wake.
    // A later active Run consumes the durable mail through its regular checkpoint.
    if (!retained?.binding.afterTurn && !subscription.authorization) return;
    if (!retained) {
      await this.options.store.rejectCommand({
        expectedStoreId: command.originStoreId,
        owner,
        commandId: command.id,
        reason: 'report_recovery_required',
        needsReview: true,
      });
      return;
    }
    const request = command.request as { parentRunId: string };
    const run = await this.options.store.getRun(request.parentRunId);
    const dispatchSnapshot = (
      run?.configuration as {
        snapshot?: { agentCompletionWake?: string; agentCompletionBatchStatus?: boolean };
      } | null
    )?.snapshot;
    if (
      dispatchSnapshot?.agentCompletionWake === 'after_parent_turn' &&
      dispatchSnapshot.agentCompletionBatchStatus === true &&
      !subscription.authorization
    )
      return;
    const authorization = run
      ? await this.authorizeJobReport(
          command,
          originalCarrier,
          run,
          retained.binding,
          controller.signal,
        )
      : null;
    const applied = await this.receiveResultWithReceipt({
      expectedStoreId: command.originStoreId,
      owner,
      commandId: command.id,
      authorization,
      carriedMessageIds,
    });
    if (applied.started && applied.run) {
      if (this.runBindingLeases.has(applied.run.id)) return;
      this.reportBindings.delete(command.id);
      await this.executeRun(
        applied.command,
        owner,
        applied.run,
        { ...retained.binding, dispose: retained.release },
        controller,
      );
      return;
    }
    if (applied.command.status === 'accepted') {
      deferred = true;
      this.watchDeferredReport(applied.command);
    }
  } catch (error) {
    if (
      error instanceof AgentError &&
      ['session_busy', 'execution_group_fenced'].includes(error.code)
    ) {
      deferred = true;
      this.watchDeferredReport(command);
      return;
    }
    await this.options.store.rejectCommand({
      expectedStoreId: command.originStoreId,
      owner,
      commandId: command.id,
      reason: error instanceof AgentError ? error.code : 'report_preparation_failed',
      needsReview: true,
    });
  } finally {
    release();
    if (!deferred) await this.releaseReportBinding(command.id);
  }
}
