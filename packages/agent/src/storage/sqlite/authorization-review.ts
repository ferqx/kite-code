import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import { selectedApprovalOption } from '../../permission-grants';
import {
  AgentError,
  type ExecutionAuthorizationObservation,
  type ExecutionStatus,
  type Json,
} from '../types';
import { authorizationCheckFact } from './authorization-check';
import { authorizationPolicyObservation } from './authorization-policy-evidence';
import { savedApprovalDenial } from './interaction-operations';
import { verifyModelBody } from './model-body';
import type { SqliteOperations } from './operations';

const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const object = (value: Json): Record<string, Json> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AgentError('authorization_check_unverifiable');
  return value;
};
type Row = Record<string, string | number | bigint | null>;
export function decisionContext(
  db: SqliteOperations,
  target: Record<string, string | number | bigint | null>,
): Json {
  const source = object(JSON.parse(String(target.decision_source_json)));
  if (typeof source.modelExecutionId !== 'string') return null;
  const model = db.row('SELECT * FROM execution WHERE id=?', source.modelExecutionId);
  if (
    model?.kind !== 'model' ||
    model.state !== 'succeeded' ||
    model.session_id !== target.session_id ||
    model.origin_store_id !== target.origin_store_id ||
    model.root_work_command_id !== target.root_work_command_id ||
    model.root_work_seq !== target.root_work_seq
  )
    throw new AgentError('authorization_review_context_unverifiable');
  const intent = object(JSON.parse(String(model.intent_json)));
  verifyModelBody(db, intent, model);
  if (!Array.isArray(intent.messages) && !intent.body)
    throw new AgentError('authorization_review_context_unverifiable');
  return intent.body
    ? { modelExecutionId: source.modelExecutionId, modelInput: intent }
    : { modelExecutionId: source.modelExecutionId, messages: intent.messages! };
}
/** Display facts from new checks and frozen human decisions; never reinterpret output. */
export function executionAuthorizationObservation(
  db: SqliteOperations,
  target: Row,
): ExecutionAuthorizationObservation | undefined {
  if (!['tool', 'job'].includes(String(target.kind))) return;
  const observed: ExecutionAuthorizationObservation = { dispatched: Boolean(target.dispatched) };
  const policy = authorizationPolicyObservation(db, target);
  if (policy) observed.policy = policy;
  if (target.kind === 'tool' || target.adapter_id === 'computer.action') {
    const action = db.row(
      'SELECT state,reason FROM shell_review WHERE execution_id=? AND attempt=? AND action_domain IS NOT NULL',
      target.id!,
      target.attempt!,
    );
    if (action) {
      const decision =
        action.state === 'approve_once' || action.state === 'reject' ? action.state : 'unavailable';
      observed.check = {
        executionId: String(target.id),
        status:
          action.state === 'pending'
            ? 'running'
            : action.state === 'failed'
              ? target.state === 'cancelled'
                ? 'cancelled'
                : 'failed'
              : 'succeeded',
        decision,
        requireApproval: false,
        reason: String(action.reason ?? ''),
      };
      return observed;
    }
  }
  try {
    const dispatch = target.dispatch_authorization_json
      ? object(JSON.parse(String(target.dispatch_authorization_json)))
      : undefined;
    const pointer = dispatch?.checkExecutionId;
    const checks =
      typeof pointer === 'string'
        ? db.rows(
            "SELECT e.id,e.state,json_extract(c.request_json,'$.input.policyRevision') AS revision FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE c.kind='authorization.check' AND e.parent_execution_id=? AND e.id=?",
            target.id!,
            pointer,
          )
        : db.rows(
            "SELECT e.id,e.state,json_extract(c.request_json,'$.input.policyRevision') AS revision FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE c.kind='authorization.check' AND e.parent_execution_id=? LIMIT 2",
            target.id!,
          );
    if (checks.length === 1) {
      const check = checks[0]!;
      const value = authorizationCheckFact(
        db,
        String(target.id),
        String(check.id),
        String(check.revision),
        true,
      );
      observed.check = {
        executionId: String(check.id),
        status: check.state as ExecutionStatus,
        decision: value.result.decision,
        reason: value.result.reason,
        requireApproval: value.payload.requireApproval === true,
      };
    }
  } catch {
    /* An ambiguous or corrupt check supplies no display proof. */
  }
  try {
    const binding = target.interaction_binding_json
      ? object(JSON.parse(String(target.interaction_binding_json)))
      : undefined;
    const human =
      typeof binding?.interactionId === 'string'
        ? db.row('SELECT * FROM interaction WHERE id=?', binding.interactionId)
        : null;
    if (
      human &&
      human.kind === 'approval' &&
      human.execution_id === target.id &&
      human.origin_store_id === target.origin_store_id &&
      human.session_id === target.session_id &&
      human.run_id === target.run_id &&
      human.attempt === target.attempt &&
      human.definition_id === target.adapter_id &&
      human.definition_version === target.definition_version &&
      human.input_digest === hash(JSON.parse(String(target.intent_json)))
    ) {
      const answer = human.answer_json ? object(JSON.parse(String(human.answer_json))) : undefined;
      // Closing the wait does not erase the verified decision that settled this Tool.
      const deniedBeforeStop =
        human.state === 'cancelled' &&
        target.state === 'failed' &&
        answer?.decision === 'deny' &&
        savedApprovalDenial(db, target);
      observed.human = {
        interactionId: String(human.id),
        state: deniedBeforeStop
          ? 'answered'
          : (human.state as 'pending' | 'answered' | 'cancelled'),
        revision: String(human.revision),
        acceptedDecisionRevision:
          human.accepted_decision_revision === null
            ? null
            : String(human.accepted_decision_revision),
        accepted:
          human.state === 'answered' &&
          human.accepted_decision_revision !== null &&
          String(human.accepted_decision_revision) === String(human.revision) &&
          binding?.decisionRevision === String(human.accepted_decision_revision),
        decision:
          answer?.kind === 'approval' &&
          (answer.decision === 'approve' || answer.decision === 'deny')
            ? answer.decision
            : null,
        ...(answer?.kind === 'approval' &&
        answer.decision === 'approve' &&
        typeof answer.optionId === 'string'
          ? (() => {
              const option = selectedApprovalOption(
                JSON.parse(String(human.request_json)),
                answer.optionId,
              );
              return {
                optionId: option.optionId,
                optionKind: option.kind,
                presentation: option.presentation,
              };
            })()
          : {}),
      };
    }
  } catch {}
  // The persisted dispatch bit is a complete fact even when no reviewer or
  // human interaction was needed. Recovery must not infer it from Tool output.
  return observed;
}
