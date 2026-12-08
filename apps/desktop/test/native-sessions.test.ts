import { expect, test } from 'bun:test';
import { type AgentClient, ClientError, type Command } from '@kite-ai/client';
import { decodeNativeRequest } from '../electron/native-ipc';
import {
  NativeSessionManagement,
  NativeSessionMutationOwner,
} from '../electron/session-management';

const session = {
  id: 's',
  workspaceId: 'w',
  rootSessionId: 's',
  parentSessionId: null,
  title: 'Original',
  contextSelectionId: 'selected',
  controlRevision: '4',
  nextSeq: '8',
  deletedAt: null,
};
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return 'success';
  } catch (error) {
    return (error as { code?: string }).code;
  }
}
test('Native Session unknown Fork shares one frozen POST; lookup after switching validates original receipt without replay', async () => {
  let scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's' },
    release!: () => void,
    entered!: () => void,
    posts = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
  let original!: Command;
  const gets: string[] = [];
  const client = {
    serverInfo: { capabilities: ['sessions', 'context'] },
    getView: async () => ({ storeId: 'store', session }),
    async forkSession(_session: string, input: Parameters<AgentClient['forkSession']>[1]) {
      posts++;
      original = {
        id: input.commandId,
        originStoreId: 'store',
        sessionId: input.newSessionId,
        kind: 'session.create',
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          sessionId: input.newSessionId,
          selectionId: 'new-selection',
          sourceSessionId: 's',
          sourceSelectionId: 'selected',
          omittedExtensionState: true,
          namespaceReport: [
            {
              extensionId: 'fixture',
              contentType: 'fixture',
              contentVersion: 1,
              ruleVersion: null,
              mode: 'omit',
              copied: 0,
              rebuilt: 0,
              omitted: 1,
            },
          ],
        },
      } as Command;
      entered();
      await gate;
      throw new ClientError('network_outcome_unknown');
    },
    async getCommand(id: string) {
      gets.push(id);
      return original;
    },
  } as unknown as AgentClient;
  const host = new NativeSessionManagement(
      client,
      () => scope,
      () => {},
    ),
    facts = await host.observe('s');
  const first = host.submit(facts.observationId, 'fork', 'Forked'),
    duplicate = host.submit(facts.observationId, 'fork', 'Forked');
  expect(first).toBe(duplicate);
  await ready;
  expect(posts).toBe(1);
  scope = { ...scope, selection: 2, sessionId: 'other' };
  host.release();
  release();
  expect(await code(first)).toBe('network_outcome_unknown');
  expect(host.submissions[0]).toMatchObject({
    sessionId: 's',
    phase: 'unknown',
    intent: { expectedContextSelectionId: 'selected' },
  });
  await host.lookup(original.id);
  expect(gets).toEqual([original.id]);
  expect(posts).toBe(1);
  expect(host.submissions[0]).toMatchObject({
    phase: 'applied',
    omittedExtensionState: true,
    newSessionId: original.sessionId,
  });
});
test('a branch can Fork its own completed reply while another Session awaits its Fork receipt', async () => {
  const branch = {
    ...session,
    id: 'branch',
    rootSessionId: 'branch',
    contextSelectionId: 'branch-selection',
  };
  let scope = { generation: 1, selection: 1, storeId: 'store', sessionId: session.id };
  const commands = new Map<string, Command>();
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['sessions', 'context'] },
    async getSessionState(id: string) {
      return { storeId: 'store', session: id === branch.id ? branch : session };
    },
    async getRun(id: string) {
      return { id, sessionId: branch.id, status: 'completed', isActive: false };
    },
    async listSessionHistoryEntries(id: string, input: { upperSeq: string }) {
      return {
        storeId: 'store',
        sessionId: id,
        upperSeq: input.upperSeq,
        entries: [{ id: 'branch-reply', runId: 'branch-run', firstSeq: '7', lastSeq: '7' }],
      };
    },
    async forkSession(id: string, input: Parameters<AgentClient['forkSession']>[1]) {
      const command: Command = {
        id: input.commandId,
        originStoreId: 'store',
        sessionId: input.newSessionId,
        kind: 'session.create',
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          sessionId: input.newSessionId,
          selectionId: 'new-selection',
          sourceSessionId: id,
          sourceSelectionId: input.expectedContextSelectionId,
          sourceUpperSeq: input.boundary!.seq,
          omittedExtensionState: false,
          namespaceReport: [],
        },
      };
      commands.set(command.id, command);
      if (id === session.id) throw new ClientError('network_outcome_unknown');
      expect(input.boundary).toEqual({ messageId: 'branch-reply', seq: '7' });
      return { command };
    },
    async getCommand(id: string) {
      return commands.get(id);
    },
  } as unknown as AgentClient;
  const host = new NativeSessionManagement(
    client,
    () => scope,
    () => {},
  );
  const boundary = { messageId: 'earlier-sealed-reply', seq: '5' };
  const unknown = await host.forkFromMessage(session, boundary, { kind: 'sealed' });
  expect(unknown.phase).toBe('unknown');
  expect(await code(host.forkFromMessage(session, boundary, { kind: 'sealed' }))).toBe(
    'session_mutation_pending',
  );

  scope = { ...scope, selection: 2, sessionId: branch.id };
  const nested = await host.forkFromMessage(
    branch,
    { messageId: 'branch-reply', seq: '7' },
    { kind: 'local', runId: 'branch-run' },
  );
  expect(nested).toMatchObject({
    phase: 'applied',
    sessionId: branch.id,
    intent: { expectedContextSelectionId: 'branch-selection' },
  });
  expect(host.messageSubmission(unknown.intent.commandId)?.phase).toBe('unknown');
  await host.lookup(unknown.intent.commandId);
  expect(host.messageSubmission(unknown.intent.commandId)?.phase).toBe('applied');
  expect(commands.size).toBe(2);
});

