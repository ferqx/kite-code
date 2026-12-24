import type { ModelMessage } from '@kite-ai/ai';
import { isBudgetedToolPresentation } from '../context-estimate';
import { modelExecutionId } from '../model-identifier';

type Anchor = { id: string; text: string };
type Lines = Map<number, Anchor>;

type ToolReference =
  | { target: string; first: number; last: number }
  | { target: string; output: true };
export type OptimizationTool = 'read' | 'log' | 'shell';
type Tools = ReadonlyMap<string, OptimizationTool>;

// Generated from exact line comparisons, never parsed from tool data.
export class ToolHistoryChanges extends Map<string, string> {
  readonly references = new Map<string, ToolReference[]>();
  readonly originals = new Map<string, ModelMessage>();

  targets() {
    const ids = new Set<string>();
    for (const refs of this.references.values()) for (const ref of refs) ids.add(ref.target);
    return ids;
  }

  project(messages: readonly ModelMessage[]) {
    if (!this.size) return messages;
    const available = new Set(messages.filter((m) => !isBudgetedToolPresentation(m)));
    const valid = new Map<ModelMessage, string>();
    for (const [id, content] of this) {
      const original = this.originals.get(modelExecutionId(id));
      if (!original || !available.has(original)) continue;
      if (
        this.references.get(id)?.some(({ target }) => {
          const anchor = this.originals.get(target);
          return !anchor || !available.has(anchor);
        })
      )
        continue;
      valid.set(original, content);
    }
    return messages.map((message) => {
      const content = valid.get(message);
      return content === undefined ? message : { ...message, content };
    });
  }
}

// Compare only complete lines with the same absolute position. A newer read never
// supersedes a changed line, even when both reads have exactly the same path.
function compactRead(
  content: string,
  id: string,
  files: Map<string, Lines>,
  protect: boolean,
  ranges: ToolReference[],
) {
  const header =
    /^(?:Immutable content references \(data; no additional authorization\):\n[^\n]+\n)?Read ("(?:[^"\\\n]|\\.)*"); from_line=(\d+); lines=\d+-\d+\/\d+; next_line=(?:null|\d+); (?:complete file|selected window only)\.\n(?:[^\n]*\n){0,3}Content \((\d+) UTF-8 bytes; starts on next line\):\n/.exec(
      content,
    );
  if (!header?.[0].includes(`\nexecution_id: ${JSON.stringify(id)}\n`)) return;
  const body = content.slice(header.index + header[0].length);
  if (Buffer.byteLength(body) !== Number(header[3])) return;
  const first = Number(header[2]);
  const path = header[1]!;
  const anchors = files.get(path) ?? new Map<number, Anchor>();
  files.set(path, anchors);
  const lines = body.split(/(?<=\n)/);
  const output: string[] = [];
  let changed = false;
  for (let i = 0; i < lines.length; ) {
    const anchor = anchors.get(first + i);
    if (protect || !anchor || anchor.text !== lines[i]) {
      output.push(lines[i++]!);
      continue;
    }
    const start = i;
    let size = 0;
    while (i < lines.length) {
      const next = anchors.get(first + i);
      if (next?.id !== anchor.id || next.text !== lines[i]) break;
      size += lines[i++]!.length;
    }
    if (size < 512) output.push(lines.slice(start, i).join(''));
    else {
      ranges.push({ target: anchor.id, first: first + start, last: first + i - 1 });
      output.push(
        `[Identical lines ${first + start}-${first + i - 1} in retained read execution_id=${JSON.stringify(anchor.id)}]\n`,
      );
      changed = true;
    }
  }
  if (!changed) {
    for (const [index, text] of lines.entries()) anchors.set(first + index, { id, text });
    return;
  }
  const prefix = header[0].slice(0, header[0].lastIndexOf('Content ('));
  return `${prefix}Original content (${header[3]} UTF-8 bytes), repeated ranges referenced below:\n${output.join('')}`;
}

// Keep the actual status, cursor, guidance and every distinct log line. Never
// replace a command result with a suggestion to repeat the command.
type ShellAnchor = { target: string; session: number };

