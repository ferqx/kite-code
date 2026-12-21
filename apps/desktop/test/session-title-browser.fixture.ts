import assert from 'node:assert/strict';
import { expect, type Page } from 'playwright/test';
import type {} from './session-shell-browser.fixture';

export async function verifySessionTitleMenu(page: Page, url: string) {
  await page.goto(`${url}?manage-sessions=1&session-sidebar=1`);
  const current = page.locator('.session-row[aria-current="page"]');
  const menu = page.locator('.session-menu[role="menu"]');
  await current.click({ button: 'right' });
  await menu.waitFor();
  const actions = await menu.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.locator('.session-title-menu svg').click();
  await expect(menu.getByRole('menuitem')).toHaveText(actions);
  await menu.getByRole('menuitem', { name: '重命名' }).click();
  const dialog = page.getByRole('dialog', { name: '重命名会话' });
  await dialog.getByRole('textbox').fill('Updated title');
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.breadcrumb strong [aria-hidden="true"]')).toHaveText('Updated t…');
  await expect(page.locator('.breadcrumb strong .sr-only')).toHaveText('Updated title');
  await expect(current).toHaveAttribute('aria-label', 'Updated title');
  const heading = page.locator('.breadcrumb');
  const inline = heading.getByRole('textbox', { name: '会话名称' });
  await page.evaluate(() => window.sessionShellFixture.hold());
  await heading.locator('strong').dblclick();
  await expect(inline).toBeFocused();
  await expect(inline).toHaveValue('Updated title');
  assert.deepEqual(
    await inline.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]),
    [0, 13],
  );
  await expect(dialog).toHaveCount(0);
  await expect(heading.locator('.session-title-menu')).toBeHidden();
  await inline.fill('新标题');
  await inline.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await expect(inline).toBeEditable();
  await expect(inline).toHaveAttribute('aria-busy', 'false');
  await inline.press('Enter');
  await expect(inline).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => window.sessionShellFixture.release('session-observation'));
  await page.waitForFunction(() => window.sessionShellFixture.pending('session-mutation') === 1);
  await expect(inline).not.toBeEditable();
  await page.evaluate(() => window.sessionShellFixture.resume());
  await expect(inline).toBeHidden();
  await expect(heading.locator('strong')).toHaveText('新标题');
  await expect(current).toHaveAttribute('aria-label', '新标题');

  await heading.locator('strong').dblclick();
  await inline.fill('重新保存');
  await page.evaluate(() => {
    const bridge = window.sessionShellFixture.bridge;
    const original = bridge.request.bind(bridge);
    bridge.request = async (request) => {
      if (request.method !== 'session.directory.submit') return original(request);
      bridge.request = original;
      throw Error('session_observation_changed');
    };
  });
  await inline.press('Enter');
  const retry = heading.getByRole('button', { name: '重新核对' });
  await expect(retry).toBeVisible();
  await expect(inline).toHaveValue('重新保存');
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(inline).toBeFocused();
  await inline.press('Enter');
  await expect(heading.locator('strong')).toHaveText('重新保存');
}
