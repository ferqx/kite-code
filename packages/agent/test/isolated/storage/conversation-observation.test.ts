import { expect, test } from 'bun:test';
import { createConversationObservation, type Store } from '../../../src/storage';

test('child detail checks mail provenance before reading the exact artifact and never dispatches', async () => {
  const shared = {
    originStoreId: 'store',
    subjectId: 'owner',
    sessionId: 'p',
    rootWorkCommandId: 'work',
    rootWorkSeq: '2',
  };
  const body = {
    id: 'ref',
    storeId: 'store',
    subjectId: 'owner',
    sessionId: 'p',
    scope: { kind: 'execution', id: 'send' },
  };
  const message = {
    role: 'user',
    id: 'agent-mail-mail',
    sessionId: 'c',
    runId: 'r',
    sourceIds: ['mail'],
    contextSelectionId: 'sel',
    content: 'private placeholder',
  };
  const received = {
    id: 'mail',
    kind: 'message',
    state: 'received',
    originStoreId: 'store',
    sourceSessionId: 'p',
    targetSessionId: 'c',
    sourceExecutionId: 'send',
    receivedMessageId: message.id,
    receivedRunId: 'r',
    receivedContextSelectionId: 'sel',
    body,
  };
  let ref = body,
    reads = 0;
  const store = {
    async getMetadata() {
      return { storeId: 'store' };
    },
    async getCommand(id: string) {
      return id === 'mail'
        ? { ...shared, id, kind: 'agent.message', request: { sourceExecutionId: 'send' } }
        : shared;
    },
    async getSession(id: string) {
      return {
        id,
        parentSessionId: id === 'p' ? null : 'p',
        rootSessionId: 'p',
        workspaceId: 'w',
        title: id,
      };
    },
    async getRun() {
      return { sessionId: 'c', originStoreId: 'store', contextSelectionId: 'sel' };
    },
    async getExecution() {
      return {
        ...shared,
        id: 'send',
        kind: 'tool',
        status: 'succeeded',
        originCommandId: 'origin',
      };
    },
    async getAgentMessage() {
      return received;
    },
    async getArtifactReference() {
      return ref;
    },
    async readConversationWindow() {
      return { messages: [message], humanInputModels: [], tools: [], deferredTools: [] };
    },
    async listMessageChanges() {
      return { messages: [message] };
    },
  } as unknown as Store;
  const reader = createConversationObservation(store, {
    async read({ refId }) {
      reads++;
      return new TextEncoder().encode('verified ' + refId);
    },
  });
  const input = {
    expectedStoreId: 'store',
    sessionId: 'c',
    contextSelectionId: 'sel',
    limit: 24,
    childDispatchId: 'job',
    parentSessionId: 'p',
  };
  const window = await reader.readConversationWindow(input);
  expect(window.messages[0]).toMatchObject({
    role: 'system',
    content: 'verified ref',
    agentMessage: { contentComplete: true },
  });
  const delta = () => reader.listMessageChanges({ ...input, afterCursor: '0', upperCursor: '1' });
  expect((await delta()).messages).toEqual(window.messages);
  expect(reads).toBe(2);
  ref = { ...body, sessionId: 'other' };
  expect((await delta()).messages[0]?.agentMessage?.contentComplete).toBe(false);
  received.receivedRunId = 'wrong';
  const [rejected] = (await delta()).messages;
  expect(rejected?.agentMessage).toBeUndefined();
  expect(rejected?.content).not.toContain('private placeholder');
  expect(reads).toBe(2);
  const controller = new AbortController();
  controller.abort();
  await expect(reader.readConversationWindow(input, controller.signal)).rejects.toThrow();
  expect(reads).toBe(2);
});
