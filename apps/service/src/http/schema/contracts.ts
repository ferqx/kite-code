import { compressionAccountingSchema, compressionPresentationSchema } from '@kite-ai/trajectory';
import { z } from 'zod';
import {
  OutputCollectionRetryRequestSchema,
  OutputFileResolveRequestSchema,
  OutputFileSummarySchema,
  OutputFilesPageSchema,
  OutputFilesQuerySchema,
  OutputFileTargetSchema,
  OutputLibraryPageSchema,
  OutputLibraryQuerySchema,
  OutputLibraryRemovalSchema,
} from './output-files';
import { AuthorizationPolicyReasonSchema, AuthorizationScopeSchema } from './session-logs';

export const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
export const definitionId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.-]+$/);
export const sequence = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .refine((value) => BigInt(value) <= 9223372036854775807n);
export const json = z.json();
const additionalInputContent = z
  .string()
  .max(1048576)
  .refine((content) => new TextEncoder().encode(content).byteLength <= 1048576);
const inputImage = z.strictObject({
  name: z.string().min(1).max(512),
  reference: z.strictObject({
    id,
    storeId: id,
    sessionId: id,
    subjectId: z.string().min(1).max(256),
    scope: z.strictObject({ kind: z.literal('session'), id }),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    size: sequence
      .max(8)
      .refine((value) => BigInt(value) > 0 && BigInt(value) <= 16n * 1024n * 1024n),
    mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  }),
});
const inputFileReference = z.strictObject({
  name: z.string().min(1).max(512),
  uri: z.string().min(1).max(8192).startsWith('file://'),
  reference: z
    .strictObject({
      id: z.string().regex(/^input-file-[A-Za-z0-9_-]{1,100}$/),
      storeId: id,
      sessionId: id,
      subjectId: z.string().min(1).max(256),
      scope: z.strictObject({ kind: z.literal('session'), id }),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      size: sequence.max(16).refine((value) => Number.isSafeInteger(Number(value))),
      mediaType: z.string().min(1).max(256),
    })
    .optional(),
});
const inputFiles = z.array(inputFileReference).max(128);
const inputImages = z.array(inputImage).max(10);
export const steerInput = z.strictObject({
  kind: z.literal('input.steer'),
  queuedInputCommandId: id.optional(),
  content: additionalInputContent,
  images: inputImages.optional(),
  files: inputFiles.optional(),
  targetRunId: id,
  contextSelectionId: id,
  modelId: z.string().min(1).max(256).optional(),
  reasoningEffort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
    .optional(),
});
const extensionInputs = z.array(
  z.strictObject({
    extensionId: definitionId,
    definitionVersion: z.string().min(1).max(128),
    input: json,
  }),
);
const selectedSkills = z.array(z.string().min(1).max(128)).max(256);
export const followUpInput = z.strictObject({
  kind: z.literal('input.follow_up'),
  content: additionalInputContent,
  images: inputImages.optional(),
  files: inputFiles.optional(),
  afterRunId: id.nullable(),
  contextSelectionId: id,
  modelId: z.string().min(1).max(256).optional(),
  reasoningEffort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
    .optional(),
  selectedSkills: selectedSkills.optional(),
  extensionInputs: extensionInputs.optional(),
});
const approvalAnswer = z.discriminatedUnion('decision', [
  z.strictObject({ kind: z.literal('approval'), decision: z.literal('approve'), optionId: id }),
  z.strictObject({ kind: z.literal('approval'), decision: z.literal('deny') }),
]);
const questionAnswer = z.strictObject({ kind: z.literal('question'), answers: json });
const planReviewAnswer = z.strictObject({
  kind: z.literal('plan_review'),
  decision: z.enum(['approve', 'deny', 'revise']),
  feedback: z.string().max(8192).optional(),
  asUserMessage: z.literal(true).optional(),
});
const interactionAnswer = z.discriminatedUnion('kind', [
  approvalAnswer,
  questionAnswer,
  planReviewAnswer,
]);
const interaction = z.object({
  id,
  originStoreId: id,
  sessionId: id,
  runId: id.nullable(),
  executionId: id,
  attempt: z.number().int().min(1),
  presentationSessionId: id,
  ancestry: z.array(id),
  kind: z.enum(['approval', 'question', 'plan_review']),
  definitionId: z.string().min(1).max(512),
  definitionVersion: z.string().min(1),
  inputDigest: z.string(),
  policyRevision: z.string(),
  requiredRefs: z.array(
    z.object({
      extensionId: z.string().min(1).max(128),
      definitionVersion: z.string(),
      requirementId: z.string().min(1).max(512),
      revision: sequence,
      phase: z.enum(['dispatch', 'completion', 'both']),
      sessionId: id,
      runId: id,
      executionId: id.optional(),
      attempt: z.number().int().optional(),
      recordKey: z.string(),
    }),
  ),
  request: json,
  answer: interactionAnswer.nullable(),
  revision: sequence,
  acceptedDecisionRevision: sequence.nullable(),
  state: z.enum(['pending', 'answered', 'cancelled']),
});
export const runStatus = z.enum([
  'running',
  'waiting_interaction',
  'waiting_execution',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);
const toolCall = z.object({ id, name: z.string(), arguments: z.string() });
const lifecycleProfile = z.strictObject({
  dataRoot: z.string().min(1).max(8192),
  name: z.string().min(1).max(64),
  accessKey: z.string().min(1).max(256),
});
const serviceLifecycle = z.strictObject({
  lifecycleVersion: z.literal(1),
  profile: lifecycleProfile,
  instanceId: id,
  buildId: z.string().min(1).max(256),
  apiMajor: z.number().int().min(1).max(2147483647),
  capabilities: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,127}$/)).max(64),
  dataAvailability: z.enum(['available', 'unavailable']),
  state: z.enum(['accepting', 'draining', 'closed', 'drain_failed']),
  busy: z.boolean(),
  reasons: z.array(z.enum(['admission', 'dispatch', 'execution', 'background', 'cleanup'])).max(5),
});
const serverIdentity = z.object({
  subjectId: z.string().min(1).max(256).optional(),
  instanceId: id,
  buildId: z.string().min(1),
  apiMajor: z.number().int(),
  capabilities: z.array(z.string()),
  profile: z.object({ dataRoot: z.string(), name: z.string(), accessKey: z.string() }),
});
const executionOutputRecord = z.object({
  executionId: id,
  seq: sequence,
  throughSeq: sequence,
  stream: z.enum(['stdout', 'stderr', 'progress']),
  content: z.string(),
  droppedBytes: sequence.nullable(),
});
export const executionStatus = z.enum([
  'planned',
  'dispatching',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'outcome_unknown',
]);
const modelInputItem = z.object({
  seq: sequence,
  executionId: id,
  sessionId: id,
  runId: id.nullable(),
  originCommandId: id,
  rootWorkCommandId: id,
  rootWorkSeq: sequence,
  attempt: z.number().int().min(1),
  status: executionStatus,
  confirmation: z.enum(['succeeded', 'unconfirmed']),
  modelId: z.string().min(1),
});
const modelRequest = z.object({
  modelId: z.string().min(1),
  requestId: id,
  messages: z.array(
    z.object({
      role: z.enum(['system', 'user', 'assistant', 'tool']),
      content: z.string(),
      images: z
        .array(
          z.strictObject({
            mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
            data: z.string().min(1),
          }),
        )
        .optional(),
      toolCalls: z.array(toolCall).optional(),
      toolCallId: z.string().optional(),
      sourceIds: z.array(z.string()).optional(),
    }),
  ),
  tools: z.array(
    z.object({
      id: z.string().min(1),
      definitionVersion: z.string().min(1),
      description: z.string().optional(),
      inputSchema: z.record(z.string(), json),
    }),
  ),
});

