import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { readApprovalOptions } from '@kite-ai/client';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { directoryLink } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

// The seed uses the real Service assembly and pauses only after SQLite has settled
// the review, before its original business gate can dispatch the private snapshot.
async function openFixture(root: string, pause: boolean, mode: 'auto' | 'accept_edits') {
  const profile = selectProfile({ dataRoot: join(root, 'profiles'), profile: 'test' });
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  const observed = new Proxy(store, {
    get(target, property) {
      if (!pause || property !== 'markDispatching') return Reflect.get(target, property);
      return async (input: Parameters<typeof store.markDispatching>[0]) => {
        const execution = await store.getExecution(input.executionId);
        if (execution?.definitionId !== 'files.read') return store.markDispatching(input);
        if (
          execution.status !== 'planned' ||
          execution.authorization?.dispatched !== false ||
          !(mode === 'auto'
            ? input.authorization.actionReviewBinding
            : input.authorization.interactionId)
        )
          throw Error('private_read_recovery_boundary_invalid');
        console.log(JSON.stringify({ storeId, runId: execution.runId, targetId: execution.id }));
        return new Promise<never>(() => {});
      };
    },
  });
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    localCodex: false,
    credentialBackend: createTemporaryCredentialBackend(),
  });
  const artifacts = createArtifactStore({ profile, store });
  const locks = createWorkspaceSerialLocks(profile);
  host.bindWorkspaceSerialLocks?.(locks);
  const runtime = createRuntime({
    ...host,
    store: observed,
    artifacts,
    workspaceSerialLocks: locks,
    permissions: host.permissions!,
  });
  host.permissionManagement?.(runtime);
  return {
    profile,
    store,
    storeId,
    runtime,
    async close() {
      await runtime.close();
      await locks.close();
      await artifacts.close();
      await store.close();
    },
  };
}

async function seed(root: string, mode: 'auto' | 'accept_edits') {
  const f = await openFixture(root, true, mode);
  await f.runtime.createWorkspace({
    expectedStoreId: f.storeId,
    id: 'w',
    name: 'Owned recovery workspace',
    rootUri: pathToFileURL(join(root, 'workspace')).href,
  });
  await f.runtime.createSession({
    expectedStoreId: f.storeId,
    sessionId: 's',
    commandId: 'create',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'Private read recovery',
  });
  await initializeLivePermissionFixture({
    runtime: f.runtime,
    profile: f.profile,
    expectedStoreId: f.storeId,
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    mode,
    trusted: true,
  });
  await f.runtime.submitCommand({
    expectedStoreId: f.storeId,
    sessionId: 's',
    commandId: 'work',
    subjectId: 'owner',
    request: {
      kind: 'run.start',
      modelId: routeId('local', 'fixed'),
      content: 'Inspect the one explicitly requested external file.',
    },
  });
  if (mode === 'accept_edits') {
    for (;;) {
      const { interactions } = await f.store.listInteractions({
        expectedStoreId: f.storeId,
        sessionId: 's',
        state: 'pending',
      });
      const card = interactions[0];
      if (!card) {
        await Bun.sleep(10);
        continue;
      }
      if (
        card.definitionId !== 'files.read' ||
        card.kind !== 'approval' ||
        interactions.length !== 1
      )
        throw Error('private_read_recovery_wrong_approval');
      const once = readApprovalOptions(card.request).find(({ kind }) => kind === 'once')!;
      await f.runtime.answerInteraction({
        expectedStoreId: f.storeId,
        subjectId: 'owner',
        commandId: 'answer',
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: once.optionId },
      });
      break;
    }
  }
  await new Promise<void>(() => {});
}

async function firstLine(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  let text = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) throw Error('private_read_recovery_child_exited');
      text += new TextDecoder().decode(next.value);
      if (text.includes('\n')) return text.split('\n')[0]!;
    }
  } finally {
    reader.releaseLock();
  }
}

