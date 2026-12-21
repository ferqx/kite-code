import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
export async function measureGrowth(browser: Browser, url: string) {
  for (const [kind, size, latency = 10, interrupt = false] of [
    ['tools', 9],
    ['refresh', 9],
    ['prose', 560],
    ['turns', 600],
    ['turns', 2000],
    ['turns', 2000, 350],
    ['turns', 2000, 350, true],
    ['tools', 9, 350],
    ['prose', 560, 350],
    ['legacy', 2000],
  ] as const) {
    if (process.argv.includes('--legacy-only') && kind !== 'legacy') continue;
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, locale: 'zh-CN' });

    page.setDefaultTimeout(9000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(
      url + '?turns=' + (kind === 'legacy' ? size : 3) + '&latency=' + latency + '&mode=' + kind,
    );
    const small = page.getByRole('button', { name: 'Small target', exact: true }),
      large = page.getByRole('button', { name: 'Large history', exact: true });
    await small.click();
    await page.waitForFunction(() => window.initialRenderFixture.stage() === 3);
    if (kind !== 'legacy') {
      await large.click();
      await page.waitForFunction(
        () =>
          window.initialRenderFixture.stage() === 1 || window.initialRenderFixture.stage() === 2,
      );
      await page.evaluate(() => window.initialRenderFixture.beginStream());
      await page.waitForFunction(() =>
        document
          .querySelector('[data-message-id="m-large-3"]')
          ?.textContent?.includes('FIXTURE-VERSION-2'),
      );
      await small.click();
      await page.waitForFunction(() => window.initialRenderFixture.stage() === 3);
      await page.evaluate(
        async ({ kind, size }) => {
          for (let k = 1; k <= 20; k++) {
            window.initialRenderFixture.background(
              kind,
              k,
              kind === 'turns' ? Math.ceil((size * k) / 20) : size,
            );
            await new Promise((r) => setTimeout(r, 40));
          }
        },
        { kind, size },
      );
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const cpu = async () =>
      Object.fromEntries(
        (await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value * 1000]),
      );
    const trace = process.argv.includes('--layout') && kind !== 'legacy' && !interrupt;
    const layouts: { ts: number; dur: number }[] = [];
    if (trace) {
      cdp.on('Tracing.dataCollected', ({ value }) => {
        for (const event of value)
          if (event.name === 'Layout' && event.dur)
            layouts.push({ ts: Number(event.ts), dur: Number(event.dur) });
      });
      await cdp.send('Tracing.start', {
        categories: 'devtools.timeline',
        transferMode: 'ReportEvents',
      });
    }
    const before = await cpu();
    if (kind === 'legacy') {
      const queue: number[] = [];
      for (let i = 0; i < 20; i++) {
        if (i) {
          await page.reload();
          await small.click();
          await page.waitForFunction(() => window.initialRenderFixture.stage() === 3);
        }
        const a = await large.boundingBox(),
          b = await small.boundingBox();
        assert.ok(a && b);
        await page.mouse.click(a.x + 30, a.y + 10);
        await page.waitForTimeout(40);
        await page.mouse.click(b.x + 30, b.y + 10);
        await page.waitForFunction(() => window.initialRenderFixture.stage() === 3);
        const click = await page.evaluate(() => window.initialRenderFixture.clicks.at(-1)!);
        assert.ok(click.trusted && click.target === 'Small target');
        queue.push(click.processedAt - click.at);
      }
      queue.sort((a, b) => a - b);
      console.log(JSON.stringify({ kind, queue, p50: queue[9], p95: queue[18] }));
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    } else {
      await page.evaluate(() => window.initialRenderFixture.begin());
      await large.click();
      if (interrupt) {
        await page.waitForTimeout(40);
        await small.click();
        await page.waitForFunction(() => window.initialRenderFixture.stage() === 3);
        await page.waitForTimeout(latency + 150);
        const state = await page.evaluate(() => window.initialRenderFixture.end());
        const click = state.clicks.at(-1)!;
        assert.ok(
          state.frames.every((frame) => !frame.loader && (frame.stage === 3 || frame.frozenSource)),
        );
        const settled = state.frames.findIndex(
          (frame) => frame.at >= click.processedAt && frame.stage === 3,
        );
        assert.ok(settled >= 0 && state.frames.slice(settled).every((frame) => frame.stage === 3));
        assert.deepEqual(errors, []);
        console.log(
          JSON.stringify({
            kind,
            interrupt,
            latency,
            frames: state.frames.length - settled,
            queue: click.processedAt - click.at,
          }),
        );
        await page.close();
        continue;
      }
      if (kind === 'turns' && latency === 350) {
        // Append after the service has captured its window but before it delivers it.
        await page.waitForFunction(() =>
          window.initialRenderFixture.events.some(
            (e) => e.kind === 'window-start' && e.version === 22,
          ),
        );
        await page.evaluate(() => window.initialRenderFixture.tickBackground(0));
      }
      await page.waitForFunction(() =>
        document.querySelector('.conversation-viewport')?.textContent?.includes('BG-20'),
      );
      await page.waitForTimeout(450);
      const handoff = await page.evaluate(() => {
        const f = window.initialRenderFixture,
          click = f.clicks.at(-1)!;
        const frames = f.frames.filter((frame) => frame.at >= click.processedAt);
        const latest = f.currentVersion();
        const first = frames.findIndex((frame) => frame.stage === 1 && frame.domVersion === latest);
        const positions = frames.slice(first).map((frame) => frame.tailBottom);
        return {
          firstMs: first < 0 ? null : frames[first]!.at - click.at,
          stale: frames.filter((frame) => frame.stage === 1 && frame.domVersion < latest).length,
          lost: first < 0 ? 0 : frames.slice(first).filter((frame) => frame.stage !== 1).length,
          loader: frames.filter((frame) => frame.loader).length,
          blank: frames.filter((frame) => frame.stage === 0 && !frame.frozenSource).length,
          distance: Math.max(...frames.map((frame) => frame.bottomGap)),
          drift: Math.max(...positions) - Math.min(...positions),
          longTasks: f.longTasks.map((t) => t.duration),
          draft: document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')?.value,
        };
      });
      console.log(JSON.stringify({ kind, size, latency, handoff }));
      assert.equal(handoff.loader + handoff.blank, 0);
      assert.ok(handoff.distance <= 1 && handoff.drift <= 1);
      assert.equal(handoff.draft, 'Draft large');
      assert.ok(handoff.firstMs !== null && handoff.stale === 0 && handoff.lost === 0);
      if (kind === 'tools' || kind === 'refresh') {
        await page.locator('.conversation-trace-trigger').last().click();
        await page.locator('.shell-activity button').last().click();
        await page.locator('.shell-output').last().waitFor();
        await page.waitForTimeout(400);
      }
    }
    const start = await cpu();
    const data = await page.evaluate(async (count) => {
      const f = window.initialRenderFixture,
        m = f.metrics;
      const previous = { ...m };
      const started = performance.timeOrigin + performance.now();
      const shell = document.querySelector('.shell-output');
      const anchor = shell?.getBoundingClientRect().top;
      let drift = 0;
      const draft = document.querySelector('textarea.prompt-editor');
      const prop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
      Object.defineProperty(Element.prototype, 'scrollTop', {
        ...prop,
        set(v) {
          m.writes++;
          prop.set!.call(this, v);
        },
      });
      m.active = true;
      const frames: number[] = [],
        updates: number[] = [];
      let last = performance.now();
      const frame = () => {
        const t = performance.now();
        if (shell && anchor !== undefined)
          drift = Math.max(drift, Math.abs(shell.getBoundingClientRect().top - anchor));
        frames.push(t - last);
        last = t;
        if (m.active) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      for (let i = 1; i <= count; i++) {
        const t = performance.now();
        await new Promise<void>((resolve, reject) => {
          const viewport = document.querySelector('.conversation-viewport')!;
          const timer = setTimeout(() => {
            observer.disconnect();
            reject(Error('missing delta ' + i));
          }, 3000);
          const observer = new MutationObserver(() => {
            if (!viewport.textContent?.includes('DELTA-' + i)) return;
            clearTimeout(timer);
            observer.disconnect();
            resolve();
          });
          observer.observe(viewport, { childList: true, characterData: true, subtree: true });
          f.tickBackground(i);
        });
        updates.push(performance.now() - t);
        await new Promise((r) => setTimeout(r, 80));
      }
      m.active = false;
      return {
        previous,
        drift,
        stable: (!shell || shell.isConnected) && draft?.isConnected,
        longTasks: f
          .end()
          .longTasks.filter((t) => t.at >= started)
          .map((t) => t.duration),
        frames,
        updates,
        delta: Object.fromEntries(
          Object.entries(m).map(([k, v]) => [k, Number(v) - Number(previous[k as keyof typeof m])]),
        ),
        clicks: f.clicks.slice(-2),
      };
    }, 20);
    const end = await cpu();
    const stats = (values: number[]) =>
      [0.5, 0.95, 1].map((q) => values.sort((a, b) => a - b)[Math.ceil(q * values.length) - 1]);
    if (trace) {
      const complete = new Promise<void>((resolve) =>
        cdp.once('Tracing.tracingComplete', () => resolve()),
      );
      await cdp.send('Tracing.end');
      await complete;
      const split = start.Timestamp! * 1000;
      console.log(
        JSON.stringify({
          kind,
          size,
          latency,
          layoutHandoff: stats(layouts.filter((e) => e.ts < split).map((e) => e.dur / 1000)),
          layoutAppend: stats(layouts.filter((e) => e.ts >= split).map((e) => e.dur / 1000)),
        }),
      );
    }
    console.log(
      JSON.stringify({
        kind,
        size,
        latency,
        drift: data.drift,
        longTasks: data.longTasks,
        frames: stats(data.frames),
        updates: stats(data.updates),
        longFrames: data.frames.filter((v) => v > 50).length,
        delta: data.delta,
        initial: data.previous,
        clicks: data.clicks,
        ms: ['TaskDuration', 'LayoutDuration', 'ScriptDuration'].map((k) => [
          k,
          start[k]! - before[k]!,
          end[k]! - start[k]!,
        ]),
      }),
    );
    if (kind === 'tools' || kind === 'refresh') {
      assert.ok(data.stable && data.drift <= 1);
      assert.ok(data.previous.toolProjection && data.previous.uiProjection);
      assert.ok(data.previous.render && data.previous.mount && data.previous.projection);
      for (const key of [
        'mount',
        'render',
        'projection',
        'uiProjection',
        'toolProjection',
        'child',
        'reads',
        'detailReads',
      ])
        assert.equal(data.delta[key], 0, key);
      await page.locator('.shell-output').last().waitFor();
    }
    await page.evaluate(() => window.initialRenderFixture.stream(21, true));
    await page.waitForFunction(() =>
      document
        .querySelector('.conversation-viewport')
        ?.textContent?.includes('STREAM-STEP-21-COMPLETE'),
    );
    const final = await page.evaluate(
      () => document.querySelector('.conversation-viewport')!.textContent!,
    );
    assert.equal(final.split('DELTA-20').length, 2);
    assert.deepEqual(errors, []);
    await page.close();
  }
}
