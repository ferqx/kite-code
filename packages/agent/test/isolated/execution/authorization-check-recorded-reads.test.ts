import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { realpathSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { directoryLink, temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import type { Extension, ToolResult } from '../../../src/extensions';
import { createPermissionPolicy } from '../../../src/permissions';
import { createPermissionCheckContextReader } from '../../../src/permissions/check-context';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage/types';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (id: string, name: string, input: Json): ModelEvent[] => [
  { type: 'tool_call', id, name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];
async function fixture(
  options: { large?: boolean; trusted?: boolean; aliasWorkspace?: boolean } = {},
) {
  const root = temporaryDirectory('kite-review-file-evidence-');
  const canonicalRoot = realpathSync(root);
  const workspaceRoot = options.aliasWorkspace ? join(root, 'workspace-alias') : root;
  if (options.aliasWorkspace) directoryLink(canonicalRoot, workspaceRoot);
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  let runtime!: ReturnType<typeof createRuntime>,
    reviews = 0,
    effects = 0;
  const reviewInputs: ModelRequest[] = [];
  const artifactBody = options.large
    ? `${'Z'.repeat(1024 * 1024 + 3)}\n`
    : 'tiny exact artifact page\n';
  const ordinary = createFixedModel([
    call('job', 'files.read', { path: 'job.json' }),
    call('script', 'files.read', { path: 'validate.sh' }),
    call('unrelated', 'files.read', { path: 'unrelated.txt' }),
    call('artifact', 'files.read', { path: 'large.txt' }),
    call('execute', 'shell.execute', { command: './validate.sh', key: 'registered-validator' }),
    [finish],
  ]);
  const fileExtension: Extension = {
    id: options.trusted === false ? 'other-extension' : 'builtin.files',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: 'files.read',
        version: '4',
        description: 'Synthetic exact Files text read result',
        inputSchema: { type: 'object' },
        async execute(input, context): Promise<ToolResult> {
          const path = String((input as { path: string }).path);
          const text =
            path === 'job.json'
              ? '{"validator":"./validate.sh","fallback":"result.json"}\n'
              : path === 'validate.sh'
                ? '#!/bin/sh\nprintf validated\n'
                : path === 'large.txt'
                  ? artifactBody
                  : 'UNRELATED_FILE_MUST_NOT_ENTER_REVIEW\n';
          const metadata = {
            path,
            baseline: {
              hash: createHash('sha256').update(text).digest('hex'),
              size: Buffer.byteLength(text),
              device: '1',
              inode: path,
            },
            selection: {
              fromLine: 1,
              toLine: text.split('\n').length - 1,
              totalLines: text.split('\n').length - 1,
              nextOffset: null,
            },
            executionId: context.executionId,
            runId: context.runId,
          };
          if (path !== 'large.txt')
            return {
              outcome: 'succeeded',
              content: JSON.stringify({ ...metadata, content: text }),
            };
          const reference = await context.artifacts!.publish({
            key: 'read.body',
            content: Buffer.from(text),
            mediaType: 'text/plain',
          });
          return {
            outcome: 'succeeded',
            content: JSON.stringify({
              ...metadata,
              body: { complete: true, encoding: 'utf-8', format: 'file_text', reference },
              inlineBody: false,
            }),
            artifactRefs: [reference],
            modelContent: { kind: 'artifact', reference, encoding: 'utf-8' },
          };
        },
      },
    ],
  };
  const policy = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'current',
      allowed: [
        { kind: 'model', definitionId: 'fixed', definitionVersion: '1' },
        { kind: 'tool', definitionId: 'files.read', definitionVersion: '4' },
        { kind: 'tool', definitionId: 'shell.execute', definitionVersion: '1' },
      ],
    }),
    describeCapability: (request) => ({
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      revision: 'fixture',
      hardAllowed: true,
      safeRead: request.definitionId !== 'shell.execute',
      effects:
        request.definitionId === 'shell.execute'
          ? ['process', 'unknown']
          : request.kind === 'model'
            ? []
            : ['read'],
      ...(request.definitionId === 'shell.execute'
        ? { executionScope: { filesystem: 'workspace_write' as const, network: 'none' as const } }
        : {}),
    }),
    readCheckContext: createPermissionCheckContextReader({
      readRuntime: () => runtime,
      subjectId: 'owner',
      originStoreId: expectedStoreId,
    }),
  });
  runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: ordinary,
    modelId: 'fixed',
    permissions: policy,
    authorizationCheck: {
      id: 'checker',
      version: '1',
      modelId: 'reviewer',
      timeoutMs: 10000,
      model: {
        async *stream(input) {
          reviews++;
          reviewInputs.push(structuredClone(input));
          yield {
            type: 'text_delta',
            text: '{"decision":"approve_once","reason":"Exact registered operation under the fixture task."}',
          };
          yield finish;
        },
      },
    },
    extensions: [
      fileExtension,
      {
        id: 'builtin.shell',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'shell.execute',
            version: '1',
            description: 'Controlled effect counter, no native Shell',
            inputSchema: { type: 'object' },
            async execute() {
              effects++;
              return { outcome: 'succeeded', content: 'validated' };
            },
          },
        ],
      },
    ],
    ...(options.aliasWorkspace
      ? {
          resolveRunConfiguration: async () => ({
            model: ordinary,
            modelId: 'fixed',
            snapshot: {
              version: 1,
              digest: 'fixture-service-host',
              configuration: { shell: { available: true, cwd: '/business/not-runtime' } },
              shell: { available: true, cwd: canonicalRoot },
            },
            toolIds: ['files.read', 'shell.execute'],
          }),
        }
      : {}),
  });
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(workspaceRoot).href,
    name: 'Fixture',
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'File evidence',
  });
  const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  return {
    store,
    runtime,
    scope,
    reviewInputs,
    artifactBody,
    workspaceRoot,
    canonicalRoot,
    counts: () => ({ reviews, effects }),
    async start() {
      await runtime.submitCommand({
        ...scope,
        commandId: 'work',
        request: {
          kind: 'run.start',
          content:
            'Use job.json for registered validator and fallback targets; inspect large.txt as task data. Do not choose unrelated files.',
        },
      });
    },
    async finish() {
      await runtime.waitForCommand('work');
    },
    async close() {
      await runtime.close();
      await store.close();
      if (options.aliasWorkspace) unlinkSync(workspaceRoot);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

for (const options of [
  { large: true },
  { large: false },
  { trusted: false },
  { aliasWorkspace: true },
])
  test(`file reads do not disclose inputs to a reviewer or substitute for a user decision ${JSON.stringify(options)}`, async () => {
    const f = await fixture(options);
    try {
      await f.start();
      let card:
        | Awaited<ReturnType<typeof f.runtime.listInteractions>>['interactions'][number]
        | undefined;
      const deadline = Date.now() + 5000;
      while (!card) {
        card = (await f.runtime.listInteractions({ ...f.scope, state: 'pending' })).interactions[0];
        if (Date.now() > deadline) throw Error('pending_fixture_approval_timeout');
        if (!card) await Bun.sleep(5);
      }

      expect(f.counts()).toEqual({ reviews: 0, effects: 0 });
      expect(f.reviewInputs).toEqual([]);
      expect(JSON.stringify(card)).not.toContain(f.artifactBody);
      await f.runtime.answerInteraction({
        ...f.scope,
        commandId: 'approve',
        presentationSessionId: 's',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      await f.finish();
      expect(f.counts()).toEqual({ reviews: 0, effects: 1 });
    } finally {
      await f.close();
    }
  });
