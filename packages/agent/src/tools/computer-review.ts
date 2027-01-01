import { randomUUID } from 'node:crypto';
import { privateValue } from '../execution/shell-assessment';
import type { JobDefinition, Json, ToolContext } from '../extensions';
import { semanticDigest } from '../json';
import type { CapabilityDescription } from '../permissions';
import { actionRisk } from '../permissions/action-risk';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import { formComparison } from '../permissions/form-comparison';
import { credential, restrictedReviewText } from '../permissions/review-material';
import { AgentError } from '../storage/types';
import {
  type FormEvidence,
  formEvidence,
  numericRelation,
  observedButtonRow,
} from './windows-computer-form';

const jobId = 'computer.action';
type ObservedAction = {
  app: string;
  method: string;
  target?: string;
  window?: string;
  state?: string;
  value?: string;
  visual?: boolean;
  requireReview?: boolean;
  formEvidence?: FormEvidence;
  observedRow?: string;
  previousRow?: string;
  numericRelation?: ReturnType<typeof numericRelation>;
  comparisonText?: string;
  identity?: Json;
};

const transaction =
  /(?:^|[^a-z])(?:pay|buy|charge|transfer|checkout|purchase|refund|place[ _-]?order)(?:[^a-z]|$)|支付|付款|转账|购买|下单/i;
const authentication = /password|verification code|验证码|密码|sign in|登录|授权登录/i;
const publication =
  /send|publish|post|upload|invite|share|submit|deploy|grant|发送|发布|分享|提交|上传|部署|授权|邀请/i;
const loss = /delete|erase|remove|reset|overwrite|清空|删除|移除|覆盖|重置/i;
function finalAction(label: string) {
  const normalized = label.normalize('NFKC').replace(/([a-z])([A-Z])/g, '$1 $2');
  return transaction.test(normalized) || publication.test(normalized) || loss.test(normalized);
}
const capture =
  /^(?:search|find|next|previous|back|more|close|expand|collapse|搜索|查找|下一页|上一页|返回|关闭|展开|收起)$/i;
const windowActions = new Set([
  'moveWindow',
  'resizeWindow',
  'minimize',
  'maximize',
  'restore',
  'move-window',
  'resize-window',
  'clear',
  'focus',
]);

/** A private child of the running computer script. Ordinary input values can
 * be reviewed; scripts, credentials, protected text and screenshots stay local. */
export async function reviewComputerAction(context: ToolContext, action: ObservedAction) {
  const snapshot = context.dispatchAuthorization?.snapshot;
  if (!snapshot) throw Error('computer_permission_unavailable');
  const policies = [...dispatchScopeLeaves(snapshot, 'computer_permission_unavailable')];
  const { app, method, window, state, visual, value } = action;
  const target = action.target ?? '';
  if (
    privateValue.test(value ?? '') ||
    credential.test(value ?? '') ||
    privateValue.test(target) ||
    credential.test(target) ||
    authentication.test(target.normalize('NFKC')) ||
    (target.length > 160 && finalAction(target))
  )
    throw Error('computer_user_action_required');
  const explicit = action.requireReview === true || windowActions.has(method);
  if (!explicit && !visual && capture.test(target) && !value) return;
  if (
    !explicit &&
    !finalAction(target) &&
    policies.every((l) => l.namespace === 'builtin.permissions' && l.data.mode === 'full')
  )
    return;
  const input = {
    parent: context.executionId,
    app,
    method,
    target: target.slice(0, 160),
    window: window ?? null,
    visual: !!visual,
    ...(explicit ? { requireReview: true } : {}),
    ...(action.formEvidence ? { formEvidence: action.formEvidence } : {}),
    ...(action.observedRow ? { observedRow: action.observedRow } : {}),
    ...(action.previousRow ? { previousRow: action.previousRow } : {}),
    ...(action.numericRelation ? { numericRelation: action.numericRelation } : {}),
    characters: value?.length ?? 0,
    ...(value === undefined
      ? {}
      : restrictedReviewText(value)
        ? { valueWithheld: true }
        : { value }),
    identity: await semanticDigest({
      state: state ?? null,
      action: action.identity ?? null,
      target,
      value: value ?? null,
    }),
  };
  const proof =
    action.comparisonText &&
    action.formEvidence?.textFields === 1 &&
    action.formEvidence.changedFields === 1 &&
    !privateValue.test(action.comparisonText) &&
    !credential.test(action.comparisonText)
      ? formComparison(input.identity, action.comparisonText)
      : undefined;
  const ref = await context.operations.ensure({
    key: 'desktop-' + randomUUID(),
    cancellation: 'attached',
    request: {
      kind: 'job',
      definitionId: jobId,
      definitionVersion: '1',
      input: proof ? { ...input, formComparison: proof } : input,
    },
  });
  // Waiting for a person's decision is not an execution timeout. Keep the
  // original attached approval job alive across observation timeouts.
  let executed: Awaited<ReturnType<ToolContext['operations']['wait']>>;
  for (;;) {
    context.signal.throwIfAborted();
    try {
      executed = await context.operations.wait(ref, { signal: context.signal });
      break;
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== 'wait_timeout') throw error;
    }
  }
  context.signal.throwIfAborted();
  if (
    executed.status !== 'succeeded' ||
    executed.parentExecutionId !== context.executionId ||
    executed.definitionId !== jobId ||
    executed.sessionId !== context.sessionId ||
    executed.authorization?.dispatched !== true
  )
    throw Error('computer_action_not_authorized');
}

