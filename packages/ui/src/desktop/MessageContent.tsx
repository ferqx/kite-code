import {
  Alert02Icon,
  AlertCircleIcon,
  BulbIcon,
  InformationCircleIcon,
  Notification01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ComponentPropsWithoutRef, MouseEvent as ReactMouseEvent } from 'react';
import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Markdown, { defaultUrlTransform, type ExtraProps } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { useConversationReadActive } from '../conversation-activity';
import { NativeButton } from './components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { FileTypeIcon } from './FileTypeIcon';
import { useTranslation } from './i18n';
import {
  incrementalMarkdown,
  incrementalMarkdownComponents,
  StreamingCodeContext,
  StreamingTextRevealContext,
} from './incremental-markdown';
import { MarkdownCodeBlock } from './MarkdownCodeBlock';
import { desktopMarkdownSemantics, markdownFileLineReference } from './markdown-extensions';
import { desktopKatexOptions, wrapMarkdownMath } from './markdown-math';
import { type PreparedDesktopMarkdown, reuseDesktopMarkdownParse } from './markdown-parse-cache';
import { ConversationOutputLayoutContext } from './OutputFiles';
import { outputFileFormat } from './output-file-format';
import { decorateInlineCapabilities, type InlinePromptMention } from './prompt-capability-mentions';
import { type StreamBlock, streamingMarkdownBlocks } from './streaming-markdown-blocks';
import { StreamingTextReveal } from './streaming-text-reveal';
import { decorateWebSearchAnchors, type WebSearchAnchor } from './web-search-citations';

type MarkdownNode = {
  type: string;
  tagName?: string;
  value?: string;
  spread?: boolean;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

/** Preserve paragraph boxes in tight lists, including text after a code block. */
function retainListParagraphs() {
  return (tree: MarkdownNode) => {
    const pending = [tree];
    for (let node = pending.pop(); node; node = pending.pop()) {
      if (node.type === 'list') node.spread = true;
      if (node.children) pending.push(...node.children);
    }
  };
}

/** Keep long text nodes small without omitting text or changing its normal inline flow. */
function segmentLongTextNodes({ source }: { source: string }) {
  return (tree: MarkdownNode) => {
    const pending = [tree];
    for (let parent = pending.pop(); parent; parent = pending.pop()) {
      if (!parent.children || parent.tagName === 'code' || parent.tagName === 'pre') continue;
      parent.children = parent.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value || child.value.length <= 2048) {
          if (child.children) pending.push(child);
          return [child];
        }
        // Decoded entities and escapes do not have one-to-one source offsets.
        // Keep their original positions instead of inventing chunk boundaries.
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        if (start === undefined || end === undefined || source.slice(start, end) !== child.value)
          return [child];
        const text = child.value,
          segments = /[^\p{ASCII}]/u.test(text)
            ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)
            : undefined,
          parts: MarkdownNode[] = [];
        for (let offset = 0; offset < text.length; ) {
          let end = Math.min(offset + 2048, text.length);
          const boundary = segments?.containing(end);
          if (boundary && boundary.index < end)
            end =
              boundary.index > offset ? boundary.index : boundary.index + boundary.segment.length;
          parts.push({
            type: 'text',
            value: text.slice(offset, end),
            ...(start !== undefined
              ? { position: { start: { offset: start + offset }, end: { offset: start + end } } }
              : {}),
          });
          offset = end;
        }
        return parts;
      });
    }
  };
}

type OpenFile = (path: string, line?: number) => void;
const FileLinkContext = createContext<OpenFile | undefined>(undefined);
const FileReferenceRootContext = createContext<string | undefined>(undefined);