export const etag = z.string().regex(/^[a-f0-9]{64}$/);
const modelAdapterMetadata = z.discriminatedUnion('availability', [
  z.object({
    availability: z.literal('available'),
    adapterId: z.string(),
    adapterVersion: z.string(),
    provider: z.discriminatedUnion('availability', [
      z.object({ availability: z.literal('available'), family: z.string(), modelId: z.string() }),
      z.object({ availability: z.literal('unavailable'), reason: z.string() }),
    ]),
    settings: z.object({
      protocol: z.enum(['chat-completions', 'responses']).optional(),
      temperature: z.number().optional(),
      topP: z.number().optional(),
      maxOutputTokens: z.number().optional(),
      reasoningEffort: z
        .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
        .optional(),
      maxRetries: z.number().int().min(0),
      maxSteps: z.number().int().min(1),
      allowSystemInMessages: z.boolean(),
      includeUsage: z.boolean().optional(),
    }),
    transformation: z.object({ id: z.string(), version: z.string() }),
  }),
  z.object({ availability: z.literal('unavailable'), reason: z.literal('adapter_opaque') }),
]);
const modelAuthorizationMetadata = z.discriminatedUnion('availability', [
  z.object({ availability: z.literal('unavailable'), reason: z.literal('not_dispatched') }),
  z.object({
    availability: z.literal('available'),
    allowed: z.literal(true),
    revision: z.string(),
    definitionVersion: z.string(),
    inputDigest: etag,
    controlReads: z
      .array(
        z.object({
          kind: z.enum(['permission.mode', 'workspace.trust', 'session.execution_root']),
          scope: z.string(),
          revision: sequence,
        }),
      )
      .max(4)
      .optional(),
    policy: z.object({ namespace: z.string(), version: z.string(), data: json }).nullable(),
  }),
]);
const modelInputMetadata = z.union([
  z.object({
    version: z.literal(1),
    adapter: modelAdapterMetadata,
    assembly: z.object({
      extensions: z.array(z.object({ id: z.string(), version: z.string() })),
      tools: z.array(
        z.object({ id: z.string(), definitionVersion: z.string(), extensionId: z.string() }),
      ),
      capabilitySnapshotDigest: etag.nullable(),
    }),
    context: z.object({
      transformationId: z.literal('kite.model-request'),
      transformationVersion: z.enum(['1', '2']),
      messageOrder: z.literal('request.messages'),
      sourceOrder: z.literal('request.messages[].sourceIds'),
      sources: z.array(z.object({ id: z.string(), digest: z.string() })),
    }),
    authorization: modelAuthorizationMetadata,
  }),
  z.object({
    version: z.literal(1),
    adapter: z.object({
      availability: z.literal('unavailable'),
      reason: z.enum(['not_recorded', 'unsupported_version']),
    }),
    assembly: z.null(),
    context: z.null(),
    authorization: modelAuthorizationMetadata,
  }),
]);
const permissionMode = z.enum(['accept_edits', 'auto', 'full']);
const permissionFailure = z.strictObject({
  status: z.enum(['failed', 'outcome_unknown']),
  code: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,127}$/)
    .optional(),
});
function permissionMutation<
  K extends 'permission.mode' | 'workspace.trust' | 'permission.grants.clear',
  T extends z.ZodType,
>(kind: K, applied: T) {
  const identity = { commandId: id, kind: z.literal(kind) };
  return z.discriminatedUnion('state', [
    z.object({ ...identity, state: z.literal('pending'), receipt: z.strictObject({}) }),
    z.object({ ...identity, state: z.literal('applied'), receipt: applied }),
    z.object({
      ...identity,
      state: z.literal('failed'),
      receipt: permissionFailure.extend({ status: z.literal('failed') }),
    }),
    z.object({
      ...identity,
      state: z.literal('outcome_unknown'),
      receipt: permissionFailure.extend({ status: z.literal('outcome_unknown') }),
    }),
  ]);
}
export const opaqueCredentialRef = z.string().regex(/^credential:[0-9a-f-]{36}$/);
const configurationEdit = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('set'),
    path: z
      .array(
        z.union([
          z
            .string()
            .min(1)
            .max(128)
            // biome-ignore lint/suspicious/noControlCharactersInRegex: Configuration property names must reject control characters.
            .regex(/^(?!(?:__proto__|constructor|prototype)$)[^\u0000-\u001f\u007f]+$/),
          z.number().int().min(0).max(4096),
        ]),
      )
      .min(1)
      .max(32),
    value: json,
  }),
  z.strictObject({
    kind: z.literal('remove'),
    path: z
      .array(
        z.union([
          z
            .string()
            .min(1)
            .max(128)
            // biome-ignore lint/suspicious/noControlCharactersInRegex: Configuration property names must reject control characters.
            .regex(/^(?!(?:__proto__|constructor|prototype)$)[^\u0000-\u001f\u007f]+$/),
          z.number().int().min(0).max(4096),
        ]),
      )
      .min(1)
      .max(32),
  }),
]);

