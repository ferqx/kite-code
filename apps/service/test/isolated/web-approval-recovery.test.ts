import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient, createServiceLifecycleClient, readApprovalOptions } from '@kite-ai/client';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../src/user-configuration';

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() > deadline) throw Error('web_approval_recovery_timeout');
    await Bun.sleep(20);
  }
}

async function resumeWebApproval(
  recovery: 'desktop' | 'explicit',
  tool: 'web_fetch' | 'web.search',
  initiallyMissing = false,
  mode: 'accept_edits' | 'auto' = 'accept_edits',
  stop: 'crash' | 'quit' | 'quit-with-workspace' = 'crash',
  options: { mixed?: boolean; replaceDirectoryWithFile?: boolean; approveScope?: boolean } = {},
) {
  const { mixed, replaceDirectoryWithFile, approveScope } = options;
  const root = temporaryDirectory('kite-web-approval-cold-');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const visits: string[] = [];
  const searchRequests: unknown[] = [];
  // A credential-shaped synthetic query requires independent confirmation, including in Auto.
  const query = mode === 'auto' ? 'token=synthetic-fixture-only' : 'original fixture query';
  const search = tool === 'web.search';
  const web = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      visits.push(pathname);
      if (pathname === '/search') {
        searchRequests.push(await request.json());
        return Response.json({
          results: [
            {
              url: 'https://fixture.test/source',
              title: 'Verified source',
              snippet: 'Search fixture.',
            },
          ],
        });
      }
      return new Response(pathname === '/robots.txt' ? 'User-agent: *' : 'Verified fixture page.');
    },
  });
  const target = `http://fixture.test:${web.port}/original`;
  const functionName = search ? 'web_search' : tool;
  const modelRequests: {
    messages: { role: string; content: string; tool_call_id?: string }[];
    tools?: { function: { name: string } }[];
  }[] = [];
  const model = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as (typeof modelRequests)[number];
      modelRequests.push(body);
      const result = body.messages.some(({ role }) => role === 'tool');
      const delta = result
        ? { content: 'The original web request completed.' }
        : {
            tool_calls: [
              {
                index: 0,
                id: 'original-web-call',
                type: 'function',
                function: {
                  name: functionName,
                  arguments: JSON.stringify(search ? { query } : { url: target }),
                },
              },
              ...(mixed
                ? [
                    {
                      index: 1,
                      id: 'original-project-call',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: '{"path":"owned.txt","content":"original write"}',
                      },
                    },
                  ]
                : []),
            ],
          };
      const chunk = (value: unknown, reason: string | null) =>
        `data: ${JSON.stringify({ id: 'cold-web', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`;
      return new Response(
        chunk(delta, null) + chunk({}, result ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n',
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  writeFileSync(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify({
      agent: { model: 'local:fixture' },
      providers: {
        local: {
          type: 'openai-compatible',
          models: { fixture: {} },
          baseURL: `http://127.0.0.1:${model.port}/v1`,
        },
        ...(search
          ? {
              research: {
                type: 'deepseek',
                baseURL: 'https://api.deepseek.com',
                credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
              },
            }
          : {}),
      },
    }),
  );
  const children: ReturnType<typeof Bun.spawn<'ignore', 'pipe', 'inherit'>>[] = [];
  async function open(recovery: 'desktop' | 'explicit') {
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(new URL('../fixtures/web-approval-recovery-child.ts', import.meta.url)),
        profile.dataRoot,
        recovery,
        mode,
        ...(search ? [`http://127.0.0.1:${web.port}/search`] : []),
      ],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit' },
    );
    children.push(child);
    const reader = child.stdout.getReader();
    let line = '';
    try {
      for (;;) {
        const read = await reader.read();
        if (read.done) throw Error('web_approval_service_no_bootstrap');
        line += new TextDecoder().decode(read.value);
        if (line.includes('\n')) break;
      }
    } finally {
      reader.releaseLock();
    }
    const { endpoint, bootstrap } = JSON.parse(line.split('\n')[0]!);
    const client = createClient({
      endpoint,
      token: bootstrap.token,
      expected: {
        profile: bootstrap.profile,
        apiMajor: 1,
        requiredCapabilities: ['commands', 'interactions', 'run_resume'],
      },
    });
    await client.connect();
    return { child, client, endpoint, bootstrap };
  }
  try {
    const warm = await open('explicit');
    const expectedStoreId = warm.client.serverInfo!.storeId!;
    const sessionId = 's';
    await warm.client.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'Original directory',
      rootUri: pathToFileURL(workspace).href,
    });
    await warm.client.createSession({
      expectedStoreId,
      commandId: 'create',
      sessionId,
      workspaceId: 'w',
      title: 'Cold web approval',
    });
    const permission = await warm.client.getPermissionMode(sessionId, { storeId: expectedStoreId });
    await warm.client.setPermissionMode(sessionId, {
      expectedStoreId,
      commandId: 'mode',
      mode,
      makeDefault: false,
      ifRevision: permission.revision,
      ifDefaultRevision: permission.defaultRevision,
    });
    const trust = await warm.client.getWorkspaceTrust('w', { storeId: expectedStoreId });
    await warm.client.setWorkspaceTrust('w', {
      expectedStoreId,
      commandId: 'trust',
      trusted: true,
      ifRevision: trust.revision,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
    });
    const removeWorkspace = () => {
      renameSync(workspace, join(root, 'moved-workspace'));
      if (replaceDirectoryWithFile) writeFileSync(workspace, 'leave this file unchanged');
    };
    if (initiallyMissing) removeWorkspace();
    await warm.client.startRun(sessionId, {
      kind: 'run.start',
      modelId: routeId('local', 'fixture'),
      expectedStoreId,
      commandId: 'work',
      content: 'Use the original web fixture.',
    });
    const card = (await until(
      async () =>
        (
          await warm.client.listInteractions(sessionId, {
            storeId: expectedStoreId,
            state: 'pending',
          })
        ).interactions.find((item) => item.definitionId === tool),
      (item) => !!item,
    ))!;
    const project = mixed
      ? await until(
          async () =>
            (await warm.client.getView(sessionId)).executions.find(
              (item) => item.toolCallId === 'original-project-call' && item.status === 'planned',
            ),
          (item) => !!item,
        )
      : undefined;
    const observer = await openSqliteStore({ ...profile, mode: 'readonly' });
    const ownerBefore = await observer
      .getExecution(card.executionId)
      .then((execution) => execution!.ownerGeneration)
      .finally(() => observer.close());
    expect(modelRequests).toHaveLength(1);
    const originalTools = modelRequests[0]?.tools?.map(({ function: fn }) => fn.name);
    expect(originalTools).toContain(functionName);
    if (!initiallyMissing) expect(originalTools).toContain('write_file');
    expect(visits).toEqual([]);
    expect(existsSync(join(workspace, 'owned.txt'))).toBe(false);
    if (stop !== 'crash') {
      if (stop === 'quit' && !initiallyMissing) removeWorkspace();
      const lifecycle = createServiceLifecycleClient({
        endpoint: warm.endpoint,
        token: warm.bootstrap.token,
        expected: { profile: warm.bootstrap.profile, instanceId: warm.bootstrap.instanceId },
      });
      expect((await lifecycle.shutdown('cancel')).accepted).toBe(true);
      expect(await warm.child.exited).toBe(0);
    } else {
      warm.child.kill('SIGKILL');
      await warm.child.exited;
      if (!initiallyMissing) removeWorkspace();
    }
    warm.client.disposeNetwork();
    const cold = await open(recovery);
    if (stop === 'quit-with-workspace') {
      expect(
        (await cold.client.getView(sessionId)).runs.find((run) => run.id === card.runId),
      ).toMatchObject({ status: 'cancelled', isActive: false });
      expect(
        (
          await cold.client.listInteractions(sessionId, {
            storeId: expectedStoreId,
            state: 'pending',
          })
        ).interactions,
      ).toEqual([]);
      expect(visits).toEqual([]);
      expect(modelRequests).toHaveLength(1);
      cold.client.disposeNetwork();
      return;
    }
    if (recovery === 'explicit')
      expect(
        await cold.client.resumeRun(sessionId, {
          kind: 'run.resume',
          expectedStoreId,
          commandId: 'resume-original',
          runId: card.runId!,
        }),
      ).toMatchObject({ status: 'applied' });
    const coldObserver = await openSqliteStore({ ...profile, mode: 'readonly' });
    try {
      await until(
        async () => ({
          run: await coldObserver.getRun(card.runId!),
          execution: await coldObserver.getExecution(card.executionId),
        }),
        ({ run, execution }) =>
          run?.isActive === true &&
          execution?.status === 'planned' &&
          execution.ownerGeneration !== ownerBefore,
      );
    } finally {
      await coldObserver.close();
    }
    expect(
      (
        await cold.client.listInteractions(sessionId, {
          storeId: expectedStoreId,
          state: 'pending',
        })
      ).interactions,
    ).toContainEqual(card);
    const approvalTools = async () => {
      const state = await cold.client.getSessionState(sessionId);
      const run = state.runs.find(({ id }) => id === card.runId);
      return (run?.configuration as { tools?: unknown } | null)?.tools;
    };
    expect(await approvalTools()).toEqual([
      { id: tool, version: '1', extensionId: search ? 'builtin.web-search' : 'builtin.web' },
    ]);
    expect(visits).toEqual([]);
    expect(modelRequests).toHaveLength(1);
    if (project) {
      const view = await cold.client.getView(sessionId);
      expect(view.executions.find(({ id }) => id === card.executionId)?.status).toBe('planned');
      expect(existsSync(join(root, 'moved-workspace', 'owned.txt'))).toBe(false);
    }
    const option = readApprovalOptions(card.request).find(
      ({ kind }) => kind === (approveScope ? 'scope' : 'once'),
    );
    expect(option).toBeDefined();
    const answer = {
      expectedStoreId,
      commandId: 'approve-original',
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: option!.optionId } as const,
    };
    const receipt = await cold.client.answerInteraction(sessionId, card.id, answer);
    expect(await cold.client.answerInteraction(sessionId, card.id, answer)).toEqual(receipt);
    const finished = await until(
      () => cold.client.getView(sessionId),
      (view) => view.runs.some((run) => run.id === card.runId && !run.isActive),
    );
    expect(finished.runs.find((run) => run.id === card.runId)?.status).toBe('completed');
    expect(await approvalTools()).toBeUndefined();
    expect(
      finished.executions
        .filter((item) => item.kind === 'tool')
        .map(({ id, status, result }) => ({
          id,
          status,
          reason: (result as { details?: { code?: string } } | null)?.details?.code,
        })),
    ).toEqual(
      expect.arrayContaining([
        { id: card.executionId, status: 'succeeded', reason: undefined },
        ...(project ? [{ id: project.id, status: 'failed', reason: 'workspace_unavailable' }] : []),
      ]),
    );
    expect(finished.executions.filter((item) => item.kind === 'tool')).toHaveLength(
      project ? 2 : 1,
    );
    if (project) {
      expect(existsSync(join(root, 'moved-workspace', 'owned.txt'))).toBe(false);
      expect(finished.executions.find(({ id }) => id === project.id)?.result).toMatchObject({
        details: {
          code: 'workspace_unavailable',
          dispatchCommitted: false,
          adapterAttempted: false,
        },
      });
      expect(
        modelRequests[1]?.messages
          .filter(({ role }) => role === 'tool')
          .map(({ tool_call_id }) => tool_call_id),
      ).toEqual(['original-web-call', 'original-project-call']);
    }
    const expectedVisits = search ? ['/search'] : ['/robots.txt', '/original'];
    expect(visits).toEqual(expectedVisits);
    if (replaceDirectoryWithFile)
      expect(await Bun.file(workspace).text()).toBe('leave this file unchanged');
    if (search) expect(searchRequests).toMatchObject([{ query }]);
    expect(modelRequests).toHaveLength(2);
    const recoveredTools = modelRequests[1]?.tools?.map(({ function: fn }) => fn.name);
    if (initiallyMissing) expect(recoveredTools).toEqual(originalTools);
    else expect(recoveredTools).toEqual([functionName]);
    cold.client.disposeNetwork();
    cold.child.kill('SIGKILL');
    await cold.child.exited;
    const reopened = await open('desktop');
    try {
      expect(await reopened.client.answerInteraction(sessionId, card.id, answer)).toEqual(receipt);
      await reopened.client.answerInteraction(sessionId, card.id, {
        ...answer,
        commandId: 'approve-original-again',
      });
      expect(visits).toEqual(expectedVisits);
      expect(modelRequests).toHaveLength(2);
    } finally {
      reopened.client.disposeNetwork();
    }
  } finally {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
    }
    model.stop(true);
    web.stop(true);
    removeTemporaryDirectory(root);
  }
}

