import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecutionCoordinator } from '../../execution-runtime/coordinator';
import type { DenialEvidence } from '../../execution-runtime/diagnosis';
import { reviewRecovery } from '../../execution-runtime/policy';
import type { JobDefinition, JobHandle, StopConfirmation, ToolResult } from '../../extensions';
import { JobStartError } from '../../extensions';
import { executionArtifactId } from '../../extensions/artifact-id';
import {
  beginWindowsShellDiagnostic,
  bindWindowsShellDiagnostic,
} from '../../jobs/windows-shell-diagnostics';
import { canonicalJson } from '../../json';
import type { FinishExecutionInput } from '../../storage/port';
import {
  isStorageRequestSettled,
  isStorageTransactionUnconfirmed,
} from '../../storage/transaction-state';
import {
  AgentError,
  type ExecutionRecord,
  type Json,
  type RequirementEvaluation,
} from '../../storage/types';
import { AuthorizationCheckUnavailableError } from '../authorization-check-feedback';
import { AuthorizationCheckRejectedError, isPublicAuthorizationDeniedError } from '../interactions';
import { authorizationDeniedContent, type StandaloneScope } from './contracts';
import type { UnifiedExecution } from './core';
import { captureCheckoutIdentity, captureWorktreeObservation } from './worktree-observation';

export async function job(
  this: UnifiedExecution,
  scope: StandaloneScope,
  input: {
    executionId: string;
    definition: JobDefinition;
    request: Json;
    source: Json;
    cancelWithParent: boolean;
    resumedChild?: JobHandle | 'activation';
  },
): Promise<void> {
  return this.liveScope(scope, input.executionId, (bound) => this.performJob(bound, input));
}

