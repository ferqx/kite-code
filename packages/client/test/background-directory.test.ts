import { afterEach, expect, spyOn, test } from 'bun:test';
import { createClient } from '../src';
import {
  backgroundItem as item,
  backgroundSession as session,
} from './fixtures/background-directory';

const profile = { dataRoot: '/fixture', name: 'test', accessKey: 'background' };
const server = {
  profile,
  instanceId: 'instance',
  buildId: 'build',
  apiMajor: 1,
  storeId: 'store',
  capabilities: ['sessions'],
  dataAvailability: 'available',
};
let restore: () => void = () => {};
afterEach(() => restore());
function fixture(mode: string, onConflict?: () => void) {
  let scans = 0;
  const queries: string[] = [];
  const transport = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/server') return Response.json(server);
      queries.push(url.search);
      const after = url.searchParams.get('afterSeq');
      if (!after) scans++;
      if (
        after &&
        ((mode === 'retry' && scans === 1) ||
          mode === 'always-retry' ||
          (mode === 'third' && scans < 3))
      ) {
        onConflict?.();
        return Response.json(
          {
            code: 'directory_changed',
            message: 'directory_changed',
            scope: 'request',
            requestId: 'id',
            retryable: false,
          },
          { status: 409 },
        );
      }

      const value = {
        storeId: 'store',
        highWaterSeq: '9007199254740994',
        upperSeq: '9007199254740994',
        snapshotCursor: scans === 1 ? '1' : '2',
        nextAfterSeq: after ? null : '9007199254740993',
        items: [
          item(
            after && mode !== 'duplicate' ? 'two' : `one-${scans}`,
            after ? '9007199254740994' : '9007199254740993',
          ),
        ],
      };
      if (mode === 'scope') value.items[0]!.rootSession = { ...session, workspaceId: 'wrong' };
      if (mode === 'store') value.storeId = 'wrong';
      if (mode === 'origin') value.items[0]!.execution.originStoreId = 'other';
      if (mode === 'child') value.items[0]!.execution.childSessionId = 'unbound' as never;
      if (mode === 'body')
        (value.items[0]!.execution as unknown as Record<string, unknown>).input = {
          secret: 'body',
        };
      if (mode.startsWith('source-')) {
        const entry = value.items[0]!;
        entry.execution.parentExecutionId = 'source-tool' as never;
        (entry as unknown as Record<string, unknown>).sourceTool = {
          id: mode === 'source-mismatch' ? 'another-tool' : 'source-tool',
          definitionId: mode === 'source-foreground' ? 'shell.execute' : 'shell.launch',
          definitionVersion: '1',
          ...(mode === 'source-body' ? { input: { secret: 'private command' } } : {}),
        };
      }
      if (mode === 'order') value.items[0]!.seq = '0';
      if (mode === 'filtered') {
        if (!after) {
          value.items[0]!.seq = '9007199254740991';
          value.nextAfterSeq = '9007199254740992';
        } else if (after === '9007199254740992') {
          value.items = [];
          value.nextAfterSeq = '9007199254740993';
        }
      }
      if (mode === 'cursor-before-visible') value.nextAfterSeq = '9007199254740992';
      if (mode === 'cursor-at-upper') value.nextAfterSeq = value.upperSeq;
      return Response.json(value);
    },
    { preconnect() {} },
  ) as typeof fetch;
  const spy = spyOn(globalThis, 'fetch').mockImplementation(transport);
  restore = () => spy.mockRestore();
  const client = createClient({
    endpoint: 'http://localhost',
    token: 'private',
    expected: { profile, apiMajor: 1, requiredCapabilities: ['sessions'] },
  });
  return {
    client,
    queries,
    get scans() {
      return scans;
    },
  };
}
for (const mode of ['source-background', 'source-foreground'])
  test(`background directory retains exact Tool origin: ${mode}`, async () => {
    const f = fixture(mode);
    await f.client.connect();
    const rows = await f.client.listAllBackgroundExecutions({ includeSourceTool: true });
    expect(f.queries.every((query) => query.includes('includeSourceTool=true'))).toBe(true);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.sourceTool).toEqual({
      id: 'source-tool',
      definitionId: mode === 'source-foreground' ? 'shell.execute' : 'shell.launch',
      definitionVersion: '1',
    });
  });