export const modelSettingsReadSet = z.strictObject({
  userEtag: etag,
  workspaceEtag: etag.nullable(),
  explicitDigest: etag,
  effectiveDigest: etag,
});
const providerEffortSelection = z
  .array(z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultar']))
  .min(1)
  .max(6)
  .refine((values) => new Set(values).size === values.length)
  .meta({ uniqueItems: true })
  .nullable();
const reasoningEffortValue = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultar',
]);
const modelRoleTarget = z.strictObject({
  model: definitionId,
  reasoningEffort: reasoningEffortValue.optional(),
});
const modelRoleConfiguration = z.strictObject({
  model: definitionId,
  reasoningEffort: reasoningEffortValue.optional(),
  purposes: z
    .strictObject({
      sessionTitle: modelRoleTarget.optional(),
      autoApproval: modelRoleTarget.optional(),
    })
    .optional(),
});
const modelSettingsOperation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('enabled'), modelId: definitionId, enabled: z.boolean() }),
  z.strictObject({ kind: z.literal('default'), modelId: definitionId }),
  z.strictObject({
    kind: z.literal('contextWindow'),
    modelId: definitionId,
    contextWindowTokens: z.number().int().positive().nullable(),
  }),
  z.strictObject({
    kind: z.literal('providerEfforts'),
    connectionId: etag,
    choices: providerEffortSelection,
  }),
  z.strictObject({
    kind: z.literal('effort'),
    modelId: definitionId,
    reasoningEffort: reasoningEffortValue.nullable(),
  }),
  z.strictObject({
    kind: z.literal('modelRole'),
    role: z.literal('fast'),
    value: modelRoleConfiguration.nullable(),
  }),
]);
const modelSettingsMarker = z.strictObject({
  expectedReadSet: modelSettingsReadSet,
  operation: modelSettingsOperation,
});
const modelAlias = z
  .string()
  .min(1)
  .max(120)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Display aliases must be single-line text.
  .regex(/^[^\s\x00-\x1f\x7f](?:[^\x00-\x1f\x7f]*[^\s\x00-\x1f\x7f])?$/);
const providerSettingsOperation = z.strictObject({
  kind: z.enum(['upsert', 'remove']).optional(),
  name: z
    .string()
    .min(1)
    .max(120)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Provider labels deliberately exclude ASCII controls.
    .regex(/^[^\x00-\x1f\x7f]+$/)
    .optional(),
  provider: z.enum(['openai', 'deepseek', 'compatible', 'ollama', 'codex']),
  protocol: z.enum(['chat-completions', 'responses']).optional(),
  connectionId: etag.nullable(),
  baseURL: z.string().min(1).max(4096),
  modelNames: z.array(z.string().min(1).max(256)),
  modelChanges: z
    .array(
      z.strictObject({
        modelId: definitionId,
        enabled: z.boolean().optional(),
        newName: z.string().min(1).max(256).optional(),
        alias: modelAlias.nullable().optional(),
        contextWindowTokens: z.number().int().positive().nullable().optional(),
      }),
    )
    .min(1)
    .optional(),
  effortChoices: providerEffortSelection.optional(),
  removeModelNames: z.array(z.string().min(1).max(256)).min(1).optional(),
  initialModelSettings: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(256),
        enabled: z.boolean(),
        alias: modelAlias.optional(),
        contextWindowTokens: z.number().int().positive().optional(),
      }),
    )
    .min(1)
    .optional(),
  credential: z.enum(['keep', 'replace', 'none']),
});
const providerSettingsMarker = z.strictObject({
  expectedReadSet: modelSettingsReadSet,
  operation: providerSettingsOperation,
});
const legacyHostMutation = z.object({
  commandId: id,
  originStoreId: id,
  scope: z.enum(['user', 'workspace']),
  workspaceId: id.optional(),
  ifMatch: etag.optional(),
  kind: z.enum([
    'config.patch',
    'config.repair',
    'credential.put',
    'credential.revoke',
    'model_settings.update',
    'provider_settings.update',
  ]),
  credentialOwner: z.enum(['models', 'profile']).optional(),
  modelSettings: modelSettingsMarker.optional(),
  providerSettings: providerSettingsMarker.optional(),
  state: z.enum(['pending', 'applied', 'failed', 'outcome_unknown']),
  receipt: z.union([
    z.strictObject({}),
    z.strictObject({ status: z.literal('applied'), etag }),
    z.strictObject({
      status: z.literal('applied'),
      etag,
      credentialState: z.enum(['unchanged', 'stored']),
      configurationState: z.literal('published'),
      opaqueRef: opaqueCredentialRef.optional(),
    }),
    z.strictObject({
      status: z.literal('applied'),
      opaqueRef: opaqueCredentialRef,
      persistence: z.enum(['os', 'temporary']),
    }),
    z.strictObject({
      status: z.enum(['failed', 'outcome_unknown']),
      code: z.string().regex(/^[a-z0-9_]{1,128}$/),
    }),
    z.strictObject({
      status: z.enum(['failed', 'outcome_unknown']),
      code: z.string().regex(/^[a-z0-9_]{1,128}$/),
      credentialState: z.enum(['unchanged', 'stored', 'outcome_unknown']),
      configurationState: z.enum(['not_attempted', 'outcome_unknown']),
      opaqueRef: opaqueCredentialRef.optional(),
    }),
  ]),
});

const pdfTextNumber = z.number().finite().min(-10_000_000).max(10_000_000);
const PdfTextLayerSchema = z.strictObject({
  status: z.enum(['available', 'empty', 'unavailable']),
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
  items: z
    .array(
      z.strictObject({
        text: z.string().max(16384),
        transform: z.array(pdfTextNumber).length(6),
        width: z.number().finite().min(0).max(10_000_000),
        height: z.number().finite().min(0).max(10_000_000),
        ascent: z.number().finite().min(-4).max(4).nullable(),
        descent: z.number().finite().min(-4).max(4).nullable(),
        vertical: z.boolean(),
        dir: z.enum(['ltr', 'rtl', 'ttb']),
        fontFamily: z.enum(['sans-serif', 'serif', 'monospace']),
        hasEOL: z.boolean(),
      }),
    )
    .max(10000),
});

export const forkModel = z.strictObject({
  modelId: definitionId,
  reasoningEffort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
    .optional(),
});

