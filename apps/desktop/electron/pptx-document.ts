import type { buildPresentation } from '@aiden0z/pptx-renderer/browser';
import type { InlineContext, InlineDocument } from '@kite-ai/trajectory';
import {
  excerpt,
  type Reference,
  type ReferenceMode,
  referenceSections,
  type Section,
  withDocument,
} from './inline-document';
import {
  type Box,
  type EditHistory,
  referenceSlide,
  type Shape,
  type SlideState,
} from './pptx-edit';

type Style = NonNullable<InlineDocument['title']>;
type Theme =
  ReturnType<typeof buildPresentation>['themes'] extends Map<string, infer T> ? T : never;
type Summary = {
  terms: string[];
  title: string;
  summary: string;
  palette: string[];
  heading?: Style;
  body?: Style;
};
const color = (value?: string) => {
  const hex = value?.replace(/^#/, '');
  return hex && /^[a-f\d]{6}$/i.test(hex) ? hex.toUpperCase() : undefined;
};
const font = (value?: string) =>
  value && /^[\p{L}\p{N} ._-]{1,100}$/u.test(value) ? value : undefined;
function frequent(values: (string | undefined)[], count: number, minimum = 1) {
  const ranks = new Map<string, number>();
  for (const value of values) if (value) ranks.set(value, (ranks.get(value) ?? 0) + 1);
  return [...ranks]
    .filter(([, n]) => n >= minimum)
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(([v]) => v);
}

function describe(shapes: Shape[], slide: Box) {
  const objects = shapes
    .filter((s) => !s.hidden)
    .map((s) => {
      const f = { ...s.sourceFormat, ...s.format, ...s.rich?.[0]?.style };
      const style: Style = {
        font: font(f.font),
        size: f.size && f.size >= 6 && f.size <= 200 ? f.size : undefined,
        bold: f.bold,
        color: color(f.color),
        fill: color(f.fill),
        align: f.align && ['l', 'ctr', 'r', 'just'].includes(f.align) ? f.align : undefined,
      };
      const b = s.box;
      const bounds = b
        ? [b.x / slide.w, b.y / slide.h, b.w / slide.w, b.h / slide.h].map(
            (v) => Math.round(v * 1000) / 10,
          )
        : undefined;
      const sample = excerpt(
        s.data
          ? s.data.rows
              .slice(0, 3)
              .map((r) => r.slice(0, 5).join(' '))
              .join(' / ')
          : s.text.join(''),
        100,
      );
      const role: Reference['role'] = s.data
        ? s.data.kind === 'table'
          ? 'table'
          : 'chart'
        : s.picture || s.image
          ? 'picture'
          : sample
            ? 'body'
            : 'shape';
      const ref: Reference = { role, bounds, sample: sample || undefined, style };
      return { id: s.id, ref, style, sample };
    });
  const texts = objects.filter((o) => o.ref.role === 'body');
  const heading = texts
    .filter((o) => (o.ref.bounds?.[1] ?? 0) < 40 && !/^[\d\s./%-]+$/.test(o.sample))
    .sort((a, b) => (b.style.size ?? 0) - (a.style.size ?? 0))[0];
  if (heading) heading.ref.role = 'title';
  const body = texts.find((o) => o !== heading);
  const labels = new Set<string>();
  for (const { sample } of objects) {
    if (labels.size >= 16) break;
    const label = sample.split(/[：:，,。；;|·]/, 1)[0]!.trim();
    if (label.length >= 2 && label.length <= 20 && /\p{L}/u.test(label)) labels.add(label);
  }
  const summary: Summary = {
    terms: [...labels],
    title: excerpt(heading?.sample ?? '', 60),
    summary: excerpt(
      objects
        .filter((o) => o !== heading && o.sample)
        .slice(0, 6)
        .map((o) => o.sample)
        .join(' · '),
      150,
    ),
    palette: frequent(
      objects.flatMap((o) => [o.style.color, o.style.fill]),
      5,
    ),
    heading: heading?.style,
    body: body?.style,
  };
  return { objects, summary };
}

function representative(styles: (Style | undefined)[], fallback?: string): Style | undefined {
  const present = styles.filter((s) => s !== undefined);
  const signature = frequent(
    present.map((s) => JSON.stringify(s)),
    1,
  )[0];
  const style: Style = signature ? JSON.parse(signature) : {};
  if (!style.font && fallback) style.font = fallback;
  return Object.keys(style).length ? style : undefined;
}

export function presentationProfile(
  history: EditHistory,
  slide: Box,
  loaded: (path: string) => SlideState | undefined,
  hidden: Set<string>,
) {
  // The page map is immutable per edit. Reordering only changes the sequence,
  // and undo/redo automatically selects the matching cached version.
  const originals = new Map<string, Summary>();
  const revisions = new WeakMap<SlideState, Summary>();
  function index(path: string, source: SlideState) {
    if (!hidden.has(path) && !originals.has(path))
      originals.set(path, describe([...source.values()], slide).summary);
  }
  function read(path: string) {
    if (hidden.has(path)) return;
    const changes = history.state.get(path);
    if (!changes) return originals.get(path);
    const cached = revisions.get(changes);
    if (cached) return cached;
    const source = loaded(path);
    if (!source) return;
    const combined = new Map([...source, ...changes]);
    for (const id of changes.removed ?? []) combined.delete(id);
    const summary = describe([...combined.values()], slide).summary;
    revisions.set(changes, summary);
    return summary;
  }
  function enrich(
    context: InlineContext,
    mode: ReferenceMode,
    current: number,
    items: Shape[],
    background?: string,
    theme?: Theme,
  ) {
    const { objects, summary } = describe(items, slide);
    const pages = history.pages;
    const rows: Summary[] = [];
    const sections: Section[] = [];
    const detailed = mode === 'summary' || mode === 'previous' || mode === 'next';
    for (const [i, path] of pages.entries()) {
      const row = i === current ? summary : read(path);
      if (!row) continue;
      rows.push(row);
      if (mode === 'direct' || mode === 'style' || i === current || (!row.title && !row.summary))
        continue;
      if ((mode === 'previous' && i > current) || (mode === 'next' && i < current)) continue;
      sections.push({
        page: i + 1,
        title: row.title || excerpt(row.summary, 50),
        summary: detailed && row.title && row.summary ? row.summary : undefined,
      });
    }
    const selected = new Set(context.items.map((o) => o.id));
    const active = objects.filter((o) => selected.has(o.id));
    const targets = context.items.map((item) => {
      const ref = active.find((o) => o.id === item.id)?.ref;
      return { role: ref?.role ?? ('shape' as const), bounds: ref?.bounds };
    });
    const related = objects.filter((o) => !selected.has(o.id));
    const scheme = ['accent1', 'accent2', 'accent3', 'dk1', 'lt1'].map((k) =>
      color(theme?.colorScheme.get(k)),
    );
    const palette = [
      ...new Set([
        ...frequent(
          rows.flatMap((r) => r.palette),
          6,
        ),
        ...scheme.filter((v) => v !== undefined),
      ]),
    ].slice(0, 8);
    const page = current + 1;
    const outline = referenceSections(sections, page, mode);
    const terms =
      mode === 'style' || mode === 'direct'
        ? []
        : frequent(
            rows.flatMap((r) => r.terms),
            8,
            2,
          );
    return withDocument(
      context,
      {
        page,
        pages: pages.length,
        background: color(background),
        palette,
        terms: terms.length ? terms : undefined,
        title: representative(
          rows.map((r) => r.heading),
          font(theme?.majorFont.ea) || font(theme?.majorFont.latin),
        ),
        body: representative(
          rows.map((r) => r.body),
          font(theme?.minorFont.ea) || font(theme?.minorFont.latin),
        ),
        targets,
        outline,
        nearby:
          mode === 'direct'
            ? undefined
            : related.slice(0, 16).map(({ ref }) => ({
                ...ref,
                sample: mode === 'style' ? undefined : ref.sample && excerpt(ref.sample, 60),
                style: mode === 'style' ? ref.style : undefined,
              })),
      },
      mode,
    );
  }
  return { index, enrich };
}

export function preparePresentation(
  history: EditHistory,
  slide: Box,
  loaded: (path: string) => SlideState | undefined,
  presentation: ReturnType<typeof buildPresentation>,
  slides: Map<string, string>,
) {
  const hidden = new Set(presentation.slides.filter((s) => s.hidden).map((s) => s.slidePath));
  const profile = presentationProfile(history, slide, loaded, hidden);
  const queue = presentation.slides.filter((s) => !s.hidden);
  let next = 0,
    idle = 0;
  function schedule() {
    if (next >= queue.length) return;
    idle = requestIdleCallback(() => {
      const path = queue[next++]!.slidePath;
      try {
        const source = loaded(path) ?? referenceSlide(slides.get(path) ?? '');
        if (source) profile.index(path, source);
      } catch {
        /* Unsupported slides cannot block editing the rest of the deck. */
      }
      schedule();
    });
  }
  schedule();
  const layouts = new Map(presentation.slides.map((s) => [s.slidePath, s.layoutIndex]));
  return {
    index: profile.index,
    context(
      context: InlineContext,
      mode: ReferenceMode,
      current: number,
      items: Shape[],
      background?: string,
    ) {
      const layout = layouts.get(history.pages[current]!);
      const master = layout && presentation.layoutToMaster.get(layout);
      const key = master && presentation.masterToTheme.get(master);
      const theme =
        (key ? presentation.themes.get(key) : undefined) ??
        presentation.themes.values().next().value;
      return profile.enrich(context, mode, current, items, background, theme);
    },
    dispose: () => cancelIdleCallback(idle),
  };
}
