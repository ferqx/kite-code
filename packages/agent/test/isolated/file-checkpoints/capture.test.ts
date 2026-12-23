import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrivateText } from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { artifactPath } from '../../../src/artifacts-files';
import { bytesDigest } from '../../../src/business/file-checkpoints/records';
import type { ReadContext } from '../../../src/extensions';
import { createScopedFileCheckpointing } from '../../../src/files';
import { createWorkspaceSerialLocks } from '../../../src/resources';
import { openSqliteStore } from '../../../src/sqlite';
import {
  approveRestore,
  earliestPoint,
  fixture,
  invokeRestore,
  restoreApproval,
} from './capture/fixture';
import { registerPublicationTests } from './capture/publication.cases';

registerPublicationTests();

// The elevated Windows runner assigns new SQLite sidecars to Administrators.
// Only seed absent files after a clean close of this fixture's own database.
function prepareColdProfile(profile: { dataRoot: string; profile: string }) {
  if (process.platform !== 'win32') return;
  for (const suffix of ['-wal', '-shm']) {
    const file = join(profile.dataRoot, profile.profile, 'core.db' + suffix);
    if (!existsSync(file)) createPrivateText(file, '');
  }
}

test('actual code-only restore independently asks, aggregates selected later Run, restores full original bytes and removes creations without Model', async () => {
  const f = await fixture('restore-ask');
  try {
    await f.run();
    await f.runAgain();
    const id = await earliestPoint(f);
    const preview = await f.checkpoint.preview(f.read, id);
    expect(preview.files.map((file) => [file.path, file.status])).toEqual([
      ['created', 'remove'],
      ['created-next.txt', 'remove'],
      ['original.txt', 'restore'],
    ]);
    const calls = f.calls;
    const selection = (await f.store.getSession('s'))!.contextSelectionId;
    let physicalRestore = 0,
      physicalRemove = 0;
    const restore = f.checkpoint.files.restore,
      remove = f.checkpoint.files.remove;
    f.checkpoint.files.restore = async (input) => {
      physicalRestore++;
      return restore(input);
    };
    f.checkpoint.files.remove = async (input) => {
      physicalRemove++;
      return remove(input);
    };
    await invokeRestore(f, id);
    const ask = await restoreApproval(f);
    expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('next-last\r\n');
    expect(existsSync(join(f.workspace, 'created'))).toBe(true);
    expect(f.calls).toBe(calls);
    await approveRestore(f, ask);
    await f.runtime.waitForCommand('restore');
    const journal = await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real');
    if (!journal)
      console.error(
        'restore dispatch diagnostic',
        JSON.stringify({
          command: await f.store.getCommand('restore'),
          executions: (await f.store.listExecutions('s'))
            .filter((e) => e.originCommandId === 'restore')
            .map((e) => ({
              id: e.id,
              status: e.status,
              result: e.result,
              source: e.decisionSource,
            })),
        }),
      );
    expect(journal!.value).toMatchObject({
      phase: 'restored',
      files: [
        { state: 'removed', confirmedPost: { baseline: null } },
        { state: 'removed', confirmedPost: { baseline: null } },
        { state: 'restored' },
      ],
    });
    expect(journal!.contentVersion).toBe(2);
    const confirmed = journal!
      .value as unknown as import('../../../src/files').FileCheckpointRestoreJournal;
    const restoredFile = confirmed.files.find((file) => file.path === 'original.txt')!;
    const actualRestored = await f.checkpoint.files.readBytes('original.txt', {
      maxBytes: 2 * 1024 * 1024,
    });
    expect(restoredFile.confirmedPost).toEqual({ baseline: actualRestored.baseline });
    expect(restoredFile.confirmedPost!.baseline!.inode).not.toBe(restoredFile.expected!.inode);
    expect(restoredFile.confirmedPost!.baseline!.hash).toBe(restoredFile.original!.hash);
    expect(restoredFile.confirmedPost!.baseline!.size).toBe(f.original.byteLength);
    expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
    expect(existsSync(join(f.workspace, 'created'))).toBe(false);
    expect(existsSync(join(f.workspace, 'created-next.txt'))).toBe(false);
    expect((await f.store.getSession('s'))!.contextSelectionId).toBe(selection);
    expect([physicalRestore, physicalRemove]).toEqual([1, 2]);
    expect(f.calls).toBe(calls);
    const commands = await f.store.listAcceptedCommands('s');
    expect(commands).toHaveLength(0);
    const revision = journal!.revision;
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    await invokeRestore(f, id); // Original Command replay, no Action or I/O.
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect((await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real'))!.revision).toBe(
      revision,
    );
    await f.runtime.close();
    prepareColdProfile(f.profile);
    const cold = await openSqliteStore(f.profile);
    const coldLocks = createWorkspaceSerialLocks(f.profile);
    const runtime = createRuntime({
      store: cold,
      extensions: [f.checkpoint.extension],
      model: {
        stream() {
          throw new Error('cold replay must not call Model');
        },
      },
      modelId: 'fixed',
      workspaceSerialLocks: coldLocks,
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'cold' };
        },
      },
    });
    try {
      const before = readFileSync(join(f.workspace, 'original.txt'));
      await runtime.submitCommand({
        expectedStoreId: f.storeId,
        commandId: 'cold-replay',
        sessionId: 's',
        subjectId: 'owner',
        request: {
          kind: 'extension.invoke',
          extensionId: 'builtin.files',
          actionId: 'files.checkpoint.restore',
          definitionVersion: '1',
          input: { checkpointId: id, restoreId: 'restore-real' },
        },
      });
      await runtime.waitForCommand('cold-replay');
      expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(before);
      expect(
        (await cold.getExtensionRecord({
          sessionId: 's',
          extensionId: 'builtin.files',
          key: 'checkpoint/restore/restore-real',
        }))!.revision,
      ).toBe(revision);
      expect(
        (await cold.getExtensionRecord({
          sessionId: 's',
          extensionId: 'builtin.files',
          key: 'checkpoint/restore/restore-real',
        }))!.value,
      ).toEqual(journal!.value);
      expect(
        (await cold.listExecutions('s')).filter(
          (execution) => execution.originCommandId === 'cold-replay',
        )[0]!.status,
      ).toBe('succeeded');
      expect([physicalRestore, physicalRemove]).toEqual([1, 2]);
    } finally {
      await runtime.close();
      await coldLocks.close();
    }
  } finally {
    await f.close();
  }
});

