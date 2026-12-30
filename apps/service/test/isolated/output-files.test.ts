import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  type AgentRuntime,
  createRuntime,
  prepareOutputDirectory,
  withOutputCollection,
} from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { JobDefinition, JobHandle } from '@kite-ai/agent/extensions';
import { createImageGenerationExtension, createWorkingInputFiles } from '@kite-ai/agent/files';
import { createShellExtension } from '@kite-ai/agent/shell';
import { openSqliteStore, resolveProfile } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { AgentClient } from '@kite-ai/client';
import {
  launchIdentityAsync,
  removeRuntimeTempAsync,
} from '../../../../packages/agent/src/jobs/launch-identity';
import { prepareShellOutputCollection } from '../../../../packages/agent/src/jobs/output-collection';
import { simplePdf } from '../../../../tests/fixtures/pdf';
import { startService } from '../../src';
import { documentOrigin } from '../../src/configuration/document-origin';
import {
  createStorageReader,
  storageUsagePath,
  storageUsageResponse,
} from '../../src/desktop-storage-usage';
import { createOutputPreviews } from '../../src/output-previews';

test(
  'paired PPT delivery resolution exposes only the proven session-relative source on request',
  () =>
    verifyOutputFiles(
      false,
      {
        name: '设计 演示.pptx',
        bytes: Buffer.from('fixture'),
        storedType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      },
      false,
      true,
    ),
  30000,
);

for (const paired of [true, false])
  test(
    `non-slide origin hints are confined to an explicitly paired desktop (paired=${paired})`,
    () => verifyOutputFiles(false, undefined, false, true, paired),
    30000,
  );

test(
  'real HTTP output stream and input preparation bind the exact immutable source after ACK',
  () => verifyOutputFiles(false),
  30000,
);

test(
  'rejected output preparation leaves no producer, publication or unconfirmed cleanup',
  () => verifyOutputFiles(true),
  30000,
);

test(
  'lists registered JPEG metadata without reading a PNG artifact and preserves its original bytes',
  () =>
    verifyOutputFiles(false, {
      name: '证件照.jpg',
      bytes: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1eIAAAAASUVORK5CYII=',
        'base64',
      ),
      storedType: 'image/jpeg',
    }),
  30000,
);

test(
  'lists registered text metadata before rendering actual PDF bytes on demand',
  () =>
    verifyOutputFiles(false, {
      name: '合同.txt',
      bytes: Buffer.from(simplePdf()),
      storedType: 'text/plain',
    }),
  30000,
);

test('inline generation and an ordinary PNG in one turn stay separate before pagination', async () => {
  await verifyOutputFiles(
    false,
    {
      name: 'image-abcdef123456.png',
      bytes: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAgAAAALCAYAAABCm8wlAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFklEQVQYlWMoWvH6Pz7MMKrgP3XCAQDduAlwja49KQAAAABJRU5ErkJggg==',
        'base64',
      ),
      storedType: 'image/png',
    },
    true,
  );
}, 30000);

