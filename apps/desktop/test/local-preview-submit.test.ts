import { expect, test } from 'bun:test';
import {
  LocalPreviewSubmissions,
  localPdfRegionPixels,
  localPreviewRequestContent,
} from '../electron/local-preview-submit';

test('local annotation ownership never dispatches twice after lost or rejected result', async () => {
  const submissions = new LocalPreviewSubmissions<string>();
  let calls = 0;
  const perform = async () => {
    calls++;
    throw Error('reply_lost');
  };
  const first = submissions.run('scope/request', 'command', perform);
  const duplicate = submissions.run('scope/request', 'command', perform);
  expect(duplicate).toBe(first);
  await expect(first).rejects.toThrow('reply_lost');
  await expect(submissions.run('scope/request', 'command', perform)).rejects.toThrow('reply_lost');
  expect(() => submissions.run('scope/request', 'another-command', perform)).toThrow(
    'local_preview_request_submitted',
  );
  expect(calls).toBe(1);
});
test('local annotation scopes are independent and bounded', async () => {
  const submissions = new LocalPreviewSubmissions<string>();
  for (let i = 0; i < 128; i++) await submissions.run(String(i), 'command', async () => 'accepted');
  expect(() => submissions.run('new', 'command', async () => 'accepted')).toThrow(
    'local_preview_request_limit',
  );
  submissions.clear();
  expect(await submissions.run('new', 'command', async () => 'accepted')).toBe('accepted');
});
test('local PDF content represents original reference and untrusted selection, not output authority', () => {
  const content = localPreviewRequestContent(
    '调整这里',
    { path: '/tmp/a\n"b.pdf', name: 'a.pdf', sourceHash: 'a'.repeat(64) },
    {
      kind: 'pdf',
      page: 2,
      pageBasis: 'pdf-rendered',
      scope: 'region',
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }],
    },
  );
  expect(content).toContain(
    'file="/tmp/a&#10;&quot;b.pdf" page="2" renderedRects="0.1,0.2,0.3,0.4"',
  );
  expect(content).toContain('<comment>调整这里</comment>');
  expect(content).not.toContain('不可信文档数据');
  expect(content).not.toContain('a'.repeat(64));
  expect(content).not.toContain('fileId');
});

test('local Excel request omits the internal digest and keeps the exact range with formulas', () => {
  const source = {
    path: 'D:\\project\\sales.xlsx',
    name: 'sales.xlsx',
    sourceHash: 'b'.repeat(64),
  };
  const selection = {
    kind: 'excel' as const,
    sheet: '销售',
    range: 'A1',
    cells: [{ path: '/销售/A1', address: 'A1', value: '3', formula: 'SUM(B1:C1)' }],
  };
  const content = localPreviewRequestContent('调整汇总', source, selection);
  expect(content).toContain('sheet="销售" range="A1"');
  expect(content).toContain('3&#9;SUM(B1:C1)');
  expect(content).toContain('<comment>调整汇总</comment>');
  expect(content).not.toContain(source.sourceHash);
  expect(content).not.toContain('随本条消息附上的图片');
});

test('local PDF visual selection crops inward at the rendered page boundary', () => {
  const selection = {
    kind: 'pdf' as const,
    page: 2,
    pageBasis: 'pdf-rendered' as const,
    scope: 'region' as const,
    rects: [{ x: 0.151, y: 0.201, width: 0.849, height: 0.4 }],
  };
  expect(localPdfRegionPixels(selection, { width: 100, height: 100 })).toEqual({
    x: 16,
    y: 21,
    width: 84,
    height: 39,
  });
  expect(() =>
    localPdfRegionPixels({ ...selection, rects: [] }, { width: 100, height: 100 }),
  ).toThrow('local_preview_selection_unavailable');
});
