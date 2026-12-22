import { z } from 'zod';

export const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
export const sequence = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .refine((value) => BigInt(value) <= 9223372036854775807n);
export const json = z.json();

// The event listener can validate the stream without constructing unrelated API schemas.
export const streamSchemas = {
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
};
