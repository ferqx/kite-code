import { fitsInputEnvelope } from '@kite-ai/trajectory';
import { ClientError } from './client-error';
import type * as API from './generated/api';
import { queryInput, requestValidators, responseValidators } from './generated/validators.js';

export interface Responses {
  OutputFilesPage: API.OutputFilesPage;
  OutputLibraryPage: API.OutputLibraryPage;
  OutputLibraryRemoval: API.OutputLibraryRemoval;
  OutputFileResolution: API.OutputFileResolution;
  WorkingInputsResponse: API.WorkingInputsResponse;
  OutputPdfPage: API.OutputPdfPage;
  TraceRemoteDeliveryStatus: API.TraceRemoteDeliveryStatus;
  TraceBundleValidation: API.TraceBundleValidation;
  TraceInstallResult: API.TraceInstallResult;
  TraceInstallationList: API.TraceInstallationList;
  TraceInstallation: API.TraceInstallation;
  TraceActionResult: API.TraceActionResult;
  TraceHistoryResult: API.TraceHistoryResult;
  TracePartitionStatus: API.TracePartitionStatus;
  TraceDeadLetterList: API.TraceDeadLetterList;
  TraceCredentialResult: API.TraceCredentialResult;
  InputImage: API.InputImage;
  InputFileReference: API.InputFileReference;
  InputFileImport: API.InputFileImport;
  WorkspaceRemoval: API.WorkspaceRemoval;
  FileCheckpointPage: API.FileCheckpointPage;
  FileCheckpointDetail: API.FileCheckpointDetail;
  FileRestoreStatus: API.FileRestoreStatus;
  FileCheckpointRecoveryBoundary: API.FileCheckpointRecoveryBoundary;
  SessionLogPage: API.SessionLogPage;
  TrajectorySnapshot: API.TrajectorySnapshot;
  TrajectoryPage: API.TrajectoryPage;
  TrajectoryEvidenceDescriptor: API.TrajectoryEvidenceDescriptor;
  TrajectoryEvidenceChunk: API.TrajectoryEvidenceChunk;
  TrajectoryEvidenceClosed: API.TrajectoryEvidenceClosed;
  PluginReadiness: API.PluginReadiness;
  SkillCataloguePage: API.SkillCataloguePage;
  UserSkillCataloguePage: API.UserSkillCataloguePage;
  UserSkillDocument: API.UserSkillDocument;
  WebSearchEvidence: API.WebSearchEvidence;
  WebSearchSettingsView: API.WebSearchSettingsView;
  UserMcpSettingsView: API.UserMcpSettingsView;
  UserMcpOperationResult: API.UserMcpOperationResult;
  UserMcpToolsPage: API.UserMcpToolsPage;
  HostStatus: API.HostStatus;
  ServiceLifecycle: API.ServiceLifecycle;
  ShutdownServiceResponse: API.ShutdownServiceResponse;
  ModelSettingsView: API.ModelSettingsView;
  ProviderSettingsView: API.ProviderSettingsView;
  ProviderDiscoveryView: API.ProviderDiscoveryView;
  ConfigurationView: API.ConfigurationView;
  HostMutation: API.HostMutation;
  SessionExportManifest: API.SessionExportManifest;
  SessionExportPage: API.SessionExportPage;
  SessionExportTextPage: API.SessionExportTextPage;
  SessionExportCompletion: API.SessionExportCompletion;
  BackgroundExecutionPage: API.BackgroundExecutionPage;
  WorkspaceDirectoryPage: API.WorkspaceDirectoryPage;
  SessionDirectoryPage: API.SessionDirectoryPage;
  BrowserWorkspaceDirectoryPage: API.BrowserWorkspaceDirectoryPage;
  PermissionModeState: API.PermissionModeState;
  WorkspaceTrustState: API.WorkspaceTrustState;
  PermissionMutation: API.PermissionMutation;
  PermissionGrantPage: API.PermissionGrantPage;
  ModelInputPage: API.ModelInputPage;
  ModelInputSnapshot: API.ModelInputSnapshot;
  ModelOutputSnapshot: API.ModelOutputSnapshot;
  BrowserInfo: API.BrowserInfo;
  BrowserWorkspaceList: API.BrowserWorkspaceList;
  BrowserSessionList: API.BrowserSessionList;
  BrowserView: API.BrowserView;
  BrowserRunFacts: API.BrowserRunFacts;
  SelectedContextPage: API.SelectedContextPage;
  ContextEstimate: API.ContextEstimate;
  SelectContextResponse: API.SelectContextResponse;
  ForkSessionResponse: API.ForkSessionResponse;
  SessionMutationResponse: API.SessionMutationResponse;
  IncludeResultResponse: API.IncludeResultResponse;
  PendingInputPage: API.PendingInputPage;
  PendingInputQueue: API.PendingInputQueue;
  Interaction: API.Interaction;
  InteractionPage: API.InteractionPage;
  ServerInfo: API.ServerInfo;
  Problem: API.Problem;
  Workspace: API.Workspace;
  Session: API.Session;
  SessionView: API.SessionView;
  SessionExecutionRoot: API.SessionExecutionRoot;
  Command: API.Command;
  ResumeJobReportResponse: API.ResumeJobReportResponse;
  JobReconcileCommand: API.JobReconcileCommand;
  ResumeRunResponse: API.ResumeRunResponse;
  RecoverSessionResponse: API.RecoverSessionResponse;
  SessionReconciliation: API.SessionReconciliation;
  Run: API.Run;
  Execution: API.Execution;
  ExecutionOutputPage: API.ExecutionOutputPage;
  Message: API.Message;
  Change: API.Change;
  WorkspaceList: API.WorkspaceList;
  SessionList: API.SessionList;
  MessageList: API.MessageList;
  MessageTextChunk: API.MessageTextChunk;
  SessionHistoryEntries: API.SessionHistoryEntries;
  MessageChangesPage: API.MessageChangesPage;
  ConversationWindow: API.ConversationWindow;
  StreamReady: API.StreamReady;
  StreamCheckpoint: API.StreamCheckpoint;
  ExtensionList: API.ExtensionList;
  QueryResponse: API.QueryResponse;
}

