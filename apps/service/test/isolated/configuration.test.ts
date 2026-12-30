import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import {
  createCredentialVault,
  createTemporaryCredentialBackend,
  type JsonObject,
} from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import {
  defaultConfiguration,
  ordinaryHostConfigurationDefaults,
} from '../../src/configuration-defaults';
import { launchPairedService } from '../../src/paired';
import { routeId } from '../../src/user-configuration';
import { ownedUserConfiguration } from '../fixtures/user-configuration-fixture';

function testDocument(input: {
  modelId: string;
  models: { id: string; model: string; baseURL: string }[];
  tools?: { id: string; enabled?: boolean; remove?: boolean }[];
}) {
  return JSON.stringify({
    agent: {
      ...(input.tools && {
        tools: {
          mode: 'all',
          exclude: input.tools.filter((t) => t.enabled === false || t.remove).map((t) => t.id),
        },
      }),
    },
    providers: Object.fromEntries(
      input.models.map(({ id, model, baseURL, ...rest }) => {
        const { provider: _family, credentialRef, ...entry } = rest as JsonObject;
        return [
          id,
          { type: 'openai-compatible', baseURL, credentialRef, models: { [model]: entry } },
        ];
      }),
    ),
  });
}

function reviewRequest(body: Record<string, unknown>) {
  if (Array.isArray(body.tools)) return undefined;
  const messages = body.messages as { role: string; content: string }[];
  try {
    const payload = fixtureReviewRequest(
      messages
        .slice()
        .reverse()
        .find((message) => message.role === 'user')?.content ?? '{}',
    );
    if (payload)
      return payload as {
        purpose: 'authorization_check' | 'shell_risk';
        target?: { definitionId: string; input?: { path?: string } };
      };
  } catch {
    // Session-title requests do not have a structured review payload.
  }
  return undefined;
}

const approveFileOperation = JSON.stringify({
  decision: 'approve_once',
  reason: 'The request targets the exact synthetic file used in this test.',
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function until<T>(
  read: () => Promise<T>,
  condition: (value: T) => boolean,
  deadline = Date.now() + 5000,
) {
  while (true) {
    const value = await read();
    if (condition(value)) return value;
    if (Date.now() >= deadline) throw new Error('configuration_test_deadline');
    await Bun.sleep(5);
  }
}
function fakeEndpoint(
  gated = false,
  emitToolCall = false,
  toolForRequest?: (requestNumber: number) => { name: string; arguments: string } | undefined,
) {
  const entered = gate();
  const release = gate();
  const requests: { body: Record<string, unknown>; authorization: string | null }[] = [];
  const chunk = (model: string, delta: unknown, reason: string | null = null) =>
    `data: ${JSON.stringify({ id: 'response', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push({ body, authorization: request.headers.get('authorization') });
      const model = String(body.model);
      const pause = gated && requests.length === 1;
      return new Response(
        new ReadableStream({
          async start(controller) {
            const send = (text: string) => controller.enqueue(new TextEncoder().encode(text));
            try {
              const call =
                toolForRequest?.(requests.length) ??
                (emitToolCall && requests.length === 1
                  ? { name: 'a', arguments: '{}' }
                  : undefined);
              send(
                chunk(
                  model,
                  call
                    ? {
                        role: 'assistant',
                        tool_calls: [
                          {
                            index: 0,
                            id: 'same-name',
                            type: 'function',
                            function: call,
                          },
                        ],
                      }
                    : { role: 'assistant', content: `selected:${model}` },
                ),
              );
              entered.resolve();
              if (pause) await release.promise;
              send(chunk(model, {}, call ? 'tool_calls' : 'stop'));
              send('data: [DONE]\n\n');
              controller.close();
            } catch {
              /* The client can cancel the concrete network request. */
            }
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return {
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    requests,
    entered,
    release,
    close() {
      release.resolve();
      server.stop(true);
    },
  };
}
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-config-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  privateDirectory(profile.profilePath);
  const userConfiguration = ownedUserConfiguration(join(root, 'home'));
  return {
    root,
    workspace,
    profile,
    file: userConfiguration.path,
    spawnChild: userConfiguration.spawnChild,
    projectFile: join(workspace, 'kite-agent.jsonc'),
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function approveFileRead(
  client: Awaited<ReturnType<typeof launch>>['handle']['client'],
  storeId: string,
) {
  const cards = await until(
    () => client.listInteractions('session', { storeId, state: 'pending' }),
    (result) => result.interactions.length > 0,
  );
  const card = cards.interactions[0]!;
  expect(card.kind).toBe('approval');
  expect(card.definitionId).toBe('files.read');
  await client.answerInteraction('session', card.id, {
    commandId: 'approve-read',
    expectedStoreId: storeId,
    expectedRevision: card.revision,
    answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
  });
}

test('paired host streams saved attachments through scoped read_file and rejects foreign/private targets', async () => {
  const f = fixture();
  const bytes = Buffer.from('\ufeff中文附件\r\nSAVED_ATTACHMENT_BYTES\r\n');
  let path = '';
  const requests: Record<string, unknown>[] = [];
  const reviews: unknown[] = [];
  const chunk = (delta: unknown, reason: string | null) =>
    `data: ${JSON.stringify({ id: 'saved-file', object: 'chat.completion.chunk', model: 'local', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      const review = reviewRequest(body);
      if (review) reviews.push(review.target);
      if (Array.isArray(body.tools)) requests.push(body);
      const call = Array.isArray(body.tools) && requests.length % 2 === 1;
      return new Response(
        chunk(
          call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: `read-${requests.length}`,
                    type: 'function',
                    function: { name: 'read_file', arguments: JSON.stringify({ path }) },
                  },
                ],
              }
            : { content: review ? approveFileOperation : 'Read completed' },
          null,
        ) +
          chunk({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    writeFileSync(
      f.file,
      testDocument({ modelId: 'local', models: [model('local', provider.url.href)] }),
    );
    child = await launch(f);
    const client = child.handle.client,
      expectedStoreId = child.storeId;
    const trust = await client.getWorkspaceTrust('workspace', { storeId: expectedStoreId });
    await client.setWorkspaceTrust('workspace', {
      expectedStoreId,
      commandId: 'trust-saved',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    const metadata = {
      expectedStoreId,
      id: 'saved',
      name: '附件.txt',
      mediaType: 'text/plain',
      size: String(bytes.length),
      hash: createHash('sha256').update(bytes).digest('hex'),
    };
    const file = await client.uploadInputFile(
      'session',
      metadata,
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 7));
          controller.enqueue(bytes.subarray(7));
          controller.close();
        },
      }),
    );
    path = fileURLToPath(file.uri);
    expect((await client.getInputFileImport('session', metadata.id)).state).toBe('prepared');
    const moved = join(f.root, 'moved-attachment-workspace');
    renameSync(f.workspace, moved);
    await client.startRun('session', {
      expectedStoreId,
      commandId: 'saved-read',
      kind: 'run.start',
      modelId: routeId('local', 'remote-local'),
      content: 'Read attachment',
      files: [file],
    });
    await approveFileRead(client, expectedStoreId);
    const view = await child.finished('saved-read');
    expect(view.commandRun.status).toBe('completed');
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]!.messages)).toContain('SAVED_ATTACHMENT_BYTES');
    expect((await client.getInputFileImport('session', metadata.id)).state).toBe('bound');
    expect(existsSync(f.workspace)).toBe(false);
    renameSync(moved, f.workspace);
    await client.createSession({
      expectedStoreId,
      commandId: 'create-foreign',
      sessionId: 'foreign',
      workspaceId: 'workspace',
      title: 'foreign',
    });
    await client.startRun('foreign', {
      expectedStoreId,
      commandId: 'foreign-read',
      kind: 'run.start',
      modelId: routeId('local', 'remote-local'),
      content: 'Read the same path without an attachment',
    });
    await until(
      () => client.getView('foreign'),
      (view) => view.runs.some((run) => run.originCommandId === 'foreign-read' && !run.isActive),
    );
    expect(requests).toHaveLength(4);
    expect(reviews).toEqual([]);
    expect(JSON.stringify(requests[3]!.messages)).not.toContain('SAVED_ATTACHMENT_BYTES');
    const foreignFeedback = (
      requests[3]!.messages as { role: string; tool_call_id?: string; content?: string }[]
    ).find((message) => message.role === 'tool' && message.tool_call_id === 'read-3')!;
    expect(foreignFeedback).toBeDefined();
    expect(foreignFeedback.content).toContain('outside the current conversation scope');
    expect(foreignFeedback.content).toContain('attachment made available in this conversation');
    expect(foreignFeedback.content).toContain('This request was not executed');
    expect(foreignFeedback.content).toContain('do not bypass a refusal');
    expect(foreignFeedback.content).not.toContain('input_file_scope_denied');
    const inspected = await openSqliteStore({
      dataRoot: f.profile.dataRoot,
      profile: f.profile.profile,
      mode: 'readonly',
    });
    try {
      expect(
        (await inspected.listExecutions('foreign')).find((e) => e.kind === 'tool')?.result,
      ).toMatchObject({
        details: {
          code: 'permission_denied',
          reason: 'input_file_scope_denied',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      });
    } finally {
      await inspected.close();
    }
    const released = await client.uploadInputFile(
      'foreign',
      { ...metadata, id: 'abandoned' },
      bytes,
    );
    expect((await client.releaseInputFileImport('foreign', 'abandoned')).state).toBe('released');
    expect(released.reference?.hash).toBe(file.reference?.hash);
    let mismatch: unknown;
    try {
      await client.uploadInputFile(
        'foreign',
        { ...metadata, id: 'bad', hash: 'f'.repeat(64) },
        bytes,
      );
    } catch (error) {
      mismatch = error;
    }
    expect(mismatch).toMatchObject({ code: 'input_file_content_mismatch' });
  } finally {
    await child?.handle.close();
    provider.stop(true);
    f.close();
  }
}, 60000);