function projectFilePath(rootUri: string | undefined, path: string): string {
  if (!rootUri) return path;
  try {
    const root = new URL(rootUri);
    if (root.protocol !== 'file:') return path;
    const directory = decodeURIComponent(root.pathname).replace(/\/$/, '');
    const joined = `${root.hostname ? `//${root.hostname}` : ''}${directory}/${path}`;
    return root.hostname || /^\/[a-z]:\//i.test(joined)
      ? joined.replace(/^\/(?=[a-z]:)/i, '').replaceAll('/', '\\')
      : joined;
  } catch {
    return path;
  }
}
export const WebLinkContext = createContext<((url: string) => void) | undefined>(undefined);

function workspaceMarkdownTarget(url: string, rootUri: string | undefined) {
  if (!rootUri || !/^sandbox:\/(?!\/)/i.test(url) || /[?#\\]|%(?:2f|5c)/i.test(url)) return;
  try {
    const root = new URL(rootUri);
    const path = url.slice('sandbox:'.length);
    const decoded = decodeURIComponent(path);
    if (
      root.protocol === 'file:' &&
      !root.hostname &&
      decoded.startsWith(decodeURIComponent(root.pathname).replace(/\/$/, '') + '/') &&
      !/\/\.{1,2}(?:\/|$)|\/\/|\p{Cc}/u.test(decoded)
    )
      return `file://${path}`;
  } catch {
    return undefined;
  }
  return undefined;
}

function absoluteMarkdownPath(href: string): string | undefined {
  try {
    if (/^file:/i.test(href)) {
      if (!/^file:\/\/\/(?!\/)/i.test(href) || /[?#\\]|%(?:2f|5c)/i.test(href)) return;
      const local = decodeURIComponent(href.slice('file://'.length));
      if (/[\\\p{Cc}]/u.test(local) || local.split('/').includes('..')) return;
      return local.replace(/^\/(?=[a-z]:\/)/i, '');
    }
    const path = decodeURIComponent(href);
    if (/\p{Cc}/u.test(path)) return;
    if (/^(?:[a-z]:[/\\][^/\\]|\/[^/])/i.test(path)) return path;
  } catch {
    return undefined;
  }
  return undefined;
}

const alertIcons = new Map([
  ['note', InformationCircleIcon],
  ['tip', BulbIcon],
  ['important', Notification01Icon],
  ['warning', Alert02Icon],
  ['caution', AlertCircleIcon],
]);

function MarkdownParagraph({
  children,
  node,
  ...props
}: ComponentPropsWithoutRef<'p'> & ExtraProps) {
  const kind = node?.properties?.['data-alert'];
  const icon = typeof kind === 'string' ? alertIcons.get(kind) : undefined;
  return (
    <p {...props}>
      {icon && <HugeiconsIcon icon={icon} className="markdown-alert-icon" aria-hidden="true" />}
      {children}
    </p>
  );
}

function MarkdownLink({
  href,
  children,
  node: _node,
  ...props
}: ComponentPropsWithoutRef<'a'> & ExtraProps) {
  const openWebLink = useContext(WebLinkContext);
  const readActive = useConversationReadActive();
  if (!href) return <span>{children}</span>;
  if (href.startsWith('#'))
    return (
      <a
        {...props}
        href={href}
        onClick={(event) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          if (!readActive) return;
          const root = event.currentTarget.closest('.typeset-chat');
          const target = [...(root?.querySelectorAll<HTMLElement>('[id]') ?? [])].find(
            (element) => element.id === href.slice(1),
          );
          target?.scrollIntoView({ block: 'nearest' });
          target?.focus({ preventScroll: true });
        }}
      >
        {children}
      </a>
    );
  if (/^https?:\/\//i.test(href))
    return (
      <a
        {...props}
        href={href}
        target="_blank"
        rel="noreferrer"
        onClick={(event) => {
          if (!readActive || openWebLink) event.preventDefault();
          if (readActive) openWebLink?.(href);
        }}
        onAuxClick={(event) => {
          if (event.button !== 1) return;
          if (!readActive || openWebLink) event.preventDefault();
          if (readActive) openWebLink?.(href);
        }}
      >
        {children}
      </a>
    );
  const path = decodeMarkdownHref(href);
  const reference = /^file:/i.test(href) ? undefined : markdownFileLineReference(path);
  if (reference) return <MarkdownFileLink {...reference}>{children}</MarkdownFileLink>;
  const absolute = absoluteMarkdownPath(href);
  if (absolute)
    return (
      <MarkdownFileLink path={absolute} className="absolute-file-link">
        {children}
      </MarkdownFileLink>
    );
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) return <span>{children}</span>;
  return <MarkdownFileLink path={path}>{children}</MarkdownFileLink>;
}

function decodeMarkdownHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

function MarkdownFileLink({
  path,
  line,
  className,
  children,
}: {
  path: string;
  line?: number;
  className?: string;
  children: ReactNode;
}) {
  const openFile = useContext(FileLinkContext);
  const readActive = useConversationReadActive();
  const pending = useRef<number | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Cancel a queued click if the link target or its read permission changes.
  useLayoutEffect(
    () => () => window.clearTimeout(pending.current),
    [path, line, readActive, openFile],
  );
  const activate = (event?: ReactMouseEvent<HTMLElement>) => {
    window.clearTimeout(pending.current);
    if (!readActive || !openFile) return;
    const link = event?.currentTarget;
    const viewport = link?.closest('[data-message-references]');
    if (!event?.detail || !link || !viewport) {
      openFile(path, line);
      return;
    }
    // Wait for a possible word/paragraph selection before opening a message link.
    if (event.detail !== 1) return;
    pending.current = window.setTimeout(() => {
      if (
        !viewport.isConnected ||
        !viewport.contains(link) ||
        !viewport.hasAttribute('data-message-references')
      )
        return;
      const selection = link.ownerDocument.getSelection();
      if (!selection?.isCollapsed && selection?.containsNode(link, true)) return;
      openFile(path, line);
    }, 300);
  };
  if (line !== undefined) {
    if (!openFile) return <span>{children}</span>;
    return (
      <MarkdownReference path={path} line={line} readActive={readActive} activate={activate}>
        {children}
      </MarkdownReference>
    );
  }
  return (
    <NativeButton
      type="button"
      className={className ? `file-link ${className}` : 'file-link'}
      aria-disabled={!readActive || !openFile || undefined}
      onClick={activate}
    >
      <FileTypeIcon format={outputFileFormat(path)} className="file-reference-icon" />
      {children}
    </NativeButton>
  );
}

function MarkdownReference({
  path,
  line,
  readActive,
  activate,
  children,
}: {
  path: string;
  line: number;
  readActive: boolean;
  activate: (event?: ReactMouseEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  const uiText = useTranslation('activity');

  const rootUri = useContext(FileReferenceRootContext);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!readActive) setOpen(false);
  }, [readActive]);
  return (
    <Tooltip open={readActive && open} onOpenChange={setOpen} disableHoverableContent>
      <TooltipTrigger asChild>
        <a
          className="file-link file-reference"
          role="link"
          tabIndex={0}
          aria-disabled={!readActive || undefined}
          // biome-ignore lint/a11y/useValidAnchor: The host resolves the file on activation; there is no browser href.
          onClick={activate}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.repeat) {
              event.preventDefault();
              activate();
            }
          }}
        >
          <FileTypeIcon format={outputFileFormat(path)} className="file-reference-icon" />
          {children}
          {uiText('line', [line])}
        </a>
      </TooltipTrigger>
      <TooltipContent
        className="kite-client directory-tooltip markdown-file-tooltip"
        sideOffset={5}
      >
        {projectFilePath(rootUri, path)}
        {uiText('line', [line])}
      </TooltipContent>
    </Tooltip>
  );
}