export function computerActionCapability(input: Json): Partial<CapabilityDescription> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    typeof input.target !== 'string' ||
    typeof input.app !== 'string' ||
    typeof input.method !== 'string' ||
    typeof input.identity !== 'string' ||
    typeof input.parent !== 'string'
  )
    return { hardAllowed: false, denialReason: 'computer_target_unavailable' };
  const { app, method, target, window, visual, characters } = input;
  const evidence =
    !visual && typeof window === 'string' && method === 'click'
      ? formEvidence(input.formEvidence)
      : undefined;
  const difference =
    !visual &&
    typeof window === 'string' &&
    ((evidence?.textFields === 1 && evidence.verifiedControlLabels && input.value === undefined) ||
      ((method === 'setValue' || method === 'type') &&
        typeof input.value === 'string' &&
        /^[1-9]\d{0,3}$/.test(input.value)))
      ? numericRelation(input.numericRelation)
      : undefined;
  if (
    [input.observedRow, input.previousRow].some(
      (value) =>
        value !== undefined &&
        (visual || method !== 'click' || typeof window !== 'string' || !observedButtonRow(value)),
    ) ||
    (input.numericRelation !== undefined && !difference) ||
    (input.formEvidence !== undefined && !evidence) ||
    (input.formComparison !== undefined &&
      (!evidence ||
        evidence.textFields !== 1 ||
        evidence.changedFields !== 1 ||
        !evidence.verifiedControlLabels ||
        typeof input.formComparison !== 'string' ||
        !/^[a-f0-9]{64}$/.test(input.formComparison)))
  )
    return { hardAllowed: false, denialReason: 'computer_target_unavailable' };
  if (
    authentication.test(target.normalize('NFKC')) ||
    credential.test(target) ||
    (target.length > 160 && finalAction(target))
  )
    return { hardAllowed: false, denialReason: 'computer_user_action_required' };
  if (finalAction(target) || input.requireReview === true || windowActions.has(method))
    return { requiresApproval: true };

  return {
    actionRisk: actionRisk(
      'computer',
      method,
      {
        app,
        target,
        window: window ?? null,
        visual: !!visual,
        ...(evidence ? { formEvidence: evidence } : {}),
        ...(input.observedRow ? { observedWindowStatus: input.observedRow } : {}),
        ...(difference
          ? {
              sameWindowRowWithTargetPrefix: {
                comparedField: evidence ? 'only_verified_text_edit' : 'proposed_input',
                proposedValueEqualsDifference: {
                  minuend: difference.higher,
                  subtrahend: difference.lower,
                },
                otherLabelsGreaterThanSubtrahend: difference.aboveLower,
                source: 'observed_static_text',
              },
            }
          : {}),
        ...(method === 'save'
          ? { effect: 'save current document to the specified file' }
          : { characters: characters ?? 0 }),
      },
      ['scope_change'],
      {
        identity: input,
        floor: visual ? 'high' : 'medium',
        incomplete: !!visual || !target || /send|share|invite|发送|分享|邀请/i.test(target),
        effect: { app, method, target, identity: input.identity },
      },
    ),
  };
}

export const computerActionJob: JobDefinition = {
  id: jobId,
  version: '1',
  description: 'Check one bound application action before native input.',
  inputSchema: {
    type: 'object',
    required: ['parent', 'app', 'method', 'target', 'window', 'visual', 'characters', 'identity'],
    additionalProperties: false,
    properties: {
      parent: { type: 'string' },
      app: { type: 'string' },
      method: { type: 'string' },
      target: { type: 'string' },
      window: { type: ['string', 'null'] },
      visual: { type: 'boolean' },
      requireReview: { type: 'boolean' },
      characters: { type: 'integer' },
      value: { type: 'string' },
      valueWithheld: { type: 'boolean' },
      observedRow: { type: 'string', maxLength: 48 },
      previousRow: { type: 'string', maxLength: 48 },
      formComparison: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      numericRelation: {
        type: 'object',
        additionalProperties: false,
        required: ['lower', 'higher', 'aboveLower'],
        properties: {
          lower: { type: 'string' },
          higher: { type: 'string' },
          aboveLower: { type: 'array', maxItems: 3, items: { type: 'string' } },
        },
      },
      formEvidence: {
        type: 'object',
        additionalProperties: false,
        required: [
          'scope',
          'baseline',
          'verifiedEdits',
          'changedFields',
          'textFields',
          'checkboxes',
          'otherObservedChanges',
          'comparedWindowNodes',
          'coverage',
          'outsideTree',
        ],
        properties: {
          scope: { enum: ['same_run_window'] },
          baseline: { enum: ['before_first_verified_edit'] },
          verifiedEdits: { type: 'integer', minimum: 1, maximum: 64 },
          changedFields: { type: 'integer', minimum: 1, maximum: 64 },
          verifiedControlLabels: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            uniqueItems: true,
            items: { type: 'string', minLength: 1, maxLength: 40 },
          },
          textFields: { type: 'integer', minimum: 0, maximum: 64 },
          checkboxes: { type: 'integer', minimum: 0, maximum: 64 },
          otherObservedChanges: { enum: [0] },
          comparedWindowNodes: { type: 'integer', minimum: 2, maximum: 512 },
          coverage: { enum: ['complete_accessibility_tree'] },
          outsideTree: { enum: ['not_observed'] },
        },
      },
      identity: { type: 'string' },
    },
  },
  async start(_input, ctx) {
    ctx.signal.throwIfAborted();
    return { reference: { id: ctx.executionId } };
  },
  async *observe() {
    yield {
      type: 'terminal',
      supervision: 'ended',
      result: {
        outcome: 'succeeded',
        content: 'Application action authorized for this call only.',
      },
    };
  },
  async cancel() {
    return { status: 'stopped' };
  },
  async dispose() {},
};
