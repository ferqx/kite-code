// Run with Electron in Node mode against a staged Windows desktop agent entry.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

assert.equal(process.platform, 'win32');
assert.ok(process.versions.electron);
const { openSqliteStore, createSqliteEventLane } = await import(
  pathToFileURL(resolve(process.argv[2])).href
);
const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'kite-events-')));
const profile = { dataRoot: resolve(root, 'data'), profile: 'test' };
const writer = await openSqliteStore({
  ...profile,
  compactDesktopHistory: true,
  leanHistory: true,
});
const expectedStoreId = (await writer.getMetadata()).storeId;
const lane = createSqliteEventLane(profile, expectedStoreId);
const reader = lane.store;
try {
  await lane.warm();
  const wrong = createSqliteEventLane(profile, 'another-store');
  try {
    await assert.rejects(wrong.warm(), { code: 'store_changed' });
  } finally {
    await wrong.store.close();
  }
  await writer.createWorkspace({ expectedStoreId, id: 'w', rootUri: 'file:///test', name: 'test' });
  const write = (i) =>
    writer.createSession({
      expectedStoreId,
      sessionId: 's' + i,
      workspaceId: 'w',
      commandId: 'create' + i,
      subjectId: 'owner',
      title: 'history ' + i,
    });
  const input = { after: '0', limit: 200 };
  await Promise.all(
    Array.from({ length: 16 }, async (_, i) => {
      await write(i);
      const page = await reader.getChanges(input);
      assert.equal(page.events.at(-1).cursor, page.metadata.lastChangeCursor);
    }),
  );
  for (const sessionIds of [undefined, [], ['s1'], ['s1', 's3']]) {
    const request = { ...input, sessionIds };
    assert.deepEqual(await reader.getChanges(request), await writer.getChanges(request));
  }
  await assert.rejects(reader.getChanges({ after: '-1' }), { code: 'invalid_cursor' });
  await assert.rejects(reader.getChanges({ after: '9223372036854775807' }), {
    code: 'cursor_ahead',
  });
  const active = new AbortController(),
    queued = new AbortController();
  const first = reader.getChanges(input, active.signal);
  const second = reader.getChanges(input, queued.signal);
  queued.abort();
  await Promise.resolve();
  active.abort();
  await Promise.all([first, second].map((p) => assert.rejects(p, { name: 'AbortError' })));
  assert.deepEqual(await reader.getChanges(input), await writer.getChanges(input));
  const waiting = Array.from({ length: 128 }, () => reader.getMetadata());
  await assert.rejects(reader.getMetadata(), { code: 'storage_queue_full' });
  const closing = reader.close();
  await assert.rejects(reader.getMetadata(), { code: 'store_closed' });
  const results = await Promise.all(waiting);
  await closing;
  assert.deepEqual(results.at(-1), await writer.getMetadata());
  console.log('native event reader passed');
} finally {
  await reader.close();
  await writer.close();
}
