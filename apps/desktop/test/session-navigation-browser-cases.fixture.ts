import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type {} from './render-performance-browser.fixture';
import type {} from './session-cache-performance-browser.fixture';

/** A fresh tab running the production renderer with the standalone performance bridge. */
export async function settingsHistory(page: Page, url: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}?turns=60`);
  const select = (id: string) =>
    page.getByRole('button', { name: `Session ${id.toUpperCase()}`, exact: true }).click();
  const ready = (id: string, marker: string) =>
    page.waitForFunction(
      ({ id, marker }) => {
        const row = document.querySelector(`[data-message-id="m-${id}-59"]`);
        return (
          row?.textContent?.includes(marker) &&
          row.closest('fieldset')?.getAttribute('aria-busy') !== 'true'
        );
      },
      { id, marker },
    );
  await select('a');
  await ready('a', 'TAIL-A-0');
  const viewport = page.locator('.conversation-viewport');
  const parked = await viewport.evaluate(async (node) => {
    node.scrollTop = 900;
    let stamp = performance.now();
    let last = '';
    // A newly exposed Markdown block may grow as the browser lays it out.
    // Record the settled manual reading immediately before opening Settings.
    while (performance.now() - stamp < 200) {
      await new Promise(requestAnimationFrame);
      const geometry = `${node.scrollTop}/${node.scrollHeight}`;
      if (geometry !== last) {
        stamp = performance.now();
        last = geometry;
      }
    }
    return node.scrollTop;
  });
  assert.ok(parked > 0);
  const readAnchor = () =>
    viewport.evaluate((node) => {
      const top = node.getBoundingClientRect().top;
      for (const row of node.querySelectorAll<HTMLElement>('[data-conversation-entry-key]')) {
        const bounds = row.getBoundingClientRect();
        if (bounds.bottom > top)
          return { key: row.dataset.conversationEntryKey, offset: bounds.top - top };
      }
      return null;
    });
  const anchor = await readAnchor();
  assert.ok(anchor);
  const original = await viewport.elementHandle();
  assert.ok(original);
  await page.getByRole('button', { name: '打开设置' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible' });
  const before = await page.evaluate(() => window.renderPerformanceFixture.reads().length);
  const markers: string[] = [];
  for (let i = 0; i < 5; i++) {
    const marker = await page.evaluate(() => window.renderPerformanceFixture.stream('a', true));
    markers.push(marker);
    await ready('a', marker);
    assert.deepEqual(await readAnchor(), anchor);
    assert.ok(await dialog.isVisible());
    assert.equal(
      await original.evaluate((node, value) => node.textContent?.includes(value), marker),
      true,
    );
  }
  const liveReads = await page.evaluate(
    (before) => window.renderPerformanceFixture.reads().slice(before),
    before,
  );
  assert.ok(liveReads.length >= markers.length);
  assert.ok(liveReads.every((read) => read.sessionId === 'a' && read.kind !== 'full'));
  assert.ok(liveReads.some((read) => read.count === 1));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await ready('a', markers.at(-1)!);
  const resumed = await original.evaluate((original) => {
    const node = document.querySelector('.conversation-viewport');
    return {
      sameViewport: original === node,
      top: node?.scrollTop,
      text: node?.textContent,
    };
  });
  assert.equal(resumed.sameViewport, true);
  assert.equal(resumed.top, parked);
  assert.deepEqual(await readAnchor(), anchor);
  assert.deepEqual(resumed.text?.match(/TAIL-A-[1-5](?!\d)/g), markers);
  const closeReads = await page.evaluate(
    (offset) => window.renderPerformanceFixture.reads().slice(offset),
    before + liveReads.length,
  );
  assert.deepEqual(closeReads, []);
  await select('b');
  await ready('b', 'TAIL-B-0');
  const last = await page.evaluate(() => window.renderPerformanceFixture.stream('a', true));
  const beforeReturn = await page.evaluate(() => window.renderPerformanceFixture.reads().length);
  assert.equal(await page.locator('[data-message-id="m-a-59"]').count(), 0);
  await select('a');
  await ready('a', last);
  const returnReads = await page.evaluate(
    (before) => window.renderPerformanceFixture.reads().slice(before),
    beforeReturn,
  );
  assert.deepEqual(
    returnReads.map(({ kind, sessionId, count }) => ({ kind, sessionId, count })),
    [{ kind: 'resume', sessionId: 'a', count: 1 }],
  );
  assert.equal(await page.locator('[data-message-id="m-a-59"]').count(), 1);
  assert.equal(
    await original.evaluate(
      (node) => node === document.querySelector('.conversation-viewport') && node.scrollTop,
    ),
    parked,
  );
  await original.dispose();
  assert.deepEqual(await readAnchor(), anchor);
  // Select all after measuring the restored viewport to mount off-screen rows too.
  await page.keyboard.press('ControlOrMeta+A');
  const ids = await viewport
    .locator('.message[data-message-id]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-message-id')));
  assert.deepEqual(ids, Array.from({ length: 60 }, (_, i) => [`u-a-${i}`, `m-a-${i}`]).flat());
  assert.deepEqual(errors, []);
  return {
    parked,
    anchor,
    liveReads,
    closeReads,
    returnReads,
    markers,
    restoredRows: ids.length,
    errors,
  };
}

/** Exercise body notifications and real keyboard input in the same long conversation. */
export async function bodyOnlyHistory(page: Page, url: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}?turns=180`);
  await page.getByRole('button', { name: 'Session A', exact: true }).click();
  const tail = page.locator('[data-message-id="m-a-179"] .typeset');
  await tail.filter({ hasText: 'TAIL-A-0' }).waitFor({ state: 'attached' });
  const editor = page.locator('textarea.prompt-editor');
  await editor.click();
  await editor.press('ControlOrMeta+End');
  const draft = await editor.inputValue();
  const viewport = page.locator('.conversation-viewport');
  await viewport.evaluate(async (node) => {
    node.scrollTop = 1500;
    let settled = performance.now();
    let previous = '';
    while (performance.now() - settled < 200) {
      await new Promise(requestAnimationFrame);
      const geometry = `${node.scrollHeight}/${node.scrollTop}`;
      if (geometry !== previous) {
        previous = geometry;
        settled = performance.now();
      }
    }
  });
  const capture = await viewport.evaluateHandle((viewport) => {
    const editor = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!;
    const tail = viewport.querySelector('[data-message-id="m-a-179"] .typeset')!;
    const top = viewport.getBoundingClientRect().top;
    const anchor = [
      ...viewport.querySelectorAll<HTMLElement>('[data-conversation-entry-key]'),
    ].find((row) => row.getBoundingClientRect().bottom > top)!;
    const anchorOffset = () =>
      anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    const marker = () => Number(tail.textContent?.match(/TAIL-A-(\d+)\s*$/)?.[1] ?? -1);
    const start = performance.now();
    const inputs: { at: number; marker: number; trusted: boolean; value: string }[] = [];
    const noteInput = (event: Event) =>
      inputs.push({
        at: performance.now() - start,
        marker: marker(),
        trusted: event.isTrusted,
        value: editor.value,
      });
    editor.addEventListener('input', noteInput);
    const longTasks: { start: number; duration: number }[] = [];
    const collect = (items: PerformanceEntry[]) => {
      for (const item of items)
        if (item.startTime >= start)
          longTasks.push({ start: item.startTime - start, duration: item.duration });
    };
    const observer = new PerformanceObserver((list) => collect(list.getEntries()));
    observer.observe({ type: 'longtask' });
    const parked = viewport.scrollTop;
    const offset = anchorOffset();
    const frames: { at: number; top: number; offset: number; marker: number }[] = [];
    let frame = 0;
    const sample = () => {
      frames.push({
        at: performance.now() - start,
        top: viewport.scrollTop,
        offset: anchorOffset(),
        marker: marker(),
      });
      frame = requestAnimationFrame(sample);
    };
    sample();
    const checkpoint = window.renderPerformanceFixture.reads().length;
    const stateReads = window.renderPerformanceFixture.stateReads();
    return () => {
      cancelAnimationFrame(frame);
      editor.removeEventListener('input', noteInput);
      collect(observer.takeRecords());
      observer.disconnect();
      return {
        parked,
        offset,
        anchor: anchor.dataset.conversationEntryKey,
        inputs,
        frames,
        longTasks,
        sameViewport: viewport === document.querySelector('.conversation-viewport'),
        sameAnchor: anchor.isConnected && viewport.contains(anchor),
        sameReply: tail === viewport.querySelector('[data-message-id="m-a-179"] .typeset'),
        focused: document.activeElement === editor,
        reads: window.renderPerformanceFixture.reads().slice(checkpoint),
        stateReads: window.renderPerformanceFixture.stateReads() - stateReads,
        markers: tail.textContent?.match(/TAIL-A-\d+/g),
      };
    };
  });
  const typing = ' typed while streaming';
  const [markers] = await Promise.all([
    page.evaluate(async () => {
      const markers = [];
      for (let index = 0; index < 32; index++) {
        markers.push(window.renderPerformanceFixture.stream('a', true));
        await new Promise((resolve) => setTimeout(resolve, 32));
      }
      return markers;
    }),
    (async () => {
      await tail.filter({ hasText: 'TAIL-A-1' }).waitFor({ state: 'attached' });
      await page.keyboard.type(typing, { delay: 10 });
    })(),
  ]);
  await tail.filter({ hasText: markers.at(-1)! }).waitFor({ state: 'attached' });
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  const result = await capture.evaluate((finish) => finish());
  await capture.dispose();
  assert.equal(result.stateReads, 0);
  assert.ok(
    result.reads.length > 0 &&
      result.reads.every(
        (read) => read.kind === 'incremental' && read.sessionId === 'a' && read.count === 1,
      ),
  );
  assert.deepEqual(result.markers, ['TAIL-A-0', ...markers]);
  const expectedTail = markers
    .map((marker, index) => `新增流式片段${index + 1}。${marker}`)
    .join('');
  assert.ok((await tail.textContent())?.replace(/\s+/g, '').endsWith(expectedTail));
  assert.ok(result.sameReply && result.sameViewport && result.sameAnchor && result.focused);
  assert.ok(result.parked > 0 && result.frames.length > 1);
  assert.ok(
    result.frames.every((frame) => frame.top === result.parked && frame.offset === result.offset),
  );
  assert.deepEqual(
    result.inputs.map((input) => input.value),
    [...typing].map((_, i) => draft + typing.slice(0, i + 1)),
  );
  assert.ok(
    result.inputs.every((input) => input.trusted && input.marker >= 1 && input.marker < 32),
  );
  assert.ok(result.inputs[0]!.marker < result.inputs.at(-1)!.marker);
  assert.equal(await editor.inputValue(), draft + typing);
  assert.deepEqual(errors, []);
  return { ...result, errors };
}

