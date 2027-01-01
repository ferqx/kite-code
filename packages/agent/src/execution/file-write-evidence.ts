import type { ActionRisk } from '../permissions/action-risk';
import { restrictedReviewText } from '../permissions/review-material';
import type { Json } from '../storage/types';
import { userLineBlock } from './file-write-literal';
import type { ReviewHistoryItem } from './review-history';

const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

// Compare only complete, bounded spans of actual user text. A near match
// describes the exact difference. It never satisfies the verbatim guard.
function comparisons(content: string, sources: { text: string; source: string }[]) {
  if (!content || content.length > 4096 || restrictedReviewText(content)) return [];
  const results: Json[] = [];
  const differences: Json[] = [];
  const variants = [
    [content, 'identical'],
    content.endsWith('\n')
      ? [content.slice(0, -1), 'proposal_adds_final_lf']
      : [`${content}\n`, 'proposal_omits_final_lf'],
  ] as const;
  for (const { source, text } of sources) {
    const block = userLineBlock(text);
    if (block) {
      const body = text.slice(block.start, block.end);
      if (!restrictedReviewText(body)) {
        const relation =
          body === content
            ? 'identical'
            : body + '\n' === content
              ? 'proposal_adds_final_lf'
              : body === content + '\n'
                ? 'proposal_omits_final_lf'
                : 'different';
        const comparison = { source, ...block, encoding: 'line_block', relation };
        if (relation !== 'different') {
          results.push(comparison);
          if (results.length >= 8) return results;
          continue;
        }
        differences.push(comparison);
      }
    }
    for (const [value, relation] of variants) {
      if (!value) continue;
      const json = JSON.stringify(value);
      const offset = text.indexOf(json);
      if (offset >= 0) {
        results.push({
          source,
          start: offset,
          end: offset + json.length,
          encoding: 'json_string',
          relation,
        });
      } else {
        let start = text.indexOf(value);
        while (start >= 0) {
          const end = start + value.length;
          const left = text[start - 1],
            right = text[end];
          const delimiters = ['“”', '「」', '«»', '‘’', "''", '``'];
          const enclosed = delimiters.some((pair) => left === pair[0] && right === pair[1]);
          if (
            enclosed ||
            (block !== null &&
              (!block || end <= block.start || start >= block.end) &&
              (!left || /[\s：:，,（(]/u.test(left)) &&
              (!right || /[ \t。，,；;）)]/u.test(right)))
          ) {
            results.push({ source, start, end, encoding: 'literal', relation });
            break;
          }
          start = text.indexOf(value, start + 1);
        }
      }
      if (results.length >= 8) return results;
    }
  }
  // Never infer the intended block when there is another possible source.
  return !results.length && differences.length === 1 ? differences : results;
}

type Receipt = NonNullable<Extract<ReviewHistoryItem, { kind: 'tool' }>['fileReceipt']>;
const sameObject = (a: Receipt, b: { device: string; inode: string }) =>
  a.device === b.device && a.inode === b.inode;