test('ordinary host defaults select only available Shell and Task capabilities and preserve minimal embedding defaults', () => {
  expect(defaultConfiguration.tools).toEqual([{ id: 'ask_user' }]);
  const unavailable = ordinaryHostConfigurationDefaults(false, false).tools.map((tool) => tool.id);
  expect(unavailable).toContain('files.read');
  expect(unavailable).not.toContain('files.read_path');
  expect(unavailable).not.toContain('files.write_path');
  expect(unavailable).not.toContain('files.edit_path');
  expect(unavailable.some((id) => id.startsWith('shell.'))).toBe(false);
  expect(unavailable.some((id) => id.startsWith('task.'))).toBe(false);
  const available = ordinaryHostConfigurationDefaults(true, true).tools.map((tool) => tool.id);
  expect(available.filter((id) => id.startsWith('shell.'))).toEqual([
    'shell.execute',
    'shell.launch',
    'shell.read',
    'shell.wait',
    'shell.stop',
  ]);
  expect(available.filter((id) => id.startsWith('task.'))).toEqual([
    'task.spawn',
    'task.message',
    'task.follow_up',
    'task.events',
    'task.list',
    'task.interrupt',
  ]);
  const taskOnly = ordinaryHostConfigurationDefaults(false, true).tools.map((tool) => tool.id);
  expect(taskOnly.some((id) => id.startsWith('shell.'))).toBe(false);
  expect(taskOnly.filter((id) => id.startsWith('task.'))).toHaveLength(6);
  const shellOnly = ordinaryHostConfigurationDefaults(true, false).tools.map((tool) => tool.id);
  expect(shellOnly.some((id) => id.startsWith('task.'))).toBe(false);
  expect(shellOnly.filter((id) => id.startsWith('shell.'))).toHaveLength(5);
  for (const ids of [unavailable, available, taskOnly, shellOnly])
    expect(ids).not.toContain('execution_evidence.read');
});

