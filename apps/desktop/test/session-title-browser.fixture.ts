import { expect, type Page } from 'playwright/test';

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
}
