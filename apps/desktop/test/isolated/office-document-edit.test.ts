import { expect, test } from 'bun:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { editDocument } from '../../electron/office-document-edit';

const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const word = async (body: string, extra?: string) => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${wordNs}"><w:body>${body}</w:body></w:document>`,
  );
  zip.file('word/media/image1.png', Buffer.from([1, 2, 3]));
  if (extra) zip.file(extra, '');
  return zip.generateAsync({ type: 'nodebuffer' });
};

test('Word edits preserve the original XML around styled fragments, table coordinates and other parts', async () => {
  const source = await word(
    '<w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>😀 &amp; you</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>old</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  );
  const edited = await editDocument(source, 'word', [
    { path: '/body/p[1]', before: 'Hello 😀 & you', value: 'Hello 新<&> & you' },
    { path: '/body/tbl[1]/tr[1]/tc[1]/p[1]', before: 'old', value: 'new' },
  ]);
  const zip = await JSZip.loadAsync(edited);
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain('<w:t>Hello </w:t>');
  expect(xml).toContain(
    '<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">新&lt;&amp;&gt; &amp; you</w:t>',
  );
  expect(xml).toContain('<w:t xml:space="preserve">new</w:t>');
  expect(await zip.file('word/media/image1.png')!.async('nodebuffer')).toEqual(
    Buffer.from([1, 2, 3]),
  );
});

test('Word blocks ambiguous, conflicting and signed edit attempts', async () => {
  const before = '<w:p><w:r><w:t>old</w:t></w:r></w:p>';
  const source = await word(before);
  const edit = { path: '/body/p[1]', before: 'old', value: 'new' };
  for (const payload of [
    [edit, edit],
    [{ ...edit, before: 'other' }],
    [{ ...edit, path: '../p[1]' }],
    [{ ...edit, value: '\r\n' }],
  ])
    await expect(editDocument(source, 'word', payload)).rejects.toThrow();
  await expect(
    editDocument(await word(before, '_xmlsignatures/sig1.xml'), 'word', [edit]),
  ).rejects.toThrow();
  await expect(
    editDocument(await word(before.replace('</w:r>', '<w:fldChar/></w:r>')), 'word', [edit]),
  ).rejects.toThrow();
});

test('Excel saves numbers, booleans, edited shared strings and empty cells while retaining styles and formulas', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('预算');
  sheet.getCell('A1').value = '共同文本';
  sheet.getCell('B1').value = '共同文本';
  sheet.getCell('C1').value = true;
  sheet.getCell('D1').value = 7;
  sheet.getCell('D1').numFmt = '#,##0';
  sheet.getCell('E1').value = { formula: 'D1+1', result: 8 };
  workbook.addWorksheet('其他').getCell('A1').value = { formula: '预算!D1', result: 7 };
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const result = await editDocument(bytes, 'excel', [
    { path: '/预算/A1', before: '共同文本', value: '海报<&>' },
    { path: '/预算/C1', before: 'TRUE', value: 'FALSE' },
    { path: '/预算/D1', before: '7', value: '9.5' },
    { path: '/预算/F1', before: '', value: '001' },
    { path: '/预算/C3', before: '', value: '900' },
  ]);
  const check = new ExcelJS.Workbook();
  await check.xlsx.load(result as unknown as ExcelJS.Buffer);
  const saved = check.getWorksheet('预算')!;
  expect(saved.getCell('A1').value).toBe('海报<&>');
  expect(saved.getCell('B1').value).toBe('共同文本');
  expect(saved.getCell('C1').value).toBe(false);
  expect(saved.getCell('D1').value).toBe(9.5);
  expect(saved.getCell('D1').numFmt).toBe('#,##0');
  expect(saved.getCell('F1').value).toBe('001');
  expect(saved.getCell('C3').value).toBe(900);
  expect(saved.getCell('E1').formula).toBe('D1+1');
  expect(saved.getCell('E1').result).toBeUndefined();
  expect(check.getWorksheet('其他')!.getCell('A1').result).toBeUndefined();
  const zip = await JSZip.loadAsync(result);
  expect(await zip.file('xl/workbook.xml')!.async('string')).toContain('fullCalcOnLoad="1"');
  expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('ref="A1:F3"');
  await expect(
    editDocument(bytes, 'excel', [{ path: '/预算/E1', before: '8', value: '0' }]),
  ).rejects.toThrow();
});
