import type { Json } from '../../extensions';
import { canonicalJson } from '../../json';
import {
  type BatchContext,
  digest,
  journal,
  receiptFor,
  reviewReceipts,
  summary,
} from '../batch-journal';

import { browserUrl } from './page-api';
import type { BrowserPageState } from './page-operations';
import { verificationPrompt } from './script-verification';
import { roleText, snapshotTextPrefix } from './snapshot-text';

export type { BatchContext } from '../batch-journal';

type Row = Record<string, Json>;
type Send = (method: string, args: Json, verify?: () => Promise<void>) => Promise<Json>;

type Step = { action: string; target: Row; value?: string };
type Item = {
  key: string;
  url?: string;
  requireText?: string;
  expectText?: string;
  steps?: Step[];
};

function check(ok: unknown, code = 'browser_batch_arguments'): asserts ok {
  if (!ok) throw Error(code);
}
function row(value: Json | undefined, keys?: string[]): Row {
  check(value && typeof value === 'object' && !Array.isArray(value));
  if (keys) check(Object.keys(value).every((k) => keys.includes(k)));
  return value;
}
function text(value: unknown, max = 160) {
  check(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= max &&
      !/[\p{Cc}\p{Cf}]/u.test(value),
  );
  return value;
}
function parseStep(raw: Json): Step {
  const s = row(raw, ['action', 'role', 'name', 'label', 'value']);
  const action = text(s.action);
  check(['fill', 'check', 'uncheck', 'click'].includes(action));
  const byLabel = s.label !== undefined;
  check(
    byLabel
      ? s.role === undefined && s.name === undefined
      : s.role !== undefined && s.name !== undefined,
  );
  const target: Row = byLabel
    ? { kind: 'label', value: text(s.label) }
    : { role: text(s.role, 64), name: text(s.name) };
  if (action === 'fill') return { action, target, value: text(s.value, 4096) };
  check(s.value === undefined);
  if (action === 'click') check(target.role === 'button');
  return { action, target };
}

function parseItems(raw: Json | undefined, write: boolean): Item[] {
  check(Array.isArray(raw) && raw.length > 0 && raw.length <= 100);
  const keys = new Set<string>(),
    proofs = new Set<string>(),
    plans = new Set<string>();
  return raw.map((value) => {
    const item = row(
      value,
      write ? ['key', 'requireText', 'steps', 'expectText'] : ['key', 'url', 'expectText'],
    );
    const key = text(item.key, 80);
    check(!keys.has(key));
    keys.add(key);
    const expectText = item.expectText === undefined ? undefined : text(item.expectText, 256);
    if (!write) {
      let url: string;
      try {
        url = browserUrl(text(item.url, 8192));
      } catch {
        throw Error('browser_batch_arguments');
      }
      return { key, url, expectText };
    }
    check(expectText && !proofs.has(expectText));
    proofs.add(expectText);
    check(Array.isArray(item.steps) && item.steps.length > 0 && item.steps.length <= 12);
    const steps = item.steps.map(parseStep);
    check(new Set(steps.map((s) => canonicalJson(s.target))).size === steps.length);
    check(steps.every((s, i) => (s.action === 'click') === (i === steps.length - 1)));
    const signature = digest(steps as unknown as Json);
    check(!plans.has(signature));
    plans.add(signature);
    const requireText = item.requireText === undefined ? undefined : text(item.requireText);
    return { key, steps, expectText, requireText };
  });
}

function clean(state: BrowserPageState, review = false) {
  check(
    !state.verification &&
      !state.dialogPending &&
      (!state.stoppedReason || (review && state.stoppedReason === 'batch_stopped')) &&
      !state.webMcpPending &&
      !state.pendingChecks?.size,
    'browser_batch_interrupted',
  );
}
function staticLines(view: Row) {
  check(
    typeof view.snapshot === 'string' && !view.truncated && !view.userAction,
    'browser_batch_observation_incomplete',
  );
  return roleText(view.snapshot, 'statictext');
}

