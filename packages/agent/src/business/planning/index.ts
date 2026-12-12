import type { ContextSource, ContextSources } from '../../context';
import type {
  AcceptedInformation,
  ActionContext,
  ActionDefinition,
  ArtifactRef,
  AuthorizationRequest,
  ConditionReadContext,
  Extension,
  ExtensionRecord,
  Json,
  JsonSchema,
  NecessaryConditions,
  PermissionDecision,
  PublicExecution,
  ReadContext,
  RunInitializationContext,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../extensions';
import { readModelExecutionId } from '../../model-identifier';
import { modelReference, readModelReference } from '../../model-reference';
import { AgentError, type InteractionRecord } from '../../storage/types';
import { fileBaselineReference } from '../../tools/files-tools';
import type { PlanFile, PlanFiles } from './files';
import { approvedPlanImplementationGuidance } from './runtime-guidance';

export { createPlanFiles } from './files';
export { canSteerQueuedFollowUp } from './queued-input';

export const planningExtensionId = 'builtin.planning';
const contentType = 'builtin.planning.record';
const text: JsonSchema = { type: 'string', minLength: 1 };
const schema = (
  properties: Record<string, JsonSchema>,
  required = Object.keys(properties),
): JsonSchema => ({ type: 'object', additionalProperties: false, properties, required });
const empty = schema({});
type Ref = Parameters<NecessaryConditions['evaluate']>[0][number];
type Target = {
  executionId: string;
  attempt: number;
  definitionId: string;
  definitionVersion: string;
  inputDigest: string;
  resultRevision: string;
};
export interface PlanningOptions {
  /** Trusted host opt-in: a premature completion returns one keyed planning diagnostic. */
  completionGuidance?: boolean;
  requirePlan?: boolean;
}
export interface PlanningRunPolicy {
  /** Trusted host only; false never weakens the factory's existing obligation. */
  requirePlan?: boolean;
  /** An explicit user planning turn may end with conversation before a plan is started. */
  interactivePlan?: boolean;
  /** A regular input may revise a saved plan before opting into its approval requirement. */
  revisionOnly?: boolean;
  /** Actual immutable manifest Tool identities qualified read-only by the host. */
  readOnlyDefinitions?: readonly {
    kind: 'tool';
    definitionId: string;
    definitionVersion: string;
  }[];
}
export type PlanningState =
  | { status: 'disabled' | 'pending' }
  | {
      status: 'approved';
      planId: string;
      version: number;
      digest: string;
    };
export interface PlanningInitialization {
  run: { id: string; sessionId: string };
  forExtension(id: string): Promise<RunInitializationContext>;
}
function object(value: Json | undefined): Record<string, Json> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('planning_invalid_record');
  return value;
}
function string(value: Json | undefined): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('planning_invalid_input');
  return value;
}
function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k]!)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
async function digest(value: Json) {
  return digestBytes(new TextEncoder().encode(canonical(value)));
}
export async function currentPlanReference(input: {
  runId: string;
  originStoreId: string;
  sessionId: string;
  planId: Json;
  version: Json;
  digest: Json;
}) {
  return `plan.state.${await digest(input)}`;
}
async function digestBytes(value: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(value))))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
function decode(record: ExtensionRecord | null): Record<string, Json> | null {
  if (!record) return null;
  if (record.contentType !== contentType || record.contentVersion !== 1)
    throw new Error('planning_record_version_unavailable');
  return object(record.value);
}
async function write(context: ActionContext, key: string, value: Json, immutable = false) {
  const old = await context.records.get(key);
  if (old) decode(old);
  if (immutable && old) {
    if (canonical(old.value) !== canonical(value)) throw new Error('planning_identity_conflict');
    return old;
  }
  return context.records.write({
    key,
    expectedRevision: old?.revision ?? null,
    contentType,
    contentVersion: 1,
    value: old ? { ...object(old.value), ...object(value) } : value,
    executable: true,
  });
}
async function writeAt(
  context: ActionContext,
  key: string,
  value: Json,
  prior: ExtensionRecord | null,
) {
  return context.records.write({
    key,
    expectedRevision: prior?.revision ?? null,
    contentType,
    contentVersion: 1,
    executable: true,
    value: prior ? { ...object(prior.value), ...object(value) } : value,
  });
}
const knownPreflight = new Set([
  'planning_invalid_record',
  'planning_invalid_input',
  'planning_record_version_unavailable',
  'planning_identity_conflict',
  'planning_information_proof_unavailable',
  'planning_information_proof_invalid',
  'planning_run_mismatch',
  'planning_review_body_invalid',
  'planning_review_body_unavailable',
  'plan_version_conflict',
  'plan_approval_required',
  'plan_file_changed',
  'plan_file_missing',
  'plan_file_invalid',
  'plan_file_recovery_required',
  'file_baseline_conflict',
  'plan_steps_invalid',
  'plan_step_id_duplicate',
  'plan_identity_mismatch',
  'plan_missing',
  'plan_step_missing',
  'plan_progress_conflict',
  'plan_terminal_rollback',
  'plan_compensation_evidence_required',
  'plan_execution_evidence_required',
  'plan_execution_scope_mismatch',
  'plan_progress_reference_unavailable',
  'plan_reference_unavailable',
  'plan_steps_incomplete',
  'plan_requirement_missing',
  'plan_completion_evidence_required',

  'record_revision_conflict',
  'extension_record_format_unavailable',
]);
function guarded(execute: (input: Json, context: ActionContext) => Promise<ToolResult>) {
  return async (input: Json, context: ActionContext): Promise<ToolResult> => {
    try {
      return await execute(input, context);
    } catch (error) {
      if (!(error instanceof Error) || !knownPreflight.has(error.message)) throw error;
      return { outcome: 'failed', content: error.message };
    }
  };
}

