import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename } from 'node:path';
import { dialog } from 'electron';
import type { LocalFilePreview } from './local-file-preview';
import { nativeLocale } from './native-language-host';
import type { NativeRootWindow } from './native-root-window';
import { type DocumentKind, editDocument } from './office-document-edit';
import { assertOfficeArchive } from './office-preview-source';

const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export function slideCopyWriter(
  window: NativeRootWindow,
  name: string,
  local: ReturnType<LocalFilePreview['startSlideSession']> | undefined,
  authorize: () => Promise<void>,
  current: () => void,
  document?: { kind: DocumentKind; source: string; sourceHash: string },
) {
  const cn = nativeLocale().startsWith('zh');
  let original = local?.saveOriginal;
  const extension =
    document?.kind === 'word' ? 'docx' : document?.kind === 'excel' ? 'xlsx' : 'pptx';
  const format = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' }[extension];
  const stem =
    Array.from(name.replace(/\.[^.]*$/, '').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_'))
      .slice(0, 48)
      .join('') || format;
  let copy: { path: string; dev: bigint; ino: bigint; digest: string } | undefined;
  async function choosePath(defaultPath: string) {
    const result = await dialog.showSaveDialog(window, {
      defaultPath,
      filters: [{ name: format, extensions: [extension] }],
    });
    current();
    if (result.canceled) return;
    if (!result.filePath.toLowerCase().endsWith('.' + extension)) throw Error('invalid_path');
    local?.checkDestination(result.filePath);
    return result.filePath;
  }
  async function write(path: string, bytes: Buffer) {
    const handle = await open(path, 'wx', 0o600);
    let written = false;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      const { dev, ino } = await handle.stat({ bigint: true });
      written = true;
      return { path, dev, ino, digest: hash(bytes) };
    } finally {
      await handle.close();
      if (!written) await unlink(path).catch(() => {});
    }
  }
  return async (request: unknown) => {
    if (typeof request !== 'string' || request.length > 45_000_010) throw Error('preview_invalid');
    const exporting = request.startsWith('export:');
    const saveAs = request.startsWith('save-as:');
    if (!exporting && !saveAs && !request.startsWith('save:')) throw Error('invalid_copy_command');
    if (!exporting && !saveAs && !original && !copy) return 'source-unavailable';
    const payload = request.slice(request.indexOf(':') + 1);
    let bytes: Buffer;
    if (document) {
      if (payload.length > 2_000_000) throw Error('office_edit_unsupported');
      const source = await readFile(document.source);
      if (hash(source) !== document.sourceHash) throw Error('local_preview_changed');
      bytes = await editDocument(source, document.kind, JSON.parse(payload));
    } else bytes = Buffer.from(payload, 'base64');
    if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw Error('preview_invalid');
    await assertOfficeArchive(new Uint8Array(bytes).buffer);
    current();
    if (exporting) {
      const path = await choosePath(stem + '-edited.' + extension);
      if (!path) return 'cancel';
      await authorize();
      current();
      await write(path, bytes);
      return 'saved';
    }
    if (original && !saveAs) {
      try {
        await original(bytes, current);
        return 'saved:' + name;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const changed = error instanceof Error && error.message === 'local_preview_changed';
        if (!changed && !['ENOENT', 'EACCES', 'EPERM', 'EROFS', 'EBUSY'].includes(code ?? ''))
          throw error;
        // Never silently retry a stale snapshot against a new source baseline.
        original = undefined;
        return changed || code === 'ENOENT' ? 'source-changed' : 'source-unavailable';
      }
    }
    if (saveAs) {
      const path = await choosePath(stem + (cn ? '-副本.' : '-copy.') + extension);
      if (!path) return 'cancel';
      await authorize();
      current();
      copy = await write(path, bytes);
      original = undefined;
      return 'saved:' + basename(path);
    }
    if (!copy) throw Error('invalid_copy_command');
    const { path, dev, ino, digest } = copy;
    local?.checkDestination(path);
    const temp = path + '.' + randomUUID() + '.tmp';
    await authorize();
    current();
    const staged = await write(temp, bytes);
    try {
      await authorize();
      current();
      const stat = await lstat(path, { bigint: true });
      if (
        !stat.isFile() ||
        stat.dev !== dev ||
        stat.ino !== ino ||
        stat.nlink !== 1n ||
        stat.size > 33554432n ||
        hash(await readFile(path)) !== digest
      )
        return 'changed';
      current();
      await rename(temp, path);
      copy = { ...staged, path };
      return 'saved';
    } finally {
      await unlink(temp).catch(() => {});
    }
  };
}
