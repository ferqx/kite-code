import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { buildMacosMenuIcons } from '../../scripts/build-macos-menu-icons';
import { buildOfficePreviews } from '../../scripts/build-office-previews';
import { buildMacContextMenuDriver } from '../macos-context-menu.fixture';

async function prepareMenuDocuments(root: string) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('First').getCell('A1').value = 'First';
  workbook.addWorksheet('Second').getCell('A1').value = 'Second';
  await workbook.xlsx.writeFile(join(root, 'menu.xlsx'));
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Actual page text</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>',
  );
  await Bun.write(join(root, 'menu.docx'), await zip.generateAsync({ type: 'nodebuffer' }));
}

/** Real Chromium, with an isolated profile and no document conversion. */
test.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')(
  'hostile Office preview cannot submit, escape resources or survive target replacement',
  async () => {
    const root = temporaryDirectory('kite-office-preview-security-');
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
      await buildOfficePreviews(root);
      expect(
        readFileSync(join(root, 'pptx-preview.js'), 'utf8').includes('kite:refresh-pptx'),
      ).toBe(false);
      await buildOfficePreviews(join(root, 'development'), true);
      if (process.platform === 'darwin') {
        buildMacContextMenuDriver(root);
        await prepareMenuDocuments(root);
      }
      const built = await Bun.build({
        entrypoints: [resolve(import.meta.dir, '../office-preview-security.fixture.ts')],
        target: 'node',
        format: 'cjs',
        external: ['electron'],
        define: await buildMacosMenuIcons(),
        outdir: root,
        naming: 'fixture.cjs',
      });
      if (!built.success) throw new AggregateError(built.logs, 'preview_security_build_failed');
      const electron = createRequire(resolve(import.meta.dir, '../../package.json'))(
        'electron',
      ) as string;
      const child = spawn(electron, [join(root, 'fixture.cjs'), root], {
        windowsHide: true,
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
      });
      let failure: unknown,
        closed = false,
        unknown = false;
      let stop!: (error: unknown) => void;
      const completion = new Promise<number | null>((resolve, reject) => {
        let grace: ReturnType<typeof setTimeout> | undefined;
        const timeout = setTimeout(() => stop(Error('preview_security_timeout')), 45000);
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
            reject(Error(`preview_security_close_unconfirmed:${root}`));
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
            if (bytes > 2 * 1024 * 1024) stop(Error('preview_security_diagnostic_limit'));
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
      if (unknown || !closed) throw Error(`preview_security_close_unconfirmed:${root}`);
      if (failure) throw failure;
      expect(code, `${stdout}\n${stderr}\nRetained fixture: ${root}`).toBe(0);
      const receipt = JSON.parse(readFileSync(join(root, 'receipt.json'), 'utf8'));
      expect(receipt.passed).toBe(true);
      expect(receipt.viewsDestroyed).toBe(true);
      expect(receipt.normalSandbox).toBe(true);
      expect(receipt.resumedFromHidden).toBe(true);
      expect(receipt.checks).toHaveLength(process.platform === 'darwin' ? 11 : 10);
      expect(receipt.checks).toContain('pptx-edit-copy');
      if (process.platform === 'darwin')
        expect(receipt.checks).toContain('macos-office-inline-context-menus');
      expect(receipt.checks).toContain('pointer-entry-crosses-opaque-frame-once');
      expect(receipt.checks).toContain('pptx-scrollbar-theme');
      expect(receipt.checks).toContain('pptx-scoped-wheel-zoom');
      expect(receipt.checks).toContain('late-file-admission-cannot-replace-a-reopened-preview');
      passed = true;
    } finally {
      // Only an owned, canonical tree after actual child close and successful view teardown.
      // Any startup/error/timeout/unknown retains the fixture, never recursively removes it.
      if (passed) removeTemporaryDirectory(root);
      else console.error('office_preview_security_retained', root);
    }
  },
  65000,
);
