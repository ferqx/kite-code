import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

/** An uploaded original can supply a preview snapshot but has no local path or edit authority. */
export class NativeUploadedFilePreview {
  readonly id = randomUUID();
  private readonly abort = new AbortController();
  private readonly source: {
    key: string;
    name: string;
    reference: { size: string; hash: string; mediaType: string };
    check: () => void;
    verify: (signal: AbortSignal) => Promise<void>;
    read: (signal: AbortSignal) => Promise<Uint8Array>;
  };
  constructor(source: NativeUploadedFilePreview['source']) {
    this.source = source;
  }

  get key() {
    return this.source.key;
  }
  get name() {
    return this.source.name;
  }
  get mediaType() {
    return this.source.reference.mediaType;
  }

  check() {
    if (this.abort.signal.aborted) throw Error('local_preview_released');
    this.source.check();
  }

  async verifyAccess() {
    this.check();
    await this.source.verify(AbortSignal.any([this.abort.signal, AbortSignal.timeout(8000)]));
    this.check();
  }

  private async read(signal?: AbortSignal) {
    this.check();
    const signals = [this.abort.signal, AbortSignal.timeout(30_000)];
    if (signal) signals.push(signal);
    const bytes = await this.source.read(AbortSignal.any(signals));
    this.check();
    signal?.throwIfAborted();
    return bytes;
  }

  async materialize(destination: string, signal?: AbortSignal) {
    const bytes = await this.read(signal);
    await writeFile(destination, bytes, { flag: 'wx', mode: 0o600, signal });
    this.check();
    return {
      name: this.name,
      size: this.source.reference.size,
      mediaType: this.mediaType,
      sourceHash: this.source.reference.hash,
    };
  }

  async renderPdf(
    page: number,
    signal: AbortSignal,
    render: (
      bytes: Uint8Array,
      hash: string,
      page: number,
      signal: AbortSignal,
    ) => Promise<{ data: string; totalPages: number }>,
  ) {
    if (!Number.isSafeInteger(page) || page < 1) throw Error('invalid_native_request');
    const bytes = await this.read(signal);
    const result = await render(bytes, this.source.reference.hash, page, signal);
    this.check();
    return result;
  }

  release() {
    this.abort.abort();
  }
}
