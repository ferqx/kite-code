import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { artifactPath } from '../../../../src/artifacts-files';
import { bytesDigest } from '../../../../src/business/file-checkpoints/records';
import type { ReadContext } from '../../../../src/extensions';
import { filePreimageId } from '../../../../src/files';
import { earliestPoint, fixture, invokeRestore } from './fixture';

export function registerPublicationTests() {
  test('new captures require a trusted matching execution root before any file or checkpoint publication', async () => {
    for (const mode of ['root-missing-proof', 'root-wrong-proof'] as const) {
      const f = await fixture(mode);
      try {
        await f.run();
        expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
        expect(existsSync(join(f.workspace, 'created'))).toBe(false);
        expect((await f.checkpoint.listPoints(f.read)).items).toEqual([]);
      } finally {
        await f.close();
      }
    }
  });

  test('one Run and trigger retain distinct root epochs, reject cross-root restore and recover each original root after returning', async () => {
    const f = await fixture('root-switch');
    const alternate = f.openCheckpoint(f.alternate);
    try {
      await f.run();
      const points = (await f.checkpoint.listPoints(f.read)).items.map((row) => row.checkpoint);
      expect(points).toHaveLength(3);
      expect(new Set(points.map((point) => point.id)).size).toBe(3);
      expect(new Set(points.map((point) => point.boundary.runId)).size).toBe(1);
      expect(new Set(points.map((point) => point.boundary.triggerMessageId)).size).toBe(1);
      const first = points.find((point) => point.boundary.executionRoot!.epoch === '0')!;
      const other = points.find((point) => point.boundary.executionRoot!.epoch === '1')!;
      const savedPoints = await f.store.listExtensionRecords({
        sessionId: 's',
        extensionId: 'builtin.files',
        contentType: 'builtin.files.checkpoint',
      });
      expect(
        (await f.checkpoint.preview(f.read, other.id)).files.every(
          (file) =>
            file.status === 'unavailable' && file.reason === 'checkpoint_execution_root_conflict',
        ),
      ).toBe(true);
      expect(
        (await alternate.preview(f.read, first.id)).files.every(
          (file) =>
            file.status === 'unavailable' && file.reason === 'checkpoint_execution_root_conflict',
        ),
      ).toBe(true);
      await invokeRestore(f, other.id, 'cross-root', 'cross-root-intent');
      await f.runtime.waitForCommand('cross-root');
      expect(
        await f.checkpoint.readRestoreIntent(f.read, other.id, 'cross-root-intent'),
      ).toBeNull();
      expect(readFileSync(join(f.alternate, 'original.txt'), 'utf8')).toBe('last\r\n');
      expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('middle\r\n');
      expect(
        (await f.checkpoint.preview(f.read, first.id)).files.map((file) => file.status).sort(),
      ).toEqual(['remove', 'restore']);
      await invokeRestore(f, first.id, 'restore-source', 'restore-source-intent');
      await f.runtime.waitForCommand('restore-source');
      expect(
        (await f.checkpoint.readRestoreIntent(f.read, first.id, 'restore-source-intent'))!.value,
      ).toMatchObject({ phase: 'restored' });
      expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
      expect(existsSync(join(f.workspace, 'created'))).toBe(false);
      expect(readFileSync(join(f.alternate, 'original.txt'), 'utf8')).toBe('last\r\n');
      // The source-root restore journal must not contaminate the alternate-root baseline.
      f.setRoot(f.alternate, '3');
      expect((await alternate.preview(f.read, other.id)).files.map((file) => file.status)).toEqual([
        'restore',
      ]);
      await invokeRestore(f, other.id, 'restore-alternate', 'restore-alternate-intent');
      await f.runtime.waitForCommand('restore-alternate');
      expect(
        (await alternate.readRestoreIntent(f.read, other.id, 'restore-alternate-intent'))!.value,
      ).toMatchObject({ phase: 'restored' });
      expect(readFileSync(join(f.alternate, 'original.txt'))).toEqual(f.alternateOriginal);
      expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
      expect(
        await f.store.listExtensionRecords({
          sessionId: 's',
          extensionId: 'builtin.files',
          contentType: 'builtin.files.checkpoint',
        }),
      ).toEqual(savedPoints);
    } finally {
      await alternate.close();
      await f.close();
    }
  });

  test('saved version 2 file sources remain readable and recoverable with the expanded source schema', async () => {
    const f = await fixture('legacy-write');
    try {
      await f.run();
      const id = await earliestPoint(f);
      const point = await f.checkpoint.readPoint(f.read, id);
      expect(point.files.every((file) => file.first!.source.definitionVersion === '2')).toBe(true);
      await invokeRestore(f, id);
      await f.runtime.waitForCommand('restore');
      expect(
        (await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real'))!.value,
      ).toMatchObject({ phase: 'restored' });
      expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
      expect(existsSync(join(f.workspace, 'created'))).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('nested create receipts retain recoverable file preimages and restore leaves directory scaffolding intact', async () => {
    const f = await fixture('nested-create');
    try {
      await f.run();
      const writes = (await f.store.getView('s')).executions.filter(
        (execution) => execution.kind === 'tool' && execution.definitionId === 'files.write',
      );
      expect(writes.map((execution) => execution.status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
      ]);
      expect(writes.map((execution) => execution.definitionVersion)).toEqual(['3', '3', '3']);
      const points = await f.checkpoint.listPoints(f.read);
      const id = points.items[0]!.checkpoint.id;
      const point = await f.checkpoint.readPoint(f.read, id);
      const created = point.files.find((file) => file.path === 'examples/nested/created')!;
      expect(created.first!.baseline).toBeNull();
      expect(created.last!.baseline.hash).toBe(bytesDigest(Buffer.from('created\r\n')));
      expect(readFileSync(join(f.workspace, 'examples/nested/created'), 'utf8')).toBe(
        'created\r\n',
      );
      const preview = await f.checkpoint.preview(f.read, id);
      expect(preview.files.find((file) => file.path === created.path)!.status).toBe('remove');
      await invokeRestore(f, id);
      await f.runtime.waitForCommand('restore');
      const restored = await f.checkpoint.readRestoreIntent(f.read, id, 'restore-real');
      expect(restored!.value).toMatchObject({ phase: 'restored' });
      expect(existsSync(join(f.workspace, created.path))).toBe(false);
      expect(existsSync(join(f.workspace, 'examples/nested'))).toBe(true);
      expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
    } finally {
      await f.close();
    }
  });

  test('actual Files Tool receipts seal first full preimage and last postimage; readonly preview and blocked intent have zero effect', async () => {
    const f = await fixture();
    try {
      await f.run();
      const writes = (await f.store.getView('s')).executions.filter(
        (execution) => execution.kind === 'tool' && execution.definitionId === 'files.write',
      );
      expect(
        writes.map((execution) => ({
          callId: execution.callId,
          status: execution.status,
          failure: execution.status === 'succeeded' ? null : execution.result,
        })),
      ).toEqual([
        { callId: 'call-0', status: 'succeeded', failure: null },
        { callId: 'call-1', status: 'succeeded', failure: null },
        { callId: 'call-2', status: 'succeeded', failure: null },
      ]);
      const points = await f.read.records.list({ contentType: 'builtin.files.checkpoint' });
      expect(points).toHaveLength(1);
      const id = (points[0]!.value as { id: string }).id;
      const listing = await f.checkpoint.listPoints(f.read, { limit: 1 });
      expect(listing.items.map((item) => item.checkpoint.id)).toEqual([id]);
      expect(
        (await f.checkpoint.listPoints(f.read, { afterKey: listing.nextAfterKey!, limit: 1 }))
          .items,
      ).toHaveLength(0);
      const point = await f.checkpoint.readPoint(f.read, id);
      expect(point.files).toHaveLength(2);
      const original = point.files.find((file) => file.path === 'original.txt')!,
        created = point.files.find((file) => file.path === 'created')!;
      expect(original.first!.baseline!.hash).toBe(bytesDigest(f.original));
      expect(original.first!.artifact!.id).toBe(
        await filePreimageId(
          point.checkpoint.boundary.storeId,
          's',
          original.first!.source.executionId,
        ),
      );
      expect(original.first!.artifact!.scope).toEqual({
        kind: 'execution',
        id: original.first!.source.executionId,
      });
      const full = await f.read.artifacts!.read(original.first!.artifact!);
      expect(Buffer.from(full)).toEqual(f.original);
      expect(full.length).toBeGreaterThan(300 * 1024);
      expect(original.last!.baseline.hash).toBe(bytesDigest(Buffer.from('last\r\n')));
      expect(original.first!.source.executionId).not.toBe(original.last!.source.executionId);
      expect(original.first!.source.executionId).toBe(writes[0]!.id);
      expect(original.last!.source.executionId).toBe(writes[1]!.id);
      expect(created.first!.source.executionId).toBe(writes[2]!.id);
      expect(created.first!.artifact).toBeNull();
      expect(created.first!.baseline).toBeNull();
      const cursor = (await f.store.getMetadata()).lastChangeCursor;
      const modelCalls = f.calls;
      const preview = await f.checkpoint.preview(f.read, id);
      expect(preview.files.map((file) => [file.path, file.status])).toEqual([
        ['created', 'remove'],
        ['original.txt', 'restore'],
      ]);
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
      expect(f.calls).toBe(modelCalls);
      const textChange = preview.files.find((file) => file.path === 'original.txt')!.textChange!;
      expect(textChange.addedLines).toBe(40000);
      expect(textChange.removedLines).toBe(1);
      expect(textChange.truncated).toBe(true);
      expect(Buffer.byteLength(textChange.preview)).toBeLessThanOrEqual(65536);
      expect(preview.files.find((file) => file.path === 'created')!.textChange).toMatchObject({
        addedLines: 0,
        removedLines: 1,
      });
      const logs = await f.store.getSessionLogs({
        expectedStoreId: f.storeId,
        sessionId: 's',
        subjectId: 'owner',
        afterCursor: '0',
        upperCursor: cursor,
        limit: 200,
      });
      const recorded = logs.entries.filter(
        (entry) => entry.objectId === `builtin.files/checkpoint/${id}/point`,
      );
      expect(recorded).toHaveLength(1);
      expect(recorded[0]!.type).toBe('extension.record_updated');
      expect(recorded[0]!.revision).toBe('0');
      expect(recorded[0]!.occurredAt).toBeGreaterThan(0);
      expect(
        logs.entries
          .filter(
            (entry) =>
              entry.type === 'extension.record_updated' && entry.objectId !== recorded[0]!.objectId,
          )
          .every((entry) => entry.objectId === 'unavailable'),
      ).toBe(true);
      expect(JSON.stringify(logs)).not.toContain('完整预像');
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
      for (const drift of ['hash', 'ref', 'source', 'post', 'revision'] as const) {
        const changed: ReadContext = {
          ...f.read,
          records: {
            ...f.read.records,
            async list(options) {
              const rows = await f.read.records.list(options);
              return rows.map((row) => {
                if (
                  row.contentType !== 'builtin.files.checkpoint.file' ||
                  (row.value as { path?: string }).path !== 'original.txt'
                )
                  return row;
                const altered = structuredClone(row);
                const value = altered.value as unknown as {
                  first: {
                    baseline: { hash: string };
                    artifact: { scope: { id: string } };
                    source: { attempt: number };
                  };
                  last: { baseline: { hash: string } };
                };
                if (drift === 'hash') value.first.baseline.hash = '0'.repeat(64);
                if (drift === 'ref') value.first.artifact.scope.id = 'foreign-execution';
                if (drift === 'source') value.first.source.attempt++;
                if (drift === 'post') value.last.baseline.hash = '0'.repeat(64);
                if (drift === 'revision') altered.contentVersion = 2;
                return altered;
              });
            },
          },
        };
        if (drift === 'revision') {
          let rejected = false;
          try {
            await f.checkpoint.preview(changed, id);
          } catch {
            rejected = true;
          }
          expect(rejected).toBe(true);
        } else
          expect(
            (await f.checkpoint.preview(changed, id)).files.find(
              (file) => file.path === 'original.txt',
            )!.status,
          ).toBe('unavailable');
        expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('last\r\n');
        expect(f.calls).toBe(modelCalls);
      }
      let changedHead = false;
      const raced: ReadContext = {
        ...f.read,
        records: {
          ...f.read.records,
          async list(options) {
            const result = await f.read.records.list(options);
            if (!changedHead && options?.contentType === 'builtin.files.checkpoint.file') {
              changedHead = true;
              const db = new Database(join(f.profile.dataRoot, f.profile.profile, 'core.db'));
              try {
                db.run(
                  'UPDATE extension_record SET revision=revision+1 WHERE extension_id=? AND scope_id=? AND key=?',
                  ['builtin.files', 's', point.head.key],
                );
              } finally {
                db.close();
              }
            }
            return result;
          },
        },
      };
      let racedCode = '';
      try {
        await f.checkpoint.readPoint(raced, id);
      } catch (error) {
        racedCode = (error as { code: string }).code;
      }
      expect(racedCode).toBe('checkpoint_refresh_required');
      expect(f.calls).toBe(modelCalls);
      const foreign: ReadContext = { ...f.read, sessionId: 'foreign' };
      let denied = false;
      try {
        await f.checkpoint.readPoint(foreign, id);
      } catch {
        denied = true;
      }
      expect(denied).toBe(true);
      writeFileSync(join(f.workspace, 'original.txt'), 'external');
      expect(
        (await f.checkpoint.preview(f.read, id)).files.find((file) => file.path === 'original.txt')!
          .status,
      ).toBe('conflict');
      await f.runtime.submitCommand({
        expectedStoreId: f.storeId,
        commandId: 'intent',
        sessionId: 's',
        subjectId: 'owner',
        request: {
          kind: 'extension.invoke',
          extensionId: 'builtin.files',
          actionId: 'fixture.intent',
          definitionVersion: '1',
          input: { pointId: id, restoreId: 'restore-one' },
        },
      });
      await f.runtime.waitForCommand('intent');
      const intent = await f.read.records.get('checkpoint/restore/restore-one');
      if (!intent)
        console.error(
          'intent diagnostic',
          JSON.stringify({
            command: await f.store.getCommand('intent'),
            executions: (await f.store.listExecutions('s'))
              .filter((e) => e.originCommandId === 'intent')
              .map((e) => ({ state: e.status, result: e.result })),
          }),
        );
      expect((intent!.value as { phase: string }).phase).toBe('blocked');
      const after = (await f.store.getMetadata()).lastChangeCursor;
      await f.runtime.submitCommand({
        expectedStoreId: f.storeId,
        commandId: 'intent',
        sessionId: 's',
        subjectId: 'owner',
        request: {
          kind: 'extension.invoke',
          extensionId: 'builtin.files',
          actionId: 'fixture.intent',
          definitionVersion: '1',
          input: { pointId: id, restoreId: 'restore-one' },
        },
      });
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(after);
      expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('external');
      expect(existsSync(join(f.workspace, 'created'))).toBe(true);
      expect(f.calls).toBe(modelCalls);
      const ref = original.first!.artifact!;
      const reference = await f.store.getArtifactReference({
        expectedStoreId: f.storeId,
        subjectId: 'owner',
        sessionId: 's',
        refId: ref.id,
        scope: ref.scope!,
      });
      rmSync(artifactPath(join(f.profile.dataRoot, f.profile.profile), reference!.hash));
      expect(
        (await f.checkpoint.preview(f.read, id)).files.find((file) => file.path === 'original.txt')!
          .status,
      ).toBe('unavailable');
      rmSync(join(f.workspace, 'created'));
      expect(
        (await f.checkpoint.preview(f.read, id)).files.find((file) => file.path === 'created')!
          .status,
      ).toBe('conflict');
    } finally {
      await f.close();
    }
  }, 15000);

  test('recovery boundary maps the selected current Messages while retaining original point identity and separate file conflicts', async () => {
    const f = await fixture('restore-ask');
    try {
      await f.run();
      await f.runAgain();
      const points = (await f.checkpoint.listPoints(f.read)).items
        .map((item) => item.checkpoint)
        .sort((a, b) => (BigInt(a.boundary.triggerSeq) < BigInt(b.boundary.triggerSeq) ? -1 : 1));
      const first = points[0]!,
        second = points[1]!;
      const read = async (id: string) => {
        const views = await f.runtime.queryExtension({
          expectedStoreId: f.storeId,
          subjectId: 'owner',
          sessionId: 's',
          extensionId: 'builtin.files',
          queryId: 'files.checkpoint.recovery-boundary',
          input: { pointId: id },
        });
        expect(views).toHaveLength(1);
        expect(views[0]).toMatchObject({
          contentType: 'builtin.files.checkpoint.recovery-boundary',
          contentVersion: 1,
          artifactRefs: [],
          actions: [],
        });
        return views[0]!.payload as unknown;
      };
      const calls = f.calls;
      const cursor = (await f.store.getMetadata()).lastChangeCursor;
      const before = (await f.store.getSession('s'))!;
      expect(await read(first.id)).toEqual({
        storeId: f.storeId,
        sessionId: 's',
        workspaceId: 'w',
        contextSelectionId: before.contextSelectionId,
        checkpoint: first,
        boundary: null,
        trigger: { messageId: first.boundary.triggerMessageId, seq: first.boundary.triggerSeq },
      });
      const secondBoundary = await read(second.id);
      expect(secondBoundary).toEqual({
        storeId: f.storeId,
        sessionId: 's',
        workspaceId: 'w',
        contextSelectionId: before.contextSelectionId,
        checkpoint: second,
        boundary: { messageId: second.boundary.messageId, seq: second.boundary.messageSeq },
        trigger: { messageId: second.boundary.triggerMessageId, seq: second.boundary.triggerSeq },
      });
      writeFileSync(join(f.workspace, 'original.txt'), 'external conflict');
      expect(
        (await f.checkpoint.preview(f.read, second.id)).files.some(
          (file) => file.status === 'conflict',
        ),
      ).toBe(true);
      expect(await read(second.id)).toEqual(secondBoundary);
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
      const all = await f.store.getSelectedContext({
        expectedStoreId: f.storeId,
        sessionId: 's',
        contextSelectionId: before.contextSelectionId,
      });
      const last = all.messages.at(-1)!;
      await f.runtime.selectContext({
        expectedStoreId: f.storeId,
        commandId: 'same-members',
        sessionId: 's',
        subjectId: 'owner',
        expectedContextSelectionId: before.contextSelectionId,
        boundary: { messageId: last.id, seq: last.seq },
      });
      const selected = (await f.store.getSession('s'))!;
      expect(selected.contextSelectionId).not.toBe(before.contextSelectionId);
      expect(await read(second.id)).toEqual({
        ...(secondBoundary as Record<string, unknown>),
        contextSelectionId: selected.contextSelectionId,
      });
      await f.runtime.selectContext({
        expectedStoreId: f.storeId,
        commandId: 'exclude-trigger',
        sessionId: 's',
        subjectId: 'owner',
        expectedContextSelectionId: selected.contextSelectionId,
        boundary: null,
      });
      const finalCursor = (await f.store.getMetadata()).lastChangeCursor;
      let rejected: unknown;
      try {
        await read(second.id);
      } catch (error) {
        rejected = error;
      }
      expect(rejected).toMatchObject({ code: 'checkpoint_branch_not_selected' });
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(finalCursor);
      expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('external conflict');
      expect(f.calls).toBe(calls);
      expect(
        (await f.store.listExecutions('s')).filter((execution) => execution.kind === 'job'),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('missing trusted boundary produces zero Files effect and no invented checkpoint', async () => {
    const f = await fixture('no-boundary');
    try {
      await f.run();
      expect(readFileSync(join(f.workspace, 'original.txt'))).toEqual(f.original);
      expect(existsSync(join(f.workspace, 'created'))).toBe(false);
      expect(await f.read.records.list({ contentType: 'builtin.files.checkpoint' })).toHaveLength(
        0,
      );
      expect(
        (await f.store.listExecutions('s'))
          .filter((execution) => execution.definitionId === 'files.write')
          .every((execution) => execution.status === 'failed'),
      ).toBe(true);
    } finally {
      await f.close();
    }
  }, 15000);

  test('actual publication remains confirmed while failed recovery metadata stays ineligible', async () => {
    const f = await fixture('after-fail');
    try {
      await f.run();
      expect(bytesDigest(readFileSync(join(f.workspace, 'original.txt')))).toBe(
        bytesDigest(Buffer.from('middle\r\n')),
      );
      const executions = await f.store.listExecutions('s');
      expect(
        executions.find((execution) => execution.definitionId === 'files.write'),
      ).toMatchObject({
        status: 'succeeded',
        result: { details: { fileCheckpointError: 'checkpoint_capture_unconfirmed' } },
      });
      const points = await f.read.records.list({ contentType: 'builtin.files.checkpoint' });
      const id = (points[0]!.value as { id: string }).id;
      const saved = await f.checkpoint.readPoint(f.read, id);
      expect(saved.files[0]!.first).toBeNull();
      expect(saved.files[0]!.state).toBe('unknown');
      expect(saved.files[0]!.pending).not.toBeNull();
      expect((await f.checkpoint.preview(f.read, id)).files[0]!.status).toBe('unavailable');
    } finally {
      await f.close();
    }
  }, 15000);

  test('a competing checkpoint revision leaves a confirmed publication and incomplete recovery metadata', async () => {
    const f = await fixture('after-cas');
    try {
      await f.run();
      expect(bytesDigest(readFileSync(join(f.workspace, 'original.txt')))).toBe(
        bytesDigest(Buffer.from('middle\r\n')),
      );
      const tool = (await f.store.listExecutions('s')).find(
        (execution) => execution.definitionId === 'files.write',
      )!;
      expect(tool.status).toBe('succeeded');
      expect(tool.result).toMatchObject({
        details: { fileCheckpointError: 'checkpoint_capture_unconfirmed' },
      });
      const points = await f.read.records.list({ contentType: 'builtin.files.checkpoint' });
      const id = (points[0]!.value as { id: string }).id;
      const value = await f.checkpoint.readPoint(f.read, id);
      expect(value.head.state).toBe('pending');
      expect(value.files[0]!.first).toBeNull();
      expect(value.files[0]!.pending).not.toBeNull();
      expect((await f.checkpoint.preview(f.read, id)).files[0]!.status).toBe('unavailable');
    } finally {
      await f.close();
    }
  }, 15000);

  test('cancel during actual immutable preimage publication leaves original file and no recoverable journal', async () => {
    const f = await fixture('capture-cancel');
    try {
      const work = f.run();
      const deadline = Date.now() + 3000;
      while (!f.captureEntered && Date.now() < deadline) await Bun.sleep(10);
      expect(f.captureEntered).toBe(true);
      await f.runtime.cancelCommand({
        expectedStoreId: f.storeId,
        commandId: 'cancel',
        sessionId: 's',
        subjectId: 'owner',
        targetCommandId: 'work',
      });
      f.releaseCapture();
      await work;
      expect(bytesDigest(readFileSync(join(f.workspace, 'original.txt')))).toBe(
        bytesDigest(f.original),
      );
      expect(existsSync(join(f.workspace, 'created'))).toBe(false);
      const records = await f.read.records.list({ contentType: 'builtin.files.checkpoint.file' });
      expect(records).toHaveLength(0);
      expect(
        (await f.store.listExecutions('s')).find(
          (execution) => execution.definitionId === 'files.write',
        )!.status,
      ).toBe('cancelled');
    } finally {
      await f.close();
    }
  }, 15000);
}
