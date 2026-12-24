import { type InlineContext, type InlineDocument, inlineDocument } from '@kite-ai/trajectory';

export type ReferenceMode = 'direct' | 'style' | 'content' | 'summary' | 'previous' | 'next';

// Only the reference category crosses into the isolated document, never the draft.
export function referenceMode(instruction: string): ReferenceMode {
  if (/前面|前文|上[一几]?页|previous|preceding|earlier/i.test(instruction)) return 'previous';
  if (/后面|后文|下[一几]?页|following|next page|next slide/i.test(instruction)) return 'next';
  if (
    /风格|美化|配色|样式|统一|排版|布局|设计|style|design|layout|palette|theme/i.test(instruction)
  )
    return 'style';
  if (
    /总结|摘要|概括|全文|全篇|全局|整[个份篇]|其他页|上下文|summar|whole|across/i.test(instruction)
  )
    return 'summary';
  if (
    /^(?:请|把|将|设为|改成|改为|设置|文字|文本|标题|颜色|字体|字号|背景|填充|为|成|至|加粗|斜体|下划线|居中|[左右上下]对齐|[红蓝绿黄黑白灰紫橙粉]色?|号|磅|点|bold|italic|center|align|left|right|red|blue|green|pt|#[a-f\d]{6}|[\d.，,、。\s])+$/iu.test(
      instruction,
    )
  )
    return 'direct';
  return 'content';
}

export type Reference = NonNullable<InlineDocument['nearby']>[number];
export type Section = NonNullable<InlineDocument['outline']>[number];

// Put the ends and midpoint first so even a truncated overview spans the document.
export function referenceSections(sections: Section[], current: number, mode: ReferenceMode) {
  if (mode === 'summary' && sections.length > 4) {
    const result = [sections[0]!, sections.at(-1)!];
    const ranges: [number, number][] = [[0, sections.length - 1]];
    for (let i = 0; i < ranges.length && result.length < 24; i++) {
      const [start, end] = ranges[i]!;
      if (end - start < 2) continue;
      const mid = Math.floor((start + end) / 2);
      result.push(sections[mid]!);
      ranges.push([start, mid], [mid, end]);
    }
    return result;
  }
  const distance = (s: Section) => Math.abs(s.page - current);
  return sections.sort((a, b) => distance(a) - distance(b)).slice(0, mode === 'content' ? 8 : 24);
}

export function excerpt(value: string, limit: number) {
  const clean = value
    .slice(0, limit)
    .replace(/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /(?:https?:\/\/|file:|[a-z]:[\\/]|\\\\|(?:^|\s)\/(?:[^/\s]+\/)+)/i.test(clean)
    ? ''
    : clean;
}

// Preserve the full selection even when the old request is already near its limit.
export function withDocument(context: InlineContext, profile: InlineDocument, mode: ReferenceMode) {
  const budget = Math.min(
    32000 - JSON.stringify(context).length - ',"document":'.length,
    mode === 'direct'
      ? 520
      : mode === 'summary' || mode === 'previous' || mode === 'next'
        ? 4000
        : 2200,
  );
  const { targets, nearby, outline, ...core } = profile;
  let remaining = budget - JSON.stringify(core).length;
  if (remaining < 0) return context;
  const fit = <T>(key: string, entries: T[] | undefined, limit: number) => {
    if (!entries?.length) return;
    const result: T[] = [];
    let used = key.length + 5;
    for (const entry of entries) {
      const cost = JSON.stringify(entry).length + (result.length ? 1 : 0);
      if (used + cost > Math.min(limit, remaining)) break;
      used += cost;
      result.push(entry);
    }
    if (!result.length) return;
    remaining -= used;
    return result;
  };
  const positions = fit('targets', targets, remaining);
  const sections = fit('outline', outline, remaining * (nearby?.length ? 0.68 : 1));
  sections?.sort((a, b) => a.page - b.page);
  const neighbors = fit('nearby', nearby, remaining);
  const parsed = inlineDocument.safeParse({
    ...core,
    targets: positions,
    outline: sections,
    nearby: neighbors,
  });
  return parsed.success ? { ...context, document: parsed.data } : context;
}
