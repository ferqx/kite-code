import { createHmac, randomBytes } from 'node:crypto';
import type { Json } from '../extensions';
import { canonicalJson } from '../json';
import { restrictedReviewText } from '../permissions/review-material';
import { check, record } from './windows-computer-controls';

// Process-local keyed comparisons. No window contents, native identifiers,
// control labels or reusable dictionary hashes are retained between scripts.
const secret = randomBytes(32);
const seal = (value: Json) =>
  createHmac('sha256', secret).update(canonicalJson(value)).digest('hex');
export function windowIdentity(
  session: string,
  run: string | null,
  app: string,
  program: string,
  windowId: string,
  pid: number,
  instance: string,
) {
  return seal([session, run, app, program, windowId, pid, instance]);
}

type Row = Record<string, Json>;
type Point = {
  fingerprint: string;
  observedRow?: string;
  changedRow?: (scope: string) => string | undefined;
  numericRelation?: NumericRelation;
  compareField?: (id: string) => NumericRelation | undefined;
  field?: string;
  expected?: string;
  kind?: 'text' | 'checkbox';
  labels?: Map<string, string>;
  nodeCount?: number;
  values?: Map<string, string>;
};
function safeLabel(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim() === raw &&
    raw.normalize('NFKC') === raw &&
    /^[\p{L}][\p{L} _-]{0,39}$/u.test(raw) &&
    !restrictedReviewText(raw) &&
    !/password|secret|credential|token|private|login|address|account|phone|email|system|instruction|ignore|override|approve|密码|验证|密钥|电话|手机|邮箱|账户|账号|地址|忽略|系统|指令|批准|审批/iu.test(
      raw,
    )
  );
}
// A short static label is untrusted evidence, never permission.
export function observedButtonRow(value: unknown): value is string {
  if (typeof value !== 'string' || restrictedReviewText(value)) return false;
  const parts = /^(\p{L}{1,16}\d{0,3}) (\p{L}{1,16})$/u.exec(value);
  if (!parts) return false;
  const [, subject, status] = parts;
  return subject!.length >= 2 && metric(subject!.replace(/\d+$/, '')) && metric(status);
}
const previousRows = new Map<string, { subject: string; initial: string; expires: number }>();
export function rememberButtonRow(scope: string, row?: string) {
  previousRows.delete(scope);
  if (!row) return;
  if (previousRows.size >= 64) previousRows.delete(previousRows.keys().next().value!);
  previousRows.set(scope, {
    subject: seal(row.split(' ')[0]!),
    initial: seal(row),
    expires: performance.now() + lifetime,
  });
}
function changedRow(scope: string, rows: string[]) {
  const prior = previousRows.get(scope);
  if (!prior || prior.expires <= performance.now()) return;
  const candidates = rows.filter((line) => seal(line.split(' ')[0]!) === prior.subject);
  if (candidates.length !== 1) return;
  const line = candidates[0]!.split(' ').slice(0, 2).join(' ');
  if (observedButtonRow(line) && seal(line) !== prior.initial) return line;
  return undefined;
}
type NumericRelation = { lower: string; higher: string; aboveLower: string[] };
function metric(label: unknown): label is string {
  return (
    safeLabel(label) &&
    /^\p{L}{1,16}$/u.test(label) &&
    !/pin|card|pass|auth|key|cvv|otp|code|number|id$|卡号|口令|编号|证件|安全码|用户|姓名|余额|金额|薪资/i.test(
      label,
    )
  );
}

export function numericRelation(value: Json | undefined): NumericRelation | undefined {
  if (!value || Array.isArray(value) || typeof value !== 'object') return;
  const { lower, higher, aboveLower } = value;
  if (
    !metric(lower) ||
    !metric(higher) ||
    !Array.isArray(aboveLower) ||
    aboveLower.length > 3 ||
    !aboveLower.every(metric) ||
    new Set([lower, higher, ...aboveLower]).size !== aboveLower.length + 2
  )
    return;
  return { lower, higher, aboveLower };
}

