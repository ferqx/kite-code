import type {
  AcceptedInformation,
  ActionContext,
  ConditionReadContext,
  ExtensionRecord,
  Json,
  JsonSchema,
  NecessaryConditions,
  PublicExecution,
  ReadContext,
  RunInitializationContext,
  ToolResult,
} from '../../../extensions';

export const planningExtensionId = 'builtin.planning';
export const contentType = 'builtin.planning.record';
export const text: JsonSchema = { type: 'string', minLength: 1 };
export const schema = (
  properties: Record<string, JsonSchema>,
  required = Object.keys(properties),
): JsonSchema => ({ type: 'object', additionalProperties: false, properties, required });
export const empty = schema({});
export type Ref = Parameters<NecessaryConditions['evaluate']>[0][number];
export type Target = {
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
export function object(value: Json | undefined): Record<string, Json> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('planning_invalid_record');
  return value;
}
export function string(value: Json | undefined): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('planning_invalid_input');
  return value;
}
export function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k]!)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
export async function digest(value: Json) {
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
export async function digestBytes(value: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(value))))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
export function decode(record: ExtensionRecord | null): Record<string, Json> | null {
  if (!record) return null;
  if (record.contentType !== contentType || record.contentVersion !== 1)
    throw new Error('planning_record_version_unavailable');
  return object(record.value);
}
export async function write(context: ActionContext, key: string, value: Json, immutable = false) {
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
export async function writeAt(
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
export const knownPreflight = new Set([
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
export function guarded(execute: (input: Json, context: ActionContext) => Promise<ToolResult>) {
  return async (input: Json, context: ActionContext): Promise<ToolResult> => {
    try {
      return await execute(input, context);
    } catch (error) {
      if (!(error instanceof Error) || !knownPreflight.has(error.message)) throw error;
      return { outcome: 'failed', content: error.message };
    }
  };
}

export function result(value: Json) {
  return { outcome: 'succeeded' as const, content: canonical(value), details: value };
}
export async function accepted(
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
export async function proofValid(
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
export async function receiptStatus(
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

export type ProgressScope = { runId: string; originStoreId: string };
