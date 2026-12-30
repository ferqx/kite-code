import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { ArtifactReference } from './storage/types';

export interface OutputDirectoryIdentity {
  path: string;
  canonical: string;
  device: string;
  inode: string;
  mode: string;
  digest: string | null;
}

export interface PreparedShellOutputDirectory {
  env: Readonly<Record<string, string>>;
  cleanupTransferred: true;
  /** The process needs private input files that cannot be reused by a replacement launch. */
  privateInputs?: true;
  /** Ephemeral host input for the fixed publisher only. Never persist as a Job reference. */
  documentBasesForPublish?: readonly string[];
  /** Existing allocation for another process of this same live Shell Job. */
  outputIdentity?: OutputDirectoryIdentity;
  documentOrigin?: { root: string; path: string; replyKeys?: string[] };
  /** Call after the original producer's process and durable terminal result are confirmed. */
  discardAfterFailedProducer?: () => Promise<void>;
}

export interface OutputFileTarget {
  storeId: string;
  sessionId: string;
  fileId: string;
  locator: { kind: 'delivery'; key: string };
}
export interface OutputFileSummary extends OutputFileTarget {
  ownerRunId: string;
  name: string;
  mediaType: string;
  size: string;
  publishedAt: string;
  /** Display grouping for a proven session-relative delivery path. */
  pathKey?: string;
  /** Scoped workspace link hints. Neither a filesystem path nor an access grant. */
  replyKeys?: string[];
  /** Verified link destinations scoped to the original assistant message. */
  replyTargetKeys?: string[];
  /** Exact Job output link, scoped like replyKeys and derived only on desktop click. */
  stagingKey?: string;
  /** SHA-256 of the saved artifact, included on request. */
  contentHash?: string;
}
export interface OutputFilesPage {
  scope: { storeId: string; sessionId: string };
  revision: string;
  items: OutputFileSummary[];
  collections: Array<{
    collectionId: string;
    revision: string;
    ownerRunId: string;
    state: 'pending' | 'failed' | 'ready';
    expectedCount: number | null;
    publishedCount: number;
    errorCode?: string;
    retryUntil?: string;
  }>;
  nextCursor?: string;
  nextCollectionCursor?: string;
}
/** A verified first page for one source of a Run in the conversation window. */
export interface ConversationOutputPage {
  turnRunId: string;
  sessionId: string;
  runId: string;
  child?: { carrierExecutionId: string; name: string };
  items: OutputFileSummary[];
  nextCursor?: string;
}
// Ephemeral host identity, independent of path spelling and file contents.
export function fileObjectKey({ device, inode }: { device: string; inode: string }) {
  return createHash('sha256')
    .update(JSON.stringify([device, inode]))
    .digest('hex');
}

/** Inclusive epoch milliseconds, supplied by the host for ordinary final-reply links. */
export interface FileChangeWindow {
  fromMs: number;
  throughMs: number;
}

export interface FinalFileGuard {
  workspaceId: string;
  epoch: string;
  trust: string;
  revision: string;
  defaultRevision: string;
}

export interface FinalFileBatch {
  guard: FinalFileGuard;
  records: (OutputFileRecord & { revisionKey: string })[];
}

export interface OutputFileRecord {
  finalMessageId?: string;
  replyTargetKeys?: string[];
  fileId: string;
  replyKeys?: string[];
  /** Original image-tool delivery, displayed in the transcript instead of file lists. */
  generatedImage?: true;
  collectionId: string | null;
  sourceRunId: string;
  sourceExecutionId: string;
  name: string;
  relativePath: string;
  mediaType: string;
  size: string;
  reference: ArtifactReference;
  publishedAt: string;
}
export interface OutputSourceIdentity {
  device: string;
  inode: string;
  size: string;
  mtimeNs: string;
  ctimeNs: string;
}
export interface ExpectedOutputFile {
  relativePath: string;
  sourceIdentity: OutputSourceIdentity;
}
export interface OutputCollection {
  id: string;
  key: string;
  revision: string;
  source: {
    storeId: string;
    sessionId: string;
    subjectId: string;
    runId: string;
    runOriginSeq: string;
    producerExecutionId: string;
    producerToolExecutionId: string;
    producerResultRevision: string | null;
  };
  allocation: {
    identity: OutputDirectoryIdentity;
    outputIdentity: OutputDirectoryIdentity;
    outputRelativePath: 'out';
  };
  state: 'allocated' | 'pending' | 'ready' | 'failed';
  attempt: number;
  /** Private root Stop boundary; only explicit collector retry may advance it. */
  dispatchRootWorkSeq?: string;
  startCommandId: string | null;
  collectorExecutionId: string | null;
  expectedFiles: ExpectedOutputFile[] | null;
  publishedCount: number;
  errorCode: string | null;
  errors: Array<{ relativePath?: string; code: string }>;
  retryUntil: string | null;
  /** Private retention deadline, independent of whether retry is permitted. */
  cleanupAfter?: string;
}
export interface OutputScope {
  expectedStoreId: string;
  sessionId: string;
  subjectId: string;
}
export interface OutputFilesQuery extends OutputScope {
  /** Dedicated export listing. The ordinary output list excludes inline images. */
  generatedImagesOnly?: boolean;
  includePathKey?: boolean;
  includeReplyKeys?: boolean;
  includeStagingKey?: boolean;
  includeContentHash?: boolean;
  runId?: string;
  beforeKey?: string;
  collectionBeforeKey?: string;
  limit?: number;
}
export type OutputLibraryCategory =
  | 'all'
  | 'documents'
  | 'spreadsheets'
  | 'presentations'
  | 'images'
  | 'other';
export interface OutputLibraryQuery {
  /** Private storage accounting only. Public library listings omit hashes. */
  includeContentHash?: boolean;
  expectedStoreId: string;
  subjectId: string;
  search?: string;
  category?: OutputLibraryCategory;
  before?: [publishedAt: string, sessionId: string, key: string];
}
export interface OutputLibraryPage {
  storeId: string;
  items: Array<OutputFileSummary & { rootSessionId: string; sessionTitle: string }>;
  next?: NonNullable<OutputLibraryQuery['before']>;
}
export const outputCollectionLimits = Object.freeze({
  files: 100,
  entries: 1000,
  depth: 8,
  fileBytes: 256 * 1024 * 1024,
  batchBytes: 1024 * 1024 * 1024,
});
export type OutputCollectionMutation =
  | { kind: 'bind'; collectionId: string; attempt: number }
  | {
      kind: 'freeze';
      collectionId: string;
      expectedRevision: string;
      entries: ExpectedOutputFile[];
    }
  | { kind: 'commit'; collectionId: string; relativePath: string; reference: ArtifactReference }
  | {
      kind: 'settle';
      collectionId: string;
      expectedRevision: string;
      errors: OutputCollection['errors'];
    };

export function outputMediaType(path: string) {
  return (
    (
      {
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        '.pdf': 'application/pdf',
        '.txt': 'text/plain',
        '.md': 'text/markdown',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.csv': 'text/csv',
      } as Record<string, string>
    )[extname(path).toLowerCase()] ?? 'application/octet-stream'
  );
}
