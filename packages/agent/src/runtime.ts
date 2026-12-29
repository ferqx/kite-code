import type { RuntimeOptions } from './runtime/contracts';
import { AgentRuntime as AgentRuntimeCore } from './runtime/core';

export type AgentRuntime = Pick<
  AgentRuntimeCore,
  | 'supportsSelectedSkills'
  | 'supportsInputImages'
  | 'supportsInputFiles'
  | 'supportsArtifactStreams'
  | 'supportsExtensionInputs'
  | 'getLifecycleState'
  | 'tryBeginShutdown'
  | 'queryOutputFiles'
  | 'listOutputLibrary'
  | 'removeOutputLibraryFile'
  | 'resolveOutputFile'
  | 'retryOutputCollection'
  | 'prepareOutputCollection'
  | 'requiredProjectRevision'
  | 'allocateShellOutput'
  | 'mutateShellOutput'
  | 'getOutputCollectorAuthorization'
  | 'verifyOutputCollectionAction'
  | 'publishShellOutput'
  | 'claimAutomaticSessionTitle'
  | 'openAutomaticSessionTitle'
  | 'automaticSessionTitleResourcesStopped'
  | 'retainAutomaticSessionTitleCleanup'
  | 'disposeAutomaticSessionTitleConfiguration'
  | 'runInternalModel'
  | 'createWorkspace'
  | 'getMetadata'
  | 'readLatestBusinessModelPreference'
  | 'readFirstSessionRun'
  | 'readSessionExportText'
  | 'beginSessionExport'
  | 'readSessionExportPage'
  | 'verifySessionExport'
  | 'listModelInputs'
  | 'readModelInput'
  | 'readTrajectoryEvidence'
  | 'readExecutionEvidence'
  | 'readWebSearchEvidence'
  | 'publishWebSearchEvidence'
  | 'readModelOutput'
  | 'uploadInputFile'
  | 'prepareInputFromOutput'
  | 'prepareWorkingInputs'
  | 'getInputFileImport'
  | 'projectModelInputFileContent'
  | 'resolveInputFile'
  | 'resolveWorkingInputFile'
  | 'selectedWorkingInputs'
  | 'releaseInputFileImport'
  | 'uploadInputImage'
  | 'listSelectedImageSources'
  | 'readSelectedImageMembers'
  | 'readArtifact'
  | 'readArtifactStream'
  | 'beginHostMutation'
  | 'finishHostMutation'
  | 'readHostControl'
  | 'listPermissionGrants'
  | 'clearPermissionGrants'
  | 'getHostMutation'
  | 'getInteraction'
  | 'listInteractions'
  | 'listPendingInputs'
  | 'getPendingInputQueue'
  | 'withdrawPendingInput'
  | 'reorderPendingInputs'
  | 'readOriginalRunSelection'
  | 'readOriginalAgentReport'
  | 'getSelectedContext'
  | 'readContextEstimate'
  | 'getCompressionOrigin'
  | 'selectContext'
  | 'compressContext'
  | 'resetCompressionContext'
  | 'renameSession'
  | 'deleteSession'
  | 'removeWorkspace'
  | 'getWorkspaceRemoval'
  | 'getMessageOrigin'
  | 'forkSession'
  | 'includeResult'
  | 'answerInteraction'
  | 'getWorkspace'
  | 'listSessionExecutionRoots'
  | 'getSessionExecutionRoot'
  | 'getSessionExecutionRootPreparation'
  | 'prepareSessionExecutionRoot'
  | 'listWorkspaces'
  | 'createSession'
  | 'sessionProjectInstructions'
  | 'reserveStartupWorktree'
  | 'getStartupWorktree'
  | 'listStartupWorktrees'
  | 'hasWorktreeCreation'
  | 'admitStartupWorktree'
  | 'advanceStartupWorktree'
  | 'commitStartupWorktree'
  | 'cancelStartupWorktree'
  | 'cleanupStartupWorktreeWorkingInputs'
  | 'listBackgroundExecutions'
  | 'listSessionDirectory'
  | 'listWorkspaceDirectory'
  | 'listSessions'
  | 'getCommand'
  | 'getRun'
  | 'readRunExtensionRecord'
  | 'getExecution'
  | 'listExecutionOutput'
  | 'listMessages'
  | 'listMessageChanges'
  | 'readConversationWindow'
  | 'getChanges'
  | 'getEventWatermark'
  | 'getView'
  | 'getSessionState'
  | 'listSessionHistoryEntries'
  | 'getSession'
  | 'readWorkEligibility'
  | 'getExtensionCatalogue'
  | 'queryExtension'
  | 'startDesktopRecovery'
  | 'reconcileSession'
  | 'recoverSession'
  | 'resumeRun'
  | 'reconcileJob'
  | 'resumeJobReport'
  | 'submitCommand'
  | 'invokeActionFromTool'
  | 'cancelCommand'
  | 'cancelRun'
  | 'cancelExecution'
  | 'cancelSession'
  | 'waitForCommand'
  | 'close'
>;
export const AgentRuntime: {
  new (...args: ConstructorParameters<typeof AgentRuntimeCore>): AgentRuntime;
  readonly prototype: AgentRuntime;
} = AgentRuntimeCore;

export type { ModelInputPage } from './storage/types';

export function createRuntime(options: RuntimeOptions): AgentRuntime {
  return new AgentRuntime(options);
}
export {
  type AfterTurnPolicy,
  type AuthorizationCheckBinding,
  type ChildAgentConfiguration,
  ConfigurationPreparationCleanupError,
  type ModelInputSnapshot,
  type ModelOutputSnapshot,
  type RunConfiguration,
  type RunRequirementInitializer,
  type RuntimeBusyReason,
  type RuntimeLifecycleState,
  type RuntimeOptions,
  type RuntimeShutdownOptions,
  type RuntimeShutdownResult,
  type StepCapabilities,
  type StepCapabilitiesReader,
} from './runtime/contracts';
