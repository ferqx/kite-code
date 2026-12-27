import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type CSSProperties, memo, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useConversationActivity } from '../conversation-activity';
import { useTranslation } from './i18n';

import { MessageContent } from './MessageContent';
import { PromptReferenceIcon } from './PromptEditor';
import { inlineCapabilityText } from './prompt-capability-mentions';
import { inlineFileText, inlineReferenceLabels } from './prompt-file-mentions';
import { splitPromptReferences } from './prompt-references';
import { useReadGate } from './ReadGate';
import { Button } from './ui';

function completeLineTrim(content: Element, cutoff: number) {
  const document = content.ownerDocument;
  const range = document.createRange();
  const fragments: DOMRect[] = [];
  for (const block of content.children) {
    const { top, bottom } = block.getBoundingClientRect();
    if (top >= cutoff) break;
    if (bottom <= cutoff) continue;

    const walker = document.createTreeWalker(block, document.defaultView!.NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.textContent?.trim()) continue;
      range.selectNodeContents(text);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0 && rect.top < cutoff) fragments.push(rect);
      }
    }
  }

  // Inline formatting can put portions of the same visual line at different heights.
  let end = cutoff;
  for (const { top, bottom } of fragments.sort((a, b) => b.bottom - a.bottom)) {
    if (top < end && bottom > end) end = top;
  }
  return cutoff - end;
}

type PromptMeasurement = (height: number) => (() => void) | undefined;
type ObservePrompt = (element: Element, measure: PromptMeasurement) => () => void;
const measurements = new WeakMap<Window, ObservePrompt>();

// A window can outlive every conversation. Keep its listeners outside the scope
// of the first prompt so that unobserving it releases the entire message tree.
function createPromptObserver(view: Window & typeof globalThis): ObservePrompt {
  const prompts = new Map<Element, { measure: PromptMeasurement; height?: number }>();
  function publish(updates: ((() => void) | undefined)[]) {
    if (updates.some(Boolean))
      flushSync(() => {
        for (const apply of updates) apply?.();
      });
  }
  const resize = () =>
    publish(
      Array.from(prompts.values(), ({ height, measure }) => (height ? measure(height) : undefined)),
    );
  const sizes = new view.ResizeObserver((entries) => {
    publish(
      entries.map((entry) => {
        const prompt = prompts.get(entry.target);
        if (!prompt) return undefined;
        const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
        prompt.height = height;
        return height ? prompt.measure(height) : undefined;
      }),
    );
  });
  return (element, measure) => {
    if (!prompts.size) view.addEventListener('resize', resize);
    prompts.set(element, { measure });
    sizes.observe(element);
    return () => {
      sizes.unobserve(element);
      prompts.delete(element);
      if (!prompts.size) view.removeEventListener('resize', resize);
    };
  };
}

function observePromptLayout(element: Element, measure: PromptMeasurement) {
  const view = element.ownerDocument.defaultView!;
  if (!view.ResizeObserver) {
    const resize = () => measure(element.getBoundingClientRect().height)?.();
    resize();
    view.addEventListener('resize', resize);
    return () => view.removeEventListener('resize', resize);
  }
  let observe = measurements.get(view);
  if (!observe) {
    observe = createPromptObserver(view);
    measurements.set(view, observe);
  }
  return observe(element, measure);
}