test('confirmed later restore and a new Run retain full earlier preimages and use each actual new inode', async () => {
  const f = await fixture('restore-ask');
  try {
    await f.run();
    await f.runAgain();
    const points = (await f.read.records.list({ contentType: 'builtin.files.checkpoint' }))
      .map((record) => record.value as { id: string; boundary: { triggerSeq: string } })
      .sort((a, b) => (BigInt(a.boundary.triggerSeq) < BigInt(b.boundary.triggerSeq) ? -1 : 1));
    expect(points).toHaveLength(2);
    const early = points[0]!.id,
      later = points[1]!.id;
    const modelCalls = f.calls;
    const selection = (await f.store.getSession('s'))!.contextSelectionId;
    await invokeRestore(f, later, 'restore-later', 'restore-later-id');
    const laterAsk = await restoreApproval(f);
    expect((await f.store.getExecution(laterAsk.executionId))!.originCommandId).toBe(
      'restore-later',
    );
    await approveRestore(f, laterAsk);
    await f.runtime.waitForCommand('restore-later');
    const laterRecord = await f.checkpoint.readRestoreIntent(f.read, later, 'restore-later-id');
    const laterJournal = laterRecord!
      .value as unknown as import('../../../src/files').FileCheckpointRestoreJournal;
    expect(laterJournal.phase).toBe('restored');
    const lateFile = laterJournal.files.find((file) => file.path === 'original.txt')!;
    const afterLate = await f.checkpoint.files.readBytes('original.txt', {
      maxBytes: 2 * 1024 * 1024,
    });
    expect(lateFile.confirmedPost).toEqual({ baseline: afterLate.baseline });
    expect(afterLate.baseline.inode).not.toBe(lateFile.expected!.inode);
    expect(Buffer.from(afterLate.bytes).equals(Buffer.from('last\r\n'))).toBe(true);
    expect(existsSync(join(f.workspace, 'created'))).toBe(true);
    expect(existsSync(join(f.workspace, 'created-next.txt'))).toBe(false);
    const earlyPreview = await f.checkpoint.preview(f.read, early);
    expect(earlyPreview.files.map((file) => [file.path, file.status])).toEqual([
      ['created', 'remove'],
      ['created-next.txt', 'unchanged'],
      ['original.txt', 'restore'],
    ]);
    expect(earlyPreview.files.find((file) => file.path === 'original.txt')!.expected).toEqual(
      afterLate.baseline,
    );
    await invokeRestore(f, early, 'restore-earlier', 'restore-earlier-id');
    const earlyAsk = await restoreApproval(f);
    expect((await f.store.getExecution(earlyAsk.executionId))!.originCommandId).toBe(
      'restore-earlier',
    );
    expect(earlyAsk.id).not.toBe(laterAsk.id);
    await approveRestore(f, earlyAsk);
    await f.runtime.waitForCommand('restore-earlier');
    const earlyRecord = await f.checkpoint.readRestoreIntent(f.read, early, 'restore-earlier-id');
    const earlyJournal = earlyRecord!
      .value as unknown as import('../../../src/files').FileCheckpointRestoreJournal;
    expect(earlyJournal.phase).toBe('restored');
    const afterEarly = await f.checkpoint.files.readBytes('original.txt', {
      maxBytes: 2 * 1024 * 1024,
    });
    expect(Buffer.from(afterEarly.bytes).equals(f.original)).toBe(true);
    expect(afterEarly.baseline.inode).not.toBe(afterLate.baseline.inode);
    expect(earlyJournal.files.find((file) => file.path === 'original.txt')!.confirmedPost).toEqual({
      baseline: afterEarly.baseline,
    });
    expect(f.calls).toBe(modelCalls);
    expect((await f.store.getSession('s'))!.contextSelectionId).toBe(selection);
    await f.runAgain('work-after-confirmed-restores');
    expect(f.calls).toBe(modelCalls + 7);
    const subsequent = await f.checkpoint.preview(f.read, early);
    expect(subsequent.files.map((file) => [file.path, file.status])).toEqual([
      ['created', 'unchanged'],
      ['created-next.txt', 'remove'],
      ['original.txt', 'restore'],
    ]);
    await invokeRestore(f, early, 'restore-after-next-run', 'restore-after-next-run-id');
    const nextAsk = await restoreApproval(f);
    expect(nextAsk.id).not.toBe(earlyAsk.id);
    await approveRestore(f, nextAsk);
    await f.runtime.waitForCommand('restore-after-next-run');
    expect(
      (await f.checkpoint.readRestoreIntent(f.read, early, 'restore-after-next-run-id'))!.value,
    ).toMatchObject({ phase: 'restored' });
    expect(readFileSync(join(f.workspace, 'original.txt')).equals(f.original)).toBe(true);
    expect(existsSync(join(f.workspace, 'created-next.txt'))).toBe(false);
    expect(f.calls).toBe(modelCalls + 7);
  } finally {
    await f.close();
  }
}, 15000);

