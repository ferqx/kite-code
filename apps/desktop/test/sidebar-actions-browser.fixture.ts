import assert from 'node:assert/strict';
import path from 'node:path';
import { type Browser, expect, type Locator, type Page } from 'playwright/test';
import type {} from './session-shell-browser.fixture';
import {
  assertStableDialogOpening,
  expectNavigationAlignment,
  sampleDialogOpening,
} from './sidebar-navigation.fixture';

export async function verifySessionRowActions(browser: Browser, url: string, artifact: string) {
  const deletionNavigation = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 740 }, colorScheme });
    const errors: string[] = [];
    page.on('pageerror', (cause) => errors.push(cause.message));
    try {
      await page.goto(`${url}?manage-sessions=1`);
      const editor = page.locator('.composer textarea');
      const row = (name: string) => page.getByRole('button', { name, exact: true });
      const rowElement = (name: string) => page.locator(`.session-row[aria-label="${name}"]`);
      const open = async (name: string, action: string) => {
        await row(name).click({ button: 'right' });
        await page.getByRole('menuitem', { name: action, exact: true }).click();
      };
      const pending = (phase: string) =>
        page.waitForFunction((phase) => window.sessionShellFixture.pending(phase) === 1, phase);
      const release = (phase: string) =>
        page.evaluate((phase) => window.sessionShellFixture.release(phase), phase);
      const frame = page.locator('.session-header');
      await page.getByText('Reply a', { exact: true }).waitFor();
      await editor.fill('Keep this draft');
      await page.mouse.move(700, 300);
      const headerTitle = frame.locator('.breadcrumb strong');
      const titleAppearance = () =>
        headerTitle.evaluate((node) => {
          const background = getComputedStyle(node.parentElement!.parentElement!).backgroundColor;
          const { color } = getComputedStyle(node);
          const { x, y, width, height } = node.getBoundingClientRect();
          return { background, color, bounds: [x, y, width, height] };
        });
      const idleTitle = await titleAppearance();
      await headerTitle.hover();
      assert.deepEqual(await titleAppearance(), idleTitle);
      await frame.locator('.breadcrumb').hover();
      assert.deepEqual(await titleAppearance(), idleTitle);
      await page.mouse.move(700, 300);
      assert.deepEqual(await titleAppearance(), idleTitle);
      await row('Session B').click({ button: 'right' });
      const panel = page.locator('.session-menu[role="menu"]');
      await panel.waitFor();
      await page.mouse.move(700, 300);
      await expect(panel).toBeVisible();
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await expect(row('Session B')).toBeFocused();
      await row('Session A').focus();
      await page.keyboard.press('ArrowDown');
      assert.equal(
        await row('Session B').evaluate((node) => node === document.activeElement),
        true,
      );
      const focusedHeading = page.locator('.session-heading').filter({ has: row('Session B') });
      await expect(focusedHeading).toHaveCSS('outline-width', '2px');
      await expect(focusedHeading).toHaveCSS('outline-offset', '-2px');
      await expect(row('Session B')).toHaveCSS('outline-style', 'none');
      assert.equal(await rowElement('Session A').getAttribute('aria-current'), 'page');
      await focusedHeading.screenshot({
        path: path.join(artifact, `session-row-focus-${colorScheme}.png`),
      });
      await page.keyboard.press('Tab');
      assert.equal(
        await focusedHeading.evaluate((node) => node.contains(document.activeElement)),
        false,
      );
      await page.keyboard.press('Shift+Tab');
      await expect(row('Session B')).toBeFocused();
      await page.keyboard.press('Shift+F10');
      await panel.waitFor();
      assert.deepEqual(await panel.getByRole('menuitem').allTextContents(), ['重命名', '删除']);
      assert.equal(await rowElement('Session A').getAttribute('aria-current'), 'page');
      assert.equal(await panel.evaluate((node) => getComputedStyle(node).borderRadius), '16px');
      await page.screenshot({ path: path.join(artifact, `session-menu-${colorScheme}.png`) });

      await page.evaluate(() => {
        window.sessionShellFixture.hold();
        const current = document.querySelector('.composer textarea');
        const mutations = {
          frames: [] as { a: boolean; draft: string; same: boolean }[],
          done: false,
        };
        Reflect.set(window, 'sessionFrames', mutations);
        const sample = () => {
          if (mutations.done) return;
          const editor = document.querySelector<HTMLTextAreaElement>('.composer textarea');
          mutations.frames.push({
            a: !!document.querySelector('[aria-label="Session A"][aria-current="page"]'),
            draft: editor?.value ?? '',
            same: current === editor,
          });
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await panel.getByRole('menuitem', { name: '重命名' }).press('Enter');
      const rename = page.getByRole('dialog', { name: '重命名会话' });
      const title = rename.getByRole('textbox', { name: '会话名称' });
      await pending('session-observation');
      await sampleDialogOpening(rename);
      const save = rename.getByRole('button', { name: '保存' });
      assert.equal(await title.evaluate((node) => node === document.activeElement), true);
      await title.fill('Renamed B');
      assert.equal(await save.isDisabled(), true);
      await release('session-observation');
      await expect(save).toBeEnabled();
      await assertStableDialogOpening(rename, { initial: 'Session B', final: 'Renamed B' });
      await title.press('Enter');
      await pending('session-mutation');
      await expect(rename.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
      assert.equal(await rowElement('Session B').count(), 1);
      await page.keyboard.press('Escape');
      assert.equal(await rename.isVisible(), true);
      await page.evaluate(() => {
        const observer = new MutationObserver(() => {
          if (document.querySelector('.native-toast-card'))
            Reflect.set(window, 'sawRenameToast', true);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        Reflect.set(window, 'finishRenameToastSample', () => {
          observer.disconnect();
          return Reflect.get(window, 'sawRenameToast');
        });
      });
      await release('session-mutation');
      await row('Renamed B').waitFor();
      await rename.waitFor({ state: 'hidden' });
      assert.deepEqual(await page.locator('.native-toast-card').allTextContents(), []);
      assert.equal(
        await page.evaluate(() => Reflect.get(window, 'finishRenameToastSample')()),
        undefined,
      );

      await page.evaluate(() => window.sessionShellFixture.resume());
      await open('Renamed B', '删除');
      const remove = page.getByRole('dialog', { name: '删除会话？' });
      const deleted = page
        .locator('.native-toast-card[role="status"]')
        .filter({ hasText: '会话已删除' });
      await expect(remove.getByText(/聊天记录将被删除/)).toBeVisible();
      assert.equal(
        await remove
          .getByRole('button', { name: '取消' })
          .evaluate((node) => node === document.activeElement),
        true,
      );
      await remove.getByRole('button', { name: '取消' }).click();
      await remove.waitFor({ state: 'hidden' });
      assert.equal(await rowElement('Renamed B').count(), 1);
      await expect(deleted).toHaveCount(0);

      await page.evaluate(() => {
        window.sessionShellFixture.hold();
        window.sessionShellFixture.loseNextSessionReceipt();
      });
      await open('Renamed B', '删除');
      await pending('session-observation');
      await sampleDialogOpening(remove);
      const deleteButton = remove.getByRole('button', { name: '删除', exact: true });
      const deleteSpinner = deleteButton.locator('[data-slot="spinner"]');
      assert.equal(await deleteButton.isDisabled(), true);
      await expect(deleteSpinner).toBeHidden();
      await release('session-observation');
      await expect(deleteButton).toBeEnabled();
      await assertStableDialogOpening(remove);
      const idleDeleteBounds = await deleteButton.boundingBox();
      await deleteButton.click();
      await pending('session-mutation');
      await expect(deleteSpinner).toBeVisible();
      await expect(deleteSpinner).toHaveCSS('animation-name', 'loading-ring-rotate');
      await expect(deleteButton).toHaveAttribute('aria-busy', 'true');
      assert.deepEqual(await deleteButton.boundingBox(), idleDeleteBounds);
      await page.keyboard.press('Escape');
      await expect(remove).toBeVisible();
      await expect(deleted).toHaveCount(0);
      assert.equal(await rowElement('Renamed B').count(), 1);
      await release('session-mutation');
      await remove.waitFor({ state: 'hidden' });
      await row('Renamed B').waitFor({ state: 'hidden' });
      await page.locator('.native-toast-card').getByText('会话操作结果待确认。').waitFor();
      await expect(deleted).toHaveCount(0);
      const lookup = row('查询会话操作结果');
      await lookup.waitFor();
      await lookup.click();
      await page.getByRole('menuitem', { name: '删除 · Renamed B' }).click();
      await pending('session-lookup');
      await expect(deleted).toHaveCount(0);
      await release('session-lookup');
      await lookup.waitFor({ state: 'hidden' });
      await expect(rowElement('Renamed B')).toHaveCount(0);
      await expect(page.locator('.native-toast-card')).toHaveCount(1);
      await expect(deleted.getByText('会话已删除', { exact: true })).toBeVisible();
      const observed = await page.evaluate(() => {
        const sample = Reflect.get(window, 'sessionFrames');
        sample.done = true;
        return {
          frames: sample.frames as { a: boolean; draft: string; same: boolean }[],
          requests: window.sessionShellFixture.requests,
        };
      });
      assert.ok(observed.frames.length > 10);
      assert.ok(
        observed.frames.every(({ a, draft, same }) => a && draft === 'Keep this draft' && same),
      );
      assert.equal(observed.requests.filter(({ method }) => method === 'select').length, 0);
      assert.equal(
        observed.requests.filter(({ method }) => method === 'session.directory.submit').length,
        2,
      );
      const lookupRequest = observed.requests.find(
        ({ method }) => method === 'lookupSessionMutation',
      );
      const deleteRequest = observed.requests.find(
        (request) =>
          request.method === 'session.directory.submit' && request.mutation.kind === 'delete',
      );
      assert.equal(
        lookupRequest?.method === 'lookupSessionMutation' ? lookupRequest.commandId : undefined,
        deleteRequest && 'observationId' in deleteRequest
          ? `session-command-${deleteRequest.observationId}`
          : undefined,
      );

      await page.evaluate(() => window.sessionShellFixture.resume());
      await open('Session A', '重命名');
      await page.evaluate(() => window.sessionShellFixture.withdraw());
      await rename.getByText('会话暂不可用，等待连接恢复。').waitFor();
      await title.fill('Discard while disconnected');
      assert.equal(await rename.getByRole('button', { name: '重新核对' }).isDisabled(), true);
      await page.evaluate(() => window.sessionShellFixture.restoreConnection());
      await rename.getByText('会话暂不可用，等待连接恢复。').waitFor({ state: 'hidden' });
      await rename.getByRole('button', { name: '重新核对' }).click();
      await rename.getByRole('button', { name: '保存' }).waitFor();
      assert.equal(await title.inputValue(), 'Discard while disconnected');
      await page.keyboard.press('Escape');
      assert.equal(await editor.inputValue(), 'Keep this draft');

      await open('Session A', '重命名');
      await title.fill('Renamed A');
      await expect(save).toBeEnabled();
      await page.evaluate(() => {
        const bridge = window.sessionShellFixture.bridge;
        const original = bridge.request.bind(bridge);
        bridge.request = async (request) => {
          if (request.method !== 'session.directory.submit') return original(request);
          bridge.request = original;
          await new Promise<void>((resolve) => Reflect.set(window, 'rejectSessionRename', resolve));
          throw Error('session_observation_changed');
        };
      });
      await title.press('Enter');
      await expect(save).toBeDisabled();
      const renameFailure = rename.locator('.native-toast');
      await expect(renameFailure).toHaveCount(0);
      await page.evaluate(() => Reflect.get(window, 'rejectSessionRename')());
      await expect(renameFailure).toContainText('会话状态已变化，请重新核对。');
      await expect(title).toBeFocused();
      await expect(title).toHaveValue('Renamed A');
      await renameFailure.getByRole('button', { name: '关闭提示' }).click();
      await expect(renameFailure).toHaveCount(0);
      await rename.getByRole('button', { name: '重新核对' }).click();
      await expect(save).toBeEnabled();
      await expect(title).toHaveValue('Renamed A');
      await page.keyboard.press('Escape');

      await page.evaluate(() => window.sessionShellFixture.loseNextSessionReceipt());
      await open('Session A', '重命名');
      await title.fill('Renamed A');
      await save.click();
      await row('Renamed A').waitFor();
      await rename.waitFor({ state: 'hidden' });
      await page.locator('.native-toast-card').getByText('会话操作结果待确认。').waitFor();
      await lookup.click();
      await page.getByRole('menuitem', { name: '重命名 · Session A' }).click();
      await lookup.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.native-toast-card').count(), 0);
      await open('Renamed A', '删除');
      await expect(deleteButton).toBeEnabled();
      await expect(deleted).toHaveCount(0);
      await page.evaluate(() => {
        const bridge = window.sessionShellFixture.bridge;
        const original = bridge.request.bind(bridge);
        bridge.request = async (request) => {
          if (request.method !== 'session.directory.submit') return original(request);
          bridge.request = original;
          await new Promise<void>((resolve) => Reflect.set(window, 'rejectSessionDelete', resolve));
          throw Error('session_observation_changed');
        };
      });
      await deleteButton.click();
      await expect(deleteSpinner).toBeVisible();
      await page.evaluate(() => Reflect.get(window, 'rejectSessionDelete')());
      await expect(deleteSpinner).toHaveCount(0);
      await expect(remove.locator('.native-toast')).toContainText('会话状态已变化，请重新核对。');
      await expect(deleted).toHaveCount(0);
      await expect(rowElement('Renamed A')).toHaveCount(1);
      await remove.getByRole('button', { name: '重新核对' }).click();
      await expect(deleteButton).toBeEnabled();
      await page.screenshot({ path: path.join(artifact, `session-delete-${colorScheme}.png`) });
      await page.evaluate(() => window.sessionShellFixture.hold());
      await deleteButton.click();
      await pending('session-mutation');
      await expect(deleteButton).toBeDisabled();
      await expect(deleteSpinner).toBeVisible();
      await expect(editor).toHaveValue('Keep this draft');
      await expect(page.getByText('Reply a', { exact: true })).toBeVisible();
      await page.evaluate(() => window.sessionShellFixture.resume());
      await page.locator('.new-conversation-page').waitFor();
      await expect(frame.locator('.session-header')).toHaveCount(0);
      await row('Renamed A').waitFor({ state: 'hidden' });
      await expect(remove).toBeHidden();
      await expect(deleted.getByText('会话已删除', { exact: true })).toBeVisible();
      assert.equal(await page.getByText('Reply a', { exact: true }).count(), 0);
      await expect(deleted).toHaveCount(0, { timeout: 8000 });
      await expect(page.locator('.new-conversation-page')).toBeVisible();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
    deletionNavigation.push(await verifyObservedSessionDeletion(browser, url, colorScheme));
  }
  return { sessionRowActions: ['light', 'dark'], deletionNavigation };
}

async function verifyObservedSessionDeletion(
  browser: Browser,
  url: string,
  colorScheme: 'light' | 'dark',
) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 740 }, colorScheme });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}?manage-sessions=1&worktree-navigation=1&page-navigation=macos`);
    await expect(page.locator('article.message[data-message-id="m-a"]')).toBeVisible();
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await expect(page.locator('article.message[data-message-id="m-b"]')).toBeVisible();
    const editor = page.locator('.composer textarea');
    await editor.fill('Draft owned by Session B');
    const newPage = page.locator('.new-conversation-page');
    const back = page.getByRole('button', { name: '后退', exact: true });
    await expect(back).toBeEnabled();
    await page.evaluate(() => window.sessionShellFixture.deleteSessionFromService('a'));
    await expect(page.locator('.session-row[aria-label="Session A"]')).toHaveCount(0);
    await expect(page.locator('.session-row[aria-label="Session B"]')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(editor).toHaveValue('Draft owned by Session B');
    await expect(newPage).toHaveCount(0);
    await expect(back).toBeDisabled();

    const frames = await page.evaluate(async () => {
      const samples: { page: string; oldReply: boolean; header: boolean }[] = [];
      while (samples.length < 30) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const oldReply = !!document.querySelector('article.message[data-message-id="m-b"]');
        const newConversation = !!document.querySelector('.new-conversation-page');
        samples.push({
          page: newConversation ? 'new' : oldReply ? 'session' : 'empty',
          oldReply,
          header: !!document.querySelector('.session-header'),
        });
        if (samples.length === 5) window.sessionShellFixture.deleteSessionFromService('b');
      }
      return samples;
    });
    const phases = [...new Set(frames.map((sample) => sample.page))];
    assert.deepEqual(phases, ['session', 'new']);
    assert.ok(frames.every((sample) => sample.oldReply === (sample.page === 'session')));
    assert.ok(frames.every((sample) => sample.header === (sample.page === 'session')));
    assert.ok(
      frames
        .slice(frames.findIndex((sample) => sample.page === 'new'))
        .every((sample) => sample.page === 'new'),
    );
    await expect(newPage).toBeVisible();
    await expect(newPage.getByRole('button', { name: '项目', exact: true })).toHaveText(
      'Worktree project',
    );
    await expect(page.locator('.session-row[aria-label="Session B"]')).toHaveCount(0);
    await expect(back).toBeDisabled();
    const newDraft = page.getByRole('textbox', { name: '新对话草稿' });
    await expect(newDraft).toBeEditable();
    await expect(newDraft).toHaveValue('');
    await expect(page.locator('.native-toast-card')).toHaveCount(0);
    await page.evaluate(() => window.remountSessionShellFixture());
    await expect(newPage.getByRole('button', { name: '项目', exact: true })).toHaveText(
      'Worktree project',
    );
    await expect(newDraft).toBeEditable();
    await expect(page.locator('article.message[data-message-id="m-b"]')).toHaveCount(0);
    assert.equal(
      await page.evaluate(() =>
        window.sessionShellFixture.requests.some(({ method }) =>
          ['session.directory.submit', 'conversation.create', 'submit'].includes(method),
        ),
      ),
      false,
    );
    assert.deepEqual(errors, []);
    return { colorScheme, frames: frames.length, phases, project: 'Worktree project' };
  } finally {
    await page.close();
  }
}

async function verifySessionSidebarOrganization(
  browser: Browser,
  url: string,
  artifact: string,
  colorScheme: 'light' | 'dark',
) {
  const page = await browser.newPage({
    viewport: { width: colorScheme === 'dark' ? 820 : 1100, height: 760 },
    colorScheme,
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}?manage-sessions=1&session-sidebar=1`);
    const editor = page.locator('.composer textarea');
    const projectList = page.getByRole('region', { name: '项目', exact: true });
    const row = (name: string) => page.getByRole('button', { name, exact: true });
    const sessionRow = (name: string) => page.locator(`.session-row[aria-label="${name}"]`);
    const menuItem = (name: string) => page.getByRole('menuitem', { name, exact: true });
    const contextMenu = page.locator('.session-menu[role="menu"]');
    const section = page.getByRole('region', { name: '验收记录', exact: true });
    const pinned = page.getByRole('region', { name: '置顶', exact: true });
    const projectToggle = projectList.getByRole('button', { name: '项目列表', exact: true });
    const pinToggle = pinned.getByRole('button', { name: '置顶', exact: true });
    const pin = page.getByRole('button', { name: '置顶 Session B', exact: true });
    const unpin = pinned.getByRole('button', { name: '取消置顶 Session B', exact: true });
    const sectionToggle = section.getByRole('button', { name: '验收记录', exact: true });
    const primaryActions = [
      '重命名',
      '置顶',
      '标记为未读',
      '新建分区…',
      '从当前会话创建分支',
      '复制为 Markdown',
      '永久删除',
    ];
    const open = async (name: string) => {
      await row(name).click({ button: 'right' });
      await menuItem('重命名').waitFor();
    };
    const sectionDialog = page.getByRole('dialog', { name: '新建分区', exact: true });
    const sectionName = sectionDialog.getByRole('textbox', { name: '分区名称' });
    const saveSection = sectionDialog.getByRole('button', { name: '创建分区', exact: true });
    const keepOriginalView = async () => {
      await expect(page.getByText('Reply a', { exact: true })).toBeVisible();
      await expect(sessionRow('Session A')).toHaveAttribute('aria-current', 'page');
      await expect(editor).toHaveValue('Keep the original draft');
    };
    const foldContent = async (toggle: Locator) => {
      const id = await toggle.getAttribute('aria-controls');
      assert.ok(id);
      return page.locator(`[id="${id}"]`);
    };
    const verifyFoldMotion = async (
      toggle: Locator,
      expanded: boolean,
      key?: 'Enter' | 'Space',
    ) => {
      const content = await foldContent(toggle);
      await content.evaluate((element) => {
        const heights: number[] = [];
        let frame = 0;
        const sample = () => {
          heights.push(element.getBoundingClientRect().height);
          frame = requestAnimationFrame(sample);
        };
        sample();
        Reflect.set(element, 'finishFoldSample', () => {
          cancelAnimationFrame(frame);
          return [...heights, element.getBoundingClientRect().height];
        });
      });
      if (key) await toggle.press(key);
      else await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
      assert.equal(await content.evaluate((element: HTMLElement) => element.inert), !expanded);
      await expect
        .poll(() => content.evaluate((element) => element.getAnimations().length))
        .toBe(0);
      const heights = await content.evaluate(
        (element) => Reflect.get(element, 'finishFoldSample')() as number[],
      );
      const [before] = heights;
      const after = heights.at(-1);
      const fullHeight = expanded ? after : before;
      assert.equal(expanded ? before : after, 0);
      assert.ok(fullHeight && heights.some((height) => height > 0 && height < fullHeight));
    };
    await expect(editor).toBeEditable();
    await editor.fill('Keep the original draft');
    await expect(projectList.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await page.mouse.move(700, 300);
    await expect(pin).toHaveCSS('opacity', '0');
    await expect(pin).toHaveCSS('pointer-events', 'none');
    const rowWidths = () =>
      sessionRow('Session B').evaluate((node) => ({
        session: node.clientWidth,
        heading: node.parentElement!.clientWidth,
      }));
    const idleWidths = await rowWidths();
    assert.equal(idleWidths.session, idleWidths.heading);
    await row('Session B').hover();
    await expect(pin).toHaveCSS('opacity', '1');
    const pinIcon = await pin.locator('svg').innerHTML();
    assert.ok((await rowWidths()).session < idleWidths.session);
    await page.mouse.move(700, 300);
    await expect(pin).toHaveCSS('opacity', '0');
    assert.deepEqual(await rowWidths(), idleWidths);
    await row('Session B').focus();
    await page.keyboard.press('Tab');
    await expect(pin).toBeFocused();
    await expect(pin).toHaveCSS('opacity', '1');
    await expect(
      page.locator('.session-heading').getByRole('button', { name: /更多操作/u }),
    ).toHaveCount(0);
    await open('Session A');
    await menuItem('从当前会话创建分支').click();
    await expect(contextMenu).toBeHidden();
    const forkDenied = page.getByRole('status').filter({
      hasText: '会话或子 Agent 正在运行，结束后可以创建分支。',
    });
    await expect(forkDenied).toBeVisible();
    await forkDenied.getByRole('button', { name: '关闭提示' }).click();
    await expect(row('Session A（分支）')).toHaveCount(0);
    await keepOriginalView();
    await open('Session B');
    assert.deepEqual(await contextMenu.getByRole('menuitem').allTextContents(), primaryActions);
    await expect(contextMenu.locator('[aria-haspopup="menu"]')).toHaveCount(0);
    await page.screenshot({ path: path.join(artifact, `session-context-menu-${colorScheme}.png`) });
    await menuItem('新建分区…').click();
    await sectionName.fill('验收记录');
    await sectionDialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(sectionDialog).toHaveCount(0);
    await expect(section).toHaveCount(0);
    await keepOriginalView();

    await open('Session B');
    await menuItem('新建分区…').click();
    await sectionName.fill('验收记录');
    await page.evaluate(() => {
      window.sessionShellFixture.hold();
      window.sessionShellFixture.rejectNextSidebarWrite();
    });
    await saveSection.click();
    await page.waitForFunction(() => window.sessionShellFixture.pending('sidebar-change') === 1);
    await expect(saveSection).toBeDisabled();
    await expect(section).toHaveCount(0);
    await expect(sessionRow('Session B')).toBeVisible();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await expect(saveSection).toBeEnabled();
    await expect(sectionName).toHaveValue('验收记录');
    await expect(page.locator('.native-toast-card')).toBeVisible();
    await saveSection.click();
    await expect(sectionDialog).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await expect(sessionRow('Session B')).toHaveCount(1);
    await expect(projectList.getByRole('button', { name: 'Session B', exact: true })).toHaveCount(
      0,
    );

    await page.evaluate(() => window.sessionShellFixture.hold());
    await row('Session B').hover();
    await pin.click();
    await page.waitForFunction(() => window.sessionShellFixture.pending('sidebar-change') === 1);
    await expect(pin).toBeDisabled();
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await keepOriginalView();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await page.mouse.move(700, 300);
    await expect(unpin).toHaveCSS('opacity', '0');
    const pinnedIdleWidths = await rowWidths();
    assert.equal(pinnedIdleWidths.session, pinnedIdleWidths.heading);
    await row('Session B').hover();
    await expect(unpin).toHaveCSS('opacity', '1');
    assert.notEqual(await unpin.locator('svg').innerHTML(), pinIcon);
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeFocused();
    await expect(sessionRow('Session B')).toHaveCount(1);
    const groupPlacement = await page.evaluate(() => {
      const groups = ['置顶', '验收记录', '项目'].map((name) =>
        document.querySelector(`section[aria-label="${name}"]`),
      );
      return {
        sameParent: groups.every((group) => group?.parentElement === groups[0]?.parentElement),
        inlinePositions: groups.map(
          (group) =>
            group
              ?.querySelector(':scope > .sidebar-navigation-heading .session-section-toggle > span')
              ?.getBoundingClientRect().left,
        ),
        topPositions: groups.map((group) => group?.getBoundingClientRect().top),
        bottomPositions: groups.map((group) => group?.getBoundingClientRect().bottom),
      };
    });
    assert.ok(groupPlacement.sameParent);
    assert.ok(groupPlacement.inlinePositions.every((left) => left !== undefined));
    assert.equal(new Set(groupPlacement.inlinePositions).size, 1);
    const [pinTop, sectionTop, projectTop] = groupPlacement.topPositions;
    const [pinBottom, sectionBottom] = groupPlacement.bottomPositions;
    assert.ok(pinTop != null && sectionTop != null && projectTop != null);
    assert.ok(pinTop < sectionTop && sectionTop < projectTop);
    assert.ok(pinBottom != null && sectionBottom != null);
    assert.equal(sectionTop - pinBottom, 8);
    assert.equal(projectTop - sectionBottom, 8);
    const expectTransparentHeading = async (toggle: Locator) => {
      await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(toggle).toHaveCSS('background-image', 'none');
      await expect(toggle).toHaveCSS('box-shadow', 'none');
    };
    for (const toggle of [pinToggle, sectionToggle, projectToggle]) {
      await toggle.hover();
      await expectTransparentHeading(toggle);
      await page.mouse.down();
      try {
        assert.ok(await toggle.evaluate((element) => element.matches(':active')));
        await expectTransparentHeading(toggle);
      } finally {
        await page.mouse.move(700, 300);
        await page.mouse.up();
      }
      await toggle.focus();
      await expectTransparentHeading(toggle);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(toggle).toBeFocused();
      assert.ok(await toggle.evaluate((element) => element.matches(':focus-visible')));
      await expectTransparentHeading(toggle);
      await expect(toggle).toHaveCSS('outline-style', 'solid');
      const arrowGap = await toggle.evaluate((element) => {
        const label = element.querySelector('span')!.getBoundingClientRect();
        const arrow = element.querySelector('svg')!.getBoundingClientRect();
        return arrow.left - label.right;
      });
      assert.ok(arrowGap >= 0 && arrowGap <= 8);
    }
    await editor.focus();
    await page.screenshot({
      path: path.join(artifact, `session-sidebar-organized-${colorScheme}.png`),
    });
    await verifyFoldMotion(pinToggle, false);
    await expect(row('Session B')).toBeHidden();
    const workspaceToggle = projectList.getByRole('button', { name: 'Workspace', exact: true });
    await expect(workspaceToggle).toBeVisible();
    await verifyFoldMotion(pinToggle, true, 'Enter');
    await expect(row('Session B')).toBeVisible();
    await verifyFoldMotion(workspaceToggle, false);
    await expect(row('Session A')).toBeHidden();
    await verifyFoldMotion(projectToggle, false);
    await expectTransparentHeading(projectToggle);
    await expect(workspaceToggle).toBeHidden();
    await expect(projectList.getByRole('button', { name: '添加项目', exact: true })).toBeVisible();
    await expect(row('Session B')).toBeVisible();
    await keepOriginalView();
    await verifyFoldMotion(projectToggle, true, 'Space');
    await expect(workspaceToggle).toHaveAttribute('aria-expanded', 'false');
    await verifyFoldMotion(workspaceToggle, true, 'Enter');
    await expect(row('Session A')).toBeVisible();
    if (colorScheme === 'dark') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const content = await foldContent(workspaceToggle);
      await expect(content).toHaveCSS('transition-property', 'none');
      await workspaceToggle.click();
      assert.equal(await content.evaluate((element) => element.getBoundingClientRect().height), 0);
      await workspaceToggle.press('Enter');
      await expect(row('Session A')).toBeVisible();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }

    await open('Session B');
    await expect(menuItem('取消置顶')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(menuItem('取消置顶')).toBeHidden();
    await page.evaluate(() => {
      window.sessionShellFixture.hold();
      window.sessionShellFixture.rejectNextSidebarWrite();
    });
    await row('Session B').hover();
    await unpin.click();
    await page.waitForFunction(() => window.sessionShellFixture.pending('sidebar-change') === 1);
    await expect(unpin).toBeDisabled();
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await keepOriginalView();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await expect(unpin).toBeEnabled();
    await unpin.click();
    await expect(pinned).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeFocused();
    await keepOriginalView();
    await verifyFoldMotion(sectionToggle, false);
    await expect(row('Session B')).toBeHidden();
    await verifyFoldMotion(sectionToggle, true, 'Space');
    await expect(row('Session B')).toBeVisible();

    await expect
      .poll(() =>
        page.evaluate(async () => {
          const draft = await window.sessionShellFixture.bridge.request({
            method: 'draft.read',
            generation: 1,
            sessionId: 'a',
          });
          return draft && 'content' in draft ? draft.content : undefined;
        }),
      )
      .toBe('Keep the original draft');
    await page.evaluate(() => window.remountSessionShellFixture());
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await keepOriginalView();
    await open('Session B');
    await expect(
      contextMenu.getByRole('menuitemradio', { name: '验收记录', exact: true }),
    ).toHaveAttribute('aria-checked', 'true');
    await menuItem('移出分区').click();
    await expect(projectList.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();

    await open('Session B');
    await menuItem('标记为未读').click();
    const unreadDot = sessionRow('Session B').locator('.session-unread-dot');
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await expect(unreadDot).toHaveCSS('width', '8px');
    await row('Session B').hover();
    await expect(unreadDot).toHaveCSS('display', 'none');
    await expect(pin).toHaveCSS('opacity', '1');
    await expect(sessionRow('Session B')).toHaveAttribute('aria-description', /未读/u);
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await open('Session B');
    await menuItem('标记为已读').click();
    await expect(unreadDot).toHaveCount(0);
    await expect(contextMenu).toBeHidden();
    await row('Session B').focus();
    await page.keyboard.press('Shift+F10');
    await expect(menuItem('重命名')).toBeFocused();
    await page.keyboard.press('End');
    await expect(menuItem('永久删除')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(menuItem('复制为 Markdown')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(contextMenu).toBeHidden();
    await keepOriginalView();
    const targetOperations = await page.evaluate(() =>
      window.sessionShellFixture.requests.filter(
        (request) =>
          request.method === 'session.window.open' ||
          request.method === 'session.directory.copyMarkdown',
      ),
    );
    assert.deepEqual(targetOperations, [
      { method: 'session.directory.copyMarkdown', generation: 1, sessionId: 'b' },
    ]);

    const openSectionMenu = async (name: string, viaMore = false) => {
      const group = page.getByRole('region', { name, exact: true });
      const heading = group.getByRole('button', { name, exact: true });
      if (viaMore) {
        await heading.hover();
        await group.getByRole('button', { name: `${name} 更多操作`, exact: true }).click();
      } else {
        await heading.click({ button: 'right' });
      }
      const menu = page.getByRole('menu', { name: `${name} 更多操作`, exact: true });
      await menu.waitFor();
      return menu;
    };
    const initialMenu = await openSectionMenu('验收记录', true);
    assert.deepEqual(await initialMenu.getByRole('menuitem').allTextContents(), [
      '重命名',
      '全部标为已读',
      '新建分区',
      '移除分区',
    ]);
    await expect(menuItem('全部标为已读')).toBeDisabled();
    await page.screenshot({
      path: path.join(artifact, `session-section-menu-${colorScheme}.png`),
    });
    await menuItem('新建分区').click();
    await sectionName.fill('空分区');
    await saveSection.click();
    const emptySection = page.getByRole('region', { name: '空分区', exact: true });
    await expect(emptySection).toBeVisible();
    await expect(emptySection.locator('.session-row')).toHaveCount(0);

    await sectionToggle.click();
    await expect(sectionToggle).toHaveAttribute('aria-expanded', 'false');
    await openSectionMenu('验收记录');
    await expect(
      page.locator('section[aria-label="验收记录"] .session-section-toggle'),
    ).toHaveAttribute('aria-expanded', 'false');
    await menuItem('重命名').click();
    const renameSection = page.getByRole('dialog', { name: '重命名分区' });
    const renameName = renameSection.getByRole('textbox', { name: '分区名称' });
    const renameSave = renameSection.getByRole('button', { name: '保存', exact: true });
    await expect(renameName).toHaveValue('验收记录');
    await expect(renameName).toBeFocused();
    await renameName.fill('空分区');
    await renameSave.click();
    await expect(renameSection.getByRole('alert')).toContainText('已有同名分区');
    await expect(renameName).toHaveValue('空分区');
    await renameName.fill('交付检查');
    await renameSave.click();
    const renamedSection = page.getByRole('region', { name: '交付检查', exact: true });
    const renamedToggle = renamedSection.getByRole('button', { name: '交付检查', exact: true });
    await expect(renamedToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(section).toHaveCount(0);
    await renamedToggle.press('Enter');
    for (const name of ['Session A', 'Session B']) {
      await open(name);
      await contextMenu.getByRole('menuitemradio', { name: '交付检查', exact: true }).click();
      await expect(renamedSection.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await open('Session B');
    await menuItem('置顶').click();
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    for (const name of ['Session A', 'Session B']) {
      await open(name);
      await menuItem('标记为未读').click();
      await expect(sessionRow(name).locator('.session-unread-dot')).toHaveCount(1);
    }
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await expect(unpin).toHaveCSS('opacity', '0');
    await pinned.screenshot({ path: path.join(artifact, `pinned-unread-${colorScheme}.png`) });
    await row('Session B').hover();
    await expect(unreadDot).toHaveCSS('display', 'none');
    await expect(unpin).toHaveCSS('opacity', '1');
    await pinned.screenshot({ path: path.join(artifact, `pinned-hover-${colorScheme}.png`) });
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await expect(unpin).toHaveCSS('opacity', '0');
    await openSectionMenu('交付检查');
    await menuItem('全部标为已读').click();
    await expect(page.locator('.session-unread-dot')).toHaveCount(0);
    await openSectionMenu('交付检查');
    await expect(menuItem('全部标为已读')).toBeDisabled();
    await menuItem('移除分区').click();
    await expect(renamedSection).toHaveCount(0);
    await expect(projectList.getByRole('button', { name: 'Session A', exact: true })).toBeVisible();
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await expect(projectToggle).toBeFocused();
    await expect(emptySection).toBeVisible();
    await keepOriginalView();

    await open('Session B');
    await menuItem('从当前会话创建分支').click();
    await expect(row('Session B（分支）')).toBeVisible();
    await expect(sessionRow('Session B（分支）')).toHaveAttribute('aria-current', 'page');
    await expect(row('Session B')).toBeVisible();
    assert.deepEqual(errors, []);
    return { colorScheme, groupPlacement, targetOperations };
  } finally {
    await page.close();
  }
}

async function rowActionColors(action: Locator) {
  return action.evaluate((button) => {
    const sample = document.createElement('span');
    button.append(sample);
    try {
      sample.style.color = 'var(--muted-foreground)';
      const muted = getComputedStyle(sample).color;
      sample.style.color = 'var(--foreground)';
      return { muted, highlighted: getComputedStyle(sample).color };
    } finally {
      sample.remove();
    }
  });
}

// Row transitions can precede the spinner in getAnimations(). Compare the
// rotation explicitly, both at mount and across the six frames after a reorder.
async function verifySharedPhase(spinners: Locator, frameCount = 0) {
  const frames = await spinners.evaluateAll(async (nodes, count) => {
    const result = [];
    for (let frame = 0; frame < (count || 1); frame++) {
      if (count) await new Promise(requestAnimationFrame);
      result.push(
        nodes.map((node) => {
          const rotation = node
            .getAnimations()
            .find(
              (animation) =>
                animation instanceof CSSAnimation &&
                animation.animationName === 'loading-ring-rotate',
            );
          return { start: rotation?.startTime, time: rotation?.currentTime };
        }),
      );
    }
    return result;
  }, frameCount);
  for (const times of frames) {
    assert.ok(times.length >= 2);
    assert.ok(
      times.every(
        ({ start, time }) => start === 0 && typeof time === 'number' && time === times[0]?.time,
      ),
      `Session loading rings are out of phase: ${JSON.stringify(frames)}`,
    );
  }
}

async function verifySpinnerAfterReorder(page: Page, url: string) {
  await page.goto(`${url}?turn-notifications=1`);
  const rows = page.locator('.session-row');
  const running = page.locator('.session-row [aria-label="会话运行中"]');
  await rows.first().waitFor();
  await page.evaluate(() => {
    window.sessionShellFixture.setTurn('a', 'running', 'run-a', 1000);
    window.sessionShellFixture.setTurn('b', 'completed');
  });
  await expect(running).toHaveCount(1);
  const before = await running.elementHandle();
  await page.evaluate(() => window.sessionShellFixture.setTurn('b', 'running', 'later-b', 2000));
  await expect(rows.first()).toHaveAttribute('aria-label', 'Session B');
  await expect(running).toHaveCount(2);
  assert.equal(await before?.evaluate((node) => node.isConnected), true);
  await verifySharedPhase(running, 6);
}

async function verifySessionRowLoading(page: Page) {
  const row = page.locator('.session-row[aria-label="Session B"]');
  const spinner = row.locator('[data-slot="spinner"][aria-label="会话运行中"]');
  const title = row.locator('.nav-copy');
  await spinner.waitFor();
  const spinners = page.locator('.session-row [data-slot="spinner"]');
  await verifySharedPhase(spinners);
  await page.evaluate(() => window.sessionShellFixture.setTurn('b', 'completed'));
  await spinner.waitFor({ state: 'detached' });
  await page.evaluate(() => window.sessionShellFixture.setTurn('b', 'running', 'later-b'));
  await spinner.waitFor();
  await verifySharedPhase(spinners);
  assert.ok(
    await row.evaluate((node) => node.clientWidth === node.parentElement!.clientWidth),
    'the session button fills the whole row',
  );
  const loadingPosition = () =>
    spinner.evaluate((node: HTMLSpanElement) => [node.offsetLeft, node.offsetTop]);
  await expect(spinner).toHaveCSS('width', '14px');
  await expect(spinner).toHaveCSS('animation-name', 'loading-ring-rotate');
  const bounds = await title.boundingBox();
  assert.ok(bounds);
  const position = await loadingPosition();
  const sample = async (phase: string, loading = true) => {
    if (loading) {
      await expect(spinner).toBeVisible();
      assert.deepEqual(await loadingPosition(), position, phase);
      assert.deepEqual(await title.boundingBox(), bounds, phase);
    } else {
      await expect(spinner).toHaveCSS('display', 'none');
      const hovered = await title.boundingBox();
      assert.ok(hovered);
      assert.deepEqual(hovered, { ...bounds, width: hovered.width }, phase);
      assert.ok(hovered.width > bounds.width, 'the hidden indicator releases its space');
    }
    assert.equal(await row.getAttribute('aria-description'), '正在工作', phase);
    return { phase, loading };
  };
  const phases = [await sample('idle')];
  await row.hover();
  phases.push(await sample('hovered', false));
  assert.equal(
    await page.locator('.session-row[aria-label="Session A"] [data-slot="spinner"]').isVisible(),
    true,
  );
  await page.mouse.move(1100, 650);
  phases.push(await sample('pointer left'));
  await verifySharedPhase(spinners);
  await row.click({ button: 'right' });
  const menu = page.locator('.session-menu[role="menu"]');
  await menu.waitFor();
  await page.mouse.move(1100, 650);
  phases.push(await sample('menu open'));
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await expect(row).toBeFocused();
  phases.push(await sample('menu closed and session focused'));
  return phases;
}

async function verifyWindowsBackdropLayout(page: Page, url: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${url}?settings-geometry=1`);
  await expect(page.locator('.native-window-titlebar')).toBeVisible();
  const results = [];
  const measure = () =>
    page.evaluate(() => {
      const html = document.documentElement;
      const previousMaterial = html.dataset.windowMaterial;
      const selectors = [
        '.native-window-titlebar',
        '.client-panels',
        '#navigation .client-sidebar-panel',
        '.client-content-frame',
        '.session-header',
        '.composer',
        '#details',
      ];
      const panels = selectors.map((selector) => {
        const panel = document.querySelector(selector);
        if (!panel) throw Error(`Missing Windows layout element: ${selector}`);
        return panel;
      });
      const modes = (['mica', 'acrylic', 'none'] as const).map((material) => {
        html.dataset.windowMaterial = material;
        const workspace = getComputedStyle(panels[1]!);
        const navigationPanel = panels[2]!.closest('#navigation')!;
        const windowFrame = panels[0]!.parentElement!;
        const navigationSurface = getComputedStyle(windowFrame, '::after');
        const contentSurface = getComputedStyle(windowFrame, '::before');
        return {
          material,
          layout: panels.map((panel) => {
            const { x, y, width, height } = panel.getBoundingClientRect();
            return [x, y, width, height];
          }),
          navigationBlur: navigationSurface.backdropFilter,
          navigationWidth: navigationPanel.getBoundingClientRect().width,
          navigationSurfaceWidth: Number.parseFloat(navigationSurface.width),
          contentSurfaceLeft: Number.parseFloat(contentSurface.left),
          toolbarBackground: getComputedStyle(panels[0]!).backgroundColor,
          sidebarBackground: getComputedStyle(panels[2]!).backgroundColor,
          contentSurfaceBackground: contentSurface.backgroundColor,
          contentBackground: getComputedStyle(panels[3]!).backgroundColor,
          radius: workspace.borderRadius,
          shadow: workspace.boxShadow,
          outline: getComputedStyle(panels[1]!, '::after').content,
        };
      });
      html.dataset.windowMaterial = previousMaterial;
      return modes;
    });
  const verifyLayout = async (width: number) => {
    // The native titlebar updates its divider offset on the next layout frame.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    const modes = await measure();
    const mica = modes[0]!;
    assert.deepEqual(mica.layout[0], [0, 0, width, 40]);
    assert.deepEqual(mica.layout[1], [0, 40, width, 810]);
    const header = page.locator('.native-window-titlebar .session-header');
    await expect(header.locator('.breadcrumb strong')).toBeVisible();
    await expect(page.locator('.client-main-panel .session-header')).toHaveCount(0);
    const headerGeometry = await header.evaluate((node) => {
      const title = node.querySelector('strong')!.getBoundingClientRect();
      const actions = [...node.querySelectorAll<HTMLButtonElement>('button')].map((button) => {
        const { height, right, top } = button.getBoundingClientRect();
        return {
          right,
          center: top + height / 2,
          region: getComputedStyle(button).getPropertyValue('-webkit-app-region'),
        };
      });
      const panel = document.querySelector<HTMLElement>('.client-main-panel')!;
      const host = node.parentElement!;
      const separator = getComputedStyle(host, '::after');
      const toolbar = host.parentElement!;
      const underline = getComputedStyle(toolbar.nextElementSibling!, '::after');
      const heading = node.querySelector('.session-header-heading')!;
      const divider = getComputedStyle(heading, '::before');
      const resizeGrip = getComputedStyle(
        document.querySelector('#navigation-resize')!,
        '::before',
      );
      const contentLeft = panel.getBoundingClientRect().left;
      const navigationRight = document.querySelector('#navigation')!.getBoundingClientRect().right;
      return {
        y: title.top + title.height / 2,
        actions,
        contentOffset: panel.style.getPropertyValue('--session-header-height'),
        background: getComputedStyle(host).backgroundColor,
        separator: [separator.height, separator.right, separator.borderLeftWidth],
        titleInset: title.left - contentLeft,
        divider: [divider.top, divider.bottom, divider.height, divider.width],
        dividerOffset:
          heading.getBoundingClientRect().left + Number.parseFloat(divider.left) - navigationRight,
        dividerMatchesResizeGrip: divider.backgroundColor === resizeGrip.backgroundColor,
        underline: [
          Number.parseFloat(underline.left) - contentLeft,
          underline.bottom,
          underline.borderBottomWidth,
        ],
      };
    });
    assert.equal(headerGeometry.y, 20);
    assert.equal(headerGeometry.contentOffset, '0px');
    assert.equal(headerGeometry.background, 'rgba(0, 0, 0, 0)');
    assert.deepEqual(headerGeometry.separator, ['18px', '-9px', '1px']);
    assert.deepEqual(headerGeometry.divider, ['0px', '0px', '40px', '1px']);
    assert.ok(Math.abs(headerGeometry.dividerOffset) < 0.05, JSON.stringify(headerGeometry));
    assert.equal(headerGeometry.dividerMatchesResizeGrip, true);
    const navigationResize = page.locator('#navigation-resize');
    const handle = (await navigationResize.boundingBox())!;
    await page.mouse.move(handle.x + 0.5, handle.y + 60);
    await expect
      .poll(() =>
        navigationResize.evaluate((node) => {
          const body = getComputedStyle(node, '::before');
          const titlebar = getComputedStyle(
            document.querySelector('.native-window-titlebar')!,
            '::after',
          );
          return [body.width, body.backgroundColor, titlebar.width, titlebar.backgroundColor];
        }),
      )
      .toEqual(['1px', 'rgb(38, 132, 237)', '1px', 'rgb(38, 132, 237)']);
    await page.mouse.move(100, 125);
    assert.ok(Math.abs(headerGeometry.titleInset - 16) < 0.05);
    assert.equal(headerGeometry.underline[1], '810px');
    assert.equal(headerGeometry.underline[2], '1px');
    assert.ok(Math.abs(Number(headerGeometry.underline[0])) < 0.05);
    assert.ok(headerGeometry.actions.length > 0);
    assert.ok(
      headerGeometry.actions.every(
        ({ right, center, region }) =>
          right <= width - 144 && center === 20 && region === 'no-drag',
      ),
    );
    for (const mode of modes) {
      assert.deepEqual(mode.layout, mica.layout, `${width}px ${mode.material}`);
      assert.equal(mode.radius, '0px');
      assert.equal(mode.shadow, 'none');
      assert.equal(mode.outline, 'none');
      assert.notEqual(mode.contentBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.toolbarBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.sidebarBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.contentSurfaceBackground, mode.contentBackground);
      assert.ok(Math.abs(mode.navigationSurfaceWidth - mode.navigationWidth) < 0.05);
      assert.ok(Math.abs(mode.contentSurfaceLeft - mode.navigationWidth) < 0.05);
      assert.equal(mode.navigationBlur === 'none', mode.material === 'none');
    }
    return modes;
  };
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 850 });
    results.push({ width, detailsOpen: false, modes: await verifyLayout(width) });
    if (width === 1280) {
      const tabs = page.getByRole('button', { name: '浏览面板', exact: true });
      const tabsAppearance = () =>
        tabs.evaluate((button) => ({
          background: getComputedStyle(button).backgroundColor,
          icon: button.querySelector('svg')!.innerHTML,
        }));
      const closedAppearance = await tabsAppearance();
      await tabs.click();
      await expect(tabs).toHaveAttribute('aria-expanded', 'true');
      await expect(
        page.locator('#session-tabs').getByRole('button', { name: '关闭浏览面板', exact: true }),
      ).toBeVisible();
      const selectedTab = page.getByRole('tab', { selected: true });
      const activeChip = page.locator('#session-tabs .session-tab[data-active="true"]');
      await expect(activeChip).toHaveCSS('border-top-width', '0px');
      await expect(activeChip).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await selectedTab.press('ArrowLeft');
      await expect(selectedTab).toHaveCSS('outline-width', '2px');
      await expect
        .poll(async () => (await page.locator('#details').boundingBox())?.width)
        .toBeGreaterThan(0);
      results.push({ width, detailsOpen: true, modes: await verifyLayout(width) });
      await page.mouse.move(600, 300);
      const openAppearance = await tabsAppearance();
      assert.equal(openAppearance.icon, closedAppearance.icon);
      await expect
        .poll(async () => (await tabsAppearance()).background)
        .not.toBe(closedAppearance.background);
      await tabs.click();
      await expect(tabs).toHaveAttribute('aria-expanded', 'false');
      await expect(tabs).toBeFocused();
      await page.mouse.move(600, 300);
      await expect.poll(tabsAppearance).toEqual(closedAppearance);
    }
  }
  return results;
}

async function verifyWorkspaceName(page: Page, url: string, artifact: string, theme: string) {
  await page.goto(`${url}?worktree-navigation=1&rename-workspaces=1`);
  const project = page.locator('.workspace-group').first();
  const row = project.locator('.space-row');
  const more = project.locator('.space-more');
  const edit = page.getByRole('menuitem', { name: '编辑名称', exact: true });
  const dialog = page.getByRole('dialog', { name: '编辑项目名称' });
  const input = dialog.getByRole('textbox', { name: '项目名称' });
  const draft = page.locator('.composer textarea');
  await expect(draft).toHaveValue('Draft A');
  await expect(row).toHaveText('Workspace');
  const expanded = await row.getAttribute('aria-expanded');

  await row.hover();
  const actions = project.locator('.sidebar-actions button');
  await expect(actions).toHaveCount(2);
  await expect(actions.nth(0)).toHaveAccessibleName('Workspace 更多操作');
  await expect(actions.nth(1)).toHaveAccessibleName('在 Workspace 中新建对话');
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Workspace 更多操作', exact: true });
  await expect(menu.getByRole('menuitem')).toHaveText(['编辑名称', '移除项目']);
  await expect(row).toHaveAttribute('aria-expanded', expanded!);
  await menu.screenshot({ path: path.join(artifact, `sidebar-${theme}-rename-menu.png`) });
  await edit.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Workspace');
  assert.deepEqual(
    await input.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]),
    [0, 9],
  );
  await input.fill('取消的名称');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(row).toHaveText('Workspace');

  await page.keyboard.press('Enter');
  await expect(edit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await input.fill('   ');
  await input.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('请输入项目名称。');
  await expect(input).toBeFocused();
  await page.evaluate(() => {
    const bridge = window.sessionShellFixture.bridge;
    const original = bridge.request.bind(bridge);
    bridge.request = async (request) => {
      if (request.method !== 'workspace.rename') return original(request);
      bridge.request = original;
      await new Promise<void>((resolve) => Reflect.set(window, 'settleRename', resolve));
      throw Error('workspace_name_unavailable');
    };
  });
  const name = '项目显示名';
  await input.fill(name);
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await expect(row).toHaveText('Workspace');
  await page.evaluate(() => Reflect.get(window, 'settleRename')());
  const failureToast = dialog.locator('.native-toast');
  await expect(failureToast).toContainText('项目名称保存失败，请重试。');
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveValue(name);
  await expect(row).toHaveText('Workspace');
  await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-rename-retry.png`) });
  await failureToast.getByRole('button', { name: '关闭提示' }).click();
  await expect(failureToast).toHaveCount(0);

  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(row).toHaveText(name);
  await expect(row).toHaveAttribute('aria-expanded', expanded!);
  await expect(project.getByRole('button', { name: 'Session A', exact: true })).toBeVisible();
  await expect(draft).toHaveValue('Draft A');
  await expect(page.locator('.workspace-group').nth(1).locator('.space-row')).toHaveText(
    'Worktree project',
  );
  await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-rename-saved.png`) });

  await page.reload();
  await expect(row).toHaveText(name);
  await expect(draft).toHaveValue('Draft A');
  await row.hover();
  await project.getByRole('button', { name: `在 ${name} 中新建对话`, exact: true }).click();
  await expect(page.getByRole('button', { name: '项目', exact: true })).toHaveText(name);
  await expect(draft).toBeEditable();
  await expect(draft).toBeFocused();
}

async function verifyLeftDividerResize(page: Page) {
  const divider = page.locator('#navigation-resize');
  const drag = async (delta: number) => {
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 100;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 6 });
    await page.mouse.up();
  };
  const initial = (await divider.boundingBox())!;
  await drag(48);
  const resized = (await divider.boundingBox())!;
  assert.ok(resized.x > initial.x + 30);
  await page.mouse.dblclick(resized.x + resized.width / 2, resized.y + 100);
  await expect(page.getByRole('button', { name: '收起侧栏', exact: true })).toBeVisible();
  assert.equal((await divider.boundingBox())?.x, resized.x);
  await drag(initial.x - resized.x);
  assert.ok(Math.abs((await divider.boundingBox())!.x - initial.x) < 1);
}

async function verifyRightDividerFeedback(page: Page) {
  const tabs = page.getByRole('button', { name: '浏览面板', exact: true });
  await tabs.click();
  await page.waitForFunction(
    () => (document.querySelector('#details')?.getBoundingClientRect().width ?? 0) >= 280,
  );
  const divider = page.locator('#details-resize');
  const line = () =>
    divider.evaluate((node) => {
      const { backgroundColor, width } = getComputedStyle(node, '::before');
      return { backgroundColor, width };
    });
  await page.mouse.move(100, 125);
  const idle = await line();
  const hover = { backgroundColor: 'rgb(38, 132, 237)', width: '1px' };
  const dragging = { ...hover, width: '3px' };
  assert.notEqual(idle.backgroundColor, hover.backgroundColor);
  const box = (await divider.boundingBox())!;
  const x = box.x + 0.5;
  const y = box.y + 60;
  await page.mouse.move(x, y);
  await expect(divider).toHaveAttribute('data-separator', 'hover');
  assert.deepEqual(await line(), idle);
  await page.mouse.move(x + 40, y);
  assert.deepEqual(await line(), idle);

  await page.mouse.move(x, y);
  await expect.poll(line).toEqual(hover);
  await page.mouse.move(x, -10);
  assert.deepEqual(await line(), idle);

  await page.mouse.move(x, y);
  await expect.poll(line).toEqual(hover);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(line).toEqual(idle);
  await page.mouse.move(x, y + 1);
  await expect(divider).toHaveAttribute('data-separator', 'hover');
  assert.deepEqual(await line(), idle);
  await page.mouse.down();
  assert.deepEqual(await line(), dragging);
  await page.mouse.move(x - 44, y);
  await expect(divider).toHaveAttribute('data-separator', 'active');
  await expect.poll(line).toEqual(dragging);
  await divider.dispatchEvent('pointercancel', { pointerType: 'mouse', pointerId: 1 });
  await expect.poll(line).toEqual(idle);
  await page.mouse.up();

  const resized = (await divider.boundingBox())!;
  assert.ok(resized.x < box.x - 30);
  const tabsStrip = page.getByRole('tablist', { name: '浏览面板标签页' });
  await page.mouse.dblclick(resized.x + 0.5, y);
  await expect(tabsStrip).toBeVisible();
  assert.equal((await divider.boundingBox())?.x, resized.x);
  await page.mouse.move(resized.x + 0.5, y);
  await expect.poll(line).toEqual(hover);
  await page.mouse.move(resized.x + 40, y);
  await expect.poll(line).toEqual(idle);
  await tabs.click();
  await expect(divider).toHaveAttribute('aria-disabled', 'true');
}

/** Exercise Native pending transitions with actual Sidebar controls and production CSS. */
export async function verifySidebarActions(browser: Browser, url: string, artifact: string) {
  const cases = [];
  for (const theme of ['light', 'dark'] as const) {
    const organization = await verifySessionSidebarOrganization(browser, url, artifact, theme);
    const page = await browser.newPage({
      viewport: { width: 1280, height: 850 },
      colorScheme: theme,
    });
    const errors: string[] = [];
    page.on('pageerror', (cause) => errors.push(cause.message));
    try {
      await verifySpinnerAfterReorder(page, url);
      await page.goto(`${url}?worktree-navigation=1&manage-sessions=1`);
      await page.waitForFunction(() => {
        const model = document.querySelector<HTMLButtonElement>('[data-model-trigger]');
        return model && !model.disabled;
      });
      await verifyLeftDividerResize(page);
      await verifyRightDividerFeedback(page);
      const sessionLoading = await verifySessionRowLoading(page);
      await page.evaluate(() => window.sessionShellFixture.setActive(false));
      await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).waitFor();
      const rowActions = '.space-new-session,.space-more';
      const selector = `.session-search-trigger,.space-add,${rowActions}`;
      const search = page.getByRole('button', { name: '搜索会话', exact: true });
      const add = page.getByRole('button', { name: '添加项目', exact: true });
      const appearance = (button: Locator) =>
        button.evaluate((node) => {
          const { backgroundColor, borderRadius, boxShadow, color, height, width } =
            getComputedStyle(node);
          const icon = node.querySelector('svg')!;
          return {
            backgroundColor,
            borderRadius,
            boxShadow,
            color,
            height,
            width,
            iconSize: [getComputedStyle(icon).width, getComputedStyle(icon).height],
          };
        });
      await page.evaluate((selector) => {
        const original = [...document.querySelectorAll(selector)].map((node) => ({
          node,
          parent: node.parentElement,
        }));
        Reflect.set(window, 'readSidebarActions', () =>
          [...document.querySelectorAll<HTMLButtonElement>(selector)].map((node, index) => {
            const parent = node.parentElement!;
            const buttonOpacity = Number(getComputedStyle(node).opacity);
            const groupOpacity = Number(getComputedStyle(parent).opacity);
            return {
              opacity: buttonOpacity * groupOpacity,
              buttonOpacity,
              groupOpacity,
              disabled: node.disabled,
              same: node === original[index]?.node && parent === original[index].parent,
            };
          }),
        );
      }, selector);
      type ActionSample = {
        opacity: number;
        buttonOpacity: number;
        groupOpacity: number;
        disabled: boolean;
        same: boolean;
      };
      const read = () =>
        page.evaluate(() => Reflect.get(window, 'readSidebarActions')() as ActionSample[]);
      const shown = async (target: string, opacity: number) => {
        await page.waitForFunction(
          ({ target, opacity }) =>
            [...document.querySelectorAll(target)].every(
              (node) =>
                Number(getComputedStyle(node).opacity) *
                  Number(getComputedStyle(node.parentElement!).opacity) ===
                opacity,
            ),
          { target, opacity },
        );
      };
      const hidden = () => shown(rowActions, 0);
      // Keep the real Native handlers, holding only the external picker/submission response.
      await page.evaluate(() => {
        const bridge = window.sessionShellFixture.bridge;
        const original = bridge.request.bind(bridge);
        bridge.request = async (request) => {
          if (request.method === 'workspace.pick' || request.method === 'submit') {
            Reflect.set(window, 'sidebarHeldMethod', request.method);
            await new Promise<void>((resolve) =>
              Reflect.set(window, 'releaseSidebarAction', resolve),
            );
            Reflect.set(window, 'sidebarHeldMethod', null);
            return null; // Cancel picker / unconfirmed submission, then recover normally.
          }
          return original(request);
        };
      });
      await page.mouse.move(1100, 650);
      await hidden();
      const initial = await read();
      assert.deepEqual(
        initial.map((item) => item.opacity),
        [1, 1, 0, 0, 0, 0],
      );
      const header = page.locator('.nav-label');
      const headerStyle = await appearance(search);
      assert.deepEqual(await appearance(add), headerStyle);
      await header.screenshot({ path: path.join(artifact, `sidebar-${theme}-header-idle.png`) });
      await search.hover();
      await expect
        .poll(async () => (await appearance(search)).backgroundColor)
        .not.toBe(headerStyle.backgroundColor);
      await search.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map((animation) => animation.finished));
      });
      const hoverStyle = await appearance(search);
      await add.hover();
      await expect.poll(() => appearance(add)).toEqual(hoverStyle);
      await header.screenshot({ path: path.join(artifact, `sidebar-${theme}-header-hover.png`) });
      await page.mouse.move(1100, 650);
      await expect.poll(() => appearance(add)).toEqual(headerStyle);
      await search.focus();
      await page.keyboard.press('Tab');
      await expect(add).toBeFocused();
      assert.equal(await add.evaluate((node) => node.matches(':focus-visible')), true);
      await page.keyboard.press('Shift+Tab');
      await expect(search).toBeFocused();
      // Even a stronger button opacity must not take ownership of row visibility.
      const override = await page.addStyleTag({ content: `${rowActions}{opacity:.65!important}` });
      await hidden();
      const overridden = await read();
      assert.ok(
        overridden.slice(2).every((item) => item.buttonOpacity === 0.65 && item.groupOpacity === 0),
      );
      await override.evaluate((node) => node.parentNode?.removeChild(node));
      // Clicking Add must not reveal either workspace's actions while the picker is open.
      await page.locator('.composer textarea').click();
      await add.click();
      await page.waitForFunction(
        () => Reflect.get(window, 'sidebarHeldMethod') === 'workspace.pick',
      );
      await expect(add).toBeDisabled();
      const picking = await read();
      assert.deepEqual(
        picking.slice(0, 2).map((item) => item.opacity),
        [1, 1],
      );
      assert.ok(picking.slice(1).every((item) => item.disabled));
      assert.ok(picking.slice(2).every((item) => item.opacity === 0));
      await page.mouse.move(1100, 650);
      await header.screenshot({ path: path.join(artifact, `sidebar-${theme}-header-picker.png`) });
      await page.locator('.space-heading').first().hover();
      await shown('.workspace-group:first-child .space-new-session', 1);
      assert.ok((await read()).slice(4).every((item) => item.opacity === 0));
      await page.evaluate(() => Reflect.get(window, 'releaseSidebarAction')());
      await expect(add).toBeEnabled();
      await page.locator('.composer textarea').click();
      await hidden();
      // Sample every painted frame through sending, pending and response recovery.
      await page.evaluate(() => {
        const read = Reflect.get(window, 'readSidebarActions') as () => ActionSample[];
        const state = { active: true, frames: [] as ActionSample[][] };
        Reflect.set(window, 'sidebarActionFrames', state);
        const tick = () => {
          if (!state.active) return;
          state.frames.push(read());
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      // Send the fixture's saved draft so this case can focus on the pending submission.
      const draft = page.locator('.composer textarea');
      await expect(draft).toHaveValue('Draft A');
      await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
      await page.waitForFunction(() => Reflect.get(window, 'sidebarHeldMethod') === 'submit');
      await expect(add).toBeDisabled();
      await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-sending.png`) });
      await page.evaluate(() => Reflect.get(window, 'releaseSidebarAction')());
      await expect(add).toBeEnabled();
      await expect(draft).toHaveValue('Draft A');
      await hidden();
      const frames = await page.evaluate(() => {
        const state = Reflect.get(window, 'sidebarActionFrames');
        state.active = false;
        return state.frames as ActionSample[][];
      });
      assert.ok(frames.some((frame) => frame.slice(1).every((item) => item.disabled)));
      assert.ok(frames.some((frame) => frame.slice(1).every((item) => !item.disabled)));
      assert.ok(
        frames.every(
          ([search, add, ...rows]) =>
            rows.length === initial.length - 2 &&
            search?.same &&
            search.opacity === 1 &&
            add?.same &&
            add.groupOpacity === 1 &&
            add.opacity === 1 &&
            rows.every(
              (item) =>
                item.opacity === 0 &&
                item.groupOpacity === 0 &&
                item.same &&
                item.buttonOpacity === 1,
            ),
        ),
      );
      const projectMore = page.locator('.space-more').first();
      const projectNew = page.locator('.space-new-session').first();
      const projectActionInset = () =>
        projectNew.evaluate((button) => {
          const row = button.closest('.space-heading')!.getBoundingClientRect();
          return row.right - button.getBoundingClientRect().right;
        });
      assert.equal(await projectActionInset(), 4);
      const moreIcon = projectMore.locator('svg');
      const newIcon = projectNew.locator('svg');
      const colors = await rowActionColors(projectMore);
      await page.locator('.space-row').first().hover();
      await expect(moreIcon).toHaveCSS('color', colors.muted);
      await expect(newIcon).toHaveCSS('color', colors.muted);
      await projectMore.hover();
      await expect(moreIcon).toHaveCSS('color', colors.highlighted);
      await expect(newIcon).toHaveCSS('color', colors.muted);
      await projectNew.hover();
      await expect(moreIcon).toHaveCSS('color', colors.muted);
      await expect(newIcon).toHaveCSS('color', colors.highlighted);
      assert.equal(await projectActionInset(), 4);
      await page
        .locator('.space-heading')
        .first()
        .screenshot({
          path: path.join(artifact, `sidebar-${theme}-project-action-hover.png`),
        });
      await page.mouse.move(1100, 650);

      // Keyboard access still reveals an otherwise hidden row.
      await page.locator('.space-row').first().focus();
      await page.keyboard.press('Tab');
      await expect(projectMore).toBeFocused();
      await expect(moreIcon).toHaveCSS('color', colors.muted);
      await page.keyboard.press('Tab');
      await expect(projectNew).toBeFocused();
      assert.equal(await projectActionInset(), 4);
      await expect(newIcon).toHaveCSS('color', colors.muted);
      await shown('.workspace-group:first-child .space-new-session', 1);
      assert.ok((await read()).slice(4).every((item) => item.opacity === 0));
      await page.locator('.space-heading').first().hover();
      await page.locator('.space-more').first().click();
      await page.mouse.move(1100, 650);
      assert.equal(
        await page.locator('.space-heading').first().getAttribute('data-menu-active'),
        'true',
      );
      assert.ok((await read()).slice(2, 4).every((item) => item.opacity === 1));
      await page.keyboard.press('Escape');
      await page.locator('.composer textarea').click();
      await hidden();
      assert.deepEqual(errors, []);
      assert.ok((await read()).every((item) => item.same));

      const tasks = page.getByRole('button', { name: '定时任务', exact: true });
      const plugins = page
        .getByRole('navigation', { name: '主要导航' })
        .getByRole('button', { name: '插件', exact: true });
      const newSession = page.getByRole('button', { name: '新对话', exact: true });
      const session = page.getByRole('button', { name: 'Session A', exact: true });
      const current = page.locator('#navigation [aria-current="page"]');
      const transparent = 'rgba(0, 0, 0, 0)';
      const highlightBackground =
        theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.07)';
      const expectNavigationBackground = async (target: Locator, color: string) => {
        await expect(target).toHaveCSS('background-color', color);
        await expect(target).toHaveCSS('background-image', 'none');
      };
      const expectPressBackground = async (
        action: Locator,
        background: string,
        idle: string,
        target = action,
      ) => {
        await action.hover();
        await expectNavigationBackground(target, background);
        await page.mouse.down();
        try {
          assert.equal(await action.evaluate((node) => node.matches(':active')), true);
          await expectNavigationBackground(target, background);
        } finally {
          await page.mouse.move(1100, 650);
          await page.mouse.up();
        }
        await expectNavigationBackground(target, idle);
      };
      const spaceHeadingRow = page.locator('.space-heading').first();
      const space = spaceHeadingRow.locator('.space-row');
      await expectPressBackground(space, highlightBackground, transparent, spaceHeadingRow);
      const sessionHeading = page.locator('.session-heading').filter({ has: session });
      await expectPressBackground(
        session,
        highlightBackground,
        highlightBackground,
        sessionHeading,
      );
      for (const action of [newSession, tasks, plugins]) {
        await expectNavigationBackground(action, transparent);
        await expectPressBackground(action, highlightBackground, transparent);
      }
      const navigationFrames = await tasks.evaluateHandle((button) => {
        const navigation = button.closest('#navigation')!;
        const samples: {
          current: boolean;
          background: string;
          tint: string;
          currentCount: number;
        }[] = [];
        const state = { recording: true, samples };
        const sample = () => {
          if (!state.recording) return;
          const style = getComputedStyle(button);
          samples.push({
            current: button.getAttribute('aria-current') === 'page',
            background: style.backgroundColor,
            tint: style.backgroundImage,
            currentCount: navigation.querySelectorAll('[aria-current="page"]').length,
          });
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        return state;
      });
      await tasks.click();
      await expect(page.locator('.scheduled-page')).toBeVisible();
      await page.mouse.move(1100, 650);
      await expect(current).toHaveText('定时任务');
      await expectNavigationBackground(tasks, highlightBackground);
      await expectPressBackground(tasks, highlightBackground, highlightBackground);

      await page.getByRole('button', { name: '新建', exact: true }).click();
      const name = page.getByRole('textbox', { name: '名称', exact: true });
      await name.click();
      await name.fill('定时任务草稿');
      await expect(name).toBeFocused();
      await expect(current).toHaveText('定时任务');
      await expectNavigationBackground(
        page.locator('.scheduled-tasks-navigation'),
        highlightBackground,
      );
      await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-scheduled-editor.png`) });
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await expect(name).toBeHidden();
      await expectNavigationBackground(tasks, highlightBackground);

      await plugins.click();
      await expect(page.locator('.kite-plugin-storefront h1')).toHaveText(/插件$/u);
      await page.mouse.move(1100, 650);
      await expect(current).toHaveText('插件');
      await expectNavigationBackground(plugins, highlightBackground);
      await expectNavigationBackground(tasks, transparent);

      await session.click();
      await expect(current).toHaveText('Session A');
      await expectNavigationBackground(plugins, transparent);
      await expectNavigationBackground(tasks, transparent);
      await expect(draft).toHaveValue('Draft A');
      await expect(page.getByText('Reply a', { exact: true })).toHaveCount(1);
      const scheduledNavigation = await navigationFrames.evaluate((state) => {
        state.recording = false;
        return state.samples;
      });
      await navigationFrames.dispose();
      assert.ok(scheduledNavigation.some((frame) => frame.current));
      for (const frame of scheduledNavigation) {
        assert.ok(frame.currentCount <= 1);
        if (frame.current) {
          assert.equal(frame.background, highlightBackground);
          assert.equal(frame.tint, 'none');
        }
      }

      await page.evaluate(() => {
        const fixture = window.sessionShellFixture;
        for (const id of ['c', 'd', 'e', 'f', 'g']) fixture.registerSession(id);
        const request = fixture.bridge.request.bind(fixture.bridge);
        fixture.bridge.request = async (input) => {
          const result = await request(input);
          if (!result || !('directory' in result) || !result.directory) return result;
          return {
            ...result,
            directory: {
              ...result.directory,
              workspaces: [
                ...result.directory.workspaces,
                { id: 'empty', name: 'Empty workspace', rootUri: 'file:///empty' },
              ],
            },
          };
        };
        fixture.publish();
      });
      const navigationColor = await tasks.evaluate((node) => getComputedStyle(node).color);
      const headingColor = theme === 'light' ? 'rgb(102, 102, 102)' : 'rgb(181, 181, 181)';
      const moreSessions = page.getByRole('button', { name: '展开更多', exact: true });
      const emptySpace = page.getByText('暂无聊天', { exact: true });
      const expectNavigationColor = async (labels: Locator, color = navigationColor) => {
        const colors = await labels.evaluateAll((nodes) =>
          nodes.map((node) => getComputedStyle(node).color),
        );
        assert.ok(colors.length > 0);
        assert.deepEqual([...new Set(colors)], [color]);
      };
      await expect(moreSessions).toBeVisible();
      await expect(emptySpace).toBeVisible();
      const directoryLabels = page.locator('.workspace-directory .nav-copy strong');
      const projectHeading = page
        .getByRole('complementary', { name: '项目与会话' })
        .locator('.nav-label');
      await expect(projectHeading.locator('> span')).toHaveText('项目');
      await expect(projectHeading.locator('> span')).toHaveCSS('color', headingColor);
      await expectNavigationColor(directoryLabels);
      await expect(moreSessions).toHaveCSS('color', navigationColor);
      await expect(emptySpace).toHaveCSS('color', navigationColor);
      await expectPressBackground(moreSessions, highlightBackground, transparent);
      await moreSessions.hover();
      await expectNavigationBackground(moreSessions, highlightBackground);
      await page.locator('#navigation').screenshot({
        path: path.join(artifact, `sidebar-${theme}-navigation-color.png`),
      });
      await moreSessions.click();
      await expect(moreSessions).toBeHidden();
      await expectNavigationBackground(sessionHeading, highlightBackground);
      await expectNavigationColor(directoryLabels);
      const unselectedSession = page.locator('.session-heading:not(.selected)').first();
      await expectPressBackground(
        unselectedSession.locator('.session-row'),
        highlightBackground,
        transparent,
        unselectedSession,
      );

      const rowStyle = (row: Locator) =>
        row.evaluate((node) => {
          const { height, paddingInlineStart, columnGap, borderRadius, fontSize, fontWeight } =
            getComputedStyle(node);
          return { height, paddingInlineStart, columnGap, borderRadius, fontSize, fontWeight };
        });
      const headingStyle = (heading: Locator) =>
        heading.evaluate((node) => {
          const { height, paddingInlineStart, fontSize, fontWeight } = getComputedStyle(node);
          return { height, paddingInlineStart, fontSize, fontWeight };
        });
      const primaryRow = await rowStyle(tasks);
      const primaryHeading = await headingStyle(projectHeading);
      assert.deepEqual(await rowStyle(page.locator('.space-row').first()), primaryRow);
      const primaryActions = page.locator('.primary-navigation .sidebar-navigation-row');
      assert.deepEqual(await expectNavigationAlignment(primaryActions), [
        '新对话',
        '资料空间',
        '定时任务',
        '插件',
      ]);
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      const settingsLabels = page.locator(
        '.native-settings-rail-heading, .native-settings-rail nav button > span',
      );
      const settingsHeadings = page.locator(
        '.native-settings-rail .sidebar-navigation-heading > span',
      );
      const appearanceCategory = page.getByRole('button', { name: '外观', exact: true });
      const generalCategory = page.getByRole('button', { name: '常规', exact: true });
      await expect(appearanceCategory).toBeVisible();
      await expectNavigationColor(settingsLabels);
      await expectNavigationColor(settingsHeadings, headingColor);
      const settingsActions = page.locator('.native-settings-rail .sidebar-navigation-action');
      await expectNavigationAlignment(settingsActions);
      await page.locator('html').evaluate((node) => {
        node.dataset.platform = 'windows';
      });
      await page.setViewportSize({ width: 1280, height: 851 });
      const dialogPixelTop = await page
        .getByRole('dialog', { name: '设置', exact: true })
        .evaluate((node) => node.getBoundingClientRect().top * window.devicePixelRatio);
      assert.ok(Math.abs(dialogPixelTop - Math.round(dialogPixelTop)) < 0.01);
      await expectNavigationAlignment(settingsActions);
      assert.deepEqual(await rowStyle(appearanceCategory), primaryRow);
      assert.deepEqual(
        await headingStyle(
          page.locator('.native-settings-rail .sidebar-navigation-heading').first(),
        ),
        primaryHeading,
      );
      const selectedSettingsBackground = theme === 'dark' ? 'rgb(59, 59, 59)' : highlightBackground;
      const settingsGroup = page
        .locator('.native-settings-rail section.sidebar-navigation-list')
        .first();
      await expect(settingsGroup).toHaveCSS('row-gap', '2px');
      await expectNavigationBackground(generalCategory, selectedSettingsBackground);
      await expectPressBackground(
        generalCategory,
        selectedSettingsBackground,
        selectedSettingsBackground,
      );
      await expectPressBackground(appearanceCategory, highlightBackground, transparent);
      await expectNavigationBackground(generalCategory, selectedSettingsBackground);
      await appearanceCategory.click();
      await expect(appearanceCategory).toHaveAttribute('aria-pressed', 'true');
      await expectNavigationBackground(appearanceCategory, selectedSettingsBackground);
      await expectNavigationBackground(generalCategory, transparent);
      await page.mouse.move(1100, 650);
      await expectNavigationBackground(appearanceCategory, selectedSettingsBackground);
      await expectNavigationColor(settingsLabels);
      await expectNavigationColor(settingsHeadings, headingColor);
      await page.locator('.native-settings-rail').screenshot({
        path: path.join(artifact, `sidebar-${theme}-settings-color.png`),
      });
      await page.setViewportSize({ width: 800, height: 850 });
      const settingsBack = page.locator('.native-settings-back');
      await expect(settingsBack).toBeVisible();
      await expect(settingsBack).toHaveCSS('color', navigationColor);
      await settingsBack.click();
      await expect(appearanceCategory).toBeFocused();
      await expectNavigationBackground(appearanceCategory, selectedSettingsBackground);
      await expectNavigationColor(settingsLabels);
      await expectNavigationColor(settingsHeadings, headingColor);
      await expectNavigationAlignment(settingsActions);
      await page.getByRole('button', { name: '关闭设置', exact: true }).click();
      await expect(draft).toHaveValue('Draft A');
      const windowsBackdrops = await verifyWindowsBackdropLayout(page, url);
      await verifyWorkspaceName(page, url, artifact, theme);
      assert.deepEqual(errors, []);
      cases.push({
        theme,
        sessionLoading,
        initial,
        overridden,
        picking,
        frames,
        scheduledNavigation,
        organization,
        windowsBackdrops,
        errors,
      });
    } finally {
      await page.close();
    }
  }
  const touch = await browser.newPage({ hasTouch: true, isMobile: true });
  try {
    await touch.goto(`${url}?worktree-navigation=1&rename-workspaces=1`);
    await touch.waitForFunction(() => document.querySelector('.space-more'));
    assert.equal(await touch.evaluate(() => matchMedia('(hover: none)').matches), true);
    assert.ok(
      await touch
        .locator('.space-add,.space-new-session,.space-more')
        .evaluateAll((nodes) =>
          nodes.every(
            (node) =>
              Number(getComputedStyle(node).opacity) *
                Number(getComputedStyle(node.parentElement!).opacity) ===
              1,
          ),
        ),
    );
    await touch.evaluate(() => {
      const bridge = window.sessionShellFixture.bridge;
      const original = bridge.request.bind(bridge);
      bridge.request = async (request) => {
        if (request.method !== 'workspace.pick') return original(request);
        await new Promise<void>((resolve) => Reflect.set(window, 'releaseSidebarPicker', resolve));
        return null;
      };
    });
    await touch.getByRole('button', { name: '添加项目', exact: true }).click();
    await touch.waitForFunction(
      () => document.querySelector<HTMLButtonElement>('.space-add')!.disabled,
    );
    assert.ok(
      await touch
        .locator('.space-add,.space-new-session,.space-more')
        .evaluateAll((nodes) =>
          nodes.every(
            (node) =>
              (node as HTMLButtonElement).disabled &&
              Number(getComputedStyle(node).opacity) === 1 &&
              Number(getComputedStyle(node.parentElement!).opacity) === 1,
          ),
        ),
    );
    await touch.evaluate(() => Reflect.get(window, 'releaseSidebarPicker')());
    await touch.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('.space-add')!.disabled,
    );
  } finally {
    await touch.close();
  }
  return cases;
}
export {
  verifyPageNavigation,
  verifyScheduledTaskLayout,
  verifySidebarNavigationState,
} from './sidebar-navigation.fixture';