test(
  'ordinary paired Auto reads and applies workspace edits without review while preserving schemas and explicit disable',
  () => pairedReadEdit(false),
  15000,
);
test(
  'same-response read then edit waits for the exact read and preserves model order',
  () => pairedReadEdit(true),
  15000,
);
async function pairedReadEdit(sameBatch: boolean) {
  const f = fixture();
  const marker = 'owned fresh-profile project source';
  writeFileSync(join(f.workspace, 'source.txt'), marker);
  const requests: Record<string, unknown>[] = [];
  const reviews: NonNullable<ReturnType<typeof reviewRequest>>[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      if (!Array.isArray(body.tools)) {
        const review = reviewRequest(body);
        if (review) reviews.push(review);
        const content =
          review?.purpose === 'shell_risk'
            ? JSON.stringify({
                risk: 'critical',
                authorization: 'unknown',
                scopeMatch: 'uncertain',
                reason: 'Unexpected file risk review invocation.',
              })
            : review?.purpose === 'authorization_check'
              ? approveFileOperation
              : 'Project read';
        const chunk = (delta: unknown, finish: string | null) =>
          `data: ${JSON.stringify({ id: 'title', object: 'chat.completion.chunk', model: 'local', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        return new Response(`${chunk({ content }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      requests.push(body);
      const tools = body.tools as {
        function: { name: string; parameters: { properties: Record<string, unknown> } };
      }[];
      const history = body.messages as { tool_calls?: { function: { name: string } }[] }[];
      const names = [
        ...tools.map((tool) => tool.function.name),
        ...history.flatMap((message) =>
          (message.tool_calls ?? []).map((tool) => tool.function.name),
        ),
      ];
      if (names.some((name) => !/^[a-zA-Z0-9_-]{1,64}$/.test(name)))
        return Response.json({ error: { message: 'invalid function name' } }, { status: 400 });
      const readTool = tools.find((tool) => tool.function.parameters.properties.offset);
      const call = requests.length <= (sameBatch ? 1 : 2);
      const calls = sameBatch ? [false, true] : [requests.length === 2];
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({ id: 'fresh-host', object: 'chat.completion.chunk', model: 'local', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(
        chunk(
          call
            ? {
                tool_calls: calls.map((edit, index) => ({
                  index,
                  id: edit ? 'edit-source' : 'read-source',
                  type: 'function',
                  function: {
                    name: edit ? 'edit_file' : readTool!.function.name,
                    arguments: JSON.stringify(
                      edit
                        ? { path: 'source.txt', old_string: 'owned', new_string: 'verified' }
                        : { path: 'source.txt', offset: 1, limit: 200 },
                    ),
                  },
                })),
              }
            : { content: 'Project read completed' },
          null,
        ) +
          chunk({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  try {
    const config = { modelId: 'local', models: [model('local', provider.url.href)] };
    writeFileSync(f.file, testDocument(config));
    child = await launch(f);
    const trust = await child.handle.client.getWorkspaceTrust('workspace', {
      storeId: child.storeId,
    });
    await child.handle.client.setWorkspaceTrust('workspace', {
      expectedStoreId: child.storeId,
      commandId: 'trust-fresh-host',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    expect(await child.run('read-project', routeId('local', 'remote-local'))).toMatchObject({
      status: 'applied',
    });
    const view = await child.finished('read-project');
    expect(view.commandRun.status).toBe('completed');
    expect(requests).toHaveLength(sameBatch ? 2 : 3);
    expect(reviews).toHaveLength(0);
    expect(
      (await child.handle.client.listInteractions('session', { storeId: child.storeId }))
        .interactions,
    ).toHaveLength(0);
    reader = await openSqliteStore({
      dataRoot: f.profile.dataRoot,
      profile: f.profile.profile,
      mode: 'readonly',
    });
    const executions = await reader.listExecutions('session');
    expect(executions.filter((row) => row.kind === 'model' && row.runId === null)).toHaveLength(0);
    expect(
      (
        ((await reader.getView('session')).runs[0]!.configuration as Record<string, unknown>)
          .snapshot as Record<string, unknown>
      ).defaultAutoReview,
    ).toBe('dangerous_shell');
    const read = executions.find((row) => row.definitionId === 'files.read')!;
    const edit = executions.find((row) => row.definitionId === 'files.edit')!;
    expect(read.input).toEqual({ path: 'source.txt', offset: 1, limit: 200 });
    expect(edit.stepId === read.stepId).toBe(sameBatch);
    expect(edit.status).toBe('succeeded');
    expect(readFileSync(join(f.workspace, 'source.txt'), 'utf8')).toBe(
      marker.replace('owned', 'verified'),
    );
    expect(edit.input).toMatchObject({
      path: 'source.txt',
      find: 'owned',
      replace: 'verified',
    });
    const savedRead = JSON.parse(String((read.result as { content: string }).content)) as {
      base_ref: string;
      baseline: { hash: string; size: number; device: string; inode: string };
    };
    expect(savedRead.baseline).toEqual({
      hash: createHash('sha256').update(marker).digest('hex'),
      size: Buffer.byteLength(marker),
      device: expect.any(String),
      inode: expect.any(String),
    });
    expect(edit.input).not.toHaveProperty('baseRef');
    expect(edit.input).not.toHaveProperty('base');
    const history = requests.at(-1)!.messages as {
      role: string;
      tool_calls?: { function: { name: string; arguments: string } }[];
    }[];
    const calls = history.flatMap((message) => message.tool_calls ?? []);
    expect(calls.map((call) => call.function.name)).toEqual(['read_file', 'edit_file']);
    expect(JSON.parse(calls[1]!.function.arguments)).toMatchObject({
      old_string: 'owned',
      new_string: 'verified',
    });
    expect(JSON.parse(calls[1]!.function.arguments)).not.toHaveProperty('base_ref');
    const declarations = (
      requests[0]!.tools as {
        function: {
          name: string;
          description: string;
          parameters: { properties: Record<string, { description?: string }> };
        };
      }[]
    ).map((tool) => tool.function);
    const files = {
      read_file: { fields: ['limit', 'offset', 'path'], hint: 'pass next_line as offset' },
      write_file: { fields: ['content', 'path'], hint: 'read the same path first' },
      edit_file: {
        fields: ['new_string', 'old_string', 'path', 'replace_all'],
        hint: 'Replace literal old_string with new_string',
      },
    };
    for (const [name, { fields, hint }] of Object.entries(files)) {
      const tool = declarations.find((entry) => entry.name === name)!;
      expect(Object.keys(tool.parameters.properties).sort()).toEqual(fields);
      expect(tool.description).toContain(hint);
      expect(tool.description).not.toMatch(
        /\b(?:start_line|max_lines|base_ref|content_ref|old_text|new_text|expected_matches)\b/,
      );
      expect(tool.description).not.toMatch(/external reads.*read-only/i);
      expect(tool.description.match(/outside workspace checkpoints/g)).toHaveLength(1);
      expect(tool.parameters.properties.path?.description).toContain(
        'including ordinary external files',
      );
    }
    const names = declarations.map((tool) => tool.name);
    const browserViews = await child.handle.client.queryExtension(
      'session',
      'builtin.browser',
      'browser.view',
      {},
    );
    expect(browserViews.length).toBeLessThanOrEqual(1);
    if (browserViews.length)
      expect(browserViews[0]!.payload).toMatchObject({
        state: 'unavailable',
        error: expect.any(String),
      });
    const expectedNames = [
      'ask_user',
      'web_fetch',
      'read_file',
      'view_images',
      'write_file',
      'edit_file',
      'spawn_agent',
      'send_agent_message',
      'follow_up_agent',
      'list_agents',
      'interrupt_agent',
      'search_tools',
      'call_tool',
      'read_mcp_result',
    ];
    expect(names).not.toContain('read_execution_evidence');

    expect(names).toHaveLength(expectedNames.length);
    expect([...names].sort()).toEqual([...expectedNames].sort());
    expect(names.every((name) => /^[a-zA-Z0-9_-]{1,64}$/.test(name))).toBe(true);
    expect(new Set(names).size).toBe(expectedNames.length);
    expect(JSON.stringify(requests[1]!.messages)).toContain(marker);
    expect(
      (
        await child.handle.client.listInteractions('session', {
          storeId: child.storeId,
          state: 'pending',
        })
      ).interactions,
    ).toHaveLength(0);
    expect(existsSync(f.projectFile)).toBe(false);

    writeFileSync(
      f.file,
      testDocument({
        ...config,
        tools: [
          { id: 'files.read', enabled: false },
          { id: 'web_fetch', remove: true },
          { id: 'task.spawn', enabled: false },
          { id: 'task.message', remove: true },
        ],
      }),
    );
    expect(await child.run('disabled-tools', routeId('local', 'remote-local'))).toMatchObject({
      status: 'applied',
    });
    await child.finished('disabled-tools');
    const nextNames = (requests.at(-1)!.tools as { function: { name: string } }[]).map(
      (tool) => tool.function.name,
    );
    const nextTools = requests.at(-1)!.tools as {
      function: { parameters: { properties: Record<string, unknown> } };
    }[];
    expect(nextNames).toEqual(names);
    expect(nextTools).toEqual(requests[0]!.tools as typeof nextTools);
  } finally {
    await reader?.close();
    await child?.handle.close();
    provider.stop(true);
    f.close();
  }
}
const model = (id: string, baseURL: string, extras: JsonObject = {}) => ({
  id,
  provider: 'compatible',
  model: `remote-${id}`,
  baseURL,
  ...extras,
});
async function launch(
  f: ReturnType<typeof fixture>,
  injected = false,
  hostConfiguration?: JsonObject,
) {
  const handle = await launchPairedService({
    entrypoint: join(
      import.meta.dir,
      injected ? '../fixtures/configured-child.ts' : '../../src/main.ts',
    ),
    profile: f.profile,
    spawnChild: f.spawnChild,
    instanceId: 'configured',
    buildId: 'configuration-test',
    apiMajor: 1,
    requiredCapabilities: ['commands', 'history'],
    hostConfiguration,
  });
  const storeId = handle.client.serverInfo!.storeId!;
  try {
    await handle.client.createWorkspace({
      expectedStoreId: storeId,
      id: 'workspace',
      rootUri: pathToFileURL(f.workspace).href,
      name: 'Configured',
    });
    await handle.client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 'session',
      workspaceId: 'workspace',
      title: 'Configured',
    });
  } catch (error) {
    await handle.close();
    throw error;
  }
  return {
    handle,
    storeId,
    async run(commandId: string, modelId?: string) {
      await handle.client.startRun('session', {
        expectedStoreId: storeId,
        commandId,
        kind: 'run.start',
        // Each configuration probe deliberately starts independent work.
        content: 'New task: Harmless test',
        ...(modelId ? { modelId } : {}),
      });
      return until(
        () => handle.client.getCommand(commandId),
        (command) => command.status === 'rejected' || command.status === 'applied',
      );
    },
    async finished(commandId: string, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      const command = await until(
        () => handle.client.getCommand(commandId),
        (command) =>
          command.status === 'applied' &&
          typeof (command.receipt as { runId?: string } | null)?.runId === 'string',
        deadline,
      );
      const receipt = command.receipt as { runId: string };
      await until(
        () => handle.client.getRun(receipt.runId),
        (run) => !run.isActive,
        deadline,
      );
      // Poll the exact Run; reading full messages/executions every 5ms creates
      // observer load in the very lifecycle this fixture is trying to verify.
      const view = await handle.client.getView('session');
      const commandRun = view.runs.find((run) => run.id === receipt.runId)!;
      expect(commandRun.originCommandId).toBe(commandId);
      return { ...view, commandRun };
    },
  };
}

test('a degraded first turn does not freeze the reduced tool list after workspace recovery', async () => {
  const f = fixture();
  const upstream = fakeEndpoint(false, false, (number) =>
    number === 2
      ? {
          name: 'edit_file',
          arguments: JSON.stringify({
            path: 'restore.txt',
            old_string: 'before',
            new_string: 'after',
          }),
        }
      : undefined,
  );
  writeFileSync(join(f.workspace, 'restore.txt'), 'before');
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    writeFileSync(
      f.file,
      testDocument({ models: [model('chat', upstream.baseURL)], modelId: 'chat' }),
    );
    child = await launch(f);
    const client = child.handle.client;
    const trust = await client.getWorkspaceTrust('workspace', { storeId: child.storeId });
    await client.setWorkspaceTrust('workspace', {
      expectedStoreId: child.storeId,
      commandId: 'trust-before-move',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    const moved = join(f.root, 'moved');
    renameSync(f.workspace, moved);
    await child.run('first-missing', routeId('chat', 'remote-chat'));
    expect((await child.finished('first-missing')).commandRun.status).toBe('completed');
    renameSync(moved, f.workspace);
    for (const command of ['restored', 'continued']) {
      await child.handle.close();
      child = undefined;
      child = await launch(f);
      await child.run(command);
      expect((await child.finished(command)).commandRun.status).toBe('completed');
    }
    const names = upstream.requests.map(({ body }) =>
      (body.tools as { function: { name: string } }[]).map(({ function: tool }) => tool.name),
    );
    expect(names[0]).not.toContain('edit_file');
    expect(names[1]).toContain('edit_file');
    expect(names[2]).toEqual(names[1]);
    expect(names[3]).toEqual(names[1]);
    expect(readFileSync(join(f.workspace, 'restore.txt'), 'utf8')).toBe('after');
  } finally {
    await child?.handle.close();
    upstream.close();
    f.close();
  }
}, 20_000);

test('an existing session completes a turn after its workspace moves, then uses the restored root', async () => {
  const f = fixture();
  const upstream = fakeEndpoint(false, false, (number) =>
    number === 2
      ? {
          name: 'ask_user',
          arguments: JSON.stringify({ questions: [{ question: 'Which sample?' }] }),
        }
      : undefined,
  );
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    writeFileSync(
      f.file,
      testDocument({ models: [model('chat', upstream.baseURL)], modelId: 'chat' }),
    );
    child = await launch(f);
    const client = child.handle.client;
    const trust = await client.getWorkspaceTrust('workspace', { storeId: child.storeId });
    await client.setWorkspaceTrust('workspace', {
      expectedStoreId: child.storeId,
      commandId: 'trust-before-move',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    await child.run('before-move', routeId('chat', 'remote-chat'));
    const first = await child.finished('before-move');
    expect(first.commandRun.status).toBe('completed');
    const moved = join(f.root, 'moved');
    renameSync(f.workspace, moved);
    await child.run('while-missing');
    const asked = await child.finished('while-missing');
    expect(asked.commandRun.status).toBe('completed');
    const card = (
      await client.listInteractions('session', { storeId: child.storeId })
    ).interactions.find((item) => item.state === 'pending')!;
    expect(card).toMatchObject({
      kind: 'question',
      definitionId: 'ask_user',
      runId: asked.commandRun.id,
    });
    const answer = await client.answerInteraction('session', card.id, {
      expectedStoreId: child.storeId,
      commandId: 'answer-while-missing',
      expectedRevision: card.revision,
      answer: { kind: 'question', answers: { q1: { text: 'North' } } },
    });
    const delivery = (answer.receipt as { deliveryCommandId: string }).deliveryCommandId;
    const delivered = await child.finished(delivery);
    expect(delivered.messages.filter((m) => m.inputKind === 'interaction.answer')).toHaveLength(1);
    const missing = await child.finished('while-missing');
    expect(missing.commandRun).toMatchObject({
      sessionId: 'session',
      status: 'completed',
      configuration: {
        tools: expect.arrayContaining([expect.objectContaining({ id: 'ask_user' })]),
        snapshot: { workspaceUnavailable: true },
      },
    });
    expect(
      missing.messages
        .filter(({ role, content }) => role === 'assistant' && content)
        .map(({ content }) => content),
    ).toEqual(['selected:remote-chat', 'selected:remote-chat', 'selected:remote-chat']);
    expect(missing.executions.find((item) => item.id === card.executionId)?.status).toBe(
      'succeeded',
    );
    expect(existsSync(f.workspace)).toBe(false);
    const original = missing.messages.find(
      ({ role, runId }) => role === 'user' && runId === missing.commandRun.id,
    )!;
    await child.handle.client.startRun('session', {
      expectedStoreId: child.storeId,
      commandId: 'edit-while-missing',
      kind: 'run.start',
      modelId: routeId('chat', 'remote-chat'),
      content: 'Revised question while the directory is missing',
      edit: {
        messageId: original.id,
        seq: original.seq,
        expectedContextSelectionId: missing.session.contextSelectionId,
        expectedHighWaterSeq: missing.session.nextSeq,
      },
    });
    const edited = await child.finished('edit-while-missing');
    expect(edited.commandRun).toMatchObject({
      sessionId: 'session',
      status: 'completed',
      configuration: {
        tools: expect.arrayContaining([expect.objectContaining({ id: 'ask_user' })]),
        snapshot: { workspaceUnavailable: true },
      },
    });
    expect(edited.messages.map(({ id }) => id)).toContain(first.messages.at(-1)!.id);
    expect(edited.messages.map(({ runId }) => runId)).not.toContain(missing.commandRun.id);
    expect(edited.messages.slice(-2).map(({ content }) => content)).toEqual([
      'Revised question while the directory is missing',
      'selected:remote-chat',
    ]);
    expect(existsSync(f.workspace)).toBe(false);
    renameSync(moved, f.workspace);
    await child.run('after-restore');
    const restored = await child.finished('after-restore');
    expect(restored.commandRun.status).toBe('completed');
    expect(restored.commandRun.configuration).not.toMatchObject({
      snapshot: { workspaceUnavailable: true },
    });
    expect(upstream.requests).toHaveLength(6);
    const names = upstream.requests.map(({ body }) =>
      (body.tools as { function: { name: string } }[]).map(({ function: tool }) => tool.name),
    );
    expect(names[1]).toEqual(['ask_user', 'read_file', 'view_images', 'web_fetch']);
    expect(names[2]).toEqual(names[1]);
    expect(names[3]).toEqual(names[1]);
    expect(names[0]).toContain('read_file');
    expect(names[4]).toEqual(names[1]);
    expect(names[5]).toEqual(names[0]);
  } finally {
    await child?.handle.close();
    upstream.close();
    f.close();
  }
}, 20_000);

test('actual paired production Service binds per-Run route/options and immutable persisted snapshots while an old stream continues', async () => {
  const f = fixture();
  const endpoint = fakeEndpoint(true);
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  try {
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'a',
        models: [
          model('a', endpoint.baseURL, {
            options: { temperature: 0.1, topP: 0.8, maxOutputTokens: 17, reasoningEffort: 'low' },
          }),
          model('b', endpoint.baseURL, { options: { temperature: 0.5 } }),
        ],
      }),
    );
    child = await launch(f);
    reader = await openSqliteStore({
      dataRoot: f.profile.dataRoot,
      profile: f.profile.profile,
      mode: 'readonly',
    });
    expect(await child.run('old', routeId('a', 'remote-a'))).toMatchObject({ status: 'applied' });
    await until(
      () => Promise.resolve(endpoint.requests.length),
      (count) => count === 1,
    );
    await endpoint.entered.promise;
    const oldRun = (await reader.getView('session')).runs[0]!;
    const snapshotBefore = JSON.stringify(oldRun.configuration);
    expect(endpoint.requests[0]!.body).toMatchObject({
      model: 'remote-a',
      temperature: 0.1,
      top_p: 0.8,
      max_tokens: 17,
      reasoning_effort: 'low',
    });
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'b',
        models: [
          model('b', endpoint.baseURL, {
            options: { temperature: 0.75, topP: 0.4, maxOutputTokens: 23, reasoningEffort: 'high' },
          }),
        ],
      }),
    );
    await child.handle.client.startRun('session', {
      expectedStoreId: child.storeId,
      commandId: 'new',
      kind: 'run.start',
      modelId: routeId('b', 'remote-b'),
      content: 'New task: New configured request',
    });
    expect(endpoint.requests).toHaveLength(1);
    endpoint.release.resolve();
    await child.finished('old');
    await child.finished('new');
    expect(endpoint.requests.map((request) => request.body.model)).toEqual([
      'remote-a',
      'remote-b',
    ]);
    expect(endpoint.requests[1]!.body).toMatchObject({
      temperature: 0.75,
      top_p: 0.4,
      max_tokens: 23,
      reasoning_effort: 'high',
    });
    expect(JSON.stringify((await reader.getRun(oldRun.id))!.configuration)).toBe(snapshotBefore);
    const runs = (await reader.getView('session')).runs;
    expect(runs[0]!.configuration).toMatchObject({
      modelId: routeId('a', 'remote-a'),
      snapshot: {
        configuration: {
          models: expect.arrayContaining([
            expect.objectContaining({
              id: routeId('a', 'remote-a'),
              provider: 'compatible',
              model: 'remote-a',
              options: { temperature: 0.1, topP: 0.8, maxOutputTokens: 17, reasoningEffort: 'low' },
            }),
          ]),
        },
      },
    });
    expect(runs[1]!.configuration).toMatchObject({ modelId: routeId('b', 'remote-b') });
    expect(JSON.stringify(runs[1]!.configuration)).not.toBe(snapshotBefore);
    const calls = await child.handle.client.listModelInputs('session');
    expect(calls.items).toHaveLength(2);
    for (const call of calls.items) {
      const recorded = await child.handle.client.getModelInput('session', call.executionId);
      expect(recorded.confirmation).toBe('succeeded');
      expect(recorded.metadata).toMatchObject({
        adapter: {
          availability: 'available',
          settings: {
            reasoningEffort: recorded.request.modelId === routeId('a', 'remote-a') ? 'low' : 'high',
          },
        },
      });
    }
    expect(endpoint.requests).toHaveLength(2);
  } finally {
    endpoint.close();
    await reader?.close();
    await child?.handle.close();
    f.close();
  }
}, 20000);

test('per-Run trusted explicit options override user models while project models are ignored in actual Provider input', async () => {
  const f = fixture();
  const endpoint = fakeEndpoint();
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'a',
        models: [
          model('a', endpoint.baseURL, { options: { temperature: 0.1, maxOutputTokens: 11 } }),
        ],
      }),
    );
    writeFileSync(
      f.projectFile,
      JSON.stringify({ models: [{ id: 'a', options: { temperature: 0.2, topP: 0.3 } }] }),
    );
    child = await launch(f, false, {
      configuration: {
        models: [
          {
            id: routeId('a', 'remote-a'),
            options: { temperature: 0.4, topP: 0.6, maxOutputTokens: 19 },
          },
        ],
      },
    });
    await child.run('layers', routeId('a', 'remote-a'));
    await child.finished('layers');
    expect(endpoint.requests).toHaveLength(1);
    expect(endpoint.requests[0]!.body).toMatchObject({
      model: 'remote-a',
      temperature: 0.4,
      top_p: 0.6,
      max_tokens: 19,
    });
  } finally {
    endpoint.close();
    await child?.handle.close();
    f.close();
  }
}, 15000);

test('missing/bad/disabled/unknown/unsupported model configuration rejects only that Run without bootstrap/history/cancel fallback', async () => {
  const f = fixture();
  const endpoint = fakeEndpoint();
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    child = await launch(f);
    expect(child.handle.bootstrap.dataAvailability).toBe('available');
    expect(await child.run('absent')).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'model_selection_required' },
    });
    writeFileSync(f.file, '{ malformed');
    expect(await child.run('broken')).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'invalid_jsonc' },
    });
    expect((await child.handle.client.getView('session')).runs).toHaveLength(0);
    writeFileSync(
      f.file,
      testDocument({ modelId: 'a', models: [model('a', endpoint.baseURL, { enabled: false })] }),
    );
    expect(await child.run('disabled', routeId('a', 'remote-a'))).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'model_unavailable' },
    });
    writeFileSync(f.file, testDocument({ modelId: 'a', models: [model('a', endpoint.baseURL)] }));
    expect(await child.run('unknown', 'not-registered')).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'model_unavailable' },
    });
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'a',
        models: [model('a', endpoint.baseURL, { options: { arbitraryProviderOption: true } })],
      }),
    );
    expect(await child.run('unsupported', routeId('a', 'remote-a'))).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'invalid_configuration' },
    });
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'a',
        models: [
          model('a', endpoint.baseURL, {
            options: { reasoningEffort: 'unrecognized' },
          }),
        ],
      }),
    );
    expect(await child.run('invalid-effort', routeId('a', 'remote-a'))).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'invalid_configuration' },
    });
    expect(endpoint.requests).toHaveLength(0);
    expect((await child.handle.client.getView('session')).executions).toHaveLength(0);
    const cancelled = await child.handle.client.cancelCommand('session', {
      expectedStoreId: child.storeId,
      commandId: 'cancel-broken',
      kind: 'command.cancel',
      targetCommandId: 'broken',
    });
    expect(cancelled.status).toBe('applied');
    writeFileSync(f.file, testDocument({ modelId: 'a', models: [model('a', endpoint.baseURL)] }));
    await child.run('repaired', routeId('a', 'remote-a'));
    await child.finished('repaired');
    expect(endpoint.requests).toHaveLength(1);
  } finally {
    endpoint.close();
    await child?.handle.close();
    f.close();
  }
}, 20000);

