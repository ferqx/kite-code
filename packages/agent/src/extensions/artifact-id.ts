import { semanticDigest } from '../json';

/** Stable address only. Reading still requires the original execution scope and content proof. */
export async function executionArtifactId(
  storeId: string,
  sessionId: string,
  executionId: string,
  extensionId: string,
  key: string,
) {
  return `artifact-${await semanticDigest({ storeId, sessionId, executionId, extensionId, key })}`;
}