export async function runBrowserBatch(
  state: BrowserPageState,
  method: string,
  args: Row,
  context: BatchContext | undefined,
  call: Send,
  dispatch: Send,
  progress?: (value: Json) => void,
): Promise<Json> {
  check(context?.runId, 'browser_batch_unavailable');
  const name = text(args.name, 48);
  check(/^[A-Za-z][A-Za-z0-9_-]*$/.test(name));
  if (method === 'batchStatus') return summary(name, (await journal(context, name)).states, []);
  const review = method === 'batchReview';
  clean(state, review);
  const write = method === 'batchRun' || review;
  const options = row(args.options ?? {}, write ? ['limit', 'allowWrite'] : ['limit']);
  check(!write || review || options.allowWrite === true, 'browser_batch_write_required');
  const limit = options.limit ?? (write ? 5 : 10);
  check(
    typeof limit === 'number' &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= (write ? 10 : 20),
  );
  const items = parseItems(args.items, write);
  const id = args.id!;
  const identity = async () => {
    clean(state, review);
    const { url, navigation } = row(
      await call('observationPage', { page: state.active!, args: [] }),
    );
    check(
      typeof url === 'string' &&
        typeof navigation === 'number' &&
        Number.isSafeInteger(navigation) &&
        navigation >= 0,
      'browser_batch_document_changed',
    );
    return { url, navigation };
  };
  const initial = write ? await identity() : undefined;
  const verify = async () => {
    const now = await identity();
    check(
      now.url === initial?.url && now.navigation === initial.navigation,
      'browser_batch_document_changed',
    );
  };
  const original = write ? [...state.tabIds].find(([, alias]) => alias === id)?.[0] : null;
  check(!write || original, 'browser_batch_document_changed');
  const book = await journal(
    context,
    name,
    [
      write ? 'batchRun' : method,
      original ?? null,
      initial?.url ?? null,
      initial?.navigation ?? null,
      args.items!,
    ],
    items.length,
    review,
    progress,
  );
  const { states, save, recordReceipt, reserve } = book;
  const results: Row[] = [];
  if (!review && (states.includes('uncertain') || states.includes('awaiting_receipt')))
    return summary(name, states, results);
  const observe = async () => {
    await verify();
    const view = row(await dispatch('snapshot', { id }));
    await verify();
    return staticLines(view);
  };
  if (review) {
    const lines = await observe();
    const report = await reviewReceipts(name, items, lines, book);
    if (state.stoppedReason === 'batch_stopped' && row(report).status !== 'stopped')
      delete state.stoppedReason;
    return report;
  }
  for (const [i, item] of items.entries()) {
    if (states[i] !== 'pending') continue;
    if (results.length >= limit) break;
    clean(state);
    context.signal.throwIfAborted();
    const entry: Row = { index: i + 1, key: item.key };
    if (!write) {
      const report = row(
        await dispatch('observePages', {
          items: [{ url: item.url!, observe: 'text', waitUntil: 'load' }],
        }),
      );
      check(Array.isArray(report.items));
      const data = row(report.items[0]);
      if (
        report.status !== 'completed' ||
        data.status !== 'completed' ||
        data.truncated ||
        typeof data.text !== 'string'
      ) {
        results.push({ ...data, ...entry, status: 'stopped' });
        return { ...row(summary(name, states, results)), status: 'stopped' };
      }
      states[i] = !item.expectText || data.text.includes(item.expectText) ? 'read' : 'unmatched';
      results.push({ ...data, ...entry, status: states[i]! });
      await save();
      continue;
    }
    const before = await observe();
    const proof = item.expectText!;
    if (
      before.some((line) => line.includes(proof)) ||
      (item.requireText && !before.includes(item.requireText))
    ) {
      states[i] = 'unmatched';
      results.push({ ...entry, status: 'unmatched', reason: 'precondition' });
      await save();
      continue;
    }
    const steps = item.steps!;
    let available = true;
    for (const { target } of steps) {
      if ((await dispatch('count', { id, target })) !== 1) {
        available = false;
        break;
      }
    }
    if (available && (await dispatch('isEnabled', { id, target: steps[0]!.target })) !== true)
      available = false;
    if (!available) {
      states[i] = 'unmatched';
      results.push({ ...entry, status: 'unmatched', reason: 'target_unavailable' });
      await save();
      continue;
    }
    await verify();
    await reserve(i, [initial!.url, steps as unknown as Json]);
    const apply = async () => {
      for (const step of steps) {
        await verify();
        const target = step.target;
        if (step.action === 'click') {
          const current = await observe();
          if (
            current.some((line) => line.includes(proof)) ||
            (item.requireText && !current.includes(item.requireText))
          )
            return;
          for (const edit of steps.slice(0, -1)) {
            const input = { id, target: edit.target };
            if (edit.action === 'fill') {
              if (row(await dispatch('getValue', input)).matchesLastFill !== true) return;
            } else if ((await dispatch('isChecked', input)) !== (edit.action === 'check')) return;
          }
        }
        const result = await dispatch(
          step.action,
          { id, target, ...(step.value ? { value: step.value } : {}) },
          verify,
        );
        if (result || state.dialogPending || state.verification || state.stoppedReason) return;
      }
      states[i] = 'awaiting_receipt';
      await save();
      for (const ms of [0, 250, 500, 1000, 1500]) {
        if (ms) await dispatch('waitForTimeout', { id, ms });
        const lines = await observe();
        const receipt = receiptFor(lines, proof);
        if (receipt) return receipt;
      }
      return undefined;
    };
    const receipt = await apply();
    if (!receipt) {
      results.push({ ...entry, status: 'uncertain' });
      break;
    }
    recordReceipt(i, receipt);
    await save();
    results.push({ ...entry, status: 'verified', receipt });
  }
  return summary(name, states, results);
}

