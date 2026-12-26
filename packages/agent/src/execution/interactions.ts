import {
  consumesExecutionConfirmation,
  type ExecutionConfirmationProof,
  type PreparedExecutionConfirmation,
  sameExecutionConfirmation,
} from '../execution-confirmation';
import type {
  AcceptedInformation,
  AuthorizationRequest,
  PermissionDecision,
  Permissions,
} from '../extensions';
import { type FileEditBatchPlan, fileEditBatchApproval } from '../file-edit-batch-plan';
import { canonicalJson, semanticDigest } from '../json';
import {
  type ApprovalOption,
  approvalOptions,
  type GrantUse,
  isShellHandoffContract,
  parseGrantOffer,
  sameCapability,
  selectedApprovalOption,
} from '../permission-grants';
import type {
  AutoAuthorizationEvidence,
  ExecutionAdmission,
  ReadAuthorizationCheckInput,
  Store,
} from '../storage/port';
import {
  AgentError,
  type ExecutionRecord,
  type InformationPermissionStamp,
  type InteractionRecord,
  type Json,
  type OwnerRef,
  type RequirementEvaluation,
  type RequirementRef,
} from '../storage/types';
import { AuthorizationCheckUnavailableError } from './authorization-check-feedback';
import {
  type AuthorizationChangeWait,
  AuthorizationRefreshRequired,
  FileEditBatchRequiresIndependentReview,
  modeControlsChanged,
} from './authorization-refresh';
import {
  canCommitShellRead,
  independentRead,
  type ToolDispatchAdmission,
} from './tool-dispatch-admission';

function handoffDetail(reason: string | undefined) {
  switch (reason) {
    case 'payload':
      return '请确认命令要发送的文件和内容。';
    case 'recipient':
      return '请确认接收数据的服务和账号。';
    case 'target':
      return '请确认命令实际操作的目标和范围。';
    case 'side_effects':
      return '请确认命令附带的其他操作。';
    case 'authority':
      return '请确认本次操作是否在你的授权范围内。';
    default:
      return undefined;
  }
}

/** Compose only from the trusted policy portion, never from model-supplied tool input.
 * The durable option label is visible on every surface before the choice is made. */
function presentedApprovalOptions(
  request: AuthorizationRequest,
  policy: Json,
  options: readonly ApprovalOption[],
): readonly ApprovalOption[] {
  if (
    request.kind !== 'job' ||
    request.definitionId !== 'shell.command' ||
    request.definitionVersion !== '1'
  )
    return options;
  const pending: Json[] = [policy];
  while (pending.length) {
    const entry = pending.pop();
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (entry.windowsNativeUserProcess === true)
      return options.map((option) =>
        option.kind === 'once'
          ? {
              ...option,
              presentation: {
                label: '仅此次：当前 Windows 用户文件和网络（不限工作区）',
                details: [
                  '此命令将以当前 Windows 用户权限运行，可访问该用户的文件和网络，不限于工作区。',
                ],
              },
            }
          : option,
      );
    if (Array.isArray(entry.policies)) {
      for (const leaf of entry.policies) {
        if (
          entry.kind === 'parent_child_permission_intersection' &&
          leaf &&
          typeof leaf === 'object' &&
          !Array.isArray(leaf)
        )
          pending.push(leaf.request ?? null);
        else pending.push(leaf);
      }
    }
    if (entry.kind === 'approval_after_check_timeout' && entry.originalRequest)
      pending.push(entry.originalRequest);
  }
  return options;
}

/** Public authorization reasons are distinct from private adapter errors. */
export class AuthorizationDeniedError extends AgentError {
  readonly reason: string;
  constructor(code: 'permission_denied' | 'approval_denied', reason: string) {
    super(code, reason);
    this.reason = reason;
  }
}

/** A checker refusal is a denied tool decision, never a human request to stop work. */
export class AuthorizationCheckRejectedError extends AuthorizationDeniedError {
  constructor(reason: string) {
    super('permission_denied', reason);
  }
}

const publicDenials = new WeakSet<AuthorizationDeniedError>();
/** Only an actual gate decision may publish a reason; adapter-thrown lookalikes are private. */
export function isPublicAuthorizationDeniedError(
  error: unknown,
): error is AuthorizationDeniedError {
  return error instanceof AuthorizationDeniedError && publicDenials.has(error);
}
function publicDenial(reason: string, automatic = false) {
  const error = automatic
    ? new AuthorizationCheckRejectedError(reason)
    : new AuthorizationDeniedError('permission_denied', reason);
  publicDenials.add(error);
  return error;
}

/** Exact saved cancellation of an information-only Question, never an effect result. */
export class QuestionCancelledError extends AgentError {
  readonly interaction: Readonly<InteractionRecord>;
  constructor(interaction: Readonly<InteractionRecord>) {
    super('execution_cancel_requested');
    this.interaction = interaction;
  }
}

export type AdmissionPhase =
  | 'gateEntered'
  | 'policyStarted'
  | 'policyReturned'
  | 'reviewStarted'
  | 'reviewReturned';
export interface InteractionScope {
  onAdmissionPhase?: (phase: AdmissionPhase) => void;
  /** Direct reads validate context at dispatch. Other decisions validate before review too. */
  onDirectRead?: () => void;
  readAdmission?: ToolDispatchAdmission;
  final?: boolean;
  fileEditBatch?: FileEditBatchPlan;
  resourcesHeldByAncestor?: boolean;
  executionConfirmation?: PreparedExecutionConfirmation | null;
  prepareExecutionConfirmation?: (
    execution: ExecutionAdmission,
  ) => Promise<PreparedExecutionConfirmation | null>;
  authorizeParent?: (
    request: AuthorizationRequest,
    decision: PermissionDecision,
    parentExecutionId: string | null,
  ) => Promise<AutoAuthorizationEvidence | null>;
  previousCheck?: ReadAuthorizationCheckInput;
  previousPolicy?: PermissionDecision;
  check?: (
    decision: PermissionDecision,
    signal: AbortSignal,
    verifyFreshReview: (signal: AbortSignal) => Promise<void>,
  ) => Promise<ReadAuthorizationCheckInput | AutoAuthorizationEvidence | null>;
  expectedStoreId: string;
  owner: OwnerRef;
  executionId: string;
  signal: AbortSignal;
  requiredRefs: readonly RequirementRef[];
  /** Set only by the executing host from the actual Tool/Action resource declaration. */
  informationResourcesHeld?: boolean;
  requirements(): Promise<RequirementEvaluation[]>;
  checkFreshness?: () => Promise<void>;
  checkpoint?: () => Promise<void>;
  sealApprovalRequest?: (request: Json) => Promise<Json>;
  verifyApprovalRequest?: (saved: Json, actual: Json) => Promise<void>;
}
export type AcceptedAuthorization = PermissionDecision & {
  executionConfirmation?: ExecutionConfirmationProof;
  materialReviewed?: true;
  grant?: GrantUse;
  checkExecutionId?: string;
  policyEvidenceId?: string;
  interactionId?: string;
  decisionRevision?: string;
};