test('explicit temporary credentials remain private and a lost reference refuses a new Run while history and cancellation stay available', async () => {
  const f = fixture();
  const endpoint = fakeEndpoint(true);
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    const ref = 'credential:11111111-1111-4111-8111-111111111111';
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'a',
        models: [model('a', endpoint.baseURL, { credentialRef: ref })],
      }),
    );
    child = await launch(f, true);
    await child.run('credential-ok', routeId('a', 'remote-a'));
    await endpoint.entered.promise;
    expect(endpoint.requests[0]!.authorization).toBe('Bearer local-fixture-secret');
    expect(JSON.stringify(await child.handle.client.getView('session'))).not.toContain(
      'local-fixture-secret',
    );
    const lost = await createCredentialVault({ backend: createTemporaryCredentialBackend() }).put(
      'parent-only-credential',
    );
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'a',
        models: [model('a', endpoint.baseURL, { credentialRef: lost.id })],
      }),
    );
    await child.handle.client.cancelCommand('session', {
      expectedStoreId: child.storeId,
      commandId: 'cancel-live-with-lost-config',
      kind: 'command.cancel',
      targetCommandId: 'credential-ok',
    });
    const stopped = await child.finished('credential-ok');
    expect(stopped.runs[0]!.status).toBe('cancelled');
    expect(await child.run('lost')).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'credential_unavailable' },
    });
    expect((await child.handle.client.getView('session')).runs).toHaveLength(1);
    expect(endpoint.requests).toHaveLength(1);
    expect(JSON.stringify(child.handle.diagnostics)).not.toContain('local-fixture-secret');
    await child.handle.client.cancelCommand('session', {
      expectedStoreId: child.storeId,
      commandId: 'cancel-lost',
      kind: 'command.cancel',
      targetCommandId: 'lost',
    });
  } finally {
    endpoint.close();
    await child?.handle.close();
    f.close();
  }
}, 20000);