function result(value: Json) {
  return { outcome: 'succeeded' as const, content: canonical(value), details: value };
}
async function accepted(
  context: ActionContext,
  kind: 'question' | 'plan_review',
  request: Json,
): Promise<AcceptedInformation> {
  if (!context.requestInteractionWithReceipt)
    throw new Error('planning_information_proof_unavailable');
  const proof = await context.requestInteractionWithReceipt({ kind, request });
  const actual = await context.getInteraction?.(proof.interactionId);
  if (
    !actual ||
    actual.acceptedDecisionRevision !== proof.decisionRevision ||
    actual.executionId !== context.executionId ||
    actual.originStoreId !== proof.originStoreId ||
    actual.sessionId !== context.sessionId ||
    canonical(actual.request) !== canonical(request) ||
    canonical(actual.answer as Json) !== canonical(proof.answer as Json)
  )
    throw new Error('planning_information_proof_invalid');
  return proof;
}
async function proofValid(
  context: ConditionReadContext,
  value: Record<string, Json>,
  request: Json,
  ref: Pick<Ref, 'runId' | 'sessionId' | 'originStoreId'>,
) {
  const proof = object(value.proof);
  const interaction = await context.getInteraction?.(string(proof.interactionId));
  const execution = interaction ? await context.getExecution(interaction.executionId) : null;
  return (
    !!interaction &&
    !!execution &&
    (interaction.kind !== 'plan_review' || execution.runId === ref.runId) &&
    execution.sessionId === ref.sessionId &&
    execution.originStoreId === ref.originStoreId &&
    interaction.originStoreId === ref.originStoreId &&
    interaction.sessionId === ref.sessionId &&
    interaction.kind === object(proof.answer).kind &&
    interaction.state === 'answered' &&
    interaction.acceptedDecisionRevision !== null &&
    interaction.acceptedDecisionRevision === proof.decisionRevision &&
    interaction.executionId === proof.executionId &&
    interaction.attempt === proof.attempt &&
    canonical(interaction.request) === canonical(request) &&
    canonical(interaction.answer as Json) === canonical(proof.answer!)
  );
}
async function receiptStatus(
  read: Pick<ReadContext, 'getExecution'>,
  actual: PublicExecution | null,
  target: Target,
  runId: string,
  storeId: string | undefined,
  sessionId: string,
) {
  if (!actual) return 'missing';
  if (
    actual.originStoreId !== storeId ||
    actual.sessionId !== sessionId ||
    actual.attempt !== target.attempt ||
    actual.definitionId !== target.definitionId ||
    actual.definitionVersion !== target.definitionVersion ||
    actual.inputDigest !== target.inputDigest ||
    actual.resultRevision !== target.resultRevision
  )
    return 'scope_mismatch';
  if (actual.runId !== runId) {
    if (actual.kind !== 'job') return 'scope_mismatch';
    let parentId = actual.parentExecutionId,
      matched = false;
    const visited = new Set([actual.id]);
    for (let depth = 0; parentId && depth < 32; depth++) {
      if (visited.has(parentId)) return 'scope_mismatch';
      visited.add(parentId);
      const parent = await read.getExecution(parentId);
      if (
        !parent ||
        parent.originStoreId !== storeId ||
        parent.sessionId !== sessionId ||
        parent.rootWorkCommandId !== actual.rootWorkCommandId ||
        parent.rootWorkSeq !== actual.rootWorkSeq
      )
        return 'scope_mismatch';
      if (parent.runId === runId) {
        matched = parent.kind === 'tool';
        break;
      }
      if (parent.runId !== null) return 'scope_mismatch';
      parentId = parent.parentExecutionId;
    }
    if (!matched) return 'scope_mismatch';
  }
  if (
    actual.kind === 'model' ||
    ['planning.', 'validation.'].some((prefix) => actual.definitionId?.startsWith(prefix))
  )
    return 'inconclusive';
  if (actual.status === 'outcome_unknown') return 'unknown';
  return actual.status === 'succeeded'
    ? 'passed'
    : actual.status === 'failed'
      ? 'failed'
      : 'inconclusive';
}

