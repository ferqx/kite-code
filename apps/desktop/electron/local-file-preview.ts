import { createHash, randomUUID } from 'node:crypto';
import { type BigIntStats, constants, lstatSync, renameSync, statSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import {
  filePreviewHeaderBytes,
  filePreviewHeaderType,
  hasSvgPreviewRoot,
  mp4PreviewMediaType,
  officeKindFromMediaType,
  pdfPreviewMediaType,
  svgPreviewMediaType,
  textPreviewByteLimit,
} from '@kite-ai/trajectory';
import { fileIdentity as identity } from './file-preview-range';
import { previewSnapshotType } from './file-preview-source';

// Only the legacy in-memory reference transport uses this bound.
export const pdfSnapshotTransportLimit = 64 * 1024 * 1024;

type Authorize = (consume: (path: string) => Promise<void>) => Promise<void>;
/** Only the current PPTX canvas may advance the admitted file's baseline. */
export class LocalFilePreview {
  readonly id = randomUUID();
  readonly name: string;
  readonly mediaType: string;
  /** Stable location/inode identity; each new handle independently checks fresh full stat. */
  readonly sourceIdentity: string;
  private released = false;
  private verifiedHash?: { baseline: string; digest: string };
  private readonly path: string;
  private baseline: string;
  private slideSession?: AbortSignal;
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
  checkCanvas() {
    if (!this.slideSession || this.slideSession.aborted) return this.check();
    if (this.released) throw Error('local_preview_released');
    this.scope();
  }
  async verifyCanvasAccess() {
    if (!this.slideSession || this.slideSession.aborted) return this.verifyAccess();
    // A changed file must not destroy the isolated editing snapshot. Recheck
    // authorization here and enforce the full identity on every disk operation.
    this.checkCanvas();
    let authorized = false;
    await this.authorize(async (path) => {
      if (path !== this.path) throw Error('local_preview_changed');
      authorized = true;
    });
    if (!authorized) throw Error('local_preview_unavailable');
    this.checkCanvas();
  }
  get savesOriginalSlides() {
    return /\.pptx$/i.test(this.name);
  }
  startSlideSession(signal: AbortSignal, sourceHash: string, checkSource?: () => void) {
    this.check();
    signal.throwIfAborted();
    this.slideSession = signal;
    let digest = sourceHash;
    const live = () => {
      signal.throwIfAborted();
      if (this.slideSession !== signal) throw Error('local_preview_replaced');
      this.checkCanvas();
    };
    const checkDestination = (path: string) => {
      live();
      if (!relative(this.path, path)) throw Error('invalid_path');
    };
    const saveOriginal = async (bytes: Buffer, current: () => void) => {
      const check = () => {
        live();
        current();
        checkSource?.();
        const stat = lstatSync(this.path, { bigint: true, throwIfNoEntry: false });
        if (!stat?.isFile() || stat.nlink !== 1n || identity(stat) !== this.baseline)
          throw Error('local_preview_changed');
        return stat;
      };
      const original = check();
      const temp = join(dirname(this.path), '.kite-' + randomUUID() + '.tmp');
      const staged = await open(temp, 'wx', 0o600);
      let committed = false;
      try {
        let stagedIdentity: BigIntStats;
        try {
          await staged.writeFile(bytes);
          if (process.platform !== 'win32') await staged.chmod(Number(original.mode & 0o777n));
          await staged.sync();
          stagedIdentity = await staged.stat({ bigint: true });
        } finally {
          await staged.close();
        }
        const type = await previewSnapshotType(temp, bytes.length, signal);
        if (officeKindFromMediaType(type ?? '') !== 'powerpoint') throw Error('invalid_pptx');
        await this.verifyCanvasAccess();
        check();
        const file = await open(this.path, constants.O_RDWR | constants.O_NOFOLLOW);
        try {
          if (
            identity(await file.stat({ bigint: true })) !== this.baseline ||
            original.size > 33554432n ||
            createHash('sha256')
              .update(await file.readFile())
              .digest('hex') !== digest
          )
            throw Error('local_preview_changed');
        } finally {
          await file.close();
        }
        const ready = lstatSync(temp, { bigint: true });
        if (
          identity(ready) !== identity(stagedIdentity) ||
          ready.nlink !== 1n ||
          ready.size !== BigInt(bytes.length)
        )
          throw Error('local_preview_changed');
        // No await between the last identity check and the same-directory replacement.
        check();
        renameSync(temp, this.path);
        committed = true;
        const saved = lstatSync(this.path, { bigint: true });
        if (saved.dev !== ready.dev || saved.ino !== ready.ino)
          throw Error('local_preview_changed');
        this.baseline = identity(saved);
        digest = createHash('sha256').update(bytes).digest('hex');
      } finally {
        if (!committed) await rm(temp, { force: true }).catch(() => {});
      }
    };
    return { checkDestination, saveOriginal: this.savesOriginalSlides ? saveOriginal : undefined };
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
        const header = Buffer.alloc(32 * 1024);
        const { bytesRead } = await handle.read(header, 0, header.length, 0);
        const mediaType =
          filePreviewHeaderType(header.subarray(0, Math.min(filePreviewHeaderBytes, bytesRead))) ??
          (hasSvgPreviewRoot(header.subarray(0, bytesRead))
            ? svgPreviewMediaType
            : 'application/octet-stream');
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
      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        if (identity(await file.stat({ bigint: true })) !== this.baseline)
          throw Error('local_preview_changed');
        const size = Number((await file.stat({ bigint: true })).size);
        // Whole-buffer consumers (PDF/reference) keep their original budget. Images
        // use the streaming materialize path and do not allocate the source in Main.
        if (size > pdfSnapshotTransportLimit) throw Error('local_preview_unavailable');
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
          bytes.length > pdfSnapshotTransportLimit ||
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
  /** A local video or paged document can be read without a second full file.
   * These values stay in Main. Every subsequent read rechecks the source. */
  async rangeSource() {
    return this.withOriginal(async (path) => {
      const stat = statSync(path, { bigint: true });
      const size = Number(stat.size);
      if (identity(stat) !== this.baseline || !Number.isSafeInteger(size))
        throw Error('local_preview_changed');
      const unknown = this.mediaType === 'application/octet-stream';
      const video =
        this.mediaType === mp4PreviewMediaType || (unknown && /\.mp4$/iu.test(this.name));
      const text = unknown && size > textPreviewByteLimit && !/\.(svg|zip)$/iu.test(this.name);
      if (
        !video &&
        !text &&
        !(this.mediaType === pdfPreviewMediaType && size > pdfSnapshotTransportLimit)
      )
        return;
      return {
        path,
        identity: this.baseline,
        name: this.name,
        size: String(size),
        mediaType: video ? mp4PreviewMediaType : this.mediaType,
      };
    });
  }

  /** Main-only original reference: no upload, delivery identity, or write capability. */
  async contentHash(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const baseline = this.baseline;
    if (this.verifiedHash?.baseline === baseline) {
      const { digest } = this.verifiedHash;
      await this.verifyAccess();
      signal?.throwIfAborted();
      if (this.baseline !== baseline) throw Error('local_preview_changed');
      return digest;
    }
    const sourceHash = await this.withOriginal(async (path) => {
      const source = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        if (identity(await source.stat({ bigint: true })) !== this.baseline)
          throw Error('local_preview_changed');
        const hash = createHash('sha256');
        const buffer = Buffer.allocUnsafe(65536);
        for (;;) {
          if (this.released) throw Error('local_preview_released');
          signal?.throwIfAborted();
          const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
          if (!bytesRead) break;
          hash.update(buffer.subarray(0, bytesRead));
        }
        if (identity(await source.stat({ bigint: true })) !== this.baseline)
          throw Error('local_preview_changed');
        return hash.digest('hex');
      } finally {
        await source.close();
      }
    });
    await this.verifyAccess();
    signal?.throwIfAborted();
    if (this.baseline !== baseline) throw Error('local_preview_changed');
    this.verifiedHash = { baseline, digest: sourceHash };
    return sourceHash;
  }
  async reference(expectedHash: string) {
    const sourceHash = await this.contentHash();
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
        const source = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const stat = await source.stat({ bigint: true });
          if (identity(stat) !== this.baseline) throw Error('local_preview_changed');
          const destinationFile = await open(destination, 'wx', 0o600);
          created = true;
          try {
            const hash = createHash('sha256');
            const buffer = Buffer.alloc(64 * 1024);
            let offset = 0;
            while (true) {
              signal?.throwIfAborted();
              if (this.released) throw Error('local_preview_released');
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
