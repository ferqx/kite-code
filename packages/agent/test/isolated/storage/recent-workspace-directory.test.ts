import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { openSqliteStore } from '../../../src/sqlite';
import { readDirectory } from '../../../src/storage/sqlite/directory';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';

test('recent directory returns scoped display order and exact snapshot pages without changing ordinary ordering', async () => {
  const dataRoot = temporaryDirectory('kite-recent-directory-');
  const profile = 'default';
  let store = await openSqliteStore({ dataRoot, profile });
  try {
    const { storeId: expectedStoreId } = await store.getMetadata();
    const base = { expectedStoreId, subjectId: 'owner' };
    const recent = { ...base, workspaceId: 'w', order: 'recent' as const };
    for (const id of ['w', 'other'])
      await store.createWorkspace({ expectedStoreId, id, rootUri: `file:///${id}`, name: id });

    const sessions = [
      ['old-resumed', 'w', 'owner', 300],
      ['ordinary', 'w', 'owner', 200],
      ['foreign-workspace', 'other', 'owner', 500],
      ['other-subject', 'w', 'stranger', 600],
      ['last-created', 'w', 'owner', 100],
    ] as const;
    for (const [sessionId, workspaceId, subjectId] of sessions) {
      await store.createSession({
        expectedStoreId,
        sessionId,
        workspaceId,
        subjectId,
        title: sessionId,
        commandId: `create-${sessionId}`,
      });
    }
    await store.close();
    {
      using raw = new Database(join(dataRoot, profile, 'core.db'));
      for (const [sessionId, , , time] of sessions) {
        raw.run(
          "INSERT INTO message(id,session_id,seq,role,status,source_json) VALUES(?,?,1,'user','complete',?)",
          [
            sessionId,
            sessionId,
            JSON.stringify({ createdAt: sessionId === 'ordinary' ? 400 : time }),
          ],
        );
        raw.run(
          "UPDATE change_event SET type='message.updated',payload_json=? WHERE cursor=(SELECT MAX(cursor) FROM change_event WHERE scope_session_id=?)",
          [JSON.stringify({ format: 'kite.session-log', version: 1, occurredAt: time }), sessionId],
        );
      }
    }
    {
      using raw = new Database(join(dataRoot, profile, 'core.db'), { readonly: true });
      const operations = new SqliteOperations(raw, true);
      const rows = operations.rows.bind(operations);
      const plan: string[] = [];
      operations.rows = (sql, ...args) => {
        if (sql.includes('AS activity_updated_at'))
          plan.push(...rows(`EXPLAIN QUERY PLAN ${sql}`, ...args).map((row) => String(row.detail)));
        return rows(sql, ...args);
      };
      try {
        readDirectory(operations, 'session', { ...recent, limit: 2 });
        expect(plan.some((line) => line.includes('change_event_session_cursor'))).toBe(true);
        expect(plan.some((line) => line.includes('MATERIALIZE recorded_event'))).toBe(false);
      } finally {
        operations.releaseStatements();
      }
    }
    store = await openSqliteStore({ dataRoot, profile });
    const page = await store.listSessionDirectory({ ...recent, limit: 2 });
    expect(
      page.items.map(({ session, seq, activity }) => [session.id, seq, activity?.updatedAt]),
    ).toEqual([
      ['ordinary', '1', 200],
      ['old-resumed', '2', 300],
    ]);
    expect(page.nextAfterSeq).toBe('2');
    const cursor = {
      afterSeq: page.nextAfterSeq!,
      upperSeq: page.upperSeq,
      snapshotCursor: page.snapshotCursor,
    };
    const next = await store.listSessionDirectory({ ...recent, ...cursor, limit: 2 });
    expect(next.items.map(({ session, seq }) => [session.id, seq])).toEqual([
      ['last-created', '3'],
    ]);
    expect(next.nextAfterSeq).toBeNull();
    expect(
      await store.listSessionDirectory({ ...recent, afterSeq: '2' }).then(
        () => null,
        (error) => error.code,
      ),
    ).toBe('invalid_page');
    expect(
      await store.listSessionDirectory({ ...base, order: 'recent' }).then(
        () => null,
        (error) => error.code,
      ),
    ).toBe('invalid_page');
    const named = await store.listSessionDirectory({
      ...base,
      sessionIds: 'old-resumed,other-subject,foreign-workspace',
    });
    expect(named.items.map(({ session }) => session.id)).toEqual([
      'old-resumed',
      'foreign-workspace',
    ]);
    const unmodified = await store.listSessionDirectory({ ...base, workspaceId: 'w' });
    expect(unmodified.items.map(({ session, seq }) => [session.id, seq])).toEqual([
      ['old-resumed', '1'],
      ['ordinary', '2'],
      ['last-created', '5'],
    ]);
    await store.createWorkspace({
      expectedStoreId,
      id: 'new',
      rootUri: 'file:///new',
      name: 'new',
    });
    expect(
      await store.listSessionDirectory({ ...recent, ...cursor }).then(
        () => null,
        (error) => error.code,
      ),
    ).toBe('directory_changed');
  } finally {
    await store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
