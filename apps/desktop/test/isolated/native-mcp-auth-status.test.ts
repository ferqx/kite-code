import { expect, test } from 'bun:test';
import type { Interaction } from '@kite-ai/client';
import { traceInteractionTitle } from '../../../../packages/ui/src/desktop/ConversationTrace';
import { mcpLoginTraceOutcome } from '../../../../packages/ui/src/desktop/mcp-login-presentation';
import { questionForm } from '../../../../packages/ui/src/question';
import {
  nativeMcpLoginFailureCopy,
  nativeMcpLoginQuestionCopy,
  nativeMcpToolLoginLive,
  nativeMcpToolLoginReceipt,
} from '../../src/native-mcp-auth-status';
import { mcpSettingsError } from '../../src/native-mcp-feedback';
import { appConnectionError } from '../../src/native-storefront-mcp';
import type { NativeToolExecution } from '../../src/tool-messages-bridge';

const tool = {
  id: 'tool',
  kind: 'tool',
  originStoreId: 'store',
  sessionId: 'session',
  runId: 'run',
  definitionId: `mcp.server.${'a'.repeat(32)}`,
  definitionVersion: 'v',
  status: 'running',
  cancelRequestedAt: null,
} as NativeToolExecution;
const failedTool = {
  executionId: tool.id,
  definitionId: tool.definitionId,
  definitionVersion: tool.definitionVersion,
};
const card = {
  id: 'question',
  kind: 'question',
  state: 'pending',
  originStoreId: tool.originStoreId,
  sessionId: tool.sessionId,
  presentationSessionId: tool.sessionId,
  runId: tool.runId,
  ...failedTool,
  request: {
    kind: 'mcp_provider_action',
    originalStoreId: tool.originStoreId,
    sessionId: tool.sessionId,
    serverId: 'server',
    sourceCode: 'mcp_oauth_reauth_required',
    failedTool,
  },
} as unknown as Interaction;
const job = {
  ...tool,
  id: 'login-job',
  kind: 'job',
  runId: null,
  parentExecutionId: tool.id,
  definitionId: 'builtin.mcp.sources/mcp.auth.login',
  definitionVersion: '1',
  status: 'planned',
} as NativeToolExecution;
const empty = new Set<string>();

test('only the exact waiting Tool gets the authenticated workflow status', () => {
  expect(nativeMcpToolLoginLive(tool, [card], [], empty)).toBe('required');
  expect(nativeMcpToolLoginLive(tool, [card], [], new Set([card.id]))).toBeUndefined();
  expect(nativeMcpToolLoginLive(tool, [{ ...card, runId: 'other' }], [], empty)).toBeUndefined();
  expect(nativeMcpToolLoginLive(tool, [card], [{ ...job, parentExecutionId: null }], empty)).toBe(
    'required',
  );
  const approval = {
    ...card,
    id: 'login-approval',
    kind: 'approval',
    runId: null,
    executionId: job.id,
    definitionId: job.definitionId,
    definitionVersion: job.definitionVersion,
  } satisfies Interaction;
  expect(nativeMcpToolLoginLive(tool, [card], [job], empty)).toBe('preparing');
  expect(nativeMcpToolLoginLive(tool, [approval], [job], empty)).toBe('approval');
  expect(nativeMcpToolLoginLive(tool, [approval], [job], new Set([approval.id]))).toBe('preparing');
  expect(
    nativeMcpToolLoginLive(tool, [{ ...approval, originStoreId: 'other' }], [job], empty),
  ).toBe('preparing');
  expect(
    nativeMcpToolLoginLive(
      tool,
      [],
      [
        {
          ...job,
          status: 'running',
          authorization: { dispatched: true } as NativeToolExecution['authorization'],
        },
      ],
      empty,
    ),
  ).toBe('authorizing');
  expect(
    nativeMcpToolLoginLive(tool, [card], [{ ...job, status: 'failed' }], empty),
  ).toBeUndefined();
  expect(
    nativeMcpToolLoginLive({ ...tool, status: 'failed' }, [card], [job], empty),
  ).toBeUndefined();
});