test('known failed carrier and an empty effect ledger retain zero-effect evidence without blocking a fresh restore or Fork', async () => {
  const f = await fixture('restore-before-image-fail');
  try {
    await f.run();
    const pointId = await earliestPoint(f);
    const before = await f.checkpoint.files.readBytes('original.txt', {
      maxBytes: 2 * 1024 * 1024,
    });
    const createdBefore = await f.checkpoint.files.readBytes('created', {
      maxBytes: 2 * 1024 * 1024,
    });
    const modelCalls = f.calls;
    let physicalRestores = 0,
      physicalRemoves = 0;
    const restore = f.checkpoint.files.restore,
      remove = f.checkpoint.files.remove;
    f.checkpoint.files.restore = async (input) => {
      physicalRestores++;
      return restore(input);
    };
    f.checkpoint.files.remove = async (input) => {
      physicalRemoves++;
      return remove(input);
    };
    await invokeRestore(f, pointId, 'restore-no-effect', 'restore-no-effect-id');
    const firstAsk = await restoreApproval(f);
    await approveRestore(f, firstAsk);
    await f.runtime.waitForCommand('restore-no-effect');
    const failed = await f.checkpoint.readRestoreIntent(f.read, pointId, 'restore-no-effect-id');
    expect(failed!.value).toMatchObject({
      phase: 'failed',
      files: [
        { path: 'created', state: 'failed', confirmedPost: null },
        { path: 'original.txt', state: 'not_started', confirmedPost: null },
      ],
    });
    const carrier = (await f.store.listExecutions('s')).find(
      (execution) => execution.originCommandId === 'restore-no-effect',
    )!;
    expect(carrier.status).toBe('failed');
    expect(JSON.parse((carrier.result as { content: string }).content)).toEqual(failed!.value);
    expect(
      await f.read.records.list({ contentType: 'builtin.files.checkpoint.restore-effect' }),
    ).toHaveLength(0);
    expect(
      (await f.checkpoint.files.readBytes('original.txt', { maxBytes: 2 * 1024 * 1024 })).baseline,
    ).toEqual(before.baseline);
    expect(
      (await f.checkpoint.files.readBytes('created', { maxBytes: 2 * 1024 * 1024 })).baseline,
    ).toEqual(createdBefore.baseline);
    expect([physicalRestores, physicalRemoves]).toEqual([0, 0]);
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    await invokeRestore(f, pointId, 'restore-no-effect', 'restore-no-effect-id');
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect([physicalRestores, physicalRemoves]).toEqual([0, 0]);
    expect((await f.checkpoint.preview(f.read, pointId)).files.map((file) => file.status)).toEqual([
      'remove',
      'restore',
    ]);
    await f.runtime.forkSession({
      expectedStoreId: f.storeId,
      commandId: 'fork-after-no-effect',
      sourceSessionId: 's',
      expectedContextSelectionId: (await f.store.getSession('s'))!.contextSelectionId,
      newSessionId: 'fork-after-no-effect-session',
      subjectId: 'owner',
      title: 'Fork with exact failed no-effect evidence',
    });
    const anchor = await f.store.getExtensionRecord({
      sessionId: 'fork-after-no-effect-session',
      extensionId: 'builtin.files',
      key: 'checkpoint/fork/snapshot',
    });
    const events = (
      anchor!
        .value as unknown as import('../../../src/business/file-checkpoints/types').FileCheckpointForkSnapshot
    ).events;
    expect(events.map((event) => event.kind)).toEqual(['capture', 'restore']);
    const retained = events[1]!;
    expect(retained.kind).toBe('restore');
    if (retained.kind !== 'restore') throw new Error('failed restore source evidence missing');
    expect(retained.journal.sessionId).toBe('s');
    expect(retained.journal.value).toEqual(failed!.value);
    expect(retained.effects).toHaveLength(0);
    expect([physicalRestores, physicalRemoves]).toEqual([0, 0]);
    await invokeRestore(f, pointId, 'restore-after-no-effect', 'restore-after-no-effect-id');
    const secondAsk = await restoreApproval(f);
    expect(secondAsk.id).not.toBe(firstAsk.id);
    await approveRestore(f, secondAsk);
    await f.runtime.waitForCommand('restore-after-no-effect');
    expect(
      (await f.checkpoint.readRestoreIntent(f.read, pointId, 'restore-after-no-effect-id'))!.value,
    ).toMatchObject({ phase: 'restored' });
    expect(readFileSync(join(f.workspace, 'original.txt')).equals(f.original)).toBe(true);
    expect(existsSync(join(f.workspace, 'created'))).toBe(false);
    expect([physicalRestores, physicalRemoves]).toEqual([1, 1]);
    expect(f.calls).toBe(modelCalls);
  } finally {
    await f.close();
  }
}, 15000);