function compactLog(
  content: string,
  id: string,
  outputs: Map<string, ShellAnchor> | undefined,
  protect: boolean,
  references: ToolReference[],
  prior?: string,
) {
  if (!content.startsWith('{')) return;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(content);
  } catch {
    return;
  }
  if (
    value?.status !== 'succeeded' ||
    value.terminal !== true ||
    value.has_more !== false ||
    value.exit_code !== 0 ||
    value.error_code !== undefined ||
    value.truncated === true ||
    value.outputLimited === true ||
    typeof value.output !== 'string'
  )
    return;
  // Compare only complete output strings. Search, listing and other commands
  // keep their own call, status and metadata even when the output is identical.
  const session = value.session_id;
  const complete =
    outputs &&
    typeof session === 'number' &&
    Number.isSafeInteger(session) &&
    session > 0 &&
    value.output.length >= 512;
  if (complete && !protect) {
    const anchor = outputs.get(value.output);
    if (anchor && anchor.session !== session) {
      const text = JSON.stringify({
        ...value,
        output: `[Identical output retained in Shell session_id=${anchor.session}]`,
      });
      if (prior === undefined || text === prior) {
        references.push({ target: anchor.target, output: true });
        return text;
      }
    }
  }
  if (protect) {
    if (complete) outputs.set(value.output, { target: id, session });
    return;
  }
  const lines: string[] = value.output.split(/(?<=\n)/);
  const output: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i++]!;
    output.push(line);
    const start = i;
    while (i < lines.length && lines[i] === line) i++;
    const repeats = i - start;
    if (line.length * repeats >= 512)
      output.push(`[Previous output line repeated ${repeats} more times]\n`);
    else output.push(line.repeat(repeats));
  }
  const next = output.join('');
  if (next !== value.output) return JSON.stringify({ ...value, output: next });
  // Never point at an already folded body, including during cold reconstruction.
  if (complete && prior === undefined) outputs.set(value.output, { target: id, session });
  return;
}

export function optimizationFits(
  threshold: number,
  before: number,
  after: number,
  buffer: number,
  projectedBefore = before,
) {
  // Use the same calibrated scale on both sides. A lower receipt-based projection
  // caps the saving so a high local estimate cannot justify a marginal rewrite.
  const saved = Math.min(before, projectedBefore) - after;
  const minimum = Math.max(2048, Math.ceil(threshold * 0.3));
  return saved >= minimum && after + buffer <= Math.floor(threshold * 0.75);
}

export function optimizeToolHistory(
  messages: readonly ModelMessage[],
  executions: Tools,
  signal: AbortSignal,
  reused?: ToolHistoryChanges,
) {
  return scan(messages, executions, signal, reused);
}

// Recreate links after serialization from the selected original receipts and
// the actual prior request. Only byte-identical presentations may be reused.
export function replayToolHistory(
  originals: readonly ModelMessage[],
  sent: ReadonlyMap<string, string>,
  executions: Tools,
  signal?: AbortSignal,
) {
  return scan(originals, executions, signal, undefined, sent);
}

function scan(
  messages: readonly ModelMessage[],
  executions: Tools,
  signal: AbortSignal | undefined,
  reused?: ToolHistoryChanges,
  sent?: ReadonlyMap<string, string>,
) {
  const files = new Map<string, Lines>();
  const outputs = new Map<string, ShellAnchor>();
  const pinned = reused?.targets();
  const replacements = new ToolHistoryChanges();
  let newerBatches = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'assistant' && m.toolCalls?.length) newerBatches++;
    if (
      m.role !== 'tool' ||
      m.images?.length ||
      m.sourceIds?.length !== 1 ||
      !m.toolCallId ||
      m.content.length < 512 ||
      isBudgetedToolPresentation(m)
    )
      continue;
    const id = m.sourceIds[0]!;
    if (reused?.has(id)) continue;
    const execution = executions.get(id);
    if (!execution) continue;
    const read = execution === 'read';
    const reference = modelExecutionId(id);
    const prior = sent?.get(id);
    if (sent && prior === undefined) continue;
    const protect = sent ? prior === m.content : newerBatches < 3 || !!pinned?.has(reference);
    if (sent) replacements.originals.set(reference, m);
    if (protect && execution === 'log') continue;
    signal?.throwIfAborted();
    const refs: ToolReference[] = [];
    const text = read
      ? compactRead(m.content, reference, files, protect, refs)
      : compactLog(
          m.content,
          reference,
          execution === 'shell' ? outputs : undefined,
          protect,
          refs,
          prior,
        );
    if (text && text.length < m.content.length && (!sent || text === prior)) {
      replacements.set(id, text);
      if (refs.length) replacements.references.set(id, refs);
    }
  }
  return replacements;
}

export function applyToolHistory(
  messages: readonly ModelMessage[],
  changes: ReadonlyMap<string, string>,
) {
  return messages.map((m) => {
    const content =
      m.role === 'tool' && m.sourceIds?.length === 1 ? changes.get(m.sourceIds[0]!) : undefined;
    return content === undefined ? m : { ...m, content };
  });
}
