import { expect, test } from 'bun:test';
import type { Execution, Interaction, Message } from '@kite-ai/client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { traceInteractionTitle } from '../../../../packages/ui/src/desktop/ConversationTrace';
import { mcpLoginTraceOutcome } from '../../../../packages/ui/src/desktop/mcp-login-presentation';
import { questionForm } from '../../../../packages/ui/src/question';
import { nativeToolMessageFact } from '../../electron/tool-message-fact';
import {
  nativeMcpLoginFailureCopy,
  nativeMcpLoginQuestionCopy,
  nativeMcpToolLoginLive,
  nativeMcpToolLoginReceipt,
} from '../../src/native-mcp-auth-status';
import { desktopToolMessage, NativeToolMessage } from '../../src/native-tool-messages';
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

test('native Main projection and rendered tool row preserve the original MCP outcome after login', () => {
  const content = [
    'provider_auth_required: mcp_oauth_reauth_required',
    'OAuth login outcome: succeeded.',
    'The original MCP call returned no tool result and was not retried.',
  ].join('\n');
  const storedMessage: Message = {
    id: 'tool-receipt',
    seq: '1',
    sessionId: tool.sessionId,
    runId: tool.runId!,
    role: 'tool',
    status: 'complete',
    sourceIds: [tool.id],
    content,
  };
  const details = {
    adapterAttempted: true,
    providerAuthRequired: true,
    replayed: false,
    sourceCode: 'mcp_oauth_reauth_required',
    choice: 'login',
    authentication: { status: 'succeeded', commandId: 'login-cmd', executionId: job.id },
  };
  const execution: Execution = {
    ...tool,
    runId: tool.runId!,
    resultRevision: '1',
    rootWorkCommandId: 'work',
    rootWorkSeq: '2',
    status: 'failed',
    result: { outcome: 'failed', content, details },
  } as Execution;
  const project = (record: Execution) =>
    nativeToolMessageFact({
      execution: record,
      message: storedMessage,
      messages: [storedMessage],
      sessionId: tool.sessionId,
    });
  const render = (fact: NonNullable<ReturnType<typeof project>>) => {
    const message = desktopToolMessage(fact, storedMessage.id, content);
    return {
      message,
      markup: renderToStaticMarkup(createElement(NativeToolMessage, { message })),
    };
  };

  const negative = project(execution)!;
  expect(negative).toMatchObject({ status: 'failed', mcpLogin: 'authenticated' });
  const known = render(negative);
  expect(known.message).toMatchObject({ status: 'failed', settled: true, text: '' });
  expect(known.markup).toContain('已登录 · 工具未执行');
  expect(known.markup).not.toContain('provider_auth_required');
  expect(known.markup).not.toContain('成功');
  expect(mcpLoginTraceOutcome([known.message])).toBe('MCP 登录成功');

  const unconfirmed = render(
    project({
      ...execution,
      status: 'outcome_unknown',
      result: { outcome: 'outcome_unknown', content, details },
    })!,
  );
  expect(unconfirmed.markup).toContain('已登录 · 原调用结果待确认');
  expect(unconfirmed.markup).not.toContain('工具未执行');
  expect(mcpLoginTraceOutcome([unconfirmed.message])).toBe('MCP 登录成功 · 原调用结果待确认');

  const providerOnly = project({
    ...execution,
    result: { outcome: 'failed', content, details: { ...details, content: [{ type: 'text' }] } },
  })!;
  expect(providerOnly.mcpLogin).toBeUndefined();
  expect(render(providerOnly).markup).not.toContain('已登录');
});
