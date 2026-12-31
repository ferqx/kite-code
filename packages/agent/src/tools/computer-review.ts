import { randomUUID } from 'node:crypto';
import { privateValue } from '../execution/shell-assessment';
import type { JobDefinition, Json, ToolContext } from '../extensions';
import { semanticDigest } from '../json';
import type { CapabilityDescription } from '../permissions';
import { actionRisk } from '../permissions/action-risk';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import { credential, restrictedReviewText } from '../permissions/review-material';
import { AgentError } from '../storage/types';

const jobId = 'computer.action';
type ObservedAction = {
  app: string;
  method: string;
  target?: string;
  window?: string;
  state?: string;
  value?: string;
  visual?: boolean;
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
  if (!visual && capture.test(target) && !value) return;
  if (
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
  const ref = await context.operations.ensure({
    key: 'desktop-' + randomUUID(),
    cancellation: 'attached',
    request: { kind: 'job', definitionId: jobId, definitionVersion: '1', input },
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
  if (
    authentication.test(target.normalize('NFKC')) ||
    credential.test(target) ||
    (target.length > 160 && finalAction(target))
  )
    return { hardAllowed: false, denialReason: 'computer_user_action_required' };
  if (finalAction(target)) return { requiresApproval: true };

  return {
    actionRisk: actionRisk(
      'computer',
      method,
      {
        app,
        target,
        window: window ?? null,
        visual: !!visual,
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
      characters: { type: 'integer' },
      value: { type: 'string' },
      valueWithheld: { type: 'boolean' },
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