test.each([
  ['explicit', 'web_fetch', false, 'accept_edits'],
  ['desktop', 'web_fetch', false, 'accept_edits'],
  ['desktop', 'web.search', false, 'accept_edits'],
  ['desktop', 'web.search', false, 'auto'],
  ['desktop', 'web_fetch', true, 'accept_edits'],
] as const)(
  '%s recovery restores the original %s approval once (initially missing: %p, mode: %s)',
  (recovery, tool, initiallyMissing, mode) =>
    resumeWebApproval(recovery, tool, initiallyMissing, mode),
  30_000,
);

test(
  'a normal paired Desktop quit preserves the original pending approval after directory removal',
  () => resumeWebApproval('desktop', 'web_fetch', false, 'accept_edits', 'quit'),
  30_000,
);

test(
  'a normal paired Desktop quit retains normal cancellation while the workspace exists',
  () => resumeWebApproval('desktop', 'web_fetch', false, 'accept_edits', 'quit-with-workspace'),
  30_000,
);

test.each([
  ['explicit', 'crash', 'web_fetch'],
  ['desktop', 'crash', 'web.search'],
  ['desktop', 'quit', 'web_fetch'],
] as const)(
  '%s recovery after %s preserves a %s approval alongside an undispatched project write',
  (recovery, stop, tool) =>
    resumeWebApproval(recovery, tool, false, 'accept_edits', stop, { mixed: true }),
  30_000,
);

test(
  'the original same-origin Web approval after a cold restart dispatches exactly once',
  () =>
    resumeWebApproval('desktop', 'web_fetch', false, 'accept_edits', 'crash', {
      approveScope: true,
      mixed: true,
    }),
  30_000,
);

test(
  'a file at the former directory path does not block the original pending web approval',
  () =>
    resumeWebApproval('explicit', 'web_fetch', false, 'accept_edits', 'crash', {
      replaceDirectoryWithFile: true,
      mixed: true,
    }),
  30_000,
);
