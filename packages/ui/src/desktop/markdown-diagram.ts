import { displayText } from './i18n';

/** Small, non-interactive Mermaid subset. Rejected content remains available as source. */
export function diagramRestriction(source: string): string | undefined {
  if (source.length > 16384) return displayText('content', 'largeDiagramViewSource');
  const body = source.replace(/^\s*%%[^\n]*\n/gm, '').trim();
  if (
    !/^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram)\b/.test(body)
  )
    return displayText('content', 'unsupportedDiagramTypeViewSource');
  if (
    /%%\{|^\s*---|@\{|<\s*[a-z!/]|\b(?:click|classDef|linkStyle|style|href|img|icon)\b|url\s*\(|@import/i.test(
      source,
    )
  )
    return displayText('content', 'customStylesOrInteractionsDetectedViewSource');
  return undefined;
}

export function isClosedDiagramFence(
  source: string,
  position?: { start: { offset?: number }; end: { offset?: number } },
): boolean {
  if (position?.start.offset === undefined || position.end.offset === undefined) return false;
  const lines = source.slice(position.start.offset, position.end.offset).trimEnd().split(/\r?\n/);
  const opening = /^\s*(`{3,}|~{3,})/.exec(lines[0] ?? '')?.[1];
  const lineStart = source.lastIndexOf('\n', position.start.offset - 1) + 1;
  const quoteDepth = (source.slice(lineStart, position.start.offset).match(/>/g) ?? []).length;
  let lastLine = lines.at(-1) ?? '';
  for (let depth = 0; depth < quoteDepth; depth++) lastLine = lastLine.replace(/^\s*>[ \t]?/, '');
  const closing = /^\s*(`{3,}|~{3,})\s*$/.exec(lastLine)?.[1];
  return (
    lines.length > 1 &&
    !!opening &&
    !!closing &&
    closing[0] === opening[0] &&
    closing.length >= opening.length
  );
}

// initialize + render must be serialized together because Mermaid owns global configuration.
let queue: Promise<unknown> = Promise.resolve();
let nextId = 0;
export interface DiagramColors {
  foreground: string;
  accent: string;
  secondary: string;
}
type DiagramImage = { image: string; width: number; height: number };
// Reuse prepared pixels across message views. No DOM or host callbacks.
const images = new Map<string, DiagramImage>();
let imageBytes = 0;
const observedDocuments = new WeakSet<Document>();
const imageKey = (source: string, colors: DiagramColors) =>
  JSON.stringify([source, colors.foreground, colors.accent, colors.secondary]);
export function getMarkdownDiagramImage(source: string, colors: DiagramColors) {
  const key = imageKey(source, colors),
    image = images.get(key);
  if (image) {
    images.delete(key);
    images.set(key, image);
  }
  return image;
}
function rememberImage(source: string, colors: DiagramColors, value: DiagramImage) {
  const key = imageKey(source, colors),
    bytes = (key.length + value.image.length) * 2;
  if (document.hidden || bytes > 4 * 1024 * 1024) return;
  if (!observedDocuments.has(document)) {
    observedDocuments.add(document);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        images.clear();
        imageBytes = 0;
      }
    });
  }
  const previous = images.get(key);
  if (previous) imageBytes -= (key.length + previous.image.length) * 2;
  images.delete(key);
  images.set(key, value);
  imageBytes += bytes;
  while (images.size > 16 || imageBytes > 4 * 1024 * 1024) {
    const oldest = images.keys().next().value!;
    imageBytes -= (oldest.length + images.get(oldest)!.image.length) * 2;
    images.delete(oldest);
  }
}
export function renderMarkdownDiagram(
  source: string,
  colors: DiagramColors,
  signal: AbortSignal,
): Promise<string> {
  const { foreground, accent, secondary } = colors;
  const job = queue
    .catch(() => {})
    .then(async () => {
      if (signal.aborted) throw new Error('aborted');
      const restriction = diagramRestriction(source);
      if (restriction) throw new Error(restriction);
      const cached = getMarkdownDiagramImage(source, colors);
      if (cached) return cached.image;
      const { default: mermaid } = await import('mermaid');
      if (signal.aborted) throw new Error('aborted');
      const container = document.createElement('div');
      container.style.cssText =
        'position:fixed;left:-100000px;top:0;width:1000px;visibility:hidden;pointer-events:none';
      container.setAttribute('aria-hidden', 'true');
      document.body.append(container);
      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          maxTextSize: 16384,
          maxEdges: 250,
          theme: 'base',
          themeCSS: '* { filter: none !important; }',
          htmlLabels: false,
          flowchart: { htmlLabels: false },
          dompurifyConfig: { ALLOWED_TAGS: [], ALLOWED_ATTR: [] },
          themeVariables: {
            background: 'transparent',
            primaryColor: 'transparent',
            secondaryColor: 'transparent',
            tertiaryColor: 'transparent',
            primaryTextColor: foreground,
            secondaryTextColor: foreground,
            tertiaryTextColor: foreground,
            primaryBorderColor: accent,
            secondaryBorderColor: secondary,
            tertiaryBorderColor: secondary,
            lineColor: accent,
            textColor: foreground,
            nodeTextColor: foreground,
            mainBkg: 'transparent',
            nodeBorder: accent,
            clusterBkg: 'transparent',
            clusterBorder: secondary,
            actorBkg: 'transparent',
            actorBorder: accent,
            actorTextColor: foreground,
            actorLineColor: secondary,
            signalColor: accent,
            signalTextColor: foreground,
            labelBoxBkgColor: 'transparent',
            labelBoxBorderColor: secondary,
            labelTextColor: foreground,
            loopTextColor: foreground,
            noteBkgColor: 'transparent',
            noteBorderColor: secondary,
            noteTextColor: foreground,
            edgeLabelBackground: 'transparent',
            fontFamily: 'system-ui, sans-serif',
          },
        });
        const { svg } = await mermaid.render(`markdown-diagram-${++nextId}`, source, container);
        if (signal.aborted) throw new Error('aborted');
        const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
        const image = document.documentElement;
        const [, , width, height] = (image.getAttribute('viewBox') ?? '')
          .split(/[\s,]+/)
          .map(Number);
        if (
          !width ||
          !height ||
          width > 12000 ||
          height > 12000 ||
          width * height > 16000000 ||
          svg.length > 2000000
        )
          throw new Error('diagram_too_large');
        image.setAttribute('width', String(Math.ceil(width)));
        image.setAttribute('height', String(Math.ceil(height)));
        // Image mode disables SVG scripting/navigation; never mount generated markup in the app DOM.
        const data = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(image))}`;
        rememberImage(source, colors, {
          image: data,
          width: Math.ceil(width),
          height: Math.ceil(height),
        });
        return data;
      } finally {
        container.remove();
      }
    });
  queue = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}
