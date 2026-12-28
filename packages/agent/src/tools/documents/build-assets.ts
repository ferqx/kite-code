import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { copySkillAssets } from '../../../scripts/copy-skill-assets';
import { desktopModulePlugin } from '../../../scripts/desktop-bundling';
import { prepareDocumentFont } from './prepare-document-font';

const destination = resolve(process.argv[2] ?? 'dist', 'tools/documents');
const desktop = process.argv[3] === '--desktop';
mkdirSync(destination, { recursive: true });
const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, 'pdf-worker.ts')],
  outdir: destination,
  target: 'node',
  packages: 'bundle',
  external: ['pdfjs-dist'],
  define: desktop ? { __KITE_DESKTOP_ASSETS__: 'true' } : {},
  plugins: desktop ? [desktopModulePlugin(['pdfjs-dist/legacy/build/pdf.mjs'])] : [],
  naming: 'pdf-worker.js',
});
if (!result.success) throw new Error('pdf_worker_build_failed');
writeFileSync(
  resolve(destination, 'pdf-worker.sha256'),
  createHash('sha256')
    .update(readFileSync(resolve(destination, 'pdf-worker.js')))
    .digest('hex') + '\n',
);

const helper = await Bun.build({
  entrypoints: [resolve(import.meta.dir, 'kite-documents.ts')],
  outdir: destination,
  target: 'node',
  packages: 'bundle',
  // Development ships the native addon but still resolves the PDF worker's
  // pdfjs-dist through the workspace loader, without packaged desktop aliases.
  define: {
    __KITE_DOCUMENT_HELPER__: 'true',
    ...(desktop || process.argv[3] === '--desktop-helper'
      ? { __KITE_DESKTOP_ASSETS__: 'true' }
      : {}),
  },
  naming: 'kite-documents.js',
});
if (!helper.success) throw new Error('documents_helper_build_failed');
writeFileSync(
  resolve(destination, 'kite-documents.sha256'),
  createHash('sha256')
    .update(readFileSync(resolve(destination, 'kite-documents.js')))
    .digest('hex') + '\n',
);
await prepareDocumentFont(destination);

const skillsDestination = resolve(destination, '../../skills');
copySkillAssets(resolve(import.meta.dir, '../../../assets/skills'), skillsDestination);

const validator = await Bun.build({
  entrypoints: [resolve(skillsDestination, 'office/xlsx/verify-sum.ts')],
  outdir: destination,
  target: 'node',
  naming: 'verify-sum.js',
});
if (!validator.success) throw Error('documents_validator_build_failed');
const launcher = resolve(
  destination,
  process.platform === 'win32' ? 'node-launcher.exe' : 'node-launcher',
);
if (process.platform === 'win32') {
  // The Shell asset build compiles both binaries from this crate before preparing documents.
  copyFileSync(
    resolve(
      import.meta.dir,
      '../../../../../native/windows-sandbox-runner/target/release/kite-documents-node.exe',
    ),
    launcher,
  );
} else {
  writeFileSync(
    launcher,
    `#!/bin/sh
set -eu
[ "$#" -ge 2 ] && [ "$1" = --no-install ] || exit 2
shift
case "$1" in
  "$KITE_DOCUMENTS_HELPER") script=$1 ;;
  "\${KITE_OFFICE_SKILLS_DIR:-}/xlsx/verify-sum.ts") script="\${0%/*}/verify-sum.js" ;;
  *) exit 2 ;;
esac
shift
unset NODE_PATH NODE_OPTIONS BUN_OPTIONS
export ELECTRON_RUN_AS_NODE=1
exec "$KITE_DOCUMENTS_NODE" --no-global-search-paths "$script" "$@"
`,
    { mode: 0o755 },
  );
  chmodSync(launcher, 0o755);
}
for (const [name, file] of [
  ['node-launcher', launcher],
  ['verify-sum', resolve(destination, 'verify-sum.js')],
] as const)
  writeFileSync(
    resolve(destination, `${name}.sha256`),
    createHash('sha256').update(readFileSync(file)).digest('hex') + '\n',
  );
