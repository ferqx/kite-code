import type {
  ConditionReadContext,
  Extension,
  Json,
  JsonSchema,
  NecessaryConditions,
  ReadContext,
} from '../../../extensions';
import { modelExecutionId } from '../../../model-identifier';
import { AgentError } from '../../../storage/types';
import type { PlanFile } from '../files';
import type { createPlanContext } from './create-plan-context';
import type { createPlanTools } from './create-plan-tools';
import type { createPolicy } from './create-policy';
import {
  canonical,
  contentType,
  decode,
  empty,
  object,
  planningExtensionId,
  proofValid,
  type Ref,
  receiptStatus,
  schema,
  string,
  type Target,
  text,
} from './shared';

export function createPlanExtension(
  planPolicy: ReturnType<typeof createPolicy>,
  planTools: ReturnType<typeof createPlanTools>,
  getPlanContext: () => Pick<
    ReturnType<typeof createPlanContext>,
    | 'readPlanningState'
    | 'matchesPlanSource'
    | 'matchesProgress'
    | 'requireCompactedPlanProgress'
    | 'planReferenceSource'
    | 'currentProgress'
    | 'historicalProgress'
    | 'progressDisplay'
  >,
) {
  const {
    isShellSearch,
    isGitWorktreeList,
    isFileEdit,
    management,
    existingWorkTools,
    planFiles,
    options,
  } = planPolicy;
  const { isRevisionOf, tools, actions } = planTools;

  const conditions: NecessaryConditions = {
    async evaluate(refs, phase, context) {
      return Promise.all(
        refs.map(
          async (ref): Promise<Awaited<ReturnType<NecessaryConditions['evaluate']>>[number]> => {
            let outcome: 'satisfied' | 'waived' | 'unsatisfied' = 'unsatisfied';
            let reason = 'business_evidence_missing';
            if (!context)
              return {
                requirement: ref,
                recordRevision: ref.revision,
                outcome,
                evidence: { reason: 'condition_context_unavailable' },
              };
            const read = await context.forRequirement(ref),
              record = await read.records.get(ref.recordKey),
              obligation = decode(record);
            if (
              !obligation ||
              ref.extensionId !== planningExtensionId ||
              ref.definitionVersion !== '1' ||
              obligation.requirementId !== ref.requirementId ||
              record?.revision !== ref.revision ||
              record.originStoreId !== ref.originStoreId ||
              obligation.runId !== ref.runId
            )
              return {
                requirement: ref,
                recordRevision: record?.revision ?? ref.revision,
                outcome,
                evidence: { reason: 'requirement_identity_mismatch' },
              };
            // A sealed same-Session continuation inherits the completed original
            // plan; it is not the original Run's preapproval planning conversation.
            const inheritedPlanContinuation =
              obligation.kind === 'plan' &&
              context.boundary.sessionId === ref.sessionId &&
              context.boundary.runId !== null &&
              context.boundary.runId !== ref.runId;
            if (
              phase === 'completion' &&
              ref.executionId === undefined &&
              !(context.boundary.runId === ref.runId && context.boundary.executionId === null) &&
              !inheritedPlanContinuation
            )
              return {
                requirement: ref,
                recordRevision: record!.revision,
                outcome: 'satisfied',
                evidence: { reason: 'nonapplicable_run_boundary' },
              };
            if (obligation.kind === 'plan') {
              const state = await getPlanContext().readPlanningState(read, {
                runId: ref.runId,
                originStoreId: ref.originStoreId,
              });
              if (state.status === 'approved') outcome = 'satisfied';
              if (
                phase === 'completion' &&
                state.status === 'pending' &&
                obligation.interactivePlan === true &&
                !inheritedPlanContinuation &&
                ref.executionId === undefined
              ) {
                const safety = await read.readRunExecutionSafety?.(ref.runId);
                if (safety?.planningAttempted === false && !safety.unconfirmed) {
                  return {
                    requirement: ref,
                    recordRevision: record!.revision,
                    outcome: 'satisfied',
                    evidence: { kind: 'plan', reason: 'planning_conversation_complete' },
                  };
                }
              }
              if (phase === 'completion' && outcome === 'satisfied') {
                const pointer = decode(await read.records.get('plan.current'))!;
                const plan = decode(await read.records.get(string(pointer.key)))!;
                const progress = decode(
                  await read.records.get(
                    `progress/${encodeURIComponent(string(pointer.planId))}/${pointer.version}`,
                  ),
                );
                if (
                  !progress ||
                  progress.runId !== ref.runId ||
                  progress.digest !== pointer.digest ||
                  progress.completePlan !== true ||
                  !Array.isArray(plan.steps) ||
                  !plan.steps.length
                )
                  outcome = 'unsatisfied';
                else
                  for (const step of plan.steps) {
                    const state = object(progress.steps)[string(object(step).id)];
                    if (
                      !state ||
                      object(state).status !== 'completed' ||
                      !object(state).receipt ||
                      (await receiptStatus(
                        read,
                        await read.getExecution(string(object(object(state).receipt).executionId)),
                        object(object(state).receipt) as unknown as Target,
                        ref.runId,
                        ref.originStoreId,
                        ref.sessionId,
                      )) !== 'passed'
                    )
                      outcome = 'unsatisfied';
                    else if (
                      !(await getPlanContext().matchesPlanSource(
                        read,
                        (await read.getExecution(
                          string(object(object(state).receipt).executionId),
                        ))!,
                      ))
                    )
                      outcome = 'unsatisfied';
                  }
                if (outcome === 'unsatisfied') {
                  reason = 'plan_progress_unconfirmed';
                  if (
                    options.completionGuidance &&
                    progress?.runId === ref.runId &&
                    progress.digest === pointer.digest &&
                    progress.completePlan !== true &&
                    Object.values(object(progress.steps)).some(
                      (step) => object(step).status === 'running',
                    )
                  ) {
                    const safety = await read.readRunExecutionSafety?.(ref.runId);
                    if (safety?.pendingChildIds?.length) reason = 'plan_child_pending';
                  }
                }
              } else if (
                phase === 'completion' &&
                state.status === 'pending' &&
                !inheritedPlanContinuation &&
                (await reviewRevision(read, ref))
              ) {
                reason = 'plan_revision_not_reviewed';
              }
              const boundary = context.boundary;
              let exemptFromProgressCheck = false;
              // A paired desktop preview is part of the interactive conversation.
              // Only the original, sealed owner may publish a session-local revision.
              if (
                phase === 'dispatch' &&
                obligation.interactivePlan === true &&
                !inheritedPlanContinuation &&
                boundary.kind === 'tool' &&
                boundary.definitionId === 'visualize' &&
                boundary.definitionVersion === '1' &&
                boundary.executionId &&
                (await read.getExecution(boundary.executionId))?.extensionId === 'builtin.visualize'
              ) {
                outcome = 'satisfied';
                reason = 'planning_conversation_visual';
                exemptFromProgressCheck = true;
              }
              if (
                phase === 'dispatch' &&
                !inheritedPlanContinuation &&
                (await isShellSearch(read, boundary))
              ) {
                outcome = 'satisfied';
                reason = 'planning_read_only_shell_search';
                exemptFromProgressCheck = true;
              }
              if (
                phase === 'dispatch' &&
                !inheritedPlanContinuation &&
                (await isGitWorktreeList(read, boundary))
              ) {
                outcome = 'satisfied';
                reason = 'planning_read_only_git_worktree';
                exemptFromProgressCheck = true;
              }
              if (
                phase === 'dispatch' &&
                !inheritedPlanContinuation &&
                (await isFileEdit(read, boundary))
              ) {
                outcome = 'satisfied';
                reason = 'planning_exact_file_boundary';
                exemptFromProgressCheck = true;
              }
              if (
                phase === 'dispatch' &&
                boundary.kind === 'tool' &&
                Array.isArray(obligation.readOnlyDefinitions) &&
                obligation.readOnlyDefinitions.some((item) => {
                  const definition = object(item);
                  return (
                    definition.kind === boundary.kind &&
                    definition.definitionId === boundary.definitionId &&
                    definition.definitionVersion === boundary.definitionVersion
                  );
                })
              ) {
                outcome = 'satisfied';
                reason = 'planning_host_read_only_boundary';
                exemptFromProgressCheck = true;
              }
              if (
                phase === 'dispatch' &&
                boundary &&
                !inheritedPlanContinuation &&
                (boundary.kind === 'model' ||
                  (boundary.kind === 'job' &&
                    boundary.definitionId === `${planningExtensionId}/planning.write` &&
                    boundary.definitionVersion === '1') ||
                  (boundary.kind === 'tool' &&
                    boundary.definitionVersion === '1' &&
                    management.has(boundary.definitionId ?? '')))
              ) {
                outcome = 'satisfied';
                reason = 'planning_management_boundary';
                exemptFromProgressCheck = true;
              }
              if (
                phase === 'dispatch' &&
                obligation.requireProgressStart === true &&
                state.status === 'approved' &&
                !exemptFromProgressCheck &&
                !inheritedPlanContinuation &&
                boundary.kind !== 'model' &&
                !(
                  boundary.kind === 'tool' &&
                  boundary.definitionVersion === '1' &&
                  existingWorkTools.has(boundary.definitionId ?? '')
                ) &&
                !(
                  boundary.kind === 'job' &&
                  (boundary.definitionId === 'planning.complete-candidate' ||
                    boundary.definitionId === `${planningExtensionId}/planning.update`)
                )
              ) {
                const progressRecord = await read.records.get(
                  `progress/${encodeURIComponent(state.planId)}/${state.version}`,
                );
                const progress = decode(progressRecord);
                if (
                  progressRecord?.originStoreId !== ref.originStoreId ||
                  !getPlanContext().matchesProgress(progress, state, ref.runId) ||
                  progress.started !== true
                )
                  throw new AgentError('plan_step_start_required');
              }
              if (
                phase === 'dispatch' &&
                state.status === 'approved' &&
                boundary.kind === 'tool' &&
                boundary.sessionId === ref.sessionId &&
                boundary.runId === ref.runId &&
                !exemptFromProgressCheck &&
                !(
                  boundary.definitionVersion === '1' &&
                  existingWorkTools.has(boundary.definitionId ?? '')
                )
              ) {
                await getPlanContext().requireCompactedPlanProgress(read, state, {
                  runId: ref.runId,
                  originStoreId: ref.originStoreId,
                });
              }
            }
            return {
              requirement: ref,
              recordRevision: record!.revision,
              outcome,
              evidence: { kind: obligation.kind!, reason, outcome },
            };
          },
        ),
      );
    },
  };
  async function reviewRevision(read: ConditionReadContext, ref: Ref, revisionBase?: Json) {
    const last = decode(await read.records.get(`run/${ref.runId}/plan.last-review`));
    if (
      last &&
      (last.kind !== 'plan_last_review' ||
        last.runId !== ref.runId ||
        object(object(last.proof).answer).decision !== 'revise' ||
        !String(object(object(last.proof).answer).feedback ?? '').trim() ||
        !(await proofValid(read, last, last.request!, ref)))
    )
      return null;
    if (!last && !revisionBase) return null;
    const base = last ?? object(revisionBase);
    const current = decode(await read.records.get('plan.current'));
    if (!current || !isRevisionOf(current, base) || typeof current.writerExecutionId !== 'string')
      return null;
    const writer = await read.getExecution(current.writerExecutionId);
    const delegated =
      writer?.kind === 'job' && writer.definitionId === 'builtin.planning/planning.write';
    const parent =
      delegated && writer.parentExecutionId
        ? await read.getExecution(writer.parentExecutionId)
        : null;
    const origin = parent ?? writer;
    if (
      writer?.status !== 'succeeded' ||
      writer.definitionVersion !== '1' ||
      writer.originStoreId !== ref.originStoreId ||
      writer.sessionId !== ref.sessionId ||
      !origin ||
      origin.originStoreId !== ref.originStoreId ||
      origin.sessionId !== ref.sessionId ||
      origin.runId !== ref.runId ||
      origin.status !== 'succeeded' ||
      !(delegated
        ? parent && ['files.write', 'files.edit'].includes(String(parent.definitionId))
        : writer.definitionId === 'planning.write')
    )
      return null;
    const saved = object(object(writer.result).details);
    const before = decode(
      await read.records.get(`plan/${encodeURIComponent(string(base.planId))}/${base.version}`),
    );
    const after = decode(await read.records.get(string(current.key)));
    if (
      !before ||
      before.digest !== base.digest ||
      !after ||
      ['planId', 'version', 'digest'].some(
        (key) => saved[key] !== current[key] || after[key] !== current[key],
      ) ||
      (await read.readRunExecutionSafety?.(ref.runId))?.unconfirmed !== false
    )
      return null;
    if (planFiles) {
      if (
        !after.file ||
        decode(await read.records.get('plan.file.publication'))?.state === 'pending'
      )
        return null;
      try {
        await planFiles.verify(after.file as unknown as PlanFile, string(after.body));
      } catch {
        return null;
      }
    }
    return current;
  }
  const extension: Extension = {
    completionGovernance: {
      async prepare(input) {
        const ref = input.requirements.find(
          (value) =>
            value.extensionId === planningExtensionId &&
            value.definitionVersion === '1' &&
            value.requirementId === 'plan.required' &&
            value.runId === input.runId,
        );
        if (
          ref &&
          typeof ref.originStoreId === 'string' &&
          input.evaluations.some(
            (evaluation) =>
              evaluation.requirement.recordKey === ref.recordKey &&
              evaluation.requirement.originStoreId === ref.originStoreId &&
              evaluation.outcome === 'unsatisfied',
          )
        ) {
          const read = await input.context.forRequirement(ref);
          const state = await getPlanContext().readPlanningState(read, {
            runId: ref.runId,
            originStoreId: ref.originStoreId,
          });
          // Child completion and plan acknowledgement can arrive in separate decisions.
          // Give the model one receipt-only correction per Run. Never infer completion.
          if (
            options.completionGuidance &&
            state.status === 'approved' &&
            input.evaluations.some(
              (e) =>
                e.requirement.recordKey === ref.recordKey &&
                e.requirement.runId === ref.runId &&
                object(e.evidence).reason === 'plan_progress_unconfirmed',
            )
          ) {
            const pointer = decode(await read.records.get('plan.current'));
            if (pointer) {
              const progress = decode(
                await read.records.get(
                  `progress/${encodeURIComponent(string(pointer.planId))}/${pointer.version}`,
                ),
              );
              const safety = await read.readRunExecutionSafety?.(ref.runId);
              const children =
                safety?.childCorrectionBlocked || safety?.pendingChildIds?.length
                  ? undefined
                  : safety?.childReceiptIds;
              const steps = progress ? Object.values(object(progress.steps)) : [];
              const remaining = children?.filter(
                (id) =>
                  !steps.some((step) => {
                    const receipt = object(step).receipt;
                    return receipt && object(receipt).executionId === id;
                  }),
              );
              if (
                remaining?.length &&
                progress?.runId === ref.runId &&
                progress.digest === pointer.digest &&
                progress.completePlan !== true &&
                steps.some((step) => object(step).status === 'running')
              )
                return {
                  kind: 'continue',
                  key: `plan-receipt:${ref.runId}`,
                  content: JSON.stringify({
                    code: 'plan_progress_unconfirmed',
                    completed_child_execution_ids: remaining.map(modelExecutionId),
                    instruction:
                      'Reconcile only existing results. Do not repeat work or start another agent. Check the original child report against the listed parent execution IDs. If the original receipt confirms completion, use update_plan_progress with that execution_id, status completed and complete_plan true when all steps are done. Otherwise report the missing evidence.',
                  }),
                };
            }
          }
          if (state.status === 'pending') {
            const obligation = decode(await read.records.get(ref.recordKey));
            const revised = await reviewRevision(read, ref, obligation?.revisionBase);
            if (revised) {
              const { reference } = await getPlanContext().planReferenceSource(
                ref.sessionId,
                {
                  runId: ref.runId,
                  originStoreId: ref.originStoreId,
                },
                revised,
              );
              return {
                kind: 'plan_review',
                key: `review:${revised.key}`,
                input: { planRef: reference },
              };
            }
            if (!options.completionGuidance || obligation?.interactivePlan === true) return null;
            const current = await read.records.get('plan.current');
            return {
              kind: 'continue',
              key: `plan-review:${ref.recordKey}:${current?.revision ?? 'missing'}`,
              content: canonical({
                code: 'plan_draft_pending',
                planning: 'planning_draft',
                current: current?.value ?? null,
                instruction:
                  'The required plan is not approved. Respect the original planning.review feedback: after deny or revise, do not request the same implementation consent for the unchanged plan again. Only when the original task still authorizes continuation and the feedback calls for a revision, save a new plan version and request review for its exact version and digest; otherwise explain that implementation was not performed and finish. If no review has occurred, save a complete plan and request its exact review. Text claiming completion cannot approve a plan or dispatch work.',
              }),
            };
          }
        }
        return null;
      },
    },
    id: planningExtensionId,
    version: '1',
    apiMajor: 1,
    tools,
    actions,
    records: [
      {
        contentType,
        contentVersion: 1,
        schema: {
          oneOf: [
            schema(
              {
                kind: { const: 'planning_policy' },
                runId: text,
                readOnlyDefinitions: {
                  type: 'array',
                  items: schema({
                    kind: { const: 'tool' },
                    definitionId: text,
                    definitionVersion: text,
                  }),
                },
                interactivePlan: { const: true },
                requireProgressStart: { const: true },
                revisionOnly: { const: true },
              },
              ['kind', 'runId', 'readOnlyDefinitions'],
            ),
            ['plan', 'validation'].map((kind) => ({
              ...schema({ kind: { const: kind }, runId: text, requirementId: text }),
              additionalProperties: true,
            })),
            {
              ...schema({
                kind: { const: 'plan_file_publication' },
                state: { enum: ['pending', 'committed'] },
                key: text,
                digest: text,
                file: { type: 'object' },
              }),
            },
            {
              ...schema({
                kind: { const: 'plan_document' },
                planId: text,
                version: { type: 'integer', minimum: 1 },
                title: text,
                body: text,
                steps: { type: 'array' },
                digest: text,
              }),
              additionalProperties: true,
            },
            {
              ...schema({
                kind: { const: 'plan_current' },
                key: text,
                planId: text,
                version: { type: 'integer', minimum: 1 },
                digest: text,
              }),
              additionalProperties: true,
            },
            {
              ...schema({
                kind: { const: 'plan_progress' },
                runId: text,
                planId: text,
                version: { type: 'integer' },
                digest: text,
                steps: { type: 'object' },
                completePlan: { type: 'boolean' },
              }),
              additionalProperties: true,
            },
            {
              ...schema({
                kind: { const: 'plan_approval' },
                request: { type: 'object' },
                proof: { type: 'object' },
              }),
              additionalProperties: true,
            },
            schema({
              kind: { const: 'plan_last_review' },
              runId: text,
              planId: text,
              version: { type: 'integer', minimum: 1 },
              digest: text,
              request: { type: 'object' },
              proof: { type: 'object' },
            }),
            {
              ...schema({
                kind: { const: 'plan_review_body' },
                contentVersion: { const: 1 },
                bodyRecordRevision: text,
                planId: text,
                version: { type: 'integer', minimum: 1 },
                digest: text,
                planRecordKey: text,
                planRecordRevision: text,
                originStoreId: text,
                sessionId: text,
                runId: { type: ['string', 'null'] },
                executionId: text,
                reference: { type: 'object' },
                hash: text,
              }),
              additionalProperties: true,
            },
            {
              ...schema({
                kind: { const: 'validation_spec' },
                runId: text,
                checks: { type: 'array', minItems: 1, maxItems: 64 },
              }),
              additionalProperties: true,
            },
            {
              ...schema({
                kind: { const: 'validation_attempt' },
                runId: text,
                specRevision: text,
                checks: { type: 'array' },
                outcome: { enum: ['passed', 'unsatisfied'] },
              }),
              additionalProperties: true,
            },
            {
              ...schema({
                kind: { const: 'validation_binding' },
                runId: text,
                bindings: { type: 'object' },
              }),
              additionalProperties: true,
            },
            {
              ...schema({ kind: { const: 'validation_binding_current' }, key: text }),
              additionalProperties: true,
            },
            {
              ...schema({ kind: { const: 'validation_current' }, key: text }),
              additionalProperties: true,
            },
            {
              ...schema({ kind: { const: 'waiver_current' }, key: text }),
              additionalProperties: true,
            },
            {
              ...schema({
                kind: { const: 'waiver' },
                request: { type: 'object' },
                proof: { type: 'object' },
                savedAt: { type: 'number' },
                actor: { const: 'user' },
              }),
              additionalProperties: true,
            },
          ].flat(),
        },
      },
    ],
    queries: [
      ...(planFiles
        ? [
            {
              id: 'planning.file',
              version: '1',
              description: 'Read the exact current editable plan file binding',
              inputSchema: empty,
              outputSchema: { type: 'array', items: { type: 'object' } } as JsonSchema,
              async execute(_input: Json, context: ReadContext) {
                const pointer = decode(await context.records.get('plan.current'));
                const plan = pointer
                  ? decode(await context.records.get(string(pointer.key)))
                  : null;
                if (!plan?.file) return [];
                if (decode(await context.records.get('plan.file.publication'))?.state === 'pending')
                  throw new AgentError('plan_file_recovery_required');
                return [
                  {
                    extensionId: planningExtensionId,
                    contentType,
                    contentVersion: 1,
                    summary: 'Current plan file',
                    payload: {
                      planId: plan.planId!,
                      title: plan.title!,
                      steps: plan.steps!,
                      version: plan.version!,
                      digest: plan.digest!,
                      file: plan.file,
                      path: planFiles.path(plan.file as unknown as PlanFile),
                    },
                    artifactRefs: [],
                    actions: [],
                  },
                ];
              },
            },
          ]
        : []),
      {
        id: 'planning.status',
        version: '1',
        description: 'Read current plan and exact business records',
        inputSchema: empty,
        outputSchema: { type: 'array', items: { type: 'object' } },
        async execute(_input, context) {
          const pointer = await context.records.get('plan.current');
          return [
            {
              extensionId: planningExtensionId,
              contentType,
              contentVersion: 1,
              summary: pointer ? 'Current plan' : 'No plan',
              payload: pointer?.value ?? null,
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      },
      {
        id: 'planning.progress.view',
        version: '1',
        description: 'Read exact approved current plan and Run-specific progress for display',
        inputSchema: schema({ runId: text }),
        outputSchema: { type: 'array', items: { type: 'object' } },
        async execute(input, context) {
          const runId = string(object(input).runId),
            run = await context.getRun(runId);
          if (
            !run ||
            run.sessionId !== context.sessionId ||
            typeof run.originStoreId !== 'string' ||
            !run.originStoreId
          )
            throw new Error('planning_run_mismatch');
          const { approvalStatus, current, plan, progress } =
            await getPlanContext().currentProgress(context, {
              runId,
              originStoreId: run.originStoreId,
            });
          return [
            {
              extensionId: planningExtensionId,
              contentType,
              contentVersion: 1,
              summary:
                approvalStatus === 'approved'
                  ? 'Approved current plan progress'
                  : 'Approved plan unavailable',
              payload: {
                runId,
                originStoreId: run.originStoreId,
                approvalStatus,
                current,
                plan,
                progress,
              },
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      },
      {
        id: 'planning.progress.display',
        version: '1',
        description: 'Read approved plan steps for the current or original finished Run',
        inputSchema: schema({ runId: text, history: { type: 'boolean' } }, ['runId']),
        outputSchema: { type: 'array', items: { type: 'object' } },
        async execute(input, context) {
          const { history } = object(input);
          const runId = string(object(input).runId);
          const run = await context.getRun(runId);
          if (!run || run.sessionId !== context.sessionId || !run.originStoreId)
            throw new Error('planning_run_mismatch');
          const scope = { runId, originStoreId: run.originStoreId };
          const plans = [];
          if (history && !run.isActive)
            plans.push(
              ...(await getPlanContext().historicalProgress(context, scope, run.requirements)),
            );
          if (!history) {
            const { plan, approval, progress } = await getPlanContext().currentProgress(
              context,
              scope,
            );
            if (plan && approval)
              plans.push(getPlanContext().progressDisplay(plan, approval, progress));
          }
          return [
            {
              extensionId: planningExtensionId,
              contentType,
              contentVersion: 1,
              summary: 'Approved plan steps',
              payload: { ...scope, plans },
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      },
    ],
  };
  return { conditions, extension };
}