test('default permissions admit Model kind and deny an actual registered Tool with the same model id spelling', async () => {
  const f = fixture();
  const endpoint = fakeEndpoint(false, true);
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  try {
    writeFileSync(
      f.file,
      testDocument({
        modelId: 'a',
        models: [model('a', endpoint.baseURL)],
        tools: [{ id: 'a', enabled: true }],
      }),
    );
    child = await launch(f, true, { configuration: { tools: [{ id: 'a' }] } });
    await child.run('typed-auth', routeId('a', 'remote-a'));
    await child.finished('typed-auth');
    reader = await openSqliteStore({
      dataRoot: f.profile.dataRoot,
      profile: f.profile.profile,
      mode: 'readonly',
    });
    const view = await reader.getView('session');
    expect(endpoint.requests).toHaveLength(2);
    expect(view.runs[0]!.status).toBe('completed');
    expect(view.executions.find((execution) => execution.kind === 'tool')).toMatchObject({
      definitionId: 'a',
      status: 'failed',
      result: { details: { code: 'permission_denied', adapterAttempted: false } },
    });
    expect(existsSync(join(f.profile.profilePath, 'tool-ledger'))).toBe(false);
  } finally {
    endpoint.close();
    await reader?.close();
    await child?.handle.close();
    f.close();
  }
}, 15000);

