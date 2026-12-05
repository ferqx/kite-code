import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentClient,
  ClientError,
  type OutputFileTarget,
  type OutputLibraryPage,
} from '@kite-ai/client';
import { nativeImageDisplaySourceByteLimit } from '../src/native-image-display-bridge';
import { outputLibraryImageMediaType } from '../src/output-files-bridge';
import {
  OutputLibraryThumbnailCache,
  outputLibraryThumbnailEdge,
} from '../src/output-library-thumbnail-cache';
import { renderImageDisplay } from './image-display-service';
import { saveOutputFile } from './output-files';

const identity = (target: OutputFileTarget) =>
  JSON.stringify([
    target.storeId,
    target.sessionId,
    target.fileId,
    target.locator.kind,
    target.locator.kind === 'legacy-operation' ? target.locator.executionId : target.locator.key,
  ]);

type Admission = {
  mediaType: NonNullable<ReturnType<typeof outputLibraryImageMediaType>>;
  size: string;
  contentHash?: string;
};

/** Grants access only to a small derivative of an image listed by the current catalog. */
export class OutputLibraryThumbnails {
  private admitted = new Map<string, Admission>();
  private readonly cache = new OutputLibraryThumbnailCache();
  private work?: AbortController;
  private epoch = 0;
  private pageSequence = 0;
  private query?: string;
  private loaded?: { ticket: number; items: Map<string, Admission>; next?: string };

  reset() {
    this.resetAdmission();
    this.cache.clear();
  }

  private resetAdmission() {
    this.epoch++;
    this.query = undefined;
    this.loaded = undefined;
    this.admitted.clear();
    this.work?.abort();
  }

  beginPage(query: string, before: OutputLibraryPage['next']) {
    if (before)
      return this.loaded?.next === JSON.stringify(before) && this.query === query
        ? this.loaded?.ticket
        : undefined;
    if (query !== this.query) this.resetAdmission();
    this.query = query;
    const ticket = ++this.pageSequence;
    this.loaded = { ticket, items: new Map() };
    return ticket;
  }

  remember(ticket: number | undefined, page: OutputLibraryPage) {
    const loaded = this.loaded;
    if (!loaded || ticket !== loaded.ticket) return;
    for (const file of page.items) {
      const mediaType = outputLibraryImageMediaType(file);
      if (mediaType)
        loaded.items.set(identity(file), {
          mediaType,
          size: file.size,
          contentHash: file.contentHash,
        });
    }
    if (page.next) loaded.next = JSON.stringify(page.next);
    else {
      this.admitted = loaded.items;
      this.loaded = undefined;
    }
  }

  async read(client: AgentClient, target: OutputFileTarget, checkConnection: () => void) {
    const epoch = this.epoch;
    const id = identity(target);
    const file = this.admitted.get(id);
    if (!file || BigInt(file.size) > BigInt(nativeImageDisplaySourceByteLimit)) return;
    checkConnection();
    const key = JSON.stringify([id, file.mediaType, file.size, file.contentHash]);
    const cached = this.cache.get(key);
    if (cached || this.work) return cached;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    this.work = abort;
    let directory: string | undefined;
    let path: string | undefined;
    const check = () => {
      checkConnection();
      const current = this.admitted.get(id);
      if (
        epoch !== this.epoch ||
        current?.mediaType !== file.mediaType ||
        current.size !== file.size ||
        current.contentHash !== file.contentHash
      )
        throw new ClientError('output_library_unavailable');
      signal.throwIfAborted();
    };
    try {
      check();
      directory = await mkdtemp(join(tmpdir(), 'kite-library-thumbnail-'));
      path = join(directory, 'image');
      await saveOutputFile(client, target, path, check, signal);
      const result = await renderImageDisplay({
        source: { path },
        mediaType: file.mediaType,
        edge: outputLibraryThumbnailEdge,
        signal,
      });
      check();
      if (result.bytes.byteLength > 1024 * 1024) return;
      const src = `data:${result.mimeType};base64,${Buffer.from(result.bytes).toString('base64')}`;
      this.cache.set(key, src);
      return src;
    } finally {
      if (path) await rm(path, { force: true }).catch(() => {});
      if (directory) await rmdir(directory).catch(() => {});
      this.work = undefined;
    }
  }
}
