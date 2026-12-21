import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
export async function measureGrowth(browser: Browser, url: string) {
  for (const [kind, size] of [
    ['tools', 9],
    ['refresh', 9],
    ['prose', 560],
    ['turns', 600],
    ['turns', 2000],
    ['legacy', 2000],
  ] as const) {
    if (process.argv.includes('--legacy-only') && kind !== 'legacy') continue;
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, locale: 'zh-CN' });

    page.setDefaultTimeout(9000);
    page.on('pageerror', (e) => console.error(e));
    await page.goto(url + '?turns=' + (kind === 'legacy' ? size : 3) + '&latency=10&mode=' + kind);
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
      await page.close();
      continue;
    } else {
      await large.click();
      await page.waitForFunction(() =>
        document.querySelector('.conversation-viewport')?.textContent?.includes('BG-20'),
      );
      await page.waitForTimeout(450);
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
    console.log(
      JSON.stringify({
        kind,
        size,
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
      assert.ok(data.previous.render && data.previous.mount && data.previous.projection);
      for (const key of ['mount', 'render', 'projection', 'child', 'reads'])
        assert.equal(data.delta[key], 0, key);
      await page.locator('.shell-output').last().waitFor();
    }
    await page.close();
  }
}
