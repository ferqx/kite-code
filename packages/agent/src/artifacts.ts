import { randomUUID } from 'node:crypto';
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ArtifactContentStore } from './artifact-port';
import { artifactRelativePath } from './artifact-port';
import {
  artifactPrivateDirectory,
  checkArtifactAddress,
  publishPhysicalArtifact,
} from './artifact-publication';
import {
  artifactChunkBytes,
  readPublishedArtifactAsync,
  readPublishedArtifactChunksAsync,
} from './artifacts-files';
import { canonicalJson } from './json';
import { publishModelBodyParts, streamModelBody } from './model-body/archive-storage';
import { archivedModelBodyId } from './model-body/parts';
import { readIndexedModelOutput } from './model-output';
import { acquireProfileAccess, assertNoSymlinkPath, type ProfileOptions } from './platform/profile';
import {
  createWindowsArtifactTemporary,
  WindowsArtifactSnapshotCleanupUnknownError,
} from './platform/windows-artifact-files';
import { runFileEffects } from './run-file-effects';
import type { Store } from './storage/port';
import { AgentError, type ArtifactReference, type ArtifactScope, type Json } from './storage/types';

export { messageEditAttachments } from './message-edit-attachments';
export type { ArtifactReference, ArtifactScope } from './storage/types';
export interface ArtifactReadInput {
  expectedStoreId: string;
  refId: string;
  sessionId: string;
  subjectId: string;
  scope: ArtifactScope;
  signal?: AbortSignal;
}
export interface ArtifactPublishInput extends ArtifactReadInput {
  mediaType: string;
}
export interface ArtifactStore {
  readonly resourceRootUri: string;
  ensureFileAddress(hash: string, name: string): void;
  stageFinalFile: NonNullable<ArtifactContentStore['stageFinalFile']>;
  readonly compactModelBodies?: boolean;
  publish(input: ArtifactPublishInput & { content: Uint8Array }): Promise<ArtifactReference>;
  publishModelBody(
    input: ArtifactPublishInput & { content: Buffer; images: readonly string[] },
  ): Promise<ArtifactReference>;
  publishStream(
    input: ArtifactPublishInput & {
      content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
      signal?: AbortSignal;
    },
  ): Promise<ArtifactReference>;
  read(input: ArtifactReadInput): Promise<Uint8Array>;
  readReference: NonNullable<ArtifactContentStore['readReference']>;
  readModelOutputChain: NonNullable<ArtifactContentStore['readModelOutputChain']>;
  /** Successful EOF verifies full hash and identity; cancellation/partial bytes are not a complete body. */
  readStream(input: ArtifactReadInput & { signal?: AbortSignal }): AsyncIterable<Uint8Array>;
  close(): Promise<void>;
}
/** Explicit host I/O. Profile use authority is held until all publication/reads settle. */
export function createArtifactStore(options: {
  profile: ProfileOptions;
  store: Store;
  runFileWorkers?: boolean;
  compactModelBodies?: boolean;
}): ArtifactStore {
  const access = acquireProfileAccess(options.profile);
  const fileWork = () => (options.runFileWorkers ? runFileEffects.getStore()?.() : undefined);
  let closing = false;
  let active = 0;
  let activeReads = 0;
  let queuedBytes = 0;
  let queuedReads = 0;
  let publisherBurst = 0;
  let pendingAdmission = 0;
  let snapshots = 0;
  let snapshotCleanupFailure: unknown;
  const retainedSnapshotResources: unknown[] = [];
  function retainSnapshotCleanup(error: unknown, resource: unknown): never {
    snapshotCleanupFailure ??= error;
    retainedSnapshotResources.push(resource);
    closing = true;
    notifyCapacity();
    throw error;
  }
  let capacityChanged!: () => void;
  let capacity = new Promise<void>((resolve) => {
    capacityChanged = resolve;
  });
  function notifyCapacity() {
    const notify = capacityChanged;
    capacity = new Promise<void>((resolve) => {
      capacityChanged = resolve;
    });
    notify();
  }
  type Kind = 'read' | 'publish';
  type Waiting = {
    kind: Kind;
    bytes: number;
    signal?: AbortSignal;
    abort: () => void;
    resolve: (release: () => void) => void;
    reject: (error: unknown) => void;
  };
  const waiting: Waiting[] = [];
  let done: (() => void) | undefined;
  let closePromise: Promise<void> | undefined;
  function permit(kind: Kind): () => void {
    active++;
    if (kind === 'read') activeReads++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      if (kind === 'read') activeReads--;
      pump();
    };
  }
  function remove(entry: Waiting) {
    const index = waiting.indexOf(entry);
    if (index < 0) return false;
    waiting.splice(index, 1);
    queuedBytes -= entry.bytes;
    if (entry.kind === 'read') queuedReads--;
    entry.signal?.removeEventListener('abort', entry.abort);
    notifyCapacity();
    return true;
  }
  function pump() {
    while (active < 8) {
      const publisher = waiting.findIndex((entry) => entry.kind === 'publish');
      // Two active positions remain available for publication even with held read streams.
      const reader = activeReads < 6 ? waiting.findIndex((entry) => entry.kind === 'read') : -1;
      const index = publisher >= 0 && (publisherBurst < 4 || reader < 0) ? publisher : reader;
      if (index < 0) break;
      const entry = waiting[index]!;
      remove(entry);
      publisherBurst = entry.kind === 'publish' ? publisherBurst + 1 : 0;
      entry.resolve(permit(entry.kind));
    }
    notifyCapacity();
    if (!active && !waiting.length && !pendingAdmission && !snapshots) done?.();
  }
  function metadataBytes(input: ArtifactReadInput) {
    return (
      512 +
      [
        input.expectedStoreId,
        input.refId,
        input.sessionId,
        input.subjectId,
        input.scope.kind,
        input.scope.id,
        'mediaType' in input && typeof input.mediaType === 'string' ? input.mediaType : '',
      ].reduce((sum, value) => sum + value.length * 2, 0)
    );
  }
  function canEnter(kind: Kind, bytes: number) {
    return (
      (!waiting.length && active < 8 && (kind === 'publish' || activeReads < 6)) ||
      (waiting.length < 64 &&
        (kind !== 'read' || queuedReads < 32) &&
        queuedBytes + bytes <= 16 * 1024 * 1024)
    );
  }
  async function waitForCapacity(signal?: AbortSignal) {
    const changed = capacity;
    if (!signal) return changed;
    signal.throwIfAborted();
    let abort!: () => void;
    try {
      await Promise.race([
        changed,
        new Promise<never>((_, reject) => {
          abort = () => {
            reject(signal.reason);
            notifyCapacity();
          };
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        }),
      ]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  /** Overflow callers wait on one capacity generation without retaining queue tickets or copied payloads. */
  async function enter(kind: Kind, bytes: number, signal?: AbortSignal): Promise<() => void> {
    if (closing) throw new AgentError('artifact_closed');
    signal?.throwIfAborted();
    pendingAdmission++;
    try {
      while (!canEnter(kind, bytes)) {
        await waitForCapacity(signal);
        if (closing) throw new AgentError('artifact_closed');
        signal?.throwIfAborted();
      }
      if (!waiting.length && active < 8 && (kind === 'publish' || activeReads < 6))
        return permit(kind);
      const promise = new Promise<() => void>((resolve, reject) => {
        const entry: Waiting = {
          kind,
          bytes,
          signal,
          resolve,
          reject,
          abort() {
            if (!remove(entry)) return;
            reject(signal!.reason);
            pump();
          },
        };
        waiting.push(entry);
        queuedBytes += bytes;
        if (kind === 'read') queuedReads++;
        signal?.addEventListener('abort', entry.abort, { once: true });
        if (signal?.aborted) entry.abort();
      });
      pump();
      return await promise;
    } finally {
      pendingAdmission--;
      if (!active && !waiting.length && !pendingAdmission && !snapshots) done?.();
    }
  }
  async function use<T>(admission: Promise<() => void>, work: () => Promise<T>): Promise<T> {
    const release = await admission;
    try {
      return await work();
    } finally {
      release();
    }
  }
  function snapshot(content: Uint8Array): { chunks(): Iterable<Uint8Array>; close(): void } {
    if (process.platform === 'win32') {
      const temporary = createWindowsArtifactTemporary(access.profilePath);
      try {
        for (let offset = 0; offset < content.byteLength; offset += artifactChunkBytes)
          temporary.write(content.subarray(offset, offset + artifactChunkBytes));
        const sealed = temporary.sealSnapshot();
        return {
          *chunks() {
            try {
              yield* sealed.chunks();
            } catch (error) {
              if (error instanceof WindowsArtifactSnapshotCleanupUnknownError)
                retainSnapshotCleanup(error, sealed);
              throw error;
            }
          },
          close() {
            try {
              sealed.close();
            } catch (error) {
              if (error instanceof WindowsArtifactSnapshotCleanupUnknownError)
                retainSnapshotCleanup(error, sealed);
              throw error;
            }
          },
        };
      } catch (error) {
        if (error instanceof WindowsArtifactSnapshotCleanupUnknownError)
          retainSnapshotCleanup(error, temporary);
        temporary.close();
        throw error;
      }
    }
    artifactPrivateDirectory(access.profilePath);
    artifactPrivateDirectory(join(access.profilePath, 'blobs'));
    const path = join(access.profilePath, 'blobs', `.publish-${randomUUID()}`);
    const fd = openSync(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    let writerClosed = false;
    let writerCloseAttempted = false;
    let removed = false;
    let readerCloseFailure: AggregateError | undefined;
    try {
      for (let offset = 0; offset < content.byteLength; ) {
        const part = content.subarray(offset, offset + artifactChunkBytes);
        const written = writeSync(fd, part);
        if (!written) throw new AgentError('artifact_write_failed');
        offset += written;
      }
      const size = content.byteLength;
      const identity = fstatSync(fd, { bigint: true });
      writerCloseAttempted = true;
      closeSync(fd);
      writerClosed = true;
      const same = (stat: BigIntStats) =>
        stat.isFile() &&
        stat.ino === identity.ino &&
        stat.dev === identity.dev &&
        stat.size === identity.size &&
        stat.ctimeNs === identity.ctimeNs &&
        stat.mode === identity.mode;
      return {
        *chunks() {
          if (readerCloseFailure) throw readerCloseFailure;
          if (removed) throw new AgentError('artifact_closed');
          assertNoSymlinkPath(path);
          const reader = openSync(
            path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            if (!same(fstatSync(reader, { bigint: true })))
              throw new AgentError('artifact_content_mismatch');
            for (let offset = 0; offset < size; ) {
              const part = new Uint8Array(Math.min(artifactChunkBytes, size - offset));
              const count = readSync(reader, part, 0, part.byteLength, offset);
              if (!count) throw new AgentError('artifact_content_mismatch');
              offset += count;
              yield part.subarray(0, count);
            }
            if (!same(fstatSync(reader, { bigint: true })))
              throw new AgentError('artifact_content_mismatch');
          } finally {
            try {
              closeSync(reader);
            } catch (error) {
              readerCloseFailure = new AggregateError([error], 'artifact_snapshot_close_unknown');
              retainSnapshotCleanup(readerCloseFailure, { reader, path });
            }
          }
        },
        close() {
          if (readerCloseFailure) throw readerCloseFailure;
          if (removed) return;
          if (!same(lstatSync(path, { bigint: true })))
            throw new AgentError('artifact_content_mismatch');
          unlinkSync(path);
          removed = true;
        },
      };
    } catch (error) {
      if (!writerClosed) {
        if (writerCloseAttempted)
          retainSnapshotCleanup(new AggregateError([error], 'artifact_snapshot_close_unknown'), {
            fd,
            path,
          });
        writerCloseAttempted = true;
        try {
          closeSync(fd);
          writerClosed = true;
        } catch (cleanup) {
          retainSnapshotCleanup(
            new AggregateError([error, cleanup], 'artifact_snapshot_close_unknown'),
            { fd, path },
          );
        }
        unlinkSync(path);
      }
      throw error;
    }
  }

  function publishStream(
    input: ArtifactPublishInput & {
      content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
      signal?: AbortSignal;
    },
    admission?: Promise<() => void>,
    stageOnly = false,
  ): Promise<ArtifactReference> {
    const { content, signal, ...metadata } = input;
    const sealed = { ...metadata, scope: { ...metadata.scope } };
    let accepted: Promise<() => void>;
    try {
      const knownBytes = Array.isArray(content)
        ? content.reduce(
            (sum, chunk) => sum + (chunk instanceof Uint8Array ? chunk.byteLength : 0),
            0,
          )
        : 0;
      accepted = admission ?? enter('publish', metadataBytes(input) + knownBytes, signal);
    } catch (error) {
      return Promise.reject(error);
    }
    return use(accepted, async () => {
      signal?.throwIfAborted();
      if ((await options.store.getMetadata()).storeId !== sealed.expectedStoreId)
        throw new AgentError('store_identity_mismatch');
      const bytes = Array.isArray(content) && content.length === 1 ? content[0] : undefined;
      const worker = bytes instanceof Uint8Array ? fileWork() : undefined;
      const blob =
        worker && bytes instanceof Uint8Array
          ? await worker(
              { kind: 'publish-artifact', profilePath: access.profilePath, content: bytes },
              signal,
            )
          : await publishPhysicalArtifact(access.profilePath, content, signal);
      signal?.throwIfAborted();
      if (stageOnly)
        return {
          id: sealed.refId,
          scope: sealed.scope,
          sessionId: sealed.sessionId,
          storeId: sealed.expectedStoreId,
          subjectId: sealed.subjectId,
          mediaType: sealed.mediaType,
          hash: blob.hash,
          size: blob.size,
        };
      return options.store.registerArtifact({ ...sealed, ...blob });
    });
  }
  const partsFor = (ref: ArtifactReference, storeId: string) =>
    options.store.getModelBodyParts({
      expectedStoreId: storeId,
      sessionId: ref.sessionId,
      subjectId: ref.subjectId,
      scope: ref.scope,
      refId: ref.id,
      hash: ref.hash,
    });
  async function* archivedBody(ref: ArtifactReference, storeId: string, signal?: AbortSignal) {
    const parts = archivedModelBodyId.test(ref.id) ? await partsFor(ref, storeId) : undefined;
    signal?.throwIfAborted();
    if (parts?.length) {
      yield* streamModelBody(access.profilePath, ref.hash, ref.size, parts, signal);
      return;
    }
    yield* readPublishedArtifactChunksAsync(access.profilePath, ref.hash, ref.size, signal);
  }
  async function readBody(ref: ArtifactReference, storeId: string, signal?: AbortSignal) {
    const parts = archivedModelBodyId.test(ref.id) ? await partsFor(ref, storeId) : undefined;
    signal?.throwIfAborted();
    const worker = fileWork();
    if (worker)
      return worker(
        {
          kind: 'read-artifact',
          profilePath: access.profilePath,
          hash: ref.hash,
          size: ref.size,
          parts,
        },
        signal,
      );
    if (!parts?.length)
      return readPublishedArtifactAsync(access.profilePath, ref.hash, ref.size, signal);
    const chunks: Uint8Array[] = [];
    for await (const chunk of streamModelBody(
      access.profilePath,
      ref.hash,
      ref.size,
      parts,
      signal,
    ))
      chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  function publishBytes(input: ArtifactPublishInput & { content: Uint8Array }, stageOnly: boolean) {
    if (!(input.content instanceof Uint8Array))
      return Promise.reject(new AgentError('artifact_content_invalid'));
    try {
      input.signal?.throwIfAborted();
      if (closing) throw new AgentError('artifact_closed');
      const { content: originalContent, ...metadata } = input;
      const sealed = { ...metadata, scope: { ...metadata.scope } };
      const bytes = metadataBytes(sealed) + originalContent.byteLength;
      if (!canEnter('publish', bytes)) {
        const spool = snapshot(originalContent);
        snapshots++;
        const admission = enter('publish', metadataBytes(sealed), input.signal);
        return publishStream({ ...sealed, content: spool.chunks() }, admission, stageOnly).finally(
          () => {
            try {
              spool.close();
            } finally {
              snapshots--;
              pump();
            }
          },
        );
      }
      const admission = enter('publish', bytes, input.signal);
      let content: Uint8Array;
      try {
        content = Uint8Array.from(originalContent);
      } catch (error) {
        void admission.then(
          (release) => release(),
          () => {},
        );
        return Promise.reject(error);
      }
      return publishStream({ ...sealed, content: [content] }, admission, stageOnly);
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return {
    resourceRootUri: pathToFileURL(access.profilePath).href,
    ensureFileAddress(hash, name) {
      checkArtifactAddress(access.profilePath, hash, artifactRelativePath(hash, name), true);
    },
    compactModelBodies: options.compactModelBodies,
    publishModelBody(input) {
      const { content, images, signal, ...metadata } = input;
      if (
        !archivedModelBodyId.test(metadata.refId) ||
        metadata.mediaType !== 'application/json' ||
        metadata.scope.kind !== 'session' ||
        metadata.scope.id !== metadata.sessionId
      )
        return Promise.reject(new AgentError('model_body_archive_invalid'));
      const sealed = { ...metadata, scope: { ...metadata.scope } };
      return use(enter('publish', metadataBytes(sealed) + content.byteLength, signal), async () => {
        if ((await options.store.getMetadata()).storeId !== sealed.expectedStoreId)
          throw new AgentError('store_identity_mismatch');
        const worker = fileWork();
        const blob = worker
          ? await worker(
              {
                kind: 'publish-model-body',
                profilePath: access.profilePath,
                content,
                images,
                compress: options.compactModelBodies,
              },
              signal,
            )
          : await publishModelBodyParts(
              access.profilePath,
              content,
              images,
              signal,
              options.compactModelBodies,
            );
        signal?.throwIfAborted();
        try {
          return await options.store.registerArtifact({ ...sealed, ...blob });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'SQLITE_FULL')
            throw new AgentError('model_body_storage_full');
          throw error;
        }
      });
    },
    publish(input) {
      return publishBytes(input, false);
    },
    stageFinalFile(input) {
      return publishBytes(input, true);
    },
    publishStream(input) {
      return publishStream(input);
    },
    async read(input) {
      const { signal, ...request } = input;
      const sealed = { ...request, scope: { ...request.scope } };
      return use(enter('read', metadataBytes(sealed), signal), async () => {
        signal?.throwIfAborted();
        const ref = await options.store.getArtifactReference(sealed);
        signal?.throwIfAborted();
        if (!ref) throw new AgentError('artifact_reference_not_found');
        return readBody(ref, input.expectedStoreId, signal);
      });
    },
    async readReference(input, reader = options.store) {
      const expectedStoreId = input.expectedStoreId;
      const reference = { ...input.reference, scope: { ...input.reference.scope } };
      const signal = input.signal;
      return use(
        enter(
          'read',
          metadataBytes({
            expectedStoreId,
            refId: reference.id,
            sessionId: reference.sessionId,
            subjectId: reference.subjectId,
            scope: reference.scope,
          }),
          signal,
        ),
        async () => {
          signal?.throwIfAborted();
          const original = await reader.getArtifactReference({
            expectedStoreId,
            sessionId: reference.sessionId,
            subjectId: reference.subjectId,
            refId: reference.id,
            scope: reference.scope,
          });
          signal?.throwIfAborted();
          if (
            !original ||
            canonicalJson(original as unknown as Json) !==
              canonicalJson(reference as unknown as Json)
          )
            throw new AgentError('artifact_reference_mismatch');
          return readBody(original, expectedStoreId, signal);
        },
      );
    },
    async readModelOutputChain({ expectedStoreId, output, signal }, reader = options.store) {
      const head = output.head;
      if ((!options.runFileWorkers && output.complete) || head.scope.kind !== 'execution')
        return null;
      return use(enter('read', 1024, signal), async () => {
        signal?.throwIfAborted();
        const candidates = await reader.readModelOutputIndex({
          expectedStoreId,
          sessionId: head.sessionId,
          subjectId: head.subjectId,
          executionId: head.scope.id,
          headId: head.id,
        });
        signal?.throwIfAborted();
        if (!candidates) return null;
        const worker = fileWork();
        if (worker)
          return worker(
            { kind: 'read-model-output', profilePath: access.profilePath, output, candidates },
            signal,
          );
        return readIndexedModelOutput(
          output,
          candidates,
          (reference) =>
            readPublishedArtifactAsync(access.profilePath, reference.hash, reference.size, signal),
          signal,
        );
      });
    },
    async *readStream(input) {
      const { signal, ...request } = input;
      const sealed = { ...request, scope: { ...request.scope } };
      const release = await enter('read', metadataBytes(sealed), signal);
      try {
        signal?.throwIfAborted();
        const ref = await options.store.getArtifactReference(sealed);
        signal?.throwIfAborted();
        if (!ref) throw new AgentError('artifact_reference_not_found');
        for await (const chunk of archivedBody(ref, input.expectedStoreId, signal)) {
          signal?.throwIfAborted();
          yield chunk;
        }
      } finally {
        release();
      }
    },
    close() {
      if (!closePromise) {
        closing = true;
        notifyCapacity();
        closePromise = (async () => {
          if (active || waiting.length || pendingAdmission || snapshots)
            await new Promise<void>((resolve) => {
              done = resolve;
            });
          if (snapshotCleanupFailure)
            throw new AggregateError(
              [snapshotCleanupFailure],
              'artifact_snapshot_cleanup_unconfirmed',
            );
          access.lock.release();
        })();
      }
      return closePromise;
    },
  };
}