test('a committed pending effect ledger never becomes a zero-effect proof or permits Fork and replayed file effects', async () => {
  const f = await fixture('restore-after-ledger-fail');
  try {
    await f.run();
    const pointId = await earliestPoint(f);
    const before = await f.checkpoint.files.readBytes('original.txt', {
      maxBytes: 2 * 1024 * 1024,
    });
    const createdBefore = await f.checkpoint.files.readBytes('created', {
      maxBytes: 2 * 1024 * 1024,
    });
    const calls = f.calls;
    let physicalEffects = 0;
    const restore = f.checkpoint.files.restore,
      remove = f.checkpoint.files.remove;
    f.checkpoint.files.restore = async (input) => {
      physicalEffects++;
      return restore(input);
    };
    f.checkpoint.files.remove = async (input) => {
      physicalEffects++;
      return remove(input);
    };
    await invokeRestore(f, pointId);
    await approveRestore(f, await restoreApproval(f));
    await f.runtime.waitForCommand('restore');
    const journal = await f.checkpoint.readRestoreIntent(f.read, pointId, 'restore-real');
    expect(journal!.value).toMatchObject({ phase: 'failed' });
    const effects = await f.read.records.list({
      contentType: 'builtin.files.checkpoint.restore-effect',
    });
    expect(effects).toHaveLength(1);
    expect(effects[0]!.value).toMatchObject({ state: 'pending', confirmedPost: null });
    const preview = await f.checkpoint.preview(f.read, pointId);
    expect(
      preview.files.every(
        (file) => file.status === 'unavailable' && file.reason === 'checkpoint_restore_unconfirmed',
      ),
    ).toBe(true);
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    const selectedId = (await f.store.getSession('s'))!.contextSelectionId;
    let forkFailure: unknown;
    try {
      await f.runtime.forkSession({
        expectedStoreId: f.storeId,
        commandId: 'fork-after-pending-ledger',
        sourceSessionId: 's',
        expectedContextSelectionId: selectedId,
        newSessionId: 'forbidden-pending-ledger-fork',
        subjectId: 'owner',
        title: 'Cannot reinterpret a pending effect as zero effects',
      });
    } catch (error) {
      forkFailure = error;
    }
    expect(forkFailure).toMatchObject({ code: 'checkpoint_restore_unconfirmed' });
    expect(await f.store.getSession('forbidden-pending-ledger-fork')).toBeNull();
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    await invokeRestore(f, pointId);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect(
      (await f.checkpoint.files.readBytes('original.txt', { maxBytes: 2 * 1024 * 1024 })).baseline,
    ).toEqual(before.baseline);
    expect(
      (await f.checkpoint.files.readBytes('created', { maxBytes: 2 * 1024 * 1024 })).baseline,
    ).toEqual(createdBefore.baseline);
    expect(physicalEffects).toBe(0);
    expect(f.calls).toBe(calls);
  } finally {
    await f.close();
  }
}, 15000);