/** Weak observers in this isolated tab never own the renderer Map or old viewports. */
export async function savedDraftLifetime(page: Page, url: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const draftMaps = new Set<WeakRef<Map<string, unknown>>>();
    const known = new WeakSet<Map<string, unknown>>();
    const viewports: WeakRef<Element>[] = [];
    const set = Map.prototype.set;
    Map.prototype.set = function (key, value) {
      if (
        typeof key === 'string' &&
        /^\["store","s-\d+"\]$/.test(key) &&
        typeof value?.content === 'string' &&
        /^Draft s-\d+$/.test(value.content) &&
        Object.keys(value).length === 1 &&
        !known.has(this)
      ) {
        known.add(this);
        draftMaps.add(new WeakRef(this));
      }
      return set.call(this, key, value);
    };
    Object.assign(window, {
      observeDraftLifetime: {
        remember() {
          viewports.push(new WeakRef(document.querySelector('.conversation-viewport')!));
        },
        read() {
          return {
            liveViewports: viewports.flatMap((ref, i) => (ref.deref() ? [i] : [])),
            draftKeys: [...draftMaps].flatMap((ref) => [...(ref.deref()?.keys() ?? [])]),
          };
        },
      },
    });
  });
  await page.goto(url);
  const cdp = await page.context().newCDPSession(page);
  const sample = async (visited: number) => {
    await cdp.send('HeapProfiler.collectGarbage');
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const observation = await page.evaluate(() => window.observeDraftLifetime.read());
    return { visited, ...observation, heapMiB: usedSize / (1024 * 1024) };
  };
  const open = async (i: number, text: string) => {
    await page
      .getByRole('button', { name: `Cache ${String(i + 1).padStart(2, '0')}`, exact: true })
      .click();
    await page.waitForFunction(
      ({ id, text }) =>
        window.sessionCachePerformanceFixture.markerSession() === id &&
        document.querySelector('[aria-label="当前会话私有草稿"]')?.textContent === text &&
        !document.querySelector('fieldset.conversation-cache-entry')?.hasAttribute('aria-busy') &&
        window.sessionCachePerformanceFixture.settled(),
      { id: `s-${i}`, text },
    );
  };
  const samples = [];
  for (let i = 0; i < 25; i++) {
    await open(i, `Draft s-${i}`);
    await page.evaluate(() => window.observeDraftLifetime.remember());
    if ([0, 8, 15, 24].includes(i)) samples.push(await sample(i + 1));
  }
  const final = samples.at(-1)!;
  assert.ok(
    final.draftKeys.includes('["store","s-24"]'),
    'the real current draft Map must be observed',
  );
  assert.ok(samples.every((sample) => sample.draftKeys.length <= 9));
  assert.ok(!final.draftKeys.includes('["store","s-0"]'));
  assert.ok(
    final.liveViewports.includes(24) &&
      final.liveViewports.length <= 9 &&
      !final.liveViewports.includes(0),
    `expected only the current and up to 8 cached viewports after ${final.visited} visits, got [${final.liveViewports}]`,
  );
  const replacement = 'Updated saved draft for the evicted session';
  const before = await page.evaluate((value) => {
    const fixture = window.sessionCachePerformanceFixture;
    fixture.persistDraft('s-0', value);
    return fixture.requests.length;
  }, replacement);
  await open(0, replacement);
  const reloaded = await page.evaluate(
    (before) =>
      window.sessionCachePerformanceFixture.requests
        .slice(before)
        .filter(
          (request) =>
            request.sessionId === 's-0' && ['messages', 'draft.read'].includes(request.method),
        )
        .map((request) => request.method),
    before,
  );
  assert.ok(reloaded.includes('draft.read') && reloaded.includes('messages'));
  assert.deepEqual(errors, []);
  await cdp.detach();
  return { samples, reloaded, restoredDraft: replacement, errors };
}

declare global {
  interface Window {
    observeDraftLifetime: {
      remember(): void;
      read(): { liveViewports: number[]; draftKeys: string[] };
    };
  }
}