test('an opted-in legacy directory without Tool metadata stays readable', async () => {
  const f = fixture('valid');
  await f.client.connect();
  const rows = await f.client.listAllBackgroundExecutions({ includeSourceTool: true });
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.sourceTool === undefined)).toBe(true);
});

test('background scan advances across a filtered tail and an entirely hidden page', async () => {
  const f = fixture('filtered');
  await f.client.connect();
  const rows = await f.client.listAllBackgroundExecutions();
  expect(rows.map((row) => row.execution.id)).toEqual(['one-1', 'two']);
  expect(f.queries).toHaveLength(3);
  expect(f.queries[1]).toContain('afterSeq=9007199254740992');
  expect(f.queries[2]).toContain('afterSeq=9007199254740993');
  expect(f.queries[2]).toContain('snapshotCursor=1');
});

test('whole background scan retries from zero at a changed snapshot and retains original Store provenance', async () => {
  const f = fixture('retry');
  await f.client.connect();
  const result = await f.client.listAllBackgroundExecutions();
  expect(result.map((i) => i.execution.id)).toEqual(['one-2', 'two']);
  expect(f.scans).toBe(2);
  expect(f.queries[1]).toContain('snapshotCursor=1');
  expect(f.queries[3]).toContain('snapshotCursor=2');
  expect(f.queries[3]).toContain('upperSeq=9007199254740994');
  expect(result[0]!.execution.originStoreId).toBe('store');
});
for (const mode of [
  'duplicate',
  'scope',
  'store',
  'child',
  'order',
  'body',
  'source-mismatch',
  'source-body',
  'cursor-before-visible',
  'cursor-at-upper',
])
  test(`background scan rejects ${mode} without exposing a prefix`, async () => {
    const f = fixture(mode);
    await f.client.connect();
    await expect(f.client.listAllBackgroundExecutions({ workspaceId: 'w' })).rejects.toBeDefined();
  });
test('background query rejects authority injection before GET and already aborted collector performs no page read', async () => {
  const f = fixture('valid');
  await f.client.connect();
  await expect(
    f.client.listBackgroundExecutions({ storeId: 'store', subjectId: 'other' } as never),
  ).rejects.toMatchObject({ code: 'invalid_request' });
  expect(f.queries).toHaveLength(0);
  const abort = new AbortController();
  abort.abort();
  await expect(
    f.client.listAllBackgroundExecutions({ signal: abort.signal }),
  ).rejects.toBeDefined();
  expect(f.queries).toHaveLength(0);
});

test('background scan accepts restored Job provenance under the current snapshot Store', async () => {
  const f = fixture('origin');
  await f.client.connect();
  const result = await f.client.listAllBackgroundExecutions();
  expect(result).toHaveLength(2);
  expect(result.every((i) => i.execution.originStoreId === 'other')).toBe(true);
});

test('a continuously changing background directory fails after exactly three complete attempts', async () => {
  const f = fixture('always-retry');
  await f.client.connect();
  await expect(f.client.listAllBackgroundExecutions()).rejects.toMatchObject({
    code: 'directory_changed',
  });
  expect(f.scans).toBe(3);
  expect(f.queries).toHaveLength(6);
});

test('the third background attempt can succeed without mixing abandoned prefixes', async () => {
  const f = fixture('third');
  await f.client.connect();
  const result = await f.client.listAllBackgroundExecutions();
  expect(f.scans).toBe(3);
  expect(result.map((entry) => entry.execution.id)).toEqual(['one-3', 'two']);
});

test('cancellation during background retry backoff performs no successor scan', async () => {
  const abort = new AbortController();
  const reason = Error('retired_background_view');
  const f = fixture('always-retry', () => {
    setTimeout(() => abort.abort(reason), 0);
  });
  await f.client.connect();
  await expect(f.client.listAllBackgroundExecutions({ signal: abort.signal })).rejects.toBe(reason);
  expect(f.scans).toBe(1);
  expect(f.queries).toHaveLength(2);
});