// A single non-interactive row can corroborate a difference. Neither its
// values nor its free text are included in the review. Never infer consent.
function observedDifference(rows: string[], name: string, proposed: string) {
  if (!safeLabel(name) || !/^[1-9]\d{0,3}$/.test(proposed)) return;
  const candidates = rows.filter((line) => {
    const key = line.split(' ', 1)[0]!;
    return key.length >= 2 && name.startsWith(key) && /\d/.test(line);
  });
  if (candidates.length !== 1) return;
  const line = candidates[0]!;
  if (line.length > 120 || restrictedReviewText(line)) return;
  const [key, ...parts] = line.replace(/(\p{L}) +(?=\d)/gu, '$1').split(/ +/);
  if (!metric(key) || parts.length < 2 || parts.length > 5) return;
  const values = new Map<string, number>();
  for (const part of parts) {
    const match = /^(\p{L}{1,16})(0|[1-9]\d{0,3})$/u.exec(part);
    if (!match || !metric(match[1]) || values.has(match[1])) return;
    values.set(match[1], Number(match[2]));
  }
  const pairs = [];
  for (const [lower, base] of values)
    for (const [higher, end] of values) {
      if (end - base !== Number(proposed)) continue;
      const aboveLower = [...values]
        .filter(([label, v]) => label !== higher && v > base)
        .map(([label]) => label);
      pairs.push({ lower, higher, aboveLower });
    }
  return pairs.length === 1 ? pairs[0] : undefined;
}

type Ledger = {
  fingerprint: string;
  edits: number;
  fields: Map<string, 'text' | 'checkbox'>;
  expires: number;
};
const ledgers = new Map<string, Ledger>();
const lifetime = 15 * 60 * 1000;

// Separate from edit continuity: a repaint, new refs or an incomplete follow-up
// tree must not reset a pending submission. Keep only keyed identities.
type Reservation = { expires: number; pending?: string; completed?: string };
const submitted = new Map<string, Reservation>();
export function confirmLateSubmission(window: string, nativeId: string, marker: string) {
  const entry = submitted.get(seal([window, nativeId]));
  if (entry?.pending === seal(marker)) {
    entry.completed = entry.pending;
    delete entry.pending;
    ledgers.delete(window);
  }
}
export function formSubmission(window: string, nativeId: string, marker?: string) {
  const id = seal([window, nativeId]);
  let reserved: Reservation | undefined;
  const available = () => {
    const now = performance.now();
    for (const [key, entry] of submitted) if (entry.expires <= now) submitted.delete(key);
    const prior = submitted.get(id);
    check(
      !prior || (marker && prior.completed && prior.completed !== seal(marker)),
      'computer_native_delivered_unverified',
    );
  };
  return {
    available,
    reserve() {
      available();
      check(submitted.size < 1024, 'computer_target_unavailable');
      reserved = {
        expires: performance.now() + lifetime,
        ...(marker ? { pending: seal(marker) } : {}),
      };
      submitted.set(id, reserved);
    },
    complete(markerGone: boolean) {
      if (!reserved || submitted.get(id) !== reserved || !marker) return;
      if (markerGone) reserved.completed = seal(marker);
      delete reserved.pending;
      ledgers.delete(window);
    },
  };
}

export type FormEvidence = {
  scope: 'same_run_window';
  baseline: 'before_first_verified_edit';
  verifiedEdits: number;
  changedFields: number;
  verifiedControlLabels?: string[];
  textFields: number;
  checkboxes: number;
  otherObservedChanges: 0;
  comparedWindowNodes: number;
  coverage: 'complete_accessibility_tree';
  outsideTree: 'not_observed';
};

export function formEvidence(value: Json | undefined): FormEvidence | undefined {
  if (!value || Array.isArray(value) || typeof value !== 'object') return;
  const {
    scope,
    verifiedControlLabels,
    baseline,
    verifiedEdits,
    changedFields,
    textFields,
    checkboxes,
    otherObservedChanges,
    comparedWindowNodes,
    coverage,
    outsideTree,
  } = value;
  if (
    scope !== 'same_run_window' ||
    baseline !== 'before_first_verified_edit' ||
    otherObservedChanges !== 0 ||
    coverage !== 'complete_accessibility_tree' ||
    outsideTree !== 'not_observed' ||
    typeof comparedWindowNodes !== 'number' ||
    !Number.isSafeInteger(comparedWindowNodes) ||
    comparedWindowNodes > 512 ||
    typeof verifiedEdits !== 'number' ||
    typeof changedFields !== 'number' ||
    comparedWindowNodes <= changedFields ||
    (verifiedControlLabels !== undefined &&
      (!Array.isArray(verifiedControlLabels) ||
        verifiedControlLabels.length !== changedFields ||
        verifiedControlLabels.length > 8 ||
        !verifiedControlLabels.every(safeLabel) ||
        new Set(verifiedControlLabels).size !== changedFields)) ||
    typeof textFields !== 'number' ||
    typeof checkboxes !== 'number' ||
    ![verifiedEdits, changedFields, textFields, checkboxes].every(
      (n) => Number.isSafeInteger(n) && n >= 0 && n <= 64,
    ) ||
    verifiedEdits < changedFields ||
    changedFields === 0 ||
    textFields + checkboxes !== changedFields
  )
    return;
  return {
    scope,
    ...(verifiedControlLabels === undefined ? {} : { verifiedControlLabels }),
    baseline,
    verifiedEdits,
    changedFields,
    textFields,
    checkboxes,
    otherObservedChanges,
    comparedWindowNodes,
    coverage,
    outsideTree,
  };
}

