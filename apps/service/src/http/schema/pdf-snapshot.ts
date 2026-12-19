import { z } from 'zod';

const source = {
  expectedStoreId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  page: z.number().int().min(1).max(500),
};

/** The UI can send bytes from a local handle or use an exact saved session artifact. */
export const PdfSnapshotRequest = z.union([
  z.strictObject({
    ...source,
    data: z
      .string()
      .min(1)
      .max(89478488)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
  z.strictObject({
    ...source,
    refId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  }),
]);
