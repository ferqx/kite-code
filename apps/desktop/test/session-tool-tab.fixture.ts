import type { Page } from 'playwright';

export async function openSessionTool(page: Page, name: '变更' | '执行轨迹') {
  const browser = page.getByRole('button', { name: '浏览面板', exact: true });
  await browser.waitFor();
  if ((await browser.getAttribute('aria-expanded')) !== 'true') await browser.click();
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) {
    await tab.click();
    return;
  }
  const card = page.getByRole('button', { name, exact: true });
  if (!(await card.isVisible()))
    await page.getByRole('button', { name: '新建标签页', exact: true }).click();
  await card.click();
  await tab.waitFor();
}