test('message Fork sends the inclusive cut once and validates that cut when querying the receipt', async () => {
  const scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's' };
  const boundary = { messageId: 'reply', seq: '5' };
  const localReply = { kind: 'local', runId: 'run' } as const;
  let command!: Command;
  let posts = 0;
  let correct = false;
  let completed = true;
  let lastSeq = '5';
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['sessions', 'context'] },
    getSessionState: async () => ({ storeId: 'store', session }),
    getRun: async () => ({
      id: 'run',
      sessionId: 's',
      status: completed ? 'completed' : 'running',
      isActive: !completed,
    }),
    async listSessionHistoryEntries(id: string, input: { afterSeq: string; upperSeq: string }) {
      expect(input).toMatchObject({ afterSeq: '4', upperSeq: '8' });
      return {
        storeId: 'store',
        sessionId: id,
        upperSeq: input.upperSeq,
        entries: [
          { id: 'reply', runId: 'run', firstSeq: '5', lastSeq, count: lastSeq === '5' ? 1 : 2 },
        ],
      };
    },
    async forkSession(id: string, input: Parameters<AgentClient['forkSession']>[1]) {
      posts++;
      expect(id).toBe('s');
      expect(input).toMatchObject({
        title: 'Original（分支）',
        boundary,
        expectedContextSelectionId: 'selected',
      });
      command = {
        id: input.commandId,
        originStoreId: 'store',
        kind: 'session.create',
        status: 'applied',
        sessionId: input.newSessionId,
        cancelRequestedAt: null,
        receipt: {
          sessionId: input.newSessionId,
          selectionId: 'new-selection',
          sourceSessionId: 's',
          sourceSelectionId: 'selected',
          sourceUpperSeq: '4',
          omittedExtensionState: false,
          namespaceReport: [],
        },
      };
      return { command };
    },
    async getCommand(id: string) {
      expect(id).toBe(command.id);
      return correct
        ? { ...command, receipt: { ...(command.receipt as object), sourceUpperSeq: '5' } }
        : command;
    },
  } as unknown as AgentClient;
  const host = new NativeSessionManagement(
    client,
    () => scope,
    () => {},
  );
  const unknown = await host.forkFromMessage(session, boundary, localReply);
  expect(unknown).toMatchObject({ phase: 'unknown', source: 'message', intent: { boundary } });
  expect(await code(host.lookup(command.id))).toBe('network_outcome_unknown');
  correct = true;
  await host.lookup(command.id);
  expect(host.messageSubmission(command.id)).toMatchObject({
    phase: 'applied',
    newSessionId: command.sessionId,
  });
  expect(posts).toBe(1);
  expect(
    await code(
      host.forkFromMessage(
        { ...session, contextSelectionId: 'old-selection' },
        boundary,
        localReply,
      ),
    ),
  ).toBe('session_observation_changed');
  lastSeq = '6';
  expect(await code(host.forkFromMessage(session, boundary, localReply))).toBe(
    'context_boundary_invalid',
  );
  lastSeq = '5';
  completed = false;
  expect(await code(host.forkFromMessage(session, boundary, localReply))).toBe(
    'context_boundary_invalid',
  );
  expect(posts).toBe(1);
  const request = {
    method: 'session.message.fork' as const,
    generation: 1,
    sessionId: 's',
    messageId: 'reply',
    viewSelection: 1,
    historyEpoch: 0,
  };
  expect(decodeNativeRequest(request)).toEqual(request);
  expect(() => decodeNativeRequest({ ...request, seq: '5' })).toThrow('invalid_native_request');
});

