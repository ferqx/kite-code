import { expect, type Page } from 'playwright/test';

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
