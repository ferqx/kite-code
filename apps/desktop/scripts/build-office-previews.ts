import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { officeControls } from '@kite-ai/ui/desktop/office-controls';
import { renderToStaticMarkup } from 'react-dom/server';
import { officeButtonHtml } from './office-button-markup';

// The fixed UMD carries our namespace-aware SAX adapter (see patchedDependencies).
export const xlsxPreviewRuntime = 'exceljs/dist/exceljs.js';

export async function buildOfficePreviews(outdir: string, development = false) {
  const result = await Bun.build({
    entrypoints: [
      'docx-preview.ts',
      'xlsx-preview.tsx',
      'pptx-preview.ts',
      'pdf-range-preview.ts',
    ].map((entry) => resolve(import.meta.dir, '../electron', entry)),
    target: 'browser',
    format: 'iife',
    minify: true,
    outdir,
    naming: '[name].js',
    define: {
      KITE_OFFICE_BUTTON: JSON.stringify(officeButtonHtml),
      KITE_PPTX_CONTROLS: JSON.stringify(
        Object.fromEntries(
          Object.entries(officeControls()).map(([name, control]) => [
            name,
            renderToStaticMarkup(control),
          ]),
        ),
      ),
      'process.env.NODE_ENV': '"production"',
      'process.platform': JSON.stringify(process.platform),
      // The PPT library probes native module resolution for its optional PDF fallback.
      'import.meta.resolve': 'undefined',
      'import.meta.url': 'location.href',
    },
    plugins: [
      {
        name: 'office-browser-zip',
        setup(build) {
          build.onResolve({ filter: /^jszip$/ }, () => ({
            path: 'jszip',
            namespace: 'office-browser',
          }));
          build.onLoad({ filter: /.*/, namespace: 'office-browser' }, () => ({
            contents: 'export default globalThis.JSZip;',
          }));
        },
      },
    ],
  });
  if (!result.success) throw new AggregateError(result.logs, 'office_preview_build_failed');
  // Evaluate the published browser UMD wrappers unchanged in the isolated world.
  // Bundling their CommonJS fallback can introduce an unresolved require().
  const require = createRequire(import.meta.url);
  const excel = require.resolve(xlsxPreviewRuntime);
  const zip = require.resolve('jszip/dist/jszip.min.js');
  const docx = dirname(dirname(require.resolve('docx-preview')));
  const pptx = dirname(dirname(require.resolve('@aiden0z/pptx-renderer/browser')));
  await Promise.all(
    [
      ['docx', zip],
      ['pptx', zip],
      ['xlsx', excel],
    ].map(async ([format, runtime]) => {
      const entry = join(outdir, `${format}-preview.js`);
      const [library, view] = await Promise.all([
        readFile(runtime!, 'utf8'),
        readFile(entry, 'utf8'),
      ]);
      const refresh = development
        ? `
        ;window.addEventListener('message',event=>{
          if(event.source!==window.parent || event.data!=='kite:refresh-${format}' || !event.ports[0])return;
          const deck=globalThis.kiteDeck;
          if(!globalThis.kiteOfficeInputBlocked && !document.querySelector('dialog dialog[open]') &&
            (!deck || deck.canRefresh) && !window.getSelection()?.toString())
            event.ports[0].postMessage('ready');
        });`
        : '';
      await writeFile(entry, `${library}\n;\n${view}${refresh}`);
    }),
  );
  const pdf = dirname(require.resolve('pdfjs-dist/package.json'));
  for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
    await cp(join(pdf, name), join(outdir, 'pdf-resources', name), {
      recursive: true,
      filter: (path) => !path.endsWith('.js'),
    });
  }
  const notices = join(outdir, 'office-preview-licenses');
  await mkdir(join(notices, 'pptx/scripts/ooxml-geometry'), { recursive: true });
  await Promise.all([
    copyFile(
      join(dirname(require.resolve('pdfjs-dist/package.json')), 'LICENSE'),
      join(notices, 'pdfjs.txt'),
    ),
    copyFile(join(dirname(dirname(zip)), 'LICENSE.markdown'), join(notices, 'jszip.txt')),
    copyFile(join(docx, 'LICENSE'), join(notices, 'docx-preview.txt')),
    copyFile(join(pptx, 'LICENSE'), join(notices, 'pptx/LICENSE')),
    copyFile(join(pptx, 'THIRD_PARTY_NOTICES.md'), join(notices, 'pptx/THIRD_PARTY_NOTICES.md')),
    copyFile(
      join(pptx, 'scripts/ooxml-geometry/source-manifest.json'),
      join(notices, 'pptx/scripts/ooxml-geometry/source-manifest.json'),
    ),
    cp(join(pptx, 'licenses'), join(notices, 'pptx/licenses'), { recursive: true }),
  ]);
}

// Run in a fresh Bun process on rebuild so static control templates are re-imported.
if (import.meta.main && process.argv[2]) await buildOfficePreviews(process.argv[2], true);
