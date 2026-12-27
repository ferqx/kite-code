import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

const formats = ['pptx', 'docx', 'xlsx'] as const;
export function desktopOfficeRoots(root: string) {
  return ['apps/desktop/electron', 'apps/desktop/scripts', 'packages/ui/src/desktop'].map((dir) =>
    join(root, dir),
  );
}
export function officeChange(root: string, file: string) {
  const path = relative(root, resolve(root, file)).replaceAll('\\', '/');
  if (path === 'apps/desktop/electron/inline-document.ts') return 'both';
  if (
    path === 'apps/desktop/electron/xlsx-cell-edits.ts' ||
    path === 'apps/desktop/electron/office-document-values.ts' ||
    path === 'apps/desktop/electron/office-document-xml.ts'
  )
    return 'both';
  if (path === 'apps/desktop/electron/office-document-edit.ts') return 'main';
  if (path === 'apps/desktop/electron/office-document-editor.ts') return 'bundle';
  if (
    /^apps\/desktop\/electron\/(pptx-working-copy|pptx-audience|pptx-delivery-source|inline-ai|output-preview|native-ipc|local-file-preview|office-request-view|office-request-input)\.ts$/.test(
      path,
    )
  )
    return 'main';
  if (
    path === 'packages/ui/src/desktop/office-controls.css' ||
    /^apps\/desktop\/electron\/(?:(?:pptx|docx|xlsx)-[\w-]+|office-preview-(?:interaction|source)|document-page-rail|isolated-preview-chrome|native-copy)\.tsx?$/.test(
      path,
    ) ||
    /^apps\/desktop\/scripts\/(build-office-previews|office-button-markup)\.ts$/.test(path) ||
    /^packages\/ui\/src\/desktop\/(office-controls|ui|components\/ui\/(button|button-group|input|textarea|switch))\.tsx$/.test(
      path,
    )
  )
    return 'bundle';
  return undefined;
}

export async function rebuildOfficePreviews(root: string, outdir: string, signal: AbortSignal) {
  const staging = await mkdtemp(join(outdir, '.office-'));
  try {
    const child = Bun.spawn(
      [process.execPath, join(root, 'apps/desktop/scripts/build-office-previews.ts'), staging],
      {
        cwd: root,
        stdout: 'inherit',
        stderr: 'inherit',
        stdin: 'ignore',
      },
    );
    if ((await child.exited) !== 0) throw Error('development_office_build_failed');
    const changed: string[] = [];
    for (const format of formats) {
      const name = format + '-preview.js';
      const bytes = await readFile(join(staging, name));
      if (!bytes.length) throw Error('development_office_build_empty');
      if (!bytes.equals(await readFile(join(outdir, name)))) changed.push(format);
    }
    if (signal.aborted) return [];
    for (const format of changed) {
      const name = format + '-preview.js';
      await rename(join(staging, name), join(outdir, name));
    }
    return changed;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
