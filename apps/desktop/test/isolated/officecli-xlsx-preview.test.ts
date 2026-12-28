import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { assertOfficeArchive } from '../../electron/office-preview-source';
import { xlsxPreviewRuntime } from '../../scripts/build-office-previews';

// The Desktop viewer evaluates this published UMD, not ExcelJS's Node entry.
const browser = createRequire(import.meta.url)(xlsxPreviewRuntime) as typeof ExcelJS;
const fixture = (name: string) =>
  readFile(join(import.meta.dir, '../fixtures/officecli', `${name}.xlsx`));
const buffer = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;

test.each([
  '',
  'meta:',
])('OfficeCLI core properties accept the package namespace with prefix %s', async (prefix) => {
  const zip = await JSZip.loadAsync(await fixture('created'));
  const declaration = prefix ? 'xmlns:meta' : 'xmlns';
  const ns = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
  const xml = `<${prefix}coreProperties ${declaration}="${ns}" xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:creator>OfficeCLI</dc:creator><${prefix}lastModifiedBy>Editor</${prefix}lastModifiedBy>
    <dc:title>报价单</dc:title></${prefix}coreProperties>`;
  zip.file('docProps/core.xml', xml);
  const book = new browser.Workbook();
  await book.xlsx.load(await zip.generateAsync({ type: 'arraybuffer' }));
  expect(book.lastModifiedBy).toBe('Editor');
  expect(book.creator).toBe('OfficeCLI');
  expect(book.title).toBe('报价单');
  expect(book.worksheets[0]!.getCell('B4').result).toBe(87000);
  zip.file(
    'docProps/core.xml',
    xml.replace(
      `<${prefix}lastModifiedBy>`,
      `<${prefix}lastModifiedBy ${declaration}="urn:foreign">`,
    ),
  );
  await expect(
    new browser.Workbook().xlsx.load(await zip.generateAsync({ type: 'arraybuffer' })),
  ).rejects.toThrow();
});

test.each([
  'created',
  'edited',
])('OfficeCLI 1.0.161 %s output opens in the browser reader', async (name) => {
  // Exact OfficeCLI 1.0.161 outputs of the bundled XLSX skill's Quick Start:
  // create + batch; same batch on an existing ExcelJS Sheet1 workbook.
  const bytes = buffer(await fixture(name));
  await assertOfficeArchive(bytes);
  const workbook = new browser.Workbook();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.getWorksheet('Sheet1')!;
  expect(sheet.getCell('A1').value).toBe('月份');
  expect(sheet.getCell('B4').value).toEqual({ formula: 'SUM(B2:B3)', result: 87000 });
});

test('ordinary two-sheet workbook keeps values, formula caches and styles', async () => {
  const control = new browser.Workbook();
  const inputs = control.addWorksheet('Inputs');
  inputs.getCell('A1').value = 42;
  inputs.getCell('A1').numFmt = '#,##0.00';
  const summary = control.addWorksheet('Summary');
  summary.getCell('B2').value = { formula: 'Inputs!A1*2', result: 84 };
  summary.getCell('B2').font = { bold: true, color: { argb: 'FF336699' } };
  summary.mergeCells('A4:B4');
  summary.getCell('A4').value = 'merged';
  const plain = new browser.Workbook();
  await plain.xlsx.load(await control.xlsx.writeBuffer());
  expect(plain.worksheets.map((sheet) => sheet.name)).toEqual(['Inputs', 'Summary']);
  const input = plain.getWorksheet('Inputs')!.getCell('A1');
  expect(input.value).toBe(42);
  expect(input.numFmt).toBe('#,##0.00');
  const result = plain.getWorksheet('Summary')!.getCell('B2');
  expect(result.value).toEqual({ formula: 'Inputs!A1*2', result: 84 });
  expect(result.font).toMatchObject({ bold: true, color: { argb: 'FF336699' } });
  expect(plain.getWorksheet('Summary')!.getCell('B4').master.address).toBe('A4');
});

test('a rebound namespace stays foreign and the original prefix resumes in later rows', async () => {
  const zip = await JSZip.loadAsync(await fixture('created'));
  const path = 'xl/worksheets/sheet1.xml';
  const xml = (await zip.file(path)!.async('string'))
    .replaceAll('xmlns:x=', 'xmlns:sheet=')
    .replace(/<(\/?)(?:x:)/gu, '<$1sheet:')
    // Mark the extension namespace as ignorable, as Office producers do.
    .replace(
      '<sheet:worksheet ',
      '<sheet:worksheet xmlns:ext="urn:kite:test" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="ext" ',
    )
    .replace(
      '<sheet:sheetData>',
      '<ext:extra xmlns:sheet="urn:kite:test"><sheet:mergeCells count="1"><sheet:mergeCell ref="A1:B2"/></sheet:mergeCells></ext:extra><sheet:sheetData>',
    );
  expect(xml).toContain('<sheet:mergeCell ref="A1:B2"/>');
  zip.file(path, xml);
  const workbook = new browser.Workbook();
  await workbook.xlsx.load(await zip.generateAsync({ type: 'arraybuffer' }));
  const sheet = workbook.getWorksheet('Sheet1')!;
  expect(sheet.getCell('A1').value).toBe('月份');
  expect(sheet.getCell('B2').isMerged).toBe(false);
  expect(sheet.getCell('B2').value).toBe(42000);
  expect(sheet.rowCount).toBe(4);
  expect(sheet.getCell('B4').result).toBe(87000);
});

test.each([
  '../tables/table1.xml',
  '/xl/tables/table1.xml',
])('worksheet table relationship %s resolves to the archived table', async (target) => {
  const source = new browser.Workbook();
  const sheet = source.addWorksheet('问题索引');
  sheet.addTable({
    name: 'IssueIndex',
    ref: 'A4',
    columns: [{ name: '段落号' }, { name: '说明' }],
    rows: [
      ['M-01', '第一行\n第二行'],
      ['E-01', '引用，🎯'],
    ],
  });
  const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
  const path = 'xl/worksheets/_rels/sheet1.xml.rels';
  const relationships = await zip.file(path)!.async('string');
  expect(relationships).toContain('../tables/table1.xml');
  zip.file(path, relationships.replace('../tables/table1.xml', target));
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  await assertOfficeArchive(bytes);
  const loaded = new browser.Workbook();
  await loaded.xlsx.load(bytes);
  const table = loaded.worksheets[0]!;
  expect(table.getTable('IssueIndex').name).toBe('IssueIndex');
  expect(table.getCell('A5').text).toBe('M-01');
  expect(table.getCell('B5').text).toBe('第一行\n第二行');
  expect(table.getCell('B6').text).toBe('引用，🎯');
  zip.file(
    path,
    relationships.replace('../tables/table1.xml"', target + '" TargetMode="External"'),
  );
  const external = new browser.Workbook();
  await expect(
    external.xlsx.load(await zip.generateAsync({ type: 'arraybuffer' })),
  ).rejects.toThrow('invalid table relationship');
});