export async function performJob(
  this: UnifiedExecution,
  scope: StandaloneScope,
  input: {
    executionId: string;
    definition: JobDefinition;
    request: Json;
    source: Json;
    cancelWithParent: boolean;
    resumedChild?: JobHandle | 'activation';
  },
): Promise<void> {
  const { executionId, definition } = input;
  const existing = await this.options.store.getExecution(executionId);
  if (!existing) throw new AgentError('execution_not_found');
  scope = { ...scope, requirements: existing.requirements };
  const operation = scope.command.request as Record<string, Json> | null;
  const isBuiltinShellJob =
    existing.kind === 'job' &&
    scope.command.kind === 'operation.job' &&
    operation?.extensionId === 'builtin.shell' &&
    definition.id === 'shell.command' &&
    definition.version === '1';
  const resources = definition.resources;
  if (input.resumedChild && input.resumedChild !== 'activation') {
    const reference = input.resumedChild.reference as Record<string, Json>;
    const run =
      typeof reference.runId === 'string' && (await this.options.store.getRun(reference.runId));
    if (
      existing.kind !== 'job' ||
      !existing.childSessionId ||
      !run ||
      !['dispatching', 'running'].includes(existing.status) ||
      existing.ownerGeneration !== scope.owner.generation ||
      existing.definitionId !== definition.id ||
      existing.definitionVersion !== definition.version ||
      reference.kind !== 'child_session' ||
      reference.childSessionId !== existing.childSessionId ||
      run.originCommandId !== `child-start-${existing.id}` ||
      reference.commandId !== run.originCommandId ||
      run.sessionId !== existing.childSessionId ||
      canonicalJson(existing.input) !== canonicalJson(input.request) ||
      (existing.reference !== null &&
        canonicalJson(existing.reference) !== canonicalJson(input.resumedChild.reference))
    )
      throw new AgentError('child_recovery_changed');
  } else if (input.resumedChild === 'activation') {
    if (
      existing.kind !== 'job' ||
      !existing.childSessionId ||
      existing.status !== 'dispatching' ||
      existing.ownerGeneration !== scope.owner.generation ||
      existing.definitionId !== definition.id ||
      existing.definitionVersion !== definition.version ||
      existing.reference !== null
    )
      throw new AgentError('child_recovery_changed');
  } else
    await this.prepare(scope, {
      executionId,
      stepId: `operation-${scope.command.id}`,
      callId: scope.command.id,
      kind: 'job',
      definitionId: definition.id,
      definitionVersion: definition.version,
      input: input.request,
      decisionSource: input.source,
      cancelWithParent: input.cancelWithParent,
    });
  const shellDiagnostic =
    isBuiltinShellJob && !input.resumedChild ? beginWindowsShellDiagnostic(executionId) : undefined;
  let release: (() => void | Promise<void>) | undefined;
  let handle: JobHandle | undefined =
    input.resumedChild && input.resumedChild !== 'activation' ? input.resumedChild : undefined;
  let attempted = Boolean(handle);
  let observedTerminal = false;
  let startingCheckout: string | undefined;
  let supervisionEnded = false;
  let confirmation: StopConfirmation | undefined;
  let cancellation: Promise<void> | undefined;
  let result: ToolResult | undefined;
  let coordinator: ExecutionCoordinator | undefined;
  const cancel = () => {
    if (!handle || cancellation) return;
    cancellation = definition.cancel(handle).then(
      (value) => {
        confirmation = value;
      },
      () => {
        confirmation = { status: 'unknown' };
      },
    );
  };
  const observe = async (terminalOnly = false, evidence?: DenialEvidence) => {
    if (!handle) throw new AgentError('child_handle_unavailable');
    for await (const event of definition.observe(handle)) {
      if (observedTerminal) throw new AgentError('job_event_after_terminal');
      if (event.type === 'terminal') {
        if (
          !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(event.result.outcome) ||
          typeof event.result.content !== 'string'
        )
          throw new AgentError('invalid_job_result');
        result = event.result;
        if (result.modelImages !== undefined) throw new AgentError('job_images_unsupported');
        if (result.modelContent) {
          if (
            result.modelContent.kind !== 'artifact' ||
            result.modelContent.encoding !== 'utf-8' ||
            !this.options.validateArtifacts
          )
            throw new AgentError('model_content_invalid');
          await this.options.validateArtifacts(scope, [result.modelContent.reference]);
        }
        if (result.artifactRefs?.length) {
          if (!this.options.validateArtifacts)
            throw new AgentError('artifact_references_unavailable');
          await this.options.validateArtifacts(scope, result.artifactRefs);
        }
        observedTerminal = true;
        supervisionEnded = event.supervision === 'ended';
        if (!supervisionEnded)
          result = {
            outcome: 'outcome_unknown',
            content: 'job_stop_unconfirmed',
            details: { actualResult: JSON.parse(JSON.stringify(event.result)) as Json },
          };
      } else if (!terminalOnly) {
        if (event.type === 'output') evidence?.add(event.stream, event.content);
        const stream = event.type === 'progress' ? 'progress' : event.stream;
        const content =
          event.type === 'progress'
            ? JSON.stringify(event.value)
            : event.type === 'output'
              ? event.content
              : '';
        await this.options.store.appendExecutionOutput({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          executionId,
          stream,
          content,
          ...(event.type === 'output_dropped' ? { droppedBytes: event.bytes } : {}),
        });
      }
    }
    if (!observedTerminal) throw new AgentError('job_terminal_missing');
  };
  try {
    if (!input.resumedChild && definition.recovery && definition.reconcile) {
      const extension = scope.bindings?.extensions.find((candidate) =>
        candidate.jobs?.some(
          (job) => job.id === definition.id && job.version === definition.version,
        ),
      );
      if (!extension || !definition.recovery.version)
        throw new AgentError('job_recovery_manifest_unavailable');
      await this.options.store.sealJobRecoveryManifest({
        expectedStoreId: scope.command.originStoreId,
        owner: scope.owner,
        executionId,
        manifest: {
          extensionId: extension.id,
          extensionVersion: extension.version,
          adapterId: definition.id,
          adapterVersion: definition.version,
          inputSchema: definition.inputSchema,
          resources: (definition.resources ?? null) as Json,
          recovery: {
            version: definition.recovery.version,
            configuration: structuredClone(definition.recovery.configuration),
          },
        },
      });
    }
    let dispatchAuthorization: Awaited<ReturnType<UnifiedExecution['dispatch']>> | undefined;
    const admit = this.options.jobAdmission?.(definition);
    if (input.resumedChild) {
      const releaseAdmission = await admit?.(scope);
      let releaseResources: (() => void) | undefined;
      release = () => {
        releaseResources?.();
        releaseAdmission?.();
      };
      releaseResources = await this.options.resources.acquire(
        resources,
        { sessionId: scope.command.sessionId, workspaceId: scope.workspaceId },
        scope.signal,
      );
    } else {
      const acquired = await this.acquireDispatch(
        scope,
        executionId,
        definition.id,
        definition.version,
        input.request,
        input.source,
        resources,
        {
          kind: 'job',
          ...(shellDiagnostic ? { onJobDiagnosticPhase: shellDiagnostic.mark } : {}),
          ...(admit ? { admit: (signal) => admit({ ...scope, signal }) } : {}),
        },
      );
      release = acquired.release;
      dispatchAuthorization = acquired.authorization;
      shellDiagnostic?.mark('dispatchAccepted');
    }
    const releaseExecutionResources = release;
    const releaseBinding = scope.bindings?.retain();
    release = async () => {
      releaseExecutionResources?.();
      await releaseBinding?.();
    };
    scope.signal.throwIfAborted();
    attempted = true;
    // A path can be replaced while the process is running. Record an observation
    // only when the trusted launch directory and the terminal receipt agree.
    if (isBuiltinShellJob && !input.resumedChild) {
      const workdir = (input.request as Record<string, Json> | null)?.workdir;
      const rootUri = scope.bindings?.executionRoot?.effectiveRootUri;
      if (rootUri && typeof workdir === 'string') {
        try {
          startingCheckout = captureCheckoutIdentity(
            scope.bindings?.sources,
            resolve(fileURLToPath(rootUri), workdir),
          );
        } catch {
          /* No identity, no historical observation. */
        }
      }
    }
    handle =
      (input.resumedChild !== 'activation' ? input.resumedChild : undefined) ??
      (await definition.start(
        input.request,
        bindWindowsShellDiagnostic(
          {
            sessionId: scope.command.sessionId,
            rootWorkCommandId: scope.command.rootWorkCommandId,
            executionId,
            signal: scope.signal,
            dispatchAuthorization,
            ...(definition.resultArtifacts &&
            this.options.artifacts &&
            typeof operation?.extensionId === 'string'
              ? {
                  resultArtifacts: {
                    publish: async (value: {
                      key: string;
                      content: Uint8Array;
                      mediaType: string;
                    }) => {
                      if (!/^[A-Za-z0-9_.-]{1,128}$/.test(value.key))
                        throw new AgentError('artifact_key_invalid');
                      const ref = await this.options.artifacts!.publish({
                        expectedStoreId: scope.command.originStoreId,
                        sessionId: scope.command.sessionId,
                        subjectId: scope.command.subjectId,
                        refId: await executionArtifactId(
                          scope.command.originStoreId,
                          scope.command.sessionId,
                          executionId,
                          operation.extensionId as string,
                          value.key,
                        ),
                        scope: { kind: 'execution', id: executionId },
                        content: value.content,
                        mediaType: value.mediaType,
                      });
                      return {
                        id: ref.id,
                        mediaType: ref.mediaType,
                        size: ref.size,
                        scope: ref.scope,
                      };
                    },
                  },
                }
              : {}),
          },
          shellDiagnostic,
        ),
      ));
    if (existing.status !== 'running' || !input.resumedChild)
      await this.options.store.markRunning({
        expectedStoreId: scope.command.originStoreId,
        owner: scope.owner,
        executionId,
        reference: handle.reference,
      });
    shellDiagnostic?.mark('storeRunning');
    scope.signal.addEventListener('abort', cancel, { once: true });
    if (scope.signal.aborted) cancel();
    if (isBuiltinShellJob && !input.resumedChild && dispatchAuthorization) {
      const authorization = dispatchAuthorization;
      coordinator = new ExecutionCoordinator();
      await coordinator.supervise(handle, {
        async observe(evidence) {
          await observe(false, evidence);
          return result!;
        },
        cancelled: () => scope.signal.aborted || !!cancellation || !supervisionEnded,
        async retire() {
          await definition.dispose(handle!);
          handle = undefined;
        },
        attach(next) {
          handle = next;
          observedTerminal = false;
          supervisionEnded = false;
          if (scope.signal.aborted) cancel();
        },
        review: (host, proposal, original) =>
          reviewRecovery(
            {
              store: this.options.store,
              permissions: scope.bindings?.permissions ?? this.options.permissions,
              signal: scope.signal,
              owner: scope.owner,
              rootWorkCommandId: scope.command.rootWorkCommandId,
              resourcesHeldByAncestor: scope.resourcesHeldByAncestor,
              checkFreshness: scope.checkFreshness,
              reviewDetails: this.interactionScope(scope, existing.id).reviewDetails,
              confirmRecovery: (binding, request, verify) =>
                this.interactions.confirmShellRecovery(
                  this.interactionScope(scope, existing.id),
                  existing,
                  binding,
                  request,
                  verify,
                ),
              admit: async () => {
                await this.requirements(scope, 'dispatch', existing.id);
                await this.options.dispatchAdmission?.(scope.signal);
              },
            },
            existing,
            authorization,
            host,
            proposal,
            original,
          ),
      });
    } else await observe();
    if (!supervisionEnded) {
      cancel();
      await cancellation;
    }
  } catch (error) {
    if (error instanceof JobStartError) {
      handle = error.handle;
      if (!handle) attempted = false;
    }
    if (handle && !supervisionEnded) {
      cancel();
      await cancellation;
    }
    let observedChildCancellation = false;
    if (error instanceof JobStartError && handle && !observedTerminal) {
      try {
        await observe(true);
        observedChildCancellation = observedTerminal;
      } catch {
        /* Keep the original handle when its admission result remains unknown. */
      }
    }
    if (
      input.resumedChild &&
      handle &&
      scope.signal.aborted &&
      !observedTerminal &&
      (confirmation?.status === 'stopped' || confirmation?.status === 'already_finished')
    ) {
      try {
        // Only trusted child supervision may read its original Run after a known stop.
        // An external adapter's stop confirmation does not prove its business result.
        await observe(true);
        observedChildCancellation = observedTerminal && supervisionEnded;
      } catch {
        /* Preserve unknown when the original child result cannot be verified. */
      }
    }
    if (!observedChildCancellation) {
      // The durable cancellation can reach an ancestor/resource checkpoint
      // before the independent Job scope observes its AbortSignal. Settle only
      // the exact, still-undispatched original; never infer a stopped effect.
      let cancelled =
        scope.signal.aborted ||
        (error instanceof JobStartError &&
          !handle &&
          error.message === 'cancelled_before_dispatch');
      if (
        !attempted &&
        !cancelled &&
        error instanceof AgentError &&
        ['cancel_requested', 'execution_cancel_requested', 'cancelled_before_dispatch'].includes(
          error.code,
        )
      ) {
        const current = await this.options.store.getExecution(executionId);
        cancelled =
          current?.id === existing.id &&
          current.kind === 'job' &&
          current.status === 'planned' &&
          current.authorization?.dispatched !== true &&
          current.originStoreId === scope.command.originStoreId &&
          current.originCommandId === scope.command.id &&
          current.sessionId === scope.command.sessionId &&
          current.runId === existing.runId &&
          current.ownerGeneration === scope.owner.generation &&
          current.cancelRequestedAt !== null;
      }
      result = {
        outcome: attempted ? 'outcome_unknown' : cancelled ? 'cancelled' : 'failed',
        content:
          !attempted && error instanceof AuthorizationCheckUnavailableError
            ? error.message
            : !attempted && !input.resumedChild && isPublicAuthorizationDeniedError(error)
              ? authorizationDeniedContent('job', error.reason)
              : error instanceof AgentError
                ? error.code
                : error instanceof JobStartError
                  ? error.message
                  : 'job_failed',
        details: {
          adapterAttempted: attempted,
          ...(error instanceof AuthorizationCheckUnavailableError
            ? { code: error.code, authorizationCheck: error.check }
            : {}),
          ...(!attempted && !input.resumedChild && isPublicAuthorizationDeniedError(error)
            ? {
                code: error.code,
                reason: error.reason,
                ...(error instanceof AuthorizationCheckRejectedError &&
                definition.id === 'shell.command'
                  ? { automaticShellDenial: true }
                  : {}),
              }
            : {}),
          stopConfirmation: confirmation
            ? (JSON.parse(JSON.stringify(confirmation)) as Json)
            : null,
        },
      };
    }
  } finally {
    scope.signal.removeEventListener('abort', cancel);
    await cancellation;
  }
  try {
    if (coordinator && result) result = coordinator.finish(result);
    const worktreeObservation =
      isBuiltinShellJob && observedTerminal
        ? captureWorktreeObservation(scope.bindings?.sources, definition.id, result!)
        : undefined;
    await this.finishJobResult(
      scope,
      existing,
      result!,
      startingCheckout === worktreeObservation ? worktreeObservation : undefined,
    );
  } finally {
    try {
      shellDiagnostic?.finish(result?.outcome ?? 'outcome_unknown');
    } catch {}
    if (
      attempted &&
      !supervisionEnded &&
      confirmation?.status !== 'stopped' &&
      confirmation?.status !== 'already_finished' &&
      release
    ) {
      // An unconfirmed live process still owns its permit; a local error cannot invent exit.
      this.unconfirmedJobs.set(executionId, { definition, handle, release });
      release = undefined;
    } else {
      await this.disposeJob(executionId, definition, handle, release);
    }
  }
}