test('explicit recovery resolver preserves the persisted model selection and refuses changed configuration before credentials or Provider', async () => {
  const f = fixture();
  const endpoint = fakeEndpoint();
  const allProxyKeys = ['ALL_PROXY', 'all_proxy'] as const;
  const originalAllProxy = allProxyKeys.map((key) => [key, process.env[key]] as const);
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let recoveryRuntime: ReturnType<typeof createRuntime> | undefined;
  let binding:
    | Awaited<
        ReturnType<
          NonNullable<
            ReturnType<typeof createDefaultProcessConfiguration>['resolveRecoveryRunConfiguration']
          >
        >
      >
    | undefined;
  let credentialReads = 0;
  const original = {
    modelId: 'a',
    models: [model('a', endpoint.baseURL), model('b', endpoint.baseURL)],
  };
  try {
    // Paired hosts inherit HTTP(S)/NO_PROXY only. Match that exact environment
    // when the embedded recovery host freezes its own model transport.
    for (const key of allProxyKeys) delete process.env[key];
    writeFileSync(f.file, testDocument(original));
    // Both sides use the same explicit embedded host; ordinary process hosts
    // additionally select native tools and require their exact assets on recovery.
    child = await launch(f, true);
    await child.run('original-recovery-source', routeId('a', 'remote-a'));
    await child.finished('original-recovery-source');
    await child.handle.close();
    child = undefined;
    reader = await openSqliteStore({
      dataRoot: f.profile.dataRoot,
      profile: f.profile.profile,
      mode: 'readonly',
    });
    const run = (await reader.getView('session')).runs[0]!;
    const command = (await reader.getCommand(run.originCommandId))!;
    const session = (await reader.getSession(run.sessionId))!;
    const workspace = (await reader.getWorkspace(session.workspaceId))!;
    expect(run.status).toBe('completed');
    expect(endpoint.requests).toHaveLength(1);
    const host = createDefaultProcessConfiguration({
      userConfigurationPath: f.file,
      profile: f.profile,
      credentialBackend: {
        kind: 'temporary',
        put: async () => {},
        remove: async () => {},
        resolve: async () => {
          credentialReads++;
          return 'fixture-secret';
        },
      },
    });
    // Reproduce source provenance against the actual cold Store, as the process assembler does.
    recoveryRuntime = createRuntime({ store: reader, permissions: host.permissions! });
    host.permissionManagement?.(recoveryRuntime);
    const input = { run, command, session, workspace, signal: new AbortController().signal };
    writeFileSync(f.file, testDocument({ ...original, modelId: 'b' }));
    binding = await host.resolveRecoveryRunConfiguration!(input);
    expect(binding.modelId).toBe(routeId('a', 'remote-a'));
    const saved = run.configuration as {
      snapshot: { digest: string; skillSelection: unknown; modelTransport: { digest: string } };
    };
    expect(binding.snapshot).toMatchObject({
      digest: saved.snapshot.digest,
      modelTransport: saved.snapshot.modelTransport,
      skillSelection: saved.snapshot.skillSelection,
      planning: {
        binding: {
          readOnlyDefinitions: expect.arrayContaining([
            { kind: 'tool', definitionId: 'ask_user', definitionVersion: '1' },
          ]),
          tools: expect.arrayContaining([
            {
              extensionId: 'builtin.ask-user',
              extensionVersion: '1',
              definitionId: 'ask_user',
              definitionVersion: '1',
            },
          ]),
        },
      },
    });
    expect(endpoint.requests).toHaveLength(1);
    expect(credentialReads).toBe(0);
    await binding.dispose?.();
    binding = undefined;
    writeFileSync(
      f.file,
      testDocument({
        ...original,
        models: [
          model('a', endpoint.baseURL, {
            credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
            options: { reasoningEffort: 'high' },
          }),
          model('b', endpoint.baseURL),
        ],
      }),
    );
    await expect(host.resolveRecoveryRunConfiguration!(input)).rejects.toMatchObject({
      code: 'recovery_configuration_changed',
    });
    expect(credentialReads).toBe(0);
    expect(endpoint.requests).toHaveLength(1);
    writeFileSync(f.file, testDocument(original));
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      host.resolveRecoveryRunConfiguration!({ ...input, signal: aborted.signal }),
    ).rejects.toBeDefined();
    expect(endpoint.requests).toHaveLength(1);
    expect(credentialReads).toBe(0);
  } finally {
    for (const [key, value] of originalAllProxy) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await binding?.dispose?.();
    if (recoveryRuntime) await recoveryRuntime.close();
    else await reader?.close();
    await child?.handle.close();
    endpoint.close();
    f.close();
  }
}, 15000);