test('Native Session fresh view revision drift and child scope reject before POST; applied delete never claims stop confirmation', async () => {
  const scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's' };
  let revision = '4',
    child = false,
    posts = 0;
  const client = {
    serverInfo: { capabilities: ['sessions', 'context'] },
    getView: async () => ({
      storeId: 'store',
      session: { ...session, controlRevision: revision, parentSessionId: child ? 'parent' : null },
    }),
    async deleteSession(_id: string, input: Parameters<AgentClient['deleteSession']>[1]) {
      posts++;
      const updated = { ...session, controlRevision: '5', deletedAt: 1 };
      return {
        command: {
          id: input.commandId,
          originStoreId: 'store',
          sessionId: 's',
          kind: 'session.delete',
          status: 'applied',
          receipt: { outcome: 'delete_requested', stopConfirmed: false, session: updated },
        },
        session: updated,
      };
    },
  } as unknown as AgentClient;
  const host = new NativeSessionManagement(
      client,
      () => scope,
      () => {},
    ),
    facts = await host.observe('s');
  revision = '5';
  expect(await code(host.submit(facts.observationId, 'rename', 'Renamed'))).toBe(
    'session_observation_changed',
  );
  expect(posts).toBe(0);
  child = true;
  const childFacts = await host.observe('s');
  expect(
    await code(Promise.resolve().then(() => host.submit(childFacts.observationId, 'delete'))),
  ).toBe('child_session_readonly');
  child = false;
  revision = '4';
  const current = await host.observe('s');
  await host.submit(current.observationId, 'delete');
  expect(posts).toBe(1);
  expect(host.submissions.at(-1)).toMatchObject({ phase: 'applied', stopConfirmed: false });
});
test('Native Session IPC does not accept renderer command/Store/revision authority or malformed title', () => {
  expect(
    decodeNativeRequest({ method: 'session.fork', generation: 1, observationId: 3, title: 'Fork' }),
  ).toMatchObject({ method: 'session.fork' });
  for (const extra of [
    { commandId: 'renderer' },
    { expectedStoreId: 'foreign' },
    { ifRevision: '0' },
  ])
    expect(() =>
      decodeNativeRequest({ method: 'session.delete', generation: 1, observationId: 3, ...extra }),
    ).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({ method: 'session.rename', generation: 1, observationId: 3, title: ' ' }),
  ).toThrow('invalid_native_request');
  const directoryRequest = {
    method: 'session.directory.submit',
    generation: 1,
    observationId: 3,
    mutation: { kind: 'delete' },
  } as const;
  expect(decodeNativeRequest(directoryRequest)).toEqual(directoryRequest);
  const directoryFork = { ...directoryRequest, mutation: { kind: 'fork' } } as const;
  expect(decodeNativeRequest(directoryFork)).toEqual(directoryFork);
  expect(() =>
    decodeNativeRequest({ ...directoryFork, mutation: { kind: 'fork', title: 'x' } }),
  ).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({ ...directoryRequest, mutation: { kind: 'delete', sessionId: 'other' } }),
  ).toThrow('invalid_native_request');
  const copy = {
    method: 'session.directory.copyMarkdown',
    generation: 1,
    sessionId: 'visible',
  } as const;
  expect(decodeNativeRequest(copy)).toEqual(copy);
  expect(() => decodeNativeRequest({ ...copy, text: 'foreign data' })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...copy, sessionId: '../../foreign' })).toThrow(
    'invalid_native_request',
  );
});

