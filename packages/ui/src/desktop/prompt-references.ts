export type PromptReference = {
  kind: 'file' | 'skill' | 'plugin';
  id: string;
  name: string;
  detail?: string;
  source?: 'builtin' | 'workspace' | 'user';
  uri?: string;
};
export type PromptReferenceSearchEntry =
  | PromptReference
  | { kind: 'plugin-connection'; id: string; name: string; detail?: string };
export type PromptReferenceSearchResult = {
  entries: readonly PromptReferenceSearchEntry[];
  cacheable?: boolean;
};
export type PromptReferenceCache = Map<
  string,
  { revision: string; entries: readonly PromptReferenceSearchEntry[] }
>;
export type PromptCapabilityReference = Pick<PromptReference, 'id' | 'name'> & {
  kind: 'skill' | 'plugin';
};

const heading = '\n\n本条消息引用：\n';
const limit = 12;

/** The persisted draft is user input, not system text or an authorization record. */
export function splitPromptReferences(
  draft: string,
  submitted = false,
): {
  text: string;
  references: PromptCapabilityReference[];
} {
  const start = draft.lastIndexOf(heading);
  if (start < 0) return { text: draft, references: [] };
  const context = submitted
    ? /\n\n(?:网页注释（历史快照上下文）|办公文件修改范围（已附精确版本）)\n/u.exec(
        draft.slice(start),
      )
    : null;
  const end = context ? start + context.index : draft.length;
  const lines = draft.slice(start + heading.length, end).split('\n');
  if (!lines.length || lines.length > limit) return { text: draft, references: [] };
  const refs: PromptCapabilityReference[] = [];
  for (const line of lines) {
    const match = /^- (技能|插件) ("(?:[^"\\]|\\.){1,384}")（([^\r\n（）]{1,192})）$/u.exec(line);
    if (!match) return { text: draft, references: [] };
    try {
      const name: unknown = JSON.parse(match[2]!);
      if (
        typeof name !== 'string' ||
        !name.trim() ||
        name.length > 192 ||
        [...name].some((character) => character.charCodeAt(0) < 32)
      )
        return { text: draft, references: [] };
      refs.push({ kind: match[1] === '技能' ? 'skill' : 'plugin', name, id: match[3]! });
    } catch {
      return { text: draft, references: [] };
    }
  }
  return { text: draft.slice(0, start) + draft.slice(end), references: refs };
}

export function joinPromptReferences(
  text: string,
  references: readonly PromptCapabilityReference[],
) {
  if (!references.length) return text;
  return (
    text +
    heading +
    references
      .map(
        (ref) =>
          `- ${ref.kind === 'skill' ? '技能' : '插件'} ${JSON.stringify(ref.name)}（${ref.id}）`,
      )
      .join('\n')
  );
}

export function addPromptReference(
  list: readonly PromptCapabilityReference[],
  reference: PromptCapabilityReference,
): readonly PromptCapabilityReference[] | undefined {
  if (list.some((item) => item.kind === reference.kind && item.id === reference.id)) return list;
  if (list.length >= limit) return undefined;
  const result = [...list, reference];
  return splitPromptReferences(joinPromptReferences('', result)).references.length === result.length
    ? result
    : undefined;
}
