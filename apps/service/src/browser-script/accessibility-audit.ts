import type { Json } from '@kite-ai/agent/extensions';
import { denied } from './inputs';

const rules = [
  'unnamed_controls',
  'unnamed_headings',
  'multiple_main_landmarks',
  'no_main_landmark',
  'no_headings',
  'heading_order',
  'unnamed_images',
  'duplicate_landmark_names',
  'no_page_title',
] as const;
type Rule = (typeof rules)[number];
const groups: Record<string, readonly Rule[]> = {
  names: ['unnamed_controls', 'unnamed_headings', 'unnamed_images'],
  headings: ['unnamed_headings', 'no_headings', 'heading_order'],
  landmarks: ['multiple_main_landmarks', 'no_main_landmark', 'duplicate_landmark_names'],
  document: ['no_page_title', 'no_main_landmark', 'no_headings'],
};
type Scope = { role: string; name?: string };
type Options = { scope?: Scope; rules: readonly Rule[] };
const landmarks = new Set([
  'main',
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'region',
  'search',
  'form',
]);
export function auditOptions(input: Json | undefined): Options {
  if (input === undefined) return { rules };
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => k !== 'scope' && k !== 'rules' && k !== 'tags')
  )
    denied('browser_control_arguments_invalid');
  const { scope, rules: selected, tags } = input;
  if (
    tags !== undefined &&
    (selected !== undefined ||
      !Array.isArray(tags) ||
      !tags.length ||
      tags.length > 4 ||
      new Set(tags).size !== tags.length ||
      Array.from(tags).some((tag) => typeof tag !== 'string' || !Object.hasOwn(groups, tag)))
  )
    denied('browser_control_arguments_invalid');
  if (
    selected !== undefined &&
    (!Array.isArray(selected) ||
      !selected.length ||
      selected.length > rules.length ||
      new Set(selected).size !== selected.length ||
      Array.from(selected).some((v) => !rules.some((rule) => rule === v)))
  )
    denied('browser_control_arguments_invalid');
  const enabled =
    tags !== undefined
      ? rules.filter((rule) => tags.some((tag) => groups[String(tag)]!.includes(rule)))
      : selected === undefined
        ? rules
        : rules.filter((rule) => selected.includes(rule));
  if (scope === undefined) return { rules: enabled };
  if (
    !scope ||
    typeof scope !== 'object' ||
    Array.isArray(scope) ||
    Object.keys(scope).some((k) => k !== 'role' && k !== 'name') ||
    typeof scope.role !== 'string' ||
    !scope.role.trim() ||
    scope.role.length > 128 ||
    (scope.name !== undefined &&
      (typeof scope.name !== 'string' || !scope.name.trim() || scope.name.length > 1000))
  )
    denied('browser_control_arguments_invalid');
  return {
    rules: enabled,
    scope: { role: scope.role, ...(typeof scope.name === 'string' ? { name: scope.name } : {}) },
  };
}

type Node = {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  childIds?: string[];
  properties?: { name: string; value?: { value?: unknown } }[];
};

// Levels aren't in the public snapshot. Follow the same child order, ignoring
// editor descendants, and discard the entire level mapping on a partial tree.
export function headingLevels(raw: unknown) {
  const nodes = (raw as { nodes: Node[] }).nodes;
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const pending = [nodes.find((node) => node.role?.value === 'RootWebArea') ?? nodes[0]!];
  const seen = new Set<string>();
  const levels: (number | undefined)[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node.nodeId)) return [];
    seen.add(node.nodeId);
    const role = String(node.role?.value ?? '').toLowerCase();
    if (!node.ignored && role === 'heading') {
      const level = node.properties?.find((p) => p.name === 'level')?.value?.value;
      levels.push(
        typeof level === 'number' && Number.isSafeInteger(level) && level >= 1 && level <= 1000
          ? level
          : undefined,
      );
    }
    if (
      ['textbox', 'searchbox', 'spinbutton', 'textfieldwithcombobox'].includes(role) ||
      node.properties?.some((p) => p.name === 'editable' && p.value?.value)
    )
      continue;
    for (let i = (node.childIds?.length ?? 0) - 1; i >= 0; i--) {
      const child = byId.get(node.childIds![i]!);
      if (!child) return [];
      pending.push(child);
    }
  }
  return levels;
}

type View = {
  snapshot: string;
  refs: Record<string, { role: string; name: string }>;
  truncated?: boolean;
  title?: string;
};
type Row = {
  line: number;
  depth: number;
  role: string;
  name: string;
  control: boolean;
  level?: number;
};
function rowsFor(view: View, levels: (number | undefined)[]) {
  const rows: Row[] = [];
  let heading = 0;
  const bounded =
    view.snapshot.length <= 65536
      ? view.snapshot
      : view.snapshot.slice(0, Math.max(0, view.snapshot.lastIndexOf('\n', 65536)));
  for (const [index, line] of bounded.split('\n').entries()) {
    const match = /^( *)- ([^\s]+)(?: ("(?:[^"\\]|\\.)*"))?/.exec(line);
    if (!match) continue;
    const role = match[2]!;
    const ref = / \[ref=(e[1-9]\d*)\]$/.exec(line)?.[1];
    rows.push({
      line: index + 1,
      depth: match[1]!.length,
      role,
      name: match[3] ? JSON.parse(match[3]) : '',
      control: !!ref && view.refs[ref]?.role === role && role !== 'image' && role !== 'img',
      level: role === 'heading' ? levels[heading++] : undefined,
    });
  }
  if (heading !== levels.length) for (const row of rows) row.level = undefined;
  return rows;
}

