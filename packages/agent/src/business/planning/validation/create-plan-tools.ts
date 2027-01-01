import type {
  AcceptedInformation,
  ActionContext,
  ActionDefinition,
  ArtifactRef,
  ConditionReadContext,
  ExtensionRecord,
  Json,
  JsonSchema,
  PublicExecution,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../extensions';
import { readModelExecutionId } from '../../../model-identifier';
import { modelReference } from '../../../model-reference';
import { AgentError } from '../../../storage/types';

import type { PlanFile } from '../files';
import type { createPlanContext } from './create-plan-context';
import type { createPlanExtension } from './create-plan-extension';
import type { createPolicy } from './create-policy';
import {
  accepted,
  canonical,
  contentType,
  decode,
  digest,
  digestBytes,
  empty,
  guarded,
  knownPreflight,
  object,
  planningExtensionId,
  type Ref,
  receiptStatus,
  result,
  schema,
  string,
  type Target,
  text,
  write,
  writeAt,
} from './shared';

export function createPlanTools(
  planPolicy: ReturnType<typeof createPolicy>,
  getPlanExtension: () => Pick<ReturnType<typeof createPlanExtension>, 'conditions'>,
  getPlanContext: () => Pick<
    ReturnType<typeof createPlanContext>,
    | 'matchesProgress'
    | 'readPlanningState'
    | 'matchesPlanSource'
    | 'planReferenceSource'
    | 'restoredProgressSource'
  >,
) {
  const { planFiles, planInput, management } = planPolicy;

  async function latestPlanDocument(context: ActionContext, planId: string, upperVersion: number) {
    let afterKey: string | undefined;
    let latest: Record<string, Json> | null = null;
    for (;;) {
      const page = await context.records.list({
        contentType,
        limit: 200,
        ...(afterKey ? { afterKey } : {}),
      });
      for (const record of page) {
        if (!record.key.startsWith(`plan/${encodeURIComponent(planId)}/`)) continue;
        const plan = decode(record)!;
        if (
          record.extensionId !== planningExtensionId ||
          record.sessionId !== context.sessionId ||
          !record.originStoreId ||
          plan.kind !== 'plan_document' ||
          plan.planId !== planId ||
          !Number.isSafeInteger(plan.version) ||
          Number(plan.version) < 1 ||
          record.key !== `plan/${encodeURIComponent(planId)}/${plan.version}`
        )
          throw new Error('planning_invalid_record');
        if (
          Number(plan.version) <= upperVersion &&
          (!latest || Number(plan.version) > Number(latest.version))
        )
          latest = plan;
      }
      if (page.length < 200) break;
      afterKey = page.at(-1)!.key;
    }
    if (
      latest &&
      latest.digest !==
        (await digest({
          planId: latest.planId!,
          version: latest.version!,
          title: latest.title!,
          body: latest.body!,
          steps: latest.steps!,
        }))
    )
      throw new Error('planning_invalid_record');
    return latest;
  }
  const reviewInput = schema({
    planId: text,
    version: { type: 'integer', minimum: 1 },
    digest: text,
  });
  const reviewRequest = (current: Record<string, Json>, plan: Record<string, Json>): Json => ({
    kind: 'plan_review',
    planId: current.planId!,
    version: String(current.version),
    digest: current.digest!,
    content: canonical(plan),
  });
  const attachmentRequest = (current: Record<string, Json>, seal: Record<string, Json>): Json => ({
    kind: 'plan_review',
    planId: current.planId!,
    version: String(current.version),
    digest: current.digest!,
    content:
      'The complete plan is in the verified attachment. Read its full content before answering.',
    // Existing complete-Interaction attachment protocol; this is information, never a policy grant.
    policy: {
      review: {
        kind: 'artifact',
        complete: true,
        encoding: 'utf-8',
        contentVersion: 1,
        reference: seal.reference!,
        hash: seal.hash!,
        originStoreId: seal.originStoreId!,
        sessionId: seal.sessionId!,
        runId: seal.runId!,
        executionId: seal.executionId!,
        planDigest: current.digest!,
        planRecordKey: seal.planRecordKey!,
        planRecordRevision: seal.planRecordRevision!,
        bodyRecordRevision: seal.bodyRecordRevision!,
      },
    },
  });
  async function sealedRequest(
    read: Pick<ConditionReadContext, 'records'>,
    current: Record<string, Json>,
    planRecord: ExtensionRecord,
    approval: Record<string, Json>,
  ): Promise<Json | null> {
    const plan = decode(planRecord)!;
    if (approval.bodyRecordKey === undefined) return reviewRequest(current, plan);
    const proof = object(approval.proof),
      executionId = string(proof.executionId);
    if (approval.bodyRecordKey !== `review.body/${executionId}`) return null;
    const sealRecord = await read.records.get(string(approval.bodyRecordKey));
    const seal = decode(sealRecord);
    if (!seal) return null;
    const reference = object(seal.reference),
      scope = object(reference.scope);
    if (
      seal.kind !== 'plan_review_body' ||
      seal.contentVersion !== 1 ||
      seal.bodyRecordRevision !== sealRecord!.revision ||
      seal.executionId !== executionId ||
      seal.runId !== approval.runId ||
      seal.runId !== proof.runId ||
      seal.sessionId !== proof.sessionId ||
      seal.originStoreId !== proof.originStoreId ||
      seal.originStoreId !== sealRecord!.originStoreId ||
      seal.originStoreId !== planRecord.originStoreId ||
      seal.planRecordKey !== planRecord.key ||
      seal.planRecordRevision !== planRecord.revision ||
      seal.planId !== current.planId ||
      seal.version !== current.version ||
      seal.digest !== current.digest ||
      scope.kind !== 'execution' ||
      scope.id !== executionId ||
      reference.mediaType !== 'application/json' ||
      reference.size !== String(new TextEncoder().encode(canonical(plan)).byteLength) ||
      seal.hash !== (await digest(plan))
    )
      return null;
    return attachmentRequest(current, seal);
  }
  async function verifyReviewBody(
    context: ActionContext,
    reference: ArtifactRef,
    plan: Record<string, Json>,
  ) {
    if (!context.artifacts) throw new Error('planning_review_body_unavailable');
    const content = await context.artifacts.read(reference);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
    } catch {
      throw new Error('planning_review_body_invalid');
    }
    if (
      String(content.byteLength) !== reference.size ||
      text !== canonical(plan) ||
      (await digestBytes(content)) !== (await digest(plan))
    )
      throw new Error('planning_review_body_invalid');
  }
  async function registerPlanRequirement(
    context: ActionContext,
    runId: string,
    policy: Record<string, Json>,
    revisionBase?: Json,
  ) {
    if (!context.requirements) throw new Error('planning_requirement_registration_unavailable');
    const obligation = await write(
      context,
      `run/${runId}/plan.required`,
      {
        kind: 'plan',
        runId,
        requirementId: 'plan.required',
        readOnlyDefinitions: policy.readOnlyDefinitions!,
        ...(policy.interactivePlan === true || revisionBase ? { interactivePlan: true } : {}),
        ...(policy.requireProgressStart === true ? { requireProgressStart: true } : {}),
        ...(revisionBase ? { revisionBase } : {}),
      },
      true,
    );
    await context.requirements.register([
      {
        definitionVersion: '1',
        requirementId: 'plan.required',
        recordKey: obligation.key,
        revision: obligation.revision,
        phase: 'both',
      },
    ]);
  }
  function isRevisionOf(plan: Record<string, Json>, original: Record<string, Json>) {
    return plan.planId === original.planId && Number(plan.version) > Number(original.version);
  }
  const tools: ToolDefinition[] = [];
  type PlanFunctions = Record<
    string,
    {
      input: JsonSchema;
      execute(input: Json, context: ActionContext): Promise<ToolResult>;
    }
  >;
  const functions = {
    'planning.write': {
      input: planInput,
      async execute(input, context) {
        const value = object(input),
          original = await context.records.get('plan.current'),
          current = decode(original),
          planId = string(value.planId);
        const own = await context.getExecution(context.executionId);
        if (
          value.pointerRevision !== undefined &&
          value.pointerRevision !== (original?.revision ?? null)
        )
          throw new Error('plan_version_conflict');
        const runId = own?.runId;
        const policy = runId
          ? decode(await context.records.get(`run/${runId}/planning.policy`))
          : null;
        const revision =
          policy?.revisionOnly === true && runId
            ? {
                runId,
                policy,
                registered: decode(await context.records.get(`run/${runId}/plan.required`)),
              }
            : null;
        if (
          planFiles &&
          current &&
          (!revision || revision.registered) &&
          (value.expectedVersion === null || current.version === Number(value.expectedVersion) + 1)
        ) {
          const pending = decode(await context.records.get('plan.file.publication'));
          const saved = decode(await context.records.get(string(current.key)));
          if (
            pending?.state === 'pending' &&
            pending.key === current.key &&
            pending.digest === current.digest &&
            saved?.file &&
            ['planId', 'title', 'body', 'steps'].every(
              (name) => canonical(saved[name]!) === canonical(value[name]!),
            )
          ) {
            await planFiles.verify(saved.file as unknown as PlanFile, string(saved.body));
            await write(context, 'plan.file.publication', { ...pending, state: 'committed' });
            return result({
              planId: current.planId!,
              version: current.version!,
              digest: current.digest!,
              filePath: planFiles.path(saved.file as unknown as PlanFile),
            });
          }
        }
        const independent =
          current !== null && value.expectedVersion === null && current.planId !== planId;
        if (!independent && (current?.version ?? null) !== value.expectedVersion)
          throw new Error('plan_version_conflict');
        const previousById =
          current && current.planId !== planId && (independent || planFiles || revision)
            ? await latestPlanDocument(context, planId, Number(current.version))
            : null;
        if (independent && previousById) throw new Error('plan_version_conflict');
        const steps = value.steps;
        if (!Array.isArray(steps)) throw new Error('plan_steps_invalid');
        if (new Set(steps.map((step) => string(object(step).id))).size !== steps.length)
          throw new Error('plan_step_id_duplicate');
        const version = Number(current?.version ?? 0) + 1;
        const plan = {
          planId,
          version,
          title: string(value.title),
          body: string(value.body),
          steps,
        };
        const hash = await digest(plan),
          key = `plan/${encodeURIComponent(plan.planId)}/${version}`;
        if (revision) {
          const target = current?.planId === planId ? current : previousById;
          const base = revision.registered?.revisionBase
            ? object(revision.registered.revisionBase)
            : target;
          if (!target || !base || independent || !isRevisionOf(plan, base))
            throw new Error('plan_identity_mismatch');
          await registerPlanRequirement(context, revision.runId, revision.policy, {
            planId: base.planId!,
            version: base.version!,
            digest: base.digest!,
          });
        }
        let file: PlanFile | undefined;
        if (planFiles) {
          if (!own?.originStoreId || own.sessionId !== context.sessionId)
            throw new Error('planning_run_mismatch');
          const priorPlan = current ? decode(await context.records.get(string(current.key))) : null;
          const previousPlan = priorPlan?.planId === plan.planId ? priorPlan : previousById;
          const previous = previousPlan?.file ? (previousPlan.file as unknown as PlanFile) : null;
          const pendingRecord = await context.records.get('plan.file.publication');
          const pending = decode(pendingRecord);
          const recovering = pending?.state === 'pending';
          const described = planFiles.describe({
            storeId: own.originStoreId,
            sessionId: context.sessionId,
            planId: plan.planId,
            version,
            body: plan.body,
            previous,
          });
          if (recovering) {
            const saved = object(pending.file) as unknown as PlanFile;
            if (
              pending.digest !== hash ||
              pending.key !== key ||
              saved.hash !== described.hash ||
              saved.size !== described.size ||
              saved.path !== described.path
            )
              throw new Error('plan_file_recovery_required');
            file = saved;
          } else {
            if (value.fileBase !== undefined) {
              const base = value.fileBase as unknown as
                | import('../../../tools/files').FileBaseline
                | null;
              await planFiles.verifyBase(previous, base);
            } else {
              if (!independent && priorPlan?.file)
                await planFiles.verify(
                  priorPlan.file as unknown as PlanFile,
                  string(priorPlan.body),
                );
              if (previous && previousPlan !== priorPlan)
                await planFiles.verify(previous, string(previousPlan?.body));
            }
            file = described;
            await writeAt(
              context,
              'plan.file.publication',
              {
                kind: 'plan_file_publication',
                state: 'pending',
                key,
                digest: hash,
                file: file as unknown as Json,
              },
              pendingRecord,
            );
          }
          await planFiles.publish(file, plan.body, recovering);
        }
        try {
          await write(
            context,
            key,
            {
              kind: 'plan_document',
              ...plan,
              digest: hash,
              ...(file ? { file: file as unknown as Json } : {}),
            },
            true,
          );
          await writeAt(
            context,
            'plan.current',
            {
              kind: 'plan_current',
              key,
              planId: plan.planId,
              version,
              digest: hash,
              writerExecutionId: own?.id ?? null,
            },
            original,
          );
          if (file)
            await write(context, 'plan.file.publication', {
              kind: 'plan_file_publication',
              state: 'committed',
              key,
              digest: hash,
              file: file as unknown as Json,
            });
          return result({
            planId: plan.planId,
            version,
            digest: hash,
            ...(file ? { filePath: planFiles!.path(file) } : {}),
          });
        } catch (error) {
          if (!file) throw error;
          const code =
            error instanceof Error && knownPreflight.has(error.message)
              ? error.message
              : 'planning_operation_failed';
          return {
            outcome: 'outcome_unknown',
            content: `plan_file_publish_unknown: Plan file publication completed, but updating its remaining Planning records did not finish. The file may already contain the requested change. Inspect the original execution and current plan before any further mutation. Do not resubmit this operation. Failure code: ${code}.`,
            details: { code: 'plan_file_publish_unknown', failureCode: code },
          };
        }
      },
    },
    'planning.review': {
      input: reviewInput,
      async execute(input, context) {
        const current = decode(await context.records.get('plan.current'));
        const requested = object(input);
        if (!current || ['planId', 'version', 'digest'].some((k) => current[k] !== requested[k]))
          throw new Error('plan_identity_mismatch');
        const planRecord = await context.records.get(string(current.key));
        const plan = decode(planRecord);
        if (!plan) throw new Error('plan_missing');
        if (planFiles) {
          if (
            !plan.file ||
            decode(await context.records.get('plan.file.publication'))?.state === 'pending'
          )
            throw new Error('plan_file_recovery_required');
          await planFiles.verify(plan.file as unknown as PlanFile, string(plan.body));
        }
        const execution = await context.getExecution(context.executionId);
        if (!execution?.originStoreId || execution.sessionId !== context.sessionId)
          throw new Error('planning_run_mismatch');
        if (execution.runId) {
          const policy = decode(
            await context.records.get(`run/${execution.runId}/planning.policy`),
          );
          if (
            policy?.kind !== 'planning_policy' ||
            policy.runId !== execution.runId ||
            !Array.isArray(policy.readOnlyDefinitions)
          )
            throw new Error('planning_run_policy_unavailable');
          const revisionBase =
            policy.revisionOnly === true
              ? decode(await context.records.get(`run/${execution.runId}/plan.required`))
                  ?.revisionBase
              : undefined;
          if (
            policy.revisionOnly === true &&
            (!revisionBase || !isRevisionOf(current, object(revisionBase)))
          )
            throw new Error('plan_identity_mismatch');
          await registerPlanRequirement(context, execution.runId, policy, revisionBase);
        }
        let request = reviewRequest(current, plan);
        let bodyReference: ArtifactRef | undefined;
        let bodyRecordKey: string | undefined;
        // This routes by actual canonical metadata size; it never limits the plan body.
        if (new TextEncoder().encode(canonical(request)).byteLength > 32768) {
          if (!context.artifacts) throw new Error('planning_review_body_unavailable');
          bodyReference = await context.artifacts.publish({
            key: 'complete-plan-review',
            mediaType: 'application/json',
            content: new TextEncoder().encode(canonical(plan)),
          });
          if (
            bodyReference.scope?.kind !== 'execution' ||
            bodyReference.scope.id !== context.executionId
          )
            throw new Error('planning_review_body_invalid');
          await verifyReviewBody(context, bodyReference, plan);
          const seal: Record<string, Json> = {
            kind: 'plan_review_body',
            contentVersion: 1,
            bodyRecordRevision: '1',
            planId: current.planId!,
            version: current.version!,
            digest: current.digest!,
            planRecordKey: planRecord!.key,
            planRecordRevision: planRecord!.revision,
            originStoreId: execution.originStoreId,
            sessionId: context.sessionId,
            runId: execution.runId,
            executionId: context.executionId,
            reference: bodyReference as unknown as Json,
            hash: await digest(plan),
          };
          bodyRecordKey = `review.body/${context.executionId}`;
          await write(context, bodyRecordKey, seal, true);
          request = attachmentRequest(current, seal);
        }
        let proof: AcceptedInformation;
        try {
          proof = await accepted(context, 'plan_review', request);
        } catch (error) {
          // This wait precedes every approval write. Preserve cancellation of the
          // exact live review without classifying interrupted approval writes as safe.
          if (
            context.signal.aborted &&
            error === context.signal.reason &&
            error instanceof AgentError &&
            ['cancel_requested', 'execution_cancel_requested', 'service_shutdown'].includes(
              error.code,
            )
          )
            return { outcome: 'cancelled', content: error.code };
          throw error;
        }
        if (
          proof.answer.kind !== 'plan_review' ||
          !['approve', 'revise', 'deny'].includes(proof.answer.decision) ||
          Object.hasOwn(proof.answer, 'mode')
        )
          return result({ status: 'not_approved' });
        const review = {
          decision: proof.answer.decision,
          ...(proof.answer.feedback !== undefined ? { feedback: proof.answer.feedback } : {}),
        };
        if (execution.runId)
          await write(context, `run/${execution.runId}/plan.last-review`, {
            kind: 'plan_last_review',
            runId: execution.runId,
            planId: current.planId!,
            version: current.version!,
            digest: current.digest!,
            request,
            proof: proof as unknown as Json,
          });
        if (proof.answer.decision === 'deny')
          return {
            ...result({ status: 'not_approved', ...review }),
            content: '用户拒绝了该计划，已停止本轮对话',
            control: { kind: 'stop_work' },
          };
        if (proof.answer.decision !== 'approve')
          return result({ status: 'not_approved', ...review });
        if (bodyReference) await verifyReviewBody(context, bodyReference, plan);
        const latest = decode(await context.records.get('plan.current'));
        if (!latest || ['planId', 'version', 'digest'].some((k) => latest[k] !== requested[k]))
          throw new Error('plan_identity_mismatch');
        if (planFiles) {
          if (decode(await context.records.get('plan.file.publication'))?.state === 'pending')
            throw new Error('plan_file_recovery_required');
          await planFiles.verify(plan.file as unknown as PlanFile, string(plan.body));
        }
        const approval = {
          kind: 'plan_approval',
          runId: execution?.runId ?? null,
          request,
          proof: proof as unknown as Json,
          ...(bodyRecordKey ? { bodyRecordKey } : {}),
        };
        if (
          bodyRecordKey &&
          canonical(
            (await sealedRequest(
              context,
              current,
              (await context.records.get(string(current.key)))!,
              approval,
            )) as Json,
          ) !== canonical(request)
        )
          throw new Error('planning_review_body_invalid');
        if (execution?.runId)
          await write(
            context,
            `run/${execution.runId}/approval/${encodeURIComponent(string(current.planId))}/${current.version}`,
            approval,
            true,
          );
        // Context contribution only; dispatch authority reads the immutable Run-specific proof.
        await write(
          context,
          `approval.current/${encodeURIComponent(string(current.planId))}/${current.version}`,
          approval,
        );
        return result({ status: 'approved', ...review });
      },
    },
    'planning.update': {
      input: schema(
        {
          runId: text,
          planId: text,
          version: { type: 'integer', minimum: 1 },
          digest: text,
          expectedProgressRevision: { type: ['string', 'null'] },
          stepId: text,
          status: { enum: ['pending', 'running', 'completed', 'failed', 'blocked', 'compensated'] },
          executionId: text,
          completePlan: { type: 'boolean' },
        },
        ['runId', 'planId', 'version', 'digest', 'expectedProgressRevision', 'stepId', 'status'],
      ),
      async execute(input, context) {
        const value = object(input),
          runId = string(value.runId),
          own = await context.getExecution(context.executionId);
        if (!own || (own.runId !== null && own.runId !== runId) || !(await context.getRun(runId)))
          throw new Error('planning_run_mismatch');
        const current = decode(await context.records.get('plan.current'));
        if (!current || ['planId', 'version', 'digest'].some((k) => value[k] !== current[k]))
          throw new Error('plan_identity_mismatch');
        const plan = decode(await context.records.get(string(current.key)))!;
        if (
          !Array.isArray(plan.steps) ||
          !plan.steps.some((step) => object(step).id === value.stepId)
        )
          throw new Error('plan_step_missing');
        const key = `progress/${encodeURIComponent(string(current.planId))}/${current.version}`;
        const old = await context.records.get(key),
          previous = decode(old);
        if ((old?.revision ?? null) !== value.expectedProgressRevision)
          throw new Error('plan_progress_conflict');
        const steps = { ...(previous?.runId === runId ? object(previous.steps) : {}) },
          stepId = string(value.stepId);
        const requirement = decode(await context.records.get(`run/${runId}/plan.required`));
        const requireStart = requirement?.requireProgressStart === true;
        const started =
          getPlanContext().matchesProgress(previous, current, runId) && previous.started === true;
        if (
          requireStart &&
          value.status === 'running' &&
          !started &&
          (!own.originStoreId ||
            (
              await getPlanContext().readPlanningState(context, {
                runId,
                originStoreId: own.originStoreId,
              })
            ).status !== 'approved')
        )
          throw new Error('plan_approval_required');
        const prior = steps[stepId] ? object(steps[stepId]) : null;
        if (
          prior?.status === 'completed' &&
          !['completed', 'compensated'].includes(String(value.status))
        )
          throw new Error('plan_terminal_rollback');
        if (
          value.status === 'compensated' &&
          (prior?.status !== 'completed' ||
            !prior.receipt ||
            object(prior.receipt).executionId === value.executionId)
        )
          throw new Error('plan_compensation_evidence_required');
        let receipt: Json = prior?.receipt ?? null;
        if (['completed', 'compensated'].includes(String(value.status))) {
          const actual = await context.getExecution(string(value.executionId)).catch((error) => {
            // This reader is scoped to the plan's Session. An inaccessible receipt
            // is not plan evidence, just like a missing one; no progress was written.
            if (error instanceof AgentError && error.code === 'permission_denied') return null;
            throw error;
          });
          if (
            actual?.status !== 'succeeded' ||
            actual.sessionId !== context.sessionId ||
            actual.originStoreId !== own.originStoreId ||
            !actual.inputDigest ||
            !actual.definitionId ||
            !actual.definitionVersion ||
            !actual.attempt ||
            actual.kind === 'model' ||
            management.has(actual.definitionId) ||
            !(await getPlanContext().matchesPlanSource(context, actual))
          )
            throw new Error('plan_execution_evidence_required');
          receipt = {
            executionId: actual.id,
            attempt: actual.attempt,
            definitionId: actual.definitionId,
            definitionVersion: actual.definitionVersion,
            inputDigest: actual.inputDigest,
            resultRevision: actual.resultRevision,
          };
          if (
            (await receiptStatus(
              context,
              actual,
              receipt as unknown as Target,
              runId,
              own.originStoreId,
              context.sessionId,
            )) !== 'passed'
          )
            throw new Error('plan_execution_scope_mismatch');
        }
        steps[stepId] = {
          ...prior,
          status: value.status!,
          receipt,
          ...(value.status === 'compensated'
            ? { originalReceipt: prior?.originalReceipt ?? prior?.receipt ?? null }
            : {}),
        };
        const checkCompletion =
          value.completePlan === true ||
          (value.completePlan === undefined &&
            (requirement?.interactivePlan === true || (own.kind === 'tool' && !!requirement)) &&
            value.status === 'completed');
        const completePlan =
          checkCompletion &&
          plan.steps.length > 0 &&
          plan.steps.every((step) => {
            const id = string(object(step).id);
            return Object.hasOwn(steps, id) && object(steps[id]).status === 'completed';
          });
        if (value.completePlan === true && !completePlan) throw new Error('plan_steps_incomplete');
        const progress = {
          kind: 'plan_progress',
          runId,
          planId: current.planId!,
          version: current.version!,
          digest: current.digest!,
          steps,
          ...(requireStart || previous?.started !== undefined
            ? { started: requireStart && (started || value.status === 'running') }
            : {}),
          completePlan,
        };
        if (completePlan) {
          const refs: Ref[] = [];
          for (const kind of ['plan'] as const) {
            const requirementId = `${kind}.required`,
              recordKey = `run/${runId}/${requirementId}`,
              record = await context.records.get(recordKey);
            if (!record?.originStoreId) throw new Error('plan_requirement_missing');
            refs.push({
              extensionId: planningExtensionId,
              definitionVersion: '1',
              requirementId,
              recordKey,
              revision: record.revision,
              originStoreId: record.originStoreId,
              runId,
              sessionId: context.sessionId,
              phase: 'both',
            });
          }
          // Candidate check only. Core independently re-reads and commits all actual obligations.
          const checks = await getPlanExtension().conditions.evaluate(refs, 'dispatch', {
            boundary: {
              sessionId: context.sessionId,
              runId,
              executionId: own.id,
              attempt: own.attempt ?? null,
              kind: 'job',
              definitionId: 'planning.complete-candidate',
              definitionVersion: '1',
            },
            async forRequirement() {
              return context;
            },
          });
          if (checks.some((check) => check.outcome !== 'satisfied'))
            throw new Error('plan_completion_evidence_required');
        }
        await write(context, `${key}/attempt/${context.executionId}`, progress, true);
        const saved = await writeAt(context, key, progress, old);
        return result({ ...progress, revision: saved.revision });
      },
    },
  } satisfies PlanFunctions;

  const planProperties = planInput.properties as Record<string, JsonSchema>;
  const modelTools: Record<
    keyof typeof functions,
    Pick<ToolDefinition, 'description' | 'inputSchema'> & { name: string }
  > = {
    'planning.write': {
      name: 'write_plan',
      description:
        'Save a plan or revise the current draft. A new run starts a new plan unless revising a saved one. Clarify ambiguous targets. Keep step IDs stable and update affected titles with the body. Request review before implementation.',
      inputSchema: schema({
        title: planProperties.title!,
        body: planProperties.body!,
        steps: planProperties.steps!,
      }),
    },
    'planning.review': {
      name: 'request_plan_review',
      description:
        'Present the current saved plan and steps for user approval, revision or rejection. Wait for approval before starting implementation.',
      inputSchema: empty,
    },
    'planning.update': {
      name: 'update_plan_progress',
      description:
        'Mark each approved step running and wait for success before executing it. Cite a successful execution_id for completed or compensated. The plan finishes when all steps are completed.',
      inputSchema: {
        ...schema(
          {
            stepId: text,
            status: {
              enum: ['pending', 'running', 'completed', 'failed', 'blocked', 'compensated'],
            },
            executionId: text,
          },
          ['stepId', 'status'],
        ),
        allOf: [
          {
            if: {
              properties: { status: { enum: ['completed', 'compensated'] } },
              required: ['status'],
            },
            // biome-ignore lint/suspicious/noThenProperty: JSON Schema conditional data.
            then: { required: ['executionId'] },
          },
        ],
      },
    },
  };
  async function currentRunWriter(
    read: Pick<ConditionReadContext, 'getExecution'>,
    current: Record<string, Json>,
    ref: Pick<Ref, 'sessionId' | 'originStoreId' | 'runId'>,
  ) {
    if (typeof current.writerExecutionId !== 'string') return null;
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
    return writer;
  }
  // Only siblings from one sealed response can share an observed progress revision.
  // The aggregate record still has a CAS. Keep this short queue local to its writers.
  type ProgressGroup = {
    tail: Promise<void>;
    head?: { plan: string; revision: string };
    steps: Set<string>;
  };
  const updates = new WeakMap<object, ProgressGroup>();
  async function withProgressGroup(
    context: ToolContext,
    apply: (group?: ProgressGroup) => Promise<ToolResult>,
  ) {
    const key = context.decisionBatch;
    if (!key) return apply();
    const group: ProgressGroup = updates.get(key) ?? { tail: Promise.resolve(), steps: new Set() };
    updates.set(key, group);
    const previous = group.tail;
    const next = Promise.withResolvers<void>();
    group.tail = next.promise;
    try {
      await previous;
      context.signal.throwIfAborted();
      return await apply(group);
    } finally {
      next.resolve();
    }
  }
  async function modelInput(
    id: keyof typeof functions,
    raw: Json,
    context: ToolContext,
    group?: ProgressGroup,
  ): Promise<Json> {
    const own = await context.getExecution(context.executionId);
    const runId = context.runId;
    if (!runId || !own?.originStoreId || own.runId !== runId || own.sessionId !== context.sessionId)
      throw new AgentError('planning_run_mismatch');
    const scope = { runId, originStoreId: own.originStoreId };
    const record = await context.records.get('plan.current');
    const plan = decode(record);
    const observed = (source: { id: string; digest: string }) =>
      own.sources?.some((item) => item.id === source.id && item.digest === source.digest);
    if (plan) {
      const { source } = await getPlanContext().planReferenceSource(context.sessionId, scope, plan);
      if (!observed(source)) throw new AgentError('plan_reference_unavailable');
    } else if (
      id !== 'planning.write' ||
      own.sources?.some((item) => item.id === `${planningExtensionId}:plan_reference:${runId}`)
    ) {
      throw new AgentError('plan_reference_unavailable');
    }

    const value = object(raw);
    if (id === 'planning.write') {
      const policy = decode(await context.records.get(`run/${runId}/planning.policy`));
      const pending = planFiles && decode(await context.records.get('plan.file.publication'));
      const lastReview = decode(await context.records.get(`run/${runId}/plan.last-review`));
      const revise =
        policy?.revisionOnly === true ||
        (plan &&
          ((lastReview?.runId === runId &&
            ['planId', 'version', 'digest'].every((key) => lastReview[key] === plan[key])) ||
            (await currentRunWriter(context, plan, { ...scope, sessionId: context.sessionId }))));
      if (revise && !plan) throw new AgentError('plan_missing');
      let planId = revise ? string(plan!.planId) : `plan-${context.executionId}`;
      let expectedVersion: Json = revise ? plan!.version! : null;
      // A retry must finish the exact pending publication, even across runs.
      if (pending?.state === 'pending') {
        const key = string(pending.key);
        const match = /^plan\/([^/]+)\/(\d+)$/.exec(key);
        if (!match) throw new AgentError('plan_file_recovery_required');
        planId = decodeURIComponent(match[1]!);
        // A pending publication can reuse an older plan ID while another plan
        // remains current. Its original pointer CAS still targets that current version.
        if (
          plan &&
          plan.key !== key &&
          (plan.planId === planId ||
            (await latestPlanDocument(context, planId, Number(plan.version))))
        )
          expectedVersion = plan.version!;
        else expectedVersion = null;
      }
      return { ...value, planId, expectedVersion, pointerRevision: record?.revision ?? null };
    }

    const identity = { planId: plan!.planId!, version: plan!.version!, digest: plan!.digest! };
    if (id === 'planning.review') return identity;
    const progress = await context.records.get(
      `progress/${encodeURIComponent(string(identity.planId))}/${identity.version}`,
    );
    if (group?.steps.has(string(value.stepId))) throw new AgentError('plan_progress_conflict');
    if (
      progress &&
      !(
        group?.head?.revision === progress.revision &&
        group.head.plan === canonical(identity) &&
        getPlanContext().matchesProgress(decode(progress), identity, runId)
      )
    ) {
      const restored = own.sources?.some(
        (source) => source.id === `${planningExtensionId}:restored_progress:${runId}`,
      )
        ? await getPlanContext().restoredProgressSource(context, scope, identity)
        : undefined;
      if (!restored || restored.revision !== progress.revision || !observed(restored.source)) {
        const matches = (execution: PublicExecution) => {
          if (
            execution.definitionId !== 'planning.update' ||
            execution.definitionVersion !== '1' ||
            execution.status !== 'succeeded' ||
            execution.runId !== runId ||
            execution.originStoreId !== own.originStoreId
          )
            return false;
          const details = object(object(execution.result).details);
          return (
            details.revision === progress.revision &&
            getPlanContext().matchesProgress(details, identity, runId)
          );
        };
        const visible = await context.readDecisionToolResults?.(matches);
        if (!visible?.some(({ execution }) => matches(execution)))
          throw new AgentError('plan_progress_reference_unavailable');
      }
    }
    return {
      ...identity,
      runId,
      expectedProgressRevision: progress?.revision ?? null,
      stepId: value.stepId!,
      status: value.status!,
      ...(typeof value.executionId === 'string'
        ? { executionId: readModelExecutionId(value.executionId) }
        : {}),
    };
  }
  for (const id of Object.keys(modelTools) as (keyof typeof functions)[]) {
    const { name, description, inputSchema } = modelTools[id];
    tools.push({
      id,
      version: '1',
      model: {
        name,
        snakeCase: true,
      },
      description,
      inputSchema,
      execute: (input, context) => {
        const apply = (group?: ProgressGroup) =>
          guarded(async (raw, owner) => {
            const selected = await modelInput(id, raw, context, group);
            const response = await functions[id].execute(selected, owner);
            if (response.outcome !== 'succeeded' || id === 'planning.review') return response;
            const data: Record<string, Json> = {
              ...object(response.details),
              plan_ref: modelReference('plan', context.executionId),
            };
            if (id === 'planning.update') {
              data.progress_ref = modelReference('progress', context.executionId);
              if (group) {
                const { planId, version, digest, stepId } = object(selected);
                group.head = {
                  plan: canonical({ planId: planId!, version: version!, digest: digest! }),
                  revision: string(data.revision),
                };
                group.steps.add(string(stepId));
              }
            }
            return { ...response, content: canonical(data), details: data };
          })(input, context);
        return id === 'planning.update' ? withProgressGroup(context, apply) : apply();
      },
    });
  }
  const actions: ActionDefinition[] = (
    ['planning.write', 'planning.review', 'planning.update'] as const
  ).map((id) => ({
    id,
    version: '1',
    description: `User ${id}`,
    inputSchema: functions[id].input,
    async prepare(input) {
      return input;
    },
    execute: guarded(functions[id].execute),
  }));
  return { isRevisionOf, currentRunWriter, tools, actions, sealedRequest };
}
