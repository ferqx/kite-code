import { createHash, randomUUID } from 'node:crypto';
import type { Json, ToolContext } from '../extensions';
import { canonicalJson } from '../json';

type Row = Record<string, Json>;
export type BatchContext = Pick<ToolContext, 'records' | 'signal' | 'runId'>;
type Status = 'pending' | 'unmatched' | 'read' | 'verified' | 'uncertain' | 'awaiting_receipt';
export const computerBatchContent = 'application/vnd.kite.computer-batch+json';
export const digest = (value: Json) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
// The persistent record contains no form values, receipt text, page URLs or live refs.
// A write is uncertain from the first input until the bound document shows new evidence.
export async function journal(
  context: BatchContext,
  name: string,
  manifest?: Json,
  total = 0,
  review = false,
  progress?: (value: Json) => void,
  domain: 'browser' | 'computer' = 'browser',
) {
  const contentType =
    domain === 'browser' ? 'application/vnd.kite.browser-code+json' : computerBatchContent;
  function check(ok: unknown, code: string): asserts ok {
    if (!ok) throw Error(code.replace('browser_', domain + '_'));
  }
  function row(value: Json | undefined) {
    check(value && typeof value === 'object' && !Array.isArray(value), 'browser_batch_unavailable');
    return value;
  }
  const key = 'batch/' + digest(name);
  const prior = await context.records.get(key);
  check(
    !prior?.forkProvenance &&
      (!prior || (prior.contentType === contentType && prior.contentVersion === 1)),
    'browser_batch_unavailable',
  );
  const stored = prior ? row(prior.value) : undefined;
  check(!review || stored, 'browser_batch_not_found');
  check(!stored || stored.kind === 'batch', 'browser_batch_unavailable');
  check(stored || manifest, 'browser_batch_not_found');
  const salt = stored ? stored.salt : randomUUID();
  check(typeof salt === 'string' && salt.length === 36, 'browser_batch_unavailable');
  const fingerprint = manifest ? digest([salt, manifest]) : undefined;
  if (stored && manifest) check(stored.fingerprint === fingerprint, 'browser_batch_plan_changed');
  const states: Status[] = stored ? (stored.states as Status[]) : Array(total).fill('pending');
  check(
    Array.isArray(states) &&
      states.length > 0 &&
      states.length <= 100 &&
      (!total || states.length === total) &&
      states.every((s) =>
        ['pending', 'unmatched', 'read', 'verified', 'uncertain', 'awaiting_receipt'].includes(s),
      ),
    'browser_batch_unavailable',
  );
  const receipts = stored ? row(stored.receipts) : ({} as Row);
  const seal = (index: number, receipt: string) => digest([salt, index, receipt]);
  const recordReceipt = (index: number, receipt: string) => {
    receipts[index] = seal(index, receipt);
    states[index] = 'verified';
  };
  let revision = prior?.revision ?? null;
  const save = async () => {
    context.signal.throwIfAborted();
    check(fingerprint, 'browser_batch_unavailable');
    const result = await context.records.write({
      key,
      expectedRevision: revision,
      contentType,
      contentVersion: 1,
      value: { kind: 'batch', salt, fingerprint, states: [...states], receipts: { ...receipts } },
    });
    revision = result.revision;
    progress?.(summary(name, states, []));
  };
  async function reserve(index: number, identity: Json[]) {
    check(states[index] === 'pending', 'browser_batch_unavailable');
    const key = 'batch-write/' + digest([context.runId, ...identity]);
    check(!(await context.records.get(key)), 'browser_batch_duplicate_input');
    states[index] = 'uncertain';
    await save();
    context.signal.throwIfAborted();
    await context.records.write({
      key,
      expectedRevision: null,
      contentType,
      contentVersion: 1,
      value: { kind: 'batch_write', reserved: true },
    });
  }
  if (!prior) await save();
  return {
    states,
    save,
    reserve,
    recordReceipt,
    matches: (i: number, r: string) => receipts[i] === seal(i, r),
  };
}

export function receiptFor(lines: string[], proof: string) {
  const matches = lines.filter(
    (line) =>
      line === proof ||
      (line.startsWith(proof) && /^[\s:：,，。#·]/u.test(line.slice(proof.length))),
  );
  return matches.length === 1 && Buffer.byteLength(matches[0]!) <= 1024 ? matches[0] : undefined;
}

export async function reviewReceipts(
  name: string,
  items: readonly { key: string; expectText?: string }[],
  lines: string[],
  book: Awaited<ReturnType<typeof journal>>,
) {
  const { states, recordReceipt, save, matches } = book;
  const results: Row[] = [];
  for (const [i, item] of items.entries()) {
    if (states[i] !== 'awaiting_receipt' && states[i] !== 'verified') continue;
    const receipt = receiptFor(lines, item.expectText!);
    if (receipt && states[i] === 'awaiting_receipt') {
      recordReceipt(i, receipt);
      await save();
    }
    const match = receipt && matches(i, receipt);
    results.push({
      key: item.key,
      index: i + 1,
      status: match ? 'verified' : 'not_confirmed',
      ...(match ? { receipt } : {}),
    });
  }
  const report = summary(name, states, results);
  if (results.some((x) => x.status === 'not_confirmed')) return { ...report, status: 'stopped' };
  return report;
}
export function summary(name: string, states: Status[], items: Row[]): Row {
  const count = (s: Status) => states.filter((x) => x === s).length;
  const pending = count('pending');
  return {
    name,
    status:
      count('uncertain') || count('awaiting_receipt')
        ? 'stopped'
        : pending
          ? 'paused'
          : count('unmatched')
            ? 'partial'
            : 'completed',
    total: states.length,
    pending,
    verified: count('verified'),
    read: count('read'),
    unmatched: count('unmatched'),
    uncertain: count('uncertain') + count('awaiting_receipt'),
    states: [...states],
    items,
    replayAllowed: false,
  };
}
