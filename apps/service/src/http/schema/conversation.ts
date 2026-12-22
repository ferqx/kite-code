import { z } from 'zod';
import { forkModel, id, schemas, sequence } from './conversation-records';
import { OutputFileSummarySchema } from './output-files';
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
export const ConversationWindowQuerySchema = z.strictObject({
  storeId: id,
  contextSelectionId: id,
  upperSeq: sequence.optional(),
  beforeSeq: sequence.optional(),
  anchor: z.literal('turn').optional(),
  limit: z.number().int().min(1).max(48).optional(),
  childDispatchId: id.optional(),
  parentSessionId: id.optional(),
});
export const ConversationWindowSchema = z.object({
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
export const RecordedTokenUsageSchema = z.strictObject({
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