export const schemas = {
  OutputFileTarget: OutputFileTargetSchema,
  OutputPdfPageRequest: z.strictObject({
    expectedStoreId: id,
    target: OutputFileTargetSchema,
    page: z.number().int().min(1).max(100000),
  }),
  OutputPdfPage: z.strictObject({
    textLayer: PdfTextLayerSchema.optional(),
    page: z.number().int().min(1),
    totalPages: z.number().int().min(1),
    mediaType: z.literal('image/png'),
    data: z
      .string()
      .min(8)
      .max(24 * 1024 * 1024)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
  OutputFileSummary: OutputFileSummarySchema,
  OutputFilesPage: OutputFilesPageSchema,
  OutputFilesQuery: OutputFilesQuerySchema,
  OutputLibraryPage: OutputLibraryPageSchema,
  OutputLibraryQuery: OutputLibraryQuerySchema,
  OutputLibraryRemoval: OutputLibraryRemovalSchema,
  OutputFileResolveRequest: OutputFileResolveRequestSchema,
  OutputCollectionRetryRequest: OutputCollectionRetryRequestSchema,
  OutputFileResolution: z.strictObject({
    summary: OutputFileSummarySchema,
    reference: z.strictObject({
      id,
      storeId: id,
      sessionId: id,
      subjectId: z.string().min(1).max(256),
      scope: z.strictObject({ kind: z.enum(['session', 'execution', 'message']), id }),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      size: sequence,
      mediaType: z.string().min(1).max(256),
    }),
  }),
  PrepareInputFromOutputRequest: z.strictObject({
    expectedStoreId: id,
    targetSessionId: id,
    importId: id.max(100),
    source: OutputFileTargetSchema,
    preparationId: id,
  }),
  PrepareWorkingInputsRequest: z.strictObject({
    expectedStoreId: id,
    targetSessionId: id,
    commandId: id,
    files: inputFiles,
  }),
  WorkingInputsResponse: z.strictObject({ files: inputFiles }),
  InputImage: inputImage,
  InputFileReference: inputFileReference,
  InputFileUploadQuery: z.strictObject({
    expectedStoreId: id,
    id: id.max(100),
    name: z.string().min(1).max(512),
    mediaType: z.string().min(1).max(256),
    size: sequence.max(9).refine((value) => BigInt(value) <= 256n * 1024n * 1024n),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  InputFileReleaseRequest: z.strictObject({ expectedStoreId: id }),
  InputFileImport: z.strictObject({
    id: id.max(100),
    sessionId: id,
    subjectId: z.string().min(1).max(256),
    originStoreId: id,
    name: z.string().min(1).max(512),
    uri: z.string().startsWith('file://'),
    reference: inputFileReference.shape.reference.unwrap(),
    state: z.enum(['prepared', 'bound', 'released']),
    boundCommandId: id.nullable(),
    createdAt: z.number().int().nonnegative(),
  }),
  InputImageUploadRequest: z.strictObject({
    expectedStoreId: id,
    id: id.max(100),
    name: z.string().min(1).max(512),
    mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
    data: z
      .string()
      .min(4)
      .max(24 * 1024 * 1024)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
  ModelInputMetadata: modelInputMetadata,
  PermissionControlQuery: z.strictObject({ storeId: id }),
  PermissionModeState: z.object({
    storeId: id,
    sessionId: id,
    scopeSessionId: id,
    mode: permissionMode,
    revision: sequence,
    defaultMode: permissionMode,
    defaultRevision: sequence,
  }),
  WorkspaceTrustState: z.object({
    storeId: id,
    workspaceId: id,
    status: z.enum(['trusted', 'untrusted', 'scope_changed']),
    trusted: z.boolean(),
    revision: sequence,
    canonicalIdentity: etag,
    externalReadScopeDigest: etag,
    readScopes: z
      .array(z.object({ kind: definitionId, description: z.string().min(1).max(2048) }))
      .min(1)
      .max(16),
  }),
  SetPermissionModeRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    mode: permissionMode,
    ifRevision: sequence,
    makeDefault: z.boolean(),
    ifDefaultRevision: sequence,
  }),
  SetWorkspaceTrustRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    canonicalIdentity: etag,
    externalReadScopeDigest: etag,
    workspaceOnly: z.literal(true).optional(),
    trusted: z.boolean(),
    ifRevision: sequence,
  }),
  PermissionGrantQuery: z.strictObject({
    storeId: id,
    afterSeq: sequence.optional(),
    upperSeq: sequence.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  PermissionGrantPage: z.object({
    storeId: id,
    sessionId: id,
    revision: sequence,
    items: z
      .array(
        z.object({
          seq: sequence,
          grant: z.object({
            id,
            originStoreId: id,
            sessionId: id,
            workspaceId: id,
            kind: z.enum(['tool', 'job']),
            definitionId: z.string().min(1).max(512),
            definitionVersion: z.string().min(1).max(128),
            inputDigest: etag,
            ruleId: z.string().min(1).max(8192),
            contractId: z.string().min(1).max(8192),
            scope: json,
            scopeDigest: etag,
            bindings: z
              .array(
                z.object({
                  kind: z.enum(['model', 'tool', 'job']),
                  definitionId: z.string().min(1).max(512),
                  definitionVersion: z.string().min(1).max(128),
                }),
              )
              .min(1)
              .max(32),
            presentation: z.object({ label: z.string().min(1), details: z.array(z.string()) }),
            interactionId: id,
            decisionRevision: sequence,
            executionId: id,
          }),
        }),
      )
      .max(200),
    highWaterSeq: sequence,
    upperSeq: sequence,
    nextAfterSeq: sequence.nullable(),
    snapshotCursor: sequence,
  }),
  ClearPermissionGrantsRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    ifRevision: sequence,
  }),
  PermissionMutation: z.union([
    permissionMutation(
      'permission.mode',
      z.strictObject({
        status: z.literal('applied'),
        mode: permissionMode,
        revision: sequence,
        makeDefault: z.boolean(),
        defaultRevision: sequence,
      }),
    ),
    permissionMutation(
      'workspace.trust',
      z.strictObject({
        status: z.literal('applied'),
        trusted: z.boolean(),
        revision: sequence,
        canonicalIdentity: etag,
        externalReadScopeDigest: etag,
      }),
    ),
    permissionMutation(
      'permission.grants.clear',
      z.strictObject({
        status: z.literal('applied'),
        sessionId: id,
        revision: sequence,
      }),
    ),
  ]),
  ModelInputQuery: z.strictObject({
    storeId: id,
    afterSeq: sequence.optional(),
    upperSeq: sequence.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  ModelInputPage: z.object({
    storeId: id,
    sessionId: id,
    rootSessionId: id,
    items: z.array(modelInputItem).max(200),
    highWaterSeq: sequence,
    upperSeq: sequence,
    nextAfterSeq: sequence.nullable(),
    snapshotCursor: sequence,
  }),
  ModelInputSnapshot: z.object({
    storeId: id,
    sessionId: id,
    rootSessionId: id,
    runId: id.nullable(),
    executionId: id,
    originCommandId: id,
    rootWorkCommandId: id,
    rootWorkSeq: sequence,
    attempt: z.number().int().min(1),
    status: executionStatus,
    confirmation: z.enum(['succeeded', 'unconfirmed']),
    bodyHash: z.string().regex(/^[a-f0-9]{64}$/),
    bodyBytes: sequence,
    snapshotCursor: sequence,
    request: modelRequest,
    metadata: modelInputMetadata,
  }),
  ModelOutputQuery: z.strictObject({ storeId: id }),
  ModelOutputSnapshot: z.object({
    storeId: id,
    sessionId: id,
    rootSessionId: id,
    runId: id.nullable(),
    executionId: id,
    originCommandId: id,
    rootWorkCommandId: id,
    rootWorkSeq: sequence,
    attempt: z.number().int().min(1),
    status: executionStatus,
    bodyHash: etag,
    bodyBytes: sequence,
    contentBytes: sequence,
    reasoningBytes: sequence,
    snapshotCursor: sequence,
    output: z.object({
      content: z.string(),
      reasoning: z.string(),
      toolCalls: z.array(toolCall),
      complete: z.boolean(),
    }),
  }),
  ContextSelection: z.object({
    id,
    sessionId: id,
    previousSelectionId: id.nullable(),
    boundaryMessageId: id.nullable(),
    boundarySeq: sequence,
    tailFromSeq: sequence,
    ranges: z.array(z.object({ afterSeq: sequence, throughSeq: sequence })),
  }),
  ResultContextSource: z.object({
    id,
    seq: sequence,
    sessionId: id,
    createdSelectionId: id,
    executionId: id,
    resultRevision: sequence,
    originStoreId: id,
    inclusion: z.enum(['automatic', 'explicit']),
    agentCompletion: z
      .object({ dispatchRunId: id, remaining: z.number().int().nonnegative() })
      .optional(),
    result: json,
  }),
  ContextEstimateQuery: z.strictObject({
    storeId: id,
    executionId: id,
    atTurnEnd: z.literal('true').optional(),
    includeBreakdown: z.literal('true').optional(),
    includeModelBinding: z.literal('true').optional(),
  }),
  ContextQuery: z.strictObject({
    storeId: id,
    contextSelectionId: id.optional(),
    afterSeq: sequence.optional(),
    upperSeq: sequence.optional(),
    messageLimit: z.number().int().min(1).max(200).optional(),
    afterSourceId: id.optional(),
    sourceLimit: z.number().int().min(1).max(100).optional(),
    byteLimit: z
      .number()
      .int()
      .min(1024)
      .max(8 * 1024 * 1024)
      .optional(),
  }),
  SelectContextRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedContextSelectionId: id,
    boundary: z.strictObject({ messageId: id, seq: sequence }).nullable(),
  }),
  ForkSessionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedContextSelectionId: id,
    boundary: z
      .strictObject({ messageId: id, seq: sequence, before: z.literal(true).optional() })
      .nullable()
      .optional(),
    desktop: z.strictObject({ model: forkModel.optional() }).optional(),
    newSessionId: id,
    title: z.string().min(1).max(512),
  }),
  RenameSessionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    ifRevision: sequence,
    title: z
      .string()
      .min(1)
      .max(512)
      .refine((value) => value.trim().length > 0),
  }),
  DeleteSessionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    ifRevision: sequence,
  }),
  CompressContextRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedContextSelectionId: id,
    focus: z.string().optional(),
    modelId: definitionId.optional(),
    reasoningEffort: z
      .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
      .optional(),
  }),
  ResetCompressionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedContextSelectionId: id,
    expectedCompressionId: id.nullable(),
  }),
  CompressionRecord: z.object({
    id,
    originSessionId: id,
    originCompressionId: id,
    sessionId: id,
    contextSelectionId: id,
    originStoreId: id,
    modelExecutionId: id,
    runId: id,
    coveredThroughSeq: sequence,
    publishedSeq: sequence,
    previousCompressionId: id.nullable(),
    compressor: z.object({
      id: z.string().min(1).max(128),
      version: z.string().min(1).max(128),
      snapshot: json,
    }),
    trigger: z.enum(['manual', 'automatic']),
    compression: compressionPresentationSchema.optional(),
  }),
  IncludeResultRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedContextSelectionId: id,
    resultRevision: sequence,
    targetRunId: id.optional(),
  }),
  SteerCommandRequest: steerInput
    .extend({ expectedStoreId: id, commandId: id })
    .refine(
      (value) => value.content.trim().length > 0 || !!value.images?.length || !!value.files?.length,
    ),
  FollowUpCommandRequest: followUpInput
    .extend({ expectedStoreId: id, commandId: id })
    .refine(
      (value) => value.content.trim().length > 0 || !!value.images?.length || !!value.files?.length,
    ),
  InputListQuery: z.strictObject({
    storeId: id,
    kind: z.enum(['input.steer', 'input.follow_up']).optional(),
    targetRunId: id.optional(),
    afterSeq: sequence.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  PendingInputQueueQuery: z.strictObject({
    storeId: id,
    afterOrder: sequence.optional(),
    limit: z.number().int().min(1).max(200).optional(),
    expectedRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
  WithdrawPendingInputRequest: z.strictObject({
    kind: z.literal('input.withdraw'),
    expectedStoreId: id,
    commandId: id,
    targetCommandId: id,
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  ReorderPendingInputsRequest: z.strictObject({
    kind: z.literal('input.reorder'),
    expectedStoreId: id,
    commandId: id,
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
    commandIds: z.array(id).max(4096),
  }),
  Interaction: interaction,
  InteractionPage: z.object({
    interactions: z.array(interaction),
    nextAfterId: id.nullable(),
    snapshotCursor: sequence,
  }),
  AnswerInteractionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedRevision: sequence,
    answer: interactionAnswer,
  }),
  InteractionListQuery: z.strictObject({
    storeId: id,
    origin: z.enum(['current', 'all']).optional(),
    afterId: id.optional(),
    limit: z.number().int().min(1).max(100).optional(),
    state: z.enum(['pending', 'answered', 'cancelled']).optional(),
  }),
  ModelSettingsView: z.object({
    storeId: id,
    scope: z.enum(['user', 'workspace']),
    workspaceId: id.optional(),
    readSet: modelSettingsReadSet.nullable(),
    defaultModelId: definitionId.nullable(),
    credentialReadiness: z
      .strictObject({
        modelId: definitionId,
        status: z.enum(['available', 'not_required', 'unavailable']),
      })
      .optional(),
    providerEfforts: z
      .array(z.strictObject({ connectionId: etag, choices: providerEffortSelection }))
      .optional(),
    modelRoles: z
      .object({
        fast: modelRoleConfiguration.optional(),
      })
      .optional(),
    models: z.array(
      z.object({
        id: definitionId,
        enabled: z.boolean(),
        configured: z.boolean(),
        provider: z.string().optional(),
        protocol: z.enum(['chat-completions', 'responses']).optional(),
        model: z.string().optional(),
        alias: modelAlias.optional(),
        connectionId: etag.optional(),
        modelBindingDigest: etag.optional(),
        contextWindowTokens: z.number().int().positive().optional(),
        usableInputTokens: z.number().int().nonnegative().optional(),
        contextWindowDefaultTokens: z.number().int().positive().optional(),
        contextWindowEditable: z.boolean().optional(),
        reasoningEffort: z
          .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
          .nullable()
          .optional(),
        reasoningEffortChoices: z
          .array(z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar']))
          .max(8)
          .optional(),
        reasoningEffortSupport: z.enum(['compatible_wire', 'unsupported']).optional(),
        reasoningEffortReadonlyReason: z
          .enum(['model_settings_override', 'model_reasoning_effort_unsupported'])
          .nullable()
          .optional(),
        diagnostics: z.array(z.string().regex(/^[a-z0-9_]{1,128}$/)),
      }),
    ),
    errors: z.array(z.string().regex(/^[a-z0-9_]{1,128}$/)),
  }),
  ModelSettingsOperation: modelSettingsOperation,
  ModelSettingsRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    workspaceId: id.optional(),
    expectedReadSet: modelSettingsReadSet,
    operation: modelSettingsOperation,
  }),
  ProviderSettingsView: z.object({
    storeId: id,
    readSet: modelSettingsReadSet.nullable(),
    providers: z
      .array(
        z.object({
          id: z.enum(['openai', 'deepseek', 'compatible', 'ollama', 'codex']),
          label: z.string(),
          defaultBaseURL: z.string(),
          requiresCredential: z.boolean(),
          connections: z.array(
            z.object({
              id: etag,
              name: z.string().optional(),
              modelIds: z.array(definitionId).optional(),
              defaultModelIds: z.array(definitionId).optional(),
              roleModelIds: z.array(definitionId).optional(),
              baseURL: z.string(),
              hasCredential: z.boolean(),
              credentialReadiness: z.enum(['available', 'not_required', 'unavailable']).optional(),
              protocol: z.enum(['chat-completions', 'responses']),
              modelNames: z.array(z.string()),
              canWrite: z.boolean(),
            }),
          ),
        }),
      )
      .length(5),
    errors: z.array(z.string().regex(/^[a-z0-9_]{1,128}$/)),
  }),
  ProviderDiscoveryRequest: z.strictObject({
    expectedStoreId: id,
    expectedReadSet: modelSettingsReadSet,
    operation: providerSettingsOperation.omit({
      modelNames: true,
      removeModelNames: true,
      initialModelSettings: true,
      modelChanges: true,
      effortChoices: true,
      kind: true,
    }),
    secret: z.string().min(1).max(65536).optional(),
  }),
  ProviderDiscoveryView: z.object({
    storeId: id,
    readSet: modelSettingsReadSet,
    operation: providerSettingsOperation.omit({
      modelNames: true,
      removeModelNames: true,
      initialModelSettings: true,
      modelChanges: true,
      effortChoices: true,
      kind: true,
    }),
    modelNames: z.array(z.string().min(1).max(256)).min(1),
  }),
  ProviderSettingsOperation: providerSettingsOperation,
  ProviderSettingsRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedReadSet: modelSettingsReadSet,
    operation: providerSettingsOperation,
    secret: z.string().min(1).max(65536).optional(),
  }),
  ConfigurationReadQuery: z.strictObject({ storeId: id.optional(), workspaceId: id.optional() }),
  ModelSettingsReadQuery: z.strictObject({
    storeId: id,
    workspaceId: id.optional(),
    includeModelBinding: z.literal('true').optional(),
    checkModelCredential: z.literal('true').optional(),
    credentialModelId: definitionId.optional(),
  }),
  HostMutationQuery: z.strictObject({ storeId: id }),
  ConfigurationView: z.object({
    storeId: id.optional(),
    scope: z.enum(['user', 'workspace']),
    workspaceId: id.optional(),
    etag,
    raw: json.nullable(),
    effective: json.nullable(),
    snapshot: json.nullable(),
    errors: z.array(z.string()).max(32),
  }),
  ConfigurationPatchRequest: z.strictObject({
    commandId: id,
    expectedStoreId: id,
    ifMatch: etag,
    workspaceId: id.optional(),
    operations: z.array(configurationEdit).min(1).max(64),
  }),
  ConfigurationRepairRequest: z.strictObject({
    commandId: id,
    expectedStoreId: id,
    ifMatch: etag,
    workspaceId: id.optional(),
    value: z.record(z.string(), json),
  }),
  CredentialPutRequest: z.strictObject({
    commandId: id,
    expectedStoreId: id,
    secret: z.string().min(1).max(65536),
    credentialOwner: z.enum(['models', 'profile']).optional(),
  }),
  CredentialRevokeRequest: z.strictObject({
    commandId: id,
    expectedStoreId: id,
    credentialOwner: z.enum(['models', 'profile']).optional(),
  }),
  HostMutation: z.union([
    legacyHostMutation,
    legacyHostMutation
      .extend({
        kind: z.literal('model_settings.update'),
        modelSettings: modelSettingsMarker,
        providerSettings: z.never().optional(),
        state: z.literal('applied'),
        receipt: z.strictObject({
          status: z.literal('applied'),
          etag,
          postReadSet: modelSettingsReadSet,
        }),
      })
      .strict(),
  ]),
  ServiceLifecycle: serviceLifecycle,
  ShutdownServiceRequest: z.strictObject({
    lifecycleVersion: z.literal(1),
    expectedProfile: lifecycleProfile,
    expectedInstanceId: id,
    mode: z.enum(['if_idle', 'cancel']),
  }),
  ShutdownServiceResponse: z.strictObject({
    lifecycleVersion: z.literal(1),
    accepted: z.literal(true),
    lifecycle: serviceLifecycle,
  }),
  ServerInfo: z.discriminatedUnion('dataAvailability', [
    serverIdentity.extend({ dataAvailability: z.literal('available'), storeId: id }),
    serverIdentity.extend({ dataAvailability: z.literal('unavailable'), storeId: id.optional() }),
  ]),
  Problem: z.object({
    code: z.string(),
    message: z.string(),
    scope: z.string(),
    resourceId: z.string().optional(),
    requestId: id,
    retryable: z.boolean(),
    outcome: z.string().optional(),
  }),
  Workspace: z.object({ id, rootUri: z.string(), name: z.string() }),
  WorkspaceRemoval: z.strictObject({
    commandId: id,
    originStoreId: id,
    subjectId: z.string().min(1).max(256),
    workspaceId: id,
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    removedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    deletedRoots: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    deletedSessions: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    outcome: z.literal('workspace_removed'),
    stopConfirmed: z.literal(false),
  }),
  RemoveWorkspaceRequest: z.strictObject({ expectedStoreId: id, commandId: id }),
  Session: z.object({
    id,
    workspaceId: id,
    parentSessionId: id.nullable(),
    rootSessionId: id.optional(),
    title: z.string(),
    controlRevision: sequence,
    contextSelectionId: id,
    nextSeq: sequence,
    deletedAt: z.number().nullable(),
    historyPurgedAt: z.number().int().nonnegative().optional(),
  }),
  Command: z.object({
    id,
    sessionId: id,
    kind: z.string(),
    status: z.enum(['accepted', 'applied', 'rejected', 'needs_review']),
    receipt: json,
    dispatchFailure: z.object({ code: id, instanceId: id }).optional(),
    originStoreId: id,
    subjectId: z.string().min(1).max(256).optional(),
    requestDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    cancelRequestedAt: z.number().nullable(),
  }),
  Run: z.object({
    id,
    sessionId: id,
    originCommandId: id,
    originStoreId: id,
    compressionReset: z.literal(true).optional(),
    transcriptExcluded: z.literal(true).optional(),
    carrierExecutionId: id.optional(),
    agentContinuationOf: id.optional(),
    conversationTurnId: id.optional(),
    rootWorkCommandId: id.optional(),
    rootWorkSeq: sequence.optional(),
    status: runStatus,
    isActive: z.boolean(),

    configuration: json.optional(),
    createdAt: z.number(),
    finishedAt: z.number().nullable(),
    reason: z.string().nullable(),
  }),
  Execution: z.object({
    id,
    authorization: z
      .object({
        dispatched: z.boolean(),
        policy: z
          .object({
            evidenceId: id,
            reason: AuthorizationPolicyReasonSchema,
            sourceExecutionId: id.optional(),
            checkExecutionId: id.optional(),
            requestedScope: AuthorizationScopeSchema.optional(),
            effectiveScope: AuthorizationScopeSchema.optional(),
          })
          .optional(),
        check: z
          .object({
            executionId: id,
            status: executionStatus,
            decision: z.enum(['approve_once', 'reject', 'ask_user', 'unavailable']),
            reason: z.string().max(8192),
            requireApproval: z.boolean(),
          })
          .optional(),
        human: z
          .object({
            interactionId: id,
            state: z.enum(['pending', 'answered', 'cancelled']),
            revision: sequence,
            acceptedDecisionRevision: sequence.nullable(),
            accepted: z.boolean(),
            decision: z.enum(['approve', 'deny']).nullable(),
            optionId: id.optional(),
            optionKind: z.enum(['once', 'scope']).optional(),
            presentation: z
              .object({ label: z.string().min(1), details: z.array(z.string()) })
              .optional(),
          })
          .optional(),
      })
      .optional(),
    originStoreId: id.optional(),
    rootWorkCommandId: id.optional(),
    rootWorkSeq: sequence.optional(),
    modelRetry: z
      .object({
        previousExecutionId: id,
        attempt: z.number().int().min(2),
        maxAttempts: z.number().int().min(2).nullable(),
        reason: z.enum(['provider_unavailable', 'connection_failed', 'stream_incomplete']),
      })
      .optional(),
    childSessionId: id.nullable().optional(),
    parentExecutionId: id.nullable().optional(),
    cancelWithParent: z.boolean().optional(),
    toolCallId: z.string().min(1).max(512).optional(),
    toolInput: json.optional(),
    executionRootEpoch: sequence.optional(),
    mcpDisplay: z
      .object({
        server: z.string().max(128),
        tool: z.string().max(1024),
        appId: z.string().max(160).optional(),
      })
      .optional(),
    sessionId: id,
    runId: id.nullable(),
    kind: z.enum(['model', 'tool', 'job']),
    definitionId: z.string(),
    definitionVersion: z.string(),
    status: executionStatus,
    result: json,
    resultRevision: sequence,
    cancelRequestedAt: z.number().nullable(),
    delivery: z.enum(['pending', 'consumed', 'suppressed']).nullable().optional(),
    deliveryReason: z.string().nullable().optional(),
  }),
  ExecutionOutputRecord: executionOutputRecord,
  ExecutionOutputPage: z.object({ items: z.array(executionOutputRecord), highWaterSeq: sequence }),
  Message: z.object({
    id,
    createdAt: z.number().int().nonnegative().optional(),
    sessionId: id,
    runId: id.nullable(),
    seq: sequence,
    status: z.enum(['complete', 'incomplete']),
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string(),
    firstOutput: z.enum(['content', 'reasoning', 'tool_calls']).optional(),
    inlineReasoningBytes: sequence.optional(),
    images: z.array(inputImage).optional(),
    files: inputFiles.optional(),
    humanInput: z
      .object({
        inputCommandId: id,
        publicCommandId: id.optional(),
        duplicateOfMessageId: id.optional(),
      })
      .optional(),
    compression: z
      .object({
        id,
        trigger: z.enum(['manual', 'automatic']),
        status: z.enum(['running', 'completed', 'failed', 'cancelled', 'unpublished']),
        reason: z
          .string()
          .regex(/^[a-z][a-z0-9_]{0,80}$/)
          .optional(),
        accounting: compressionAccountingSchema.optional(),
      })
      .optional(),
    agentMessage: z
      .object({
        messageId: id,
        sourceSessionId: id,
        sourceExecutionId: id,
        name: z.string(),
        contentComplete: z.boolean(),
      })
      .optional(),
    agentResult: z
      .object({
        sourceId: id,
        executionId: id,
        resultRevision: sequence,
        childSessionId: id,
        childRunId: id.nullable(),
        parentRunId: id.optional(),
        conversationTurnId: id.optional(),
        name: z.string(),
        outcome: z.enum(['succeeded', 'failed', 'cancelled', 'outcome_unknown']),
        contentComplete: z.boolean(),
        completionBatch: z
          .array(
            z.object({
              executionId: id,
              childSessionId: id,
              name: z.string(),
              reason: z
                .string()
                .regex(/^[a-z][a-z0-9_]{0,80}$/)
                .optional(),
              outcome: z.enum(['succeeded', 'failed', 'cancelled', 'outcome_unknown']),
            }),
          )
          .optional(),
      })
      .optional(),
    childBatchSummary: z
      .object({
        parentRunId: id,
        counts: z.object({
          succeeded: z.number().int().nonnegative(),
          failed: z.number().int().nonnegative(),
          cancelled: z.number().int().nonnegative(),
          outcome_unknown: z.number().int().nonnegative(),
        }),
        members: z
          .array(
            z.object({
              executionId: id,
              childSessionId: id,
              name: z.string(),
              outcome: z.enum(['succeeded', 'failed', 'cancelled', 'outcome_unknown']),
              content: z.string().max(2048).optional(),
              contentTruncated: z.literal(true).optional(),
              reason: z
                .string()
                .regex(/^[a-z][a-z0-9_]{0,80}$/)
                .optional(),
            }),
          )
          .min(2),
      })
      .optional(),
    originMessage: z
      .object({
        storeId: id,
        sessionId: id,
        messageId: id,
        runId: id.nullable(),
        completedReply: z.literal(true).optional(),
        turnTiming: z
          .object({
            startedAtMs: z.number().int().positive(),
            finishedAtMs: z.number().int().positive(),
          })
          .optional(),
      })
      .optional(),
    contentFormat: z.literal('unsupported').optional(),
    deferredText: z
      .object({ bytes: sequence, sha256: z.string().regex(/^[a-f0-9]{64}$/) })
      .optional(),
    outputBody: z
      .object({
        kind: z.literal('model_output'),
        executionId: id,
        complete: z.boolean(),
        contentBytes: sequence,
        reasoningBytes: sequence,
        toolCallCount: z.number().int().nonnegative(),
        readAvailability: z.literal('unsupported').optional(),
      })
      .optional(),
    toolCalls: z.array(toolCall).optional(),
    toolCallId: z.string().optional(),
    sourceIds: z.array(z.string()).optional(),
    originCommandId: id.optional(),
    contextSelectionId: id.optional(),
    inputKind: z
      .enum(['input.steer', 'input.follow_up', 'result.include', 'interaction.answer'])
      .optional(),
  }),
  Change: z.object({
    cursor: sequence,
    sessionId: id.nullable(),
    // A durable notification may name an extension namespace and its opaque record key.
    // Store admits 128 characters for the namespace, one separator and a 256-character key.
    objectId: z.string().min(1).max(385),
    type: z.string(),
    revision: sequence,
    payload: json,
  }),
  StreamReady: z.object({ storeId: id, replayFloor: sequence, highWaterCursor: sequence }),
  StreamCheckpoint: z.object({ storeId: id, cursor: sequence }),
  PublicAction: z.object({
    actionId: definitionId,
    definitionVersion: z.string(),
    label: z.string(),
    input: json,
  }),
  ArtifactRef: z.object({
    id,
    storeId: id.optional(),
    mediaType: z.string(),
    size: sequence,
    scope: z.object({ kind: z.enum(['session', 'execution', 'message']), id }).optional(),
  }),
  ArtifactContent: z.string(),
  CreateWorkspaceRequest: z.strictObject({
    projectCommandId: id.optional(),
    expectedStoreId: id,
    id,
    rootUri: z.string().max(4096),
    name: z.string().max(512),
  }),
  CreateSessionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    sessionId: id,
    workspaceId: id,
    title: z.string().max(512),
    firstInputCommandId: id.optional(),
  }),
  ResumeRunRequest: z.strictObject({
    kind: z.literal('run.resume'),
    expectedStoreId: id,
    commandId: id,
    runId: id,
    modelSelection: z
      .strictObject({
        modelId: z.string().min(1).max(256),
        reasoningEffort: z
          .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
          .optional(),
      })
      .optional(),
  }),
  ResumeRunTarget: z.strictObject({ sessionId: id }),
  RecoverSessionRequest: z.strictObject({
    kind: z.literal('session.recover'),
    expectedStoreId: id,
    commandId: id,
    decision: z.literal('interrupt'),
  }),
  RecoverSessionTarget: z.strictObject({ sessionId: id }),
  ReconcileSessionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    expectedOwnerGeneration: sequence,
  }),
  ReconcileSessionTarget: z.strictObject({ sessionId: id }),
  ReconcileJobRequest: z.strictObject({
    kind: z.literal('job.reconcile'),
    expectedStoreId: id,
    commandId: id,
    executionId: id,
    expectedResultRevision: sequence,
  }),
  ReconcileJobTarget: z.strictObject({ sessionId: id }),
  ResumeJobReportRequest: z.strictObject({ expectedStoreId: id, commandId: id }),
  ResumeJobReportTarget: z.strictObject({ sessionId: id, reportCommandId: id }),
  StartCommandRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    kind: z.literal('run.start'),
    content: z.string().max(262144),
    images: inputImages.optional(),
    files: inputFiles.optional(),
    modelId: z.string().max(256).optional(),
    reasoningEffort: z
      .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
      .optional(),
    selectedSkills: selectedSkills.optional(),
    extensionInputs: extensionInputs.optional(),
    edit: z
      .strictObject({
        messageId: id,
        seq: sequence,
        expectedContextSelectionId: id,
        expectedHighWaterSeq: sequence,
      })
      .optional(),
  }),
  CancelCommandRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    kind: z.literal('command.cancel'),
    targetCommandId: id,
  }),
  CancelRunRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    kind: z.literal('run.cancel'),
    runId: id,
  }),
  CancelExecutionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    kind: z.literal('execution.cancel'),
    executionId: id,
  }),
  CancelSessionRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    kind: z.literal('session.cancel'),
    includeBackground: z.boolean(),
  }),
  ExtensionCommandRequest: z.strictObject({
    expectedStoreId: id,
    commandId: id,
    kind: z.literal('extension.invoke'),
    extensionId: definitionId,
    actionId: definitionId,
    definitionVersion: z.string().max(256),
    input: json,
  }),
  SessionExecutionRootQuery: z.strictObject({ storeId: id, workspaceId: id }),
  SessionViewQuery: z.strictObject({ includeMessages: z.literal('false').optional() }),
  SessionExecutionRoot: z.strictObject({
    storeId: id,
    sessionId: id,
    workspaceId: id,
    rootUri: z.string().min(1).max(8192).startsWith('file://'),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    epoch: sequence.optional(),
  }),
};
