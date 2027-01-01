import { setTimeout as delay } from 'node:timers/promises';
import type { Json, ToolContext } from '../extensions';
import { restrictedReviewText } from '../permissions/review-material';
import { digest, journal, receiptFor, reviewReceipts, summary } from './batch-journal';
import type { ComputerTrace } from './computer-trace';

type Row = Record<string, Json>;
type Action = 'setValue' | 'check' | 'uncheck' | 'click';
type Step = { action: Action; name: string; text?: string; field?: string };
type Item = {
  key: string;
  prefix?: string;
  requireText?: string;
  expectText?: string;
  steps?: Step[];
};
export type BatchControl = {
  name: string;
  role: string;
  ref?: string;
  actions: string[];
  value?: string;
  checked?: boolean;
};
export type BatchWindow = {
  identity: string;
  lines: string[];
  controls: BatchControl[];
  state: string;
};
export type BatchGuard = { requireText: string; expectText: string; edits: Step[] };
type Port = {
  platform: 'win32' | 'darwin';
  app: string;
  context: ToolContext;
  trace: ComputerTrace;
  authorize: () => Promise<void>;
  dispatch: (method: string, args: Json) => Promise<Json>;
  window: (id: string, raw: Row) => BatchWindow;
  readWindows?: (ids: string[]) => Promise<string[][]>;
  guard?: (guard: BatchGuard | undefined) => void;
  verified?: (markerGone: boolean) => void;
  late?: (id: string, button: string, marker: string) => void;
};
function check(ok: unknown, code = 'invalid_computer_batch'): asserts ok {
  if (!ok) throw Error(code);
}
function object(value: Json | undefined, keys?: string[]): Row {
  check(value && typeof value === 'object' && !Array.isArray(value));
  check(!keys || Object.keys(value).every((k) => keys.includes(k)));
  return value;
}
function text(value: Json | undefined, max = 160) {
  check(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= max &&
      !/[\p{Cc}\p{Cf}]/u.test(value) &&
      !restrictedReviewText(value),
  );
  return value;
}
function nameOf(value: Json | undefined) {
  const name = text(value, 48);
  check(/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name));
  return name;
}
function validateSteps(raw: Json | undefined, template: boolean, mac: boolean): Step[] {
  check(Array.isArray(raw) && raw.length >= 1 && raw.length <= 6);
  const seen = new Set<string>();
  return raw.map((value, i) => {
    const s = object(value, ['action', 'name', template ? 'field' : 'text']);
    const action = s.action;
    check(
      action === 'click' ||
        action === 'setValue' ||
        (!mac && (action === 'check' || action === 'uncheck')),
    );
    check((action === 'click') === (i === raw.length - 1));
    const name = text(s.name);
    check(!seen.has(name));
    seen.add(name);
    if (action === 'setValue')
      return template
        ? { action, name, field: nameOf(s.field) }
        : { action, name, text: text(s.text, 1024) };
    check(s.text === undefined && s.field === undefined);
    return { action, name };
  });
}
function plan(raw: Json | undefined, read: boolean, mac: boolean, template?: Step[]): Item[] {
  check(Array.isArray(raw) && raw.length > 0 && raw.length <= 100);
  const keys = new Set<string>(),
    conditions = new Set<string>(),
    proofs = new Set<string>();
  return raw.map((value) => {
    const item = object(
      value,
      read
        ? ['key', 'prefix']
        : ['key', 'requireText', 'expectText', template ? 'fields' : 'steps'],
    );
    const key = text(item.key, 80);
    check(!keys.has(key));
    keys.add(key);
    if (read) return { key, prefix: text(item.prefix) };
    const requireText = text(item.requireText),
      expectText = text(item.expectText);
    check(!conditions.has(requireText) && !proofs.has(expectText) && requireText !== expectText);
    conditions.add(requireText);
    proofs.add(expectText);
    if (!template)
      return { key, requireText, expectText, steps: validateSteps(item.steps, false, mac) };
    const fields = object(
      item.fields ?? {},
      template.flatMap((s) => (s.field ? [s.field] : [])),
    );
    return {
      key,
      requireText,
      expectText,
      steps: template.map((s) =>
        s.field
          ? {
              action: s.action,
              name: s.name,
              text: text(Object.hasOwn(fields, s.field) ? fields[s.field] : undefined, 1024),
            }
          : s,
      ),
    };
  });
}
function control(view: BatchWindow, step: Step) {
  const found = view.controls.filter((c) => c.name === step.name);
  if (found.length !== 1) return;
  const c = found[0]!;
  if (
    step.action === 'click'
      ? c.role !== 'button'
      : step.action === 'setValue'
        ? !['textfield', 'textarea', 'textbox', 'edit'].includes(c.role)
        : c.role !== 'checkbox'
  )
    return;
  return c;
}
function ready(view: BatchWindow, item: Item) {
  return (
    view.lines.filter((line) => line === item.requireText).length === 1 &&
    !view.lines.some((line) => line.includes(item.expectText!))
  );
}
function matches(view: BatchWindow, steps: Step[]) {
  return steps.every((step) => {
    const c = control(view, step);
    return (
      !!c &&
      (step.action === 'setValue' ? c.value === step.text : c.checked === (step.action === 'check'))
    );
  });
}
const recipes = new Map<string, { expires: number; values: Map<string, Step[]> }>();
function flows(scope: string) {
  const now = performance.now();
  for (const [k, v] of recipes) if (v.expires <= now) recipes.delete(k);
  const existing = recipes.get(scope);
  if (existing) return existing.values;
  if (recipes.size >= 64) recipes.delete(recipes.keys().next().value!);
  const values = new Map<string, Step[]>();
  recipes.set(scope, { expires: now + 900000, values });
  return values;
}
export function computerBatch(port: Port) {
  const { context, trace, app, platform, authorize, dispatch } = port;
  const mac = platform === 'darwin';
  let halted = false;
  let progress: Json | undefined;
  const send = (method: string, args: Row) => {
    context.signal.throwIfAborted();
    return trace.run(method, args, () => dispatch(method, args), authorize);
  };
  const observe = async (id: string) => {
    const raw = object(
      await send('snapshot', mac ? { windowId: id } : { windowId: id, includeBounds: true }),
    );
    check(
      raw.window === id && !raw.incomplete && !raw.visualNeeded,
      'computer_snapshot_incomplete',
    );
    const view = port.window(id, raw);
    check(view.identity && view.state, 'computer_target_unavailable');
    return view;
  };
  async function run(input: Json): Promise<Json> {
    const {
      action,
      name: rawName,
      items: raw,
      options,
    } = object(input, ['action', 'name', 'items', 'options']);
    check(context.runId, 'computer_batch_unavailable');
    await authorize();
    const scope = digest([platform, app, context.sessionId, context.runId]);
    if (action === 'listFlows')
      return [...flows(scope)].map(([name, steps]) => ({ name, steps: steps.length }));
    if (action === 'windows') {
      const listing = object(await send('listWindows', {}));
      check(Array.isArray(listing.windows), 'computer_windows_unavailable');
      if (raw === undefined) return listing;
      check(
        Array.isArray(raw) && raw.length && raw.length <= 8 && new Set(raw).size === raw.length,
      );
      const ids = raw.map((v) => text(v, 80));
      const windows = listing.windows;
      const available = ids.filter((id) => windows.filter((w) => object(w).id === id).length === 1);
      const readings = new Map<string, string[]>();
      if (port.readWindows) {
        for (let i = 0; i < available.length; i += 3) {
          const wave = available.slice(i, i + 3);
          const seen = await port.readWindows(wave);
          wave.forEach((id, index) => {
            readings.set(id, seen[index]!);
          });
        }
      }
      const results: Row[] = [];
      for (const id of ids) {
        if (!available.includes(id)) {
          results.push({ windowId: id, status: 'unavailable' });
          continue;
        }
        const original = readings.get(id) ?? (await observe(id)).lines;
        const lines = original
          .filter((l) => l.length <= 256 && !restrictedReviewText(l))
          .slice(0, 8);
        results.push({
          windowId: id,
          status: 'read',
          lines,
          truncated: lines.length !== original.length,
        });
      }
      return results;
    }
    const name = nameOf(rawName);
    if (action === 'saveFlow') {
      const values = flows(scope);
      check(!values.has(name) && values.size < 16, 'computer_flow_unavailable');
      const steps = validateSteps(raw, true, mac);
      values.set(name, steps);
      return { name, steps: steps.length };
    }
    const template =
      action === 'flowSteps' || action === 'runFlow' ? flows(scope).get(name) : undefined;
    if (action === 'flowSteps' || action === 'runFlow')
      check(template, 'computer_flow_unavailable');
    if (action === 'flowSteps') return structuredClone(template!) as unknown as Json;
    const opts = object(options ?? {}, ['windowId', 'limit', 'allowWrite', 'batch', 'flow']);
    const job = action === 'runFlow' ? nameOf(opts.batch) : name;
    const checkpoint = 'desktop-' + digest([platform, app, job]);
    if (action === 'status')
      return summary(
        name,
        (await journal(context, checkpoint, undefined, 0, false, undefined, 'computer')).states,
        [],
      );
    check(['run', 'read', 'review', 'resume', 'runFlow'].includes(String(action)));
    const read = action === 'read';
    const review = action === 'review';
    check(!halted || read || review, 'computer_batch_stopped');
    if (!read && !review) check(opts.allowWrite === true, 'computer_batch_write_required');
    const windowId = text(opts.windowId, 80);
    check(/^w-[0-9]+$/.test(windowId));
    const limit = opts.limit ?? (read ? 20 : 5);
    check(
      typeof limit === 'number' &&
        Number.isInteger(limit) &&
        limit > 0 &&
        limit <= (read ? 20 : 10),
    );
    const flow = opts.flow !== undefined ? flows(scope).get(nameOf(opts.flow)) : template;
    if (opts.flow !== undefined) check(!template && !read && flow, 'computer_flow_unavailable');
    const items = plan(raw, read, mac, flow);
    if (mac) await send('listWindows', {});
    let current = await observe(windowId);
    const identity = current.identity;
    const refresh = async () => {
      if (mac) await send('listWindows', {});
      const next = await observe(windowId);
      check(next.identity === identity, 'computer_batch_window_changed');
      current = next;
    };
    const book = await journal(
      context,
      checkpoint,
      [platform, app, windowId, identity, read ? 'read' : 'write', items as unknown as Json],
      items.length,
      review || action === 'resume',
      (v) => {
        progress = { ...object(v), name: job };
      },
      'computer',
    );
    const { states, save } = book;
    const results: Row[] = [];
    if (review) {
      const index = states.indexOf('awaiting_receipt');
      const report = await reviewReceipts(
        job,
        items,
        [...new Set(current.lines.filter((line) => !restrictedReviewText(line)))],
        book,
      );
      const item = items[index];
      if (item && states[index] === 'verified' && !current.lines.includes(item.requireText!))
        port.late?.(windowId, item.steps!.at(-1)!.name, item.requireText!);
      return report;
    }
    if (states.some((s) => s === 'uncertain' || s === 'awaiting_receipt'))
      return summary(job, states, results);
    for (const [i, item] of items.entries()) {
      if (states[i] !== 'pending') continue;
      if (results.length >= limit) break;
      context.signal.throwIfAborted();
      const entry: Row = { index: i + 1, key: item.key };
      if (read) {
        const line = receiptFor(current.lines, item.prefix!);
        if (line && !restrictedReviewText(line)) {
          if (JSON.stringify(results).length + line.length > 3800 && results.length) break;
          states[i] = 'read';
          results.push({ ...entry, status: 'read', text: line });
        } else {
          states[i] = 'unmatched';
          results.push({ ...entry, status: 'unmatched' });
        }
        await save();
        continue;
      }
      const steps = item.steps!;
      // Never begin a row without room for preflight, readback and bounded polling.
      const cost = mac ? 3 * steps.length + 8 : 2 * steps.length + 4;
      if (trace.remaining < cost) break;
      await refresh();
      if (
        !ready(current, item) ||
        steps.some((s) => !control(current, s)?.actions.includes(s.action))
      ) {
        states[i] = 'unmatched';
        results.push({ ...entry, status: 'unmatched' });
        await save();
        continue;
      }
      const edits: Step[] = [];
      await book.reserve(i, [platform, app, identity, item.requireText!, steps.at(-1)!.name]);
      let clicked = false;
      try {
        for (const step of steps) {
          if (!ready(current, item) || !matches(current, edits)) break;
          const c = control(current, step);
          if (!c?.actions.includes(step.action)) break;
          port.guard?.({
            requireText: item.requireText!,
            expectText: item.expectText!,
            edits: [...edits],
          });
          const target: Row = mac
            ? { windowId, name: c.name, state: current.state }
            : { ref: c.ref! };
          if (step.text !== undefined) target.text = step.text;
          const reply = object(await send(step.action, target));
          if (step.action === 'click') {
            if (!['delivered_verified', 'delivered_unverified'].includes(String(reply.delivery)))
              break;
            clicked = true;
            states[i] = 'awaiting_receipt';
            await save();
          } else {
            edits.push(step);
            await refresh();
          }
        }
      } finally {
        port.guard?.(undefined);
      }
      let receipt: string | undefined;
      if (clicked)
        for (const ms of [0, 250, 600, 1000]) {
          if (ms) await delay(ms, undefined, { signal: context.signal });
          await refresh();
          // Some accessibility providers repeat one receipt on sibling labels.
          // Keep distinct receipts ambiguous. Never deduplicate action targets.
          receipt = receiptFor([...new Set(current.lines)], item.expectText!);
          if (receipt && !restrictedReviewText(receipt)) break;
          receipt = undefined;
        }
      if (!receipt) {
        halted = true;
        results.push({ ...entry, status: states[i]! });
        break;
      }
      book.recordReceipt(i, receipt);
      await save();
      port.verified?.(!current.lines.includes(item.requireText!));
      results.push({ ...entry, status: 'verified', receipt });
    }
    return summary(job, states, results);
  }
  return {
    call(method: string, args: Json) {
      if (method === 'batch') return run(args);
      if (
        halted &&
        ![
          'snapshot',
          'find',
          'get',
          'is',
          'wait',
          'waitFor',
          'listWindows',
          'traceShow',
          'traceExport',
        ].includes(method)
      )
        return Promise.reject(Error('computer_batch_stopped'));
      return trace.run(method, args, () => dispatch(method, args), authorize);
    },
    progress: () => progress,
  };
}