function MarkdownTable({ children }: { children?: ReactNode } & ExtraProps) {
  const uiText = useTranslation('activity');

  return (
    <section
      className="markdown-table-scroll"
      aria-label={uiText('table')}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Wide tables need a keyboard-scrollable reading region.
      tabIndex={0}
    >
      <table>{children}</table>
    </section>
  );
}

export const MessageContent = memo(function MessageContent({
  text,
  openFile,
  fileRootUri,
  prepared,
  streaming,
  streamingReveal = true,
  webSearchAnchors,
  inlineMentions,
}: {
  text: string;
  openFile?: OpenFile;
  fileRootUri?: string;
  prepared?: PreparedDesktopMarkdown;
  /** true: live preview; false: its settled preview; omitted: static or explicit full-body read. */
  streaming?: boolean;
  /** A first automatic body fill stays static while seeding subsequent live appends. */
  streamingReveal?: boolean;
  webSearchAnchors?: readonly WebSearchAnchor[];
  inlineMentions?: readonly InlinePromptMention[];
}) {
  const readActive = useConversationReadActive();
  const currentOpenFile = useRef(openFile);
  useLayoutEffect(() => {
    currentOpenFile.current = openFile;
    return () => {
      currentOpenFile.current = undefined;
    };
  }, [openFile]);
  const dispatchOpenFile = useCallback<OpenFile>(
    (path, line) => currentOpenFile.current?.(path, line),
    [],
  );
  return useMemo(
    () => (
      <FileLinkContext.Provider value={openFile ? dispatchOpenFile : undefined}>
        <FileReferenceRootContext.Provider value={fileRootUri}>
          <TooltipProvider delayDuration={300}>
            <MarkdownContent
              text={text}
              prepared={prepared}
              streaming={streaming}
              streamingReveal={streamingReveal}
              readActive={readActive}
              webSearchAnchors={webSearchAnchors}
              inlineMentions={inlineMentions}
            />
          </TooltipProvider>
        </FileReferenceRootContext.Provider>
      </FileLinkContext.Provider>
    ),
    [
      webSearchAnchors,
      inlineMentions,
      text,
      prepared,
      streaming,
      streamingReveal,
      readActive,
      openFile,
      dispatchOpenFile,
      fileRootUri,
    ],
  );
});

