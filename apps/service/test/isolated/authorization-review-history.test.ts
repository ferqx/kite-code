import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore, preflightSqliteStore } from '@kite-ai/agent/sqlite';
import { defaultWindowsPathSecurity, privateDirectory } from '@kite-ai/agent/windows-path-security';
import { createFixedModel } from '@kite-ai/ai';
import { startService } from '../../src';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const;
const marker = 'PRIVATE_CHECK_HTTP_CONTINUATION';

for (const shape of ['inline', 'artifact', 'artifact-ask'] as const)
  test(`Service rejects ${shape} retired check without publishing private data through messages, view, context and Inspector`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-check-history-http-')));
    const selected = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
    const profile = { dataRoot: selected.dataRoot, profile: selected.profile };
    const store = await openSqliteStore(profile);
    const asksUser = shape.startsWith('artifact-ask');
    const artifacts = createArtifactStore({ profile, store });
    const model = createFixedModel([
      [
        { type: 'tool_call', id: 'first', name: 'fixture.noop', arguments: '{}' },
        {
          ...finish,
          reason: 'tool_calls',
          continuation: { encrypted: marker + (shape !== 'inline' ? 'x'.repeat(80 * 1024) : '') },
        },
      ],
      [
        { type: 'tool_call', id: 'second', name: 'fixture.effect', arguments: '{}' },
        { ...finish, reason: 'tool_calls' },
      ],
      [finish],
    ]);
    const checkRequest = {
      task: 'exact operation',
      ...(asksUser ? { full: 'Human-visible check 雪🙂'.repeat(8000) } : {}),
    };
    const checker = createFixedModel([
      [
        {
          type: 'text_delta',
          text: JSON.stringify({
            decision: 'approve_once',
            reason: 'exact harmless operation',
          }),
        },
        finish,
      ],
    ]);
    let effects = 0;
    const runtime = createRuntime({
      store,
      artifacts,
      model,
      modelId: 'original',
      authorizationCheck: {
        id: 'checker',
        version: '1',
        modelId: 'separate-check',
        model: checker,
      },
      permissions: {
        async authorize(request) {
          return request.definitionId === 'fixture.effect'
            ? {
                allowed: false,
                revision: 'p1',
                check: { request: checkRequest, requireApproval: asksUser },
              }
            : { allowed: true, revision: 'p1' };
        },
      },
      extensions: [
        {
          id: 'fixture',
          version: '1',
          apiMajor: 1,
          tools: ['fixture.noop', 'fixture.effect'].map((id) => ({
            id,
            version: '1',
            description: 'Local harmless fixture',
            inputSchema: { type: 'object' },
            async execute() {
              if (id === 'fixture.effect') effects++;
              return { outcome: 'succeeded' as const, content: 'visible result' };
            },
          })),
        },
      ],
    });
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    try {
      service = await startService({
        runtime,
        profile: {
          dataRoot: selected.dataRoot,
          name: selected.profile,
          accessKey: selected.profileAccessKey,
        },
        buildId: 'check-history-test',
        subjectId: 'owner',
      });
      const expectedStoreId = (await store.getMetadata()).storeId;
      const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'owned',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...scope,
        commandId: 'create',
        workspaceId: 'w',
        title: 'owned',
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'work',
        request: { kind: 'run.start', content: 'Run the harmless tools' },
      });
      await runtime.waitForCommand('work');
      expect(effects).toBe(0);
      expect(checker.requests).toHaveLength(0);
      expect((await runtime.listInteractions(scope)).interactions).toHaveLength(0);
      const original = await store.listExecutions('s');
      expect(original.filter((row) => row.kind === 'model' && row.runId === null)).toEqual([]);
      expect(original.find((row) => row.definitionId === 'fixture.effect')?.status).toBe('failed');
      const get = async (path: string) => {
        const response = await fetch(service!.endpoint + path, {
          headers: { authorization: `Bearer ${service!.bootstrap.token}` },
        });
        const body = await response.text();
        expect({
          status: response.status,
          path,
          error: response.status === 200 ? null : body,
        }).toMatchObject({ status: 200 });
        expect(body).not.toContain(marker);
        return JSON.parse(body);
      };
      const check = async () => {
        const background = await get(
          `/v1/background-executions?storeId=${expectedStoreId}&rootSessionId=s`,
        );
        expect(background.items).toHaveLength(0);
        const messages = await get('/v1/sessions/s/messages');
        expect(
          messages.filter((message: { role: string }) => message.role === 'user'),
        ).toHaveLength(1);
        expect(JSON.stringify(messages)).not.toContain('Human-visible check');
        await get('/v1/sessions/s/view');
        await get(`/v1/sessions/s/context?storeId=${expectedStoreId}`);
        const inputs = await get(`/v1/sessions/s/model-inputs?storeId=${expectedStoreId}`);
        expect(
          inputs.items.filter((row: { runId: string | null }) => row.runId === null),
        ).toHaveLength(0);
        expect(inputs.items).toHaveLength(3);
        for (const item of inputs.items) {
          const inspected = await get(
            `/v1/sessions/s/executions/${item.executionId}/model-input?storeId=${expectedStoreId}`,
          );
          expect(inspected.runId).not.toBeNull();
        }
      };
      await check();
      await check();
      expect(checker.requests).toHaveLength(0);
      expect(effects).toBe(0);
    } finally {
      if (service) await service.close();
      else await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('same-major legacy pending Auto attachment profile is rejected without exposing or rewriting its private bodies', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-review-legacy-rejected-')));
  const files = JSON.parse(
    gunzipSync(
      readFileSync(new URL('./fixtures/legacy-auto-pending.json.gz', import.meta.url)),
    ).toString(),
  ) as Record<string, { data: string; mode: number }>;
  try {
    const originals = new Map<string, string>();
    for (const [relative, file] of Object.entries(files)) {
      if (relative === 'ready.json' || relative.startsWith('data/.coordination/')) continue;
      if (relative.startsWith('/') || relative.split('/').includes('..'))
        throw Error('invalid_fixture_path');
      const path = join(root, relative),
        bytes = Buffer.from(file.data, 'base64');
      // POSIX modes alone do not establish the private Windows profile ACL.
      privateDirectory(dirname(path));
      const security = defaultWindowsPathSecurity();
      if (security) security.writePrivateFile(path, bytes);
      else {
        writeFileSync(path, bytes, { mode: file.mode });
        chmodSync(path, file.mode);
      }
      originals.set(path, file.data);
    }
    const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
    await expect(preflightSqliteStore(profile)).rejects.toMatchObject({
      code: 'store_incompatible',
    });
    // SQLite may update WAL shared-memory even for readonly inspection. Inspect an
    // independent archive copy so the original rejected profile remains untouched.
    const inspection = join(root, 'inspection');
    mkdirSync(inspection, { mode: 0o700 });
    for (const suffix of ['', '-wal', '-shm']) {
      const file = files[`data/owned/core.db${suffix}`];
      if (file)
        writeFileSync(join(inspection, `core.db${suffix}`), Buffer.from(file.data, 'base64'), {
          mode: file.mode,
        });
    }
    const legacy = new Database(join(inspection, 'core.db'), { readonly: true });
    try {
      expect(
        JSON.parse(readFileSync(join(profile.dataRoot, profile.profile, 'profile.json'), 'utf8'))
          .formatMajor,
      ).toBe(1);
      expect(legacy.query('SELECT format_major FROM storage_meta').get()).toEqual({
        format_major: 1,
      });
      const baseline = readFileSync(
        new URL(
          '../../../../packages/agent/src/storage/migrations/0001-baseline.sql',
          import.meta.url,
        ),
      );
      expect(
        legacy
          .query<{ checksum: string }, []>(
            "SELECT checksum FROM schema_migration WHERE id='0001-baseline'",
          )
          .get()!.checksum,
      ).not.toBe(createHash('sha256').update(baseline).digest('hex'));
    } finally {
      legacy.close(true);
    }

    for (const mode of ['readonly', 'readwrite'] as const)
      await expect(openSqliteStore({ ...profile, mode })).rejects.toMatchObject({
        code: 'store_incompatible',
      });
    for (const [path, bytes] of originals)
      expect(readFileSync(path).toString('base64')).toBe(bytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
