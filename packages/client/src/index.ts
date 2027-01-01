import type { ClientOptions } from './client/contracts';
import { AgentClient as AgentClientCore } from './client/core';

export type AgentClient = Pick<
  AgentClientCore,
  | 'editInline'
  | 'traceExtensions'
  | 'serverInfo'
  | 'lastAppliedCursor'
  | 'hasCommittedEventHost'
  | 'connect'
  | 'verifyConnection'
  | 'getConfiguration'
  | 'getHostMutation'
  | 'getModelSettings'
  | 'updateModelSettings'
  | 'getWebSearchSettings'
  | 'saveWebSearchSettings'
  | 'testWebSearch'
  | 'getUserMcpSettings'
  | 'updateUserMcpSettings'
  | 'getUserMcpOperation'
  | 'cancelUserMcpOperation'
  | 'listUserMcpTools'
  | 'getProviderSettings'
  | 'discoverProviderSettings'
  | 'updateProviderSettings'
  | 'patchConfiguration'
  | 'repairConfiguration'
  | 'putCredential'
  | 'revokeCredential'
  | 'getPermissionMode'
  | 'getWorkspaceTrust'
  | 'getSelectionPermissions'
  | 'setPermissionMode'
  | 'setWorkspaceTrust'
  | 'listPermissionGrants'
  | 'listAllPermissionGrants'
  | 'clearPermissionGrants'
  | 'getPermissionMutation'
  | 'getWorkspace'
  | 'createWorkspace'
  | 'removeWorkspace'
  | 'getWorkspaceRemoval'
  | 'createSession'
  | 'resumeRun'
  | 'recoverSession'
  | 'reconcileSession'
  | 'reconcileSessionState'
  | 'reconcileJob'
  | 'resumeJobReport'
  | 'listOutputLibrary'
  | 'removeOutputLibraryFile'
  | 'queryOutputFiles'
  | 'renderLocalPdfSnapshot'
  | 'renderOutputPdfPage'
  | 'resolveOutputFile'
  | 'retryOutputCollection'
  | 'prepareInputFromOutput'
  | 'prepareWorkingInputs'
  | 'readOutputFileStream'
  | 'readInputFileStream'
  | 'uploadInputFile'
  | 'getInputFileImport'
  | 'releaseInputFileImport'
  | 'uploadInputImage'
  | 'startRun'
  | 'cancelCommand'
  | 'cancelRun'
  | 'cancelExecution'
  | 'cancelSession'
  | 'getView'
  | 'getSessionExecutionRoot'
  | 'getSessionState'
  | 'getPluginReadiness'
  | 'readUserSkillDocument'
  | 'listUserSkills'
  | 'listSkills'
  | 'listAllSkills'
  | 'getHostStatus'
  | 'beginSessionExport'
  | 'readSessionExportPage'
  | 'readSessionExportText'
  | 'verifySessionExport'
  | 'exportSession'
  | 'getContextEstimate'
  | 'getContext'
  | 'rewind'
  | 'compressContext'
  | 'resetCompressionContext'
  | 'forkSession'
  | 'renameSession'
  | 'deleteSession'
  | 'includeResult'
  | 'steer'
  | 'followUp'
  | 'listPendingInputs'
  | 'getPendingInputQueue'
  | 'withdrawPendingInput'
  | 'reorderPendingInputs'
  | 'listInteractions'
  | 'getInteraction'
  | 'answerInteraction'
  | 'getCommand'
  | 'getRun'
  | 'getExecution'
  | 'openTrajectory'
  | 'readTrajectoryEvents'
  | 'openTrajectoryEvidence'
  | 'readTrajectoryEvidenceChunk'
  | 'closeTrajectoryEvidence'
  | 'listSessionLogs'
  | 'listModelInputs'
  | 'getModelInput'
  | 'getWebSearchEvidence'
  | 'getModelOutput'
  | 'listExecutionOutput'
  | 'listMessages'
  | 'readMessageText'
  | 'listSessionHistoryEntries'
  | 'readConversationWindow'
  | 'listMessageChanges'
  | 'listBackgroundExecutions'
  | 'listAllBackgroundExecutions'
  | 'listWorkspaceDirectory'
  | 'listSessionDirectory'
  | 'listAllWorkspaces'
  | 'listAllSessionDirectory'
  | 'listAllSessions'
  | 'listWorkspaces'
  | 'listSessions'
  | 'readArtifact'
  | 'readInteractionAttachment'
  | 'listFileCheckpoints'
  | 'getFileCheckpoint'
  | 'getFileRestoreStatus'
  | 'getFileCheckpointRecoveryBoundary'
  | 'listExtensions'
  | 'queryExtension'
  | 'invokeExtension'
  | 'observe'
  | 'disposeNetwork'
