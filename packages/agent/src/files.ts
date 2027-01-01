import { executionArtifactId } from './extensions/artifact-id';

export { type FileChangeWindow, fileObjectKey } from './output-files';
export { privateName as privateProjectName } from './tools/private-file-name';
/** Explicit Workspace file capabilities; importing this entry does not open files. */

export {
  type CheckpointSource,
  createFileCheckpointing,
  createScopedFileCheckpointing,
  type FileCheckpoint,
  type FileCheckpointBoundary,
  type FileCheckpointCaptureProof,
  type FileCheckpointOptions,
  type FileCheckpointPreview,
  type FileCheckpointReadContext,
  type FileCheckpointRecord,
  type FileCheckpointRecoveryBoundary,
  type FileCheckpointRestoreJournal,
  type FileCheckpointSelectedLineage,
} from './business/file-checkpoints';
export { filesNativeAssets } from './files-native-binding';
export { imageGenerationExtensionId, imageGenerationToolId } from './generated-image';
export { captureSystemTemporaryRoots, temporaryTarget } from './permissions/temporary-paths';
export { pdfAssets, readCachedPdf } from './tools/documents/pdf';
export { withExternalFileReads } from './tools/external-file-reads';
export {
  createWorkspaceFiles,
  type FileBaseline,
  type FileByteSnapshot,
  type FileChangePreview,
  type FileEntry,
  type FileIdentity,
  type FileRemoval,
  type FileSearchInput,
  type FileSearchMatch,
  type FileSearchResult,
  type FileSnapshot,
  type WorkspaceFiles,
} from './tools/files';
export { fileReadRange, selectTextWindow } from './tools/files/text-window';
export { createFileToolBehaviors } from './tools/files-approval';
export { fileChangePreviewCounts } from './tools/files-diff';
export type { FileMutationCapture } from './tools/files-tools';
export { createFileReadResult, createFileTools, fileEditBatchTarget } from './tools/files-tools';
export { withFullAccessFiles } from './tools/full-access-files';
export {
  createImageGenerationExtension,
  type ImageGenerationPort,
} from './tools/images/generation';
export { imageAssets } from './tools/images/processor';
export { createImageFileReads } from './tools/images/reader';
export { createViewImagesTool } from './tools/images/tool';
export { withInputFileReads } from './tools/input-files';
export { createWorkingInputFiles } from './tools/input-working-files';
export { type EditablePlanFile, withPlanFileTools } from './tools/plan-files';
export {
  isManagedWorkingFilePath,
  isSessionOutputName,
  isSessionOutputPath,
} from './tools/session-output-path';
export function filePreimageId(storeId: string, sessionId: string, executionId: string) {
  return executionArtifactId(
    storeId,
    sessionId,
    executionId,
    'builtin.files',
    'files.checkpoint.preimage',
  );
}
