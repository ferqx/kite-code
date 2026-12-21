import assert from 'node:assert/strict';
import { expect, type Locator, type Page } from 'playwright/test';

export async function verifySessionTitleMenu(page: Page, url: string) {
  await page.goto(`${url}?manage-sessions=1&session-sidebar=1`);
  const current = page.locator('.session-row[aria-current="page"]');
  const menu = page.locator('.session-menu[role="menu"]');
  const rename = menu.getByRole('menuitem', { name: '重命名' });
  const permanentDelete = menu.getByRole('menuitem', { name: '永久删除' });
  const checkDeleteColor = async () => {
    const color = await rename.evaluate((item) => getComputedStyle(item).color);
    await expect(permanentDelete).toHaveCSS('color', color);
    await expect(permanentDelete.locator('svg')).toHaveCSS('color', color);
  };
  await current.click({ button: 'right' });
  await menu.waitFor();
  await checkDeleteColor();
  const actions = await menu.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.locator('.session-title-menu svg').click();
  await expect(menu.getByRole('menuitem')).toHaveText(actions);
  await checkDeleteColor();
  await rename.click();
  const dialog = page.getByRole('dialog', { name: '重命名会话' });
  await dialog.getByRole('textbox').fill('Updated title');
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.breadcrumb strong [aria-hidden="true"]')).toHaveText('Updated t…');
  await expect(page.locator('.breadcrumb strong .sr-only')).toHaveText('Updated title');
  await expect(current).toHaveAttribute('aria-label', 'Updated title');
}

export async function verifyTitleMenuInteraction(page: Page, frame: Locator, editor: Locator) {
  const headerTitle = frame.locator('.breadcrumb strong');
  const titleAppearance = () =>
    headerTitle.evaluate((node) => {
      const background = getComputedStyle(node.parentElement!.parentElement!).backgroundColor;
      const { color } = getComputedStyle(node);
      const { x, y, width, height } = node.getBoundingClientRect();
      return { background, color, bounds: [x, y, width, height] };
    });
  const titleButton = frame.locator('.session-title-menu');
  const titleMenu = page.locator('.session-menu[role="menu"]');
  await headerTitle.hover();
  await page.mouse.down();
  await expect(titleMenu).toBeVisible();
  await page.mouse.up();
  await expect(titleMenu.getByRole('menuitem')).toHaveText(['重命名', '删除']);
  await headerTitle.click();
  await expect(titleMenu).toBeHidden();
  const arrow = titleButton.locator('svg');
  await arrow.click();
  await expect(titleMenu).toBeVisible();
  await arrow.click();
  await expect(titleMenu).toBeHidden();
  await arrow.click();
  await expect(titleMenu).toBeVisible();
  await frame.locator('.breadcrumb').click({ position: { x: 190, y: 10 } });
  await expect(titleMenu).toBeHidden();
  await titleButton.press('Enter');
  await expect(titleMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(titleButton).toBeFocused();
  await headerTitle.dblclick();
  await expect(titleMenu).toBeHidden();
  await expect(frame.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(headerTitle).toHaveText('Session A');
  await expect(editor).toHaveValue('Keep this draft');
  await page.mouse.move(700, 300);
  const idleTitle = await titleAppearance();
  await headerTitle.hover();
  assert.deepEqual(await titleAppearance(), idleTitle);
  await frame.locator('.breadcrumb').hover();
  assert.deepEqual(await titleAppearance(), idleTitle);
  await page.mouse.move(700, 300);
  assert.deepEqual(await titleAppearance(), idleTitle);
}