test('settled login stays separate from original tool success, and peer data cannot assert login', () => {
  const text = 'provider_auth_required: mcp_oauth_reauth_required';
  const details = {
    providerAuthRequired: true,
    adapterAttempted: true,
    replayed: false,
    sourceCode: 'mcp_oauth_reauth_required',
    choice: 'login',
    authentication: { status: 'succeeded', commandId: 'cmd', executionId: 'job' },
  };
  const failed = { ...tool, status: 'failed' as const };
  expect(nativeMcpToolLoginReceipt(failed, text, details)).toBe('authenticated');
  expect(
    nativeMcpToolLoginReceipt(failed, text, {
      ...details,
      authentication: { ...details.authentication, status: 'failed', approvalDenied: true },
    }),
  ).toBe('denied');
  expect(
    nativeMcpToolLoginReceipt(failed, text, {
      ...details,
      authentication: { ...details.authentication, status: 'failed' },
    }),
  ).toBe('failed');
  expect(nativeMcpToolLoginReceipt(failed, text, { ...details, content: [] })).toBeUndefined();
  expect(nativeMcpToolLoginReceipt(tool, text, details)).toBeUndefined();
  expect(nativeMcpToolLoginReceipt(failed, text, { ...details, replayed: true })).toBeUndefined();
  expect(
    nativeMcpToolLoginReceipt(failed, text, { ...details, choice: 'later', authentication: null }),
  ).toBe('later');
});

test('an existing trace shows the active login stage and clears it on settlement', () => {
  const model = { id: 't', role: 'tool', text: '', settled: false } as const;
  expect(traceInteractionTitle([{ ...model, mcpLogin: 'required' }])).toBe('等待登录');
  expect(traceInteractionTitle([{ ...model, mcpLogin: 'preparing' }])).toBe('准备登录');
  expect(traceInteractionTitle([{ ...model, mcpLogin: 'approval' }])).toBe('等待授权审批');
  expect(traceInteractionTitle([{ ...model, mcpLogin: 'authorizing' }])).toBe('正在授权');
  expect(
    traceInteractionTitle([{ ...model, mcpLogin: 'required', executionUnconfirmed: true }]),
  ).toBeUndefined();
  expect(
    traceInteractionTitle([{ ...model, mcpLogin: 'authenticated', settled: true }]),
  ).toBeUndefined();
});

test('a saved login outcome stays in a folded trace without replacing a live card', () => {
  const failed = { id: 't', role: 'tool', text: '', settled: true, mcpLogin: 'failed' } as const;
  expect(mcpLoginTraceOutcome([failed])).toBe('MCP 登录失败');
  expect(mcpLoginTraceOutcome([{ ...failed, settled: false }])).toBeUndefined();
  expect(mcpLoginTraceOutcome([{ ...failed, executionUnconfirmed: true }])).toBeUndefined();
  expect(traceInteractionTitle([failed, { ...failed, settled: false, mcpLogin: 'approval' }])).toBe(
    '等待授权审批',
  );
  const data = { authentication: { failureCode: 'mcp_oauth_timeout' } };
  expect(nativeMcpLoginFailureCopy('failed', data)).toBe('授权超时');
  expect(nativeMcpLoginFailureCopy('unknown', data)).toBeUndefined();
  expect(
    nativeMcpLoginFailureCopy('failed', { authentication: { failureCode: 'untrusted raw text' } }),
  ).toBeUndefined();
});

test('only the exact built-in MCP question gets localized without changing answers or identity', () => {
  const schema = {
    title: 'Original prompt',
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: { action: { oneOf: [{ const: 'login' }, { const: 'later' }] } },
  };
  const request = { ...(card.request as object), schema };
  const owned = { ...card, request };
  const copy = nativeMcpLoginQuestionCopy(owned, 'store', 'session');
  expect({ ...copy, request: undefined }).toEqual({ ...owned, request: undefined });
  expect(owned.request.schema.title).toBe('Original prompt');
  const form = questionForm(copy.request);
  expect(form?.fields[0]?.choices.map(({ value, title }) => [value, title])).toEqual([
    ['login', '去登录'],
    ['later', '稍后'],
  ]);
  expect(nativeMcpLoginQuestionCopy(owned, 'other', 'session')).toBe(owned);
  const unbound = { ...owned, executionId: 'unbound' };
  expect(nativeMcpLoginQuestionCopy(unbound, 'store', 'session')).toBe(unbound);
});

test('a discovery failure reports authorization configuration instead of a browser or account failure', () => {
  const code = 'mcp_oauth_discovery_failed';
  const message = mcpSettingsError(code, { kind: 'login', serverId: 'test' });
  expect(message).toContain('授权配置');
  expect(message).toContain('网络和服务地址');
  expect(appConnectionError(code, 'login')).toBe(message);
  expect(mcpSettingsError('mcp_oauth_browser_unavailable')).not.toBe(message);
});
