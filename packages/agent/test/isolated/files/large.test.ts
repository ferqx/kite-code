import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import { createFileTools, createWorkspaceFiles } from '../../../src/files';
import { modelReference } from '../../../src/model-reference';
import { openSqliteStore } from '../../../src/sqlite';

test('full read/write/edit and complete search retain content and hash beyond former file, match and line limits', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-full-file-')));
  const files = createWorkspaceFiles({ root });
  try {
    const content = `first needle\n${'中x'.repeat(3 * 1024 * 1024)}\nlast needle\n`;
    const written = await files.write({ path: 'large.txt', content, base: null });
    expect(written.baseline.size).toBeGreaterThan(8 * 1024 * 1024);
    expect(written.baseline.hash).toBe(createHash('sha256').update(content).digest('hex'));
    expect((await files.read('large.txt')).content).toBe(content);
    const page = await files.read('large.txt', { offset: 3 });
    expect(page.content).toBe('last needle\n');
    expect(page.baseline).toEqual(written.baseline);
    const edited = await files.edit({
      path: 'large.txt',
      base: written.baseline,
      find: content,
      replace: `${content}repaired\n`,
      occurrences: 1,
    });
    expect(readFileSync(join(root, 'large.txt'), 'utf8')).toBe(`${content}repaired\n`);
    expect(edited.baseline.hash).toBe(
      createHash('sha256').update(`${content}repaired\n`).digest('hex'),
    );
    writeFileSync(join(root, 'matches'), 'needle\n'.repeat(2001));
    writeFileSync(join(root, 'long-line'), `needle${'x'.repeat(40000)}`);
    for (let i = 0; i < 260; i++) writeFileSync(join(root, `extra-${i}`), 'needle');
    const search = await files.search({ text: 'needle' });
    expect(search.matches).toHaveLength(2264);
    expect(search.next).toBeNull();
    expect(search.matches.find((value) => value.path === 'long-line')?.content).toHaveLength(40006);
    const first = await files.search({ text: 'needle', limit: 200 });
    const second = await files.search({ text: 'needle', limit: 200, after: first.next! });
    expect(first.matches).toHaveLength(200);
    expect(second.matches).toHaveLength(200);
    expect(
      new Set([...first.matches, ...second.matches].map((value) => `${value.path}\0${value.line}`))
        .size,
    ).toBe(400);
  } finally {
    await files.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('real UnifiedExecution writes from a scoped large Artifact, reads complete Artifact body, edits atomically, and denies zero file I/O', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-large-file-core-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const files = createWorkspaceFiles({ root: workspace });
  const profile = { dataRoot: join(root, 'data'), profile: 'new' };
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(workspace).href,
  });
  await store.createSession({
    expectedStoreId,
    sessionId: 's',
    commandId: 'create',
    workspaceId: 'w',
    title: 's',
    subjectId: 'owner',
  });
  const content = `start\n${'x'.repeat(9 * 1024 * 1024)}\nend\n`;
  const source = await artifacts.publish({
    expectedStoreId,
    sessionId: 's',
    subjectId: 'owner',
    scope: { kind: 'session', id: 's' },
    refId: 'input-body',
    content: Buffer.from(content),
    mediaType: 'text/plain',
  });
  const publicSource = {
    id: source.id,
    media_type: source.mediaType,
    size: source.size,
    scope: source.scope,
  };
  const finish: ModelEvent = {
    type: 'finish',
    reason: 'stop',
    usage: { inputTokens: 1, outputTokens: 1 },
  };
  const call = (name: string, input: unknown): ModelEvent[] => [
    { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
    { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
  ];
  let writes = 0;
  const wrapped = {
    ...files,
    async write(input: Parameters<typeof files.write>[0]) {
      writes++;
      return files.write(input);
    },
  };
  const responses: ModelEvent[][] = [
    call('fixture_publish', {}),
    [{ type: 'text_delta', text: 'Published.' }, finish],
  ];
  const model = createFixedModel(responses);
  let deny = false;
  const runtime = createRuntime({
    store,
    artifacts,
    model,
    modelId: 'fixed',
    permissions: {
      async authorize(request) {
        return { allowed: request.kind === 'model' || !deny, revision: 'p1' };
      },
    },
    extensions: [
      {
        id: 'builtin.files',
        version: '2',
        apiMajor: 1,
        tools: createFileTools(wrapped).map((tool) =>
          tool.id === 'files.write'
            ? { ...tool, model: { name: 'write_file', snakeCase: true } }
            : tool,
        ),
      },
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.publish',
            version: '1',
            model: { name: 'fixture_publish' },
            description: 'Publish the original large text Artifact.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            async execute() {
              return { outcome: 'succeeded', content: 'Original body', artifactRefs: [source] };
            },
          },
        ],
      },
    ],
  });
  const run = async (commandId: string) => {
    await runtime.submitCommand({
      expectedStoreId,
      commandId,
      sessionId: 's',
      subjectId: 'owner',
      request: { kind: 'run.start', content: `New task: ${commandId}` },
    });
    const command = await runtime.waitForCommand(commandId);
    expect(command.status).toBe('applied');
    const receipt = command.receipt as { runId: string; businessCommandId?: string };
    const businessId = receipt.businessCommandId ?? command.id;
    const business = await store.getCommand(businessId);
    expect(business).toMatchObject({
      status: 'applied',
      sessionId: 's',
      rootWorkCommandId: commandId,
    });
    expect((business!.request as { content: string }).content).toBe(`New task: ${commandId}`);
    const actualRun = await store.getRun(receipt.runId);
    expect(actualRun).toMatchObject({
      status: 'completed',
      originCommandId: businessId,
      rootWorkCommandId: commandId,
    });
    const executions = (await store.listExecutions('s')).filter(
      (execution) => execution.runId === actualRun!.id,
    );
    const models = executions.filter((execution) => execution.kind === 'model');
    expect(models).toHaveLength(2);
    for (const execution of models) {
      expect(execution).toMatchObject({
        status: 'succeeded',
        originCommandId: businessId,
        rootWorkCommandId: commandId,
      });
      expect(
        model.requests
          .find((request) => request.requestId === execution.id)
          ?.messages.find((message) => message.sourceIds?.includes(businessId)),
      ).toMatchObject({ content: `New task: ${commandId}`, sourceIds: [businessId] });
    }
    for (const tool of executions.filter((execution) => execution.kind === 'tool'))
      expect(tool).toMatchObject({ originCommandId: businessId, rootWorkCommandId: commandId });
  };
  try {
    await run('publish');
    const producer = (await store.listExecutions('s')).find(
      (row) => row.definitionId === 'fixture.publish',
    )!;
    expect(producer.status).toBe('succeeded');
    const contentRef = modelReference('artifact', producer.id, 0);
    responses.push(
      call('write_file', { path: 'large.txt', content_ref: contentRef }),
      [{ type: 'text_delta', text: 'Completed.' }, finish],
      call('read_file', { path: 'large.txt' }),
      [{ type: 'text_delta', text: 'Completed.' }, finish],
      call('write_file', { path: 'denied', content_ref: contentRef }),
      [{ type: 'text_delta', text: 'Completed.' }, finish],
    );
    await run('write');
    expect(writes).toBe(1);
    expect(readFileSync(join(workspace, 'large.txt'), 'utf8')).toBe(content);
    await run('read');
    const execution = (await store.listExecutions('s')).find(
      (value) => value.definitionId === 'files.read',
    )!;
    expect(execution.status).toBe('succeeded');
    expect(execution.definitionVersion).toBe('4');
    const result = execution.result as { content: string; artifactRefs: (typeof publicSource)[] };
    const summary = JSON.parse(result.content);
    expect(summary.inlineBody).toBe(false);
    expect(summary.baseline.hash).toBe(createHash('sha256').update(content).digest('hex'));
    expect(result.artifactRefs).toHaveLength(1);
    const reference = result.artifactRefs[0]!;
    expect(
      Buffer.from(
        await artifacts.read({
          expectedStoreId,
          refId: reference.id,
          sessionId: 's',
          subjectId: 'owner',
          scope: reference.scope!,
        }),
      ).toString('utf8'),
    ).toBe(content);
    expect(
      model.requests
        .at(-1)
        ?.messages.some(
          (message) =>
            message.role === 'tool' &&
            message.content.endsWith(content) &&
            message.content.includes(summary.base_ref),
        ),
    ).toBe(true);
    responses.splice(
      6,
      0,
      call('edit_file', {
        path: 'large.txt',
        old_string: 'end\n',
        new_string: 'REPAIRED\n',
      }),
      [{ type: 'text_delta', text: 'Completed.' }, finish],
    );
    await run('edit');
    const edited = (await store.listExecutions('s')).find(
      (value) => value.definitionId === 'files.edit',
    )!;
    expect(edited.status).toBe('succeeded');
    expect(edited.definitionVersion).toBe('2');
    expect(readFileSync(join(workspace, 'large.txt'), 'utf8')).toBe(
      content.replace('end\n', 'REPAIRED\n'),
    );
    const completeSearch = await files.search({ text: 'x' });
    expect(completeSearch.matches[0]!.content).toHaveLength(9 * 1024 * 1024);
    deny = true;
    await run('denied');
    expect(writes).toBe(1);
  } finally {
    await runtime.close();
    await files.close();
    rmSync(root, { recursive: true, force: true });
  }
});