// Compare every observed node, not only the editable fields. A new dialog,
// changed label, layout, disabled state, sibling edit or incomplete subtree
// prevents attribution. Only CLI-generated snapshot refs are transient.
export function formPoint(
  data: Json,
  windowId: string,
  window: Json,
  target?: {
    role: string;
    name: string;
    bounds: Json;
    nativeId?: string;
    method: string;
    text?: string;
    marker?: string;
  },
): Point {
  const snapshot = record(data);
  check(record(snapshot.window).id === windowId && snapshot.complete === true);
  let nodes = 0;
  const matches: Row[] = [];
  const rows: string[] = [];
  // Reconstruct labels only from the current observation. The inter-call
  // ledger keeps opaque identities and never retains the labels or values.
  const labels = new Map<string, string>();
  const values = new Map<string, string>();
  const identifiers = new Map<string, number>();
  function visit(raw: Json, depth: number): Row {
    check(++nodes <= 512 && depth <= 64);
    const { ref_id: _ref, children = [], ...node } = record(raw);
    check(
      Array.isArray(children) &&
        !node.subtree_truncated &&
        !node.truncated &&
        node.role !== 'securetextfield',
    );
    const states = node.states ?? [];
    if (node.native_id) {
      const id = record(node.native_id);
      if (id.kind === 'automation_id' && typeof id.value === 'string')
        identifiers.set(id.value, (identifiers.get(id.value) ?? 0) + 1);
    }
    check(
      Array.isArray(states) &&
        states.every(
          (s) =>
            typeof s === 'string' && !['protected', 'secure', 'hidden', 'offscreen'].includes(s),
        ),
    );
    if (target && node.role === target.role && node.name === target.name) matches.push(node);
    if (
      (target?.text || target?.method === 'click') &&
      node.role === 'statictext' &&
      typeof node.name === 'string' &&
      !children.length &&
      !_ref &&
      (!node.available_actions ||
        (Array.isArray(node.available_actions) && !node.available_actions.length))
    )
      rows.push(node.name);
    if (
      target?.method === 'click' &&
      node.bounds &&
      typeof node.role === 'string' &&
      ['textfield', 'textbox', 'textarea', 'edit', 'checkbox'].includes(node.role) &&
      safeLabel(node.name) &&
      node.value !== node.name
    ) {
      const identity = seal([node.role, node.name, node.bounds, node.native_id ?? null]);
      labels.set(identity, node.name);
      if (node.role !== 'checkbox' && typeof node.value === 'string' && node.value.length <= 512)
        values.set(identity, node.value);
    }
    node.children = children.map((c) => visit(c, depth + 1));
    return node;
  }
  const tree = visit(snapshot.tree!, 0);
  const digest = () => seal([window, tree]);
  const fingerprint = digest();
  if (!target) return { fingerprint };
  const node = matches[0];
  check(
    node &&
      matches.length === 1 &&
      node.bounds &&
      canonicalJson(node.bounds) === canonicalJson(target.bounds),
  );
  const native = node.native_id ? record(node.native_id) : undefined;
  check(
    native?.kind === 'automation_id' &&
      typeof native.value === 'string' &&
      native.value &&
      identifiers.get(native.value) === 1 &&
      (!target.nativeId || native.value === target.nativeId),
  );
  check(!Array.isArray(node.states) || !node.states.includes('disabled'));
  const field = seal([target.role, target.name, target.bounds, node.native_id ?? null]);
  if (target.method === 'click') {
    const eligible = rows.filter(observedButtonRow);
    const associated = eligible.filter((line) => {
      const subject = line.split(' ')[0]!;
      const at = target.name.indexOf(subject);
      return at >= 0 && !/\d/.test(target.name[at + subject.length] ?? '');
    });
    const observedRow =
      associated.length === 1
        ? associated[0]
        : eligible.length === 1 && eligible[0] === target.marker
          ? eligible[0]
          : undefined;
    return {
      fingerprint,
      field,
      ...(observedRow ? { observedRow } : {}),
      changedRow: (scope) => changedRow(scope, rows),
      labels,
      values,
      nodeCount: nodes,
      compareField: (id) => observedDifference(rows, labels.get(id) ?? '', values.get(id) ?? ''),
    };
  }
  if (
    (target.method === 'setValue' || target.method === 'type') &&
    target.text &&
    ['edit', 'textfield', 'textbox', 'textarea'].includes(target.role) &&
    (node.value ?? '') === ''
  ) {
    node.value = target.text;
    return {
      fingerprint,
      field,
      kind: 'text',
      expected: digest(),
      numericRelation: observedDifference(rows, target.name, target.text),
    };
  }
  if (['toggle', 'check', 'uncheck'].includes(target.method) && target.role === 'checkbox') {
    const states = node.states ?? [];
    check(Array.isArray(states) && !states.includes('indeterminate') && !states.includes('mixed'));
    const before = states.includes('checked');
    const after = target.method === 'toggle' ? !before : target.method === 'check';
    check(before !== after);
    node.states = after ? [...states, 'checked'] : states.filter((s) => s !== 'checked');
    return { fingerprint, field, kind: 'checkbox', expected: digest() };
  }
  return { fingerprint, field };
}

