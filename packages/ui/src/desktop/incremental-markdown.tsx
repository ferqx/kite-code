import { createContext, memo, type ReactNode, useContext, useLayoutEffect, useRef } from 'react';
import type { Components, ExtraProps } from 'react-markdown';
import { isClosedDiagramFence } from './markdown-diagram';
import { isGraphemeBoundary, type StreamingTextReveal } from './streaming-text-reveal';

type Node = {
  type: string;
  tagName?: string;
  value?: string;
  children?: Node[];
  properties?: Record<string, unknown>;
  data?: Record<string, unknown>;
  position?: { start: { offset?: number }; end: { offset?: number } };
};
export const StreamingCodeContext = createContext(false);
export const StreamingTextRevealContext = createContext<StreamingTextReveal | undefined>(undefined);

/** Source locations and reveal hints do not change an already rendered element. */
function sameMarkup(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const entries = (value: object) =>
    Object.entries(value).filter(([key]) => key !== 'position' && !key.startsWith('reveal'));
  const a = entries(left),
    b = entries(right);
  return (
    a.length === b.length &&
    a.every(([key, value], index) => key === b[index]?.[0] && sameMarkup(value, b[index]?.[1]))
  );
}

const MarkdownElement = memo(
  function MarkdownElement({ children }: { children?: ReactNode } & ExtraProps) {
    return children;
  },
  (previous, next) => sameMarkup(previous.node, next.node),
);

export const MarkdownText = memo(
  function MarkdownText({
    children,
    revealFrom,
    revealReset,
  }: {
    children?: ReactNode;
    revealFrom?: number;
    revealReset?: boolean;
  }) {
    const text = typeof children === 'string' ? children : '';
    // The owner appends CharacterData without replacing the reader's existing text ranges.
    const initial = useRef(text);
    const element = useRef<HTMLSpanElement>(null);
    const committed = useRef<string | undefined>(undefined);
    const reveal = useContext(StreamingTextRevealContext);
    useLayoutEffect(() => {
      const node = element.current?.firstChild as Text | null;
      return () => {
        if (node) reveal?.invalidate(node);
      };
    }, [reveal]);
    useLayoutEffect(() => {
      const node = element.current?.firstChild as Text | null;
      if (!node) return;
      const previous = committed.current;
      committed.current = text;
      if (node.data !== text) {
        if (text.startsWith(node.data)) node.appendData(text.slice(node.length));
        else node.data = text;
      }
      if (!reveal || previous === text) return;
      if (
        previous !== undefined &&
        (!text.startsWith(previous) || !isGraphemeBoundary(text, previous.length))
      ) {
        reveal.invalidate(node);
        return;
      }
      if (
        revealFrom !== undefined &&
        revealFrom >= (previous?.length ?? 0) &&
        isGraphemeBoundary(text, revealFrom)
      ) {
        if (revealReset) reveal.clear();
        reveal.append(node, revealFrom);
      }
    }, [text, revealFrom, revealReset, reveal]);
    return <span ref={element}>{initial.current}</span>;
  },
  (previous, next) => previous.children === next.children,
);
// Element memo boundaries return fragments; each text node keeps one ordinary inline span.
export const incrementalMarkdownComponents = {
  'kite-markdown-element': MarkdownElement,
  'kite-markdown-text': MarkdownText,
} as Components;

/** Keep full-document semantics, but let unchanged elements bail out before rendering children. */
export function incrementalMarkdown({
  source,
  revealAfter,
}: {
  source: string;
  revealAfter?: number;
}) {
  return (tree: Node) => {
    let reset = false;
    const tail: { revealFrom?: number; revealReset?: boolean }[] = [];
    const showImmediately = () => {
      // A visible code span or another non-animated result ends the preceding tail.
      for (const hints of tail) hints.revealFrom = hints.revealReset = undefined;
      tail.length = 0;
      reset = true;
    };
    const wrap = (node: Node): Node => {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const appended = revealAfter !== undefined && end !== undefined && end > revealAfter;
      if (node.type === 'text') {
        // Formatting whitespace between list/table blocks cannot contain an inline element.
        if (!node.value?.trim()) return node;
        const suffix =
          appended && start !== undefined ? source.slice(Math.max(start, revealAfter), end) : '';
        const revealFrom =
          suffix && node.value?.endsWith(suffix) ? node.value.length - suffix.length : undefined;
        const hints: (typeof tail)[number] = { revealFrom };
        if (revealFrom !== undefined) {
          if (reset && !tail.length) hints.revealReset = true;
          tail.push(hints);
        } else if (appended) showImmediately();
        return {
          type: 'element',
          tagName: 'kite-markdown-text',
          properties: hints,
          children: [node],
        };
      }
      if (node.type !== 'element') return node;
      if (node.tagName === 'pre') {
        const closedFence = isClosedDiagramFence(source, node.position);
        node.data = {
          ...node.data,
          closedFence,
          pendingCode: !closedFence && end !== undefined && !source.slice(end).trim(),
        };
      }
      // Code adapters consume literal children; KaTeX owns its generated math subtree.
      const classes = node.properties?.className;
      if (
        node.tagName === 'pre' ||
        node.tagName === 'code' ||
        node.tagName === 'img' ||
        node.tagName === 'hr' ||
        (Array.isArray(classes) && classes.includes('katex'))
      ) {
        if (appended) showImmediately();
      } else {
        node.children = node.children?.map(wrap);
      }
      return {
        type: 'element',
        tagName: 'kite-markdown-element',
        properties: {},
        children: [node],
      };
    };
    tree.children = tree.children?.map(wrap);
  };
}
