import { createHash, randomUUID } from 'node:crypto';
import { type BigIntStats, constants, statSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  filePreviewHeaderBytes,
  filePreviewHeaderType,
  pdfPreviewMediaType,
} from '@kite-ai/trajectory';

const localPreviewSourceLimit = 64 * 1024 * 1024;
const localPreviewSnapshotLimit = 256 * 1024 * 1024;

type Identity = { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
const identity = (value: Identity) =>
  [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(':');
type Authorize = (consume: (path: string) => Promise<void>) => Promise<void>;
/** A revocable read capability for the original and byte-for-byte copies. */
export class LocalFilePreview {
  readonly id = randomUUID();
  readonly name: string;
  readonly mediaType: string;
  /** Stable location/inode identity; each new handle independently checks fresh full stat. */
  readonly sourceIdentity: string;
  private released = false;
  private readonly path: string;
  private readonly baseline: string;
  private readonly authorize: Authorize;
  private readonly scope: () => void;
  private constructor(
    path: string,
    baseline: string,
    mediaType: string,
    authorize: Authorize,
    scope: () => void,
  ) {
    this.path = path;
    this.baseline = baseline;
    this.authorize = authorize;
    this.scope = scope;
    this.name = basename(path);
    this.mediaType = mediaType;
    this.sourceIdentity = createHash('sha256')
      .update(JSON.stringify(['local-preview-location-v1', path, ...baseline.split(':', 2)]))
      .digest('hex');
  }
  async verifyAccess() {
    await this.withOriginal(async () => {});
    this.check();
  }
  async withOriginal<T>(perform: (path: string) => Promise<T>): Promise<T> {
    this.check();
    let result: { value: T } | undefined;
    await this.authorize(async (path) => {
      if (path !== this.path) throw Error('local_preview_changed');
      this.check();
      result = { value: await perform(path) };
    });
    if (!result) throw Error('local_preview_unavailable');
    return result.value;
  }
  assertSeparateDestination(destination: string) {
    const source = statSync(this.path, { bigint: true });
    const target = statSync(destination, { bigint: true, throwIfNoEntry: false });
    if (target && source.dev === target.dev && source.ino === target.ino)
      throw Error('preview_save_original');
  }
  async renderPdf(
    page: number,
    signal: AbortSignal,
    render: (
      bytes: Uint8Array,
      sourceHash: string,
      page: number,
      signal: AbortSignal,
    ) => Promise<{ data: string; totalPages: number }>,
  ) {
    if (!Number.isSafeInteger(page) || page < 1) throw Error('invalid_native_request');
    const bytes = await this.read();
    signal.throwIfAborted();
    const result = await render(
      bytes,
      createHash('sha256').update(bytes).digest('hex'),
      page,
      signal,
    );
    signal.throwIfAborted();
    await this.verifyAccess();
    return result;
  }
  static async create(authorize: Authorize, scope: () => void) {
    let result: LocalFilePreview | undefined;
    await authorize(async (path) => {
      scope();
      const handle = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const file = await handle.stat({ bigint: true });
        if (!file.isFile()) throw Error('local_preview_unavailable');
        const header = Buffer.alloc(filePreviewHeaderBytes);
        const { bytesRead } = await handle.read(header, 0, header.length, 0);
        const mediaType =
          filePreviewHeaderType(header.subarray(0, bytesRead)) ?? 'application/octet-stream';
        result = new LocalFilePreview(path, identity(file), mediaType, authorize, scope);
      } finally {
        await handle.close();
      }
    });
    if (!result) throw Error('local_preview_unavailable');
    result.check();
    return result;
  }
  check() {
    if (this.released) throw Error('local_preview_released');
    this.scope();
    let current: BigIntStats;
    try {
      current = statSync(this.path, { bigint: true });
    } catch {
      throw Error('local_preview_changed');
    }
    if (!current.isFile() || identity(current) !== this.baseline)
      throw Error('local_preview_changed');
  }
  async read() {
    this.check();
    let bytes: Buffer | undefined;
    await this.authorize(async (path) => {
      this.check();
      if (path !== this.path) throw Error('local_preview_changed');
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        if (identity(await file.stat({ bigint: true })) !== this.baseline)
          throw Error('local_preview_changed');
        const size = Number((await file.stat({ bigint: true })).size);
        // Whole-buffer consumers (PDF/reference) keep their original budget. Images
        // use the streaming materialize path and do not allocate the source in Main.
        if (size > localPreviewSourceLimit) throw Error('local_preview_unavailable');
        const buffer = Buffer.alloc(size + 1);
        let offset = 0;
        while (offset < buffer.length) {
          const read = await file.read(buffer, offset, buffer.length - offset, offset);
          if (!read.bytesRead) break;
          offset += read.bytesRead;
        }
        if (offset !== size) throw Error('local_preview_changed');
        bytes = buffer.subarray(0, size);
        if (
          bytes.length > localPreviewSourceLimit ||
          identity(await file.stat({ bigint: true })) !== this.baseline
        )
          throw Error('local_preview_changed');
        this.check();
      } finally {
        await file.close();
      }
    });
    this.check();
    if (!bytes) throw Error('local_preview_unavailable');
    return bytes;
  }
  /** Main-only original reference: no upload, delivery identity, or write capability. */
  async reference(expectedHash: string) {
    const bytes = await this.read();
    const sourceHash = createHash('sha256').update(bytes).digest('hex');
    if (sourceHash !== expectedHash) throw Error('local_preview_changed');
    return { path: this.path, name: this.name, sourceHash };
  }
  async materialize(destination: string, signal?: AbortSignal, exportOriginal = false) {
    this.check();
    signal?.throwIfAborted();
    let created = false;
    let result: { size: number; sourceHash: string } | undefined;
    try {
      await this.authorize(async (path) => {
        this.check();
        signal?.throwIfAborted();
        if (path !== this.path) throw Error('local_preview_changed');
        const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const stat = await source.stat({ bigint: true });
          if (identity(stat) !== this.baseline) throw Error('local_preview_changed');
          const previewLimit =
            this.mediaType === pdfPreviewMediaType
              ? localPreviewSourceLimit
              : localPreviewSnapshotLimit;
          if (!exportOriginal && stat.size > BigInt(previewLimit))
            throw Error(
              this.mediaType === pdfPreviewMediaType
                ? 'preview_pdf_source_budget'
                : 'preview_file_source_budget',
            );
          const destinationFile = await open(destination, 'wx', 0o600);
          created = true;
          try {
            const hash = createHash('sha256');
            const buffer = Buffer.alloc(64 * 1024);
            let offset = 0;
            while (true) {
              signal?.throwIfAborted();
              this.check();
              const { bytesRead } = await source.read(buffer, 0, buffer.length, offset);
              if (!bytesRead) break;
              offset += bytesRead;
              if (offset > Number(stat.size)) throw Error('local_preview_changed');
              const chunk = buffer.subarray(0, bytesRead);
              hash.update(chunk);
              let written = 0;
              while (written < bytesRead) {
                signal?.throwIfAborted();
                const value = await destinationFile.write(chunk, written, bytesRead - written);
                if (!value.bytesWritten) throw Error('local_preview_write_failed');
                written += value.bytesWritten;
              }
            }
            if (
              offset !== Number(stat.size) ||
              identity(await source.stat({ bigint: true })) !== this.baseline
            )
              throw Error('local_preview_changed');
            result = {
              size: offset,
              sourceHash: hash.digest('hex'),
            };
            if (exportOriginal) await destinationFile.sync();
          } finally {
            await destinationFile.close();
          }
        } finally {
          await source.close();
        }
      });
      signal?.throwIfAborted();
      // Authorization may have changed while reading a large snapshot. The snapshot
      // is not delivered until the same source and capability have been re-admitted.
      await this.verifyAccess();
      signal?.throwIfAborted();
      if (!result) throw Error('local_preview_unavailable');
      return {
        name: this.name,
        size: String(result.size),
        mediaType: this.mediaType,
        sourceHash: result.sourceHash,
      };
    } catch (error) {
      if (created) await rm(destination, { force: true });
      throw error;
    }
  }
  release() {
    this.released = true;
  }
}
