import {
  evidenceChunkSchema,
  evidenceCloseRequestSchema,
  evidenceDescriptorSchema,
  evidenceOpenSchema,
  evidenceReadRequestSchema,
  trajectoryPageSchema,
  trajectoryReadRequestSchema,
  trajectoryScopeSchema,
  trajectorySnapshotSchema,
} from '@kite-ai/trajectory';
import { z } from 'zod';
import { traceExtensionSchemas } from '../../trace-extensions/schemas';
import {
  definitionId,
  etag,
  executionStatus,
  followUpInput,
  forkModel,
  id,
  json,
  modelSettingsReadSet,
  runStatus,
  schemas,
  sequence,
  steerInput,
} from './contracts';
import {
  FileCheckpointArtifactSchema,
  FileCheckpointBaselineSchema,
  FileCheckpointBoundarySchema,
  FileCheckpointDetailSchema,
  FileCheckpointListQuerySchema,
  FileCheckpointPageSchema,
  FileCheckpointRecoveryBoundarySchema,
  FileCheckpointRestoreJournalSchema,
  FileCheckpointSchema,
  FileRestoreStatusSchema,
} from './file-checkpoints';
import { HostStatusQuerySchema, HostStatusSchema } from './host-status';
import { OutputFileSummarySchema } from './output-files';
import {
  BrowserSessionLogQuerySchema,
  SessionLogDetailsSchema,
  SessionLogEntrySchema,
  SessionLogPageSchema,
  SessionLogQuerySchema,
} from './session-logs';
import {
  PluginReadinessQuerySchema,
  PluginReadinessSchema,
  SkillCataloguePageSchema,
  SkillCatalogueQuerySchema,
  UserSkillCataloguePageSchema,
  UserSkillCatalogueQuerySchema,
  UserSkillDocumentQuerySchema,
  UserSkillDocumentSchema,
} from './skill-catalogue';
import {
  UserMcpOperationQuerySchema,
  UserMcpOperationResultSchema,
  UserMcpSettingsQuerySchema,
  UserMcpSettingsRequestSchema,
  UserMcpSettingsViewSchema,
  UserMcpToolsPageSchema,
  UserMcpToolsQuerySchema,
} from './user-mcp';
import { webSearchSchemas } from './web-search';

