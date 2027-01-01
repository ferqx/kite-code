import { createHash } from 'node:crypto';
import type { ArtifactRef, ToolResult } from '../../extensions';
import { canonicalJson } from '../../json';
import type { OutputScope } from '../../output-files';
import { AgentError } from '../types';

const downloads = new Map([
  ['download.txt', 'text/plain'],
  ['download.csv', 'text/csv'],
  ['download.json', 'application/json'],
  ['download.pdf', 'application/pdf'],
  ['download.png', 'image/png'],
  ['download.jpg', 'image/jpeg'],
]);
const invalid = (): never => {
  throw new AgentError('output_reference_invalid');
};
type Delivery = { name: string; ref: ArtifactRef };

// Same address as executionArtifactId in the synchronous terminal transaction.
// The Store must still verify original subject, execution scope and content.
function address(scope: OutputScope, executionId: string, key: string) {
  const value = canonicalJson({
    storeId: scope.expectedStoreId,
    sessionId: scope.sessionId,
    executionId,
    extensionId: 'builtin.browser',
    key,
  });
  return `artifact-${createHash('sha256').update(value).digest('hex')}`;
}

export function browserOutputReferences(
  result: ToolResult,
  executionId: string,
  scope: OutputScope,
): Delivery[] {
  const details = result.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return [];
  const print = Object.hasOwn(details, 'browserPdf');
  const download = Object.hasOwn(details, 'browserDownload');
  if (!print && !download) return [];
  const refs = result.artifactRefs;
  if (result.outcome !== 'succeeded' || !Array.isArray(refs)) return invalid();
  const output: Delivery[] = [];
  const downloadId = address(scope, executionId, 'browser-download');
  for (const key of ['browserPdf', 'browserDownload'] as const) {
    if (!Object.hasOwn(details, key)) continue;
    const r = details[key];
    const file = key === 'browserDownload';
    if (
      !r ||
      typeof r !== 'object' ||
      Array.isArray(r) ||
      Object.keys(r).sort().join(',') !==
        (file ? 'artifactId,bytes,mediaType,name' : 'artifactId,bytes,name') ||
      typeof r.name !== 'string' ||
      typeof r.artifactId !== 'string' ||
      !r.artifactId ||
      typeof r.bytes !== 'string' ||
      !/^[1-9][0-9]{0,6}$/.test(r.bytes) ||
      Number(r.bytes) > 4194304
    )
      return invalid();
    const mime = file ? downloads.get(r.name) : 'application/pdf';
    if (
      !mime ||
      (file
        ? r.mediaType !== mime || r.artifactId !== downloadId
        : r.name !== 'page.pdf' ||
          r.artifactId === downloadId ||
          (download && r.artifactId !== address(scope, executionId, 'browser-page-pdf')))
    )
      return invalid();
    const matches = refs.filter((ref) => ref?.id === r.artifactId);
    const ref = matches[0];
    const body = details.resultBody;
    if (
      matches.length !== 1 ||
      !ref ||
      ref.mediaType !== mime ||
      ref.size !== r.bytes ||
      ref.scope?.kind !== 'execution' ||
      ref.scope.id !== executionId ||
      result.modelImages?.some((image) => image.id === ref.id) ||
      (body && typeof body === 'object' && !Array.isArray(body) && body.artifactId === ref.id)
    )
      return invalid();
    output.push({ name: r.name, ref });
  }
  if (
    refs.some(
      (ref) => ref?.mediaType === 'application/pdf' && !output.some((item) => item.ref === ref),
    )
  )
    return invalid();
  return output;
}