const terminalWriteRetryMs = [10, 30] as const;

async function finishChildJobWrite(
  runtime: UnifiedExecution,
  execution: ExecutionRecord,
  input: FinishExecutionInput,
): Promise<void> {
  const store = runtime.options.store;
  for (let retries = 0; ; retries++) {
    try {
      await store.finishExecution(input);
      return;
    } catch (error) {
      if (
        error instanceof AgentError &&
        error.code === 'child_execution_unsettled' &&
        !isStorageTransactionUnconfirmed(error)
      )
        throw error;
      const rollbackConfirmed =
        isStorageRequestSettled(error) &&
        !isStorageTransactionUnconfirmed(error) &&
        error instanceof AgentError &&
        /^(?:SQLITE_BUSY|SQLITE_BUSY_RECOVERY|SQLITE_BUSY_SNAPSHOT|SQLITE_BUSY_TIMEOUT)$/.test(
          error.code,
        );
      const current = await store.getExecution(execution.id).catch(() => null);
      const same =
        current?.id === input.executionId &&
        current.sessionId === execution.sessionId &&
        current.originCommandId === execution.originCommandId &&
        current.originStoreId === input.expectedStoreId &&
        current.ownerGeneration === input.owner.generation &&
        current.rootWorkCommandId === execution.rootWorkCommandId &&
        current.rootWorkSeq === execution.rootWorkSeq &&
        current.parentExecutionId === execution.parentExecutionId &&
        current.runId === execution.runId &&
        current.attempt === execution.attempt &&
        current.childSessionId === execution.childSessionId &&
        current.kind === 'job' &&
        current.definitionId === execution.definitionId &&
        current.definitionVersion === execution.definitionVersion;
      if (
        same &&
        current.status === input.status &&
        BigInt(current.resultRevision) === BigInt(execution.resultRevision) + 1n &&
        canonicalJson(current.result) === canonicalJson(input.result)
      )
        return;
      const delay = terminalWriteRetryMs[retries];
      if (
        !rollbackConfirmed ||
        delay === undefined ||
        !same ||
        current.resultRevision !== execution.resultRevision ||
        !['planned', 'dispatching', 'running'].includes(current.status)
      ) {
        // No request bodies or tool output, and at most one record for this attempt.
        const code = error instanceof AgentError ? error.code : 'storage_error';
        const id = /^[a-zA-Z0-9_-]{1,80}$/.test(execution.id) ? execution.id : 'unavailable';
        try {
          process.stderr.write(
            `${JSON.stringify({
              code: 'child_terminal_write_unconfirmed',
              executionId: id,
              reason: /^[a-zA-Z0-9_]{1,80}$/.test(code) ? code : 'storage_error',
              retries,
            })}\n`,
          );
        } catch {
          // Diagnostics are best-effort and cannot replace the settlement error.
        }
        throw error;
      }
      // The storage request has ended and this carrier has no terminal result.
      // Do not replay the adapter, re-evaluate requirements, or ignore the owner fence.
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

export async function finishJobResult(
  this: UnifiedExecution,
  scope: StandaloneScope,
  execution: ExecutionRecord,
  result: ToolResult,
  worktreeObservation?: string,
): Promise<void> {
  const owner = {
    expectedStoreId: scope.command.originStoreId,
    owner: scope.owner,
    executionId: execution.id,
  };
  for (;;) {
    let requirements: RequirementEvaluation[] = [];
    if (result.outcome === 'succeeded') {
      try {
        requirements = await this.requirements(scope, 'completion', execution.id);
      } catch (error) {
        result = {
          outcome: 'failed',
          content: error instanceof AgentError ? error.code : 'necessary_condition_failed',
          details: { actualResult: JSON.parse(JSON.stringify(result)) as Json },
        };
      }
    }
    try {
      const input: FinishExecutionInput = {
        ...owner,
        status: result.outcome,
        result: JSON.parse(
          JSON.stringify({
            ...result,
            worktreeObservation,
          }),
        ) as Json,
        requirements,
      };
      if (execution.childSessionId)
        await finishChildJobWrite(this, execution, structuredClone(input));
      else await this.options.store.finishExecution(input);
      return;
    } catch (error) {
      if (
        !execution.childSessionId ||
        result.outcome !== 'succeeded' ||
        !(error instanceof AgentError) ||
        error.code !== 'child_execution_unsettled' ||
        isStorageTransactionUnconfirmed(error) ||
        !this.options.waitForChange
      )
        throw error;
    }
    // Late work in the child Session can race the observer's last check. The failed
    // transaction committed nothing; keep the original Job under this owner and retry its result.
    for (;;) {
      const snapshot = await this.options.store.inspectChildSettlement(owner);
      if (snapshot.outcomeUnknown || snapshot.cancelRequested || scope.signal.aborted) {
        const cancelled = snapshot.cancelRequested && !snapshot.pending && !snapshot.outcomeUnknown;
        result = {
          outcome: cancelled ? 'cancelled' : 'outcome_unknown',
          content: cancelled ? 'cancel_requested' : 'child_settlement_unconfirmed',
          ...(result.details !== undefined ? { details: result.details } : {}),
        };
        break;
      }
      if (!snapshot.pending) break;
      try {
        await this.options.waitForChange!(snapshot.cursor, scope.signal, 30000);
      } catch (error) {
        if (!scope.signal.aborted) throw error;
      }
    }
  }
}

export async function disposeJob(
  this: UnifiedExecution,
  executionId: string,
  definition: JobDefinition,
  handle: JobHandle | undefined,
  release: (() => void | Promise<void>) | undefined,
) {
  try {
    if (handle) await definition.dispose(handle);
  } catch (error) {
    this.unconfirmedJobs.set(executionId, { definition, handle, release: release ?? (() => {}) });
    throw error;
  }
  await release?.();
}

export async function stopUnconfirmedJobs(this: UnifiedExecution): Promise<void> {
  await Promise.allSettled(
    [...this.unconfirmedJobs].map(async ([id, job]) => {
      if (!job.handle) return;
      const confirmation = await job.definition.cancel(job.handle);
      if (confirmation.status !== 'stopped' && confirmation.status !== 'already_finished') return;
      await job.definition.dispose(job.handle);
      await job.release();
      this.unconfirmedJobs.delete(id);
    }),
  );
  // A failed or unconfirmed cancel still owns the original handle and permit.
  // The host must retain its Store/profile resources rather than claim exit.
  if (this.unconfirmedJobs.size) throw new AgentError('shutdown_cleanup_unconfirmed');
}