async function verifyOutputFiles(
  rejectPreparation: boolean,
  source = {
    name: '报告.txt',
    bytes: Buffer.from('original report'),
    storedType: 'text/plain',
  },
  withGeneration = false,
  withOrigin = false,
  paired = withOrigin,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-office-http-')));
  const profile = { dataRoot: join(root, 'profile'), profile: 'test' },
    store = await openSqliteStore(profile),
    paths = resolveProfile(profile);
  let runtime!: AgentRuntime;
  const tasks = new WeakMap<JobHandle, Promise<number>>();
  const spawned: number[] = [],
    closed: number[] = [];
  let outputDirectory: string | undefined;
  const job: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'Real process integration',
    inputSchema: { type: 'object' },
    async start(input, context) {
      const directory = await mkdtemp(join(root, 'producer-'));
      const runtimeTemp = await launchIdentityAsync(directory);
      // Match the Shell owner: only confirmed pre-spawn cleanup is a known non-start.
      const allocation = await prepareShellOutputCollection(
        { prepare: (scope, identity) => runtime.prepareOutputCollection(scope, identity) },
        context,
        { runtimeTemp, cleanup: () => removeRuntimeTempAsync(runtimeTemp) },
      );
      outputDirectory = allocation.env.KITE_OUTPUT_DIR;
      const origin = withOrigin
        ? await documentOrigin(
            `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" stage --input 'slides/${source.name}'`,
            root,
          )
        : undefined;
      const handle: JobHandle = { reference: origin ? { documentOrigin: origin } : {} };
      tasks.set(
        handle,
        new Promise((resolve, reject) => {
          const process = spawn(
            globalThis.process.execPath,
            ['-e', (input as { command: string }).command],
            {
              env: { ...globalThis.process.env, ...allocation.env },
              stdio: 'ignore',
            },
          );
          process.once('spawn', () => spawned.push(process.pid!));
          process.once('error', reject);
          process.once('close', (code) => {
            if (process.pid !== undefined) closed.push(process.pid);
            resolve(code ?? 1);
          });
        }),
      );
      return handle;
    },
    async *observe(handle) {
      const code = await tasks.get(handle);
      yield {
        type: 'terminal',
        supervision: 'ended',
        result: {
          outcome: code === 0 ? 'succeeded' : 'failed',
          content: 'created',
          details: { exitCode: code ?? 1, processTreeStopped: true },
        },
      };
    },
    async cancel() {
      return { status: 'unknown' };
    },
    async dispose() {},
  };
  const finish = {
    type: 'finish',
    reason: 'stop',
    usage: { inputTokens: 1, outputTokens: 1 },
  } as const;
  const model = createFixedModel([
    [
      ...(withGeneration
        ? [
            {
              type: 'tool_call' as const,
              name: 'generate_image',
              id: 'draw',
              arguments: JSON.stringify({ prompt: 'a kite' }),
            },
          ]
        : []),
      {
        type: 'tool_call',
        name: 'exec_command',
        id: 'create',
        arguments: JSON.stringify({
          cmd: `await Bun.write(process.env.KITE_OUTPUT_DIR + ${JSON.stringify(`/${source.name}`)}, Buffer.from(${JSON.stringify(source.bytes.toString('base64'))}, 'base64'))`,
        }),
      },
      { ...finish, reason: 'tool_calls' },
    ],
    [{ type: 'text_delta', text: 'Done' }, finish],
    [{ type: 'text_delta', text: 'Ready to edit' }, finish],
  ]);
  runtime = createRuntime({
    store,
    outputCollections: {
      async prepare(context, identity) {
        if (rejectPreparation) throw Error('fixture_output_preparation_rejected');
        return prepareOutputDirectory(runtime, context, identity);
      },
    },
    model,
    modelId: 'fixed',
    artifacts: createArtifactStore({ store, profile }),
    workingInputFiles: createWorkingInputFiles(),
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'test' };
      },
    },
    extensions: [
      ...(withGeneration
        ? [
            createImageGenerationExtension(async () => ({
              outcome: 'succeeded',
              bytes: source.bytes,
              requestedModel: 'fixture',
            })),
          ]
        : []),
      createShellExtension({ job }),
      withOutputCollection({ id: 'builtin.files', version: '1', apiMajor: 1 }, () => runtime),
    ],
  });
  const service = await startService({
    runtime,
    desktopPaired: paired,
    outputPreviews: createOutputPreviews(runtime, paths.profilePath, 'owner'),
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: paths.profileAccessKey,
    },
    buildId: 'fixture',
    subjectId: 'owner',
  });
  const client = new AgentClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: paths.profileAccessKey,
      },
      apiMajor: 1,
      requiredCapabilities: ['commands', 'output_files'],
    },
  });
  const readArtifactStream = spyOn(runtime, 'readArtifactStream');
  try {
    await client.connect();
    const storeId = (await store.getMetadata()).storeId,
      base = { expectedStoreId: storeId, sessionId: 's', subjectId: 'owner' };
    await runtime.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'working',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...base,
      commandId: 'create-session',
      workspaceId: 'w',
      title: 'office',
    });
    await client.startRun('s', {
      expectedStoreId: storeId,
      commandId: 'generate',
      kind: 'run.start',
      content: 'Create a file',
    });
    await runtime.waitForCommand('generate', { timeoutMs: 5000 });
    const jobs = (await store.listExecutions('s')).filter((entry) => entry.kind === 'job');
    if (rejectPreparation) {
      expect(jobs).toMatchObject([
        {
          status: 'failed',
          result: {
            content: 'shell_output_preparation_failed',
            details: { adapterAttempted: false },
          },
        },
      ]);
      expect(spawned).toEqual([]);
      expect(closed).toEqual([]);
      expect((await readdir(root)).filter((name) => name.startsWith('producer-'))).toEqual([]);
      expect((await client.queryOutputFiles({ scope: { storeId, sessionId: 's' } })).items).toEqual(
        [],
      );
      expect((await client.listOutputLibrary({ storeId })).items).toEqual([]);
      const session = (await store.getSession('s'))!;
      const history = await client.readConversationWindow('s', {
        storeId,
        contextSelectionId: session.contextSelectionId,
        upperSeq: session.nextSeq,
      });
      expect(history.outputs).toHaveLength(1);
      expect(history.outputs?.[0]).toMatchObject({ sessionId: 's', items: [] });
      return;
    }
    expect(
      jobs.find((entry) => entry.definitionId === 'shell.command'),
      'The producer must succeed before checking publication. Source tests require bun run build:files-native.',
    ).toMatchObject({ status: 'succeeded' });
    expect(spawned).toHaveLength(1);
    expect(closed).toEqual(spawned);
    let page = await client.queryOutputFiles({ scope: { storeId, sessionId: 's' } });
    for (let i = 0; i < 500 && !page.items.length; i++) {
      await Bun.sleep(10);
      page = await client.queryOutputFiles({ scope: { storeId, sessionId: 's' } });
    }
    expect(page.items).toHaveLength(1);
    const target = page.items[0]!;
    expect(target.stagingKey).toBeUndefined();
    const runQuery = { scope: page.scope, runId: target.ownerRunId };
    const linkedFiles = await client.queryOutputFiles(runQuery, { includeStagingKey: true });
    const destination = join(outputDirectory!, source.name).replaceAll('\\', '/');
    const stagingKey = createHash('sha256')
      .update(JSON.stringify([storeId, 's', destination]))
      .digest('hex');
    expect(linkedFiles.items[0]?.stagingKey).toBe(paired ? stagingKey : undefined);
    expect(JSON.stringify(linkedFiles)).not.toContain(outputDirectory!);
    expect((await client.queryOutputFiles(runQuery)).items[0]?.stagingKey).toBeUndefined();
    if (withOrigin) {
      const usageRequest = await fetch(new URL(storageUsagePath, service.endpoint), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${service.bootstrap.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expectedStoreId: storeId }),
      });
      if (paired) {
        expect(usageRequest.status).toBe(200);
        const measured = storageUsageResponse.parse(await usageRequest.json());
        expect(measured.storeId).toBe(storeId);
        expect(measured.sizes.library).toBe(source.bytes.length);
        expect(measured.sizes.worktrees).toBe(0);
      } else expect(usageRequest.ok).toBe(false);
      const normal = await client.resolveOutputFile(target);
      let proof: string | undefined;
      const linked = await client.resolveOutputFile(target, {
        outputOrigin: (value) => {
          proof = value;
        },
      });
      expect(normal).toEqual(linked);
      let slideProof: string | undefined;
      await client.resolveOutputFile(target, {
        slideOrigin: (value) => {
          slideProof = value;
        },
      });
      expect(slideProof).toBe(source.name.endsWith('.pptx') ? proof : undefined);
      if (!paired) {
        expect(proof).toBeUndefined();
        return;
      }
      expect(proof).toMatch(/^[a-f0-9]{64}\./);
      expect(decodeURIComponent(proof!.slice(65))).toBe('slides/' + source.name);
      expect(JSON.stringify(normal)).not.toContain('slides/');
      return;
    }
    const session = await store.getSession('s');
    const historyQuery = {
      storeId,
      contextSelectionId: session!.contextSelectionId,
      upperSeq: session!.nextSeq,
    };
    const history = await client.readConversationWindow('s', historyQuery);
    const head = history.outputs?.find((entry) => entry.runId === target.ownerRunId);
    expect(head?.sessionId).toBe('s');
    expect(head?.turnRunId).toBe(target.ownerRunId);
    expect(head?.items).toMatchObject([target]);
    expect(readArtifactStream).not.toHaveBeenCalled();
    const legacyClient = await fetch(
      `${service.endpoint}/v1/sessions/s/conversation-window?${new URLSearchParams(historyQuery)}`,
      { headers: { authorization: `Bearer ${service.bootstrap.token}` } },
    );
    expect(legacyClient.ok).toBe(true);
    expect((await legacyClient.json()).outputs).toBeUndefined();
    expect(
      (
        await store.readConversationWindow({
          expectedStoreId: storeId,
          sessionId: 's',
          contextSelectionId: historyQuery.contextSelectionId,
          upperSeq: historyQuery.upperSeq,
          limit: 24,
          outputSubjectId: 'other-subject',
        })
      ).outputs,
    ).toEqual([]);
    expect(target.mediaType).toBe(source.storedType);
    if (withGeneration) {
      const scope = { storeId, sessionId: 's' };
      const runId = target.ownerRunId;
      const ordinary = await client.queryOutputFiles({ scope, runId, limit: 1 });
      const images = await client.queryOutputFiles({
        scope,
        runId,
        generatedImagesOnly: true,
        limit: 1,
      });
      expect(target.name).toBe(source.name);
      expect(ordinary.items).toEqual([target]);
      expect(ordinary.nextCursor).toBeUndefined();
      expect(head?.items).toHaveLength(1);
      expect(head?.nextCursor).toBeUndefined();
      expect(images.items).toHaveLength(1);
      expect(images.items[0]!.fileId).not.toBe(target.fileId);
      expect(images.nextCursor).toBeUndefined();
      expect(images.collections).toEqual([]);
      expect((await client.listOutputLibrary({ storeId, category: 'images' })).items).toHaveLength(
        2,
      );
      expect(readArtifactStream).not.toHaveBeenCalled();
      const generated = await client.resolveOutputFile(images.items[0]!);
      const file = await client.resolveOutputFile(target);
      expect(generated.reference.hash).toBe(file.reference.hash);
      expect(generated.reference.scope.id).not.toBe(file.reference.scope.id);
      // Missing derived metadata can be projected from current deliveries.
      // An unsupported index version must be rejected and preserved.
      const database = new Database(paths.databasePath);
      try {
        const state = "scope_id='s' AND key='output-index/state'";
        const invalidated = database.run(
          `UPDATE extension_record SET content_version=99 WHERE ${state}`,
        );
        expect(invalidated.changes).toBe(1);
        for (const generatedImagesOnly of [false, true]) {
          await expect(
            client.queryOutputFiles({ scope, generatedImagesOnly, limit: 1 }),
          ).rejects.toMatchObject({ code: 'output_index_unsupported' });
        }
        expect(
          database.query(`SELECT content_version FROM extension_record WHERE ${state}`).get(),
        ).toEqual({ content_version: 99 });
        expect(database.run(`DELETE FROM extension_record WHERE ${state}`).changes).toBe(1);
      } finally {
        database.close();
      }
      expect((await client.queryOutputFiles({ scope, limit: 1 })).items).toEqual(ordinary.items);
      expect(
        (await client.queryOutputFiles({ scope, generatedImagesOnly: true, limit: 1 })).items,
      ).toEqual(images.items);
      expect(readArtifactStream).not.toHaveBeenCalled();
      return;
    }
    const category = source.storedType.startsWith('image/') ? 'images' : 'documents';
    expect(await client.listOutputLibrary({ storeId, search: 'OFFICE', category })).toEqual({
      storeId,
      items: [{ ...target, rootSessionId: 's', sessionTitle: 'office' }],
    });
    expect((await client.listOutputLibrary({ storeId, search: source.name })).items).toHaveLength(
      1,
    );
    expect((await client.listOutputLibrary({ storeId, category: 'presentations' })).items).toEqual(
      [],
    );
    expect(
      await runtime.listOutputLibrary({ expectedStoreId: storeId, subjectId: 'another-owner' }),
    ).toEqual({
      storeId,
      items: [],
    });
    expect(readArtifactStream).not.toHaveBeenCalled();
    expect(target.pathKey).toBeUndefined();
    expect(target.contentHash).toBeUndefined();
    const withPathKeys = await client.queryOutputFiles({
      scope: { storeId, sessionId: 's' },
      includePathKey: true,
    });
    const pathKey = createHash('sha256')
      .update(JSON.stringify([storeId, 's', 'collection', source.name]))
      .digest('hex');
    expect(withPathKeys.items).toEqual([{ ...target, pathKey }]);
    expect(readArtifactStream).not.toHaveBeenCalled();
    const resolved = await client.resolveOutputFile(target);
    expect(resolved.summary.name).toBe(source.name);
    expect(resolved.summary.mediaType).toBe(source.storedType);
    expect(resolved.reference.mediaType).toBe(source.storedType);
    if (source.bytes.subarray(0, 5).toString() === '%PDF-') {
      const page = await client.renderOutputPdfPage(target, { page: 1 });
      expect(page).toMatchObject({ page: 1, totalPages: 1, mediaType: 'image/png' });
      expect(page.textLayer?.items.map((item) => item.text).join(' ')).toContain('Hello PDF');
    }
    const readsBeforeList = readArtifactStream.mock.calls.length;
    const withContentHashes = await client.queryOutputFiles({
      scope: { storeId, sessionId: 's' },
      includeContentHash: true,
    });
    expect(withContentHashes.items).toEqual([{ ...target, contentHash: resolved.reference.hash }]);
    expect(readArtifactStream).toHaveBeenCalledTimes(readsBeforeList);
    const stream = await client.readOutputFileStream(target);
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of stream.content) {
        bytes += chunk.byteLength;
        hash.update(chunk);
      }
    } finally {
      await stream.cancel();
    }
    expect(String(bytes)).toBe(resolved.reference.size);
    expect(hash.digest('hex')).toBe(resolved.reference.hash);
    expect(model.requests).toHaveLength(2);
    const interrupted = await client.readOutputFileStream(target);
    for await (const chunk of interrupted.content) {
      expect(chunk.byteLength).toBeGreaterThan(0);
      break;
    }
    await interrupted.cancel();
    expect((await client.resolveOutputFile(target)).reference).toEqual(resolved.reference);

    const input = await client.prepareInputFromOutput({
      expectedStoreId: storeId,
      targetSessionId: 's',
      importId: 'edit-source',
      source: target,
      preparationId: 'edit-draft',
    });
    const prepare = {
      expectedStoreId: storeId,
      targetSessionId: 's',
      commandId: 'edit',
      files: [input],
    };
    expect((await client.prepareWorkingInputs(prepare)).files).toEqual([input]);
    const working = await store.getWorkingInput({
      ...base,
      commandId: 'edit',
      importId: 'edit-source',
    });
    expect(working?.state).toBe('ready');
    const workingPath = join(fileURLToPath(working!.resourceRootUri), working!.workingRelativePath);
    expect(await readFile(workingPath)).toEqual(source.bytes);
    await client.startRun('s', {
      expectedStoreId: storeId,
      commandId: 'edit',
      kind: 'run.start',
      content: 'Modify this report',
      files: [input],
    });
    await runtime.waitForCommand('edit', { timeoutMs: 5000 });
    const projected = JSON.stringify(model.requests.at(-1)?.messages);
    expect(projected).toContain(pathToFileURL(workingPath).href);
    expect(input.reference!.hash).toBe(resolved.reference.hash);
    expect(pathToFileURL(workingPath).href).toBe(input.uri);
    await client.prepareWorkingInputs(prepare);
    const original = await runtime.readArtifact({
      ...base,
      refId: resolved.reference.id,
      scope: resolved.reference.scope,
    });
    expect(Buffer.from(original.content)).toEqual(source.bytes);
    await expect(writeFile(workingPath, 'overwrite')).rejects.toThrow();
    expect(await readFile(workingPath)).toEqual(source.bytes);
    await rm(workingPath);
    await writeFile(workingPath, 'corrupt');
    await expect(client.prepareWorkingInputs(prepare)).rejects.toThrow();
    expect(await readFile(workingPath, 'utf8')).toBe('corrupt');
    const mismatched = { ...target, sessionId: 'other' };
    let denied: unknown;
    try {
      await client.resolveOutputFile(mismatched, { signal: AbortSignal.timeout(2000) });
    } catch (error) {
      denied = error;
    }
    expect(denied).toMatchObject({ code: 'output_scope_denied' });
    expect(model.requests).toHaveLength(3);

    const { sessionId, fileId, locator } = target;
    const exact = { storeId, sessionId, fileId, locator };
    await expect(
      runtime.removeOutputLibraryFile({ ...base, subjectId: 'another-owner', target: exact }),
    ).rejects.toMatchObject({ code: 'output_scope_denied' });
    await expect(
      client.removeOutputLibraryFile({ ...exact, fileId: '0'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'output_target_invalid' });
    expect((await client.listOutputLibrary({ storeId })).items).toHaveLength(1);
    const measure = createStorageReader(paths.profilePath, runtime, 'owner');
    expect((await measure(storeId)).sizes.library).toBe(source.bytes.length);
    expect(await client.removeOutputLibraryFile(exact)).toEqual(exact);
    expect((await measure(storeId)).sizes.library).toBe(0);
    expect(await client.removeOutputLibraryFile(exact)).toEqual(exact);
    expect(
      (await client.listOutputLibrary({ storeId, search: source.name, category })).items,
    ).toEqual([]);
    expect((await client.queryOutputFiles({ scope: { storeId, sessionId } })).items).toEqual([
      target,
    ]);
    expect(await client.resolveOutputFile(exact)).toEqual(resolved);
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
}