test('user provider Responses protocol reaches the real runtime endpoint and never falls back on failure', async () => {
  const f = fixture();
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  let fail = false;
  writeFileSync(join(f.workspace, 'responses-source.txt'), 'Responses tool result marker');
  const event = (type: string, value: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      requests.push({
        path: new URL(request.url).pathname,
        body: (await request.json()) as Record<string, unknown>,
      });
      if (fail)
        return Response.json(
          { error: { message: 'fixture rejection' } },
          { status: requests.length === 8 ? 402 : 400 },
        );
      if (requests.length === 1) {
        const reasoning = {
          type: 'reasoning',
          id: 'rs_service',
          encrypted_content: 'owned-encrypted-reasoning',
        };
        const call = {
          type: 'function_call',
          id: 'fc_service',
          call_id: 'call_service',
          name: 'read_file',
          arguments: JSON.stringify({ path: 'responses-source.txt' }),
          status: 'completed',
        };
        return new Response(
          event('response.created', {
            response: { id: 'resp_tool', created_at: 1, model: 'same-name' },
          }) +
            event('response.output_item.added', { output_index: 0, item: reasoning }) +
            event('response.reasoning_summary_text.delta', {
              item_id: reasoning.id,
              summary_index: 0,
              delta: 'Read file',
            }) +
            event('response.output_item.done', { output_index: 0, item: reasoning }) +
            event('response.output_item.added', {
              output_index: 1,
              item: { ...call, arguments: '' },
            }) +
            event('response.function_call_arguments.delta', {
              output_index: 1,
              item_id: call.id,
              delta: call.arguments,
            }) +
            event('response.output_item.done', { output_index: 1, item: call }) +
            event('response.completed', {
              response: { usage: { input_tokens: 5, output_tokens: 3 } },
            }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return new Response(
        event('response.created', {
          response: { id: 'resp_service', created_at: 1, model: 'same-name' },
        }) +
          event('response.output_item.added', {
            output_index: 0,
            item: { type: 'message', id: 'msg_service' },
          }) +
          event('response.output_text.delta', {
            item_id: 'msg_service',
            delta: 'Responses configured',
          }) +
          event('response.output_item.done', {
            output_index: 0,
            item: { type: 'message', id: 'msg_service' },
          }) +
          event('response.completed', {
            response: { usage: { input_tokens: 5, output_tokens: 3 } },
          }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    writeFileSync(
      f.file,
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            protocol: 'responses',
            baseURL: `${provider.url.href}v1`,
            models: { 'same-name': {} },
          },
        },
      }),
    );
    child = await launch(f);
    const trust = await child.handle.client.getWorkspaceTrust('workspace', {
      storeId: child.storeId,
    });
    await child.handle.client.setWorkspaceTrust('workspace', {
      expectedStoreId: child.storeId,
      commandId: 'trust-responses-workspace',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    expect(await child.run('responses-success', routeId('local', 'same-name'))).toMatchObject({
      status: 'applied',
    });
    const view = await child.finished('responses-success');
    expect(view.commandRun.status).toBe('completed');
    expect(requests.map((request) => request.path)).toEqual(['/v1/responses', '/v1/responses']);
    expect(requests[1]!.body.input).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'reasoning',
          id: 'rs_service',
          encrypted_content: 'owned-encrypted-reasoning',
        }),
        expect.objectContaining({
          type: 'function_call',
          call_id: 'call_service',
          name: 'read_file',
        }),
        expect.objectContaining({
          type: 'function_call_output',
          call_id: 'call_service',
          output: expect.stringContaining('Responses tool result marker'),
        }),
      ]),
    );
    expect(requests[1]!.body.previous_response_id).toBeUndefined();
    expect(requests[0]!.body).toMatchObject({ model: 'same-name', store: false });
    expect(requests[0]!.body.input).toBeArray();
    const inputs = await child.handle.client.listModelInputs('session');
    expect(inputs.items).toHaveLength(2);
    // Exercise the real client schema + canonical body hash verifier after redaction.
    const inspected = await child.handle.client.getModelInput(
      'session',
      inputs.items.at(-1)!.executionId,
    );
    expect(inspected.request.messages.some((message) => message.role === 'tool')).toBe(true);
    expect(JSON.stringify(inspected)).not.toContain('owned-encrypted-reasoning');
    fail = true;
    expect(await child.run('responses-failure')).toMatchObject({ status: 'applied' });
    const failed = await child.finished('responses-failure', 35_000);
    expect(failed.commandRun.status).toBe('failed');
    expect(failed.commandRun.reason).toBe('model_payment_required');
    // The fifth reconnection returns a definitive payment refusal and ends the Run.
    expect(requests.map((request) => request.path)).toEqual(Array(8).fill('/v1/responses'));
    const failedAttempts = failed.executions.filter(
      (execution) => execution.runId === failed.commandRun.id && execution.kind === 'model',
    );
    expect(failedAttempts).toHaveLength(6);
    expect(new Set(failedAttempts.map((execution) => execution.id)).size).toBe(6);
    expect(failedAttempts.every((execution) => execution.status === 'failed')).toBe(true);
  } finally {
    await child?.handle.close();
    provider.stop(true);
    f.close();
  }
}, 45_000);

