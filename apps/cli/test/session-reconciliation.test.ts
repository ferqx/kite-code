import { expect, test } from 'bun:test';
import { rmdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { AgentClient, Session, Workspace } from '@kite-ai/client';
import { temporaryDirectory } from '../../../tests/fixtures/test-filesystem';
import { ensureSession } from '../host';

const workspace = {
  id: 'workspace',
  rootUri: pathToFileURL(process.cwd()).href,
} as Workspace;
const session = { id: 'session', workspaceId: workspace.id } as Session;
const args = {
  kind: 'resume' as const,
  thread: session.id,
  task: 'continue',
  trustWorkspace: false,
  skills: [],
};

function fixture() {
  const calls: string[] = [];
  const client = {
    serverInfo: { capabilities: ['session_reconciliation'] },
    async listAllSessions() {
      calls.push('sessions');
      return [session];
    },
    async listAllWorkspaces() {
      calls.push('workspaces');
      return [workspace];
    },
    async reconcileSessionState(
      id: string,
      options: { signal?: AbortSignal; lightweight?: boolean },
    ) {
      expect(id).toBe(session.id);
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.lightweight).toBe(true);
      calls.push('reconcile');
    },
  } as unknown as AgentClient;
  return { client, calls };
}

test('CLI continuing an admitted existing session reconciles without loading its history', async () => {
  const { client, calls } = fixture();
  const result = await ensureSession(
    args,
    client,
    'store',
    process.cwd(),
    () => {},
    new AbortController().signal,
  );
  expect(result).toEqual({ session, workspace });
  expect(calls).toEqual(['sessions', 'workspaces', 'reconcile']);
});

test('workspace mismatch is rejected before reconciliation and readonly TUI admission skips it', async () => {
  const { client, calls } = fixture();
  const otherWorkspace = temporaryDirectory('kite-cli-reconciliation-workspace-');
  try {
    await expect(
      ensureSession(
        { ...args, workspace: otherWorkspace },
        client,
        'store',
        process.cwd(),
        () => {},
      ),
    ).rejects.toThrow('workspace_identity_mismatch');
    expect(calls).toEqual(['sessions', 'workspaces']);
    calls.length = 0;
    await ensureSession(args, client, 'store', process.cwd(), () => {}, undefined, {
      reconcile: false,
    });
    expect(calls).toEqual(['sessions', 'workspaces']);
  } finally {
    rmdirSync(otherWorkspace);
  }
});

test('CLI does not continue after a failed state reconciliation', async () => {
  const { client } = fixture();
  client.reconcileSessionState = async () => {
    throw new Error('owner_inspection_failed');
  };
  await expect(ensureSession(args, client, 'store', process.cwd(), () => {})).rejects.toThrow(
    'owner_inspection_failed',
  );
});

test('only explicit local project addition asks the Service for first trust', async () => {
  for (const explicitProject of [true, false]) {
    const requests: unknown[] = [];
    const client = {
      listAllWorkspaces: async () => [workspace],
      createWorkspace: async (input: unknown) => {
        requests.push(input);
        return workspace;
      },
      createSession: async (input: { sessionId: string }) => ({
        id: input.sessionId,
        workspaceId: workspace.id,
      }),
    } as unknown as AgentClient;
    await ensureSession(
      { kind: 'run', workspace: process.cwd(), task: 'read', trustWorkspace: false, skills: [] },
      client,
      'store',
      process.cwd(),
      () => {},
      undefined,
      { explicitProject },
    );
    expect(requests).toEqual(
      explicitProject
        ? [
            expect.objectContaining({
              id: workspace.id,
              rootUri: workspace.rootUri,
              projectCommandId: expect.any(String),
            }),
          ]
        : [],
    );
  }
});

test('explicit additions after removal use fresh ids while preserving the root', async () => {
  const ids: string[] = [];
  const client = {
    listAllWorkspaces: async () => [],
    createWorkspace: async (input: typeof workspace) => {
      ids.push(input.id);
      return input;
    },
    createSession: async (input: { sessionId: string; workspaceId: string }) => ({
      id: input.sessionId,
      workspaceId: input.workspaceId,
    }),
  } as unknown as AgentClient;
  for (let i = 0; i < 2; i++)
    await ensureSession(
      { kind: 'run', workspace: process.cwd(), task: 'read', trustWorkspace: false, skills: [] },
      client,
      'store',
      process.cwd(),
      () => {},
      undefined,
      { explicitProject: true },
    );
  expect(new Set(ids).size).toBe(2);
});
