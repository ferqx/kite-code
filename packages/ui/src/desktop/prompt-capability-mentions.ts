import { inlineFileRanges, inlineFileText } from './prompt-file-mentions';
import type { PromptCapabilityReference } from './prompt-references';

export const inlineCapabilityText = (reference: PromptCapabilityReference) =>
  inlineFileText(reference.name);

export function hasInlineCapability(
  text: string,
  reference: PromptCapabilityReference,
  markdown = false,
) {
  return inlineFileRanges(text, [inlineCapabilityText(reference)], markdown).length > 0;
}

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
};

/** Reuse the native textarea offsets; only the overlay and rendered message add styling. */
export function decorateInlineCapabilities(references?: readonly PromptCapabilityReference[]) {
  return (tree: Node) => {
    if (!references?.length) return;
    const byLabel = new Map(references.map((ref) => [inlineCapabilityText(ref), ref.kind]));
    const labels = [...byLabel.keys()];
    const visit = (node: Node) => {
      if (!node.children || (node.tagName && ['pre', 'code', 'a'].includes(node.tagName))) return;
      node.children = node.children.flatMap((child): Node[] => {
        if (child.type === 'element') visit(child);
        if (child.type !== 'text' || typeof child.value !== 'string') return [child];
        const ranges = inlineFileRanges(child.value, labels);
        if (!ranges.length) return [child];
        const pieces: Node[] = [];
        let offset = 0;
        for (const range of ranges) {
          if (range.start > offset)
            pieces.push({ type: 'text', value: child.value.slice(offset, range.start) });
          const value = child.value.slice(range.start, range.end);
          pieces.push({
            type: 'element',
            tagName: 'span',
            properties: {
              className: ['prompt-inline-capability'],
              dataPromptMention: byLabel.get(value)!,
            },
            children: [{ type: 'text', value }],
          });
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
