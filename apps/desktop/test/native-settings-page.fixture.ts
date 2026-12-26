import type { ElectronApplication, Page } from 'playwright';

function settingsPage(application: ElectronApplication): Page | undefined {
  return application.windows().find((page) => {
    try {
      return new URL(page.url()).pathname.endsWith('/settings.html');
    } catch {
      return false;
    }
  });
}

export async function openNativeSettingsPage(
  application: ElectronApplication,
  root: Page,
): Promise<Page> {
  const warm = settingsPage(application);
  if (warm && (await warm.getByRole('dialog', { name: '设置', exact: true }).isVisible()))
    return warm;
  await root.getByRole('button', { name: '打开设置', exact: true }).click();
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const page = settingsPage(application);
    if (page) {
      await page.getByRole('dialog', { name: '设置', exact: true }).waitFor();
      page.setDefaultTimeout(15000);
      return page;
    }
    await root.waitForTimeout(25);
  }
  throw Error('native_settings_fixture_window_unavailable');
}

export async function openConnectionModels(page: Page, label: string) {
  const detail = page.getByRole('complementary', { name: `${label} 的模型管理`, exact: true });
  if (await detail.isVisible()) return;
  if (await page.locator('.connection-models-page').isVisible())
    await page.locator('.native-settings-back').click();
  await page.getByRole('button', { name: `管理 ${label} 的模型`, exact: true }).click();
  await detail.waitFor();
}

export async function closeNativeSettingsPage(application: ElectronApplication) {
  const page = settingsPage(application);
  if (!page) return;
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  if (!(await dialog.isVisible())) return;
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}

/** Embedded directories reload on tab entry. The standalone refresh action is absent here. */
export async function reopenPluginTab(settings: Page, name: '技能' | '应用' | 'MCP') {
  const tabs = settings.getByRole('tablist', { name: '插件分类', exact: true });
  await tabs.getByRole('tab', { name: name === '技能' ? '应用' : '技能', exact: true }).click();
  await tabs.getByRole('tab', { name, exact: true }).click();
}
