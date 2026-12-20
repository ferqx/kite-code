import type { ConfigurationEdit } from './files';
import { ConfigurationError, type JsonObject } from './types';

export type ResourceSelector =
  | { mode: 'all'; exclude?: string[] }
  | { mode: 'selected'; include: string[] }
  | { mode: 'none' };

export type ResourceRules = Partial<Record<'tools' | 'skills' | 'mcp', ResourceSelector>>;

export function isResourceSelector(value: unknown): value is ResourceSelector {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const { mode, include, exclude } = value as JsonObject;
    const items = mode === 'selected' ? include : (exclude ?? []);
    if (
      (mode === 'all' || mode === 'selected' || mode === 'none') &&
      Object.keys(value).every(
        (k) =>
          k === 'mode' ||
          (mode === 'selected' && k === 'include') ||
          (mode === 'all' && k === 'exclude'),
      ) &&
      exclude !== null &&
      Array.isArray(items) &&
      new Set(items).size === items.length &&
      items.every((id) => typeof id === 'string' && /^[^\s*]+$/.test(id))
    )
      return true;
  }
  return false;
}

export function readSelector(value: unknown): ResourceSelector | undefined {
  if (value === undefined || isResourceSelector(value)) return value;
  throw new ConfigurationError('invalid_resource_selection');
}

export function toggleResource(
  selector: ResourceSelector | undefined,
  name: string,
  enabled: boolean,
  qualified = name,
): ResourceSelector {
  if (!selector || selector.mode === 'all') {
    const exclude = (selector?.exclude ?? []).filter((v) => v !== name && v !== qualified);
    return { mode: 'all', exclude: enabled ? exclude : [...exclude, qualified] };
  }
  const include = (selector.mode === 'selected' ? selector.include : []).filter(
    (v) => v !== name && v !== qualified,
  );
  return { mode: 'selected', include: enabled ? [...include, qualified] : include };
}

export function resourceSelectionEdit(
  field: keyof ResourceRules,
  selector: ResourceSelector | undefined,
  name: string,
  enabled: boolean,
  qualified = name,
): ConfigurationEdit {
  return {
    kind: 'set',
    path: ['agent', field],
    value: toggleResource(selector, name, enabled, qualified),
  };
}

// A missing rule is neutral. Additional scopes can only narrow an existing selection.
export function resourceFilter(...rules: (ResourceSelector | undefined)[]) {
  const filters: ((id: string) => boolean)[] = [];
  for (const rule of rules) {
    if (!rule) continue;
    if (rule.mode === 'none') return (_id: string) => false;
    if (rule.mode === 'selected') {
      const include = new Set(rule.include);
      filters.push((id) => include.has(id));
    } else if (rule.exclude?.length) {
      const exclude = new Set(rule.exclude);
      filters.push((id) => !exclude.has(id));
    }
  }
  return (id: string) => filters.every((allows) => allows(id));
}

export interface ResourceSource {
  name: string;
  source: { kind: string };
  pluginId?: string;
}
export function sourceReference(item: ResourceSource) {
  return item.pluginId
    ? 'plugin:' + item.pluginId + ':' + item.name
    : (item.source.kind === 'user' ? 'global:' : 'workspace:') + item.name;
}

export function selectedSources<T extends ResourceSource>(
  items: readonly T[],
  user?: ResourceSelector,
  ...restrictions: (ResourceSelector | undefined)[]
) {
  const visible = new Map<string, T | null>();
  for (const entry of items) {
    const prior = visible.get(entry.name);
    if (
      !visible.has(entry.name) ||
      (!entry.pluginId && (entry.source.kind === 'workspace' || !prior || prior.pluginId))
    )
      visible.set(entry.name, entry);
    else if (entry.pluginId && prior?.pluginId) visible.set(entry.name, null);
  }
  const allows = (entry: T, rule: ResourceSelector | undefined, narrowing: boolean) => {
    const ref = sourceReference(entry);
    if (rule?.mode === 'none') return false;
    const direct = visible.get(entry.name) === entry;
    if (rule?.mode === 'selected')
      return rule.include.includes(ref) || (direct && rule.include.includes(entry.name));
    return (
      (narrowing || direct || !!entry.pluginId) &&
      !rule?.exclude?.some((name) => name === entry.name || name === ref)
    );
  };
  return new Set(
    items.filter(
      (entry) =>
        allows(entry, user, false) && restrictions.every((rule) => allows(entry, rule, true)),
    ),
  );
}
