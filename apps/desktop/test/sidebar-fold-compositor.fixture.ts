import assert from 'node:assert/strict';
import { expect, type Locator, type Page } from 'playwright/test';

export async function verifyScrolledFoldReversal(page: Page, toggle: Locator, tail: Locator) {
  const id = await toggle.getAttribute('aria-controls');
  assert.ok(id);
  const fold = page.locator(`[id="${id}"]`);
  const viewport = page.locator('.workspace-directory > [data-slot="scroll-area-viewport"]');
  await tail.scrollIntoViewIfNeeded();
  const bounds = await viewport.boundingBox();
  const button = await toggle.boundingBox();
  assert.ok(bounds && button);
  const full = await fold.evaluate((element) => element.getBoundingClientRect().height);
  const scroll = await viewport.evaluate((element) => element.scrollTop);
  assert.ok(scroll > bounds.height, 'Start beyond the first viewport of session rows');

  const x = button.x + button.width / 2;
  const y = button.y + button.height / 2;
  await page.mouse.move(x, y);
  const probe = await page.addStyleTag({
    content: '.sidebar-virtual-row .session-row { background: #ff00ff !important; }',
  });
  const frames: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
    frames.push(data);
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  try {
    // A renderer animation callback does not establish that the compositor has
    // painted the probe. Capture the actual surface before starting the motion.
    const baseline = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    frames.push(baseline.data);
    await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    // The click acknowledgement can arrive after the fold has crossed the
    // reversal window. Hold the fold at that layout until the physical
    // second click, rather than clicking stale coordinates after closure.
    const midpoint = await fold.evaluateHandle((element, fullHeight) => {
      const sample = { height: 0 };
      const observer = new ResizeObserver(() => {
        const height = element.getBoundingClientRect().height;
        if (height >= fullHeight * 0.26 && height <= fullHeight * 0.55) {
          const motion = element
            .getAnimations()
            .find(
              (animation) =>
                animation instanceof CSSTransition &&
                ['height', 'grid-template-rows'].includes(animation.transitionProperty),
            );
          if (!motion) return;
          motion.pause();
          sample.height = height;
          observer.disconnect();
        }
      });
      observer.observe(element);
      return { sample, observer };
    }, full);
    try {
      await page.mouse.click(x, y);
      const partial = await page.waitForFunction(({ sample }) => sample.height, midpoint);
      const reversalHeight = await partial.jsonValue();
      assert.ok(reversalHeight && reversalHeight < full);
      const point = await toggle.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const x = rect.x + rect.width / 2,
          y = rect.y + rect.height / 2;
        if (!button.contains(document.elementFromPoint(x, y))) throw Error('fold_toggle_occluded');
        return { x, y };
      });
      await page.mouse.click(point.x, point.y);
    } finally {
      await midpoint.evaluate(({ observer }) => observer.disconnect());
      await midpoint.dispose();
    }
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect
      .poll(() => fold.evaluate((element) => element.getBoundingClientRect().height))
      .toBe(full);
  } finally {
    await cdp.send('Page.stopScreencast');
    await cdp.detach();
    await probe.evaluate((element) => element.parentNode?.removeChild(element));
  }

  const [before, ...painted] = await page.evaluate(
    async ({ frames, bounds }) => {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const counts: number[] = [];
      for (const frame of frames) {
        const image = new Image();
        image.src = `data:image/png;base64,${frame}`;
        await image.decode();
        const scale = image.width / innerWidth;
        canvas.width = Math.floor(80 * scale);
        canvas.height = Math.floor((bounds.height - 40) * scale);
        context.drawImage(
          image,
          -Math.round((bounds.x + 36) * scale),
          -Math.round((bounds.y + 30) * scale),
        );
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let count = 0;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          if (pixels[offset]! > 240 && pixels[offset + 1]! < 20 && pixels[offset + 2]! > 240)
            count++;
        }
        counts.push(count);
      }
      return counts;
    },
    { frames, bounds },
  );
  assert.ok(before && before > 0, 'Expected the row probe on the surface before closing');
  assert.ok(painted.length >= 6, `Expected intermediate compositor frames: ${painted}`);
  assert.ok(
    painted.every((count) => count > 0),
    `Session rows blank in compositor: ${painted}`,
  );
}

export async function setupPagedProjects(page: Page) {
  await page.evaluate(() => {
    const fixture = window.sessionShellFixture;
    for (let index = 0; index < 58; index++) fixture.registerSession(`fold-session-${index}`);
    const request = fixture.bridge.request.bind(fixture.bridge);
    let foldRequests = 0;
    Reflect.set(fixture, 'foldRequests', () => foldRequests);
    let firstPage = true;
    let moreRequests = 0;
    Reflect.set(fixture, 'moreRequests', () => moreRequests);
    const paged = (directory: import('../src/native-bridge').NativeDirectory) => ({
      ...directory,
      workspaces: [
        ...directory.workspaces,
        { id: 'empty', name: 'Empty project', rootUri: 'file:///empty' },
      ],
      sessions: firstPage ? directory.sessions.slice(0, 5) : directory.sessions,
      paging: {
        workspacesMore: false,
        workspaces: [
          { workspaceId: 'w', more: firstPage },
          { workspaceId: 'empty', more: false },
        ],
      },
    });
    fixture.bridge.request = async (input) => {
      if (input.method === 'directory.page') {
        if (input.action.kind === 'sessions.more') {
          moreRequests++;
          await new Promise<void>((resolve) => Reflect.set(fixture, 'releaseMore', resolve));
          firstPage = false;
        }
        if (input.action.kind === 'workspace.close' || input.action.kind === 'workspace.open')
          foldRequests++;
        const directory = await request({ method: 'directory', generation: input.generation });
        return directory && 'workspaces' in directory ? paged(directory) : directory;
      }
      const result = await request(input);
      if (result && 'workspaces' in result) return paged(result);
      if (result && 'directory' in result && result.directory)
        return { ...result, directory: paged(result.directory) };
      return result;
    };
    fixture.publish();
  });
}

export async function verifyLiveRowReversal(
  workspaceContent: Locator,
  workspaceToggle: Locator,
  rows: Locator,
) {
  // Let the virtual window consume the scroll before capturing the live row.
  await expect(workspaceContent.locator('.sidebar-virtual-row').first()).toHaveCSS('top', '0px');
  const stableRow = await rows.first().elementHandle();
  // A throttled renderer can deliver its next frame after the whole fold.
  // Reverse the real CSS transition at a measured intermediate height.
  const reversed = await workspaceToggle.evaluate(async (button: HTMLButtonElement) => {
    const fold = document.getElementById(button.getAttribute('aria-controls')!)!;
    const full = fold.getBoundingClientRect().height;
    button.click();
    await Promise.resolve();
    const motion = fold
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition &&
          ['height', 'grid-template-rows'].includes(animation.transitionProperty),
      );
    if (!motion?.effect) throw Error('sidebar_fold_transition_missing');
    motion.currentTime = (motion.effect.getComputedTiming().activeDuration as number) / 3;
    const partial = fold.getBoundingClientRect().height;
    button.click();
    return { full, partial };
  });
  assert.ok(reversed.partial > 0 && reversed.partial < reversed.full, JSON.stringify(reversed));
  assert.ok(await stableRow?.evaluate((row) => row.isConnected));
  await stableRow?.dispose();
}
