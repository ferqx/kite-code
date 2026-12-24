import { isDeepStrictEqual } from 'node:util';
import type { ToolResult } from '../../extensions';
import { modelExecutionId, readModelExecutionId } from '../../model-identifier';

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ObjectValue)
    : undefined;
const integer = (value: unknown, minimum = 0): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum;
const nullableInteger = (value: unknown, minimum = 1) => value === null || integer(value, minimum);
const keys = (value: ObjectValue, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
const quote = (value: unknown) => JSON.stringify(value);
function json(content: string): ObjectValue | undefined {
  try {
    return object(JSON.parse(content));
  } catch {
    return;
  }
}
function supportedResult(result: ToolResult, externalRead = false) {
  const value = object(result);
  return (
    !!value &&
    keys(value, [
      'outcome',
      'content',
      'artifactRefs',
      'modelContent',
      ...(externalRead ? ['details'] : []),
    ]) &&
    result.outcome === 'succeeded' &&
    (result.artifactRefs === undefined ||
      (!!result.modelContent &&
        Array.isArray(result.artifactRefs) &&
        result.artifactRefs.length === 1 &&
        isDeepStrictEqual(result.artifactRefs[0], result.modelContent.reference)))
  );
}
function baseline(value: unknown): value is ObjectValue {
  const item = object(value);
  return (
    !!item &&
    keys(item, ['hash', 'size', 'device', 'inode']) &&
    typeof item.hash === 'string' &&
    /^[a-f0-9]{64}$/.test(item.hash) &&
    integer(item.size) &&
    typeof item.device === 'string' &&
    !!item.device &&
    typeof item.inode === 'string' &&
    !!item.inode
  );
}
function knownInspection(value: unknown): boolean {
  if (value === undefined) return true;
  const observation = object(value);
  if (
    observation?.kind !== 'inspection' ||
    !keys(observation, [
      'kind',
      'scope',
      'sources',
      'complete',
      'coverage',
      'windowComplete',
      'excerpt',
    ]) ||
    typeof observation.scope !== 'string' ||
    typeof observation.complete !== 'boolean' ||
    !['file', 'window', 'page'].includes(String(observation.coverage)) ||
    !Array.isArray(observation.sources)
  )
    return false;
  if (
    !observation.sources.every((value) => {
      const source = object(value);
      return (
        source &&
        keys(source, ['path', 'version', 'fromLine', 'toLine']) &&
        typeof source.path === 'string' &&
        typeof source.version === 'string' &&
        (source.fromLine === undefined || integer(source.fromLine, 1)) &&
        (source.toLine === undefined || integer(source.toLine, 1))
      );
    })
  )
    return false;
  const excerpt = observation.excerpt === undefined ? undefined : object(observation.excerpt);
  return (
    typeof observation.windowComplete === 'boolean' &&
    (observation.excerpt === undefined ||
      (!!excerpt &&
        keys(excerpt, ['text', 'truncated']) &&
        typeof excerpt.text === 'string' &&
        typeof excerpt.truncated === 'boolean'))
  );
}
function executionReference(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 256 || value.includes('\0')) return;
  const encoded = modelExecutionId(value);
  try {
    if (readModelExecutionId(encoded) === value) return encoded;
  } catch {
    // Invalid optional result metadata is not a model reference.
  }
  return undefined;
}
function countLines(content: string) {
  if (!content) return 0;
  let lines = 1;
  for (let at = content.indexOf('\n'); at >= 0; at = content.indexOf('\n', at + 1)) lines++;
  return lines - Number(content.endsWith('\n'));
}
function artifact(result: ToolResult, value: ObjectValue, body?: string) {
  const descriptor = object(value.body);
  return (
    result.modelContent?.kind === 'artifact' &&
    result.modelContent.encoding === 'utf-8' &&
    typeof body === 'string' &&
    value.inlineBody === false &&
    descriptor?.complete === true &&
    descriptor.encoding === 'utf-8' &&
    descriptor.format === 'file_text'
  );
}

/** Display only: original receipts, source observations and complete Artifact bodies stay owned by Core. */
export function formatFileReadResult({
  result,
  body,
}: {
  readonly result: ToolResult;
  readonly body?: string;
}): string | undefined {
  const missing = object(result.details);
  if (
    keys(object(result)!, ['outcome', 'content', 'details']) &&
    result.outcome === 'succeeded' &&
    missing &&
    keys(missing, ['path', 'exists']) &&
    typeof missing.path === 'string' &&
    missing.exists === false &&
    result.content === `File does not exist: ${quote(missing.path)}.` &&
    result.artifactRefs === undefined &&
    result.modelContent === undefined &&
    body === undefined
  )
    return result.content;
  const externalRead = isDeepStrictEqual(result.details, {
    fileScope: 'external_path',
    workspaceCheckpoint: false,
  });
  if (!supportedResult(result, externalRead)) return;
  const value = json(result.content);
  if (
    !value ||
    !keys(value, [
      'path',
      'content',
      'baseline',
      'base_ref',
      'selection',
      'executionId',
      'runId',
      'observation',
      'body',
      'inlineBody',
    ]) ||
    typeof value.path !== 'string' ||
    (!baseline(value.baseline) && !(externalRead && value.baseline === undefined)) ||
    (value.baseline !== undefined && typeof value.base_ref !== 'string') ||
    !knownInspection(value.observation)
  )
    return;
  const content = result.modelContent
    ? artifact(result, value, body)
      ? body
      : undefined
    : body === undefined &&
        value.body === undefined &&
        value.inlineBody === undefined &&
        typeof value.content === 'string'
      ? value.content
      : undefined;
  if (content === undefined) return;
  const selected = object(value.selection);
  if (
    !selected ||
    !keys(selected, ['fromLine', 'toLine', 'totalLines', 'nextOffset']) ||
    !integer(selected.fromLine, 1) ||
    !integer(selected.totalLines) ||
    !nullableInteger(selected.toLine) ||
    !nullableInteger(selected.nextOffset) ||
    (typeof selected.toLine === 'number' &&
      (selected.toLine < selected.fromLine || selected.toLine > selected.totalLines))
  )
    return;
  const returnedLines = countLines(content);
  if (
    selected.toLine === null
      ? content !== '' || selected.fromLine <= selected.totalLines
      : selected.toLine - selected.fromLine + 1 !== returnedLines
  )
    return;
  if (
    selected.nextOffset !== null &&
    (selected.toLine === null ||
      selected.nextOffset !== selected.toLine + 1 ||
      selected.nextOffset > selected.totalLines)
  )
    return;
  const whole =
    selected.fromLine === 1 &&
    selected.nextOffset === null &&
    (selected.toLine === selected.totalLines || selected.totalLines === 0);
  const execution = executionReference(value.executionId);
  return (
    `Read ${quote(value.path)}; from_line=${selected.fromLine}; lines=${selected.toLine === null ? 'none' : `${selected.fromLine}-${selected.toLine}`}/${selected.totalLines}; next_line=${selected.nextOffset}; ${whole ? 'complete file' : 'selected window only'}.\n` +
    (externalRead && value.baseline === undefined
      ? 'External read-only file; no edit baseline.\n'
      : `${externalRead ? 'External file; outside workspace checkpoints. The reference does not grant write permission.\n' : ''}base_ref=${quote(value.base_ref)}\n`) +
    (execution === undefined ? '' : `execution_id: ${quote(execution)}\n`) +
    `Content (${Buffer.byteLength(content)} UTF-8 bytes; starts on next line):\n${content}`
  );
}