// Parallelism is confined to read-only, already discovered sibling documents.
// Drain the entire wave before returning, even on cancellation or a stale binding.
export async function readFrameBatch(
  state: BrowserPageState,
  args: Row,
  call: Send,
): Promise<Json> {
  clean(state);
  const input = args.frames;
  check(Array.isArray(input) && input.length >= 1 && input.length <= 24);
  const tokens = input.map((raw) => {
    const ref = row(raw).ref;
    check(typeof ref === 'string' && /^frame-[a-f0-9-]{36}$/.test(ref));
    return ref;
  });
  check(new Set(tokens).size === tokens.length);
  const page = state.active!;
  const identify = async () => {
    const { url, navigation } = row(await call('observationPage', { page, args: [] }));
    check(
      typeof url === 'string' && typeof navigation === 'number' && Number.isSafeInteger(navigation),
      'browser_batch_document_changed',
    );
    return { url, navigation };
  };
  const before = await identify();
  state.elements.clear();
  const items: Row[] = [];
  for (let i = 0; i < tokens.length; i += 3) {
    clean(state);
    const wave = await Promise.allSettled(
      tokens.slice(i, i + 3).map(async (token, offset): Promise<Row> => {
        const data = row(row(await call('frame', { page, args: [{ token }] })).value);
        check(
          typeof data.token === 'string' &&
            data.token.length > 0 &&
            typeof data.url === 'string' &&
            typeof data.snapshot === 'string' &&
            new URL(data.url).origin === new URL(before.url).origin,
          'browser_batch_document_changed',
        );
        const reason =
          data.userAction || verificationPrompt(data.snapshot, String(data.title ?? ''));
        if (reason) return { index: i + offset + 1, status: 'blocked', reason: String(reason) };
        const raw = roleText(data.snapshot, 'statictext').join('\n');
        const text = snapshotTextPrefix(raw, 16384);
        return {
          index: i + offset + 1,
          status: data.truncated || text !== raw ? 'incomplete' : 'read',
          url: data.url,
          text,
        };
      }),
    );
    const failed = wave.find((r) => r.status === 'rejected');
    const blocked = wave.find((r) => r.status === 'fulfilled' && r.value.status === 'blocked');
    if (blocked?.status === 'fulfilled') {
      state.verification = { page, reason: String(blocked.value.reason) };
      throw Error('browser_user_action_required');
    }
    if (failed?.status === 'rejected') throw failed.reason;
    const now = await identify();
    check(
      state.active === page && now.url === before.url && now.navigation === before.navigation,
      'browser_batch_document_changed',
    );
    for (const result of wave) if (result.status === 'fulfilled') items.push(result.value);
  }
  return { status: items.every((x) => x.status === 'read') ? 'completed' : 'partial', items };
}

// Passive title checks only for retained tabs from this task. Main remains
// the authority for the exact session, incarnation and absence of a lease.
export async function inspectBatchTabs(
  state: BrowserPageState,
  ids: Json | undefined,
  pages: readonly import('./types').BrowserReleasedPage[],
  bound: ReadonlyMap<string, string> | undefined,
  identityKey: (id: import('./types').BrowserSharedPageIdentity) => string,
  peek: (
    id: import('./types').BrowserSharedPageIdentity,
  ) => Promise<import('./types').BrowserReleasedPage | null>,
): Promise<Json> {
  clean(state);
  check(
    Array.isArray(ids) && ids.length > 0 && ids.length <= 8 && new Set(ids).size === ids.length,
  );
  check(!pages.some((x) => x.handoffAfter || x.observationRequired), 'browser_batch_interrupted');
  const selected = ids.map((raw) => {
    const id = text(raw, 64);
    const known = pages.find((p) => p.identity && state.tabIds.get(identityKey(p.identity)) === id);
    check(
      known?.identity &&
        !known.lastUserAction &&
        bound?.get(known.identity.incarnation) === identityKey(known.identity),
      'browser_batch_unavailable',
    );
    return { id, identity: known.identity, url: known.url };
  });
  const items: Row[] = [];
  for (let i = 0; i < selected.length; i += 3) {
    const wave = await Promise.allSettled(
      selected.slice(i, i + 3).map(async ({ id, identity, url }): Promise<Row> => {
        const value = await peek(identity);
        if (
          !value?.identity ||
          value.handoffAfter ||
          value.observationRequired ||
          identityKey(value.identity) !== identityKey(identity) ||
          value.url !== url
        )
          return { id, status: 'unavailable' };
        return { id, status: 'read', url, title: snapshotTextPrefix(value.title, 512) };
      }),
    );
    for (const result of wave) {
      if (result.status === 'rejected') throw result.reason;
      items.push(result.value);
    }
  }
  return { status: items.every((x) => x.status === 'read') ? 'completed' : 'partial', items };
}
