import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const decimal = z.string().regex(/^(0|[1-9][0-9]{0,19})$/);
const key = z.string().min(1).max(256);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const OutputFileTargetSchema = z.strictObject({
  storeId: id,
  sessionId: id,
  fileId: z.string().regex(/^[a-f0-9]{64}$/),
  locator: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('delivery'), key }),
    z.strictObject({ kind: z.literal('legacy-operation'), executionId: id }),
    z.strictObject({ kind: z.literal('legacy-inherited'), key }),
  ]),
});
export const OutputFileSummarySchema = OutputFileTargetSchema.extend({
  ownerRunId: id,
  name: z.string().min(1).max(512),
  mediaType: z.string().min(1).max(256),
  size: decimal,
  publishedAt: z.union([z.string().datetime(), z.literal('')]),
  pathKey: hash.optional(),
  replyKeys: z.array(hash).length(2).optional(),
  replyTargetKeys: z.array(hash).min(1).max(1000).optional(),
  stagingKey: hash.optional(),
  contentHash: hash.optional(),
});
export const OutputFilesPageSchema = z.strictObject({
  scope: z.strictObject({ storeId: id, sessionId: id }),
  revision: decimal,
  items: z.array(OutputFileSummarySchema).max(50),
  collections: z
    .array(
      z.strictObject({
        collectionId: key.regex(/^collection\/[0-9]{20}\/[A-Za-z0-9_.:-]+$/),
        revision: decimal,
        ownerRunId: id,
        state: z.enum(['pending', 'failed', 'ready']),
        expectedCount: z.number().int().min(0).max(100).nullable(),
        publishedCount: z.number().int().min(0).max(100),
        errorCode: z.string().min(1).max(128).optional(),
        retryUntil: z.string().datetime().optional(),
      }),
    )
    .max(50),
  nextCursor: key.optional(),
  nextCollectionCursor: key.optional(),
});
export const OutputFilesQuerySchema = z.strictObject({
  storeId: id,
  generatedImagesOnly: z.literal('true').optional(),
  includePathKey: z.enum(['true', 'false']).optional(),
  includeContentHash: z.enum(['true', 'false']).optional(),
  runId: id.optional(),
  beforeKey: key.optional(),
  collectionBeforeKey: key.optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9]|[1-4][0-9]|50)$/)
    .optional(),
});
const outputLibraryCursor = z.tuple([z.union([z.string().datetime(), z.literal('')]), id, key]);
export const OutputLibraryQuerySchema = z.strictObject({
  storeId: id,
  search: z.string().max(200).optional(),
  category: z
    .enum(['all', 'documents', 'spreadsheets', 'presentations', 'images', 'other'])
    .optional(),
  before: z.string().max(1024).optional(),
});
export function parseOutputLibraryCursor(value: string) {
  try {
    return outputLibraryCursor.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}
export const OutputLibraryPageSchema = z.strictObject({
  storeId: id,
  items: z
    .array(
      OutputFileSummarySchema.extend({
        rootSessionId: id,
        sessionTitle: z.string(),
      }),
    )
    .max(50),
  next: outputLibraryCursor.optional(),
});
export const OutputFileResolveRequestSchema = z.strictObject({
  expectedStoreId: id,
  target: OutputFileTargetSchema,
});
export const OutputLibraryRemovalSchema = z.strictObject({ target: OutputFileTargetSchema });
export const OutputCollectionRetryRequestSchema = z.strictObject({
  expectedStoreId: id,
  collectionId: key.regex(/^collection\/[0-9]{20}\/[A-Za-z0-9_.:-]+$/),
  expectedRevision: decimal,
});