>;
export const AgentClient: {
  new (...args: ConstructorParameters<typeof AgentClientCore>): AgentClient;
  readonly prototype: AgentClient;
} = AgentClientCore;

export type {
  TrajectoryEvent,
  TrajectoryEvidenceRef,
  TrajectoryPage,
  TrajectoryReadRequest,
  TrajectoryScope,
  TrajectorySnapshot,
} from '@kite-ai/trajectory';
export {
  type ApprovalOptionView,
  approvalPolicy,
  isWorkspaceShellPrefixGrant,
  mcpApprovalIdentity,
  readApprovalOptions,
  visibleApprovalCards,
} from './approval-options';
export { isChildTaskReadGrant } from './child-task-read-grant';
export { ClientError } from './client-error';
export { type CallerCommandRequest, canonicalCallerCommandRequest } from './command-request';
export { validateRequest } from './decode';
export { ExecutionOutputPages } from './execution-output';
export { forkSourceUpperSeq, validForkNamespaceReport } from './fork-receipt';
export type * from './generated/api';
export {
  createServiceLifecycleClient,
  ServiceLifecycleClient,
  type ServiceLifecycleClientOptions,
} from './lifecycle';
export {
  decodeMcpToolsPage,
  decodeMcpToolsSnapshots,
  type McpToolMetadata,
  type McpToolsBinding,
  type McpToolsContentRef,
  type McpToolsEntry,
  type McpToolsOrigin,
  type McpToolsPage,
  type McpToolsSnapshot,
  type McpToolsSnapshots,
  readMcpToolDescriptor,
} from './mcp-tools';
export { canonicalModelBody, verifyModelInputSnapshot } from './model-input';
export { verifyModelOutputSnapshot } from './model-output';
export type { OrdinaryCommandApplication } from './ordinary-command';
export { assertCurrentOrdinaryReceipt, readOrdinaryCommandApplication } from './ordinary-command';
export type { SessionExportFrame, SessionExportSection } from './session-export';
export {
  type SkillCatalogueVerificationOptions,
  verifySkillCataloguePage,
  verifyUserSkillCataloguePage,
  verifyUserSkillDocument,
} from './skill-catalogue';
export { estimateSnapshotBytes } from './snapshot-size';
export { parseCursorSequence, validateCursorBounds } from './sse';
export { TraceExtensionClient } from './trace-extensions';
export { type TrajectorySource, verifyTrajectorySnapshot } from './trajectory';
export {
  createTrajectoryBundle,
  type LocalTrajectoryBundle,
  openTrajectoryBundle,
  type TrajectoryBundleBudgets,
  type TrajectoryBundleDirectory,
  type TrajectoryBundleFrame,
} from './trajectory-bundle';
export { readTrajectoryEvidence, type TrajectoryEvidenceSource } from './trajectory-evidence';
export {
  TrajectoryReplayController,
  type TrajectoryReplayMode,
  type TrajectoryReplaySource,
  type TrajectoryReplayState,
} from './trajectory-replay';

export function createClient(options: ClientOptions): AgentClient {
  return new AgentClient(options);
}

export {
  type AppliedCursor,
  type AttachmentReader,
  type ClientOptions,
  type ConnectionExpectation,
  canonicalConfigurationRequest,
  decodeJobReconcileCommand,
  decodeJobReportResumeCommand,
  decodeRunResumeCommand,
  decodeSessionRecoveryCommand,
  type InteractionAttachment,
  type Json,
  type ObserveOptions,
} from './client/contracts';
export { interactionAttachment, requiresInteractionAttachment } from './interaction-attachment';
export * from './mcp-management';