/** A waiting human owns no execution resource. Only the live owner can accept the saved answer. */
export class InteractionGate {
  private readonly store: Store;
  private readonly permissions: Permissions;
  private readonly waitForChange?: AuthorizationChangeWait;
  constructor(store: Store, permissions: Permissions, waitForChange?: AuthorizationChangeWait) {
    this.store = store;
    this.permissions = permissions;
    this.waitForChange = waitForChange;
  }

  private async changes(cursor: string, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      if (this.waitForChange) {
        // The shared poll already read this durable page for the original cursor.
        // An empty wake may mean compaction or timeout, so fall through to a fresh read.
        const events = await this.waitForChange(cursor, signal, 30_000);
        signal.throwIfAborted();
        if (events.length) return { events, cursor: events.at(-1)!.cursor, rescan: false };
      } else {
        const page = await this.store.getChanges({ after: cursor, limit: 200 });
        if (page.events.length)
          return { events: page.events, cursor: page.events.at(-1)!.cursor, rescan: false };
        await this.pause(signal);
      }
      const page = await this.store.getChanges({ after: cursor, limit: 200 });
      return { events: page.events, cursor: page.events.at(-1)?.cursor ?? cursor, rescan: false };
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== 'cursor_expired') throw error;
      // A compacted notification range means re-read authority, never replay work.
      return {
        events: [],
        cursor: (await this.store.getMetadata()).lastChangeCursor,
        rescan: true,
      };
    }
  }

  /** Durable changes trigger fresh reads; a wake never supplies authorization. */
  async policyChanged(
    scope: InteractionScope,
    request: AuthorizationRequest,
    decision: PermissionDecision,
    cursor: string,
  ): Promise<never> {
    for (;;) {
      const page = await this.changes(cursor, scope.signal);
      if (!page.events.length && !page.rescan) continue;
      cursor = page.cursor;
      if (
        !page.rescan &&
        !page.events.some((event) =>
          ['host_control.changed', 'command.accepted'].includes(event.type),
        )
      )
        continue;
      // Input wakes only reach the existing owner checkpoint. Foreground batches
      // defer steer there; stale completion decisions leave their resource wait.
      await scope.checkpoint?.();
      await scope.checkFreshness?.();
      const current = await this.permissions.authorize(request);
      if (current.revision !== decision.revision) {
        if (modeControlsChanged(decision.controlReads, current.controlReads))
          throw new AuthorizationRefreshRequired();
        throw new AgentError('permission_control_changed');
      }
    }
  }

  private async refresh(
    scope: InteractionScope,
    interaction: InteractionRecord,
    decision: PermissionDecision,
  ) {
    const original = interaction.request as {
      approvalControlReads?: PermissionDecision['controlReads'];
    };
    if (!modeControlsChanged(original.approvalControlReads, decision.controlReads))
      throw new AgentError('interaction_binding_changed');
    await this.store.invalidateAuthorizationCheck({
      expectedStoreId: scope.expectedStoreId,
      owner: scope.owner,
      executionId: scope.executionId,
      previousPolicyRevision: interaction.policyRevision,
      policyRevision: decision.revision,
      controlReads: decision.controlReads,
    });
    await this.store.refreshApproval({
      expectedStoreId: scope.expectedStoreId,
      owner: scope.owner,
      executionId: scope.executionId,
      interactionId: interaction.id,
      policyRevision: decision.revision,
      controlReads: decision.controlReads,
    });
    throw new AuthorizationRefreshRequired();
  }

  /** Revoke only the exact pending batch approval before independent authorization.
   * A denial that won the race stays a denial. */
  async retireFileEditBatchApproval(
    scope: InteractionScope,
    execution: ExecutionRecord,
    current: PermissionDecision,
  ) {
    if (!execution.interactionBinding) return;
    const interaction = await this.store.getInteraction({
      expectedStoreId: scope.expectedStoreId,
      sessionId: execution.sessionId,
      interactionId: execution.interactionBinding.interactionId,
    });
    if (!interaction) throw new AgentError('interaction_not_found');
    try {
      await this.refresh(scope, interaction, current);
    } catch (cause) {
      if (!(cause instanceof AuthorizationRefreshRequired)) throw cause;
    }
  }

  private async invalidateCheck(
    scope: InteractionScope,
    previous: PermissionDecision | undefined,
    current: PermissionDecision,
    checkExecutionId?: string,
  ): Promise<never> {
    if (!previous || !modeControlsChanged(previous.controlReads, current.controlReads))
      throw new AgentError('authorization_check_binding_changed');
    await this.store.invalidateAuthorizationCheck({
      expectedStoreId: scope.expectedStoreId,
      owner: scope.owner,
      executionId: scope.executionId,
      checkExecutionId,
      previousPolicyRevision: previous.revision,
      policyRevision: current.revision,
      controlReads: current.controlReads,
    });
    throw new AuthorizationRefreshRequired();
  }

  private async pause(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, 50);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  }

  private async wait(scope: InteractionScope, interaction: InteractionRecord, checkpoint = false) {
    while (interaction.state === 'pending') {
      const cursor = (await this.store.getMetadata()).lastChangeCursor;
      if (checkpoint) await scope.checkpoint?.();
      const current = await this.store.getInteraction({
        expectedStoreId: scope.expectedStoreId,
        sessionId: interaction.sessionId,
        interactionId: interaction.id,
      });
      if (!current) throw new AgentError('interaction_not_found');
      interaction = current;
      if (interaction.state === 'pending') await this.changes(cursor, scope.signal);
    }
    scope.signal.throwIfAborted();
    if (interaction.state === 'cancelled') {
      if (
        interaction.kind === 'question' &&
        interaction.originStoreId === scope.expectedStoreId &&
        interaction.executionId === scope.executionId
      )
        throw new QuestionCancelledError(interaction);
      throw new AgentError('cancelled_before_dispatch');
    }
    return interaction;
  }

  private async accept(
    scope: InteractionScope,
    interaction: InteractionRecord,
    information = false,
    informationPermission?: InformationPermissionStamp,
    currentInformationPermission?: InformationPermissionStamp,
  ) {
    const requirements = information ? [] : await scope.requirements();
    await scope.checkFreshness?.();
    scope.signal.throwIfAborted();
    return this.store.acceptInteractionDecision({
      expectedStoreId: scope.expectedStoreId,
      owner: scope.owner,
      ...(informationPermission ? { informationPermission } : {}),
      ...(currentInformationPermission ? { currentInformationPermission } : {}),
      interactionId: interaction.id,
      executionId: scope.executionId,
      attempt: interaction.attempt,
      decisionRevision: interaction.revision,
      definitionId: interaction.definitionId,
      definitionVersion: interaction.definitionVersion,
      inputDigest: interaction.inputDigest,
      policyRevision: interaction.policyRevision,
      requirements,
      freshness: { checked: true, source: interaction.source },
    });
  }

  async authorize(
    scope: InteractionScope,
    request: AuthorizationRequest,
    source: Json,
  ): Promise<AcceptedAuthorization> {
    for (;;) {
      try {
        return await this.authorizeOnce(scope, request, source);
      } catch (error) {
        if (!(error instanceof AuthorizationRefreshRequired) || scope.final) throw error;
        scope = { ...scope, previousCheck: undefined, previousPolicy: undefined };
      }
    }
  }

  private async confirmExecution(
    scope: InteractionScope,
    request: AuthorizationRequest,
    source: Json,
    initial: PermissionDecision,
  ): Promise<AcceptedAuthorization> {
    const prepared = scope.executionConfirmation!;
    const proof = 'proof' in prepared ? prepared.proof : undefined;
    const binding = proof?.binding ?? ('binding' in prepared ? prepared.binding : undefined)!;
    const checkPolicy = async (decision: PermissionDecision): Promise<void> => {
      if (!decision.allowed && !decision.approval && !decision.check)
        throw publicDenial(decision.reason ?? 'permission_denied');
      if (
        !(await consumesExecutionConfirmation(this.permissions, request, decision, binding.owner))
      )
        throw new AgentError('execution_confirmation_policy_unsupported');
    };
    await checkPolicy(initial);
    if (proof?.stepKey !== undefined)
      return { ...initial, allowed: true, executionConfirmation: proof };
    if (scope.resourcesHeldByAncestor)
      throw new AgentError('execution_confirmation_resources_held');
    if (!proof && !('declaration' in prepared))
      throw new AgentError('execution_confirmation_invalid');
    const execution = await this.store.getExecution(request.executionId);
    if (
      !execution ||
      execution.id !== binding.executionId ||
      execution.attempt !== binding.attempt ||
      request.kind !== binding.owner.capability.kind ||
      request.definitionId !== binding.owner.capability.definitionId ||
      request.definitionVersion !== binding.owner.capability.definitionVersion ||
      (await semanticDigest(request.input)) !== binding.inputDigest
    )
      throw new AgentError('execution_confirmation_changed');
    const revision = `execution-confirmation/${await semanticDigest(binding as unknown as Json)}`;
    let interaction = execution.interactionBinding
      ? await this.store.getInteraction({
          expectedStoreId: scope.expectedStoreId,
          sessionId: execution.sessionId,
          interactionId: execution.interactionBinding.interactionId,
        })
      : null;
    if (
      proof &&
      (!interaction ||
        interaction.id !== proof.interactionId ||
        interaction.state !== 'answered' ||
        interaction.acceptedDecisionRevision !== proof.decisionRevision ||
        interaction.revision !== proof.decisionRevision ||
        execution.interactionBinding?.decisionRevision !== proof.decisionRevision)
    )
      throw new AgentError('execution_confirmation_changed');
    if (!interaction) {
      if (!('declaration' in prepared)) throw new AgentError('execution_confirmation_changed');
      if (scope.final) throw new AgentError('authorization_refresh_required');
      const body: Json = {
        policy: {
          reason: 'owner_execution_confirmation',
          confirmation: prepared.declaration.request,
          originalPermission: initial.snapshot ?? null,
          originalPolicyRevision: initial.revision,
          originalApproval: initial.approval?.request ?? null,
          originalCheck: initial.check?.request ?? null,
        },
        options: approvalOptions() as unknown as Json,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        input: request.input,
        executionConfirmation: binding as unknown as Json,
      };
      interaction = await this.store.requestInteraction({
        expectedStoreId: scope.expectedStoreId,
        owner: scope.owner,
        interactionId: `confirmation-${await semanticDigest({ executionId: execution.id, attempt: execution.attempt })}`,
        executionId: execution.id,
        attempt: execution.attempt,
        kind: 'approval',
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        inputDigest: binding.inputDigest,
        policyRevision: revision,
        requiredRefs: [...scope.requiredRefs],
        source,
        request: scope.sealApprovalRequest ? await scope.sealApprovalRequest(body) : body,
      });
    }
    const saved = interaction.request as {
      executionConfirmation?: Json;
      policy?: Json;
      approvalRequestDigest?: Json;
    };
    if (
      interaction.kind !== 'approval' ||
      interaction.definitionId !== request.definitionId ||
      interaction.definitionVersion !== request.definitionVersion ||
      interaction.executionId !== request.executionId ||
      interaction.attempt !== binding.attempt ||
      interaction.policyRevision !== revision ||
      !sameExecutionConfirmation(saved.executionConfirmation, binding) ||
      interaction.inputDigest !== binding.inputDigest
    )
      throw new AgentError('execution_confirmation_changed');
    if (!Object.hasOwn(saved, 'approvalRequestDigest')) {
      const policy = saved.policy;
      if (
        !policy ||
        typeof policy !== 'object' ||
        Array.isArray(policy) ||
        !Object.hasOwn(policy, 'confirmation') ||
        (await semanticDigest(policy.confirmation!)) !== binding.requestDigest
      )
        throw new AgentError('execution_confirmation_changed');
    } else if (!scope.verifyApprovalRequest) throw new AgentError('artifact_content_unavailable');
    await scope.verifyApprovalRequest?.(interaction.request, {
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      input: request.input,
      executionConfirmation: binding as unknown as Json,
    });
    interaction = await this.wait(
      {
        ...scope,
        checkpoint: async () => {
          await scope.checkpoint?.();
          await scope.checkFreshness?.();
          const current = await this.permissions.authorize(request);
          await checkPolicy(current);
        },
      },
      interaction,
      true,
    );
    if (interaction.answer?.kind !== 'approval' || interaction.answer.decision !== 'approve')
      throw new AgentError('approval_denied');
    if (interaction.answer.optionId !== 'once') throw new AgentError('interaction_answer_invalid');
    const current = await this.permissions.authorize(request);
    await checkPolicy(current);
    const accepted = await this.accept(scope, interaction);
    return {
      ...current,
      allowed: true,
      interactionId: accepted.id,
      decisionRevision: accepted.acceptedDecisionRevision!,
      executionConfirmation: {
        binding,
        interactionId: accepted.id,
        decisionRevision: accepted.acceptedDecisionRevision!,
      },
    };
  }

  private async authorizeOnce(
    scope: InteractionScope,
    request: AuthorizationRequest,
    source: Json,
  ): Promise<AcceptedAuthorization> {
    scope.signal.throwIfAborted();
    scope.onAdmissionPhase?.('gateEntered');
    await scope.checkpoint?.();
    if (!scope.onDirectRead) await scope.checkFreshness?.();
    const admissionRevision = scope.readAdmission?.read?.revision;
    const cursor = (await this.store.getMetadata()).lastChangeCursor;
    scope.onAdmissionPhase?.('policyStarted');
    let decision = await this.permissions.authorize(request);
    scope.onAdmissionPhase?.('policyReturned');
    scope.signal.throwIfAborted();
    const execution = await this.store.readExecutionAdmission(scope.executionId);
    if (!execution) throw new AgentError('execution_not_found');
    if (scope.readAdmission?.read) {
      if (
        !execution.interactionBinding &&
        independentRead(decision, request.definitionId, request.definitionVersion)
      ) {
        await scope.readAdmission.read.wait();
        // A preceding non-read (including an approval) retired while we were checking.
        if (admissionRevision !== scope.readAdmission.read.revision)
          return this.authorizeOnce({ ...scope, readAdmission: undefined }, request, source);
      } else {
        // A preceding approval may outlive this speculative policy observation.
        // Re-enter the normal gate after it settles, before opening any interaction.
        await scope.readAdmission.wait();
        if (decision.check || decision.approval || execution.interactionBinding)
          return this.authorizeOnce({ ...scope, readAdmission: undefined }, request, source);
      }
      scope.signal.throwIfAborted();
    }
    const deferFreshness =
      scope.onDirectRead &&
      !execution.interactionBinding &&
      !scope.executionConfirmation &&
      !scope.previousCheck &&
      !scope.previousPolicy &&
      (request.kind === 'tool' || request.kind === 'job') &&
      canCommitShellRead(decision, request.kind, request.sessionId);
    if (scope.onDirectRead && !deferFreshness) await scope.checkFreshness?.();
    if (scope.fileEditBatch && decision.check) throw new FileEditBatchRequiresIndependentReview();
    const confirmation =
      scope.executionConfirmation ??
      (decision.allowed || decision.approval || decision.check
        ? await scope.prepareExecutionConfirmation?.(execution)
        : null);
    scope.signal.throwIfAborted();
    if (confirmation && deferFreshness) await scope.checkFreshness?.();
    if (confirmation)
      return this.confirmExecution(
        { ...scope, executionConfirmation: confirmation },
        request,
        source,
        decision,
      );
    if (execution.interactionBinding) {
      const original = await this.store.getInteraction({
        expectedStoreId: scope.expectedStoreId,
        sessionId: execution.sessionId,
        interactionId: execution.interactionBinding.interactionId,
      });
      if (!original) throw new AgentError('interaction_not_found');
      if (original.policyRevision !== decision.revision)
        await this.refresh(scope, original, decision);
    }
    const previous = scope.previousPolicy as AcceptedAuthorization | undefined;
    const ordinaryOffers = decision.grantOffers?.filter(
      (o) => !isShellHandoffContract(o.contractId),
    );
    let reusableGrant: GrantUse | null = null;
    let originalRawReview: string | undefined;
    const reviewWithGrant = (current: PermissionDecision, grant: GrantUse): PermissionDecision => {
      const binding = grant.offer.policyBindings.find((binding) =>
        sameCapability(binding.capability, request),
      );
      if (!binding) throw new AgentError('permission_grant_changed');
      if (!current.check) return current;
      return {
        ...current,
        check: {
          ...current.check,
          requireApproval:
            execution.interactionBinding && scope.previousCheck
              ? scope.previousCheck.requireApproval === true
              : (binding.requireApproval ?? current.check.requireApproval) === true,
        },
      };
    };
    if (
      (!execution.interactionBinding || previous?.grant) &&
      !decision.allowed &&
      ordinaryOffers?.length
    ) {
      reusableGrant = await this.store.getPermissionGrant({
        expectedStoreId: scope.expectedStoreId,
        executionId: scope.executionId,
        offers: ordinaryOffers,
      });
      if (reusableGrant) {
        const binding = reusableGrant.offer.policyBindings.find((binding) =>
          sameCapability(binding.capability, request),
        );
        if (!binding) throw new AgentError('permission_grant_changed');
        if (
          !execution.interactionBinding &&
          binding.satisfiesCheck &&
          !(binding.requireApproval ?? decision.check?.requireApproval)
        ) {
          const { check: _check, approval: _approval, ...rest } = decision;
          return { ...rest, allowed: true, grant: reusableGrant };
        }
        if (decision.check) originalRawReview = canonicalJson(decision.check as unknown as Json);
        decision = reviewWithGrant(decision, reusableGrant);
        if (!execution.interactionBinding && !decision.check)
          return { ...decision, allowed: true, grant: reusableGrant };
      }
    }
    if (
      !execution.interactionBinding &&
      previous?.policyEvidenceId &&
      decision.check &&
      previous.revision === decision.revision &&
      (await semanticDigest(previous.check?.request ?? null)) ===
        (await semanticDigest(decision.check.request))
    )
      return {
        ...decision,
        allowed: true,
        policyEvidenceId: previous.policyEvidenceId,
        ...(reusableGrant ? { grant: reusableGrant } : {}),
        ...(previous.materialReviewed ? { materialReviewed: true as const } : {}),
        ...(previous.snapshot ? { snapshot: previous.snapshot } : {}),
      };
    let reference = scope.previousCheck;
    let policyEvidence: AutoAuthorizationEvidence | undefined;
    let checkedGrant: string | undefined;
    let reviewerHandoff = false;
    let handoff: string | undefined;
    let materialReviewed = false;
    if (
      reference &&
      (reference.policyRevision !== decision.revision ||
        !decision.check ||
        (reference.requireApproval === true) !== (decision.check.requireApproval === true) ||
        (reference.requestBody?.reference.hash ?? (await semanticDigest(reference.request))) !==
          (await semanticDigest(decision.check.request)))
    ) {
      if (modeControlsChanged(scope.previousPolicy?.controlReads, decision.controlReads))
        await this.invalidateCheck(
          scope,
          scope.previousPolicy,
          decision,
          reference.checkExecutionId,
        );
      throw new AgentError('authorization_check_binding_changed');
    }
    if (!execution.interactionBinding && decision.allowed) {
      if (deferFreshness) scope.onDirectRead?.();
      return decision;
    }
    if (
      !execution.interactionBinding &&
      scope.authorizeParent &&
      (decision.approval || decision.check)
    ) {
      const inherited = await scope.authorizeParent(request, decision, execution.parentExecutionId);
      scope.signal.throwIfAborted();
      if (inherited)
        return { ...decision, allowed: true, policyEvidenceId: inherited.policyEvidenceId };
    }
    if (request.kind === 'model') throw new AgentError('permission_denied', decision.reason);
    if (decision.check?.modelOnly && decision.check.requireApproval)
      throw publicDenial('approval_required');
    if (
      decision.check &&
      (!execution.interactionBinding || decision.check.requireApproval || reference)
    ) {
      if (!reference && scope.check && !scope.final) {
        const controller = new AbortController();
        const abort = () => controller.abort(scope.signal.reason);
        scope.signal.addEventListener('abort', abort, { once: true });
        if (scope.signal.aborted) abort();
        const expectedReview = decision;
        const expectedGrant = reusableGrant;
        const verifyFreshReview = async (signal: AbortSignal) => {
          signal.throwIfAborted();
          let current = await this.permissions.authorize({ ...request, signal });
          if (expectedGrant) {
            // Never let a grant's projection hide changes in the raw policy decision.
            if (
              !current.check ||
              canonicalJson(current.check as unknown as Json) !== originalRawReview
            )
              throw new AgentError('context_refresh_required');
            // A saved reference alone is not authority: resolve the exact still-applicable
            // grant again under the current policy before comparing effective review requests.
            const currentGrant =
              !current.allowed && current.grantOffers?.length
                ? await this.store.getPermissionGrant({
                    expectedStoreId: scope.expectedStoreId,
                    executionId: scope.executionId,
                    offers: current.grantOffers,
                  })
                : null;
            if (
              !currentGrant ||
              canonicalJson(currentGrant as unknown as Json) !==
                canonicalJson(expectedGrant as unknown as Json)
            )
              throw new AgentError('context_refresh_required');
            current = reviewWithGrant(current, currentGrant);
          }
          signal.throwIfAborted();
          if (
            current.revision !== expectedReview.revision ||
            canonicalJson((current.check ?? null) as unknown as Json) !==
              canonicalJson(expectedReview.check as unknown as Json)
          )
            throw new AgentError('context_refresh_required');
        };
        try {
          scope.onAdmissionPhase?.('reviewStarted');
          const reviewed =
            (await Promise.race([
              scope.check(decision, controller.signal, verifyFreshReview),
              this.policyChanged(
                { ...scope, signal: controller.signal },
                { ...request, signal: controller.signal },
                decision,
                cursor,
              ),
            ])) ?? undefined;
          scope.onAdmissionPhase?.('reviewReturned');
          if (reviewed && 'policyEvidenceId' in reviewed) policyEvidence = reviewed;
          else reference = reviewed;
        } catch (error) {
          if (error instanceof AuthorizationRefreshRequired)
            await this.invalidateCheck(scope, decision, await this.permissions.authorize(request));
          throw error;
        } finally {
          controller.abort();
          scope.signal.removeEventListener('abort', abort);
        }
      }
      if (policyEvidence) {
        let current = await this.permissions.authorize(request);
        if (reusableGrant && current.check) {
          const binding = current.grantOffers
            ?.find((offer) => offer.scopeDigest === reusableGrant.offer.scopeDigest)
            ?.policyBindings.find((binding) => sameCapability(binding.capability, request));
          if (!binding || binding.reuseRevision !== reusableGrant.reuseRevision)
            throw new AgentError('permission_grant_changed');
          current = {
            ...current,
            check: {
              ...current.check,
              requireApproval:
                execution.interactionBinding && scope.previousCheck
                  ? scope.previousCheck.requireApproval === true
                  : (binding.requireApproval ?? current.check?.requireApproval) === true,
            },
          };
        }
        scope.signal.throwIfAborted();
        await scope.checkFreshness?.();
        if (
          current.revision !== decision.revision ||
          !current.check ||
          current.check.requireApproval
        )
          throw new AuthorizationRefreshRequired();
        return {
          ...current,
          allowed: true,
          policyEvidenceId: policyEvidence.policyEvidenceId,
          ...(reusableGrant ? { grant: reusableGrant } : {}),
          ...(policyEvidence.materialReviewed ? { materialReviewed: true as const } : {}),
          ...(policyEvidence.snapshot ? { snapshot: policyEvidence.snapshot } : {}),
        };
      }
      // Review/human waits are confined to the resource-free authorization phase.
      if (!reference && scope.final) throw new AgentError('authorization_refresh_required');
      if (!reference && decision.check.stopOnTimeout && !execution.interactionBinding)
        throw new AgentError('authorization_check_unavailable');
      if (reference) {
        const checkedDecision = decision;
        decision = await this.permissions.authorize(request);
        if (reusableGrant && decision.check) {
          const reusable = decision.grantOffers
            ?.find((offer) => offer.scopeDigest === reusableGrant.offer.scopeDigest)
            ?.policyBindings.find((binding) => sameCapability(binding.capability, request));
          if (!reusable || reusable.reuseRevision !== reusableGrant.reuseRevision)
            throw new AgentError('permission_grant_changed');
          decision = {
            ...decision,
            check: {
              ...decision.check,
              requireApproval:
                execution.interactionBinding && scope.previousCheck
                  ? scope.previousCheck.requireApproval === true
                  : (reusable.requireApproval ?? decision.check?.requireApproval) === true,
            },
          };
        }
        scope.signal.throwIfAborted();
        await scope.checkFreshness?.();
        if (
          !decision.check ||
          (reference.requireApproval === true) !== (decision.check.requireApproval === true) ||
          decision.revision !== reference.policyRevision ||
          (await semanticDigest(decision.check.request)) !==
            (reference.requestBody?.reference.hash ?? (await semanticDigest(reference.request)))
        ) {
          if (modeControlsChanged(checkedDecision.controlReads, decision.controlReads))
            await this.invalidateCheck(
              scope,
              checkedDecision,
              decision,
              reference.checkExecutionId,
            );
          throw new AgentError('authorization_check_binding_changed');
        }
        const checked = await this.store.getAuthorizationCheck(reference);
        materialReviewed = checked.materialReviewed === true;
        // A configured checker that failed technically supplied no human decision.
        // Settle the undispatched operation so its caller can continue the Agent Loop.
        if (checked.decision === 'unavailable') {
          const check = await this.store.getExecution(checked.checkExecutionId);
          if (!check) throw new AgentError('authorization_check_unverifiable');
          const timedOut =
            check.result &&
            typeof check.result === 'object' &&
            !Array.isArray(check.result) &&
            check.result.code === 'authorization_check_timeout';
          if (decision.check.stopOnTimeout || !timedOut || !decision.check.requireApproval)
            throw new AuthorizationCheckUnavailableError(
              checked.checkExecutionId,
              checked.reason,
              check.result,
            );
          // The review budget never removes an independent human requirement.
          decision = {
            ...decision,
            approval: {
              ...decision.approval,
              request: {
                kind: 'approval_after_check_timeout',
                checkExecutionId: checked.checkExecutionId,
                originalRequest: decision.approval?.request ?? null,
              },
            },
          };
        }
        if (checked.decision === 'approve_once' && !decision.check?.requireApproval)
          return {
            ...(decision.worktreeDecisionSeal
              ? { worktreeDecisionSeal: decision.worktreeDecisionSeal }
              : {}),
            allowed: true,
            revision: decision.revision,
            checkExecutionId: checked.checkExecutionId,
            ...(reusableGrant ? { grant: reusableGrant } : {}),
            ...(materialReviewed ? { materialReviewed: true as const } : {}),
            ...(decision.controlReads === undefined ? {} : { controlReads: decision.controlReads }),
            ...(decision.snapshot === undefined ? {} : { snapshot: decision.snapshot }),
          } satisfies AcceptedAuthorization;
        if (checked.decision === 'reject') throw publicDenial(checked.reason, true);
        if (checked.decision === 'ask_user') {
          // Only an already-bound historical card can resume its original handoff.
          if (!execution.interactionBinding || decision.check?.modelOnly)
            throw publicDenial(checked.reason, true);
          reviewerHandoff = !decision.check?.requireApproval;
          if (reviewerHandoff) handoff = handoffDetail(checked.handoffReason);
        }
        if (checked.decision === 'approve_once') checkedGrant = checked.checkExecutionId;
        if (scope.final && !checkedGrant && !execution.interactionBinding)
          throw new AgentError('authorization_refresh_required');
      }
      decision = {
        ...decision,
        approval: decision.approval ?? {
          request: {
            reason: checkedGrant
              ? 'authorization_check_requires_user_approval'
              : 'authorization_check_unavailable',
            check: reference?.requestBody
              ? {
                  kind: 'artifact',
                  complete: true,
                  reference: {
                    id: reference.requestBody.reference.id,
                    mediaType: reference.requestBody.reference.mediaType,
                    size: reference.requestBody.reference.size,
                    scope: reference.requestBody.reference.scope,
                  },
                }
              : decision.check!.request,
          },
        },
      };
    }
    if (reusableGrant && !decision.check?.requireApproval && checkedGrant)
      return {
        ...decision,
        allowed: true,
        grant: reusableGrant,
        checkExecutionId: checkedGrant,
        ...(materialReviewed ? { materialReviewed: true as const } : {}),
      };
    if (
      !decision.allowed &&
      !decision.approval &&
      !(decision.check && execution.interactionBinding)
    )
      throw publicDenial(decision.reason ?? 'permission_denied');
    if (scope.final && !execution.interactionBinding)
      throw new AgentError('authorization_refresh_required');
    const inputDigest = await semanticDigest(request.input);
    const batch = scope.fileEditBatch;
    if (
      batch &&
      (request.kind !== 'tool' ||
        request.definitionId !== 'files.edit' ||
        request.definitionVersion !== '2' ||
        batch.members[0]?.id !== execution.callId ||
        canonicalJson(batch.members[0].input) !== canonicalJson(request.input) ||
        !source ||
        typeof source !== 'object' ||
        Array.isArray(source) ||
        source.modelExecutionId !== batch.modelExecutionId)
    )
      throw new AgentError('interaction_binding_changed');
    const batchRequest = batch ? fileEditBatchApproval(batch) : undefined;
    const approvalRequest = (): Json => ({
      policy: decision.approval!.request,
      options: (batchRequest
        ? [{ optionId: 'once', kind: 'once', presentation: { label: '允许编辑', details: [] } }]
        : presentedApprovalOptions(
            request,
            decision.approval!.request,
            (decision.approval!.options ?? approvalOptions(decision.grantOffers)).filter(
              (o) =>
                o.kind === 'once' ||
                !isShellHandoffContract(o.contractId) ||
                (reviewerHandoff &&
                  materialReviewed &&
                  decision.check?.behavior?.contractRef === 'builtin.shell.risk-and-command'),
            ),
          ).map((option) =>
            handoff && option.kind === 'once'
              ? {
                  ...option,
                  presentation: {
                    ...option.presentation,
                    details: [handoff, ...option.presentation.details],
                  },
                }
              : option,
          )) as unknown as Json,
      ...(batchRequest ? { fileEditBatch: batchRequest } : {}),
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      input: request.input,
    });
    let interaction = execution.interactionBinding
      ? await this.store.getInteraction({
          expectedStoreId: scope.expectedStoreId,
          sessionId: execution.sessionId,
          interactionId: execution.interactionBinding.interactionId,
        })
      : await this.store.requestInteraction({
          expectedStoreId: scope.expectedStoreId,
          owner: scope.owner,
          interactionId: `approval-${await semanticDigest({ executionId: execution.id, attempt: execution.attempt, policyRevision: decision.revision })}`,
          executionId: execution.id,
          attempt: execution.attempt,
          kind: 'approval',
          definitionId: request.definitionId,
          definitionVersion: request.definitionVersion,
          inputDigest,
          policyRevision: decision.revision,
          requiredRefs: [...scope.requiredRefs],
          source,
          request: {
            ...((scope.sealApprovalRequest
              ? await scope.sealApprovalRequest(approvalRequest())
              : approvalRequest()) as Record<string, Json>),
            // Read-only copy hint bound to the original durable reviewer decision.
            ...(reviewerHandoff ? { approvalPresentation: 'reviewer_handoff' } : {}),
            ...(decision.controlReads
              ? { approvalControlReads: decision.controlReads as unknown as Json }
              : {}),
          },
        });
    if (!interaction) throw new AgentError('interaction_not_found');
    if (scope.final && (interaction.state !== 'answered' || !interaction.acceptedDecisionRevision))
      throw new AgentError('authorization_refresh_required');
    const waited = interaction.state === 'pending';
    if (interaction.state === 'pending') {
      const controller = new AbortController();
      const abort = () => controller.abort(scope.signal.reason);
      scope.signal.addEventListener('abort', abort, { once: true });
      if (scope.signal.aborted) abort();
      try {
        interaction = await Promise.race([
          this.wait({ ...scope, signal: controller.signal }, interaction, true),
          this.policyChanged(
            { ...scope, signal: controller.signal },
            { ...request, signal: controller.signal },
            decision,
            cursor,
          ),
        ]);
      } catch (error) {
        if (error instanceof AuthorizationRefreshRequired) {
          const current = await this.permissions.authorize(request);
          await this.refresh(scope, interaction, current);
        }
        throw error;
      } finally {
        controller.abort();
        scope.signal.removeEventListener('abort', abort);
      }
    } else interaction = await this.wait(scope, interaction, true);
    if (interaction.answer?.kind === 'approval' && interaction.answer.decision === 'deny') {
      // Denying this exact invocation is a Tool result, not cancellation of
      // the user's task. Explicit task cancellation uses its own command.
      throw new AgentError('approval_denied');
    }
    if (waited) decision = await this.permissions.authorize(request);
    scope.signal.throwIfAborted();
    if (!decision.allowed && !decision.approval && !decision.check)
      throw publicDenial(decision.reason ?? 'permission_denied');
    if (decision.revision !== interaction.policyRevision)
      await this.refresh(scope, interaction, decision);
    if (
      interaction.definitionId !== request.definitionId ||
      interaction.definitionVersion !== request.definitionVersion ||
      interaction.inputDigest !== inputDigest
    )
      throw new AgentError('interaction_binding_changed');
    if (interaction.answer?.kind === 'approval' && interaction.answer.decision === 'approve') {
      const selected = selectedApprovalOption(interaction.request, interaction.answer.optionId);
      if (
        selected.kind === 'scope' &&
        !decision.grantOffers?.some(
          (offer) =>
            offer.scopeDigest === selected.scopeDigest &&
            offer.policyBindings.every((binding) =>
              selected.policyBindings.some(
                (original) =>
                  sameCapability(original.capability, binding.capability) &&
                  original.reuseRevision === binding.reuseRevision,
              ),
            ),
        )
      )
        throw new AgentError('interaction_binding_changed');
    }
    const actualRequest: Json = decision.approval
      ? approvalRequest()
      : {
          definitionId: request.definitionId,
          definitionVersion: request.definitionVersion,
          input: request.input,
          ...(batchRequest ? { fileEditBatch: batchRequest } : {}),
        };
    const savedRequest = interaction.request;
    if (
      savedRequest &&
      typeof savedRequest === 'object' &&
      !Array.isArray(savedRequest) &&
      !Object.hasOwn(savedRequest, 'approvalRequestDigest') &&
      canonicalJson(savedRequest.fileEditBatch ?? null) !== canonicalJson(batchRequest ?? null)
    )
      throw new AgentError('interaction_binding_changed');
    if (
      batchRequest &&
      !scope.verifyApprovalRequest &&
      savedRequest &&
      typeof savedRequest === 'object' &&
      Object.hasOwn(savedRequest, 'approvalRequestDigest')
    )
      throw new AgentError('interaction_binding_changed');
    await scope.verifyApprovalRequest?.(savedRequest, actualRequest);
    const accepted = await this.accept(scope, interaction);
    if (accepted.answer?.kind !== 'approval' || accepted.answer.decision !== 'approve')
      throw new AgentError('permission_denied');
    const selected = selectedApprovalOption(accepted.request, accepted.answer.optionId);
    const grant =
      selected.kind === 'scope'
        ? await this.store.getPermissionGrant({
            expectedStoreId: scope.expectedStoreId,
            executionId: scope.executionId,
            offers: [parseGrantOffer(selected)],
          })
        : null;
    if (selected.kind === 'scope' && !grant) throw new AgentError('permission_grant_changed');
    return {
      ...(decision.worktreeDecisionSeal
        ? { worktreeDecisionSeal: decision.worktreeDecisionSeal }
        : {}),
      ...((grant ?? reusableGrant) ? { grant: grant ?? reusableGrant! } : {}),
      allowed: true,
      revision: decision.revision,
      interactionId: accepted.id,
      decisionRevision: accepted.acceptedDecisionRevision!,
      ...(decision.controlReads === undefined ? {} : { controlReads: decision.controlReads }),
      ...(decision.snapshot === undefined ? {} : { snapshot: decision.snapshot }),
      ...(checkedGrant ? { checkExecutionId: checkedGrant } : {}),
      ...(materialReviewed ? { materialReviewed: true as const } : {}),
    } satisfies AcceptedAuthorization;
  }

  informationRequester(
    scope: InteractionScope,
  ): (input: { kind: 'question' | 'plan_review'; request: Json }) => Promise<AcceptedInformation>;
  informationRequester(
    scope: InteractionScope,
    deferred: true,
  ): {
    (input: { kind: 'question' | 'plan_review'; request: Json }): Promise<string>;
    (input: { kind: 'question'; request: Json; requests: readonly Json[] }): Promise<string[]>;
  };
  informationRequester(
    scope: InteractionScope,
    deferred = false,
  ): (input: {
    kind: 'question' | 'plan_review';
    request: Json;
    requests?: readonly Json[];
  }) => Promise<AcceptedInformation | string | string[]> {
    let ordinal = 0;
    return async ({ kind, request, requests }) => {
      scope.signal.throwIfAborted();
      if (scope.informationResourcesHeld)
        throw new AgentError('interaction_execution_resource_held');
      if (!['question', 'plan_review'].includes(kind))
        throw new AgentError('interaction_kind_invalid');
      const count = requests?.length ?? 1;
      if (requests && (!deferred || count < 2 || count > 3))
        throw new AgentError('interaction_invalid');
      if (ordinal + count > 64) throw new AgentError('interaction_limit');
      const firstOrdinal = ordinal + 1;
      ordinal += count;
      const execution = await this.store.getExecution(scope.executionId);
      if (!execution) throw new AgentError('execution_not_found');
      if (
        deferred &&
        (kind !== 'question' ||
          !execution.runId ||
          execution.sessionId !== scope.owner.sessionId ||
          execution.definitionId !== 'ask_user' ||
          execution.definitionVersion !== '1')
      )
        throw new AgentError('interaction_scope_denied');
      const observePermission = async (): Promise<InformationPermissionStamp> => {
        scope.signal.throwIfAborted();
        const decision = await this.permissions.authorize({
          kind: execution.kind,
          sessionId: execution.sessionId,
          runId: execution.runId,
          executionId: execution.id,
          definitionId: execution.definitionId!,
          definitionVersion: execution.definitionVersion!,
          input: execution.input,
          signal: scope.signal,
        });
        scope.signal.throwIfAborted();
        if (!decision.allowed && !decision.approval && !decision.check)
          throw new AgentError('information_permission_denied');
        return {
          revision: decision.revision,
          bindingDigest: await semanticDigest({
            allowed: decision.allowed,
            approval: decision.approval ?? null,
            check: decision.check ?? null,
          } as Json),
          ...(decision.controlReads !== undefined
            ? { controlReads: structuredClone(decision.controlReads) }
            : {}),
        };
      };
      const informationPermission = await observePermission();
      const requiredRefs = execution.runId
        ? await this.store.readRunRequirements(execution.runId)
        : execution.requirements;
      if (!requiredRefs) throw new AgentError('run_not_found');
      const input = async (request: Json, ordinal: number) => ({
        expectedStoreId: scope.expectedStoreId,
        owner: scope.owner,
        interactionId: `information-${await semanticDigest({ executionId: execution.id, attempt: execution.attempt, ordinal })}`,
        executionId: execution.id,
        attempt: execution.attempt,
        kind,
        informationPermission,
        definitionId: execution.definitionId,
        definitionVersion: execution.definitionVersion,
        inputDigest: await semanticDigest(execution.input),
        policyRevision: deferred ? 'information-async-question-2' : 'information-1',
        requiredRefs: [...requiredRefs],
        source: execution.decisionSource,
        request,
      });
      if (requests) {
        const entries = await Promise.all(requests.map((row, i) => input(row, firstOrdinal + i)));
        return (await this.store.requestQuestionBatch(entries)).map((row) => row.id);
      }
      const interaction = await this.store.requestInteraction(await input(request, firstOrdinal));
      if (deferred) return interaction.id;
      const answered = await this.wait(scope, interaction);
      let accepted: InteractionRecord | undefined;
      // A saved human answer survives mode changes. Re-observe only a stale
      // current-control CAS; never repeat the question or retry another guard.
      for (let observation = 0; observation < 3; observation++) {
        const currentPermission = await observePermission();
        try {
          accepted = await this.accept(
            scope,
            answered,
            true,
            informationPermission,
            currentPermission,
          );
          break;
        } catch (error) {
          if (
            !(error instanceof AgentError) ||
            error.code !== 'information_permission_control_changed' ||
            observation === 2
          )
            throw error;
        }
      }
      if (!accepted || accepted.answer?.kind !== kind)
        throw new AgentError('interaction_answer_invalid');
      if (!accepted.acceptedDecisionRevision) throw new AgentError('interaction_answer_invalid');
      return structuredClone({
        interactionId: accepted.id,
        originStoreId: accepted.originStoreId,
        sessionId: accepted.sessionId,
        runId: accepted.runId,
        executionId: accepted.executionId,
        attempt: accepted.attempt,
        decisionRevision: accepted.acceptedDecisionRevision,
        request: accepted.request,
        answer: accepted.answer,
      });
    };
  }
}
