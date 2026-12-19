import { ClientError, verifyModelOutputSnapshot } from '@kite-ai/client';
import type { NativeBackgroundChild } from './background-bridge';

/** Verify the wire bytes and canonical Model bodies before the reader adopts the history. */
export async function decodeNativeChildHistory(
  bytes: ArrayBuffer,
  expectedHash: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  if (hash !== expectedHash) throw new ClientError('background_child_hash_mismatch');
  const history = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  ) as NativeBackgroundChild;
  if (!Array.isArray(history?.modelOutputs)) throw new ClientError('background_child_invalid');
  for (const entry of history.modelOutputs)
    entry.snapshot = await verifyModelOutputSnapshot(entry?.snapshot, signal);
  return history;
}