export const PublicViewSchema = z.object({
  extensionId: definitionId,
  contentType: z.string(),
  contentVersion: z.number().int().positive(),
  summary: z.string(),
  payload: json,
  artifactRefs: z.array(schemas.ArtifactRef),
  actions: z.array(schemas.PublicAction),
});
const descriptor = z.object({
  id: definitionId,
  version: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), json),
});
export const ExtensionCatalogueSchema = z.object({
  extensionId: definitionId,
  version: z.string(),
  actions: z.array(descriptor),
  queries: z.array(descriptor),
});
export const CommandRequestSchema = z.discriminatedUnion('kind', [
  schemas.SteerCommandRequest,
  schemas.FollowUpCommandRequest,
  schemas.StartCommandRequest,
  schemas.CancelCommandRequest,
  schemas.CancelRunRequest,
  schemas.CancelExecutionRequest,
  schemas.CancelSessionRequest,
  schemas.ExtensionCommandRequest,
  schemas.ReconcileJobRequest,
  schemas.ResumeRunRequest,
  schemas.RecoverSessionRequest,
]);
const reconciledToolResult = z.strictObject({
  outcome: z.enum(['succeeded', 'failed', 'cancelled']),
  content: z.string(),
  details: json.optional(),
  artifactRefs: z.array(schemas.ArtifactRef).optional(),
  modelContent: z
    .object({
      kind: z.literal('artifact'),
      reference: schemas.ArtifactRef,
      encoding: z.literal('utf-8'),
    })
    .optional(),
});
const reconcileReceipt = {
  executionId: id,
  resultRevision: sequence,
  evidence: json,
  reason: z.string().min(1).max(4096).nullable(),
  evidenceSource: z.literal('adapter_reconcile'),
};
const appliedJobReconcileCommand = schemas.Command.extend({
  kind: z.literal('job.reconcile'),
  status: z.literal('applied'),
  receipt: z.discriminatedUnion('outcome', [
    z.strictObject({
      ...reconcileReceipt,
      outcome: z.literal('verified'),
      supervision: z.literal('ended'),
      result: reconciledToolResult,
    }),
    z.strictObject({
      ...reconcileReceipt,
      outcome: z.literal('unresolved'),
      supervision: z.enum(['ended', 'running', 'unknown']),
      result: json,
    }),
  ]),
});
export const JobReconcileCommandSchema = z.discriminatedUnion('status', [
  schemas.Command.extend({
    kind: z.literal('job.reconcile'),
    status: z.literal('accepted'),
    receipt: z.null(),
  }),
  appliedJobReconcileCommand,
]);
export const ResumeRunResponseSchema = z.discriminatedUnion('status', [
  schemas.Command.extend({
    kind: z.literal('run.resume'),
    status: z.literal('accepted'),
    receipt: z.null(),
  }),
  schemas.Command.extend({
    kind: z.literal('run.resume'),
    status: z.literal('applied'),
    receipt: z.strictObject({
      outcome: z.literal('run_resumed'),
      runId: id,
      originalCommandId: id,
      boundary: z.enum(['before_model_dispatch', 'tool_calls', 'completion']),
    }),
  }),
]);
export const ResumeJobReportResponseSchema = schemas.Command.extend({
  kind: z.literal('job.report.resume'),
  status: z.literal('applied'),
  receipt: z.discriminatedUnion('outcome', [
    z.strictObject({ reportCommandId: id, runId: id, outcome: z.literal('report_resumed') }),
    z.strictObject({
      reportCommandId: id,
      runId: z.null(),
      outcome: z.literal('report_deferred'),
      reason: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[a-z0-9_]+$/),
    }),
    z.strictObject({
      reportCommandId: id,
      runId: z.null(),
      outcome: z.literal('report_suppressed'),
      reason: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[a-z0-9_]+$/)
        .optional(),
    }),
  ]),
});
/** Recovery reports deliberately omit the private owner generations and leases. */
export const RecoverSessionResponseSchema = schemas.Command.extend({
  kind: z.literal('session.recover'),
  status: z.literal('applied'),
  receipt: z.strictObject({
    kind: z.literal('session_interrupted'),
    sessionId: id,
    storeId: id,
    interruptedRunIds: z.array(id).max(4096),
    settledExecutionIds: z.array(id).max(4096),
    // Original unknowns plus newly interrupted dispatches are independently bounded by Core.
    unknownExecutionIds: z.array(id).max(8192),
    cancelledExecutionIds: z.array(id).max(4096),
    partialMessageIds: z.array(id).max(4096),
    snapshotCursor: sequence,
  }),
});
const reconciliationReport = RecoverSessionResponseSchema.shape.receipt.omit({ kind: true });
export const SessionReconciliationSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    storeId: id,
    sessionId: id,
    outcome: z.literal('reconciled'),
    commandId: id,
    report: reconciliationReport,
  }),
  z.strictObject({
    storeId: id,
    sessionId: id,
    outcome: z.literal('owner_held'),
    commandId: z.null(),
    report: z.null(),
  }),
  z.strictObject({
    storeId: id,
    sessionId: id,
    outcome: z.literal('unchanged'),
    commandId: z.null(),
    report: z.null(),
  }),
]);
export const PendingInputPageSchema = z.object({
  commands: z.array(
    schemas.Command.extend({
      seq: sequence,
      request: z.discriminatedUnion('kind', [
        steerInput,
        followUpInput,
        z.strictObject({
          kind: z.literal('result.include'),
          expectedContextSelectionId: id,
          executionId: id,
          resultRevision: sequence,
          targetRunId: id.nullable(),
        }),
      ]),
    }),
  ),
  nextAfterSeq: sequence.nullable(),
  snapshotCursor: sequence,
});
export const PendingInputQueueSchema = z.object({
  commands: PendingInputPageSchema.shape.commands,
  orders: z.array(sequence),
  nextAfterOrder: sequence.nullable(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  snapshotCursor: sequence,
});
export const MessageChangesQuerySchema = z.strictObject({
  previews: z.literal('true').optional(),
  storeId: id,
  afterCursor: sequence,
  upperCursor: sequence,
  upperSeq: sequence.optional(),
  afterSeq: sequence.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export const MessageChangesPageSchema = z.object({
  storeId: id,
  sessionId: id,
  afterCursor: sequence,
  upperCursor: sequence,
  highWaterSeq: sequence,
  nextCursor: sequence,
  nextAfterSeq: sequence.nullable(),
  messages: z.array(schemas.Message),
  removedIds: z.array(id),
});
const ConversationWindowQuerySchema = z.strictObject({
  storeId: id,
  contextSelectionId: id,
  upperSeq: sequence.optional(),
  beforeSeq: sequence.optional(),
  anchor: z.literal('turn').optional(),
  limit: z.number().int().min(1).max(48).optional(),
  childDispatchId: id.optional(),
  parentSessionId: id.optional(),
});
const ConversationWindowSchema = z.object({
  storeId: id,
  session: schemas.Session,
  snapshotCursor: sequence,
  highWaterSeq: sequence,
  nextBeforeSeq: sequence.nullable(),
  messages: z.array(schemas.Message).max(192),
  openingInputs: z.array(schemas.Message).max(192).optional(),
  runs: z.array(schemas.Run),
  models: z.array(schemas.Execution),
  reviews: z.array(schemas.Interaction),
  outputs: z
    .array(
      z.strictObject({
        turnRunId: id,
        sessionId: id,
        runId: id,
        child: z
          .strictObject({ carrierExecutionId: id, name: z.string().min(1).max(512) })
          .optional(),
        items: z.array(OutputFileSummarySchema).max(6),
        nextCursor: z.string().min(1).max(256).optional(),
      }),
    )
    .max(16)
    .optional(),
  tools: z.array(
    z.object({
      messageId: id,
      execution: schemas.Execution,
      deferred: z.literal(true).optional(),
    }),
  ),
});
const RecordedTokenUsageSchema = z.strictObject({
  executionCount: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  outputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  cachedInputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  reportedCache: z
    .strictObject({
      inputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      cachedInputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      executionCount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      missingCount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    })
    .optional(),
  missingInputCount: z.number().int().nonnegative(),
  missingOutputCount: z.number().int().nonnegative(),
});
export const SessionViewSchema = z.object({
  session: schemas.Session.extend({
    /** Read-only ownership facts from the same fixed Store view; never a recovery grant. */
    ownerInstanceId: id.nullable().optional(),
    ownerGeneration: sequence.optional(),
  }),
  sessionUsage: RecordedTokenUsageSchema.optional(),
  forkOrigin: z.object({ sourceSessionId: id, sourceUpperSeq: sequence }).optional(),
  forkModel: forkModel.optional(),
  runs: z.array(schemas.Run),
  executions: z.array(schemas.Execution),
  messages: z.array(schemas.Message),
  snapshotCursor: sequence,
  storeId: id,
  compressionContextUsage: z
    .strictObject({
      modelId: id,
      contextSelectionId: id,
      totalInputTokens: z.number().int().nonnegative(),
      contextWindowTokens: z.number().int().positive().optional(),
    })
    .optional(),
  compressionProgress: z
    .object({
      runId: id,
      originStoreId: id,
      phase: z.enum(['preparing', 'summarizing', 'validating']),
      executionId: id.optional(),
    })
    .optional(),
});
export const SelectedContextPageSchema = z.object({
  selection: schemas.ContextSelection,
  highWaterSeq: sequence,
  messages: z.array(schemas.Message),
  resultSources: z.array(schemas.ResultContextSource),
  nextAfterSeq: sequence.nullable(),
  nextAfterSourceId: id.nullable(),
  snapshotCursor: sequence,
  compression: schemas.CompressionRecord.optional(),
});
export const SelectContextResponseSchema = z.object({
  command: schemas.Command,
  selection: schemas.ContextSelection,
});
export const ForkSessionResponseSchema = z.object({
  command: schemas.Command,
  session: schemas.Session,
  selection: schemas.ContextSelection,
  omittedExtensionState: z.boolean(),
  namespaceReport: z
    .array(
      z.object({
        extensionId: definitionId,
        contentType: z.string().min(1).max(512),
        contentVersion: z.number().int().min(1),
        mode: z.enum(['copy', 'rebuild', 'omit']),
        ruleVersion: z.string().min(1).max(128).nullable(),
        copied: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        rebuilt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        omitted: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      }),
    )
    .optional(),
});
export const SessionMutationResponseSchema = z.object({
  command: schemas.Command,
  session: schemas.Session,
});
export const IncludeResultResponseSchema = z.object({
  command: schemas.Command,
  source: schemas.ResultContextSource,
});
/** Development Browser projection; no native profile path, configuration or credential authority. */
export const BrowserInfoSchema = z.object({
  instanceId: id,
  buildId: z.string().min(1).max(256),
  pageIdentity: z.string().regex(/^[0-9a-f]{64}$/),
  storeId: id.nullable(),
  dataAvailability: z.enum(['available', 'unavailable']),
  capabilities: z.array(
    z.enum([
      'workspaces',
      'sessions',
      'runs',
      'session_directory_activity',
      'history',
      'message_changes',
      'conversation_window',
      'context',
      'execution_output',
      'model_inputs',
      'model_outputs',
      'session_exports',
      'session_logs',
      'trajectory',
      'trajectory_evidence',
      'trace_extensions',
      'file_checkpoints',
    ]),
  ),
});
export const BrowserContextQuerySchema = schemas.ContextQuery.omit({ storeId: true });
export const BrowserModelInputQuerySchema = schemas.ModelInputQuery.omit({ storeId: true });
export const BrowserWorkspaceListSchema = z.array(schemas.Workspace.omit({ rootUri: true }));
export const BrowserSessionListSchema = z.array(schemas.Session);
const browserRun = schemas.Run.omit({ configuration: true });
export const BrowserRunFactsSchema = z.object({ storeId: id, run: browserRun });
export const BrowserViewSchema = z.object({
  session: schemas.Session,
  runs: z.array(browserRun),
  executions: z.array(schemas.Execution.omit({ result: true })),
  snapshotCursor: sequence,
  storeId: id,
});
export const WorkspaceDirectoryQuerySchema = z.strictObject({
  storeId: id,
  afterSeq: sequence.optional(),
  upperSeq: sequence.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const SessionDirectoryQuerySchema = WorkspaceDirectoryQuerySchema.extend({
  workspaceId: id.optional(),
  snapshotCursor: sequence.optional(),
  order: z.literal('recent').optional(),
  sessionIds: z
    .string()
    .max(6500)
    .regex(/^[A-Za-z0-9_-]{1,128}(?:,[A-Za-z0-9_-]{1,128}){0,49}$/)
    .optional(),
});
export const BrowserWorkspaceDirectoryQuerySchema = WorkspaceDirectoryQuerySchema.omit({
  storeId: true,
});
export const BrowserSessionDirectoryQuerySchema = SessionDirectoryQuerySchema.omit({
  storeId: true,
  order: true,
  sessionIds: true,
});
const directoryHeader = {
  storeId: id,
  highWaterSeq: sequence,
  upperSeq: sequence,
  nextAfterSeq: sequence.nullable(),
  snapshotCursor: sequence,
};
export const WorkspaceDirectoryPageSchema = z.object({
  ...directoryHeader,
  items: z.array(z.object({ seq: sequence, workspace: schemas.Workspace })).max(200),
});
export const SessionDirectoryActivitySchema = z.object({
  updatedAt: z.number().int().min(0).max(8640000000000000).nullable(),
  hasCreatedWorktree: z.boolean().optional(),
  executionOwner: z.enum(['held', 'unheld', 'unknown']).optional(),
  run: z
    .object({
      id,
      status: runStatus,
      isActive: z.boolean(),
      sortAt: z.number().int().min(0).max(8640000000000000).optional(),
    })
    .nullable(),
  queued: z.boolean(),
  pendingInteractions: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export const SessionDirectoryPageSchema = z.object({
  ...directoryHeader,
  items: z
    .array(
      z.object({
        seq: sequence,
        session: schemas.Session,
        activity: SessionDirectoryActivitySchema.optional(),
        worktreeSource: z.strictObject({ sessionId: id, workspaceId: id }).optional(),
      }),
    )
    .max(200),
});
export const BackgroundExecutionQuerySchema = SessionDirectoryQuerySchema.omit({
  order: true,
  sessionIds: true,
}).extend({
  includeSourceTool: z
    .preprocess(
      (value) => (value === 'true' ? true : value === 'false' ? false : value),
      z.boolean(),
    )
    .optional(),
  rootSessionId: id.optional(),
  executionId: id.optional(),
  projection: z.enum(['children', 'environment']).optional(),
  snapshotCursor: sequence.optional(),
});
const backgroundRun = z.strictObject({
  id,
  carrierExecutionId: id.optional(),
  sessionId: id,
  originCommandId: id,
  originStoreId: id,
  rootWorkCommandId: id,
  rootWorkSeq: sequence,
  contextSelectionId: id,

  status: runStatus,
  isActive: z.boolean(),
  createdAt: z.number(),
  deadlineAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
  reason: z.string().nullable(),
});
const backgroundExecution = z.strictObject({
  id,
  sessionId: id,
  rootSessionId: id,
  runId: id.nullable(),
  originCommandId: id,
  originStoreId: id,
  rootWorkCommandId: id,
  rootWorkSeq: sequence,
  parentExecutionId: id.nullable(),
  childSessionId: id.nullable(),
  cancelWithParent: z.boolean(),
  stepId: z.string(),
  callId: z.string(),
  attempt: z.number().int().min(1),
  kind: z.literal('job'),
  definitionId: z.string(),
  definitionVersion: z.string(),
  status: executionStatus,
  ownerGeneration: sequence,
  cancelRequested: z.boolean(),
  cancelRequestedAt: z.number().nullable(),
  resultRevision: sequence,
  delivery: z.enum(['pending', 'consumed', 'suppressed']).nullable(),
  deliveryReason: z.string().nullable(),
  deliveryTargetSessionId: id.nullable(),
  contextSelectionId: id.nullable(),
});
const backgroundSession = schemas.Session.extend({
  rootSessionId: id,
  ownerInstanceId: id.nullable(),
  ownerGeneration: sequence,
}).strict();
export const BackgroundExecutionItemSchema = z.strictObject({
  seq: sequence,
  sourceTool: z
    .strictObject({
      id,
      definitionId: z.string(),
      definitionVersion: z.string(),
      background: z.boolean().optional(),
      agentTarget: z
        .string()
        .regex(/^a[1-9][0-9]{0,18}$/u)
        .optional(),
      continued: z.literal(true).optional(),
    })
    .optional(),
  execution: backgroundExecution,
  session: backgroundSession,
  rootSession: backgroundSession,
  run: backgroundRun.nullable(),
  childRun: backgroundRun.nullable(),
  childSession: backgroundSession.nullable(),
});
export const BackgroundExecutionPageSchema = z.strictObject({
  ...directoryHeader,
  items: z.array(BackgroundExecutionItemSchema).max(200),
});
export const BrowserWorkspaceDirectoryPageSchema = z.object({
  ...directoryHeader,
  items: z
    .array(z.object({ seq: sequence, workspace: schemas.Workspace.omit({ rootUri: true }) }))
    .max(200),
});
const sessionExportSection = z.enum([
  'sessions',
  'commands',
  'runs',
  'messages',
  'message_parts',
  'executions',
  'execution_output',
  'interactions',
  'context_snapshots',
  'extension_records',
  'artifact_refs',
]);
const sessionExportManifestFields = {
  version: z.literal(1),
  storeId: id,
  rootSessionId: id,
  readInstanceId: id,
  snapshotCursor: sequence,
  dataVersion: sequence,
  sections: z
    .array(
      z.strictObject({ section: sessionExportSection, highWaterSeq: sequence, count: sequence }),
    )
    .length(11),
  excluded: z.array(z.string().min(1).max(128)).max(64),
  contentMedia: z.literal('sqlite-records-and-original-scope-artifact-references'),
};
export const SessionExportManifestSchema = z.object(sessionExportManifestFields);
const sessionExportManifestInput = z.strictObject(sessionExportManifestFields);
export const BeginSessionExportQuerySchema = z.strictObject({ storeId: id });
export const VerifySessionExportQuerySchema = BeginSessionExportQuerySchema.extend({
  manifest: sessionExportManifestInput,
});
export const SessionExportPageQuerySchema = VerifySessionExportQuerySchema.extend({
  section: sessionExportSection,
  afterSeq: sequence.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  byteLimit: z
    .number()
    .int()
    .min(1024)
    .max(8 * 1024 * 1024)
    .optional(),
});
export const SessionExportTextQuerySchema = VerifySessionExportQuerySchema.extend({
  section: sessionExportSection,
  seq: sequence,
  field: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/),
  afterByte: sequence.optional(),
  limitBytes: z.number().int().min(1).max(65536).optional(),
});
export const SessionExportPageSchema = z.object({
  storeId: id,
  rootSessionId: id,
  section: sessionExportSection,
  snapshotCursor: sequence,
  upperSeq: sequence,
  records: z
    .array(
      z.object({
        section: sessionExportSection,
        seq: sequence,
        sessionId: id,
        id: z.string().min(1),
        record: json,
      }),
    )
    .max(200),
  nextAfterSeq: sequence.nullable(),
});
export const SessionExportTextPageSchema = z.object({
  storeId: id,
  rootSessionId: id,
  section: sessionExportSection,
  seq: sequence,
  field: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/),
  afterByte: sequence,
  byteLength: sequence,
  contentBase64: z
    .string()
    .max(87384)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  nextAfterByte: sequence.nullable(),
});
export const SessionExportCompletionSchema = z.object({
  manifest: SessionExportManifestSchema,
  verified: z.literal(true),
  contentMedia: z.literal('sqlite-records-and-original-scope-artifact-references'),
});
export const apiSchemas = {
  ...traceExtensionSchemas,
  FileCheckpointListQuery: FileCheckpointListQuerySchema,
  FileCheckpointBaseline: FileCheckpointBaselineSchema,
  FileCheckpointArtifact: FileCheckpointArtifactSchema,
  FileCheckpointBoundary: FileCheckpointBoundarySchema,
  FileCheckpoint: FileCheckpointSchema,
  FileCheckpointRestoreJournal: FileCheckpointRestoreJournalSchema,
  FileCheckpointPage: FileCheckpointPageSchema,
  FileCheckpointDetail: FileCheckpointDetailSchema,
  FileRestoreStatus: FileRestoreStatusSchema,
  FileCheckpointRecoveryBoundary: FileCheckpointRecoveryBoundarySchema,
  SessionLogQuery: SessionLogQuerySchema,
  BrowserSessionLogQuery: BrowserSessionLogQuerySchema,
  SessionLogDetails: SessionLogDetailsSchema,
  SessionLogEntry: SessionLogEntrySchema,
  SessionLogPage: SessionLogPageSchema,
  TrajectoryScope: trajectoryScopeSchema,
  TrajectorySnapshot: trajectorySnapshotSchema,
  TrajectoryReadRequest: trajectoryReadRequestSchema,
  TrajectoryPage: trajectoryPageSchema,
  TrajectoryEvidenceOpen: evidenceOpenSchema,
  TrajectoryEvidenceReadRequest: evidenceReadRequestSchema,
  TrajectoryEvidenceCloseRequest: evidenceCloseRequestSchema,
  TrajectoryEvidenceDescriptor: evidenceDescriptorSchema,
  TrajectoryEvidenceChunk: evidenceChunkSchema,
  TrajectoryEvidenceClosed: z.strictObject({ closed: z.literal(true) }),
  PluginReadinessQuery: PluginReadinessQuerySchema,
  PluginReadiness: PluginReadinessSchema,
  SkillCatalogueQuery: SkillCatalogueQuerySchema,
  SkillCataloguePage: SkillCataloguePageSchema,
  UserSkillCatalogueQuery: UserSkillCatalogueQuerySchema,
  UserSkillCataloguePage: UserSkillCataloguePageSchema,
  UserSkillDocumentQuery: UserSkillDocumentQuerySchema,
  UserSkillDocument: UserSkillDocumentSchema,
  UserMcpSettingsQuery: UserMcpSettingsQuerySchema,
  UserMcpSettingsRequest: UserMcpSettingsRequestSchema,
  UserMcpSettingsView: UserMcpSettingsViewSchema,
  UserMcpOperationQuery: UserMcpOperationQuerySchema,
  UserMcpOperationResult: UserMcpOperationResultSchema,
  UserMcpToolsQuery: UserMcpToolsQuerySchema,
  UserMcpToolsPage: UserMcpToolsPageSchema,
  HostStatusQuery: HostStatusQuerySchema,
  HostStatus: HostStatusSchema,
  ...schemas,
  BackgroundExecutionQuery: BackgroundExecutionQuerySchema,
  BackgroundExecutionItem: BackgroundExecutionItemSchema,
  BackgroundExecutionPage: BackgroundExecutionPageSchema,
  WorkspaceDirectoryQuery: WorkspaceDirectoryQuerySchema,
  SessionDirectoryQuery: SessionDirectoryQuerySchema,
  BrowserWorkspaceDirectoryQuery: BrowserWorkspaceDirectoryQuerySchema,
  BrowserSessionDirectoryQuery: BrowserSessionDirectoryQuerySchema,
  WorkspaceDirectoryPage: WorkspaceDirectoryPageSchema,
  SessionDirectoryPage: SessionDirectoryPageSchema,
  SessionDirectoryActivity: SessionDirectoryActivitySchema,
  BrowserWorkspaceDirectoryPage: BrowserWorkspaceDirectoryPageSchema,
  BrowserInfo: BrowserInfoSchema,
  BrowserContextQuery: BrowserContextQuerySchema,
  BrowserModelInputQuery: BrowserModelInputQuerySchema,
  BrowserWorkspaceList: BrowserWorkspaceListSchema,
  BrowserSessionList: BrowserSessionListSchema,
  BrowserView: BrowserViewSchema,
  BrowserRunFacts: BrowserRunFactsSchema,
  SelectedContextPage: SelectedContextPageSchema,
  ContextEstimate: z.strictObject({
    cumulativeUsage: RecordedTokenUsageSchema,
    storeId: id,
    sessionId: id,
    runId: id,
    modelId: z.string().min(1).max(256),
    modelInputExecutionId: id,
    contextSelectionId: id,
    highWaterSeq: sequence,
    snapshotCursor: sequence,
    source: z.enum(['reported_baseline', 'local_estimate']),
    measuredInputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    forecastUnavailable: z.literal(true).optional(),
    lastActualInput: z
      .strictObject({
        executionId: id,
        inputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      })
      .optional(),
    estimatedInputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    totalInputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    breakdown: z
      .strictObject({
        mcpTools: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        systemTools: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        systemPrompt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        skills: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        messages: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        projectFiles: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        other: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        mcpToolCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        mcpToolNames: z.array(z.string().min(1).max(4096)).max(100),
        projectFileCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        projectFileNames: z.array(z.string().min(1).max(4096)).max(100),
      })
      .optional(),
    baselineExecutionId: id.optional(),
    modelBindingDigest: etag.optional(),
    contextWindowTokens: z.number().int().positive().optional(),
    usableInputTokens: z.number().int().nonnegative().optional(),
    utilization: z.number().nonnegative().optional(),
    origin: z
      .strictObject({
        storeId: id,
        sessionId: id,
        runId: id,
        executionId: id,
        cutSeq: sequence,
      })
      .optional(),
  }),
  SelectContextResponse: SelectContextResponseSchema,
  ForkSessionResponse: ForkSessionResponseSchema,
  SessionMutationResponse: SessionMutationResponseSchema,
  IncludeResultResponse: IncludeResultResponseSchema,
  PublicView: PublicViewSchema,
  QueryResponse: z.array(PublicViewSchema),
  ExtensionCatalogue: ExtensionCatalogueSchema,
  ExtensionList: z.array(ExtensionCatalogueSchema),
  WorkspaceList: z.array(schemas.Workspace),
  SessionList: z.array(schemas.Session),
  MessageList: z.array(schemas.Message),
  MessageTextQuery: z.strictObject({
    storeId: id,
    seq: sequence,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    offset: sequence,
  }),
  MessageTextChunk: z.strictObject({
    storeId: id,
    sessionId: id,
    messageId: id,
    seq: sequence,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: sequence,
    offset: sequence,
    nextOffset: sequence,
    data: z.string().max(87384),
  }),
  SessionHistoryEntriesQuery: z.strictObject({
    storeId: id,
    upperSeq: sequence,
    afterSeq: sequence,
  }),
  SessionHistoryEntries: z.strictObject({
    storeId: id,
    sessionId: id,
    upperSeq: sequence,
    entries: z
      .array(
        z.strictObject({
          id,
          runId: id.nullable(),
          firstSeq: sequence,
          lastSeq: sequence,
          count: z.number().int().positive(),
        }),
      )
      .max(256),
  }),
  MessageListQuery: z.strictObject({
    limit: z.number().int().min(1).max(200).optional(),
    afterSeq: sequence.optional(),
    upperSeq: sequence.optional(),
    direction: z.literal('older').optional(),
    previews: z.literal('true').optional(),
  }),
  MessageChangesQuery: MessageChangesQuerySchema,
  MessageChangesPage: MessageChangesPageSchema,
  ConversationWindowQuery: ConversationWindowQuerySchema,
  ConversationWindow: ConversationWindowSchema,
  SessionView: SessionViewSchema,
  CommandRequest: CommandRequestSchema,
  ResumeJobReportResponse: ResumeJobReportResponseSchema,
  ResumeRunResponse: ResumeRunResponseSchema,
  RecoverSessionResponse: RecoverSessionResponseSchema,
  SessionReconciliation: SessionReconciliationSchema,
  JobReconcileCommand: JobReconcileCommandSchema,
  PendingInputPage: PendingInputPageSchema,
  PendingInputQueue: PendingInputQueueSchema,
  BeginSessionExportQuery: BeginSessionExportQuerySchema,
  SessionExportPageQuery: SessionExportPageQuerySchema,
  SessionExportTextQuery: SessionExportTextQuerySchema,
  VerifySessionExportQuery: VerifySessionExportQuerySchema,
  BrowserBeginSessionExportQuery: BeginSessionExportQuerySchema.omit({ storeId: true }),
  BrowserSessionExportPageQuery: SessionExportPageQuerySchema.omit({ storeId: true }),
  BrowserSessionExportTextQuery: SessionExportTextQuerySchema.omit({ storeId: true }),
  BrowserVerifySessionExportQuery: VerifySessionExportQuerySchema.omit({ storeId: true }),
  SessionExportManifest: SessionExportManifestSchema,
  SessionExportPage: SessionExportPageSchema,
  SessionExportTextPage: SessionExportTextPageSchema,
  SessionExportCompletion: SessionExportCompletionSchema,
  ...webSearchSchemas(id, modelSettingsReadSet),
};
export { schemas } from './contracts';
export { apiRoutes, OpaqueCredentialRefSchema } from './routes';
