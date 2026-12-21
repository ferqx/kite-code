const ALPHA_LEVELS = [0, 20, 38, 57, 75, 92];
const MAX_TAIL_GRAPHEMES = 48;
const TAIL_DURATION_MS = 120;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const ACTIVE_TEXT = 'streaming-markdown-text';

type TextRange = { node: Text; start: number; end: number };
type Glyph = TextRange & { addedAt: number };
type PaintedRange = TextRange & { range: StaticRange };
type Paint = {
  levels: Highlight[];
  registry: HighlightRegistry;
  users: number;
};

const documentPaint = new WeakMap<Document, Paint>();

function acquirePaint(document: Document, view: Window & typeof globalThis) {
  let paint = documentPaint.get(document);
  if (!paint) {
    const style = document.createElement('style');
    // Highlight color inheritance can resolve currentColor through a lower
    // highlight layer. Use the originating Markdown element's color token.
    style.textContent = ALPHA_LEVELS.map(
      (alpha, index) =>
        `:where(.${ACTIVE_TEXT})::highlight(kite-reveal-${index}){color:color-mix(in srgb,var(--markdown-text-color,currentColor) ${alpha}%,transparent)}`,
    ).join('\n');
    document.head.append(style);
    paint = {
      levels: ALPHA_LEVELS.map(() => new view.Highlight()),
      registry: view.CSS.highlights,
      users: 0,
    };
    documentPaint.set(document, paint);
  }
  if (paint.users++ === 0)
    for (const [index, highlight] of paint.levels.entries())
      paint.registry.set(`kite-reveal-${index}`, highlight);
  return paint;
}

export function isGraphemeBoundary(text: string, offset: number) {
  return offset === text.length || graphemes.segment(text).containing(offset)?.index === offset;
}

/** One advancing paint tail per reply, over its existing continuous Text nodes. */
export class StreamingTextReveal {
  private pending: TextRange[] = [];
  private queued = false;
  private glyphs: Glyph[] = [];
  private front = 0;
  private end = 0;
  private anchor = 0;
  private started = 0;
  private frame?: number;
  private view?: Window & typeof globalThis;
  private motion?: MediaQueryList;
  private paint?: Paint;
  private painted?: PaintedRange[][];
  private origins?: Set<HTMLElement>;

  append(node: Text, from: number) {
    if (from >= node.length) return;
    this.pending.push({ node, start: from, end: node.length });
    if (this.queued) return;
    this.queued = true;
    // All inline nodes in the commit contribute in document order before paint.
    queueMicrotask(this.flush);
  }

  invalidate(node: Text) {
    this.pending = this.pending.filter((part) => part.node !== node);
    if (this.glyphs.some((part) => part.node === node)) this.stop();
  }

  finishAppend() {
    if (!this.pending.length && this.paint) this.stop();
  }

  clear = () => {
    this.pending = [];
    this.stop();
  };

  private stop() {
    if (this.frame !== undefined) this.view?.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    if (this.paint && this.painted) {
      const { paint } = this;
      for (const [index, ranges] of this.painted.entries()) {
        for (const { range } of ranges) paint.levels[index]!.delete(range);
        ranges.length = 0;
      }
      if (--paint.users === 0)
        for (const index of paint.levels.keys()) paint.registry.delete(`kite-reveal-${index}`);
      this.paint = undefined;
    }
    for (const origin of this.origins ?? []) origin.classList.remove(ACTIVE_TEXT);
    this.origins = undefined;
    this.motion?.removeEventListener('change', this.onMotionChange);
    this.view?.document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.motion = undefined;
    this.view = undefined;
    this.glyphs = [];
    this.front = this.end = this.anchor = 0;
  }

  private onMotionChange = () => {
    if (this.motion?.matches) this.clear();
  };

  private onVisibilityChange = () => {
    if (this.view?.document.hidden) this.clear();
  };

