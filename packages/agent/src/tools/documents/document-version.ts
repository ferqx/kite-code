import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { isSessionOutputName } from '../session-output-path';

async function currentHash(root: string, path: string, signal?: AbortSignal) {
  if (!path.split(sep).every(isSessionOutputName)) throw Error('document_base_invalid');
  const file = join(root, path);
  if ((await realpath(dirname(file))) !== dirname(file)) throw Error('document_base_invalid');
  const info = await lstat(file, { bigint: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return null;
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    info.size > 256n * 1024n * 1024n ||
    (await realpath(file)) !== file
  )
    throw Error('document_base_invalid');
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const matches = (value: typeof info) =>
      value.dev === info.dev &&
      value.ino === info.ino &&
      value.size === info.size &&
      value.ctimeNs === info.ctimeNs &&
      value.mtimeNs === info.mtimeNs;
    if (!matches(await handle.stat({ bigint: true }))) throw Error('document_base_changed');
    const sha = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    while (size < Number(info.size)) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) throw Error('document_base_changed');
      sha.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    if (
      size !== Number(info.size) ||
      !matches(await handle.stat({ bigint: true })) ||
      !matches(await lstat(file, { bigint: true }))
    )
      throw Error('document_base_changed');
    return sha.digest('hex');
  } finally {
    await handle.close();
  }
}

/** Final guard before exclusive publication, including drafts renamed by format validators. */
export async function verifyDocumentBases(destination: string, signal?: AbortSignal) {
  const output = process.env.KITE_OUTPUT_DIR;
  if (!output) return;
  const data = await readFile(join(dirname(output), 'document-bases.json'), 'utf8').catch(
    (error) => {
      if (error.code !== 'ENOENT') throw error;
    },
  );
  if (data === undefined) return;
  const workspace = process.env.KITE_WORKSPACE_DIR;
  if (!workspace) throw Error('document_workspace_changed');
  const info = await lstat(workspace, { bigint: true });
  const root = createHash('sha256')
    .update(JSON.stringify([workspace, String(info.dev), String(info.ino)]))
    .digest('hex');
  for (const base of JSON.parse(data)) {
    try {
      if (
        info.isDirectory() &&
        root === base.root &&
        destination !== join(workspace, base.path) &&
        (await currentHash(workspace, base.path, signal)) === base.hash
      )
        continue;
    } catch (cause) {
      signal?.throwIfAborted();
      if (!(cause instanceof Error && cause.message === 'document_base_changed'))
        throw Error(
          'document_source_unavailable: Cannot verify the original after checkout. Nothing published. Stop and ask before retrying.',
          { cause },
        );
    }
    throw Error(
      `document_version_conflict: ${base.path} changed or became unavailable after checkout. Nothing published. Latest local contents unknown. Omit stale draft values and ask before retrying from the latest saved file.`,
    );
  }
}
