/** Closed, serializable visual state shared by the owner and the desktop. No markup or program. */
export const visualOwner = 'builtin.visualize';
export const visualTool = 'visualize';
export const visualHistory = 'visualize.history';
export const visualType = 'builtin.visualize.revision';
export const visualNames = { composer: '输入框', sidebar: '侧边栏', chart: '图表' } as const;
export type VisualTemplate = keyof typeof visualNames;
export type VisualParams = Record<string, string | number | boolean>;
export type VisualChange = { field: string; value: string };
export type VisualPoint = { label: string; value: number };
export type VisualRevision = {
  id: string;
  runId: string;
  objectId: string;
  parentId: string | null;
  referenceId: string | null;
  template: VisualTemplate;
  title: string;
  version: number;
  params: VisualParams;
  data: VisualPoint[];
};
export const visualDefaults: Record<VisualTemplate, VisualParams> = {
  composer: {
    layout: 'compact',
    side: 'right',
    radius: 22,
    space: 8,
    sendSize: 34,
    accent: 'ink',
    showModel: true,
    enterSend: true,
    placeholder: '给 Kite 发消息…',
  },
  sidebar: {
    width: 264,
    groupBy: 'date',
    density: 'regular',
    search: true,
    pin: true,
    times: true,
    radius: 8,
    accent: 'ink',
  },
  chart: { view: 'bar', mark: false, accent: 'jade', unit: '' },
};

export const visualFields: Record<
  string,
  'boolean' | 'text' | readonly [number, number] | readonly string[]
> = {
  width: [208, 336],
  groupBy: ['date', 'project', 'none'],
  density: ['regular', 'compact'],
  search: 'boolean',
  pin: 'boolean',
  times: 'boolean',
  layout: ['compact', 'tall'],
  side: ['left', 'right'],
  radius: [8, 32],
  space: [4, 16],
  sendSize: [26, 42],
  accent: ['ink', 'jade', 'blue', 'rose'],
  showModel: 'boolean',
  enterSend: 'boolean',
  placeholder: 'text',
  view: ['bar', 'line'],
  mark: 'boolean',
  unit: 'text',
};

export function visualObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function visualText(value: unknown, length: number): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.trim() === value &&
    value.length <= length &&
    !/[<>\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
  );
}

export function isVisualTemplate(value: unknown): value is VisualTemplate {
  return typeof value === 'string' && Object.hasOwn(visualNames, value);
}

function valueAllowed(field: string, value: unknown) {
  const rule = visualFields[field];
  if (rule === 'boolean') return typeof value === 'boolean';
  if (rule === 'text')
    return field === 'unit' ? value === '' || visualText(value, 12) : visualText(value, 42);
  if (typeof rule?.[0] === 'number')
    return (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= rule[0] &&
      value <= Number(rule[1])
    );
  return typeof value === 'string' && rule?.some((item) => item === value);
}

export function validVisualParams(
  template: VisualTemplate,
  params: unknown,
): params is VisualParams {
  const fields = Object.keys(visualDefaults[template]);
  return (
    visualObject(params) &&
    Object.keys(params).length === fields.length &&
    fields.every((key) => Object.hasOwn(params, key) && valueAllowed(key, params[key]))
  );
}

export function applyVisualChanges(
  template: VisualTemplate,
  base: VisualParams,
  changes: VisualChange[],
) {
  if (!validVisualParams(template, base)) throw Error('invalid_base');
  const next = { ...base };
  const seen = new Set<string>();
  for (const { field, value } of changes) {
    if (!Object.hasOwn(next, field) || seen.has(field) || typeof value !== 'string')
      throw Error('invalid_field');
    seen.add(field);
    const parsed =
      typeof next[field] === 'boolean'
        ? value === 'true'
          ? true
          : value === 'false'
            ? false
            : null
        : typeof next[field] === 'number'
          ? /^\d+$/.test(value)
            ? Number(value)
            : null
          : value;
    if (parsed === null || !valueAllowed(field, parsed)) throw Error('invalid_value');
    next[field] = parsed;
  }
  return next;
}

export function validVisualData(data: unknown): data is VisualPoint[] {
  return (
    Array.isArray(data) &&
    data.length <= 48 &&
    data.every(
      (point) =>
        visualObject(point) &&
        Object.keys(point).length === 2 &&
        typeof point.label === 'string' &&
        visualText(point.label.replace(/[<>]/g, '='), 32) &&
        !/<[a-z!/?][^>]*>/i.test(point.label) &&
        typeof point.value === 'number' &&
        Number.isFinite(point.value) &&
        Math.abs(point.value) <= 1e15,
    )
  );
}

export function isVisualRevision(row: unknown): row is VisualRevision {
  if (!visualObject(row) || Object.keys(row).length !== 10 || !isVisualTemplate(row.template))
    return false;
  const id = (s: unknown) => visualText(s, 256);
  return (
    id(row.id) &&
    id(row.runId) &&
    id(row.objectId) &&
    (row.parentId === null || id(row.parentId)) &&
    (row.referenceId === null || id(row.referenceId)) &&
    typeof row.version === 'number' &&
    Number.isSafeInteger(row.version) &&
    row.version > 0 &&
    (row.version === 1
      ? row.objectId === row.id && row.parentId === null
      : row.objectId !== row.id && row.parentId !== null) &&
    visualText(row.title, 24) &&
    validVisualParams(row.template, row.params) &&
    validVisualData(row.data) &&
    (row.template === 'chart' ? row.data.length > 0 : !row.data.length)
  );
}
