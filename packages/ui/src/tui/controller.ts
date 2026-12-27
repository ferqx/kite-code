import { TuiController as TuiControllerCore } from './controller/core';

export type TuiController = Pick<
  TuiControllerCore,
  | 'statusHost'
  | 'answerPhase'
  | 'togglePlanning'
  | 'draftUnavailable'
  | 'port'
  | 'refreshPreferences'
  | 'openPreferences'
  | 'savePreference'
  | 'state'
  | 'displayGeneration'
  | 'clearDisplay'
  | 'visibleMessages'
  | 'pendingStartMessage'
  | 'submittedRun'
  | 'startingRun'
  | 'startOutcomeUnknown'
  | 'composerDraft'
  | 'finishStartPresentation'
  | 'visibleTranscript'
  | 'visibleExecutions'
  | 'subscribe'
  | 'list'
  | 'observationUnavailable'
  | 'observationReady'
  | 'readFileCandidates'
  | 'setDraft'
  | 'createSession'
  | 'selectCreatedSession'
  | 'select'
  | 'changed'
  | 'refresh'
  | 'openFileRecovery'
  | 'readFileRecoveryPoint'
  | 'chooseFileRecoveryScope'
  | 'selectSavedFileRecovery'
  | 'startFileRecovery'
  | 'observeFileRecovery'
  | 'closePanel'
  | 'openSkills'
  | 'refreshMcpPromptCommands'
  | 'refreshSkillCommands'
  | 'restoreCallers'
  | 'lookupCaller'
  | 'cancelCallerRead'
  | 'clearCaller'
  | 'openRecovery'
  | 'submitRecovery'
  | 'lookupRecovery'
  | 'cancelRecoveryRead'
  | 'openStatus'
  | 'readContext'
  | 'manage'
  | 'openManagementRequests'
  | 'selectManagementRequest'
  | 'cancelManagementRead'
  | 'lookupManagementRequest'
  | 'lookupManagement'
  | 'closeSessionDeletion'
  | 'requestSessionDeletion'
  | 'confirmSessionDeletion'
  | 'lookupSessionDeletion'
  | 'rewindBoundary'
  | 'includeExecution'
  | 'selectMcpOriginal'
  | 'selectMcpConnection'
  | 'requestMcpConnection'
  | 'lookupMcpConnection'
  | 'openMcpReconnections'
  | 'closeMcpReconnections'
  | 'selectMcpReconnection'
  | 'canReviewMcpReconnection'
  | 'reviewMcpReconnection'
  | 'confirmMcpReconnection'
  | 'lookupMcpReconnection'
  | 'openMcpSourceMutations'
  | 'closeMcpSourceMutations'
  | 'selectMcpSourceMutation'
  | 'previewMcpSourceRemoval'
  | 'submitMcpSourceMutation'
  | 'lookupMcpSourceMutation'
  | 'openMcpSources'
  | 'hasMcpAuth'
  | 'openMcpAuth'
  | 'closeMcpAuth'
  | 'selectMcpAuthOriginal'
  | 'requestMcpAuth'
  | 'lookupMcpAuth'
  | 'cancelMcpAuth'
  | 'closeMcpSources'
  | 'selectMcpSourceOriginal'
  | 'requestMcpSourceApprovalFromDirectory'
  | 'requestMcpSourceApproval'
  | 'lookupMcpSourceApproval'
  | 'openMcpTools'
  | 'selectMcpToolsSnapshot'
  | 'previousMcpToolsPage'
  | 'selectMcpTool'
  | 'backMcpTools'
  | 'selectMcpServerDetail'
  | 'openMcp'
  | 'chooseMcp'
  | 'lookupMcp'
  | 'openModels'
  | 'chooseModel'
  | 'selectSessionModel'
  | 'lookupModel'
  | 'openPermissions'
  | 'refreshPermissions'
  | 'choosePermission'
  | 'lookupPermission'
  | 'routeCommand'
  | 'loadOutput'
  | 'exportLoadedText'
  | 'loadAttachment'
  | 'send'
  | 'answer'
  | 'cancelInteraction'
  | 'cancel'
  | 'lookup'
  | 'openExecutions'
  | 'readExecution'
  | 'stopJob'
  | 'lookupJobStop'
  | 'dispose'
>;
export const TuiController: {
  new (...args: ConstructorParameters<typeof TuiControllerCore>): TuiController;
  readonly prototype: TuiController;
} = TuiControllerCore;

export * from './caller';
export * from './commands';
export {
  activity,
  currentActivityVerified,
  interactionAnswer,
  type TuiIntent,
  type TuiLocalMessage,
  type TuiPendingInput,
  type TuiPort,
  type TuiSessionEntry,
  type TuiSnapshot,
  type TuiState,
  terminalText,
  tuiModelOutputReadKey,
} from './controller/contracts';
export * from './drafts';
export * from './export';
export * from './file-candidates';
export * from './management';
export * from './mcp';
export * from './mcp-auth';
export * from './models';
export * from './observation';
export * from './permissions';
export * from './preferences';
export * from './recovery';
export * from './skills';
export * from './status';
