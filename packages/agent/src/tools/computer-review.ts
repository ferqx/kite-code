import { randomUUID } from 'node:crypto';
import { privateValue } from '../execution/shell-assessment';
import type { JobDefinition, Json, ToolContext } from '../extensions';
import { semanticDigest } from '../json';
import type { CapabilityDescription } from '../permissions';
import { actionRisk } from '../permissions/action-risk';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';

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

const transaction = /\b(?:pay|buy|transfer|checkout|purchase|refund)\b|支付|付款|转账|购买/i;
const authentication = /password|verification code|验证码|密码|sign in|登录|授权登录/i;
const publication = /send|publish|post|upload|invite|share|submit|发送|发布|分享|提交|上传/i;
const loss = /delete|erase|remove|reset|overwrite|清空|删除|移除|覆盖|重置/i;
const capture =
  /^(?:search|find|next|previous|back|more|close|expand|collapse|搜索|查找|下一页|上一页|返回|关闭|展开|收起)$/i;

/** A private child of the running computer script. No code, credentials, typed
 * value or screenshots are exposed in the review or the child request. */
export async function reviewComputerAction(context: ToolContext, action: ObservedAction) {
  const snapshot = context.dispatchAuthorization?.snapshot;
  if (!snapshot) throw Error('computer_permission_unavailable');
  if (
    ![...dispatchScopeLeaves(snapshot, 'computer_permission_unavailable')].some(
      (l) => l.namespace === 'builtin.permissions' && l.data.mode === 'auto',
    )
  )
    return;
  const { app, method, window, state, visual, value } = action;
  const target = action.target ?? '';
  if (privateValue.test(value ?? '') || privateValue.test(target) || authentication.test(target))
    throw Error('computer_user_action_required');
  if (!visual && capture.test(target) && !value) return;
  const input = {
    parent: context.executionId,
    app,
    method,
    target: target.slice(0, 160),
    window: window ?? null,
    visual: !!visual,
    characters: value?.length ?? 0,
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
  const executed = await context.operations.wait(ref, { signal: context.signal });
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
  if (transaction.test(target)) return { requiresApproval: true };
  const external = publication.test(target);
  const destructive = loss.test(target);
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
      [destructive ? 'data_loss' : external ? 'remote_change' : 'scope_change'],
      {
        identity: input,
        explicit: external,
        floor: external || destructive || visual ? 'high' : 'medium',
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