test('Native directory mutations bind to the observed row, independent of later conversation selection', async () => {
  const row = { ...session, id: 'other', rootSessionId: 'other' };
  let directoryEpoch = 1,
    scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's' },
    observedRow = row;
  const posts: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['sessions'] },
    getView: async (id: string) => ({
      storeId: 'store',
      session: id === row.id ? observedRow : session,
    }),
    async renameSession(id: string, input: Parameters<AgentClient['renameSession']>[1]) {
      posts.push(id);
      const updated = { ...observedRow, title: input.title, controlRevision: '5' };
      observedRow = updated;
      return {
        command: {
          id: input.commandId,
          originStoreId: 'store',
          sessionId: id,
          kind: 'session.rename',
          status: 'applied',
          receipt: { outcome: 'renamed', session: updated },
        },
      };
    },
  } as unknown as AgentClient;
  const host = new NativeSessionManagement(
    client,
    () => scope,
    () => {},
    (id) =>
      id === row.id
        ? { ...scope, selection: directoryEpoch, sessionId: id, workspaceId: row.workspaceId }
        : undefined,
  );
  await expect(host.observe('missing', 'directory')).rejects.toThrow('native_selection_changed');
  const first = await host.observe(row.id, 'directory');
  expect(() => host.submit(first.observationId, 'delete')).toThrow('session_observation_changed');
  directoryEpoch++;
  await expect(host.submitDirectory(first.observationId, 'delete')).rejects.toThrow(
    'session_observation_changed',
  );
  const fresh = await host.observe(row.id, 'directory');
  await host.observe(session.id);
  scope = { ...scope, sessionId: 'another', selection: 2 };
  host.release();
  expect(await host.submitDirectory(fresh.observationId, 'rename', 'New name')).toMatchObject({
    source: 'directory',
    phase: 'applied',
    sessionId: row.id,
    session: { title: 'New name' },
  });
  await expect(host.submitDirectory(fresh.observationId, 'delete')).rejects.toThrow(
    'session_intent_consumed',
  );
  const stale = await host.observe(row.id, 'directory');
  observedRow = { ...observedRow, controlRevision: '6' };
  expect(await host.submitDirectory(stale.observationId, 'delete')).toMatchObject({
    phase: 'failed',
    error: 'session_observation_changed',
  });
  expect(posts).toEqual([row.id]);
});

test('directory Fork uses the observed non-current session and queries one original receipt', async () => {
  const selected = { generation: 1, selection: 1, storeId: 'store', sessionId: 'other' };
  const directory = {
    ...selected,
    selection: 3,
    sessionId: session.id,
    workspaceId: session.workspaceId,
  };
  let command: Command | undefined;
  let submissions = 0;
  let validReceipt = false;
  const queries: string[] = [];
  const client = {
    serverInfo: { capabilities: ['sessions', 'context'], storeId: 'store' },
    getView: async (id: string) => {
      expect(id).toBe(session.id);
      return { storeId: 'store', session };
    },
    async forkSession(id: string, intent: Parameters<AgentClient['forkSession']>[1]) {
      submissions++;
      expect(id).toBe(session.id);
      expect(intent).toMatchObject({
        title: 'Original（分支）',
        expectedStoreId: 'store',
        expectedContextSelectionId: session.contextSelectionId,
      });
      expect(intent).not.toHaveProperty('boundary');
      command = {
        id: intent.commandId,
        originStoreId: 'store',
        sessionId: intent.newSessionId,
        kind: 'session.create',
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          sessionId: intent.newSessionId,
          selectionId: 'branch-selection',
          sourceSessionId: id,
          sourceSelectionId: session.contextSelectionId,
          sourceUpperSeq: session.nextSeq,
          namespaceReport: [],
          omittedExtensionState: false,
        },
      } as Command;
      throw new ClientError('network_outcome_unknown');
    },
    async getCommand(id: string) {
      queries.push(id);
      return validReceipt
        ? command
        : { ...command, receipt: { ...(command!.receipt as object), sourceUpperSeq: '-1' } };
    },
  } as unknown as AgentClient;
  const host = new NativeSessionManagement(
    client,
    () => selected,
    () => {},
    (id) => (id === directory.sessionId ? directory : undefined),
  );
  const facts = await host.observe(session.id, 'directory');
  const submission = await host.submitDirectory(facts.observationId, 'fork');
  expect(submission).toMatchObject({
    phase: 'unknown',
    source: 'directory',
    sessionId: session.id,
  });
  await expect(host.submitDirectory(facts.observationId, 'fork')).rejects.toThrow(
    'session_intent_consumed',
  );
  const commandId = submission.intent.commandId;
  await expect(host.lookup(commandId)).rejects.toThrow('network_outcome_unknown');
  validReceipt = true;
  await host.lookup(commandId);
  expect(host.directorySubmission(commandId)).toMatchObject({
    phase: 'applied',
    sessionId: session.id,
    newSessionId: command!.sessionId,
  });
  expect(submissions).toBe(1);
  expect(queries).toEqual([commandId, commandId]);
});

