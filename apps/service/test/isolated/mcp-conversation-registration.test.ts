import { expect, test } from 'bun:test';
import {
  parseConversationMcpSource,
  prepareConversationMcpRegistration,
  type RegistrationQuestion,
} from '../../src/mcp-conversation-registration';

const owner = {
  storeId: 's',
  sessionId: 'chat',
  workspaceId: 'w',
  runId: 'run',
  executionId: 'exec',
  subjectId: 'user',
};
const input = { name: 'demo', url: 'https://example.test/mcp' };
function fixture(mode: 'approve' | 'deny' | 'different-workspace' | 'stale' | 'cancel') {
  let question: RegistrationQuestion;
  let reads = 0;
  const abort = new AbortController();
  return {
    abort,
    host: {
      async observe() {
        const revision = ++reads === 2 && mode === 'stale' ? 2 : 1;
        return { readSet: { revision }, digest: String(revision) };
      },
      async ask(q: RegistrationQuestion) {
        question = q;
        if (mode === 'cancel') abort.abort();
        return { id: 'question', revision: '1' };
      },
      async accepted() {
        return {
          id: 'question',
          revision: '1',
          decision: mode === 'deny' ? ('rejected' as const) : ('approved' as const),
          question:
            mode === 'different-workspace'
              ? { ...question, owner: { ...owner, workspaceId: 'other' } }
              : question,
        };
      },
    },
  } as const;
}
test('validates a single credential-free HTTPS endpoint and rejects other model parameters', () => {
  expect(parseConversationMcpSource(input)).toEqual(input);
  for (const url of [
    'http://example.test',
    'file:///tmp/config',
    'https://user:secret@example.test',
    'https://example.test/?token=secret',
    'https://example.test/#secret',
    'https:\\\\example.test',
  ]) {
    expect(parseConversationMcpSource({ ...input, url })).toBeUndefined();
  }
  expect(parseConversationMcpSource({ ...input, scope: 'user' })).toBeUndefined();
});
test('prepares only the exact workspace declaration after approval', async () => {
  const { host, abort } = fixture('approve');
  const result = await prepareConversationMcpRegistration(input, owner, abort.signal, host);
  expect(result).toMatchObject({
    status: 'prepared',
    owner,
    interactionId: 'question',
    action: {
      actionId: 'mcp.source.add',
      input: {
        scope: 'workspace',
        entry: { type: 'http', url: input.url },
        expectedReadSet: { revision: 1 },
      },
    },
  });
});
test('rejects denied, cross-workspace, stale and cancelled confirmations', async () => {
  for (const [mode, status] of [
    ['deny', 'not_approved'],
    ['different-workspace', 'unverified'],
    ['stale', 'stale'],
  ] as const) {
    const { host, abort } = fixture(mode);
    expect(await prepareConversationMcpRegistration(input, owner, abort.signal, host)).toEqual({
      status,
    });
  }
  const { host, abort } = fixture('cancel');
  await expect(
    prepareConversationMcpRegistration(input, owner, abort.signal, host),
  ).rejects.toThrow();
});