export { ClientError };

/** Build-generated response validators retain additive fields without runtime code generation. */
export function decodeResponse<K extends keyof Responses>(name: K, value: unknown): Responses[K] {
  const validate = responseValidators[name];
  if (!validate(value)) throw new ClientError('invalid_response', `Invalid ${name} response.`);
  return value as Responses[K];
}

export function validateRequest(
  name:
    | 'TraceInstallRequest'
    | 'TraceOtelInstallRequest'
    | 'TraceConfigureRequest'
    | 'TraceGrantRequest'
    | 'TraceHistoryRequest'
    | 'TraceAction'
    | 'TraceCredentialBind'
    | 'TraceCredentialRevoke'
    | 'MessageChangesQuery'
    | 'ConversationWindowQuery'
    | 'MessageTextQuery'
    | 'SessionHistoryEntriesQuery'
    | 'FileCheckpointListQuery'
    | 'SessionExecutionRootQuery'
    | 'SessionLogQuery'
    | 'BrowserSessionLogQuery'
    | 'PluginReadinessQuery'
    | 'SkillCatalogueQuery'
    | 'UserSkillCatalogueQuery'
    | 'UserSkillDocumentQuery'
    | 'UserMcpSettingsQuery'
    | 'WebSearchSettingsRequest'
    | 'WebSearchTestRequest'
    | 'UserMcpSettingsRequest'
    | 'UserMcpOperationQuery'
    | 'UserMcpToolsQuery'
    | 'HostStatusQuery'
    | 'ShutdownServiceRequest'
    | 'ModelSettingsOperation'
    | 'ModelSettingsRequest'
    | 'ModelSettingsReadQuery'
    | 'ProviderSettingsOperation'
    | 'ProviderSettingsRequest'
    | 'ProviderDiscoveryRequest'
    | 'ConfigurationReadQuery'
    | 'HostMutationQuery'
    | 'ConfigurationPatchRequest'
    | 'ConfigurationRepairRequest'
    | 'CredentialPutRequest'
    | 'CredentialRevokeRequest'
    | 'BeginSessionExportQuery'
    | 'SessionExportPageQuery'
    | 'SessionExportTextQuery'
    | 'VerifySessionExportQuery'
    | 'BrowserBeginSessionExportQuery'
    | 'BrowserSessionExportPageQuery'
    | 'BrowserSessionExportTextQuery'
    | 'BrowserVerifySessionExportQuery'
    | 'WorkspaceDirectoryQuery'
    | 'SessionDirectoryQuery'
    | 'BackgroundExecutionQuery'
    | 'BrowserWorkspaceDirectoryQuery'
    | 'BrowserSessionDirectoryQuery'
    | 'PermissionControlQuery'
    | 'SetPermissionModeRequest'
    | 'SetWorkspaceTrustRequest'
    | 'PermissionGrantQuery'
    | 'ClearPermissionGrantsRequest'
    | 'ModelInputQuery'
    | 'ModelOutputQuery'
    | 'BrowserModelInputQuery'
    | 'ContextQuery'
    | 'ContextEstimateQuery'
    | 'BrowserContextQuery'
    | 'SelectContextRequest'
    | 'ForkSessionRequest'
    | 'RenameSessionRequest'
    | 'DeleteSessionRequest'
    | 'CompressContextRequest'
    | 'ResetCompressionRequest'
    | 'IncludeResultRequest'
    | 'SteerCommandRequest'
    | 'FollowUpCommandRequest'
    | 'InputListQuery'
    | 'PendingInputQueueQuery'
    | 'WithdrawPendingInputRequest'
    | 'ReorderPendingInputsRequest'
    | 'AnswerInteractionRequest'
    | 'InteractionListQuery'
    | 'CreateWorkspaceRequest'
    | 'RemoveWorkspaceRequest'
    | 'CreateSessionRequest'
    | 'ResumeRunRequest'
    | 'ResumeRunTarget'
    | 'RecoverSessionRequest'
    | 'RecoverSessionTarget'
    | 'ReconcileSessionRequest'
    | 'ReconcileSessionTarget'
    | 'ReconcileJobRequest'
    | 'ReconcileJobTarget'
    | 'ResumeJobReportRequest'
    | 'ResumeJobReportTarget'
    | 'StartCommandRequest'
    | 'InputImageUploadRequest'
    | 'OutputFilesQuery'
    | 'OutputLibraryQuery'
    | 'OutputFileResolveRequest'
    | 'OutputCollectionRetryRequest'
    | 'PrepareInputFromOutputRequest'
    | 'PrepareWorkingInputsRequest'
    | 'OutputPdfPageRequest'
    | 'InputFileUploadQuery'
    | 'InputFileReleaseRequest'
    | 'CancelCommandRequest'
    | 'CancelRunRequest'
    | 'CancelExecutionRequest'
    | 'CancelSessionRequest'
    | 'ExtensionCommandRequest',
  value: unknown,
): void {
  const validate = requestValidators[name];
  if (
    ['StartCommandRequest', 'SteerCommandRequest', 'FollowUpCommandRequest'].includes(name) &&
    typeof (value as { content?: unknown })?.content === 'string' &&
    !fitsInputEnvelope((value as { content: string }).content)
  )
    throw new ClientError('invalid_request');
  if (!validate(value)) throw new ClientError('invalid_request', `Invalid ${name} request.`);
  if (name === 'ProviderSettingsRequest' || name === 'ProviderSettingsOperation') {
    const operation =
      name === 'ProviderSettingsRequest'
        ? (value as API.ProviderSettingsRequest).operation
        : (value as API.ProviderSettingsRequest['operation']);
    if (operation.modelChanges || operation.effortChoices !== undefined) {
      const ids = new Set<string>();
      if (
        operation.kind !== 'upsert' ||
        operation.connectionId === null ||
        operation.provider === 'codex' ||
        operation.modelChanges?.some((row) => {
          if (
            ids.has(row.modelId) ||
            (row.enabled === undefined &&
              row.contextWindowTokens === undefined &&
              row.newName === undefined &&
              row.alias === undefined)
          )
            return true;
          ids.add(row.modelId);
          return false;
        }) ||
        (operation.effortChoices &&
          new Set(operation.effortChoices).size !== operation.effortChoices.length)
      )
        throw new ClientError('invalid_request');
    }
    if (operation.removeModelNames) {
      const added = new Set(operation.modelNames.map((name) => name.trim()));
      const removals = operation.removeModelNames;
      if (
        operation.kind === 'remove' ||
        operation.connectionId === null ||
        new Set(removals).size !== removals.length ||
        removals.some(
          (name) =>
            name.trim() !== name ||
            /[\r\n]/.test(name) ||
            name.includes(String.fromCharCode(0)) ||
            added.has(name),
        )
      )
        throw new ClientError('invalid_request');
    }
    if (operation.initialModelSettings) {
      const names = new Set(operation.modelNames);
      if (
        operation.kind === 'remove' ||
        operation.provider === 'codex' ||
        operation.initialModelSettings.some(
          (row) => row.name.trim() !== row.name || !names.delete(row.name),
        )
      )
        throw new ClientError('invalid_request');
    }
  }
}

/** Reuse the generated recursive JSON definition for generic Query input. */
export function validateQueryInput(value: unknown): void {
  try {
    if (queryInput(value)) return;
  } catch {}
  throw new ClientError('invalid_query_arguments');
}
