import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useConversationActivity } from '../conversation-activity';
import { CodeBlockContent } from './components/ui/code-block';
import { useTranslation } from './i18n';

import {
  type DiagramColors,
  diagramRestriction,
  getMarkdownDiagramImage,
  renderMarkdownDiagram,
} from './markdown-diagram';

export function MarkdownDiagram({
  code,
  complete,
  sourceVisible,
}: {
  code: string;
  complete: boolean;
  sourceVisible: boolean;
}) {
  const localize = useTranslation('content');

  const { readActive, retention } = useConversationActivity();
  const host = useRef<HTMLDivElement>(null);
  const [colors, setColors] = useState<DiagramColors>();
  const [visible, setVisible] = useState(true);
  const [result, setResult] = useState<{
    code: string;
    image?: string;
    width?: number;
    height?: number;
    error?: 'couldNotParseDiagramViewSource' | 'couldNotDisplayDiagramViewSource';
  }>();
  const resource = useRef<{ image: string; unregister: () => void } | undefined>(undefined);
  const clear = useCallback(() => {
    resource.current?.unregister();
    resource.current = undefined;
    setResult(undefined);
  }, []);
  const restriction = diagramRestriction(code);
  useEffect(() => {
    const update = () => {
      setVisible(!document.hidden);
      if (document.hidden) clear();
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [clear]);
  useLayoutEffect(() => {
    if (!readActive || !host.current) return;
    const update = () => {
      const style = getComputedStyle(host.current!);
      const next = {
        foreground: style.color,
        accent: style.getPropertyValue('--diagram-accent').trim() || style.color,
        secondary: style.getPropertyValue('--diagram-secondary').trim() || style.color,
      };
      setColors((current) =>
        current?.foreground === next.foreground &&
        current.accent === next.accent &&
        current.secondary === next.secondary
          ? current
          : next,
      );
    };
    update();
    const observer = new MutationObserver(update);
    for (let parent: HTMLElement | null = host.current; parent; parent = parent.parentElement)
      observer.observe(parent, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme'],
      });
    return () => observer.disconnect();
  }, [readActive]);
  useLayoutEffect(() => {
    if (!readActive || !visible || !complete || restriction || !colors) return;
    const cached = getMarkdownDiagramImage(code, colors);
    if (cached) {
      setResult({ code, ...cached });
      return;
    }
    const controller = new AbortController();
    void renderMarkdownDiagram(code, colors, controller.signal).then(
      (image) => {
        if (!controller.signal.aborted)
          setResult({ code, image, ...getMarkdownDiagramImage(code, colors) });
      },
      () => {
        if (!controller.signal.aborted)
          setResult({ code, error: 'couldNotParseDiagramViewSource' });
      },
    );
    return () => controller.abort();
  }, [code, complete, restriction, colors, readActive, visible]);
  useEffect(() => {
    if (!result?.image || !retention) return;
    if (resource.current?.image !== result.image) {
      resource.current?.unregister();
      resource.current = {
        image: result.image,
        unregister: retention.retain({
          bytes: result.image.length * 2,
          release: clear,
          releaseOnWindowHide: true,
        }),
      };
    }
    return () => {
      if (!retention.isPaused()) {
        resource.current?.unregister();
        resource.current = undefined;
      }
    };
  }, [result, retention, clear]);
  const current = result?.code === code ? result : undefined;
  const error = complete
    ? (restriction ?? (current?.error ? localize(current.error) : undefined))
    : undefined;
  const showImage = complete && !error && current?.image && !sourceVisible;
  return (
    <div
      ref={host}
      className="markdown-diagram"
      data-complete={complete || undefined}
      style={
        complete
          ? ({
              '--markdown-diagram-height': `${Math.min(520, Math.max(160, code.split('\n').length * 21 + 40))}px`,
            } as CSSProperties)
          : undefined
      }
    >
      {showImage ? (
        <section
          className="markdown-diagram-scroll"
          aria-label={localize('mermaidDiagram')}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Oversized diagrams need a keyboard-scrollable reading region.
          tabIndex={0}
        >
          <img
            src={current.image}
            width={current.width}
            height={current.height}
            alt={localize('mermaidDiagramSwitchToSourceForDescription')}
            onError={() => setResult({ code, error: 'couldNotDisplayDiagramViewSource' })}
          />
        </section>
      ) : (
        <>
          {!sourceVisible && (
            <p className="markdown-diagram-status">
              {!complete
                ? localize('generatingDiagramShowingSource')
                : (error ?? localize('drawingDiagram'))}
            </p>
          )}
          <CodeBlockContent codeClassName="language-mermaid" aria-label={localize('mermaidCode')}>
            {code}
          </CodeBlockContent>
        </>
      )}
    </div>
  );
}
