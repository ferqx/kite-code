import type { Json } from '../../extensions';
import type { BrowserPageState } from './page-operations';

type Step = {
  action: string;
  target: { role: string; name: string } | { kind: 'label'; value: string };
  field?: string;
};
type Flow = { page: string; url: string; navigation: number; steps: Step[]; writes: boolean };
type Args = Record<string, Json>;
type Send = (method: string, args: Json) => Promise<Json>;
const sessions = new WeakMap<BrowserPageState, Map<string, Flow>>();
const reads = new Set(['count', 'getText', 'isEnabled', 'isChecked', 'isVisible']);
const writes = new Set(['click', 'fill', 'check', 'uncheck']);
function validate(ok: unknown, code = 'browser_flow_arguments_invalid'): asserts ok {
  if (!ok) throw Error(code);
}
function record(value: Json | undefined): Args {
  validate(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}
function nameOf(value: Json | undefined) {
  validate(
    typeof value === 'string' &&
      /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(value) &&
      !['constructor', 'prototype', 'toString', 'valueOf'].includes(value),
  );
  return value;
}
function label(value: Json | undefined) {
  validate(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= 160 &&
      !/\p{C}|password|secret|token|captcha|verification|(?:api|private).?key|密码|验证|密钥/iu.test(
        value,
      ),
  );
  return value;
}
function parseSteps(value: Json | undefined): Step[] {
  validate(Array.isArray(value) && value.length > 0 && value.length <= 12);
  return value.map((input) => {
    const step = record(input);
    const { action } = step;
    validate(typeof action === 'string' && (reads.has(action) || writes.has(action)));
    const field = action === 'fill' ? nameOf(step.field) : undefined;
    const byLabel = step.label !== undefined;
    validate(
      Object.keys(step).sort().join(',') ===
        (byLabel
          ? field
            ? 'action,field,label'
            : 'action,label'
          : field
            ? 'action,field,name,role'
            : 'action,name,role'),
    );
    const target: Step['target'] = byLabel
      ? { kind: 'label', value: label(step.label) }
      : { role: nameOf(step.role), name: label(step.name) };
    return { action, target, ...(field ? { field } : {}) };
  });
}
// Named recipes stay in one live control environment. No stored field values,
// raw refs, arbitrary commands, navigation, hidden code or recursive flows.
export async function runPageFlow(
  state: BrowserPageState,
  method: string,
  args: Args,
  call: Send,
  dispatch: (method: string, args: Json, verify: () => Promise<void>) => Promise<Json>,
): Promise<Json> {
  const page = state.active;
  validate(page && !state.dialogPending && !state.verification, 'browser_flow_unavailable');
  const flows = sessions.get(state) ?? new Map<string, Flow>();
  const identity = async () => {
    validate(
      state.active === page && !state.dialogPending && !state.verification,
      'browser_flow_unavailable',
    );
    const { url, navigation } = record(await call('observationPage', { page, args: [] }));
    validate(
      typeof url === 'string' &&
        typeof navigation === 'number' &&
        Number.isSafeInteger(navigation) &&
        navigation >= 0,
      'browser_flow_unavailable',
    );
    return { url, navigation };
  };
  const { url, navigation } = await identity();
  const current = (f: Flow) => f.page === page && f.url === url && f.navigation === navigation;
  if (method === 'flowList')
    return [...flows]
      .filter(([, f]) => current(f))
      .map(([name, f]) => ({ name, steps: f.steps.length, writes: f.writes }));
  const name = nameOf(args.name);
  if (method === 'flowSave') {
    validate(!flows.has(name) && flows.size < 16, 'browser_flow_name_unavailable');
    const steps = parseSteps(args.steps);
    const write = steps.some((step) => writes.has(step.action));
    flows.set(name, { page, url, navigation, steps, writes: write });
    sessions.set(state, flows);
    return { name, steps: steps.length, writes: write };
  }
  const flow = flows.get(name);
  validate(flow && current(flow), 'browser_flow_unavailable');
  if (method === 'flowSteps')
    return flow.steps.map(({ action, target, field }) => ({
      action,
      ...('kind' in target ? { label: target.value } : { ...target }),
      ...(field ? { field } : {}),
    }));
  validate(
    method === 'flowRun' && (args.allowWrite === undefined || typeof args.allowWrite === 'boolean'),
  );
  validate(!flow.writes || args.allowWrite === true, 'browser_flow_write_required');
  const data = args.fields === undefined ? {} : record(args.fields);
  const fields = new Set(flow.steps.flatMap((s) => (s.field ? [s.field] : [])));
  validate(Object.keys(data).length === fields.size);
  for (const field of fields) {
    const v = data[field];
    validate(
      Object.hasOwn(data, field) && typeof v === 'string' && v.length <= 16384 && !v.includes('\0'),
    );
  }
  const results: Json[] = [];
  const verify = async () => {
    const before = await identity();
    validate(before.url === url && before.navigation === navigation, 'browser_flow_unavailable');
  };
  for (const step of flow.steps) {
    await verify();
    const value = await dispatch(
      step.action,
      {
        id: args.id!,
        target: step.target,
        ...(step.field ? { value: data[step.field]! } : {}),
      },
      verify,
    );
    if (reads.has(step.action)) await verify();
    results.push({ action: step.action, value: value ?? null });
    if (state.dialogPending || state.verification || state.stoppedReason)
      return {
        completed: false,
        results,
        ...(state.dialogPending ? { dialogOpened: true } : {}),
        ...(state.stoppedReason ? { reason: state.stoppedReason } : {}),
      };
  }
  return { completed: true, results };
}
