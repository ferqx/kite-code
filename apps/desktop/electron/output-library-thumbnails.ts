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

/** Grants access only to a small derivative of an image listed by the current catalog. */
export class OutputLibraryThumbnails {
  private readonly admitted = new Map<
    string,
    { mediaType: NonNullable<ReturnType<typeof outputLibraryImageMediaType>>; size: string }
  >();
  private work?: AbortController;
  private epoch = 0;
  private query?: string;

  reset() {
    this.epoch++;
    this.query = undefined;
    this.admitted.clear();
    this.work?.abort();
  }

  beginPage(query: string, first: boolean) {
    if (first) {
      this.reset();
      this.query = query;
    }
    return query === this.query ? this.epoch : undefined;
  }

  remember(epoch: number | undefined, items: OutputLibraryPage['items']) {
    if (epoch !== this.epoch) return;
    for (const file of items) {
      const mediaType = outputLibraryImageMediaType(file);
      if (mediaType) this.admitted.set(identity(file), { mediaType, size: file.size });
    }
  }

  async read(client: AgentClient, target: OutputFileTarget, checkConnection: () => void) {
    const epoch = this.epoch;
    const file = this.admitted.get(identity(target));
    if (!file || BigInt(file.size) > BigInt(nativeImageDisplaySourceByteLimit) || this.work) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    this.work = abort;
    let directory: string | undefined;
    let path: string | undefined;
    const check = () => {
      checkConnection();
      if (epoch !== this.epoch) throw new ClientError('output_library_unavailable');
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
        edge: 512,
        signal,
      });
      check();
      if (result.bytes.byteLength > 1024 * 1024) return;
      return `data:${result.mimeType};base64,${Buffer.from(result.bytes).toString('base64')}`;
    } finally {
      if (path) await rm(path, { force: true }).catch(() => {});
      if (directory) await rmdir(directory).catch(() => {});
      this.work = undefined;
    }
  }
}