function subtree(rows: Row[], scope: Scope) {
  const matches = rows.filter(
    (row) => row.role === scope.role && (scope.name === undefined || row.name === scope.name),
  );
  if (!matches.length) denied('browser_locator_not_found');
  if (matches.length !== 1) denied('browser_locator_ambiguous');
  const start = rows.indexOf(matches[0]!);
  const depth = rows[start]!.depth;
  if (depth >= 96) denied('browser_locator_incomplete');
  let end = start + 1;
  while (end < rows.length && rows[end]!.depth > depth) end++;
  return rows.slice(start, end);
}

export function auditView(view: View, options: Options, levels: (number | undefined)[] = []): Json {
  const refs = Object.values(view.refs);
  const incomplete = view.truncated === true || refs.length > 200 || view.snapshot.length > 65536;
  if (incomplete && options.scope) denied('browser_locator_incomplete');
  const all = rowsFor(view, levels);
  const rows = options.scope ? subtree(all, options.scope) : all;
  const controls = options.scope
    ? rows.filter((row) => row.control)
    : refs.slice(0, 200).filter((node) => node.role !== 'image' && node.role !== 'img');
  const headings = rows.filter((row) => row.role === 'heading');
  const mains = rows.filter((row) => row.role === 'main');
  const images = rows.filter((row) => row.role === 'image' || row.role === 'img');
  const regions = rows.filter((row) => landmarks.has(row.role));
  const missingNames = rows.filter((row) => row.control && !row.name);
  const skipped = new Set<Rule>();
  if (options.scope) {
    skipped.add('no_page_title');
    skipped.add('no_main_landmark');
    skipped.add('multiple_main_landmarks');
  }
  if (incomplete) {
    skipped.add('no_headings');
    skipped.add('no_main_landmark');
    skipped.add('heading_order');
  }
  if (view.title === undefined) skipped.add('no_page_title');
  if (headings.some((h) => h.level === undefined)) skipped.add('heading_order');
  const findings: Json[] = [];
  const additional: Json[] = [];
  const issues: Rule[] = [];
  let findingsTruncated = false;
  for (const rule of options.rules) {
    if (skipped.has(rule)) continue;
    const report = (row?: Row, previous?: Row) => {
      const first = issues.at(-1) !== rule;
      if (first) issues.push(rule);
      if (!first && additional.length >= 64) {
        findingsTruncated = true;
        return;
      }
      // One-based rows refer to this exact unscoped AX observation. No
      // names, raw identifiers, field values or URLs are returned.
      (first ? findings : additional).push({
        rule,
        line: row?.line ?? rows[0]?.line ?? 1,
        ...(row ? { role: row.role, ...(row.level ? { level: row.level } : {}) } : {}),
        ...(previous
          ? {
              previousLine: previous.line,
              ...(previous.level ? { previousLevel: previous.level } : {}),
            }
          : {}),
      });
    };
    switch (rule) {
      case 'unnamed_controls':
        for (const row of missingNames) report(row);
        break;
      case 'unnamed_headings':
        for (const row of headings) if (!row.name) report(row);
        break;
      case 'unnamed_images':
        for (const row of images) if (!row.name) report(row);
        break;
      case 'multiple_main_landmarks':
        for (const row of mains.slice(1)) report(row, mains[0]);
        break;
      case 'no_main_landmark':
        if (!mains.length) report();
        break;
      case 'no_headings':
        if (!headings.length) report();
        break;
      case 'no_page_title':
        if (!view.title?.trim()) report();
        break;
      case 'heading_order':
        for (let i = 1; i < headings.length; i++)
          if (headings[i]!.level! > headings[i - 1]!.level! + 1)
            report(headings[i], headings[i - 1]);
        break;
      case 'duplicate_landmark_names': {
        const seen = new Map<string, Row>();
        for (const row of regions) {
          if (!row.name) continue;
          const key = JSON.stringify([row.role, row.name]);
          const earlier = seen.get(key);
          if (earlier) report(row, earlier);
          else seen.set(key, row);
        }
        break;
      }
    }
  }
  return {
    scope: options.scope ? 'ax_subtree' : 'ax_snapshot',
    ...(options.scope ? { scopeLine: rows[0]!.line } : {}),
    controls: controls.length,
    unnamedControls: controls.filter((node) => !node.name.trim()).length,
    headings: headings.length,
    unnamedHeadings: headings.filter((row) => !row.name).length,
    mainLandmarks: mains.length,
    landmarks: regions.length,
    images: images.length,
    unnamedImages: images.filter((row) => !row.name).length,
    incomplete,
    issues,
    rules: options.rules.filter((rule) => !skipped.has(rule)),
    skippedRules: options.rules.filter((rule) => skipped.has(rule)),
    findings: [...findings, ...additional].slice(0, 64),
    findingsTruncated: findingsTruncated || findings.length + additional.length > 64,
  };
}