  private flush = () => {
    this.queued = false;
    const pending = this.pending;
    this.pending = [];
    const last = pending.at(-1)?.node;
    const document = last?.ownerDocument;
    const view = document?.defaultView;
    if (!document || !view) return;
    const motion = this.motion ?? view.matchMedia?.(MOTION_QUERY);
    if (
      !view.CSS?.highlights ||
      !view.Highlight ||
      !view.StaticRange ||
      !view.requestAnimationFrame ||
      motion?.matches ||
      document.hidden ||
      !last?.isConnected ||
      last.parentElement?.closest('[hidden]')
    ) {
      this.stop();
      return;
    }

    const now = view.performance.now();
    const eligible: Glyph[] = [];
    // Search backwards so a burst never allocates one object per received glyph.
    for (
      let index = pending.length - 1;
      index >= 0 && eligible.length < MAX_TAIL_GRAPHEMES;
      index--
    ) {
      const { node, start, end } = pending[index]!;
      if (!node.isConnected || end > node.length || node.parentElement?.closest('[hidden]'))
        continue;
      const segments = graphemes.segment(node.data);
      for (let offset = end; offset > start && eligible.length < MAX_TAIL_GRAPHEMES; ) {
        const part = segments.containing(offset - 1)!;
        if (part.index < start || part.index + part.segment.length !== offset) break;
        eligible.push({ node, start: part.index, end: offset, addedAt: now });
        offset = part.index;
      }
    }
    if (!eligible.length) return;
    if (!this.paint) {
      this.view = view;
      this.motion = motion;
      this.motion?.addEventListener('change', this.onMotionChange);
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.paint = acquirePaint(document, view);
      this.painted ??= ALPHA_LEVELS.map(() => []);
    }
    this.advance(now);
    // Keep the current position, then extend the target. An arriving batch
    // cannot make an existing glyph dimmer or restart its deadline.
    this.anchor = this.front;
    this.started = now;
    this.end += eligible.length;
    this.glyphs = this.glyphs.concat(eligible.reverse()).slice(-MAX_TAIL_GRAPHEMES);
    this.advance(now);
    this.draw(now);
  };

  private advance(now: number) {
    const first = this.end - this.glyphs.length;
    this.front = Math.max(
      this.front,
      first,
      this.anchor + (this.end - this.anchor) * Math.min(1, (now - this.started) / TAIL_DURATION_MS),
    );
    let retired = 0;
    for (const glyph of this.glyphs) {
      const index = first + retired;
      if (index + 1 > this.front && now - glyph.addedAt < TAIL_DURATION_MS) break;
      if (now - glyph.addedAt >= TAIL_DURATION_MS) this.front = Math.max(this.front, index + 1);
      retired++;
    }
    if (retired) this.glyphs.splice(0, retired);
  }

  private tick = () => {
    this.frame = undefined;
    const last = this.glyphs.at(-1)?.node;
    if (!last?.isConnected || last.parentElement?.closest('[hidden]')) {
      this.clear();
      return;
    }
    // rAF's timestamp can precede a commit in the same frame. Sample the
    // same monotonic clock used to install the ranges so age never reverses.
    const now = this.view!.performance.now();
    this.advance(now);
    this.draw(now);
  };

  private draw(now: number) {
    if (!this.glyphs.length) {
      this.stop();
      return;
    }

    const view = this.view!;
    const painted = this.painted!;
    const levels: TextRange[][] = ALPHA_LEVELS.map(() => []);
    const origins = new Set<HTMLElement>();
    const first = this.end - this.glyphs.length;
    let previousNode: Text | undefined;
    for (const [offset, glyph] of this.glyphs.entries()) {
      if (glyph.node !== previousNode) {
        const origin = glyph.node.parentElement;
        if (origin) origins.add(origin);
        previousNode = glyph.node;
      }
      // A fixed midpoint makes an isolated glyph start half opaque. Advance
      // within its own cell while keeping a single ordered tail across batches.
      const age = Math.max(0, now - glyph.addedAt) / TAIL_DURATION_MS;
      const later = this.end - first - offset - 1;
      const relative = (later + age) / Math.max(1, this.end - this.front);
      const index = Math.min(ALPHA_LEVELS.length - 1, Math.floor(relative * ALPHA_LEVELS.length));
      const ranges = levels[index]!;
      const last = ranges.at(-1);
      if (last?.node === glyph.node && last.end === glyph.start) last.end = glyph.end;
      else ranges.push({ node: glyph.node, start: glyph.start, end: glyph.end });
    }

    // Matching the highlight pseudos on every Markdown span makes style
    // recalculation revisit settled text. Scope the rules to the active tail.
    for (const origin of origins) {
      if (!this.origins?.has(origin)) origin.classList.add(ACTIVE_TEXT);
    }
    for (const origin of this.origins ?? []) {
      if (!origins.has(origin)) origin.classList.remove(ACTIVE_TEXT);
    }
    this.origins = origins;

    for (const [index, ranges] of levels.entries()) {
      const highlight = this.paint!.levels[index]!;
      const previous = painted[index]!;
      painted[index] = ranges.map(({ node, start, end }, offset) => {
        const old = previous[offset];
        if (old?.node === node && old.start === start && old.end === end) return old;
        const range = new view.StaticRange({
          startContainer: node,
          startOffset: start,
          endContainer: node,
          endOffset: end,
        });
        highlight.add(range);
        return { node, start, end, range };
      });
      for (const [offset, old] of previous.entries()) {
        if (painted[index]![offset] !== old) highlight.delete(old.range);
      }
    }
    this.frame ??= view.requestAnimationFrame(this.tick);
  }
}
