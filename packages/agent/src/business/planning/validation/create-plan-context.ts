import type { ContextSource, ContextSources } from '../../../context';
import type {
  AuthorizationRequest,
  ConditionReadContext,
  Json,
  PermissionDecision,
  PublicExecution,
  ReadContext,
} from '../../../extensions';
import { AgentError, type InteractionRecord } from '../../../storage/types';
import type { PlanFile } from '../files';
import {
  approvedPlanImplementationGuidance,
  planObservation,
  runtimeDisclaimer,
} from '../runtime-guidance';
import type { createPlanTools } from './create-plan-tools';
import type { createPolicy } from './create-policy';
import {
  canonical,
  contentType,
  currentPlanReference,
  decode,
  digest,
  object,
  type PlanningInitialization,
  type PlanningRunPolicy,
  type PlanningState,
  type ProgressScope,
  planningExtensionId,
  proofValid,
  type Ref,
  receiptStatus,
  string,
  type Target,
} from './shared';

export type ApprovedPlan = Extract<PlanningState, { status: 'approved' }> & {
  scope: ProgressScope;
  pointer: Record<string, Json>;
  plan: Record<string, Json>;
  approval: Record<string, Json>;
};

export function createPlanContext(
  planPolicy: ReturnType<typeof createPolicy>,
  planTools: ReturnType<typeof createPlanTools>,
) {
  const { planFiles, management, options } = planPolicy;
  const { sealedRequest } = planTools;

  function progressDisplay(
    plan: Record<string, Json>,
    approval: Record<string, Json>,
    progress: Record<string, Json> | null,
  ) {
    if (!Array.isArray(plan.steps)) throw new Error('planning_invalid_record');
    const steps = progress ? object(progress.steps) : {};
    return {
      planId: string(plan.planId),
      version: Number(plan.version),
      digest: string(plan.digest),
      title: string(plan.title),
      reviewExecutionId: string(object(approval.proof).executionId),
      steps: plan.steps.map((value) => {
        const step = object(value);
        const id = string(step.id);
        return {
          id,
          title: string(step.title),
          status: Object.hasOwn(steps, id) ? string(object(steps[id]).status) : 'pending',
        };
      }),
    };
  }
  function matchesProgress(
    progress: Record<string, Json> | null,
    plan: Record<string, Json>,
    runId: string,
  ): progress is Record<string, Json> {
    return (
      !!progress &&
      progress.kind === 'plan_progress' &&
      progress.runId === runId &&
      progress.planId === plan.planId &&
      progress.version === plan.version &&
      progress.digest === plan.digest
    );
  }
  function stepReceipts(progress: Record<string, Json>) {
    return Object.values(object(progress.steps)).flatMap((value) => {
      const step = object(value);
      if (step.status !== 'completed' && step.status !== 'compensated') return [];
      const receipt = object(step.receipt);
      return step.originalReceipt ? [receipt, object(step.originalReceipt)] : [receipt];
    });
  }
  async function planReferenceSource(
    sessionId: string,
    scope: ProgressScope,
    plan: Record<string, Json>,
  ): Promise<{ source: ContextSource; reference: string; revision?: undefined }> {
    const identity = { planId: plan.planId!, version: plan.version!, digest: plan.digest! };
    const reference = await currentPlanReference({ ...scope, sessionId, ...identity });
    const content = canonical({
      kind: 'current_plan_reference',
      ...identity,
      runId: scope.runId,
      plan_ref: reference,
    });
    return {
      reference,
      source: {
        id: `${planningExtensionId}:plan_reference:${scope.runId}`,
        kind: 'planning_reference',
        scope: sessionId,
        placement: 'after_history',
        role: 'user',
        content,
        digest: await digest(content),
      },
    };
  }
  async function restoredProgressSource(
    context: Pick<ConditionReadContext, 'sessionId' | 'records' | 'getExecution'>,
    scope: ProgressScope,
    plan: Record<string, Json>,
    includeCurrentRun = true,
  ): Promise<{ source: ContextSource; reference: string; revision: string } | undefined> {
    const record = await context.records.get(
      `progress/${encodeURIComponent(string(plan.planId))}/${plan.version}`,
    );
    const progress = decode(record);
    if (
      !record ||
      !progress ||
      record.originStoreId !== scope.originStoreId ||
      progress.kind !== 'plan_progress' ||
      progress.planId !== plan.planId ||
      progress.version !== plan.version ||
      progress.digest !== plan.digest
    )
      return;
    const sameRun = matchesProgress(progress, plan, scope.runId);
    if (sameRun && !includeCurrentRun) return;
    if (sameRun)
      for (const receipt of stepReceipts(progress)) {
        const execution = await context.getExecution(string(receipt.executionId));
        if (
          (await receiptStatus(
            context,
            execution,
            receipt as unknown as Target,
            scope.runId,
            scope.originStoreId,
            context.sessionId,
          )) !== 'passed'
        )
          return;
      }
    const reference = `progress.state.${await digest({
      ...scope,
      sessionId: context.sessionId,
      planId: plan.planId!,
      version: plan.version!,
      digest: plan.digest!,
      revision: record.revision,
    })}`;
    const content = canonical({
      kind: 'saved_plan_progress',
      planId: plan.planId!,
      version: plan.version!,
      digest: plan.digest!,
      progress_ref: reference,
      revision: record.revision,
      steps: sameRun ? progress.steps! : {},
      completePlan: sameRun && progress.completePlan === true,
      guidance:
        'Use the recorded step outcomes to continue remaining work. Do not repeat completed operations merely to recover evidence.',
    });
    return {
      reference,
      revision: record.revision,
      source: {
        id: `${planningExtensionId}:restored_progress:${scope.runId}`,
        kind: 'planning_progress',
        scope: context.sessionId,
        placement: 'after_history',
        role: 'user',
        content,
        digest: await digest(content),
      },
    };
  }
  async function requireCompactedPlanProgress(
    read: ConditionReadContext,
    plan: Extract<PlanningState, { status: 'approved' }>,
    scope: ProgressScope,
  ) {
    const visible = await read.readCompactedDecisionEvidence?.();
    if (!visible) return;
    const record = await read.records.get(
      `progress/${encodeURIComponent(plan.planId)}/${plan.version}`,
    );
    const progress = decode(record);
    if (
      record?.originStoreId !== scope.originStoreId ||
      !matchesProgress(progress, plan, scope.runId)
    )
      return;

    const receipts = stepReceipts(progress);
    if (!receipts.length) return;

    if (visible.restoredProgress) {
      const restored = await restoredProgressSource(read, scope, plan);
      if (
        restored?.revision === record.revision &&
        restored.source.id === visible.restoredProgress.id &&
        restored.source.digest === visible.restoredProgress.digest
      )
        return;
    }

    const own = visible.toolResults.filter(
      (item) =>
        item.runId === scope.runId &&
        item.sessionId === read.sessionId &&
        item.originStoreId === scope.originStoreId,
    );
    if (
      own.some((item) => {
        if (
          item.extensionId !== planningExtensionId ||
          item.definitionVersion !== '1' ||
          !['planning.read', 'planning.update'].includes(item.definitionId ?? '')
        )
          return false;
        const details = object(object(item.result).details);
        if (item.definitionId === 'planning.update')
          return (
            details.revision === record.revision && matchesProgress(details, plan, scope.runId)
          );
        if (details.runId !== scope.runId || !details.progress) return false;
        const shown = object(details.progress);
        return (
          shown.revision === record.revision &&
          shown.value !== undefined &&
          canonical(shown.value) === canonical(progress)
        );
      })
    )
      return;

    // The original completed Tool outcomes still prove the effects even when a
    // progress update from their batch has not yet reached the Model window.
    const byId = new Map(own.map((item) => [item.id, item]));
    if (
      receipts.every((receipt) => {
        const item = typeof receipt.executionId === 'string' && byId.get(receipt.executionId);
        return (
          item &&
          item.attempt === receipt.attempt &&
          item.definitionId === receipt.definitionId &&
          item.definitionVersion === receipt.definitionVersion &&
          item.inputDigest === receipt.inputDigest &&
          item.resultRevision === receipt.resultRevision
        );
      })
    )
      return;
    throw new AgentError('plan_progress_read_required');
  }
  async function currentProgress(context: ReadContext, scope: ProgressScope) {
    const state = await readPlanningState(context, scope);
    if (state.status !== 'approved')
      return {
        approvalStatus: state.status,
        current: null,
        plan: null,
        progress: null,
        approval: null,
      };
    const key = `${encodeURIComponent(state.planId)}/${state.version}`;
    const plan = decode(await context.records.get(`plan/${key}`));
    const approval = decode(await context.records.get(`run/${scope.runId}/approval/${key}`));
    const progress = decode(await context.records.get(`progress/${key}`));
    const current = decode(await context.records.get('plan.current'));
    if (
      !plan ||
      !approval ||
      !current ||
      current.planId !== state.planId ||
      current.version !== state.version ||
      current.digest !== state.digest ||
      current.key !== `plan/${key}` ||
      plan.planId !== state.planId ||
      plan.version !== state.version ||
      plan.digest !== state.digest ||
      approval.runId !== scope.runId
    )
      throw new Error('plan_identity_mismatch');
    const sameRun = progress?.runId === scope.runId;
    const matching = matchesProgress(progress, plan, scope.runId);
    if (sameRun && !matching) throw new Error('plan_identity_mismatch');
    return {
      approvalStatus: state.status,
      current,
      plan,
      approval,
      progress: matching ? progress : null,
    };
  }
  async function* recordsWithPrefix(context: ReadContext, prefix: string) {
    const limit = 32;
    let afterKey = prefix;
    for (;;) {
      const page = await context.records.list({ afterKey, contentType, limit });
      for (const record of page) {
        if (!record.key.startsWith(prefix)) return;
        yield record;
        afterKey = record.key;
      }
      if (page.length < limit) return;
    }
  }
  async function originalProgress(
    context: ReadContext,
    scope: ProgressScope,
    key: string,
    plan: Record<string, Json>,
  ) {
    const latest = decode(await context.records.get(key));
    if (matchesProgress(latest, plan, scope.runId)) return latest;
    // The plan version can be freshly approved by a later Run. Only successful
    // original updates with a committed progress revision count as historical facts.
    const prefix = `${key}/attempt/`;
    let revision = 0n;
    let saved: Record<string, Json> | null = null;
    for await (const record of recordsWithPrefix(context, prefix)) {
      const progress = decode(record);
      if (!matchesProgress(progress, plan, scope.runId)) continue;
      const execution = await context.getExecution(record.key.slice(prefix.length));
      if (
        execution?.status !== 'succeeded' ||
        execution.definitionId !== 'planning.update' ||
        execution.sessionId !== context.sessionId ||
        execution.originStoreId !== scope.originStoreId ||
        (execution.runId !== scope.runId && (execution.kind !== 'job' || execution.runId !== null))
      )
        continue;
      const details = object(object(execution.result).details);
      const rev = string(details.revision);
      if (
        !/^\d+$/.test(rev) ||
        !Object.keys(progress).every(
          (field) =>
            details[field] !== undefined &&
            canonical(details[field]!) === canonical(progress[field]!),
        )
      )
        throw new Error('plan_identity_mismatch');
      if (BigInt(rev) > revision) {
        revision = BigInt(rev);
        saved = progress;
      }
    }
    return saved;
  }
  async function historicalProgress(
    context: ReadContext,
    scope: ProgressScope,
    requirements: readonly Ref[] | undefined,
  ) {
    const plans: ReturnType<typeof progressDisplay>[] = [];
    const requirement = requirements?.find(
      (ref) =>
        ref.extensionId === planningExtensionId &&
        ref.requirementId === 'plan.required' &&
        ref.runId === scope.runId &&
        ref.sessionId === context.sessionId &&
        ref.originStoreId === scope.originStoreId,
    );
    if (!requirement) return plans;
    const prefix = `run/${scope.runId}/approval/`;
    for await (const record of recordsWithPrefix(context, prefix)) {
      const approval = decode(record)!;
      if (
        record.originStoreId !== scope.originStoreId ||
        approval.kind !== 'plan_approval' ||
        approval.runId !== scope.runId
      )
        continue;
      const key = record.key.slice(prefix.length);
      const planRecord = await context.records.get(`plan/${key}`);
      const plan = decode(planRecord);
      if (
        !plan ||
        `${encodeURIComponent(string(plan.planId))}/${plan.version}` !== key ||
        !(await matchesPlanDigest(plan, plan.digest))
      )
        throw new Error('plan_identity_mismatch');
      const request = await sealedRequest(context, plan, planRecord!, approval);
      const answer = object(object(approval.proof).answer);
      if (
        !request ||
        answer.kind !== 'plan_review' ||
        answer.decision !== 'approve' ||
        Object.hasOwn(answer, 'mode') ||
        !(await proofValid(context, approval, request, requirement))
      )
        continue;
      plans.push(
        progressDisplay(
          plan,
          approval,
          await originalProgress(context, scope, `progress/${key}`, plan),
        ),
      );
    }
    return plans.sort((a, b) => a.version - b.version);
  }
  async function matchesPlanDigest(plan: Record<string, Json>, expected: Json | undefined) {
    return (
      plan.digest === expected &&
      (await digest({
        planId: plan.planId!,
        version: plan.version!,
        title: plan.title!,
        body: plan.body!,
        steps: plan.steps!,
      })) === expected
    );
  }
  /** Historical scope evidence for review. The live Planning gate still uses readPlanningState. */
  async function readApprovedPlanReview(
    read: ConditionReadContext,
    interaction: InteractionRecord,
  ): Promise<Json | null> {
    const { runId, sessionId, originStoreId } = interaction;
    const { planId, version, digest: expected } = object(interaction.request);
    if (
      !runId ||
      read.sessionId !== sessionId ||
      interaction.definitionId !== 'planning.review' ||
      typeof planId !== 'string' ||
      typeof version !== 'string' ||
      !/^[1-9]\d*$/u.test(version) ||
      typeof expected !== 'string' ||
      interaction.answer?.kind !== 'plan_review' ||
      interaction.answer.decision !== 'approve' ||
      Object.hasOwn(interaction.answer, 'mode')
    )
      return null;
    const bound = await read.getExecution(interaction.executionId);
    if (
      bound?.status !== 'succeeded' ||
      bound.definitionId !== 'planning.review' ||
      bound.definitionVersion !== '1'
    )
      return null;
    const suffix = `${encodeURIComponent(planId)}/${version}`;
    const approval = decode(await read.records.get(`run/${runId}/approval/${suffix}`));
    const current = decode(await read.records.get(`approval.current/${suffix}`));
    if (
      !approval ||
      !current ||
      approval.kind !== 'plan_approval' ||
      approval.runId !== runId ||
      object(approval.proof).interactionId !== interaction.id ||
      canonical(approval) !== canonical(current)
    )
      return null;
    const saved = await read.records.get(`plan/${suffix}`);
    const plan = decode(saved);
    if (
      !saved ||
      plan?.kind !== 'plan_document' ||
      plan.planId !== planId ||
      String(plan.version) !== version ||
      !(await matchesPlanDigest(plan, expected))
    )
      return null;
    const sealed = await sealedRequest(read, plan, saved, approval);
    if (
      !sealed ||
      canonical(sealed) !== canonical(approval.request!) ||
      !(await proofValid(read, approval, sealed, { runId, sessionId, originStoreId }))
    )
      return null;
    return {
      sessionId,
      planId,
      version: plan.version!,
      digest: expected,
      approvalId: interaction.id,
      title: plan.title!,
      body: plan.body!,
      steps: plan.steps!,
    };
  }
  async function readPlanApproval(
    read: ConditionReadContext,
    identity: ProgressScope,
  ): Promise<ApprovedPlan | { status: 'pending' | 'disabled' }> {
    const run = await read.getRun(identity.runId);
    if (!run || run.sessionId !== read.sessionId) throw new Error('planning_run_mismatch');
    if (!Array.isArray(run.requirements)) throw new Error('planning_run_requirements_unavailable');
    const refs = run.requirements.filter(
      (ref) =>
        ref.extensionId === planningExtensionId &&
        ref.requirementId === 'plan.required' &&
        ref.runId === identity.runId,
    );
    if (!refs.length) return { status: 'disabled' };
    if (refs.length !== 1) throw new Error('planning_run_mismatch');
    const registered = refs[0]!;
    const record = await read.records.get(`run/${identity.runId}/plan.required`);
    if (
      !record ||
      registered.definitionVersion !== '1' ||
      registered.recordKey !== record.key ||
      registered.revision !== record.revision ||
      registered.sessionId !== read.sessionId ||
      registered.runId !== identity.runId ||
      registered.originStoreId !== identity.originStoreId ||
      registered.phase !== 'both' ||
      registered.executionId !== undefined ||
      registered.attempt !== undefined
    )
      throw new Error('planning_run_mismatch');
    const obligation = decode(record)!;
    if (
      record.originStoreId !== identity.originStoreId ||
      obligation.kind !== 'plan' ||
      obligation.runId !== identity.runId ||
      obligation.requirementId !== 'plan.required'
    )
      throw new Error('planning_run_mismatch');
    const current = decode(await read.records.get('plan.current'));
    if (!current) return { status: 'pending' };
    const planRecord = await read.records.get(string(current.key));
    const plan = decode(planRecord);
    if (planFiles) {
      if (
        !plan?.file ||
        decode(await read.records.get('plan.file.publication'))?.state === 'pending'
      )
        return { status: 'pending' };
      try {
        await planFiles.verify(plan.file as unknown as PlanFile, string(plan.body));
      } catch {
        return { status: 'pending' };
      }
    }
    const approval = decode(
      await read.records.get(
        `run/${identity.runId}/approval/${encodeURIComponent(string(current.planId))}/${current.version}`,
      ),
    );
    if (!plan || !approval || approval.runId !== identity.runId) return { status: 'pending' };
    const request = await sealedRequest(read, current, planRecord!, approval);
    if (!request) return { status: 'pending' };
    const ref: Ref = {
      extensionId: planningExtensionId,
      definitionVersion: '1',
      requirementId: 'plan.required',
      recordKey: record.key,
      revision: record.revision,
      sessionId: read.sessionId,
      runId: identity.runId,
      originStoreId: identity.originStoreId,
      phase: 'both',
    };
    const answer = object(object(approval.proof).answer);
    if (
      !(await matchesPlanDigest(plan, current.digest)) ||
      !(await proofValid(read, approval, request, ref)) ||
      answer.kind !== 'plan_review' ||
      answer.decision !== 'approve' ||
      Object.hasOwn(answer, 'mode')
    )
      return { status: 'pending' };
    return {
      status: 'approved',
      planId: string(current.planId),
      version: Number(current.version),
      digest: string(current.digest),
      scope: identity,
      pointer: current,
      plan,
      approval,
    };
  }
  async function readPlanningState(
    read: ConditionReadContext,
    identity: ProgressScope,
  ): Promise<PlanningState> {
    const approved = await readPlanApproval(read, identity);
    if (approved.status !== 'approved') return approved;
    const { status, planId, version, digest } = approved;
    return { status, planId, version, digest };
  }
  function permissionGate(input: {
    request: AuthorizationRequest;
    state: PlanningState;
    identity: { runId: string; sessionId: string } | undefined;
    capability: { safeRead: boolean; effects: readonly string[] } | null;
    planFileEdit: boolean;
    interactiveVisual?: boolean;
  }): PermissionDecision {
    const { request, state, identity } = input;
    const allowed =
      state.status === 'disabled' ||
      state.status === 'approved' ||
      request.kind === 'model' ||
      (input.interactiveVisual === true &&
        options.requirePlan !== true &&
        request.kind === 'tool' &&
        request.definitionId === 'visualize' &&
        request.definitionVersion === '1') ||
      (request.kind === 'job' &&
        request.definitionId === `${planningExtensionId}/planning.write` &&
        request.definitionVersion === '1') ||
      (request.kind === 'tool' &&
        request.definitionVersion === '1' &&
        management.has(request.definitionId)) ||
      ((request.kind === 'tool' || request.kind === 'job') &&
        input.capability?.safeRead === true &&
        input.capability.effects.every((effect) => effect === 'read')) ||
      input.planFileEdit;
    return {
      allowed,
      revision: canonical({ state: state as unknown as Json, identity: identity ?? null }),
      ...(!allowed ? { reason: 'plan_approval_required' } : {}),
      snapshot: {
        namespace: 'builtin.planning',
        version: '1',
        data: { planning: state as unknown as Json, originalRun: identity ?? null },
      },
    };
  }
  async function initializeRequirements(
    input: PlanningInitialization,
    policy: PlanningRunPolicy = {},
  ): Promise<Ref[]> {
    if (policy.requirePlan !== undefined && typeof policy.requirePlan !== 'boolean')
      throw new Error('planning_host_read_only_invalid');
    const readOnlyDefinitions = (policy.readOnlyDefinitions ?? []).map((definition) => {
      if (
        definition.kind !== 'tool' ||
        Object.keys(definition).some(
          (key) => !['kind', 'definitionId', 'definitionVersion'].includes(key),
        )
      )
        throw new Error('planning_host_read_only_invalid');
      return {
        kind: 'tool',
        definitionId: string(definition.definitionId),
        definitionVersion: string(definition.definitionVersion),
      };
    });
    if (
      new Set(readOnlyDefinitions.map((definition) => canonical(definition))).size !==
      readOnlyDefinitions.length
    )
      throw new Error('planning_host_read_only_invalid');
    const context = await input.forExtension(planningExtensionId),
      refs: Ref[] = [];
    const interactivePlan =
      policy.interactivePlan === true &&
      policy.requirePlan === true &&
      options.requirePlan !== true;
    const requireProgressStart = options.requirePlan !== true || policy.requirePlan === true;
    await context.records.create({
      key: `run/${input.run.id}/planning.policy`,
      contentType,
      contentVersion: 1,
      value: {
        kind: 'planning_policy',
        runId: input.run.id,
        readOnlyDefinitions,
        ...(interactivePlan ? { interactivePlan: true } : {}),
        ...(requireProgressStart ? { requireProgressStart: true } : {}),
        ...(policy.revisionOnly === true ? { revisionOnly: true } : {}),
      },
    });
    for (const kind of ['plan'] as const) {
      if (!(options.requirePlan || policy.requirePlan === true)) continue;
      const requirementId = `${kind}.required`,
        key = `run/${input.run.id}/${requirementId}`;
      const record = await context.records.create({
        key,
        contentType,
        contentVersion: 1,
        value: {
          kind,
          runId: input.run.id,
          requirementId,
          ...(kind === 'plan' ? { readOnlyDefinitions } : {}),
          ...(interactivePlan ? { interactivePlan: true } : {}),
          ...(requireProgressStart ? { requireProgressStart: true } : {}),
        },
      });
      refs.push({
        extensionId: planningExtensionId,
        definitionVersion: '1',
        requirementId,
        recordKey: key,
        revision: record.revision,
        sessionId: input.run.sessionId,
        runId: input.run.id,
        phase: kind === 'plan' ? 'both' : 'completion',
      });
    }
    return refs;
  }
  async function capturePlan(
    sessionId: string,
    context: Pick<ReadContext, 'getRun' | 'getExecution' | 'getInteraction'> & {
      records: Pick<ReadContext['records'], 'get'>;
    },
  ): Promise<ContextSource[]> {
    const pointer = decode(await context.records.get('plan.current'));
    if (!pointer) return [];
    const planRecord = await context.records.get(string(pointer.key));
    const plan = decode(planRecord);
    if (!plan) throw new Error('plan_missing');
    const candidate = decode(
      await context.records.get(
        `approval.current/${encodeURIComponent(string(pointer.planId))}/${pointer.version}`,
      ),
    );
    let approval: Record<string, Json> | null = null;
    if (candidate && typeof candidate.runId === 'string') {
      const run = await context.getRun(candidate.runId);
      if (run?.isActive && run.sessionId === sessionId) {
        const immutable = decode(
          await context.records.get(
            `run/${run.id}/approval/${encodeURIComponent(string(pointer.planId))}/${pointer.version}`,
          ),
        );
        if (immutable && canonical(immutable) === canonical(candidate)) {
          const proof = object(immutable.proof);
          const execution = await context.getExecution(string(proof.executionId));
          const request = await sealedRequest(context, pointer, planRecord!, immutable);
          if (
            request &&
            execution?.originStoreId &&
            (await proofValid({ ...context, sessionId }, immutable, request, {
              runId: run.id,
              sessionId,
              originStoreId: execution.originStoreId,
            }))
          )
            approval = immutable;
        }
      }
    }
    return planSource(sessionId, pointer, plan, approval, context);
  }
  async function planSource(
    sessionId: string,
    pointer: Record<string, Json>,
    plan: Record<string, Json>,
    approval: Record<string, Json> | null,
    context: { records: Pick<ReadContext['records'], 'get'> },
  ): Promise<ContextSource[]> {
    let fileState: string | undefined;
    if (planFiles) {
      fileState = 'unavailable';
      if (decode(await context.records.get('plan.file.publication'))?.state === 'pending')
        fileState = 'publication_pending';
      else if (plan.file) {
        try {
          await planFiles.verify(plan.file as unknown as PlanFile, string(plan.body));
          fileState = 'matches_record';
        } catch {
          fileState = 'changed_or_unavailable';
        }
      }
    }
    const proof =
      approval && (!planFiles || fileState === 'matches_record') ? object(approval.proof) : null;
    const content = {
      kind: 'current_plan',
      current: pointer,
      plan,
      ...(fileState ? { fileState } : {}),
      ...(planFiles && plan.file
        ? { filePath: planFiles.path(plan.file as unknown as PlanFile) }
        : {}),
      approval: proof
        ? {
            interactionId: proof.interactionId!,
            decisionRevision: proof.decisionRevision!,
            answer: proof.answer!,
          }
        : null,
    };
    const hash = await digest(content);
    return [
      {
        id: `${planningExtensionId}:${sessionId}:${pointer.planId}:${pointer.version}`,
        kind: 'planning',
        role: 'user',
        placement: 'after_history',
        scope: sessionId,
        digest: hash,
        content: canonical(content),
      },
    ];
  }
  async function matchesPlanSource(
    context: Pick<ReadContext, 'sessionId' | 'getRun' | 'getExecution' | 'getInteraction'> & {
      records: Pick<ReadContext['records'], 'get'>;
    },
    actual: PublicExecution,
    observed?: ApprovedPlan,
  ) {
    // Receipt verification uses the original execution's immutable approval,
    // rather than today's informational contribution (inactive Runs show null).
    if (actual.sessionId !== context.sessionId || !actual.originStoreId) return false;
    let bound = actual;
    const seen = new Set<string>();
    for (let depth = 0; bound.runId === null && depth < 32; depth++) {
      if (!bound.parentExecutionId || seen.has(bound.id)) return false;
      seen.add(bound.id);
      const parent = await context.getExecution(bound.parentExecutionId);
      if (
        !parent ||
        parent.sessionId !== actual.sessionId ||
        parent.originStoreId !== actual.originStoreId ||
        parent.rootWorkCommandId !== actual.rootWorkCommandId ||
        parent.rootWorkSeq !== actual.rootWorkSeq
      )
        return false;
      bound = parent;
    }
    if (!bound.runId) return false;
    const run = await context.getRun(bound.runId);
    if (!run || run.sessionId !== actual.sessionId) return false;
    let pointer: Record<string, Json>, plan: Record<string, Json>, approval: Record<string, Json>;
    if (observed) {
      if (observed.scope.runId !== run.id || observed.scope.originStoreId !== actual.originStoreId)
        return false;
      ({ pointer, plan, approval } = observed);
    } else {
      const read = { ...context, sessionId: context.sessionId };
      const state = await readPlanningState(read, {
        runId: run.id,
        originStoreId: actual.originStoreId,
      });
      if (state.status !== 'approved') return false;
      const current = decode(await context.records.get('plan.current'));
      if (
        !current ||
        current.planId !== state.planId ||
        current.version !== state.version ||
        current.digest !== state.digest
      )
        return false;
      const body = decode(await context.records.get(string(current.key)));
      const proof = decode(
        await context.records.get(
          `run/${run.id}/approval/${encodeURIComponent(state.planId)}/${state.version}`,
        ),
      );
      if (!body || !proof) return false;
      [pointer, plan, approval] = [current, body, proof];
    }
    // The source still observes the current file publication and contents. Only the
    // previously verified records are reused within the active completion check.
    const expected = await planSource(context.sessionId, pointer, plan, approval, context);
    return !!actual.sources?.some(
      (source) => source.id === expected[0]!.id && source.digest === expected[0]!.digest,
    );
  }
  async function captureModelContext(
    request: import('../../../context').SourceRequest,
    context: ReadContext,
  ): Promise<ContextSource[]> {
    const result = await capturePlan(request.sessionId, context);
    if (!request.runId) return result;
    const run = await context.getRun(request.runId);
    if (!run || run.sessionId !== request.sessionId || !run.originStoreId)
      throw new Error('planning_run_mismatch');
    const scope = {
      runId: run.id,
      originStoreId: run.originStoreId,
    };
    const state = await readPlanningState(context, scope);
    const input = request.input;
    const modelInput = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    let includeImplementationGuidance = false;
    if (result[0] && modelInput?.planStateSources === true) {
      const plan = object(object(JSON.parse(result[0].content)).current);
      result.push((await planReferenceSource(request.sessionId, scope, plan)).source);
      if (
        state.status === 'approved' &&
        state.planId === plan.planId &&
        state.version === plan.version &&
        state.digest === plan.digest
      ) {
        includeImplementationGuidance =
          modelInput.kind === 'model_request' && request.planImplementationGuidance === true;
        const restored = await restoredProgressSource(
          context,
          scope,
          plan,
          modelInput.restorePlanningProgress === true,
        );
        if (restored) result.push(restored.source);
      }
    }
    const content = [
      `run: ${run.id}`,
      `plan_requirement: ${canonical(state as unknown as Json)}`,
      planObservation,
      ...(state.status === 'approved'
        ? [
            'The user has already approved implementation of the exact planId, version and digest above for this Run. Continue the original task within that approved scope and current tool permissions. Do not ask again through ask_user or request_plan_review for the same implementation consent. Still ask necessary substantive clarifications; a changed goal, new plan version or digest requires its own applicable approval. This observation does not approve those changes or bypass tool permissions.',
          ]
        : []),
      ...(includeImplementationGuidance ? [approvedPlanImplementationGuidance] : []),
      runtimeDisclaimer,
    ].join('\n');
    return [
      ...result,
      {
        id: `${planningExtensionId}:runtime:${run.id}`,
        kind: 'runtime_state',
        role: 'user',
        placement: 'runtime',
        scope: request.sessionId,
        digest: await digest(content),
        content,
      },
    ];
  }
  function sourcesFor(
    readRecords: (
      sessionId: string,
    ) => Promise<Pick<ReadContext, 'records' | 'getRun' | 'getExecution' | 'getInteraction'>>,
  ): ContextSources {
    return {
      async capture(request) {
        return capturePlan(request.sessionId, await readRecords(request.sessionId));
      },
    };
  }
  return {
    matchesProgress,
    readPlanningState,
    readPlanApproval,
    matchesPlanSource,
    planReferenceSource,
    restoredProgressSource,
    requireCompactedPlanProgress,
    currentProgress,
    historicalProgress,
    progressDisplay,
    captureModelContext,
    initializeRequirements,
    permissionGate,
    readApprovedPlanReview,
    sourcesFor,
  };
}
