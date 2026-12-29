import type { DecodedModelOutput, ModelOutputReference } from './model-output';
import type { Store } from './storage/port';
import { AgentError, type ArtifactReference, type ArtifactScope } from './storage/types';

// Immutable bytes always have the bare hash address. A suffix is presentation only.
export function artifactRelativePath(hash: string, name?: string): string {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new AgentError('artifact_hash_invalid');
  const base = `blobs/${hash.slice(0, 2)}/${hash}`;
  if (!name || process.platform === 'win32') return base;
  const dot = name.lastIndexOf('.');
  const suffix = name.slice(dot + 1);
  if (
    dot <= 0 ||
    !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]*$/u.test(suffix) ||
    Buffer.byteLength(suffix.normalize('NFD')) > 180
  )
    return base;
  return `${base}.${suffix}`;
}

export function isArtifactAddress(path: string, hash: string): boolean {
  const base = artifactRelativePath(hash);
  return (
    path === base || (path.startsWith(base + '.') && artifactRelativePath(hash, path) === path)
  );
}

export interface ArtifactReadInput {
  expectedStoreId: string;
  refId: string;
  sessionId: string;
  subjectId: string;
  scope: ArtifactScope;
  signal?: AbortSignal;
}
export interface ArtifactReferenceReadInput {
  expectedStoreId: string;
  reference: ArtifactReference;
  signal?: AbortSignal;
}
/** Host I/O port; the core imports no filesystem implementation. */
export interface ArtifactContentStore {
  readonly resourceRootUri?: string;
  ensureFileAddress?(hash: string, name: string): void;
  /** Prepare immutable bytes only. No readable session reference until finishRun. */
  stageFinalFile?(
    input: ArtifactReadInput & { content: Uint8Array; mediaType: string },
  ): Promise<ArtifactReference>;
  readonly compactModelBodies?: boolean;
  /** Optional host streaming transport, with the same publication and cancellation guarantees. */
  publishStream?(
    input: ArtifactReadInput & {
      content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
      mediaType: string;
    },
  ): Promise<ArtifactReference>;
  /** Internal lossless backing for private bodies with a large immutable request history. */
  publishModelBody?(
    input: ArtifactReadInput & { content: Buffer; mediaType: string; images: readonly string[] },
  ): Promise<ArtifactReference>;
  publish(
    input: ArtifactReadInput & { content: Uint8Array; mediaType: string },
  ): Promise<ArtifactReference>;
  read(input: ArtifactReadInput): Promise<Uint8Array>;
  /** Successful EOF verifies full bytes; partial consumption is not a complete file. */
  readStream?(input: ArtifactReadInput): AsyncIterable<Uint8Array>;
  /** Fresh scope lookup must match the complete original reference before verified full-body I/O. */
  readReference?(
    input: ArtifactReferenceReadInput,
    reader?: Pick<Store, 'getArtifactReference'>,
  ): Promise<Uint8Array>;
  /** A bounded registry batch for an already verified output descriptor, including a live prefix. */
  readModelOutputChain?(
    input: {
      expectedStoreId: string;
      output: ModelOutputReference;
      signal?: AbortSignal;
    },
    reader?: Pick<Store, 'readModelOutputIndex'>,
  ): Promise<DecodedModelOutput | null>;
  close(): Promise<void>;
}