test('windows share the session mutation gate and original lookup but have private observation IDs', async () => {
  const owner = new NativeSessionMutationOwner();
  let entered!: () => void;
  let release!: () => void;
  const posting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  const rootScope = { generation: 1, selection: 2, storeId: 'store', sessionId: session.id };
  const newScope = { ...rootScope, generation: 2 };
  let original: Command | undefined;
  let posts = 0;
  let lookups = 0;
  let notices = 0;
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['sessions', 'context'] },
    getView: async () => ({ storeId: 'store', session }),
    async forkSession(id: string, input: Parameters<AgentClient['forkSession']>[1]) {
      posts++;
      original = {
        id: input.commandId,
        sessionId: input.newSessionId,
        originStoreId: 'store',
        kind: 'session.create',
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          sourceSessionId: id,
          sourceSelectionId: session.contextSelectionId,
          sourceUpperSeq: session.nextSeq,
          sessionId: input.newSessionId,
          selectionId: 'copied-context',
          namespaceReport: [],
          omittedExtensionState: false,
        },
      };
      entered();
      await response;
      throw new ClientError('network_outcome_unknown');
    },
    async getCommand(id: string) {
      expect(id).toBe(original!.id);
      lookups++;
      return original;
    },
  } as unknown as AgentClient;
  const root = new NativeSessionManagement(
    client,
    () => rootScope,
    () => {},
    () => rootScope,
    owner,
  );
  const second = new NativeSessionManagement(
    client,
    () => newScope,
    () => {
      notices++;
    },
    () => newScope,
    owner,
  );
  const stale = new NativeSessionManagement(
    { serverInfo: { storeId: 'foreign' } } as AgentClient,
    () => undefined,
    () => {
      throw Error('foreign store received notification');
    },
    () => undefined,
    owner,
  );
  try {
    const left = await root.observe(session.id, 'directory');
    const right = await second.observe(session.id, 'directory');
    expect(left.observationId).not.toBe(right.observationId);
    await expect(second.submitDirectory(left.observationId, 'fork')).rejects.toThrow(
      'session_observation_changed',
    );
    const submit = root.submitDirectory(left.observationId, 'fork');
    await posting;
    expect(second.submissions[0]).toMatchObject({ phase: 'submitting', kind: 'fork' });
    expect(notices).toBeGreaterThan(0);
    await expect(second.submitDirectory(right.observationId, 'delete')).rejects.toThrow(
      'session_mutation_pending',
    );
    root.close();
    release();
    const result = await submit;
    expect(result.phase).toBe('unknown');
    expect(second.submissions[0]?.phase).toBe('unknown');
    expect(stale.submissions).toEqual([]);
    expect(() => stale.lookup(result.intent.commandId)).toThrow('session_scope_mismatch');
    expect(posts).toBe(1);
    await second.lookup(result.intent.commandId);
    expect(second.submissions[0]).toMatchObject({
      phase: 'applied',
      newSessionId: original!.sessionId,
    });
    expect(posts).toBe(1);
    expect(lookups).toBe(1);
  } finally {
    release();
    root.close();
    second.close();
    stale.close();
  }
});