const MarkdownContent = memo(function MarkdownContent({
  text,
  prepared,
  streaming,
  streamingReveal,
  readActive,
  webSearchAnchors,
  inlineMentions,
}: {
  webSearchAnchors?: readonly WebSearchAnchor[];
  inlineMentions?: readonly InlinePromptMention[];
  text: string;
  prepared?: PreparedDesktopMarkdown;
  streaming: boolean | undefined;
  streamingReveal: boolean;
  readActive: boolean;
}) {
  const prefix = `md-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}-`;
  const body = useRef<HTMLDivElement>(null);
  const [reveal] = useState(() => new StreamingTextReveal());
  const committed = useRef<
    { text: string; streaming?: boolean; blocks: StreamBlock[] } | undefined
  >(undefined);
  const previous = committed.current;
  const blocks = useMemo(() => {
    const prior = committed.current;
    if (
      !inlineMentions &&
      !webSearchAnchors?.length &&
      (streaming || (prior?.blocks.length && prior.blocks.length > 1))
    ) {
      const appended = prior && text.startsWith(prior.text) ? prior.blocks : undefined;
      if (prepared?.text !== text || (appended && appended.length > 1))
        return streamingMarkdownBlocks(text, appended);
    }
    return [{ start: 0, text }];
  }, [text, prepared, streaming, inlineMentions, webSearchAnchors]);
  const revealAfter =
    previous?.streaming &&
    streaming !== undefined &&
    streamingReveal &&
    readActive &&
    text.startsWith(previous.text)
      ? previous.text.length
      : undefined;
  useLayoutEffect(() => {
    // Routine IPC history scans temporarily revoke reads without deactivating
    // the visible stream. Only the current admission gates its next append.
    committed.current = { text, streaming, blocks };
    return () => {
      committed.current = undefined;
    };
  }, [text, streaming, blocks]);
  useLayoutEffect(() => () => reveal.clear(), [reveal]);
  useLayoutEffect(() => {
    if (streaming === undefined || (revealAfter === undefined && previous?.text !== text))
      reveal.clear();
    // A newline can arrive in its own frame without creating a visible glyph.
    // It must not end the fade of the word immediately before it.
    else if (revealAfter !== undefined && text.slice(revealAfter).trim()) reveal.finishAppend();
  }, [previous?.text, reveal, revealAfter, streaming, text]);
  // A local reply subscription can commit after the parent's layout effect
  // and before ResizeObserver. Settle through the same reading owner now.
  const synchronizeScroll = useContext(ConversationOutputLayoutContext);
  useLayoutEffect(() => {
    if (!readActive || previous?.streaming === undefined || text === previous.text) return;
    if (previous.streaming && streaming) synchronizeScroll?.('stream');
    // The final delta and a saved preview can arrive without an active turn.
    // Use the viewport's existing follow/manual policy in this same commit.
    else synchronizeScroll?.();
  }, [previous?.streaming, previous?.text, streaming, text, readActive, synchronizeScroll]);
  // Keep long streaming paragraphs selectable. Only opt in after the browser
  // reports a natural content box, without reading layout on each append.
  const largeStream = streaming && text.length > 65536 && blocks.length > 1;
  useLayoutEffect(() => {
    const root = body.current;
    const Observer = root?.ownerDocument.defaultView?.ResizeObserver;
    if (!largeStream || !root || !Observer) return;
    const measured = new Set<HTMLElement>();
    const observer = new Observer((entries) => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        if (!entry.contentRect?.height || node === root.lastElementChild) continue;
        node.style.containIntrinsicBlockSize = 'auto ' + entry.contentRect.height + 'px';
        node.style.contentVisibility = 'auto';
        measured.add(node);
        observer.unobserve(node);
      }
    });
    for (const node of root.children)
      if (node.tagName === 'P' && node !== root.lastElementChild) observer.observe(node);
    return () => {
      observer.disconnect();
      for (const node of measured) {
        node.style.containIntrinsicBlockSize = '';
        node.style.contentVisibility = '';
      }
    };
  }, [largeStream]);
  // The row window can still contain one very tall reply. Let the browser skip
  // distant blocks only after their natural sizes are available. Keep every
  // block mounted so links, search and text selection retain the complete reply.
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new parsed document invalidates the measured blocks even when its wrapper is reused.
  useLayoutEffect(() => {
    const element = body.current;
    const view = element?.ownerDocument.defaultView;
    if (
      !element ||
      !view?.CSS?.supports?.('content-visibility', 'auto') ||
      streaming ||
      element.childElementCount < 24 ||
      !element.closest('article.message.assistant')
    )
      return;
    const blocks: HTMLElement[] = [];
    let observer: ResizeObserver | undefined;
    const prepare = () => {
      if (
        !element.isConnected ||
        element.checkVisibility?.({ contentVisibilityAuto: true }) === false ||
        !element.offsetWidth
      )
        return false;
      observer?.disconnect();
      const measured = [...element.children].flatMap((node) => {
        if (
          !(node instanceof view.HTMLElement) ||
          !node.matches('p, ul, ol, blockquote, pre, .markdown-table-scroll, .markdown-code-block')
        )
          return [];
        const style = view.getComputedStyle(node);
        const blockInsets = [
          style.paddingBlockStart,
          style.paddingBlockEnd,
          style.borderBlockStartWidth,
          style.borderBlockEndWidth,
        ].reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
        return [{ node, height: node.getBoundingClientRect().height - blockInsets }];
      });
      for (const { node, height } of measured) {
        if (height <= 0) continue;
        node.style.containIntrinsicBlockSize = `auto ${height}px`;
        node.style.overflowClipMargin = 'var(--conversation-clip-margin, 6px)';
        node.style.contentVisibility = 'auto';
        blocks.push(node);
      }
      return true;
    };
    const frame = view.requestAnimationFrame(() => {
      if (prepare() || !view.ResizeObserver) return;
      observer = new view.ResizeObserver(prepare);
      observer.observe(element);
    });
    return () => {
      view.cancelAnimationFrame(frame);
      observer?.disconnect();
      for (const block of blocks) {
        block.style.containIntrinsicBlockSize = '';
        block.style.overflowClipMargin = '';
        block.style.contentVisibility = '';
      }
    };
  }, [streaming, text, prepared, inlineMentions, webSearchAnchors]);
  return (
    <div ref={body} className="typeset typeset-chat">
      <StreamingTextRevealContext value={reveal}>
        {blocks.map(({ start, text: part }, index) => (
          <StreamingCodeContext
            key={start}
            value={streaming === true && index === blocks.length - 1}
          >
            {index > 0 ? '\n' : null}
            <MarkdownDocument
              webSearchAnchors={webSearchAnchors}
              inlineMentions={inlineMentions}
              text={part}
              prepared={prepared?.text === part ? prepared : undefined}
              prefix={prefix}
              revealAfter={revealAfter === undefined ? undefined : Math.max(0, revealAfter - start)}
            />
          </StreamingCodeContext>
        ))}
      </StreamingTextRevealContext>
    </div>
  );
});