/** Submitted prompts share the complete renderer used by Agent replies. */
export const PromptMarkdown = memo(function PromptMarkdown({
  text,
  comments,
  openFile,
  fileRootUri,
  files,
}: {
  text: string;
  comments?: string;
  files?: readonly { name: string }[];
  openFile?: (path: string, line?: number) => void;
  fileRootUri?: string;
}) {
  const localize = useTranslation('content');

  const { readActive, localActive } = useConversationActivity();
  const canToggle = readActive || localActive === true;
  const blocked = useReadGate();
  const root = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [lineTrim, setLineTrim] = useState<number>();
  const measuredTrim = useRef<number | undefined>(undefined);
  const overflow = lineTrim !== undefined;
  const [expanded, setExpanded] = useState(false);
  const collapsing = useRef(false);
  const revealing = useRef<HTMLElement | undefined>(undefined);
  const id = useId();
  const message = splitPromptReferences(text, true);
  const fileMentions = (files ?? []).map(({ name }) => ({ kind: 'file' as const, name }));
  const matched = inlineReferenceLabels(
    message.text,
    [
      ...fileMentions.map(({ name }) => inlineFileText(name)),
      ...message.references.map(inlineCapabilityText),
    ],
    true,
  );
  const inline = message.references.filter((ref) => matched.has(inlineCapabilityText(ref)));
  const legacy = message.references.filter((ref) => !inline.includes(ref));
  useLayoutEffect(() => {
    const element = root.current;
    const content = element?.querySelector(comments ? '.prompt-with-comments' : '.typeset-chat');
    const viewport = content?.parentElement;
    const toggle = controls.current;
    // The text is already admitted for display. Its crop depends only on its
    // geometry, even when the surrounding history reader is catching up.
    if (!element || !content || !viewport || !toggle) return;
    if (!text && !comments) {
      measuredTrim.current = undefined;
      setLineTrim(undefined);
      return;
    }
    // The CSS cap already reserves the collapsed height. Read all actual text
    // sizes after browser layout, then commit disclosure controls together.
    return observePromptLayout(content, (height) => {
      // The controls retain the CSS crop limit even while the prose is expanded.
      const view = element.ownerDocument.defaultView!;
      const style = view.getComputedStyle(toggle);
      const limit = Number.parseFloat(style.maxHeight);
      let next: number | undefined;
      if (height > limit + 1) {
        const button = Number.parseFloat(style.getPropertyValue('--prompt-toggle-height')) || 0;
        const gap = Number.parseFloat(style.getPropertyValue('--prompt-toggle-gap')) || 0;
        const available = limit - button - gap;
        // Line rectangles follow the bubble's visual scale while the crop uses layout pixels.
        const bounds = viewport.getBoundingClientRect();
        const scale =
          bounds.height / Number.parseFloat(view.getComputedStyle(viewport).height) || 1;
        const cutoff = bounds.top + available * scale;
        next = Math.min(available, completeLineTrim(content, cutoff) / scale);
      }
      if (next === measuredTrim.current) return undefined;
      measuredTrim.current = next;
      return () => setLineTrim(next);
    });
  }, [text, comments]);
  useLayoutEffect(() => {
    if (expanded && revealing.current) {
      revealing.current.scrollIntoView?.({ block: 'nearest' });
      revealing.current = undefined;
    }
    if (expanded || !collapsing.current) return;
    collapsing.current = false;
    (root.current?.closest('.user-message-body') ?? root.current)?.scrollIntoView?.({
      block: 'nearest',
    });
  }, [expanded]);
  const body = message.text && (
    <MessageContent
      text={message.text}
      openFile={openFile}
      fileRootUri={fileRootUri}
      inlineMentions={inline.length ? [...fileMentions, ...inline] : undefined}
    />
  );
  return (
    <div ref={root} className="prompt-markdown" data-expanded={(expanded && overflow) || undefined}>
      <div
        id={id}
        className="prompt-markdown-viewport"
        style={overflow ? ({ '--prompt-line-trim': `${lineTrim}px` } as CSSProperties) : undefined}
        onFocusCapture={(event) => {
          // Keyboard navigation must reveal a link or code action hidden by the crop.
          if (!canToggle || blocked || expanded || !overflow) return;
          const target = event.target.getBoundingClientRect();
          if (target.bottom > event.currentTarget.getBoundingClientRect().bottom) {
            revealing.current = event.target;
            setExpanded(true);
          }
        }}
      >
        {comments ? (
          <div className="prompt-with-comments">
            {body}
            <div className="typeset typeset-chat prompt-comments">
              <p>{comments}</p>
            </div>
          </div>
        ) : (
          body
        )}
        {!!legacy.length && (
          <ul className="prompt-message-references" aria-label={localize('messageReferences')}>
            {legacy.map((ref) => (
              <li key={`${ref.kind}:${ref.id}`} title={ref.name}>
                <PromptReferenceIcon kind={ref.kind} />
                <span>{ref.name}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div ref={controls} className="prompt-markdown-controls" hidden={!overflow}>
        {overflow && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="prompt-markdown-toggle"
            aria-label={expanded ? localize('collapseUserMessage') : localize('expandUserMessage')}
            aria-controls={id}
            aria-expanded={expanded}
            disabled={!canToggle}
            onClick={() => {
              if (!canToggle || blocked) return;
              collapsing.current = expanded;
              setExpanded(!expanded);
            }}
          >
            {expanded ? localize('collapse') : localize('expand')}
            <HugeiconsIcon icon={ArrowDown01Icon} className="prompt-markdown-chevron" />
          </Button>
        )}
      </div>
    </div>
  );
});
