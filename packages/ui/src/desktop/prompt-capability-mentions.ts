import { inlineFileRanges, inlineFileText, referencePaddingEdges } from './prompt-file-mentions';
import type { PromptCapabilityReference, PromptReference } from './prompt-references';

export type InlinePromptMention = Pick<PromptReference, 'kind' | 'name'>;

export const inlineCapabilityText = (reference: PromptCapabilityReference) =>
  inlineFileText(reference.name);

export function removeInlineCapabilities(
  text: string,
  references: readonly PromptCapabilityReference[],
) {
  const ranges = inlineFileRanges(text, references.map(inlineCapabilityText));
  return ranges.reduceRight(
    (value, range) => value.slice(0, range.start) + value.slice(range.end),
    text,
  );
}

type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

/** Reuse the native textarea offsets; only the overlay and rendered message add styling. */
export function decorateInlineCapabilities(
  references?: readonly InlinePromptMention[],
  source = '',
) {
  return (tree: Node) => {
    if (!references?.length) return;
    const byLabel = new Map(references.map(({ name, kind }) => [inlineFileText(name), kind]));
    const labels = [...byLabel.keys()];
    const starts = new Set(inlineFileRanges(source, labels, true).map(({ start }) => start));
    const restoreReferenceText = (children: Node[]) => {
      let changed = false;
      const restored = children.map((child): Node => {
        const { position, properties, tagName } = child;
        const start = position?.start.offset;
        const end = position?.end.offset;
        if (tagName !== 'a' || start === undefined || end === undefined || !starts.has(start - 1))
          return child;
        const value = source.slice(start, end);
        // GFM can read the inside of a file/skill pair as an email. Explicit links
        // and ordinary emails do not start inside a registered reference.
        if (properties?.href !== `mailto:${value}`) return child;
        changed = true;
        return { type: 'text', value };
      });
      if (!changed) return children;
      const merged: Node[] = [];
      for (const child of restored) {
        const previous = merged.at(-1);
        if (child.type === 'text' && previous?.type === 'text') {
          merged[merged.length - 1] = {
            type: 'text',
            value: (previous.value ?? '') + (child.value ?? ''),
          };
        } else merged.push(child);
      }
      return merged;
    };
    const visit = (node: Node) => {
      if (!node.children || (node.tagName && ['pre', 'code', 'a'].includes(node.tagName))) return;
      node.children = restoreReferenceText(node.children).flatMap((child): Node[] => {
        if (child.type === 'element') visit(child);
        if (child.type !== 'text' || typeof child.value !== 'string') return [child];
        const ranges = inlineFileRanges(child.value, labels);
        if (!ranges.length) return [child];
        const pieces: Node[] = [];
        let offset = 0;
        for (const [index, range] of ranges.entries()) {
          if (range.start > offset)
            pieces.push({ type: 'text', value: child.value.slice(offset, range.start) });
          const value = child.value.slice(range.start, range.end);
          const kind = byLabel.get(value);
          // Files keep their existing attachment presentation in saved messages.
          pieces.push(
            kind === 'file'
              ? { type: 'text', value }
              : {
                  type: 'element',
                  tagName: 'span',
                  properties: {
                    className: ['prompt-inline-capability'],
                    dataPromptMention: kind,
                    dataReferencePadding: referencePaddingEdges(child.value, ranges, index),
                  },
                  children: [{ type: 'text', value }],
                },
          );
          offset = range.end;
        }
        if (offset < child.value.length)
          pieces.push({ type: 'text', value: child.value.slice(offset) });
        return pieces;
      });
    };
    visit(tree);
  };
}
