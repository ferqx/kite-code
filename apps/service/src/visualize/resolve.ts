import type { Json, JsonSchema } from '@kite-ai/agent/extensions';
import {
  applyVisualChanges,
  isVisualTemplate,
  type VisualChange,
  type VisualPoint,
  type VisualRevision,
  type VisualTemplate,
  validVisualData,
  visualDefaults,
  visualFields,
  visualNames,
  visualObject,
  visualText,
} from '@kite-ai/client/visualize';

type Source = {
  purpose: 'base' | 'reference';
  template: VisualTemplate;
  name: string;
  version: number;
  match: VisualChange[];
};
export type VisualInput = {
  intent: 'create' | 'revise' | 'compare';
  template: VisualTemplate;
  title: string;
  sources: Source[];
  changes: VisualChange[];
  data: VisualPoint[];
};
const object = (properties: Record<string, Json>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const attrs = {
  type: 'array',
  maxItems: 10,
  items: object({
    field: { type: 'string', enum: Object.keys(visualFields) },
    value: { type: 'string', maxLength: 60 },
  }),
};
const templateSchema = { type: 'string', enum: Object.keys(visualNames) };
export const inputSchema: JsonSchema = object({
  intent: { type: 'string', enum: ['create', 'revise', 'compare'] },
  template: templateSchema,
  title: { type: 'string', maxLength: 24 },
  sources: {
    type: 'array',
    maxItems: 2,
    items: object({
      purpose: { type: 'string', enum: ['base', 'reference'] },
      template: templateSchema,
      name: { type: 'string', maxLength: 24 },
      version: { type: 'integer', minimum: -1, maximum: 1000000 },
      match: attrs,
    }),
  },
  changes: attrs,
  data: {
    type: 'array',
    maxItems: 48,
    items: object({ label: { type: 'string', maxLength: 32 }, value: { type: 'number' } }),
  },
});
function fields(template: VisualTemplate) {
  return Object.entries(visualDefaults[template])
    .map(([key, example]) => {
      const rule = visualFields[key]!;
      return (
        key +
        '=' +
        (typeof rule !== 'string'
          ? rule.join(typeof example === 'number' ? '..' : '|')
          : rule === 'boolean'
            ? 'true|false'
            : '纯文本') +
        '(默认' +
        example +
        ')'
      );
    })
    .join('，');
}
export const description = [
  '在当前会话内制作、迭代交互设计稿或图表，或读取已保存的版本差异。仅在用户希望看到这类可视化内容时使用。不要提供代码、路径或 HTML。',
  'create 创建独立对象，title 填唯一名称。revise 基于同一对象的任意旧稿生成下一稿，title 留空。compare 只读，指定 base 和 reference，changes 和 data 为空数组，按返回的 differences 回答。无法确定目标时先澄清。每轮至多发布一稿。',
  'revise 和 compare 必须在 sources 中指定 base，修改时继承基稿所有未变参数。reference 只借鉴样式，changes 中要复制的同名字段值填 @reference。name 通常为空，同类有多项时填准确名称。version 正数指定稿号，-1 表示该对象最新稿，0 按 match 中的旧稿特征寻找。不要猜测参数。历史在压缩后仍可用。',
  'changes 和 match 各项的 value 均用字符串。输入框 composer 双行 tall、单行 compact，side 为模型位置。' +
    fields('composer') +
    '。',
  '会话侧边栏 sidebar。' +
    fields('sidebar') +
    '。图表 chart。' +
    fields('chart') +
    '。data 仅图表新建或替换数据时按顺序传入已有数据点，其他情况填 []，不要虚构数据。',
].join('\n');

function requireValid(condition: unknown, reason = 'invalid_request'): asserts condition {
  if (!condition) throw Error(reason);
}
function checkChanges(raw: unknown): asserts raw is VisualChange[] {
  requireValid(
    Array.isArray(raw) &&
      raw.length <= 10 &&
      raw.every(
        (v: unknown) =>
          visualObject(v) &&
          Object.keys(v).length === 2 &&
          typeof v.field === 'string' &&
          Object.hasOwn(visualFields, v.field) &&
          typeof v.value === 'string' &&
          v.value.length <= 60,
      ),
  );
}
export function parseInput(raw: unknown): VisualInput {
  requireValid(visualObject(raw) && Object.keys(raw).length === 6);
  const { intent, template, title, sources, changes, data } = raw;
  requireValid(intent === 'create' || intent === 'revise' || intent === 'compare');
  requireValid(isVisualTemplate(template) && (title === '' || visualText(title, 24)));
  requireValid(Array.isArray(sources) && sources.length <= 2);
  requireValid(validVisualData(data), 'invalid_data');
  requireValid(!data.length || (template === 'chart' && intent !== 'compare'));
  checkChanges(changes);
  const parsed = sources.map((s: unknown): Source => {
    requireValid(visualObject(s) && Object.keys(s).length === 5);
    const { purpose, template, name, version, match } = s;
    requireValid(
      (purpose === 'base' || purpose === 'reference') &&
        isVisualTemplate(template) &&
        (name === '' || visualText(name, 24)),
    );
    requireValid(
      typeof version === 'number' &&
        Number.isInteger(version) &&
        version >= -1 &&
        version <= 1000000,
    );
    checkChanges(match);
    requireValid(version !== 0 || match.length > 0);
    applyVisualChanges(template, visualDefaults[template], match);
    return { purpose, template, name, version, match };
  });
  requireValid(new Set(parsed.map((s) => s.purpose)).size === parsed.length);
  return { intent, template, title, sources: parsed, changes, data };
}
const brief = (row?: VisualRevision) =>
  row ? { template: row.template, title: row.title, version: row.version } : null;
export function sameTarget(original: VisualInput, retry: VisualInput) {
  return (
    original.intent === retry.intent &&
    original.template === retry.template &&
    (original.intent !== 'create' || original.title === retry.title) &&
    original.sources.length === retry.sources.length &&
    original.sources.every((s) =>
      retry.sources.some(
        (other) =>
          other.purpose === s.purpose &&
          other.template === s.template &&
          other.name === s.name &&
          other.version === s.version &&
          other.match.every((m) => s.match.some((v) => v.field === m.field && v.value === m.value)),
      ),
    )
  );
}
function lookup(rows: VisualRevision[], source: Source) {
  const { template, name, version, match } = source;
  const target = rows.filter(
    (item) => item.template === template && (!name || item.title === name),
  );
  const exact = applyVisualChanges(template, visualDefaults[template], match);
  if (version === -1) {
    const latest = new Map<string, VisualRevision>();
    for (const item of target)
      if ((latest.get(item.objectId)?.version ?? 0) < item.version) latest.set(item.objectId, item);
    return [...latest.values()].filter((v) =>
      match.every(({ field }) => v.params[field] === exact[field]),
    );
  }
  return target.filter(
    (v) =>
      (version === 0 || v.version === version) &&
      match.every(({ field }) => v.params[field] === exact[field]),
  );
}
type Decision =
  | { kind: 'published'; row: VisualRevision; response: Json }
  | { kind: 'no_match' | 'multiple_matches' | 'compare'; response: Json };
export function resolveVisual(
  input: VisualInput,
  rows: VisualRevision[],
  runId: string,
  id: string,
): Decision {
  const { intent, template, title, sources, changes, data } = input;
  const direct = sources.find((s) => s.purpose === 'base');
  const style = sources.find((s) => s.purpose === 'reference');
  requireValid(
    intent === 'create' ? !direct && !!title : direct?.template === template,
    'base_required',
  );
  if (intent === 'compare') requireValid(style && changes.length === 0, 'comparison_only');
  const selected: Partial<Record<Source['purpose'], VisualRevision>> = {};
  for (const source of sources) {
    const candidates = lookup(rows, source);
    if (candidates.length !== 1) {
      const reason = candidates.length ? 'multiple_matches' : 'no_match';
      return {
        kind: reason,
        response: {
          saved: false,
          reason,
          purpose: source.purpose,
          total: candidates.length,
          candidates: candidates.slice(0, 5).map(brief),
          instruction: candidates.length
            ? '有多份匹配，请与用户确认。'
            : '未找到匹配。只可移除多余筛选并保留指定稿号重试，否则请与用户确认。',
        },
      };
    }
    selected[source.purpose] = candidates[0];
  }
  const { base, reference } = selected;
  const prior = base?.params ?? visualDefaults[template];
  const relation = { base: brief(base), reference: brief(reference) };
  if (intent === 'compare') {
    requireValid(base && reference);
    const differences: Json[] = Object.keys(prior)
      .filter(
        (field) =>
          Object.hasOwn(reference.params, field) && prior[field] !== reference.params[field],
      )
      .map((field) => ({ field, base: prior[field]!, reference: reference.params[field]! }));
    if (
      template === 'chart' &&
      reference.template === 'chart' &&
      JSON.stringify(base.data) !== JSON.stringify(reference.data)
    )
      differences.push({ field: 'data', base: base.data, reference: reference.data });
    return { kind: 'compare', response: { saved: false, ...relation, differences } };
  }
  if (intent === 'create')
    requireValid(
      !rows.some((v) => v.template === template && v.title === title),
      'duplicate_title',
    );
  else requireValid(base, 'base_required');
  if (reference)
    requireValid(
      changes.some((v) => v.value === '@reference'),
      'invalid_reference',
    );
  const values = changes.map((change) => {
    if (change.value !== '@reference') return change;
    requireValid(reference && Object.hasOwn(reference.params, change.field), 'invalid_reference');
    return { field: change.field, value: String(reference.params[change.field]) };
  });
  const params = applyVisualChanges(template, prior, values);
  const points = data.length ? data : (base?.data ?? []);
  requireValid(template !== 'chart' || points.length, 'missing_data');
  const version = base
    ? rows.reduce((n, v) => (v.objectId === base.objectId ? Math.max(n, v.version) : n), 0) + 1
    : 1;
  const row: VisualRevision = {
    id,
    runId,
    objectId: base?.objectId ?? id,
    parentId: base?.id ?? null,
    referenceId: reference?.id ?? null,
    template,
    title: base?.title ?? title,
    version,
    params,
    data: points,
  };
  return {
    kind: 'published',
    row,
    response: {
      saved: true,
      ...brief(row),
      ...relation,
      params,
      ...(points.length ? { points: points.length } : {}),
    },
  };
}
