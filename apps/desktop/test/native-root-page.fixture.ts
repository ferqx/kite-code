import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ElectronApplication, Page } from 'playwright';
import type { NativeState } from '../src/native-bridge';

/** Select the actual application renderer among Root and auxiliary native Views. */
export async function nativeRootPage(
  application: ElectronApplication,
  timeout: number,
): Promise<Page> {
  const directory = await application.evaluate(({ app }) => app.getAppPath());
  const rendererURL = pathToFileURL(join(directory, 'index.html')).href;
  const deadline = Date.now() + timeout;
  for (;;) {
    const page = application.windows().find((candidate) => candidate.url() === rendererURL);
    if (page) return page;
    if (Date.now() >= deadline) throw Error('native_root_renderer_unavailable');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The open child transcript shares the parent window's DOM and reads its own data. */
export async function nativeRootWithChild(root: Page, timeout = 15000): Promise<Page> {
  await root
    .locator('.session-tab-child:visible .native-child-detail:visible')
    .waitFor({ timeout });
  return root;
}

/** Wait for the Main-selected session, including the original view becoming available. */
export async function selectNativeFixtureSession(page: Page, title: string, sessionId: string) {
  await page
    .getByRole('navigation', { name: '当前项目会话', exact: true })
    .getByRole('button', { name: title, exact: true })
    .click();
  const deadline = Date.now() + 10000;
  for (;;) {
    const state = (await page.evaluate(() =>
      window.kiteNative!.request({ method: 'state', generation: 1 }),
    )) as NativeState;
    if (state.selection?.session.id === sessionId && !state.selection.viewLoading) return state;
    if (Date.now() >= deadline) throw Error(`native_session_selection_timeout: ${sessionId}`);
    await page.waitForTimeout(20);
  }
}

type GenerationProbe = Window & { nativeFixtureRendererGeneration?: number };

/** Observe the renderer's real attach generation without reattaching or selecting through IPC. */
export async function observeNativeFixtureGeneration(page: Page) {
  await page.addInitScript(() => {
    const probe = window as GenerationProbe;
    const subscribe = () =>
      window.kiteNative?.watch((event) => {
        if (
          'generation' in event &&
          event.generation > (probe.nativeFixtureRendererGeneration ?? 0)
        )
          probe.nativeFixtureRendererGeneration = event.generation;
      });
    if (window.kiteNative) subscribe();
    else window.addEventListener('DOMContentLoaded', subscribe, { once: true });
  });
}

export async function waitForNativeFixtureSelection(
  page: Page,
  expected: { storeId: string; sessionId: string; readyToSend?: boolean },
): Promise<NativeState> {
  const result = await page.waitForFunction(async ({ storeId, sessionId, readyToSend }) => {
    const generation = (window as GenerationProbe).nativeFixtureRendererGeneration;
    const bridge = window.kiteNative;
    if (!generation || !bridge) return false;
    try {
      const state = (await bridge.request({ method: 'state', generation })) as NativeState;
      if (readyToSend) {
        const send = document.querySelector<HTMLButtonElement>(
          'button[aria-label="发送明确的新轮次"]',
        );
        const facts = state.selection?.permissions;
        if (
          !send ||
          send.disabled ||
          state.selection?.permissionUnavailable ||
          facts?.mode.mode !== 'full' ||
          !facts.trust.trusted
        )
          return false;
      }
      return (
        state.generation === generation &&
        state.selection?.storeId === storeId &&
        state.selection.session.id === sessionId &&
        state.selection.session.workspaceId === 'w' &&
        state.selection.viewLoading === false &&
        state
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'native_generation_changed') return false;
      throw error;
    }
  }, expected);
  try {
    const state = await result.jsonValue();
    if (!state) throw Error('native_fixture_selection_unavailable');
    return state;
  } finally {
    await result.dispose();
  }
}
