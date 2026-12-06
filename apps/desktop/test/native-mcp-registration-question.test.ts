import { expect, test } from 'bun:test';
import type { Interaction } from '@kite-ai/client';
import { verifyNativeMcpSourceAnswer } from '../electron/mcp-source-answer';
import {
  nativeMcpRegistrationQuestionCopy,
  nativeMcpRegistrationSubject,
} from '../src/native-mcp-registration-question';

const question = {
  kind: 'question',
  state: 'pending',
  definitionId: 'mcp.source.register',
  definitionVersion: '1',
  originStoreId: 'store',
  sessionId: 'session',
  presentationSessionId: 'session',
  runId: 'run',
  executionId: 'tool',
  request: {
    kind: 'mcp_source_registration',
    scope: 'workspace',
    allowConnection: true,
    name: 'fixture',
    url: 'https://example.test/mcp',
    readSetDigest: 'f'.repeat(64),
    owner: {
      storeId: 'store',
      sessionId: 'session',
      workspaceId: 'workspace',
      runId: 'run',
      executionId: 'tool',
      subjectId: 'user',
    },
  },
} as unknown as Interaction;

test('localizes only the exact pending registration question and keeps the URL visible', () => {
  const view = nativeMcpRegistrationQuestionCopy(question, 'store', 'session');
  expect(view.request).toMatchObject({
    title: '添加 MCP 服务',
    schema: {
      description: expect.stringContaining('https://example.test/mcp'),
      properties: {
        decision: {
          oneOf: [
            { const: 'approved', title: '添加并允许连接' },
            { const: 'rejected', title: '拒绝' },
            { const: 'cancel', title: '取消' },
          ],
        },
      },
    },
  });
  expect(nativeMcpRegistrationQuestionCopy(question, 'other', 'session')).toBe(question);
  expect(
    nativeMcpRegistrationSubject({ ...question, executionId: 'sibling' }, 'store', 'session'),
  ).toBeUndefined();
});

test('native submission rejects retargeted identities and extra fields', () => {
  const allow = { kind: 'question', answers: { decision: 'approved' } } as const;
  expect(() => verifyNativeMcpSourceAnswer(question, allow, 'store')).not.toThrow();
  expect(() => verifyNativeMcpSourceAnswer(question, allow, 'other')).toThrow();
  expect(() =>
    verifyNativeMcpSourceAnswer({ ...question, presentationSessionId: 'foreign' }, allow, 'store'),
  ).toThrow();
  expect(() =>
    verifyNativeMcpSourceAnswer(
      question,
      { kind: 'question', answers: { decision: 'approved', url: 'https://other.test/' } },
      'store',
    ),
  ).toThrow();
});

test('ordinary proposal permission can be answered separately from the registration question', () => {
  const ordinary = { ...question, kind: 'approval', request: {} } as unknown as Interaction;
  expect(() =>
    verifyNativeMcpSourceAnswer(
      ordinary,
      { kind: 'approval', decision: 'approve', optionId: 'once' },
      'store',
    ),
  ).not.toThrow();
});

test('an older save-only question never advertises or implies permission to connect', () => {
  const req = question.request as Record<string, unknown>;
  const { allowConnection: _, ...old } = req;
  const view = nativeMcpRegistrationQuestionCopy(
    { ...question, request: old as Interaction['request'] },
    'store',
    'session',
  );
  expect(view.request).toMatchObject({
    schema: {
      properties: {
        decision: {
          oneOf: [{ const: 'approved', title: '添加' }, { const: 'rejected' }, { const: 'cancel' }],
        },
      },
    },
  });
});
