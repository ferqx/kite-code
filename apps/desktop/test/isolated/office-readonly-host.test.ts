import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { build } from 'vite';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { buildOfficePreviews } from '../../scripts/build-office-previews';

async function wordWithFootnote(multiplePages: boolean) {
  const zip = new JSZip();
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  zip.file(
    '_rels/.rels',
    `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${rel}/footnotes" Target="footnotes.xml"/>${multiplePages ? `<Relationship Id="rId2" Type="${rel}/numbering" Target="numbering.xml"/>` : ''}</Relationships>`,
  );
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      <Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>
      ${multiplePages ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' : ''}
    </Types>`,
  );
  const sheet = '<w:pgSz w:w="12240" w:h="15840"/>';
  let extra = '';
  if (multiplePages) {
    zip.file(
      'word/numbering.xml',
      `<w:numbering xmlns:w="${w}">
        <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/>
          <w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>
        </w:lvl></w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      </w:numbering>`,
    );
    const num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
    extra = `<w:p><w:pPr><w:pageBreakBefore/>${num}<w:sectPr>${sheet}</w:sectPr></w:pPr>
        <w:bookmarkStart w:id="45" w:name="_Toc45"/>
        <w:r><w:lastRenderedPageBreak/><w:t>Second</w:t><w:br w:type="page"/><w:t>Third</w:t><w:br w:type="page"/></w:r>
        <w:r><w:lastRenderedPageBreak/><w:t>Fourth</w:t></w:r><w:bookmarkEnd w:id="45"/></w:p>
      <w:p><w:pPr>${num}</w:pPr><w:r><w:t>Fifth</w:t></w:r></w:p>`;
    // A saved boundary earlier in the file must not prevent the remaining text from flowing.
    for (let n = 1; n <= 60; n++)
      extra += `<w:p><w:pPr>${n === 1 ? '<w:pageBreakBefore/>' : ''}
        <w:spacing w:before="240" w:after="240" w:line="360" w:lineRule="exact"/>
      </w:pPr><w:r><w:t>Line ${n}</w:t></w:r></w:p>`;
  }
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${w}"><w:body>
      <w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>AB</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:t>CD</w:t></w:r></w:p>
      <w:p><w:r><w:t>Read only preview</w:t></w:r></w:p>
      ${extra}<w:sectPr>${sheet}${multiplePages ? '<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>' : ''}</w:sectPr></w:body></w:document>`,
  );
  zip.file(
    'word/footnotes.xml',
    `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:r><w:t>Footnote content</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Real Chromium, with an isolated profile and simulated external application handoff. */
const windowsCases = [
  ['readonly host stays outside the real preview and preserves narrow selection binding', 'host'],
  [
    'file preview Open menu preserves the native view and recovers after an open failure',
    'actions',
  ],
  ['Excel reply and upload previews submit their exact selection', 'sources'],
] as const;
const cases: readonly (readonly [string, 'host' | 'actions' | 'sources' | 'associations'])[] =
  process.platform === 'darwin'
    ? [
        ['Word and Excel stay read-only and switch associated apps by file type', 'associations'],
        ['Excel reply and upload previews submit their exact selection', 'sources'],
      ]
    : windowsCases;
test.skipIf(process.platform !== 'win32' && process.platform !== 'darwin').each(cases)(
  '%s',
  async (_name, mode) => {
    const previewActions = mode === 'actions' || mode === 'associations';
    const selectionSources = mode === 'sources';
    const root = temporaryDirectory('kite-office-readonly-host-');
    let passed = false;
    try {
      for (const name of [
        'profile',
        'crash',
        'downloads',
        'home',
        'appdata',
        'localappdata',
        'temp',
      ])
        mkdirSync(join(root, name));
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('S');
      for (let index = 1; index <= 12; index++)
        workbook.addWorksheet(`Supplemental sheet ${index}`);
      for (let row = 1; row <= 48; row++)
        for (let col = 1; col <= 8; col++) {
          const cell = sheet.getCell(row, col);
          cell.value = cell.address;
        }
      sheet.getCell('A2').value = { formula: 'SUM(B2:C3)' };
      sheet.getCell('D4').value = { formula: 'SUM(B2:C3)', result: 0 };
      sheet.getCell('B2').fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFFFAA' },
      };
      // Opening any sheet must also resolve package-absolute table parts on other sheets.
      workbook.worksheets[1]!.addTable({
        name: 'IndexTable',
        ref: 'A1',
        columns: [{ name: '来源' }],
        rows: [['M-01']],
      });
      const book = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
      const rels = 'xl/worksheets/_rels/sheet2.xml.rels';
      const xml = await book.file(rels)!.async('string');
      expect(xml).toContain('../tables/table1.xml');
      book.file(rels, xml.replace('../tables/table1.xml', '/xl/tables/table1.xml'));
      writeFileSync(join(root, 'fixture.xlsx'), await book.generateAsync({ type: 'nodebuffer' }));
      writeFileSync(join(root, 'fixture.docx'), await wordWithFootnote(mode === 'associations'));
      await buildOfficePreviews(root);
      // Require one real Chromium frame before the renderer can report readiness.
      for (const format of ['docx', 'xlsx'])
        appendFileSync(
          join(root, `${format}-preview.js`),
          '\n;globalThis.kiteOfficePreviewReady = globalThis.kiteOfficePreviewReady.then(' +
            '(ready) => new Promise(resolve => requestAnimationFrame(() => resolve(ready))));\n',
        );
      const built = await Bun.build({
        entrypoints: [resolve(import.meta.dir, '../office-readonly-host.fixture.ts')],
        target: 'node',
        format: 'cjs',
        external: ['electron'],
        outdir: root,
        naming: 'fixture.cjs',
      });
      if (!built.success) throw new AggregateError(built.logs, 'readonly_host_build_failed');
      const desktop = resolve(import.meta.dir, '../..');
      const preload = await Bun.build({
        entrypoints: [resolve(desktop, 'test/office-readonly-host-preload.fixture.ts')],
        target: 'node',
        format: 'cjs',
        external: ['electron'],
        outdir: root,
        naming: 'preload.cjs',
      });
      if (!preload.success) throw new AggregateError(preload.logs, 'readonly_host_build_failed');
      if (previewActions) {
        const menuPreload = await Bun.build({
          entrypoints: [resolve(desktop, 'electron/preview-menu-preload.ts')],
          target: 'node',
          format: 'cjs',
          external: ['electron'],
          outdir: root,
          naming: 'preview-menu-preload.cjs',
        });
        if (!menuPreload.success)
          throw new AggregateError(menuPreload.logs, 'preview_menu_build_failed');
      }
      await build({
        root: desktop,
        configFile: false,
        envFile: false,
        logLevel: 'error',
        base: './',
        plugins: [react(), tailwindcss()],
        esbuild: { jsxDev: false },
        define: { 'process.env.NODE_ENV': '"production"' },
        build: {
          target: 'es2022',
          // The isolated Office host does not load the Markdown diagram renderer.
          rollupOptions: { external: ['mermaid'] },
          outDir: root,
          emptyOutDir: false,
          lib: {
            entry: previewActions
              ? {
                  renderer: resolve(desktop, 'test/office-readonly-host-renderer.fixture.tsx'),
                  'preview-menu': resolve(desktop, 'src/native-preview-menu-main.tsx'),
                }
              : resolve(desktop, 'test/office-readonly-host-renderer.fixture.tsx'),
            formats: ['es'],
            fileName: (_format, name) => (previewActions ? `${name}.js` : 'renderer.js'),
            cssFileName: 'renderer',
          },
        },
      });
      await Bun.write(
        join(root, 'host.html'),
        `<!doctype html><html data-platform="windows" data-theme="light"${previewActions ? ' data-preview-actions' : ''}${selectionSources ? ' data-selection-sources' : ''}><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>body{margin:0}#root{height:100vh}</style><div id="root"></div><script type="module" src="renderer.js"></script>`,
      );
      if (previewActions)
        await Bun.write(
          join(root, 'preview-menu.html'),
          '<!doctype html><html><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="preview-menu.js"></script></html>',
        );
      const electron = createRequire(resolve(import.meta.dir, '../../package.json'))(
        'electron',
      ) as string;
      const child = spawn(
        electron,
        [
          join(root, 'fixture.cjs'),
          root,
          ...(previewActions ? ['--preview-actions'] : []),
          ...(mode === 'associations' ? ['--preview-associations'] : []),
          ...(selectionSources ? ['--selection-sources'] : []),
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            SystemRoot: process.env.SystemRoot,
            WINDIR: process.env.WINDIR,
            PATH: '',
            TEMP: join(root, 'temp'),
            TMP: join(root, 'temp'),
            HOME: join(root, 'home'),
            USERPROFILE: join(root, 'home'),
            APPDATA: join(root, 'appdata'),
            LOCALAPPDATA: join(root, 'localappdata'),
          },
        },
      );
      let failure: unknown,
        closed = false,
        unknown = false;
      let stop!: (error: unknown) => void;
      const completion = new Promise<number | null>((resolve, reject) => {
        let grace: ReturnType<typeof setTimeout> | undefined;
        const timeout = setTimeout(() => stop(Error('readonly_host_timeout')), 45000);
        const finish = () => {
          clearTimeout(timeout);
          if (grace) clearTimeout(grace);
        };
        stop = (error) => {
          failure ??= error;
          if (closed || grace) return;
          grace = setTimeout(() => {
            unknown = true;
            finish();
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            reject(Error(`readonly_host_close_unconfirmed:${root}`));
          }, 5000);
          try {
            child.kill('SIGKILL');
          } catch {
            /* Only actual close proves completion. */
          }
        };
        child.on('error', stop);
        child.once('close', (code) => {
          closed = true;
          finish();
          resolve(code);
        });
      });
      const collect = async (stream: AsyncIterable<Uint8Array>) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        try {
          for await (const chunk of stream) {
            bytes += chunk.length;
            if (bytes > 2 * 1024 * 1024) stop(Error('readonly_host_diagnostic_limit'));
            else chunks.push(Buffer.from(chunk));
          }
        } catch (error) {
          stop(error);
        }
        return Buffer.concat(chunks).toString('utf8');
      };
      const output = Promise.all([collect(child.stdout), collect(child.stderr)]);
      void output.catch(() => {});
      const code = await completion;
      const [stdout, stderr] = await output;
      if (unknown || !closed) throw Error(`readonly_host_close_unconfirmed:${root}`);
      if (failure) throw failure;
      expect(code, `${stdout}\n${stderr}\nRetained fixture: ${root}`).toBe(0);
      const receipt = JSON.parse(readFileSync(join(root, 'receipt.json'), 'utf8'));
      expect(receipt.passed).toBe(true);
      expect(receipt.viewsDestroyed).toBe(true);
      expect(receipt.normalSandbox).toBe(true);
      expect(receipt.previewWasVisible).toBe(true);
      if (selectionSources) {
        expect(receipt.checks).toEqual([
          'reply-path-excel-selection-cancel-submit-and-revocation',
          'uploaded-excel-selection-preserves-the-exact-attachment',
        ]);
        passed = true;
        return;
      }
      if (mode === 'associations') {
        expect(receipt.checks).toEqual([
          'file-open-pill-and-native-application-icons',
          'file-open-menu-overlay-cancel-and-focus',
          'word-excel-read-only-double-click-and-f2',
          'word-page-order-and-navigation',
          'file-open-applications-are-bound-to-the-current-file-type',
        ]);
        passed = true;
        return;
      }
      if (previewActions) {
        expect(receipt.checks).toEqual([
          'file-open-pill-and-native-application-icons',
          'file-open-menu-overlay-cancel-and-focus',
          'excel-corner-selection-request-button',
          'file-open-action-from-binary-and-failure-recovery',
          'shared-select-panel-scroll-and-keyboard',
        ]);
        passed = true;
        return;
      }
      expect(receipt.checks).toHaveLength(21);
      expect(receipt.checks).toContain('excel-scoped-zoom-input-and-ordinary-scroll');
      expect(receipt.checks).toContain('excel-narrow-fit-grid-stays-readable-and-stable');
      expect(receipt.checks).toContain('pdf-scoped-zoom-input-and-ordinary-scroll');
      expect(receipt.checks).toContain('pdf-chromium-touchpad-pinch');
      expect(receipt.checks).toContain('word-scoped-zoom-input-and-ordinary-scroll');
      expect(receipt.checks).toContain('excel-scrollbar-theme');
      expect(receipt.checks).toContain('word-scrollbar-theme');
      expect(receipt.checks).toContain('pdf-scrollbar-theme');
      expect(receipt.checks).toContain('range-pdf-second-page');
      expect(receipt.checks).toContain('zoom-menu-over-iframe-without-moving-preview');
      expect(receipt.checks).toContain('pdf-wide-rail-and-compact-breakpoint');
      expect(receipt.checks).toContain('pdf-rail-fits-and-scrolls-vertically');
      expect(receipt.checks).toContain('pdf-iframe-page-resource-and-exact-request');
      expect(receipt.checks).toContain('interrupted-iframe-releases-input-and-retries');
      passed = true;
    } finally {
      // Only an owned, canonical tree after actual child close and successful view teardown.
      // Any startup/error/timeout/unknown retains the fixture, never recursively removes it.
      if (passed) removeTemporaryDirectory(root);
      else console.error('office_readonly_host_retained', root);
    }
  },
  90000,
);
