import { isArtifactAddress } from './artifact-port';
import type { InputFileImport } from './storage/input-file-imports';
import type { ArtifactReference, InputFileReference } from './storage/types';

export interface WorkingInputScope {
  expectedStoreId: string;
  sessionId: string;
  subjectId: string;
  commandId: string;
  importId: string;
  /** Trusted preparation owner only while the new worktree is provisional. */
  startupWorktreeOwnerId?: string;
}
export interface WorkingInputRoot {
  rootUri: string;
  identity: WorkingInputRecord['rootIdentity'] | null;
}
export interface WorkingInputRecord {
  commandId: string;
  importId: string;
  inputRefId: string;
  workingRelativePath: string;
  workspaceRootUri: string;
  resourceRootUri: string;
  state: 'ready' | 'bound';
  rootIdentity: { device: string; inode: string };
  fileIdentity: { device: string; inode: string };
}
export const workingInputNamespace = 'builtin.files';
export const workingInputRecordType = 'builtin.files.input-preparation';
export const workingInputRecordVersion = 1;
export function workingInputRecordKey({
  commandId,
  importId,
}: Pick<WorkingInputScope, 'commandId' | 'importId'>): string {
  return `input-preparation/${commandId}/${importId}`;
}

function isFileIdentity(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { device, inode } = value as Partial<WorkingInputRecord['fileIdentity']>;
  return (
    Object.keys(value).length === 2 &&
    typeof device === 'string' &&
    /^\d+$/.test(device) &&
    typeof inode === 'string' &&
    /^\d+$/.test(inode)
  );
}

/** Shape of the existing host-only record. Original owner and binding require separate proof. */
export function isWorkingInputRecord(value: unknown): value is WorkingInputRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Partial<WorkingInputRecord>;
  const validId = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
  const hash =
    typeof record.workingRelativePath === 'string'
      ? /^blobs\/[a-f0-9]{2}\/([a-f0-9]{64})(?:\.[^/]+)?$/.exec(record.workingRelativePath)?.[1]
      : undefined;
  return (
    Object.keys(value).length === 9 &&
    validId(record.commandId) &&
    validId(record.importId) &&
    record.inputRefId === `input-file-${record.importId}` &&
    !!hash &&
    isArtifactAddress(record.workingRelativePath!, hash) &&
    typeof record.resourceRootUri === 'string' &&
    URL.canParse(record.resourceRootUri) &&
    new URL(record.resourceRootUri).protocol === 'file:' &&
    typeof record.workspaceRootUri === 'string' &&
    URL.canParse(record.workspaceRootUri) &&
    new URL(record.workspaceRootUri).protocol === 'file:' &&
    (record.state === 'ready' || record.state === 'bound') &&
    isFileIdentity(record.rootIdentity) &&
    isFileIdentity(record.fileIdentity)
  );
}

export function isWorkingInputPreparation(
  row: {
    extensionId: string;
    contentType: string;
    contentVersion: number;
    originStoreId: string | null;
    forkProvenance: unknown;
    key: string;
  },
  value: unknown,
  expectedStoreId: string,
): boolean {
  return (
    row.extensionId === workingInputNamespace &&
    row.contentType === workingInputRecordType &&
    row.contentVersion === workingInputRecordVersion &&
    row.originStoreId === expectedStoreId &&
    row.forkProvenance === null &&
    isWorkingInputRecord(value) &&
    row.key === workingInputRecordKey(value)
  );
}

export interface WorkingInputAttachment {
  imported: InputFileImport;
  working: WorkingInputRecord;
  contextSelectionId: string;
}

export interface StartupWorkingInput {
  record: WorkingInputRecord | null;
  relativePath: string;
  reference: ArtifactReference;
}

export interface BoundInputFile {
  imported: InputFileImport;
  working: WorkingInputRecord | null;
}

export interface WorkingInputFilesPort {
  inspect(input: {
    rootUri: string;
    relativePath: string;
    reference: ArtifactReference;
    existing: WorkingInputRecord | null;
    signal?: AbortSignal;
  }): Promise<Pick<WorkingInputRecord, 'rootIdentity' | 'fileIdentity'>>;
}
export interface PrepareWorkingInputsRequest {
  expectedStoreId: string;
  targetSessionId: string;
  subjectId: string;
  commandId: string;
  files: readonly InputFileReference[];
  signal?: AbortSignal;
}
