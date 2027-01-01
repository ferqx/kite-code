import { createHash } from 'node:crypto';
import type { ArtifactRef, ToolResult } from '../../extensions';
import { canonicalJson } from '../../json';
import type { OutputScope } from '../../output-files';
import { AgentError } from '../types';

export function computerTraceReferences(
  result: ToolResult,
  executionId: string,
  scope: OutputScope,
): { name: string; ref: ArtifactRef }[] {
  const details = result.details;
  if (
    !details ||
    typeof details !== 'object' ||
    Array.isArray(details) ||
    !Object.hasOwn(details, 'computerTrace')
  )
    return [];
  const trace = details.computerTrace;
  // Mirror executionArtifactId inside the synchronous terminal transaction.
  const address = canonicalJson({
    storeId: scope.expectedStoreId,
    sessionId: scope.sessionId,
    executionId,
    extensionId: 'builtin.shell',
    key: 'computer-trace',
  });
  const id = `artifact-${createHash('sha256').update(address).digest('hex')}`;
  if (
    result.outcome !== 'succeeded' ||
    !trace ||
    typeof trace !== 'object' ||
    Array.isArray(trace) ||
    Object.keys(trace).sort().join(',') !== 'artifactId,bytes,name' ||
    trace.artifactId !== id ||
    trace.name !== 'computer-trace.json' ||
    typeof trace.bytes !== 'string' ||
    !/^\d{1,5}$/.test(trace.bytes) ||
    String(Number(trace.bytes)) !== trace.bytes ||
    Number(trace.bytes) < 1 ||
    Number(trace.bytes) > 16384 ||
    !Array.isArray(result.artifactRefs)
  )
    throw new AgentError('output_reference_invalid');
  const matches = result.artifactRefs.filter((ref) => ref?.id === id);
  const ref = matches[0];
  if (
    matches.length !== 1 ||
    !ref ||
    ref.mediaType !== 'application/json' ||
    ref.scope?.kind !== 'execution' ||
    ref.scope.id !== executionId ||
    ref.size !== trace.bytes ||
    result.modelImages?.some((image) => image.id === id) ||
    result.modelContent?.reference.id === id
  )
    throw new AgentError('output_reference_invalid');
  return [{ name: trace.name, ref }];
}