export function namedFile(text: string, path: string) {
  let start = text.indexOf(path);
  while (start >= 0) {
    const end = start + path.length;
    if (
      (start === 0 || /[\s“「«‘"'`：:，,（(【[]/u.test(text[start - 1]!)) &&
      (end === text.length ||
        /[\s”」»’"'`。，,；;）)】\]]/u.test(text[end]!) ||
        /^\.(?:\s|$)/u.test(text.slice(end)))
    )
      return true;
    start = text.indexOf(path, start + 1);
  }
  return false;
}

// These are historical receipts, not a promise that the copy still exists.
// The native writer independently checks the target's full baseline at publish.
function priorCopies(
  action: ActionRisk,
  facts: Record<string, Json>,
  sources: { text: string }[],
  history: ReviewHistoryItem[],
) {
  if (!action.fileTarget) return [];
  let inspected: Receipt | undefined;
  const copies = new Map<string, { written: Receipt; readBack?: Receipt }>();
  for (const item of history) {
    if (
      item.kind !== 'tool' ||
      !['files.read', 'files.write', 'files.edit'].includes(item.operation)
    )
      continue;
    const path = item.fileReceipt?.path ?? item.facts.path;
    if (typeof path !== 'string') continue;
    const receipt =
      !item.callTimeUnknown && item.dispatched && item.status === 'succeeded'
        ? item.fileReceipt
        : undefined;
    if (path === (facts.workspaceRelativePath ?? facts.path)) {
      inspected = item.operation === 'files.read' ? receipt : undefined;
      continue;
    }

    if (!receipt || sameObject(receipt, action.fileTarget)) {
      // An edit, partial inspection or missing receipt may use the absolute alias.
      copies.delete(path);
      for (const [key, { written }] of copies) if (written.absolute === path) copies.delete(key);
    } else if (item.operation === 'files.write') {
      if (sources.some((s) => namedFile(s.text, path) || namedFile(s.text, receipt.absolute)))
        copies.set(path, { written: receipt });
    } else {
      const prior = copies.get(path);
      if (prior && sameObject(prior.written, receipt)) prior.readBack = receipt;
      else copies.delete(path);
    }
  }
  if (
    !inspected ||
    !sameObject(inspected, action.fileTarget) ||
    inspected.size !== facts.existingBytes ||
    copies.size > 4
  )
    return [];
  const baseline = inspected;
  const compare = (value: Receipt) =>
    value.hash === baseline.hash && value.size === baseline.size ? 'identical' : 'different';
  return [...copies].map(([path, { written, readBack }]) => ({
    path,
    bytes: written.size,
    written: compare(written),
    readBack: readBack ? compare(readBack) : 'not_observed',
  }));
}

export function priorEditInspection(action: ActionRisk, history: ReviewHistoryItem[]) {
  if (action.domain !== 'files' || action.operation !== 'edit' || !action.fileTarget) return;
  const facts = object(action.facts);
  const target = action.fileTarget;
  for (const entry of history) {
    if (
      entry.kind !== 'tool' ||
      entry.operation !== 'files.read' ||
      entry.status !== 'succeeded' ||
      !entry.dispatched
    )
      continue;
    const receipt = entry.fileReceipt;
    if (
      !receipt ||
      receipt.path !== facts?.workspaceRelativePath ||
      !sameObject(receipt, target) ||
      receipt.hash !== entry.contentHash
    )
      continue;
    return {
      priorInspection: {
        operation: 'files.read',
        coverage: 'complete',
        sameFile: true,
        byteCount: receipt.size,
        currentVersion: receipt.size === facts.existingBytes ? 'not_reverified' : 'changed',
      },
    };
  }
  return;
}
export function fileWriteEvidence(
  action: ActionRisk,
  input: Json,
  context: Json[],
  history: ReviewHistoryItem[],
) {
  const facts = object(action.facts);
  if (action.domain !== 'files' || action.operation !== 'write' || !facts) return;
  const sources = context.flatMap((value, index) => {
    const entry = object(value);
    return entry?.source === 'user' &&
      entry.turn === undefined &&
      typeof entry.text === 'string' &&
      !entry.questions &&
      entry.kind !== 'ask_user'
      ? [{ source: `context[${index}]`, text: entry.text }]
      : [];
  });
  const content = object(input)?.content;
  const matches =
    typeof content === 'string' && facts.containsSensitiveMaterial === false
      ? comparisons(content, sources)
      : [];
  const copies = priorCopies(action, facts, sources, history);
  // A new copy may have been produced by any authorized tool. The current
  // native-byte proof still must match the last complete read of the source
  // in this task, not merely a pair of files containing some equal bytes.
  let inspected: Receipt | undefined;
  const backup = action.fileBackup;
  if (backup && action.fileTarget) {
    for (const item of history) {
      if (
        item.kind !== 'tool' ||
        !['files.read', 'files.write', 'files.edit'].includes(item.operation)
      )
        continue;
      const receipt = item.fileReceipt;
      const path = receipt?.path ?? item.facts.path;
      const source = facts.workspaceRelativePath ?? facts.path;
      if (path !== source && path !== facts.path && receipt?.absolute !== facts.path) continue;
      inspected =
        item.operation === 'files.read' &&
        !item.callTimeUnknown &&
        item.dispatched &&
        item.status === 'succeeded'
          ? receipt
          : undefined;
    }
  }
  const verifiedBackup =
    backup &&
    action.fileTarget &&
    inspected &&
    sameObject(inspected, action.fileTarget) &&
    inspected.hash === backup.sourceHash &&
    inspected.size === backup.bytes &&
    inspected.size === facts.existingBytes
      ? {
          path: backup.path,
          bytes: backup.bytes,
          comparison: 'identical',
          state: 'verified_current',
          comparedWith: 'reviewed_target_last_complete_read',
          independentFile: true,
        }
      : undefined;
  return {
    ...(matches.length ? { userTextComparisons: matches } : {}),
    ...(verifiedBackup ? { verifiedBackup } : {}),
    ...(copies.length
      ? {
          priorCopies: copies,
          currentCopyState: 'not_checked',
          comparedWith: 'reviewed_target_last_complete_read',
        }
      : {}),
  };
}
