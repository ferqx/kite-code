import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdtemp, open, realpath, rmdir, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { dlopen, ptr } from '../../platform/native-ffi';
import { isSessionOutputName } from '../session-output-path';
import { verifyDocumentBases } from './document-version';
/** Shell allocation owns helper temporaries; standalone developer fixtures use OS temp. */
export function documentTemporaryRoot() {
  const output = process.env.KITE_OUTPUT_DIR;
  if (output && !isAbsolute(output)) throw Error('document_output_directory_invalid');
  return output ? dirname(output) : tmpdir();
}

/** The receipt names the actual saved source, whose delivery copy is collected separately. */
export async function stageDocument(source: string, signal?: AbortSignal, sourceIdentity?: string) {
  const configuredOutput = process.env.KITE_OUTPUT_DIR;
  if (!configuredOutput || !isAbsolute(configuredOutput))
    throw Error('document_output_directory_invalid');
  const [absolutePath, output] = await Promise.all([realpath(source), realpath(configuredOutput)]);
  const scratch = process.env.KITE_SCRATCH_DIR;
  for (const root of [dirname(output), ...(scratch ? [await realpath(scratch)] : [])]) {
    const part = relative(root, absolutePath);
    if (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`))
      throw Error('document_requires_saved_source');
  }
  if (sourceIdentity && absolutePath !== source) throw Error('document_source_changed');
  await exportDocument(
    absolutePath,
    join(output, basename(absolutePath)),
    signal,
    sourceIdentity,
    output,
    true,
  );
  return receipt(absolutePath);
}

function receipt(absolutePath: string) {
  const linkPath = process.platform === 'win32' ? absolutePath.replaceAll('\\', '/') : absolutePath;
  const markdownTarget = linkPath.replace(
    /[ %#?()<>&\\]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return { success: true, absolutePath, markdownTarget };
}

// Both reads and writes stay inside the original supervised Shell and its approved roots.
export async function publishDocument(input: string, name: string, signal?: AbortSignal) {
  const {
    KITE_SCRATCH_DIR: scratch,
    KITE_WORKSPACE_DIR: workspace,
    KITE_OUTPUT_DIR: output,
  } = process.env;
  if (
    !workspace ||
    !scratch ||
    !output ||
    !isSessionOutputName(input) ||
    !isSessionOutputName(name)
  )
    throw Error('document_publish_arguments_invalid');
  for (const path of [workspace, scratch, output]) {
    if (!isAbsolute(path) || (await realpath(path)) !== path)
      throw Error('document_publish_root_invalid');
  }
  const source = join(scratch, input),
    destination = join(workspace, name),
    staged = join(output, name);
  const info = await lstat(source, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || (await realpath(source)) !== source)
    throw Error('document_source_invalid');
  const identity = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
  const job = dirname(output);
  const temporary = await mkdtemp(join(job, '.publish-'));
  const snapshot = join(temporary, name);
  try {
    const digest = await exportDocument(source, snapshot, signal, identity);
    const targetRoot = await stat(workspace, { bigint: true });
    const local = (await stat(job, { bigint: true })).dev === targetRoot.dev;
    try {
      await exportDocument(
        snapshot,
        destination,
        signal,
        undefined,
        local ? temporary : workspace,
        true,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw Error('document_destination_exists');
      throw error;
    }
    try {
      signal?.throwIfAborted();
      await link(snapshot, staged);
    } catch (error) {
      throw Error(`document_saved_delivery_failed: ${destination}`, { cause: error });
    }
    return { ...receipt(destination), sha256: digest };
  } finally {
    await unlink(snapshot).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rmdir(temporary);
  }
}

const maximum = 256 * 1024 * 1024;
/** Bounded stable read of an opened regular file. No source path is re-opened after validation. */
export async function readBoundedDocument(
  path: string,
  limit = maximum,
  signal?: AbortSignal,
): Promise<Buffer> {
  signal?.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(limit)) throw Error('document_source_invalid');
    const bytes = Buffer.allocUnsafe(Number(before.size));
    let count = 0;
    while (count < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(
        bytes,
        count,
        Math.min(1024 * 1024, bytes.length - count),
        null,
      );
      if (!bytesRead) break;
      count += bytesRead;
    }
    signal?.throwIfAborted();
    const extra = await file.read(Buffer.allocUnsafe(1), 0, 1, null);
    const after = await file.stat({ bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(count) !== before.size ||
      extra.bytesRead !== 0
    )
      throw Error('document_source_changed');
    signal?.throwIfAborted();
    return bytes;
  } finally {
    await file.close();
  }
}
/** Exclusive atomic publication. Partial bytes stay private; never overwrites an existing output. */
export async function exportDocument(
  source: string,
  out: string,
  signal?: AbortSignal,
  sourceIdentity?: string,
  staging = dirname(out),
  publishing = false,
) {
  signal?.throwIfAborted();
  const digest = createHash('sha256');
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let directory: string | undefined;
  let temporary: string | undefined;
  let target: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const before = await input.stat({ bigint: true });
    if (!before.isFile() || before.size === 0n || before.size > BigInt(maximum))
      throw Error('document_source_invalid');
    if (
      sourceIdentity &&
      (before.nlink !== 1n ||
        sourceIdentity !==
          `${before.dev}:${before.ino}:${before.size}:${before.mtimeNs}:${before.ctimeNs}`)
    )
      throw Error('document_source_changed');
    // Publish within the destination filesystem and sandbox write root. A private
    // sibling directory hides partial bytes without linking across Shell roots.
    directory = await mkdtemp(join(staging, '.kite-export-'));
    temporary = join(directory, randomUUID());
    target = await open(temporary, 'wx', 0o600);
    let count = 0;
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      signal?.throwIfAborted();
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      digest.update(buffer.subarray(0, bytesRead));
      count += bytesRead;
      if (count > maximum) throw Error('document_size_limit');
      let offset = 0;
      while (offset < bytesRead) {
        const { bytesWritten } = await target.write(buffer, offset, bytesRead - offset, null);
        if (!bytesWritten) throw Error('document_write_incomplete');
        offset += bytesWritten;
      }
    }
    const after = await input.stat({ bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(count) !== before.size
    )
      throw Error('document_source_changed');
    await target.sync();
    await target.close();
    target = undefined;
    signal?.throwIfAborted();
    const atPath = await stat(source, { bigint: true });
    if (
      before.dev !== atPath.dev ||
      before.ino !== atPath.ino ||
      before.size !== atPath.size ||
      before.mtimeNs !== atPath.mtimeNs ||
      before.ctimeNs !== atPath.ctimeNs
    )
      throw Error('document_source_changed');
    signal?.throwIfAborted();
    if (publishing) await verifyDocumentBases(out, signal);
    signal?.throwIfAborted();
    if (process.platform === 'darwin' && staging !== dirname(out)) {
      // Seatbelt can refuse hard links across write roots. RENAME_EXCL keeps
      // publication atomic and never replaces a racing destination.
      const api = dlopen('/usr/lib/libSystem.B.dylib', {
        renamex_np: { args: ['ptr', 'ptr', 'u32'], returns: 'i32' },
      });
      const from = Buffer.from(`${temporary}\0`),
        to = Buffer.from(`${out}\0`);
      try {
        if (api.symbols.renamex_np(ptr(from), ptr(to), 4) !== 0) {
          if (await lstat(out).catch(() => null)) throw Error('document_destination_exists');
          throw Error('document_publish_rename_failed');
        }
        temporary = undefined;
      } finally {
        api.close();
      }
    } else await link(temporary, out);
    return digest.digest('hex');
  } finally {
    await input.close();
    await target?.close();
    if (temporary)
      await unlink(temporary).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    if (directory) await rmdir(directory);
  }
}
