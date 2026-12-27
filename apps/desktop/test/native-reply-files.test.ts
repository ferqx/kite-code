import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { OutputFilesPage } from '@kite-ai/client';
import { replyFiles } from '../src/native-reply-files';

const scope = { storeId: 'store', sessionId: 'session', runId: 'run' };
function delivered(
  fileId: string,
  path: string,
  root = '/project',
): OutputFilesPage['items'][number] {
  return {
    storeId: scope.storeId,
    sessionId: scope.sessionId,
    ownerRunId: scope.runId,
    fileId,
    name: path.split('/').at(-1)!,
    locator: { kind: 'delivery', key: fileId },
    mediaType: 'application/octet-stream',
    size: '42',
    publishedAt: '',
    replyKeys: [path, `${root}/${path}`].map((target) =>
      createHash('sha256')
        .update(JSON.stringify([scope.storeId, scope.sessionId, target]))
        .digest('hex'),
    ),
  };
}
const first = delivered('unmentioned', 'report.xlsx');
const second = delivered('workbook', 'reports/report.xlsx');
const third = delivered('deck', '通勤 #1 (终稿).pptx');
const items = [first, second, third];
const link = '[试算](<reports/report.xlsx>)';

test('verified exact relative, absolute and encoded links order only the existing snapshots', async () => {
  const source = `[演示](</project/通勤 %231 (终稿).pptx>)、${link}，重复 [同一份](./reports/report.xlsx)`;
  const ordered = await replyFiles(scope, source, { items });
  expect(ordered).toEqual([third, second, first]);
  expect(ordered[0]).toBe(third);
  expect(items.map((i) => i.fileId)).toEqual(['unmentioned', 'workbook', 'deck']);
  const windows = delivered('windows', '目录/report.xlsx', 'C:/office');
  expect(
    await replyFiles(scope, '[下载](<C:\\office\\目录\\report.xlsx>)', { items: [first, windows] }),
  ).toEqual([windows, first]);
});

test('no file creation, fallback to a basename, interpretation of quoted samples, or path traversal', async () => {
  const untrusted = [
    'reports/report.xlsx',
    '![预览](reports/report.xlsx)',
    '~~' + link + '~~',
    '> ' + link,
    '`' + link + '`',
    '~~~md\n' + link + '\n~~~',
    '<pre>\n' + link + '\n</pre>',
    '[引用][1]\n\n[1]: reports/report.xlsx',
    ...[
      'https://example.org/reports/report.xlsx',
      'file:///project/reports/report.xlsx',
      '//project/reports/report.xlsx',
      'other/report.xlsx',
      'reports/../reports/report.xlsx',
      '%2e%2e/reports/report.xlsx',
      'reports/report.xlsx?raw=1',
      'reports/report.xlsx#L1',
      'reports/report.xlsx:1',
      'reports/%2572eport.xlsx',
      'reports/%xx.xlsx',
      'reports/%00report.xlsx',
    ].map((path) => `[标记](<${path}> "attachment")`),
  ];
  for (const text of untrusted) expect(await replyFiles(scope, text, { items }), text).toBe(items);
  expect(await replyFiles(scope, link, { items: [] })).toEqual([]);
  expect(
    await replyFiles(scope, link, { items: [first, { ...second, replyKeys: undefined }] }),
  ).toEqual([first, { ...second, replyKeys: undefined }]);
});

test('partial pages, ambiguous versions and other origins cannot take over the current turn', async () => {
  const other = delivered('another', 'reports/report.xlsx');
  const ambiguous = [...items, other];
  expect(await replyFiles(scope, link, { items: ambiguous })).toBe(ambiguous);
  expect(await replyFiles(scope, link, { items, nextCursor: 'more' })).toBe(items);
  for (const key of ['storeId', 'sessionId', 'runId']) {
    expect(await replyFiles({ ...scope, [key]: 'other' }, link, { items })).toBe(items);
  }
  const fork = [first, { ...second, locator: { kind: 'legacy-inherited' as const, key: 'k' } }];
  expect(await replyFiles(scope, link, { items: fork })).toBe(fork);
  expect(await replyFiles(scope, link + 'x'.repeat(65536), { items })).toBe(items);
  const many = Array.from({ length: 100 }, (_, i) => `[link](file-${i})`).join(' ');
  expect(await replyFiles(scope, link + ' ' + many, { items })).toBe(items);
});