test('post-publication invalid byte confirmation cannot seal a usable restore baseline or permit another effect', async () => {
  const f = await fixture('restore-ask');
  try {
    await f.run();
    const pointId = await earliestPoint(f);
    const originalRestore = f.checkpoint.files.restore;
    let publications = 0;
    f.checkpoint.files.restore = async (input) => {
      const result = await originalRestore(input);
      publications++;
      return { ...result, baseline: { ...result.baseline, hash: '0'.repeat(64) } };
    };
    const calls = f.calls;
    await invokeRestore(f, pointId);
    await approveRestore(f, await restoreApproval(f));
    await f.runtime.waitForCommand('restore');
    const execution = (await f.store.listExecutions('s')).find(
      (value) => value.originCommandId === 'restore',
    );
    expect(execution!.status).toBe('outcome_unknown');
    expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
    const journal = await f.checkpoint.readRestoreIntent(f.read, pointId, 'restore-real');
    expect(journal!.contentVersion).toBe(2);
    expect(journal!.value).toMatchObject({ phase: 'outcome_unknown' });
    const state = journal!
      .value as unknown as import('../../../src/files').FileCheckpointRestoreJournal;
    expect(state.files.find((value) => value.path === 'original.txt')).toMatchObject({
      state: 'outcome_unknown',
      confirmedPost: null,
      error: 'checkpoint_restore_confirmation_invalid',
    });
    expect(publications).toBe(1);
    expect(f.calls).toBe(calls);
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    await invokeRestore(f, pointId);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect(publications).toBe(1);
    expect(f.calls).toBe(calls);
    expect(
      (
        await f.store.readExecutionGroupSafety({
          expectedStoreId: f.storeId,
          sessionId: 's',
          subjectId: 'owner',
        })
      ).quiescent,
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('original selected branch membership and actual last image conflict reject restoration with zero writes and zero Model', async () => {
  const f = await fixture('restore-ask');
  try {
    await f.run();
    const id = await earliestPoint(f);
    const calls = f.calls;
    const session = (await f.store.getSession('s'))!;
    await f.runtime.selectContext({
      expectedStoreId: f.storeId,
      commandId: 'rewind',
      sessionId: 's',
      subjectId: 'owner',
      expectedContextSelectionId: session.contextSelectionId,
      boundary: null,
    });
    expect(
      (await f.checkpoint.preview(f.read, id)).files.every((file) => file.status === 'unavailable'),
    ).toBe(true);
    await invokeRestore(f, id);
    await f.runtime.waitForCommand('restore');
    expect(await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real')).toBeNull();
    expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('last\r\n');
    expect(existsSync(join(f.workspace, 'created'))).toBe(true);
    expect(f.calls).toBe(calls);
  } finally {
    await f.close();
  }
  const changed = await fixture('restore-ask');
  try {
    await changed.run();
    const id = await earliestPoint(changed);
    const calls = changed.calls;
    writeFileSync(join(changed.workspace, 'original.txt'), 'external');
    await invokeRestore(changed, id);
    await changed.runtime.waitForCommand('restore');
    expect(await changed.checkpoint.readRestoreIntent(changed.read, id, 'restore-real')).toBeNull();
    expect(readFileSync(join(changed.workspace, 'original.txt'), 'utf8')).toBe('external');
    expect(existsSync(join(changed.workspace, 'created'))).toBe(true);
    expect(changed.calls).toBe(calls);
  } finally {
    await changed.close();
  }
});

test('actual namespace final read-set drift after Ask prevents every restoration effect', async () => {
  const f = await fixture('restore-ask');
  try {
    await f.run();
    const id = await earliestPoint(f);
    const calls = f.calls;
    const mark = f.store.markDispatching;
    let drifted = false;
    f.store.markDispatching = async (input) => {
      if (!drifted && input.readSet?.executionGroup) {
        drifted = true;
        const db = new Database(join(f.profile.dataRoot, f.profile.profile, 'core.db'));
        try {
          db.run(
            'UPDATE extension_record SET revision=revision+1 WHERE extension_id=? AND scope_id=? AND key=?',
            ['builtin.files', 's', `checkpoint/${id}/head`],
          );
        } finally {
          db.close();
        }
      }
      return mark(input);
    };
    await invokeRestore(f, id);
    const ask = await restoreApproval(f);
    await approveRestore(f, ask);
    await f.runtime.waitForCommand('restore');
    expect(await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real')).toBeNull();
    expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('last\r\n');
    expect(existsSync(join(f.workspace, 'created'))).toBe(true);
    expect(f.calls).toBe(calls);
    expect(
      (await f.store.listExecutions('s'))
        .filter((execution) => execution.originCommandId === 'restore')
        .every((execution) => execution.status !== 'succeeded'),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('publication followed by actual restore journal CAS failure remains unknown with original pending intent and persistent fence', async () => {
  const f = await fixture('restore-seal');
  try {
    await f.run();
    const id = await earliestPoint(f);
    const calls = f.calls;
    await invokeRestore(f, id);
    const ask = await restoreApproval(f);
    await approveRestore(f, ask);
    await f.runtime.waitForCommand('restore');
    const execution = (await f.store.listExecutions('s')).find(
      (execution) => execution.originCommandId === 'restore',
    )!;
    expect(execution.status).toBe('outcome_unknown');
    const journal = await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real');
    expect(journal!.value).toMatchObject({
      phase: 'restoring',
      files: [{ state: 'removed' }, { state: 'pending' }],
    });
    expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
    expect(existsSync(join(f.workspace, 'created'))).toBe(false);
    const safety = await f.store.readExecutionGroupSafety({
      expectedStoreId: f.storeId,
      sessionId: 's',
      subjectId: 'owner',
    });
    expect(safety.quiescent).toBe(false);
    expect(safety.unconfirmedExecutionIds).toContain(execution.id);
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    await invokeRestore(f, id);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect((await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real'))!.revision).toBe(
      journal!.revision,
    );
    expect(f.calls).toBe(calls);
    const status = await f.runtime.queryExtension({
      expectedStoreId: f.storeId,
      subjectId: 'owner',
      sessionId: 's',
      extensionId: 'builtin.files',
      queryId: 'files.checkpoint.restore-status',
      input: { checkpointId: id, restoreId: 'restore-real' },
    });
    expect(status[0]!.payload).toMatchObject({
      journal: journal!.value,
      execution: { id: execution.id, status: 'outcome_unknown' },
    });
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    await f.runtime.close();
    prepareColdProfile(f.profile);
    const cold = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      const read: ReadContext = {
        ...f.read,
        records: {
          get: (key) =>
            cold.getExtensionRecord({ sessionId: 's', extensionId: 'builtin.files', key }),
          list: (options) =>
            cold.listExtensionRecords({ sessionId: 's', extensionId: 'builtin.files', ...options }),
        },
      };
      expect((await f.checkpoint.readRestoreIntent(read, id, 'restore-real'))!.value).toEqual(
        journal!.value,
      );
      expect((await cold.getMetadata()).lastChangeCursor).toBe(cursor);
      expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
    } finally {
      await cold.close();
    }
  } finally {
    await f.close();
  }
});

test('missing immutable preimage and actual Model proof drift reject the Action before any file publication', async () => {
  for (const fault of ['media', 'model-proof'] as const) {
    const f = await fixture('restore-ask');
    try {
      await f.run();
      const id = await earliestPoint(f);
      const calls = f.calls;
      const point = await f.checkpoint.readPoint(f.read, id);
      const original = point.files.find((file) => file.path === 'original.txt')!;
      if (fault === 'media') {
        const ref = await f.store.getArtifactReference({
          expectedStoreId: f.storeId,
          sessionId: 's',
          subjectId: 'owner',
          scope: original.first!.artifact!.scope!,
          refId: original.first!.artifact!.id,
        });
        rmSync(artifactPath(join(f.profile.dataRoot, f.profile.profile), ref!.hash));
      } else {
        const db = new Database(join(f.profile.dataRoot, f.profile.profile, 'core.db'));
        try {
          db.run(
            "UPDATE extension_record SET json=json_set(json,'$.first.source.modelInputHash',?),revision=revision+1 WHERE extension_id=? AND scope_id=? AND key=?",
            [
              '0'.repeat(64),
              'builtin.files',
              's',
              `checkpoint/${id}/file/${bytesDigest(Buffer.from('original.txt'))}`,
            ],
          );
        } finally {
          db.close();
        }
      }
      await invokeRestore(f, id);
      await f.runtime.waitForCommand('restore');
      expect(await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real')).toBeNull();
      expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('last\r\n');
      expect(existsSync(join(f.workspace, 'created'))).toBe(true);
      expect(f.calls).toBe(calls);
      expect(
        (
          await f.runtime.listInteractions({
            expectedStoreId: f.storeId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions,
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
});

test('actual selected-context change between approved final capture and SQL dispatch rejects the original restoration', async () => {
  const f = await fixture('restore-ask');
  try {
    await f.run();
    const id = await earliestPoint(f);
    const calls = f.calls;
    const original = (await f.store.getSession('s'))!.contextSelectionId;
    const page = await f.store.getSelectedContext({
      expectedStoreId: f.storeId,
      sessionId: 's',
      contextSelectionId: original,
      messageLimit: 200,
      sourceLimit: 100,
    });
    const last = page.messages.at(-1)!;
    await f.runtime.selectContext({
      expectedStoreId: f.storeId,
      commandId: 'retained-selection',
      sessionId: 's',
      subjectId: 'owner',
      expectedContextSelectionId: original,
      boundary: { messageId: last.id, seq: last.seq },
    });
    const mark = f.store.markDispatching;
    let selected = false;
    f.store.markDispatching = async (input) => {
      if (!selected && input.readSet?.executionGroup) {
        selected = true;
        const db = new Database(join(f.profile.dataRoot, f.profile.profile, 'core.db'));
        try {
          db.run('UPDATE session SET context_selection_id=? WHERE id=?', [original, 's']);
        } finally {
          db.close();
        }
      }
      return mark(input);
    };
    await invokeRestore(f, id);
    const ask = await restoreApproval(f);
    await approveRestore(f, ask);
    await f.runtime.waitForCommand('restore');
    expect(selected).toBe(true);
    expect(await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real')).toBeNull();
    expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('last\r\n');
    expect(existsSync(join(f.workspace, 'created'))).toBe(true);
    expect(f.calls).toBe(calls);
    const actual = (await f.store.listExecutions('s')).find(
      (execution) => execution.originCommandId === 'restore',
    )!;
    expect(actual.status).toBe('failed');
    expect(actual.result).toMatchObject({
      details: { adapterAttempted: false, code: 'execution_group_not_quiescent' },
    });
  } finally {
    await f.close();
  }
});

test('accepted independent work at final SQL cannot be excluded by the restoring carrier', async () => {
  const f = await fixture('restore-ask');
  try {
    await f.run();
    const id = await earliestPoint(f);
    const calls = f.calls;
    const mark = f.store.markDispatching;
    let accepted = false;
    f.store.markDispatching = async (input) => {
      if (!accepted && input.readSet?.executionGroup) {
        accepted = true;
        await f.store.acceptCommand({
          expectedStoreId: f.storeId,
          commandId: 'independent',
          sessionId: 's',
          subjectId: 'owner',
          request: {
            kind: 'extension.invoke',
            extensionId: 'builtin.files',
            actionId: 'fixture.intent',
            definitionVersion: '1',
            input: { pointId: id, restoreId: 'independent-blocked' },
          },
        });
      }
      return mark(input);
    };
    await invokeRestore(f, id);
    const ask = await restoreApproval(f);
    await approveRestore(f, ask);
    await f.runtime.waitForCommand('restore');
    await f.runtime.waitForCommand('independent');
    expect(accepted).toBe(true);
    expect(await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real')).toBeNull();
    expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('last\r\n');
    expect(existsSync(join(f.workspace, 'created'))).toBe(true);
    expect(f.calls).toBe(calls);
    expect(
      (await f.store.listExecutions('s')).find(
        (execution) => execution.originCommandId === 'restore',
      )!.result,
    ).toMatchObject({
      details: { adapterAttempted: false, code: 'execution_group_not_quiescent' },
    });
  } finally {
    await f.close();
  }
});

test('pure scoped registration shares original descriptors and lazily owns/closes each actual Tool, query and restoration attempt', async () => {
  let called = 0;
  const readonly = createScopedFileCheckpointing(async () => {
    called++;
    throw new Error('must not resolve during registration');
  });
  expect(called).toBe(0);
  expect(readonly.tools).toBeUndefined();
  const f = await fixture('lazy');
  try {
    expect(f.resolved).toBe(0);
    const metadata = (extension: typeof f.extension) => ({
      id: extension.id,
      version: extension.version,
      records: extension.records,
      tools: extension.tools?.map(
        ({ execute: _execute, formatModelResult: _formatter, ...metadata }) => metadata,
      ),
      actions: extension.actions
        ?.filter((action) => action.id === 'files.checkpoint.restore')
        .map(({ prepare: _prepare, execute: _execute, ...metadata }) => metadata),
      queries: extension.queries?.map(({ execute: _execute, ...metadata }) => metadata),
    });
    expect(metadata(f.extension)).toEqual(metadata(f.checkpoint.extension));
    await f.run();
    const id = await earliestPoint(f);
    const calls = f.calls;
    expect([f.resolved, f.closed]).toEqual([5, 5]);
    const before = (await f.store.getMetadata()).lastChangeCursor;
    const views = await f.runtime.queryExtension({
      expectedStoreId: f.storeId,
      subjectId: 'owner',
      sessionId: 's',
      extensionId: 'builtin.files',
      queryId: 'files.checkpoint.detail',
      input: { pointId: id },
    });
    expect(
      (views[0]!.payload as { files: { status: string }[] }).files.map((file) => file.status),
    ).toEqual(['remove', 'restore']);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(before);
    expect([f.resolved, f.closed]).toEqual([6, 6]);
    await invokeRestore(f, id);
    const ask = await restoreApproval(f);
    expect(f.resolved).toBe(f.closed);
    await approveRestore(f, ask);
    await f.runtime.waitForCommand('restore');
    expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
    expect(existsSync(join(f.workspace, 'created'))).toBe(false);
    expect(f.resolved).toBe(f.closed);
    expect(f.resolved).toBeGreaterThanOrEqual(6);
    expect(f.calls).toBe(calls);
    let missingError: unknown;
    try {
      await f.runtime.queryExtension({
        expectedStoreId: f.storeId,
        subjectId: 'owner',
        sessionId: 's',
        extensionId: 'builtin.files',
        queryId: 'files.checkpoint.detail',
        input: { pointId: '0'.repeat(64) },
      });
    } catch (error) {
      missingError = error;
    }
    expect(missingError).toMatchObject({ code: 'checkpoint_not_found' });
    expect(f.resolved).toBe(f.closed);
  } finally {
    await f.close();
  }
});

test('scoped close failure after full restoration preserves actual unknown even when durable journal says restored', async () => {
  const f = await fixture('lazy-close');
  try {
    await f.run();
    const id = await earliestPoint(f);
    const calls = f.calls;
    await invokeRestore(f, id);
    await approveRestore(f, await restoreApproval(f));
    await f.runtime.waitForCommand('restore');
    const original = (await f.store.listExecutions('s')).find(
      (execution) => execution.originCommandId === 'restore',
    )!;
    expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
    expect(existsSync(join(f.workspace, 'created'))).toBe(false);
    expect(original.status).toBe('outcome_unknown');
    const journal = await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real');
    expect(journal!.value).toMatchObject({ phase: 'restored', executionId: original.id });
    const views = await f.runtime.queryExtension({
      expectedStoreId: f.storeId,
      subjectId: 'owner',
      sessionId: 's',
      extensionId: 'builtin.files',
      queryId: 'files.checkpoint.restore-status',
      input: { checkpointId: id, restoreId: 'restore-real' },
    });
    expect(views[0]!.payload).toMatchObject({
      journal: { phase: 'restored' },
      execution: { id: original.id, status: 'outcome_unknown' },
    });
    const revision = journal!.revision;
    const resolved = f.resolved;
    await invokeRestore(f, id);
    await f.runtime.waitForCommand('restore');
    expect((await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real'))!.revision).toBe(
      revision,
    );
    expect(f.resolved).toBe(resolved);
    expect(f.calls).toBe(calls);
  } finally {
    await f.close();
  }
});