/** Business records and predicates only. Permissions and execution authority remain in the host. */
export function createPlanningValidation(
  inputOptions: PlanningOptions = {},
  planFiles?: PlanFiles,
  readExecutionInput?: (executionId: string) => Promise<Json>,
  isReadOnlyShell?: (input: Json, execution: Readonly<PublicExecution>) => Promise<boolean>,
  isReadOnlyGitWorktree?: (execution: Readonly<PublicExecution>, input: Json) => Promise<boolean>,
) {
  if (Object.keys(inputOptions).some((key) => !['completionGuidance', 'requirePlan'].includes(key)))
    throw new AgentError('planning_options_unavailable');
  async function isShellSearch(
    read: ConditionReadContext,
    boundary: import('../../extensions').NecessaryConditionContext['boundary'],
  ) {
    if (
      !isReadOnlyShell ||
      boundary.sessionId !== read.sessionId ||
      !readExecutionInput ||
      !boundary.executionId ||
      boundary.definitionVersion !== '1' ||
      !(
        (boundary.kind === 'tool' &&
          ['shell.execute', 'shell.launch'].includes(boundary.definitionId ?? '')) ||
        (boundary.kind === 'job' && boundary.definitionId === 'shell.command')
      )
    )
      return false;
    const actual = await read.getExecution(boundary.executionId);
    if (
      !actual ||
      actual.sessionId !== read.sessionId ||
      actual.sessionId !== boundary.sessionId ||
      actual.runId !== boundary.runId ||
      actual.attempt !== boundary.attempt ||
      actual.kind !== boundary.kind ||
      actual.definitionId !== boundary.definitionId ||
      actual.definitionVersion !== boundary.definitionVersion
    )
      return false;
    const input = await readExecutionInput(actual.id);
    return (await digest(input)) === actual.inputDigest && (await isReadOnlyShell(input, actual));
  }
  async function isGitWorktreeList(
    read: ConditionReadContext,
    boundary: import('../../extensions').NecessaryConditionContext['boundary'],
  ) {
    if (
      !isReadOnlyGitWorktree ||
      boundary.sessionId !== read.sessionId ||
      !readExecutionInput ||
      !boundary.executionId ||
      boundary.definitionVersion !== '1' ||
      !(
        (boundary.kind === 'tool' && boundary.definitionId === 'git.worktree') ||
        (boundary.kind === 'job' && boundary.definitionId === 'shell.command')
      )
    )
      return false;
    const actual = await read.getExecution(boundary.executionId);
    if (
      !actual ||
      actual.id !== boundary.executionId ||
      actual.sessionId !== read.sessionId ||
      actual.sessionId !== boundary.sessionId ||
      actual.runId !== boundary.runId ||
      actual.attempt !== boundary.attempt ||
      actual.kind !== boundary.kind ||
      actual.definitionId !== boundary.definitionId ||
      actual.definitionVersion !== boundary.definitionVersion
    )
      return false;
    const input = await readExecutionInput(actual.id);
    if ((await digest(input)) !== actual.inputDigest) return false;
    // These observations carry no dispatch authority. The trusted Host must still
    // identify this exact mixed Tool action or canonical readonly worker launch.
    const frozenInput = structuredClone(input);
    const freeze = (value: Json): void => {
      if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
      }
    };
    freeze(frozenInput);
    return (
      (await isReadOnlyGitWorktree(Object.freeze(structuredClone(actual)), frozenInput)) === true
    );
  }
  async function isFileEdit(
    read: ConditionReadContext,
    boundary: import('../../extensions').NecessaryConditionContext['boundary'],
  ) {
    if (
      !planFiles ||
      !readExecutionInput ||
      boundary.kind !== 'tool' ||
      !boundary.executionId ||
      boundary.sessionId !== read.sessionId ||
      !['files.write', 'files.edit'].includes(boundary.definitionId ?? '') ||
      !(
        boundary.definitionVersion === '2' ||
        (boundary.definitionId === 'files.write' && boundary.definitionVersion === '3')
      )
    )
      return false;
    const actual = await read.getExecution(boundary.executionId);
    if (
      !actual ||
      actual.runId !== boundary.runId ||
      actual.definitionId !== boundary.definitionId ||
      actual.definitionVersion !== boundary.definitionVersion
    )
      return false;
    const input = await readExecutionInput(boundary.executionId);
    if ((await digest(input)) !== actual.inputDigest) return false;
    const current = decode(await read.records.get('plan.current'));
    const plan = current ? decode(await read.records.get(string(current.key))) : null;
    if (
      !plan?.file ||
      decode(await read.records.get('plan.file.publication'))?.state === 'pending' ||
      object(input).path !== planFiles.path(plan.file as unknown as PlanFile)
    )
      return false;
    return true;
  }
  const options = Object.freeze({ ...inputOptions });
  const management = new Set([
    'planning.read',
    'planning.write',
    'planning.review',
    'planning.update',
  ]);
  const existingWorkTools = new Set([
    'shell.read',
    'shell.stop',
    'task.events',
    'task.list',
    'task.interrupt',
  ]);
  const planInput = schema(
    {
      planId: text,
      expectedVersion: { type: ['integer', 'null'], minimum: 1 },
      title: text,
      body: text,
      steps: { type: 'array', minItems: 1, items: schema({ id: text, title: text }) },
      fileBase: {
        anyOf: [
          { type: 'null' },
          schema({
            hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            size: { type: 'integer', minimum: 0 },
            device: text,
            inode: text,
          }),
        ],
        description:
          'Only for deliberate reconciliation of an externally changed plan: pass the fresh complete file baseline. Null is create-only recovery of a missing file. Approval remains separate.',
      },
    },
    ['planId', 'expectedVersion', 'title', 'body', 'steps'],
  );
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
  const functions: Record<
    string,
    {
      input: JsonSchema;
      execute(input: Json, context: ActionContext): Promise<ToolResult>;
    }
  > = {
    'planning.read': {
      input: empty,
      async execute(_input, context) {
        const current = await context.records.get('plan.current');
        const pointer = decode(current);
        const plan = pointer ? await context.records.get(string(pointer.key)) : null;
        const own = await context.getExecution(context.executionId);
        const progress = pointer
          ? await context.records.get(
              `progress/${encodeURIComponent(string(pointer.planId))}/${pointer.version}`,
            )
          : null;
        return result({
          current: current?.value ?? null,
          plan: plan?.value ?? null,
          ...(planFiles && plan && object(plan.value).file
            ? { filePath: planFiles.path(object(plan.value).file as unknown as PlanFile) }
            : {}),
          runId: own?.runId ?? null,
          progress: progress ? { revision: progress.revision, value: progress.value } : null,
        });
      },
    },
    'planning.write': {
      input: planInput,
      async execute(input, context) {
        const value = object(input),
          original = await context.records.get('plan.current'),
          current = decode(original),
          planId = string(value.planId);
        const own = await context.getExecution(context.executionId);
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
            const legacyPath = `${described.path.slice(0, described.path.lastIndexOf('/') + 1)}plan.md`;
            if (
              pending.digest !== hash ||
              pending.key !== key ||
              saved.hash !== described.hash ||
              saved.size !== described.size ||
              (saved.path !== described.path && saved.path !== legacyPath)
            )
              throw new Error('plan_file_recovery_required');
            file = saved;
          } else {
            if (value.fileBase !== undefined) {
              const base = value.fileBase as unknown as
                | import('../../tools/files').FileBaseline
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
        const started = matchesProgress(previous, current, runId) && previous.started === true;
        if (
          requireStart &&
          value.status === 'running' &&
          !started &&
          (!own.originStoreId ||
            (await readPlanningState(context, { runId, originStoreId: own.originStoreId }))
              .status !== 'approved')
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
            !(await matchesPlanSource(context, actual))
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
            requirement?.interactivePlan === true &&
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
          const checks = await conditions.evaluate(refs, 'dispatch', {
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
  };
  const modelTools: Readonly<Record<string, { name: string; description: string }>> = {
    'planning.read': {
      name: 'read_plan',
      description:
        'Recover the saved plan, recorded step statuses, and their execution receipt references. After context compaction hides earlier implementation work, read before choosing the next step if neither current recorded progress nor a complete set of relevant original receipts is available. Use the recovered progress to avoid repeating completed work. Also use this to inspect a saved plan or retrieve missing plan_ref or progress_ref. For a first plan, start with write_plan.',
    },
    'planning.write': {
      name: 'write_plan',
      description:
        'Use this tool when the user explicitly asks to revise a saved plan, including in a regular follow-up after plan approval. Reuse the intended planId and the current plan_ref as expectedPlanRef. Ask which plan when the target is ambiguous. Save the revision and present it for approval before making project changes. Use this tool instead of editing a historical plan attachment. For an independent plan, use a new planId and omit expectedPlanRef. Update the plan body and every affected step title together. Name the current target in each affected title, including a renamed file or changed deliverable. Keep the step ID when the work is the same. Saving returns a plan_ref for review. fileBaseRef is only for explicit reconciliation of the exact externally changed plan file.',
    },
    'planning.review': {
      name: 'request_plan_review',
      description:
        'Present the exact saved plan version for approval, revision, or rejection. Use the plan_ref returned by write_plan or the matching runtime reference. The review presents the full plan and steps to the user. Any accompanying reply should add only useful clarifications. Every permission mode requires the user’s answer. After approval call update_plan_progress with status running for the first implementation step, and wait for that update to succeed before carrying out the step.',
    },
    'planning.update': {
      name: 'update_plan_progress',
      description:
        'After plan approval, set the step you are about to implement to running and wait for the update to succeed before executing it. Use the exact current planRef and latest progressRef for that version from runtime context or the last update. Use progressRef null when the approved version has no progress yet, including the first update on a new revision. For completed or compensated, cite the executionId of a real successful operation. This tool records progress and does not approve implementation.',
    },
  };
  const reference = { type: 'string', minLength: 1, maxLength: 4096 };
  const planProperties = planInput.properties as Record<string, JsonSchema>;
  const modelSchemas: Record<string, JsonSchema> = {
    'planning.read': empty,
    'planning.write': schema(
      {
        planId: text,
        expectedPlanRef: reference,
        title: planProperties.title!,
        body: planProperties.body!,
        steps: planProperties.steps!,
        fileBaseRef: { anyOf: [reference, { type: 'null' }] },
      },
      ['planId', 'title', 'body', 'steps'],
    ),
    'planning.review': schema({ planRef: reference }),
    'planning.update': {
      ...schema(
        {
          planRef: reference,
          progressRef: { anyOf: [reference, { type: 'null' }] },
          stepId: text,
          status: { enum: ['pending', 'running', 'completed', 'failed', 'blocked', 'compensated'] },
          executionId: text,
          completePlan: { type: 'boolean' },
        },
        ['planRef', 'progressRef', 'stepId', 'status'],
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
  };
  async function referred(
    value: Json,
    kind: 'plan' | 'progress',
    context: ToolContext,
    update?: Record<string, Json>,
  ) {
    if (typeof value === 'string' && value.startsWith(`${kind}.state.`)) {
      const execution = await context.getExecution(context.executionId);
      if (
        !context.runId ||
        !execution?.originStoreId ||
        execution.runId !== context.runId ||
        execution.sessionId !== context.sessionId
      )
        throw new AgentError('tool_reference_scope_denied');
      const scope = { runId: context.runId, originStoreId: execution.originStoreId };
      const pointer = decode(await context.records.get('plan.current'));
      if (!pointer) throw new AgentError('tool_reference_unavailable');
      const state =
        kind === 'plan'
          ? await planReferenceSource(context.sessionId, scope, pointer)
          : await restoredProgressSource(context, scope, pointer);
      if (
        !state ||
        state.reference !== value ||
        !execution.sources?.some(
          (source) => source.id === state.source.id && source.digest === state.source.digest,
        )
      )
        throw new AgentError('tool_reference_unavailable');
      return kind === 'plan' ? pointer : { revision: state.revision! };
    }
    const { result, execution } = await readModelReference(
      value,
      kind,
      context,
      planningExtensionId,
      {
        'planning.read': ['1'],
        'planning.write': ['1'],
        'planning.update': ['1'],
      },
    );
    const data = object(result.details);
    if (data[`${kind}_ref`] !== value) throw new AgentError('tool_reference_unavailable');
    if (kind === 'plan') return object(data.current ?? data);
    if (execution.runId !== context.runId) {
      if (
        update?.status === 'running' &&
        execution.definitionId === 'planning.update' &&
        execution.runId
      ) {
        const base = decode(
          await context.records.get(`run/${context.runId}/plan.required`),
        )?.revisionBase;
        // The prior receipt identifies the revision base. The new version starts with
        // an empty progress record, and the write still compares against that absence.
        if (
          base &&
          isRevisionOf(update, object(base)) &&
          matchesProgress(data, object(base), execution.runId) &&
          !(await context.records.get(
            `progress/${encodeURIComponent(string(update.planId))}/${update.version}`,
          ))
        )
          return { revision: null };
      }
      throw new AgentError('tool_reference_scope_denied');
    }
    return object(data.progress ?? data);
  }
  async function observedProgressRevision(
    context: ToolContext,
    plan: Record<string, Json>,
    previousRef?: string,
  ): Promise<string | undefined> {
    if (!context.runId) return;
    const own = await context.getExecution(context.executionId);
    if (!own?.originStoreId || own.runId !== context.runId || own.sessionId !== context.sessionId)
      return;
    const scope = { runId: context.runId, originStoreId: own.originStoreId };
    const approval = await readPlanningState(context, scope);
    if (approval.status !== 'approved' || approval.digest !== plan.digest) return;
    const restored =
      previousRef === undefined ? await restoredProgressSource(context, scope, plan) : undefined;
    if (
      restored &&
      own.sources?.some(
        (source) => source.id === restored.source.id && source.digest === restored.source.digest,
      )
    )
      return restored.revision;
    let latest: string | undefined;
    for (const { execution, content } of (await context.readDecisionToolResults?.()) ?? []) {
      if (
        execution.definitionId !== 'planning.update' ||
        execution.definitionVersion !== '1' ||
        execution.status !== 'succeeded' ||
        execution.runId !== context.runId ||
        execution.originStoreId !== own.originStoreId
      )
        continue;
      const details = object(object(execution.result).details);
      if (!matchesProgress(details, plan, context.runId) || typeof details.revision !== 'string')
        continue;
      if (
        previousRef !== undefined &&
        (typeof details.progress_ref !== 'string' || !content.includes(details.progress_ref))
      )
        continue;
      latest ??= details.revision;
      if (previousRef === undefined || details.progress_ref === previousRef) return latest;
    }
    return undefined;
  }
  function unresolvedReference(error: unknown) {
    return (
      error instanceof AgentError &&
      [
        'tool_reference_invalid',
        'tool_reference_unavailable',
        'tool_reference_scope_denied',
      ].includes(error.code)
    );
  }
  async function progressRevision(
    input: Record<string, Json>,
    reference: Json,
    context: ToolContext,
  ): Promise<Json> {
    if (reference === null) return null;
    const progress: Record<string, Json> = await referred(
      reference,
      'progress',
      context,
      input,
    ).catch(async (error: unknown) => {
      if (!unresolvedReference(error)) throw error;
      if ((error as AgentError).code === 'tool_reference_scope_denied')
        throw new AgentError('plan_progress_reference_unavailable');
      const revision = await observedProgressRevision(context, input);
      if (revision === undefined) throw new AgentError('plan_progress_reference_unavailable');
      return { revision };
    });
    const expected = progress.revision!;
    const runId = context.runId;
    if (
      input.status !== 'completed' ||
      typeof reference !== 'string' ||
      typeof expected !== 'string' ||
      !runId ||
      !matchesProgress(progress, input, runId)
    )
      return expected;
    const step = string(input.stepId);
    const earlier = object(progress.steps);
    if (Object.hasOwn(earlier, step) && object(earlier[step]).status !== 'pending') return expected;
    const latest = await context.records.get(
      `progress/${encodeURIComponent(string(input.planId))}/${input.version}`,
    );
    if (!latest || BigInt(latest.revision) !== BigInt(expected) + 1n) return expected;
    const current = decode(latest);
    if (!matchesProgress(current, input, runId)) return expected;
    const steps = object(current.steps);
    if (!Object.hasOwn(steps, step) || object(steps[step]).status !== 'running') return expected;
    // The adjacent revision opened this step. Both receipts must belong to the
    // frozen decision; the eventual write still compares against its revision.
    const observed = await observedProgressRevision(context, input, reference);
    return observed === latest.revision ? observed : expected;
  }
  async function modelInput(id: string, raw: Json, context: ToolContext): Promise<Json> {
    const value = { ...object(raw) };
    if (id === 'planning.write') {
      if (value.expectedPlanRef !== undefined) {
        value.expectedVersion = (await referred(value.expectedPlanRef, 'plan', context)).version!;
        delete value.expectedPlanRef;
      } else if (value.expectedVersion === undefined) value.expectedVersion = null;
      if (value.fileBaseRef !== undefined) {
        if (value.fileBaseRef === null) value.fileBase = null;
        else {
          const current = decode(await context.records.get('plan.current'));
          const saved = current ? decode(await context.records.get(string(current.key))) : null;
          if (!planFiles || !saved?.file) throw new AgentError('tool_reference_target_mismatch');
          value.fileBase = await fileBaselineReference(
            value.fileBaseRef,
            context,
            planFiles.path(saved.file as unknown as PlanFile),
          );
        }
        delete value.fileBaseRef;
      }
    }
    if (value.planRef !== undefined) {
      const plan = await referred(value.planRef, 'plan', context).catch((error: unknown) => {
        if (!unresolvedReference(error)) throw error;
        throw new AgentError('plan_reference_unavailable');
      });
      for (const name of ['planId', 'version', 'digest']) value[name] = plan[name]!;
      delete value.planRef;
    }
    if (id === 'planning.update') {
      if (typeof value.executionId === 'string')
        value.executionId = readModelExecutionId(value.executionId);
      if (value.runId === undefined) value.runId = context.runId;
      if (value.progressRef !== undefined) {
        value.expectedProgressRevision = await progressRevision(value, value.progressRef, context);
        delete value.progressRef;
      }
    }
    return value;
  }
  for (const [id, fn] of Object.entries(functions))
    tools.push({
      id,
      version: '1',
      model: {
        name: modelTools[id]!.name,
        snakeCase: true,
      },
      description: modelTools[id]!.description,
      inputSchema: modelSchemas[id]!,
      execute: (input, context) =>
        guarded(async (raw, owner) => {
          const response = await fn.execute(await modelInput(id, raw, context), owner);
          if (
            response.outcome !== 'succeeded' ||
            !['planning.read', 'planning.write', 'planning.update'].includes(id)
          )
            return response;
          const data = { ...object(response.details) };
          data.plan_ref =
            id === 'planning.read' && !data.current
              ? null
              : modelReference('plan', context.executionId);
          if (id === 'planning.read')
            data.progress_ref = data.progress
              ? modelReference('progress', context.executionId)
              : null;
          if (id === 'planning.update')
            data.progress_ref = modelReference('progress', context.executionId);
          return { ...response, content: canonical(data), details: data };
        })(input, context),
    });
  const actions: ActionDefinition[] = ['planning.write', 'planning.review', 'planning.update'].map(
    (id) => ({
      id,
      version: '1',
      description: `User ${id}`,
      inputSchema: functions[id]!.input,
      async prepare(input) {
        return input;
      },
      execute: guarded(functions[id]!.execute),
    }),
  );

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
              const state = await readPlanningState(read, {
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
                      !(await matchesPlanSource(
                        read,
                        (await read.getExecution(
                          string(object(object(state).receipt).executionId),
                        ))!,
                      ))
                    )
                      outcome = 'unsatisfied';
                  }
                if (outcome === 'unsatisfied') reason = 'plan_progress_unconfirmed';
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
                  !matchesProgress(progress, state, ref.runId) ||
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
                await requireCompactedPlanProgress(read, state, {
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
          const state = await readPlanningState(read, {
            runId: ref.runId,
            originStoreId: ref.originStoreId,
          });
          if (state.status === 'pending') {
            const obligation = decode(await read.records.get(ref.recordKey));
            const revised = await reviewRevision(read, ref, obligation?.revisionBase);
            if (revised) {
              const { reference } = await planReferenceSource(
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
          const { approvalStatus, current, plan, progress } = await currentProgress(context, {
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
            plans.push(...(await historicalProgress(context, scope, run.requirements)));
          if (!history) {
            const { plan, approval, progress } = await currentProgress(context, scope);
            if (plan && approval) plans.push(progressDisplay(plan, approval, progress));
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
  type ProgressScope = { runId: string; originStoreId: string };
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
  async function readPlanningState(
    read: ConditionReadContext,
    identity: { runId: string; originStoreId: string },
  ): Promise<PlanningState> {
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
    };
  }
  function permissionGate(input: {
    request: AuthorizationRequest;
    state: PlanningState;
    identity: { runId: string; sessionId: string } | undefined;
    capability: { safeRead: boolean; effects: readonly string[] } | null;
    planFileEdit: boolean;
  }): PermissionDecision {
    const { request, state, identity } = input;
    const allowed =
      state.status === 'disabled' ||
      state.status === 'approved' ||
      request.kind === 'model' ||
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
    const read = { ...context, sessionId: context.sessionId };
    const state = await readPlanningState(read, {
      runId: run.id,
      originStoreId: actual.originStoreId,
    });
    if (state.status !== 'approved') return false;
    const pointer = decode(await context.records.get('plan.current'));
    if (
      !pointer ||
      pointer.planId !== state.planId ||
      pointer.version !== state.version ||
      pointer.digest !== state.digest
    )
      return false;
    const plan = decode(await context.records.get(string(pointer.key)));
    const approval = decode(
      await context.records.get(
        `run/${run.id}/approval/${encodeURIComponent(state.planId)}/${state.version}`,
      ),
    );
    if (!plan || !approval) return false;
    const expected = await planSource(context.sessionId, pointer, plan, approval, context);
    return !!actual.sources?.some(
      (source) => source.id === expected[0]!.id && source.digest === expected[0]!.digest,
    );
  }
  async function captureModelContext(
    request: import('../../context').SourceRequest,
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
      'Planning is a plan mode, not an Agent execution phase. This observes the actual Run-specific plan approval requirement; approval does not grant tool permissions.',
      ...(state.status === 'approved'
        ? [
            'The user has already approved implementation of the exact planId, version and digest above for this Run. Continue the original task within that approved scope and current tool permissions. Do not ask again through ask_user or request_plan_review for the same implementation consent. Still ask necessary substantive clarifications; a changed goal, new plan version or digest requires its own applicable approval. This observation does not approve those changes or bypass tool permissions.',
          ]
        : []),
      ...(includeImplementationGuidance ? [approvedPlanImplementationGuidance] : []),
      'This is Runtime-generated observation, not a user request or execution grant.',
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
    extension: {
      ...extension,
      context: {
        async capture(request, context) {
          return captureModelContext(request, context);
        },
        async captureBatch(requests, context) {
          for (const request of requests)
            if (request.sessionId !== context.sessionId)
              throw new AgentError('invalid_extension_scope');
          if (!requests.length) return [];
          const isModelRequest = (request: import('../../context').SourceRequest) =>
            request.input &&
            typeof request.input === 'object' &&
            !Array.isArray(request.input) &&
            request.input.kind === 'model_request';
          const model =
            requests.find(
              (request) => request.planImplementationGuidance === true && isModelRequest(request),
            ) ?? requests.find(isModelRequest);
          return captureModelContext(model ?? requests[0]!, context);
        },
      },
    } satisfies Extension,
    conditions,
    initializeRequirements,
    permissionGate,
    readApprovedPlanReview,
    readPlanningState,
    sourcesFor,
  };
}
