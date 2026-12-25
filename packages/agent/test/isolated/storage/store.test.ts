import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { semanticDigest } from '../../../src/json';
import { acquireProfileAccess, resolveProfile } from '../../../src/platform/profile';
import {
  defaultWindowsPathSecurity,
  privateDirectory,
} from '../../../src/platform/windows-path-security';
import { openSqliteStore } from '../../../src/sqlite';
import type { Store } from '../../../src/storage/port';

const roots: string[] = [];
const stores: Store[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-unified-store-')));
  roots.push(root);
  const dataRoot = join(root, 'data');
  privateDirectory(dataRoot);
  return { dataRoot, profile: 'test' };
}
async function setup() {
  const options = fixture();
  const store = await openSqliteStore(options);
  stores.push(store);
  const meta = await store.getMetadata();
  const expectedStoreId = meta.storeId;
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: 'file:///disposable',
    name: 'test',
  });
  await store.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'test',
    subjectId: 'user',
  });
  return { store, options, expectedStoreId };
}
async function rejects(promise: Promise<unknown>, code: string) {
  try {
    await promise;
    throw new Error('Expected rejection');
  } catch (error) {
    expect((error as { code: string }).code).toBe(code);
  }
}
describe('real unified SQLite Store', () => {
  test('publishes the format marker privately and reopens it unchanged', async () => {
    const options = fixture();
    const { profilePath } = resolveProfile(options);
    const writer = await openSqliteStore(options);
    stores.push(writer);
    const marker = join(profilePath, 'profile.json');
    if (process.platform === 'win32') defaultWindowsPathSecurity()!.verifyFile(marker);
    const original = readFileSync(marker, 'utf8');
    expect(JSON.parse(original)).toEqual({
      formatMajor: 1,
      schemaChecksum: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(readdirSync(profilePath).filter((name) => name.startsWith('.profile-'))).toEqual([]);
    const { storeId } = await writer.getMetadata();
    await writer.close();
    stores.pop();
    const reader = await openSqliteStore({ ...options, mode: 'readonly' });
    stores.push(reader);
    expect((await reader.getMetadata()).storeId).toBe(storeId);
    expect(readFileSync(marker, 'utf8')).toBe(original);
  });
  test('short writer contention admits the original command once after the competing transaction releases', async () => {
    const { store, options, expectedStoreId } = await setup();
    const competing = new Database(join(options.dataRoot, options.profile, 'core.db'));
    let held = false;
    let release: ReturnType<typeof setTimeout> | undefined;
    try {
      competing.run('BEGIN IMMEDIATE');
      held = true;
      release = setTimeout(() => {
        competing.run('ROLLBACK');
        held = false;
      }, 300);
      const request = {
        expectedStoreId,
        commandId: 'contended',
        sessionId: 's',
        subjectId: 'user',
        request: { kind: 'run.start' as const, content: 'original intent' },
      };
      const original = await store.acceptCommand(request);
      expect(held).toBe(false);
      const cursor = (await store.getView('s')).snapshotCursor;
      expect(await store.acceptCommand(request)).toEqual(original);
      expect((await store.getView('s')).snapshotCursor).toBe(cursor);
      expect(
        competing
          .query<{ count: number }, []>(
            "SELECT count(*) AS count FROM command WHERE id='contended'",
          )
          .get()?.count,
      ).toBe(1);
    } finally {
      clearTimeout(release);
      if (held) competing.run('ROLLBACK');
      competing.close(true);
    }
  });
  test('retained writer contention waits without failing the original intent and keeps reads available', async () => {
    const { store, options, expectedStoreId } = await setup();
    const competing = new Database(join(options.dataRoot, options.profile, 'core.db'));
    let held = false;
    try {
      const before = (await store.getView('s')).snapshotCursor;
      competing.run('BEGIN IMMEDIATE');
      held = true;
      const request = {
        expectedStoreId,
        commandId: 'blocked',
        sessionId: 's',
        subjectId: 'user',
        request: { kind: 'run.start' as const, content: 'original blocked intent' },
      };
      let outcome = 'pending';
      const accepted = store.acceptCommand(request).then(
        (value) => {
          outcome = 'succeeded';
          return { value };
        },
        (error: unknown) => {
          outcome = 'failed';
          return { error };
        },
      );
      await Bun.sleep(1350);
      expect(outcome).toBe('pending');
      expect(await store.getCommand('blocked')).toBeNull();
      expect((await store.getView('s')).snapshotCursor).toBe(before);
      competing.run('ROLLBACK');
      held = false;
      const result = await accepted;
      expect('error' in result ? result.error : undefined).toBeUndefined();
      const original = 'value' in result ? result.value : undefined;
      expect(original?.id).toBe('blocked');
      if (!original) throw new Error('Original acceptance missing');
      expect(await store.acceptCommand(request)).toEqual(original);
    } finally {
      if (held) competing.run('ROLLBACK');
      competing.close(true);
    }
  });
  test('core tables plus bounded host mutation journal, guarded writes, same command retry, readonly restart preserves results', async () => {
    const { store, options, expectedStoreId } = await setup();
    await rejects(
      store.acceptCommand({
        expectedStoreId: 'wrong',
        commandId: 'bad',
        sessionId: 's',
        subjectId: 'user',
        request: { kind: 'run.start', content: 'work' },
      }),
      'store_identity_mismatch',
    );
    expect(await store.getCommand('bad')).toBeNull();
    const request = {
      expectedStoreId,
      commandId: 'work',
      sessionId: 's',
      subjectId: 'user',
      request: { kind: 'run.start' as const, content: 'work' },
    };
    const command = await store.acceptCommand(request);
    expect((await store.acceptCommand(request)).seq).toBe(command.seq);
    const owner = (await store.acquireSessionOwner('s', 'instance'))!;
    const run = await store.startRun({
      expectedStoreId,
      owner,
      commandId: 'work',
      configuration: {},
    });
    const input = { value: 1 };
    const execution = await store.planExecution({
      expectedStoreId,
      owner,
      executionId: 'execution',
      sessionId: 's',
      runId: run.id,
      originCommandId: 'work',
      stepId: 'step',
      callId: 'call',
      kind: 'tool',
      definitionId: 'count',
      definitionVersion: '1',
      input,
      decisionSource: { request: 'fixed' },
    });
    await rejects(
      store.finishExecution({
        expectedStoreId,
        owner,
        executionId: execution.id,
        status: 'succeeded',
        result: { count: 99 },
      }),
      'execution_not_dispatched',
    );
    await store.markDispatching({
      expectedStoreId,
      owner,
      executionId: execution.id,
      authorization: {
        allowed: true,
        revision: '0',
        definitionVersion: '1',
        inputDigest: await semanticDigest(input),
      },
      requirements: [],
      freshness: { checked: true, source: { request: 'fixed' } },
    });
    await store.finishExecution({
      expectedStoreId,
      owner,
      executionId: execution.id,
      status: 'succeeded',
      result: { count: 1 },
    });
    await store.finishRun({
      expectedStoreId,
      owner,
      runId: run.id,
      status: 'completed',
      requirements: [],
    });
    expect(await store.releaseSessionOwner(owner)).toBe(true);
    await store.close();
    const reader = await openSqliteStore({ ...options, mode: 'readonly' });
    stores.push(reader);
    expect((await reader.getExecution('execution'))?.result).toEqual({ count: 1 });
    expect((await reader.getRun(run.id))?.status).toBe('completed');
    await rejects(reader.acquireSessionOwner('s', 'reader'), 'read_only');
    const db = new Database(join(options.dataRoot, options.profile, 'core.db'), { readonly: true });
    try {
      // Check the closed table inventory after applying the supported migrations.
      // Check names, including SQLite's AUTOINCREMENT helper, rather than a stale table count.
      expect(
        db
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name",
          )
          .all()
          .map((row) => row.name),
      ).toEqual([
        'approval_input_archive',
        'approval_input_archive_link',
        'blob',
        'blob_ref',
        'change_event',
        'command',
        'context_calibration',
        'context_snapshot',
        'event_history',
        'execution',
        'execution_output',
        'extension_record',
        'history_body',
        'history_link',
        'host_mutation',
        'input_file_import',
        'interaction',
        'message',
        'message_part',
        'model_body_part',
        'pending_input_queue_revision',
        'pending_turn_context',
        'permission_grant',
        'permission_grant_change',
        'recovery_audit',
        'recovery_audit_change',
        'recovery_audit_record',
        'recovery_audit_writer',
        'request_link',
        'run',
        'schema_migration',
        'session',
        'session_project_instructions',
        'session_reconciliation',
        'shell_recovery',
        'shell_review',
        'sqlite_sequence',
        'startup_worktree',
        'storage_meta',
        'trajectory_evidence',
        'turn_context_estimate',
        'workspace',
      ]);
    } finally {
      db.close(true);
    }
  });
  test('cancel before Run and cancel before dispatch are durable and exact', async () => {
    const { store, expectedStoreId } = await setup();
    await store.acceptCommand({
      expectedStoreId,
      commandId: 'first',
      sessionId: 's',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'first' },
    });
    const owner = (await store.acquireSessionOwner('s', 'instance'))!;
    await store.cancelCommand({
      expectedStoreId,
      commandId: 'cancel1',
      sessionId: 's',
      targetCommandId: 'first',
      subjectId: 'user',
    });
    await rejects(
      store.startRun({ expectedStoreId, owner, commandId: 'first', configuration: {} }),
      'cancelled_before_dispatch',
    );
    await store.acceptCommand({
      expectedStoreId,
      commandId: 'second',
      sessionId: 's',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'second' },
    });
    const run = await store.startRun({
      expectedStoreId,
      owner,
      commandId: 'second',
      configuration: {},
    });
    await store.planExecution({
      expectedStoreId,
      owner,
      executionId: 'e',
      sessionId: 's',
      runId: run.id,
      originCommandId: 'second',
      stepId: 'step',
      callId: 'call',
      kind: 'tool',
      definitionId: 'count',
      definitionVersion: '1',
      input: {},
      decisionSource: {},
    });
    await store.cancelCommand({
      expectedStoreId,
      commandId: 'cancel2',
      sessionId: 's',
      targetCommandId: 'second',
      subjectId: 'user',
    });
    const cancelled = await store.readCancellationRequests({
      commands: ['second', 'missing'],
      executions: ['e', 'missing'],
    });
    expect(cancelled.commands).toEqual(['second']);
    expect(cancelled.executions).toEqual(
      (await store.getExecution('e'))?.cancelRequestedAt == null ? [] : ['e'],
    );
    const control = await store.readControlEvents({ after: '0', limit: 200 });
    expect(control.events).toEqual(
      (await store.getChanges({ after: '0', limit: 200 })).events.map(({ type }) => ({ type })),
    );
    await rejects(
      store.markDispatching({
        expectedStoreId,
        owner,
        executionId: 'e',
        authorization: {
          allowed: true,
          revision: '0',
          definitionVersion: '1',
          inputDigest: await semanticDigest({}),
        },
        requirements: [],
        freshness: { checked: true, source: {} },
      }),
      'cancelled_before_dispatch',
    );
    expect((await store.getExecution('e'))?.status).toBe('planned');
  });
  test('exclusive maintenance blocks open before profile creation and unfinished journal blocks new Store', async () => {
    const options = fixture();
    const exclusive = acquireProfileAccess(options, 'exclusive');
    try {
      await expect(openSqliteStore(options)).rejects.toThrow('Lock is busy');
    } finally {
      exclusive.lock.release();
    }
    const paths = resolveProfile(options);
    writeFileSync(join(paths.coordinationPath, 'restore-journal.json'), '{}');
    await expect(openSqliteStore(options)).rejects.toThrow('restore_reconciliation_required');
  });
  test('future format is untouched by rejected open', async () => {
    const options = fixture();
    const profile = join(options.dataRoot, options.profile);
    privateDirectory(profile);
    const path = join(profile, 'core.db');
    const db = new Database(path);
    db.exec(
      'CREATE TABLE storage_meta(singleton INTEGER PRIMARY KEY,format_major INTEGER); INSERT INTO storage_meta VALUES(1,99)',
    );
    db.close();
    chmodSync(path, 0o600);
    await expect(openSqliteStore(options)).rejects.toMatchObject({ code: 'store_incompatible' });
    const reader = new Database(path, { readonly: true });
    expect(reader.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
    reader.close();
  });
  test('real second process cannot bypass owner or external maintenance lock', async () => {
    const { store, options } = await setup();
    const owner = (await store.acquireSessionOwner('s', 'parent'))!;
    const spawn = () =>
      Bun.spawn([process.execPath, fileURLToPath(new URL('./open-child.ts', import.meta.url))], {
        env: { ...process.env, TEST_DATA_ROOT: options.dataRoot, TEST_SESSION: 's' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
    const child = spawn();
    expect(await child.exited).toBe(0);
    expect(JSON.parse(await new Response(child.stdout).text()).owner).toBeNull();
    expect(await store.releaseSessionOwner(owner)).toBe(true);
    expect(await store.releaseSessionOwner(owner)).toBe(true);
    await store.close();
    const exclusive = acquireProfileAccess(options, 'exclusive');
    try {
      const blocked = spawn();
      expect(await blocked.exited).toBe(2);
      expect(JSON.parse(await new Response(blocked.stdout).text()).code).toBe('owner_busy');
    } finally {
      exclusive.lock.release();
    }
  });
  test('sequence above Number precision stays lossless and exhaustion rolls back', async () => {
    const { store, options, expectedStoreId } = await setup();
    const db = new Database(join(options.dataRoot, options.profile, 'core.db'));
    db.run("UPDATE session SET next_seq=9007199254740993 WHERE id='s'");
    db.close();
    const command = await store.acceptCommand({
      expectedStoreId,
      commandId: 'large',
      sessionId: 's',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'large' },
    });
    expect(command.seq).toBe('9007199254740994');
    const mutate = new Database(join(options.dataRoot, options.profile, 'core.db'));
    mutate.run("UPDATE session SET next_seq=9223372036854775807 WHERE id='s'");
    mutate.close();
    await rejects(
      store.acceptCommand({
        expectedStoreId,
        commandId: 'overflow',
        sessionId: 's',
        subjectId: 'user',
        request: { kind: 'run.start', content: 'overflow' },
      }),
      'sequence_exhausted',
    );
    expect(await store.getCommand('overflow')).toBeNull();
  });
  test('concurrent first open converges on one baseline Store', async () => {
    const options = fixture();
    const opened = await Promise.all([openSqliteStore(options), openSqliteStore(options)]);
    stores.push(...opened);
    expect((await opened[0]!.getMetadata()).storeId).toBe((await opened[1]!.getMetadata()).storeId);
  });
  test('workspace queries use bounded stable keysets', async () => {
    const { store, expectedStoreId } = await setup();
    await store.createWorkspace({ expectedStoreId, id: 'z', rootUri: 'file:///z', name: 'last' });
    expect(await store.getWorkspace('w')).toEqual({
      id: 'w',
      rootUri: 'file:///disposable',
      name: 'test',
    });
    expect(await store.getWorkspace('missing')).toBeNull();
    expect((await store.listWorkspaces({ limit: 1 })).map((workspace) => workspace.id)).toEqual([
      'w',
    ]);
    expect(
      (await store.listWorkspaces({ afterId: 'w', limit: 1 })).map((workspace) => workspace.id),
    ).toEqual(['z']);
  });
});