const MarkdownDocument = memo(
  function MarkdownDocument({
    text,
    prepared,
    prefix,
    revealAfter,
    webSearchAnchors,
    inlineMentions,
  }: {
    webSearchAnchors?: readonly WebSearchAnchor[];
    inlineMentions?: readonly InlinePromptMention[];
    text: string;
    prepared?: PreparedDesktopMarkdown;
    prefix: string;
    revealAfter?: number;
  }) {
    const rootUri = useContext(FileReferenceRootContext);
    const uiText = useTranslation('activity');

    return (
      <Markdown
        remarkPlugins={[
          remarkGfm,
          remarkCjkFriendly,
          remarkMath,
          [reuseDesktopMarkdownParse, prepared],
          retainListParagraphs,
        ]}
        remarkRehypeOptions={{
          footnoteLabel: uiText('footnotes'),
          footnoteBackLabel: uiText('backToText'),
        }}
        rehypePlugins={[
          wrapMarkdownMath,
          [rehypeKatex, desktopKatexOptions],
          [desktopMarkdownSemantics, { prefix }],
          [decorateWebSearchAnchors, { source: text, anchors: webSearchAnchors }],
          [decorateInlineCapabilities, inlineMentions, text],
          [segmentLongTextNodes, { source: text }],
          [incrementalMarkdown, { source: text, revealAfter }],
        ]}
        skipHtml
        urlTransform={(url, key) =>
          key === 'href'
            ? (workspaceMarkdownTarget(url, rootUri) ??
              (absoluteMarkdownPath(url) || markdownFileLineReference(decodeMarkdownHref(url))
                ? url
                : defaultUrlTransform(url)))
            : defaultUrlTransform(url)
        }
        components={{
          ...incrementalMarkdownComponents,
          a: MarkdownLink,
          p: MarkdownParagraph,
          pre: MarkdownCodeBlock,
          table: MarkdownTable,
          // Message bodies must not fetch remote images or interpret local paths as web assets.
          img: ({ alt }) => (
            <span className="image-description">
              {alt ? uiText('messageContentImage', [alt]) : uiText('messageContentImageLabel')}
            </span>
          ),
        }}
      >
        {text}
      </Markdown>
    );
  },
  (previous, next) =>
    previous.text === next.text &&
    previous.prepared === next.prepared &&
    previous.prefix === next.prefix &&
    previous.webSearchAnchors === next.webSearchAnchors,
);
