import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelRequest } from '@kite-ai/ai';
import { createWorkspaceAssembly } from '../../src/assembly';

test('an outside Files target reaches the ordinary denial result and the original Run continues without outside instructions', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-assembly-file-denial-')));
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  mkdirSync(workspace);
  mkdirSync(outside);
  writeFileSync(join(workspace, 'AGENTS.md'), 'Workspace instruction marker');
  writeFileSync(join(outside, 'AGENTS.md'), 'Outside instruction must never be read');
  writeFileSync(join(outside, 'secret.txt'), 'Outside bytes must never be read');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const store = await openSqliteStore(profile);
  const assembly = await createWorkspaceAssembly({
    workspaceRoot: workspace,
    profile,
    toolIds: ['files.read'],
  });
  const requests: ModelRequest[] = [];
  const runtime = createRuntime({
    store,
    extensions: assembly.extensions,
    sources: assembly.sources,
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned-fixture' }) },
    model: {
      async *stream(request) {
        requests.push(structuredClone(request));
        if (requests.length === 1) {
          yield {
            type: 'tool_call',
            id: 'outside-read',
            name: 'read_file',
            arguments: JSON.stringify({ path: join(outside, 'secret.txt') }),
          };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 1, outputTokens: 1 },
          };
        } else {
          yield { type: 'text_delta', text: 'The file is outside this workspace.' };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
        }
      },
    },
  });
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    const scope = { expectedStoreId, sessionId: 'session', subjectId: 'owner' };
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'workspace',
      name: 'Owned fixture',
      rootUri: pathToFileURL(workspace).href,
    });
    await runtime.createSession({
      ...scope,
      commandId: 'create',
      workspaceId: 'workspace',
      title: 'Denied file',
    });
    await runtime.submitCommand({
      ...scope,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Try the outside file and explain the result.' },
    });
    const command = await runtime.waitForCommand('work', { timeoutMs: 10_000 });
    expect(command.status).toBe('applied');
    expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
      'completed',
    );
    expect(requests).toHaveLength(2);
    const tools = (await store.listExecutions('session')).filter((item) => item.kind === 'tool');
    expect(tools).toHaveLength(1);
    expect(tools[0]!.status).toBe('failed');
    expect(tools[0]!.result).toMatchObject({
      outcome: 'failed',
      details: { code: 'file_path_invalid' },
    });
    expect(JSON.stringify(requests[1])).toContain('The path is invalid for this file tool.');
    expect(JSON.stringify(requests)).toContain('Workspace instruction marker');
    expect(JSON.stringify(requests)).not.toContain('Outside instruction must never be read');
    expect(JSON.stringify(requests)).not.toContain('Outside bytes must never be read');
    const workspaceSources = await assembly.sources.capture({
      workspaceId: 'workspace',
      sessionId: 'session',
      definitionId: 'files.read',
      input: { path: '../outside/secret.txt' },
    });
    expect(JSON.stringify(workspaceSources)).toContain('Workspace instruction marker');
    expect(JSON.stringify(workspaceSources)).not.toContain(
      'Outside instruction must never be read',
    );
    if (process.platform === 'win32') {
      await expect(
        assembly.sources.capture({
          workspaceId: 'workspace',
          sessionId: 'session',
          definitionId: 'files.read',
          input: {
            path: workspace.toUpperCase().startsWith('Z:') ? 'Y:/outside.txt' : 'Z:/outside.txt',
          },
        }),
      ).resolves.toEqual(workspaceSources);
    }
    writeFileSync(join(workspace, 'AGENTS.md'), '\0invalid instructions');
    // A fresh session must read the current root, while the original uses its frozen source.
    await expect(
      assembly.sources.capture({
        workspaceId: 'workspace',
        sessionId: 'fresh-session',
        definitionId: 'files.read',
        input: { path: join(outside, 'secret.txt') },
      }),
    ).rejects.toMatchObject({ code: 'context_source_unavailable' });
  } finally {
    await runtime.close();
    await assembly.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('a mixed batch only activates authorized directories, with one shared ancestor', async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'kite-scope-batch-')));
  const profile = selectProfile({ dataRoot: join(workspace, 'data'), profile: 'test' });
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const assembly = await createWorkspaceAssembly({
    workspaceRoot: workspace,
    profile,
    toolIds: ['files.read'],
  });
  const requests: ModelRequest[] = [];
  const runtime = createRuntime({
    store: new Proxy(store, {
      get(target, prop) {
        if (prop !== 'markDispatching') return Reflect.get(target, prop);
        return async (input: Parameters<typeof store.markDispatching>[0]) => {
          if ((await store.getExecution(input.executionId))?.callId === 'retired')
            throw new AgentError('context_refresh_required');
          return store.markDispatching(input);
        };
      },
    }),
    extensions: assembly.extensions,
    sources: assembly.sources,
    permissions: {
      authorize: async (req) => ({
        allowed:
          req.kind !== 'tool' || (req.input as { path: string }).path !== 'src/denied/data.txt',
        revision: 'batch',
      }),
    },
    model: {
      async *stream(input) {
        requests.push(structuredClone(input));
        if (requests.length === 1)
          for (const name of ['left', 'retired', 'denied', 'right']) {
            yield {
              type: 'tool_call',
              id: name,
              name: 'read_file',
              arguments: JSON.stringify({ path: 'src/' + name + '/data.txt' }),
            };
          }
        yield {
          type: 'finish',
          reason: requests.length === 1 ? 'tool_calls' : 'stop',
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    },
  });
  try {
    for (const name of ['left', 'retired', 'denied', 'right']) {
      const dir = join(workspace, 'src', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'AGENTS.md'), 'instructions for ' + name);
      writeFileSync(join(dir, 'data.txt'), 'sample');
    }
    writeFileSync(join(workspace, 'src/CLAUDE.md'), 'parent instructions');
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(workspace).href,
    });
    const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    await runtime.createSession({ ...scope, commandId: 'new', workspaceId: 'w', title: 'mixed' });
    await runtime.submitCommand({
      ...scope,
      commandId: 'run',
      request: { kind: 'run.start', content: 'Inspect' },
    });
    await runtime.waitForCommand('run', { timeoutMs: 5000 });
    const tools = (await store.listExecutions('s')).filter((t) => t.kind === 'tool');
    expect(tools.filter((t) => t.status === 'succeeded')).toHaveLength(2);
    expect(tools.find((t) => t.callId === 'retired')).toMatchObject({
      status: 'failed',
      authorization: { dispatched: false },
      result: { details: { code: 'context_refresh_required' } },
    });
    expect(tools.find((t) => t.callId === 'denied')).toMatchObject({
      status: 'failed',
      authorization: { dispatched: false },
    });
    expect(requests).toHaveLength(2);
    expect(
      requests[1]!.messages
        .flatMap((m) => m.sourceIds ?? [])
        .filter((id) => id.startsWith('project:')),
    ).toEqual([
      'project:w:src/CLAUDE.md',
      'project:w:src/left/AGENTS.md',
      'project:w:src/right/AGENTS.md',
    ]);
  } finally {
    await runtime.close();
    await assembly.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
}, 15000);