for (const mode of ['auto', 'accept_edits'] as const)
  test(mode === 'auto'
    ? 'cold Service loses a private external read snapshot after approval and fails closed'
    : 'cold Service rejects a changed external target after exact human approval', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-private-read-recovery-')));
    const profile = selectProfile({ dataRoot: join(root, 'profiles'), profile: 'test' });
    mkdirSync(join(root, 'workspace'));
    mkdirSync(profile.profilePath, { recursive: true, mode: 0o700 });
    const external = join(root, 'external');
    mkdirSync(external);
    const targetPath = join(external, 'file.txt');
    const original = 'COLD_PRIVATE_ORIGINAL_947';
    const replacement = 'COLD_PRIVATE_REPLACEMENT_947';
    writeFileSync(targetPath, original);
    const requests: unknown[] = [];
    const reviews: unknown[] = [];
    let business = 0;

    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          tools?: unknown[];
          messages: { content: string }[];
        };
        requests.push(body);
        const review = fixtureReviewRequest(body.messages.at(-1)?.content);
        const call = !review && business++ === 0;
        if (review) reviews.push(review);
        const delta = review
          ? {
              content: JSON.stringify({
                risk: 'medium',
                authorization: 'high',
                scopeMatch: 'matched',
                prohibited: false,
                reason: 'Exact private read request.',
                recommendation: 'Read only the requested file.',
              }),
            }
          : call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: 'cold-read',
                    type: 'function',
                    function: {
                      name: 'read_file',
                      arguments: JSON.stringify({ path: targetPath }),
                    },
                  },
                ],
              }
            : { content: 'Recovery finished without repeating the read.' };
        const frame = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'cold', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        return new Response(
          `${frame(delta, null)}${frame({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    writeFileSync(
      join(profile.profilePath, 'config.jsonc'),
      JSON.stringify({
        agent: { tools: { mode: 'selected', include: ['files.read'] } },
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,
            models: { fixed: {} },
          },
        },
      }),
    );
    const imports = [
      ['createRuntime', '../../../../packages/agent/src/index.ts'],
      ['createArtifactStore', '../../../../packages/agent/src/artifacts.ts'],
      ['createTemporaryCredentialBackend', '../../../../packages/agent/src/config/index.ts'],
      ['selectProfile', '../../../../packages/agent/src/profile.ts'],
      ['createWorkspaceSerialLocks', '../../../../packages/agent/src/resources.ts'],
      ['openSqliteStore', '../../../../packages/agent/src/sqlite.ts'],
      ['createDefaultProcessConfiguration', '../../src/configuration.ts'],
      ['routeId', '../../src/user-configuration.ts'],
      ['initializeLivePermissionFixture', '../fixtures/live-permission-fixture.ts'],
      ['readApprovalOptions', '../../../../packages/client/src/index.ts'],
    ];
    const script = join(root, 'seed.ts');
    writeFileSync(
      script,
      `import {join} from 'node:path';import {pathToFileURL} from 'node:url';${imports
        .map(
          ([name, path]) =>
            `import {${name}} from ${JSON.stringify(fileURLToPath(new URL(path!, import.meta.url)))};`,
        )
        .join(
          '',
        )}const openFixture=${openFixture.toString()};await (${seed.toString()})(${JSON.stringify(root)}, ${JSON.stringify(mode)});`,
    );
    const child = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe' });
    let f: Awaited<ReturnType<typeof openFixture>> | undefined;
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const assertPrivate = () => {
      expect(JSON.stringify(requests)).not.toContain(original);
      expect(JSON.stringify(requests)).not.toContain(replacement);
      const db = new Database(profile.databasePath, { readonly: true });
      try {
        const bytes = db.serialize();
        expect(bytes.includes(Buffer.from(original))).toBe(false);
        expect(bytes.includes(Buffer.from(replacement))).toBe(false);
      } finally {
        db.close();
      }
      const blobs = join(profile.profilePath, 'blobs');
      if (existsSync(blobs))
        for (const entry of readdirSync(blobs, { recursive: true })) {
          const path = join(blobs, String(entry));
          if (!statSync(path).isFile()) continue;
          const bytes = readFileSync(path);
          expect(bytes.includes(Buffer.from(original))).toBe(false);
          expect(bytes.includes(Buffer.from(replacement))).toBe(false);
        }
    };
    try {
      const ready = JSON.parse(
        await Promise.race([
          firstLine(child.stdout),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('private_read_recovery_seed_timeout')), 10000);
          }),
        ]),
      ) as {
        storeId: string;
        runId: string;
        targetId: string;
      };
      clearTimeout(timer);
      child.kill('SIGKILL');
      expect(await child.exited).toBe(137);
      expect(child.signalCode).toBe('SIGKILL');
      assertPrivate();
      if (mode === 'auto') {
        expect(reviews).toMatchObject([
          { purpose: 'tool_action', domain: 'files', operation: 'read' },
        ]);
        const db = new Database(profile.databasePath, { readonly: true });
        try {
          expect(
            db
              .query('SELECT state, action_domain FROM shell_review WHERE execution_id=?')
              .get(ready.targetId),
          ).toEqual({ state: 'approve_once', action_domain: 'files' });
        } finally {
          db.close();
        }
        writeFileSync(targetPath, replacement);
      } else {
        // The human card approved this exact path and its resolved target.
        // Change the resolved path with the original approval still on disk.
        const other = join(root, 'replacement');
        mkdirSync(other);
        writeFileSync(join(other, 'file.txt'), replacement);
        renameSync(external, join(root, 'original'));
        directoryLink(other, external);
      }
      f = await openFixture(root, false, mode);
      const before = await f.runtime.getExecution(ready.targetId);
      expect(before?.status).toBe('planned');
      expect(before?.authorization?.dispatched).toBe(false);
      const readApproval = async () =>
        (
          await f!.store.listInteractions({
            expectedStoreId: ready.storeId,
            sessionId: 's',
            state: 'answered',
          })
        ).interactions;
      const approvals = await readApproval();
      if (mode === 'auto') {
        expect(before?.authorization?.human).toBeUndefined();
        expect(approvals).toHaveLength(0);
      } else {
        expect(approvals).toHaveLength(1);
        const original = approvals[0]!;
        expect(original).toMatchObject({
          executionId: ready.targetId,
          definitionId: 'files.read',
          request: { input: { path: targetPath } },
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
        expect(original.acceptedDecisionRevision).not.toBeNull();
        expect(before?.interactionBinding).toEqual({
          interactionId: original.id,
          decisionRevision: original.acceptedDecisionRevision,
        });
      }
      service = await startService({
        runtime: f.runtime,
        profile: { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'fixture' },
        subjectId: 'owner',
        buildId: 'private-read-recovery',
      });
      const response = await fetch(`${service.endpoint}/v1/sessions/s/commands`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${service.bootstrap.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          kind: 'run.resume',
          expectedStoreId: ready.storeId,
          commandId: 'resume',
          runId: ready.runId,
        }),
      });
      expect(response.status).toBe(202);
      const deadline = Date.now() + 10000;
      while ((await f.runtime.getExecution(ready.targetId))?.status === 'planned') {
        if (Date.now() > deadline) throw Error('private_read_recovery_resume_timeout');
        await Bun.sleep(5);
      }
      const read = await f.runtime.getExecution(ready.targetId);
      expect(read?.status).toBe('failed');
      expect(read?.result).toMatchObject({
        outcome: 'failed',
        details: {
          code: mode === 'auto' ? 'file_preparation_unavailable' : 'interaction_binding_changed',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      });
      while ((await f.runtime.getView('s')).runs.find((run) => run.id === ready.runId)?.isActive) {
        if (Date.now() > deadline) throw Error('private_read_recovery_completion_timeout');
        await Bun.sleep(5);
      }
      expect((await f.runtime.getExecution(ready.targetId))?.authorization?.dispatched).toBe(false);
      expect(
        (await f.store.listExecutions('s')).filter((row) => row.definitionId === 'files.read'),
      ).toHaveLength(1);
      expect(
        requests.filter((request) => !(request as { tools?: unknown[] }).tools?.length),
      ).toHaveLength(mode === 'auto' ? 1 : 0);
      expect(reviews).toHaveLength(mode === 'auto' ? 1 : 0);
      expect(await readApproval()).toEqual(approvals);
      expect(readFileSync(targetPath, 'utf8')).toBe(replacement);
      if (mode === 'accept_edits')
        expect(readFileSync(join(root, 'original', 'file.txt'), 'utf8')).toBe(original);
      const final = await f.runtime.getExecution(ready.targetId);
      if (mode === 'auto') expect(final?.authorization?.human).toBeUndefined();
      expect(final?.authorization?.dispatched).toBe(false);
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: ready.storeId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions,
      ).toHaveLength(0);
      assertPrivate();
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
      const stderr = await new Response(child.stderr).text();
      if (stderr) console.error('private-read-recovery-child', stderr);
      await service?.close();
      await f?.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
