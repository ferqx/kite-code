import { createHash, randomUUID } from 'node:crypto';
import type { AgentClient } from '@kite-ai/client';
import { writeVerifiedFile } from './output-files';

export type UploadedPreviewRequestSource = {
  name: string;
  sourceHash: string;
  size: string;
  mediaType: string;
  read: () => Promise<Uint8Array>;
};

/** An uploaded original can be read or referenced as input through its existing attachment. */
export class NativeUploadedFilePreview {
  readonly id = randomUUID();
  private readonly abort = new AbortController();
  private readonly source: {
    key: string;
    name: string;
    reference: {
      size: string;
      hash: string;
      mediaType: string;
      id?: string;
      storeId?: string;
      sessionId?: string;
    };
    inputFile?: boolean;
    check: () => void;
    verify: (signal: AbortSignal) => Promise<void>;
    read: (signal: AbortSignal) => Promise<Uint8Array>;
    renderPdf: (
      page: number,
      signal: AbortSignal,
    ) => ReturnType<AgentClient['renderLocalPdfSnapshot']>;
    stream: (signal: AbortSignal) => Promise<{
      reference: { size: string; hash: string };
      content: AsyncIterable<Uint8Array>;
      cancel: () => Promise<void>;
    }>;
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
  get sourceIdentity() {
    const { id, storeId, sessionId, hash, size, mediaType } = this.source.reference;
    return createHash('sha256')
      .update(
        JSON.stringify([
          'uploaded-preview-reference-v1',
          id ?? null,
          storeId ?? null,
          sessionId ?? null,
          hash,
          size,
          mediaType,
        ]),
      )
      .digest('hex');
  }
  get supportsEditRequests() {
    return !!this.source.inputFile;
  }

  async reference(expectedHash: string): Promise<UploadedPreviewRequestSource> {
    await this.verifyAccess();
    if (!this.supportsEditRequests || this.source.reference.hash !== expectedHash)
      throw Error('local_preview_changed');
    return {
      name: this.name,
      sourceHash: expectedHash,
      size: this.source.reference.size,
      mediaType: this.mediaType,
      read: () => this.read(),
    };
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

  async materialize(destination: string, signal?: AbortSignal, flush = false) {
    const signals = [this.abort.signal, AbortSignal.timeout(60_000)];
    if (signal) signals.push(signal);
    const streaming = AbortSignal.any(signals);
    const check = () => {
      streaming.throwIfAborted();
      this.check();
    };
    check();
    await writeVerifiedFile(destination, await this.source.stream(streaming), check, flush);
    return {
      name: this.name,
      size: this.source.reference.size,
      mediaType: this.mediaType,
      sourceHash: this.source.reference.hash,
    };
  }

  async renderPdf(page: number, signal: AbortSignal) {
    if (!Number.isSafeInteger(page) || page < 1) throw Error('invalid_native_request');
    if (BigInt(this.source.reference.size) > 256n * 1024n * 1024n)
      throw Error('preview_pdf_source_budget');
    this.check();
    const result = await this.source.renderPdf(page, AbortSignal.any([signal, this.abort.signal]));
    this.check();
    signal.throwIfAborted();
    return result;
  }

  release() {
    this.abort.abort();
  }
}
