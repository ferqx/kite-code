import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import type {} from './render-performance-browser.fixture';

const phrase = '春夏秋冬阅读流畅，真实窗口逐帧观察，字距和换行保持自然。';
const repeat = (count: number, text: string, wait: number) =>
  Array.from({ length: count }, () => ({ text, wait }));
const scenarios = [
  { name: 'slow', pieces: repeat(5, '慢速', 230) },
  {
    name: 'fast',
    pieces: repeat(30, phrase.repeat(2).slice(0, 48), 24),
  },
  {
    name: 'pause-burst',
    pieces: [
      ...repeat(4, '稳步追加', 56),
      { text: phrase.repeat(12), wait: 520 },
      ...repeat(6, '后续文字继续', 35),
    ],
  },
  {
    name: 'wrapped-markdown',
    pieces: repeat(8, `${phrase}**加粗**[彩色链接](https://example.com)🙂`, 65),
  },
];

export async function auditStreamingTail(
  page: Page,
  artifact: string,
  label: string,
  baseline: boolean,
) {
  const client = await page.context().newCDPSession(page);
  await client.send('Performance.enable');
  const rendererMetrics = async () => {
    const { metrics } = await client.send('Performance.getMetrics');
    return new Map(metrics.map(({ name, value }) => [name, value]));
  };
  try {
    return {
      quality: await run(true),
      performance: [await run(false), await run(false), await run(false)],
    };
  } finally {
    await client.detach();
  }

  async function run(quality: boolean) {
    const cases = [];
    for (const scenario of scenarios) {
      // Use a new paragraph in the same running reply and wait for the preceding tail to retire.
      const marker = `阶段 ${scenario.name}。`;
      await page.evaluate(
        (marker) => window.renderPerformanceFixture.append(`\n\n${marker}`),
        marker,
      );
      await page.waitForFunction(
        (marker) => document.querySelector('.conversation-viewport')?.textContent?.includes(marker),
        marker,
      );
      await page.waitForTimeout(450);
      const recording =
        quality && !baseline && label.startsWith('800-') && scenario.name === 'wrapped-markdown'
          ? await recordFrames(page)
          : undefined;
      const before = quality ? undefined : await rendererMetrics();
      const result = await page
        .evaluate(
          async ({ quality, pieces, marker }) => {
            const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
            const registry = CSS.highlights;
            const oldSet = registry.set.bind(registry);
            const oldAdd = Highlight.prototype.add;
            let registryWrites = 0;
            let rangeWrites = 0;
            let peakHighlights = 0;
            const isReveal = (name: string) => name.startsWith('kite-reveal-');
            registry.set = (name, ranges) => {
              const result = oldSet(name, ranges);
              if (isReveal(name)) {
                registryWrites++;
                rangeWrites += ranges.size;
                peakHighlights = Math.max(peakHighlights, registry.size);
              }
              return result;
            };
            Highlight.prototype.add = function (range) {
              rangeWrites++;
              return oldAdd.call(this, range);
            };

            const paragraph = [
              ...document.querySelectorAll('.conversation-viewport .typeset-chat p'),
            ].find((node) => node.textContent === marker)!;
            const viewport = paragraph.closest<HTMLElement>('.conversation-viewport')!;
            const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
            const frames: {
              at: number;
              count: number;
              active: number;
              top: number;
              bottom: number;
              runs?: { count: number; opacity: number }[];
              lines?: number;
              tailLines?: number;
              hinted?: number;
              scopedOrigins?: number;
              paintedOrigins?: number;
              coloredLink?: boolean;
              wrongColor?: boolean;
            }[] = [];
            const issued: { at: number; size: number }[] = [];
            const trackedLongTasks: PerformanceEntry[] = [];
            const trackLongTasks = new PerformanceObserver((list) => {
              trackedLongTasks.push(...list.getEntries());
            });
            trackLongTasks.observe({ type: 'longtask' });
            const colorProbe = document.createElement('span');
            if (quality) document.body.append(colorProbe);

            let frame = 0;
            let sampling = true;
            const started = performance.now();
            const sample = (at: number) => {
              if (!sampling) return;
              const values: (typeof frames)[number] = {
                at: at - started,
                count: quality ? (paragraph.textContent?.length ?? 0) : 0,
                active: quality ? registry.size : 0,
                top: quality ? viewport.scrollTop : 0,
                bottom: quality
                  ? viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
                  : 0,
              };
              if (quality) {
                let coloredLink = false;
                let wrongColor = false;
                const tailLines = new Set<number>();
                const paintedOrigins = new Set<Element>();
                const ranges = new Map<Node, { start: number; end: number; opacity: number }[]>();
                for (const [name, highlight] of registry) {
                  if (!isReveal(name)) continue;
                  const styles = new Map<Element, string>();
                  for (const range of highlight) {
                    if (!paragraph.contains(range.startContainer)) continue;
                    const origin = range.startContainer.parentElement!;
                    paintedOrigins.add(origin);
                    const color =
                      styles.get(origin) ?? getComputedStyle(origin, `::highlight(${name})`).color;
                    const alpha =
                      color.match(/\/\s*([\d.]+)\s*\)$/) ??
                      color.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/);
                    const opacity = alpha ? Number(alpha[1]) : 1;
                    if (opacity > 0 && opacity < 1 && !styles.has(origin)) {
                      colorProbe.style.color = `color-mix(in srgb, ${getComputedStyle(origin).color} ${100 * opacity}%, transparent)`;
                      coloredLink ||= !!origin.closest('a');
                      wrongColor ||= color !== getComputedStyle(colorProbe).color;
                    }
                    styles.set(origin, color);
                    const nodeRanges = ranges.get(range.startContainer) ?? [];
                    nodeRanges.push({
                      start: range.startOffset,
                      end: range.endOffset,
                      opacity,
                    });
                    ranges.set(range.startContainer, nodeRanges);
                    if (opacity < 1) {
                      const box = document.createRange();
                      box.setStart(range.startContainer, range.startOffset);
                      box.setEnd(range.endContainer, range.endOffset);
                      for (const rect of box.getClientRects()) tailLines.add(Math.round(rect.top));
                    }
                  }
                }
                const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
                const runs: NonNullable<typeof values.runs> = [];
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                  const text = (node as Text).data;
                  const nodeRanges = ranges.get(node) ?? [];
                  for (const part of segmenter.segment(text)) {
                    const paint = nodeRanges.find(
                      (range) => range.start <= part.index && part.index < range.end,
                    );
                    const opacity = paint?.opacity ?? 1;
                    const tail = runs.at(-1);
                    if (tail?.opacity === opacity) tail.count++;
                    else runs.push({ count: 1, opacity });
                  }
                }
                values.runs = runs;
                values.hinted = [...ranges.values()].reduce((sum, parts) => sum + parts.length, 0);
                values.scopedOrigins = viewport.querySelectorAll('.streaming-markdown-text').length;
                values.paintedOrigins = paintedOrigins.size;
                values.coloredLink = coloredLink;
                values.wrongColor = wrongColor;
                values.tailLines = tailLines.size;
                const range = document.createRange();
                range.selectNodeContents(paragraph);
                values.lines = new Set(
                  [...range.getClientRects()].map((rect) => Math.round(rect.top)),
                ).size;
              }
              frames.push(values);
              frame = requestAnimationFrame(quality ? afterPaint : sample);
            };
            // Sampling at the following task sees the animation's ranges and ResizeObserver
            // results for that frame, independently of callback registration order.
            const afterPaint = (at: number) => setTimeout(() => sample(at), 0);
            frame = requestAnimationFrame(quality ? afterPaint : sample);
            for (const { text, wait } of pieces) {
              await delay(wait);
              issued.push({ at: performance.now() - started, size: text.length });
              window.renderPerformanceFixture.append(text);
            }
            await delay(470);
            sampling = false;
            cancelAnimationFrame(frame);
            trackedLongTasks.push(...trackLongTasks.takeRecords());
            trackLongTasks.disconnect();
            colorProbe.remove();
            registry.set = oldSet;
            Highlight.prototype.add = oldAdd;
            return {
              registryWrites,
              rangeWrites,
              peakHighlights,
              frames,
              issued,
              longTasks: trackedLongTasks.map(({ startTime, duration }) => ({
                at: startTime - started,
                duration,
              })),
              text: paragraph.textContent ?? '',
              visibleText: viewport.textContent?.includes(marker),
              reading: !!viewport.querySelector('[aria-busy="true"]'),
              remainingHighlights: registry.size,
            };
          },
          { quality, pieces: scenario.pieces, marker },
        )
        .finally(async () => {
          if (recording) await recording(path.join(artifact, `${label}-active-frames`));
        });
      const expected =
        marker +
        scenario.pieces
          .map(({ text }) => text.replace(/\*\*/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))
          .join('');
      assert.equal(result.text, expected);
      assert.equal(result.visibleText, true);
      assert.equal(result.reading, false);
      assert.equal(result.remainingHighlights, 0, 'tail did not settle after a pause');
      if (quality) {
        const expanded = result.frames.map(({ runs }) =>
          runs!.flatMap(({ opacity, count }) => Array<number>(count).fill(opacity)),
        );
        const overtake = expanded.filter((alpha) =>
          alpha.some((value, index) => index > 0 && value > alpha[index - 1]! + 0.001),
        ).length;
        const darkened = expanded.filter(
          (alpha, index) =>
            index > 0 && expanded[index - 1]!.some((old, glyph) => alpha[glyph]! < old - 0.001),
        ).length;
        const disjoint = expanded.filter((alpha) => {
          const dim = alpha.findIndex((opacity) => opacity < 1);
          return dim >= 0 && alpha.slice(dim).some((opacity) => opacity === 1);
        }).length;
        assert.ok(
          result.frames.some(({ runs }) => runs!.some(({ opacity }) => opacity > 0 && opacity < 1)),
        );
        assert.ok(
          result.frames.every(({ bottom }) => Math.abs(bottom) <= 1),
          `${label}/${scenario.name}: follow moved off the end`,
        );
        if (scenario.name === 'wrapped-markdown') {
          assert.ok(
            result.frames.some(({ lines }) => lines! >= 4),
            'no cross-line tail scenario',
          );
          assert.ok(
            result.frames.some(({ tailLines }) => tailLines! >= 2),
            'no active fade crossing a line',
          );
          assert.ok(
            result.frames.some(({ coloredLink }) => coloredLink),
            'no live link color observed',
          );
        }
        if (scenario.name === 'pause-burst') {
          const pauseStart = result.issued[3]!.at;
          const burst = result.issued[4]!.at;
          assert.ok(
            result.frames.some(
              ({ at, active }) => at > pauseStart + 240 && at < burst && active === 0,
            ),
          );
          assert.ok(result.frames.some(({ at, active }) => at > burst && active > 0));
        }
        if (!baseline) {
          assert.equal(result.peakHighlights, 6);
          assert.equal(
            overtake,
            0,
            `${scenario.name}: later text brightened ahead of earlier text`,
          );
          assert.equal(darkened, 0, `${scenario.name}: an append dimmed previously visible text`);
          assert.equal(disjoint, 0, `${scenario.name}: more than one visible fade tail`);
          assert.ok(
            result.frames.every(
              ({ scopedOrigins, paintedOrigins }) => scopedOrigins === paintedOrigins,
            ),
            `${scenario.name}: highlight rules matched text outside the active tail`,
          );
          assert.ok(
            result.frames.every(({ wrongColor }) => !wrongColor),
            `${scenario.name}: fade changed the source color`,
          );
        }
        cases.push({ scenario: scenario.name, overtake, darkened, disjoint, ...result });
        await page.screenshot({
          path: path.join(artifact, `${label}-${scenario.name}-settled.png`),
        });
      } else {
        const after = await rendererMetrics();
        const milliseconds = (name: string) => (after.get(name)! - before!.get(name)!) * 1000;
        const intervals = result.frames
          .slice(1)
          .map((frame, index) => frame.at - result.frames[index]!.at);
        intervals.sort((a, b) => a - b);
        cases.push({
          scenario: scenario.name,
          frames: result.frames.length,
          frameP95: intervals[Math.floor(intervals.length * 0.95)],
          longestFrame: intervals.at(-1),
          peakHighlights: result.peakHighlights,
          registryWrites: result.registryWrites,
          rangeWrites: result.rangeWrites,
          rendererTaskMs: milliseconds('TaskDuration'),
          scriptMs: milliseconds('ScriptDuration'),
          styleMs: milliseconds('RecalcStyleDuration'),
          layoutMs: milliseconds('LayoutDuration'),
          longTasks: result.longTasks,
        });
      }
    }
    return cases;
  }
}

async function recordFrames(page: Page) {
  const client = await page.context().newCDPSession(page);
  const frames: Buffer[] = [];
  client.on('Page.screencastFrame', ({ data, sessionId }) => {
    frames.push(Buffer.from(data, 'base64'));
    void client.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await client.send('Page.startScreencast', { format: 'jpeg', quality: 82, everyNthFrame: 2 });
  return async (directory: string) => {
    await client.send('Page.stopScreencast');
    await client.detach();
    await mkdir(directory, { recursive: true });
    await Promise.all(
      frames.map((frame, index) =>
        Bun.write(path.join(directory, `${String(index).padStart(3, '0')}.jpg`), frame),
      ),
    );
  };
}