test('ordinary paired host reads an external user-file reference through the unified read_file tool without external project instructions', async () => {
  const f = fixture();
  const path = join(f.root, '外部 附件 [一].ini');
  const marker = 'EXTERNAL_ATTACHMENT_READ_VERIFIED';
  writeFileSync(path, `[fixture]\r\nmarker=${marker}\r\n`);
  writeFileSync(join(f.root, 'AGENTS.md'), 'OUTSIDE_PROJECT_INSTRUCTIONS_MUST_NOT_BE_CAPTURED');
  const requests: Record<string, unknown>[] = [];
  const reviews: ReturnType<typeof reviewRequest>[] = [];
  const chunk = (delta: unknown, reason: string | null) =>
    `data: ${JSON.stringify({ id: 'external-read', object: 'chat.completion.chunk', model: 'local', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      const review = reviewRequest(body);
      if (review) {
        expect(JSON.stringify(body.messages)).not.toContain(marker);
        reviews.push(review);
      }
      if (Array.isArray(body.tools)) requests.push(body);
      const call = Array.isArray(body.tools) && requests.length === 1;
      return new Response(
        chunk(
          call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: 'external',
                    type: 'function',
                    function: { name: 'read_file', arguments: JSON.stringify({ path }) },
                  },
                ],
              }
            : { content: review ? approveFileOperation : 'External read finished' },
          null,
        ) +
          chunk({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  let child: Awaited<ReturnType<typeof launch>> | undefined;
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  try {
    writeFileSync(
      f.file,
      testDocument({ modelId: 'local', models: [model('local', provider.url.href)] }),
    );
    child = await launch(f);
    const client = child.handle.client,
      storeId = child.storeId;
    const trust = await client.getWorkspaceTrust('workspace', { storeId });
    await client.setWorkspaceTrust('workspace', {
      expectedStoreId: storeId,
      commandId: 'trust-external',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    const mode = await client.getPermissionMode('session', { storeId });
    expect(
      (
        await client.setPermissionMode('session', {
          expectedStoreId: storeId,
          commandId: 'require-external-read-approval',
          mode: 'accept_edits',
          makeDefault: false,
          ifRevision: mode.revision,
          ifDefaultRevision: mode.defaultRevision,
        })
      ).state,
    ).toBe('applied');
    await child.run('read-external', routeId('local', 'remote-local'));
    await approveFileRead(client, storeId);
    const view = await child.finished('read-external');
    expect(view.runs.find((run) => run.originCommandId === 'read-external')?.status).toBe(
      'completed',
    );
    expect(requests).toHaveLength(2);
    expect(reviews).toEqual([]);
    const names = (requests[0]!.tools as { function: { name: string } }[]).map(
      (tool) => tool.function.name,
    );
    expect(names).toContain('read_file');
    expect(names).not.toContain('write_user_file');
    expect(names).not.toContain('edit_user_file');
    expect(JSON.stringify(requests[1]!.messages)).toContain(marker);
    expect(JSON.stringify(requests)).not.toContain(
      'OUTSIDE_PROJECT_INSTRUCTIONS_MUST_NOT_BE_CAPTURED',
    );
    expect(JSON.stringify(requests)).not.toContain('context_source_unavailable');
    reader = await openSqliteStore({
      dataRoot: f.profile.dataRoot,
      profile: f.profile.profile,
      mode: 'readonly',
    });
    const executions = await reader.listExecutions('session');
    const read = executions.find((row) => row.definitionId === 'files.read')!;
    expect(read.status).toBe('succeeded');
    expect(read.authorization?.human?.interactionId).toBeTruthy();
    expect(read.input).toEqual({ path });
    expect(read.result).toMatchObject({ outcome: 'succeeded' });
    expect(JSON.parse(String((read.result as { content: string }).content))).toMatchObject({
      path,
      content: `[fixture]\r\nmarker=${marker}\r\n`,
    });
    expect(
      (await client.listInteractions('session', { storeId, state: 'pending' })).interactions,
    ).toHaveLength(0);
  } finally {
    await reader?.close();
    await child?.handle.close();
    provider.stop(true);
    f.close();
  }
}, 15000);

test('ordinary Office skill readers depend on Shell, not browser availability, and are unique', () => {
  for (const browserAllowed of [false, true]) {
    for (const unifiedBrowser of [false, true]) {
      const ids = ordinaryHostConfigurationDefaults(
        true,
        false,
        browserAllowed,
        unifiedBrowser,
      ).tools.map((tool) => tool.id);
      expect(ids.filter((id) => id === 'skills.load')).toHaveLength(1);
      expect(ids).not.toContain('skills.resource');
      expect(new Set(ids).size).toBe(ids.length);
    }
  }
  const none = ordinaryHostConfigurationDefaults(false, false, false, true).tools.map(
    (tool) => tool.id,
  );
  expect(none).not.toContain('skills.load');
  expect(none).not.toContain('skills.resource');
  const browser = ordinaryHostConfigurationDefaults(false, false, true, true).tools.map(
    (tool) => tool.id,
  );
  expect(browser.filter((id) => id === 'skills.load')).toHaveLength(1);
});
