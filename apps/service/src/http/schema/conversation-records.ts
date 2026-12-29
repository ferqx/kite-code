import { compressionAccountingSchema } from '@kite-ai/trajectory';
import { z } from 'zod';
import { id, json, sequence } from './event-stream';
import { AuthorizationPolicyReasonSchema, AuthorizationScopeSchema } from './session-logs';

export { id, sequence };
export const definitionId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.-]+$/);
export const inputImage = z.strictObject({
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
export const inputFileReference = z.strictObject({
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
export const inputFiles = z.array(inputFileReference).max(128);
export const inputImages = z.array(inputImage).max(10);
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
export const interactionAnswer = z.discriminatedUnion('kind', [
  approvalAnswer,
  questionAnswer,
  planReviewAnswer,
]);
export const interaction = z.object({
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
export const toolCall = z.object({ id, name: z.string(), arguments: z.string() });
export const executionStatus = z.enum([
  'planned',
  'dispatching',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'outcome_unknown',
]);
export const forkModel = z.strictObject({
  modelId: definitionId,
  reasoningEffort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultar'])
    .optional(),
});

export const schemas = {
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
    agentSpawnDisplay: z
      .object({ dispatchId: id, childSessionId: id, iconSlot: z.number().int().nonnegative() })
      .optional(),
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
    answerDeliveryKind: z.enum(['input.steer', 'input.follow_up']).optional(),
    inputKind: z
      .enum(['input.steer', 'input.follow_up', 'result.include', 'interaction.answer'])
      .optional(),
  }),
  Interaction: interaction,
};
