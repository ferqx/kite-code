import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type CSSProperties, memo, useId, useLayoutEffect, useRef, useState } from 'react';
import { useConversationActivity } from '../conversation-activity';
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

/** Submitted prompts share the complete renderer used by Agent replies. */
export const PromptMarkdown = memo(function PromptMarkdown({
  text,
  openFile,
  fileRootUri,
  files,
}: {
  text: string;
  files?: readonly { name: string }[];
  openFile?: (path: string, line?: number) => void;
  fileRootUri?: string;
}) {
  const { readActive, localActive } = useConversationActivity();
  const canToggle = readActive || localActive === true;
  const blocked = useReadGate();
  const root = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [lineTrim, setLineTrim] = useState<number>();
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
    const content = element?.querySelector('.typeset-chat');
    const viewport = content?.parentElement;
    const toggle = controls.current;
    // The text is already admitted for display. Its crop depends only on its
    // geometry, even when the surrounding history reader is catching up.
    if (!element || !content || !viewport || !toggle) return;
    if (!text) {
      setLineTrim(undefined);
      return;
    }
    const measure = (height: number) => {
      // The controls retain the CSS crop limit even while the prose is expanded.
      const style = getComputedStyle(toggle);
      const limit = Number.parseFloat(style.maxHeight);
      if (!(height > limit + 1)) {
        setLineTrim(undefined);
        return;
      }
      const button = Number.parseFloat(style.getPropertyValue('--prompt-toggle-height')) || 0;
      const gap = Number.parseFloat(style.getPropertyValue('--prompt-toggle-gap')) || 0;
      const available = limit - button - gap;
      setLineTrim(
        Math.min(
          available,
          completeLineTrim(content, viewport.getBoundingClientRect().top + available),
        ),
      );
    };
    const resize = () => {
      if (content.checkVisibility?.({ contentVisibilityAuto: true }) === false) return;
      measure(content.getBoundingClientRect().height);
    };
    const view = element.ownerDocument.defaultView!;
    const observer =
      view.ResizeObserver &&
      new view.ResizeObserver(([entry]) => {
        if (entry) measure(entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height);
      });
    if (observer) {
      observer.observe(content);
      // Measure a likely long prompt before its first paint. ResizeObserver still
      // catches changes after scrolling, resizing or a late font becoming available.
      if (text.length >= 240 || text.split('\n', 9).length === 9) resize();
    } else resize();
    view.addEventListener('resize', resize);
    return () => {
      observer?.disconnect();
      view.removeEventListener('resize', resize);
    };
  }, [text]);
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
        {message.text && (
          <MessageContent
            text={message.text}
            openFile={openFile}
            fileRootUri={fileRootUri}
            inlineMentions={inline.length ? [...fileMentions, ...inline] : undefined}
          />
        )}
        {!!legacy.length && (
          <ul className="prompt-message-references" aria-label="本条消息引用">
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
            aria-label={expanded ? '收起用户消息' : '展开用户消息'}
            aria-controls={id}
            aria-expanded={expanded}
            disabled={!canToggle}
            onClick={() => {
              if (!canToggle || blocked) return;
              collapsing.current = expanded;
              setExpanded(!expanded);
            }}
          >
            {expanded ? '收起' : '展开'}
            <HugeiconsIcon icon={ArrowDown01Icon} className="prompt-markdown-chevron" />
          </Button>
        )}
      </div>
    </div>
  );
});