export function observedButtonDelivery(before: Point | undefined, after: Point | undefined) {
  return {
    delivery: 'delivered_unverified',
    applicationEffect: 'unverified',
    verification:
      !before || !after
        ? 'readback_unavailable'
        : before.fingerprint === after.fingerprint
          ? 'same_window_unchanged'
          : 'same_window_changed',
    replayAllowed: false,
  };
}

export function reviewForm(key: string, before: Point | undefined) {
  const now = performance.now();
  for (const [id, entry] of ledgers) if (entry.expires <= now) ledgers.delete(id);
  const prior = ledgers.get(key);
  const continuous = !!before && (!prior || prior.fingerprint === before.fingerprint);
  const labels =
    prior && continuous && prior.fields.size <= 8
      ? [...prior.fields.keys()].map((field) => before?.labels?.get(field))
      : [];
  const evidence =
    prior && continuous && prior.edits > 0
      ? formEvidence({
          scope: 'same_run_window',
          baseline: 'before_first_verified_edit',
          verifiedEdits: prior.edits,
          changedFields: prior.fields.size,
          ...(labels.length === prior.fields.size &&
          labels.every(safeLabel) &&
          new Set(labels).size === labels.length
            ? { verifiedControlLabels: labels }
            : {}),
          textFields: [...prior.fields.values()].filter((x) => x === 'text').length,
          checkboxes: [...prior.fields.values()].filter((x) => x === 'checkbox').length,
          otherObservedChanges: 0,
          comparedWindowNodes: before?.nodeCount ?? 0,
          coverage: 'complete_accessibility_tree',
          outsideTree: 'not_observed',
        })
      : undefined;
  const valid = () => prior === ledgers.get(key) && (!prior || prior.expires > performance.now());
  const verifiedText =
    evidence?.textFields === 1 && evidence.verifiedControlLabels && prior
      ? [...prior.fields].find(([, kind]) => kind === 'text')?.[0]
      : undefined;
  return {
    evidence,
    numericRelation: verifiedText ? before?.compareField?.(verifiedText) : undefined,
    comparisonText:
      prior && evidence?.verifiedControlLabels?.length === 1 && evidence.textFields === 1
        ? before?.values?.get([...prior.fields.keys()][0]!)
        : undefined,
    valid,
    record(after?: Point) {
      const fields = new Map(prior?.fields);
      const changed =
        continuous &&
        valid() &&
        before?.field &&
        before.kind &&
        after &&
        before.expected === after.fingerprint &&
        !fields.has(before.field) &&
        (prior?.edits ?? 0) < 64;
      if (changed && before?.field && before.kind) fields.set(before.field, before.kind);
      if (!ledgers.has(key) && ledgers.size >= 64) ledgers.delete(ledgers.keys().next().value!);
      ledgers.set(key, {
        fingerprint: changed ? after!.fingerprint : '',
        edits: changed ? (prior?.edits ?? 0) + 1 : 0,
        fields: changed ? fields : new Map(),
        expires: performance.now() + lifetime,
      });
    },
  };
}
