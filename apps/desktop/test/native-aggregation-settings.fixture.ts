import assert from 'node:assert/strict';
import path from 'node:path';
import type { ModelSettingsRequest } from '@kite-ai/client';
import { artifact, report, settingsModels } from './native-aggregation-session.fixture';

export async function verifySettings(sample: {
  theme: 'light' | 'dark';
  width: number;
  page: import('playwright').Page;
  errors: string[];
  label: string;
  cdp: import('playwright').CDPSession;
  screenshotFrames: number;
  stage: (name: string, perform?: () => void) => Promise<void>;
  iconChecks: unknown[];
  defaultIcon: (
    name: string,
    icon: import('playwright').Locator,
    control: import('playwright').Locator,
    hit: { width?: number; height?: number; minHeight?: number },
  ) => Promise<void>;
}) {
  const { theme, width } = sample;
  const { page, errors, label, cdp, stage, iconChecks, defaultIcon } = sample; // The fixture uses the Darwin host name; the native CSS contract uses macos.
  await page.evaluate(() => {
    document.documentElement.dataset.platform = 'macos';
  });
  const input = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
  const draft = 'unsent settings navigation draft 雪🙂';
  await input.fill(draft);
  let modelChoiceVerification: Record<string, unknown> | undefined;
  if (settingsModels) {
    const picker = page.getByRole('region', { name: '下一轮模型选择', exact: true });
    const trigger = picker.locator('[data-model-trigger]');
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLButtonElement>(
        '[data-model-picker] [data-model-trigger]',
      );
      return node?.textContent === '选择模型' && !node.disabled;
    });
    await stage('settings-input-model-unselected');
    const requestsBeforeChoice = await page.evaluate(
      () => window.liveAggregationFixture.requests.length,
    );
    await trigger.click();
    await page.getByRole('button', { name: '选择模型，当前 未选择', exact: true }).click();
    await page.locator('[aria-label="选择模型 model-b"]').click();
    await page.keyboard.press('Escape');
    await stage('settings-input-model-selected');
    assert.ok((await trigger.textContent())?.includes('Model B'));
    const choiceRequests = await page.evaluate(
      (offset) => window.liveAggregationFixture.requests.slice(offset),
      requestsBeforeChoice,
    );
    assert.deepEqual(
      choiceRequests.filter(
        (request) => !['draft.write', 'outputs.sources', 'outputs.query'].includes(request.method),
      ),
      [],
      'choosing a model submitted or persisted an intent',
    );
    modelChoiceVerification = {
      initial: '选择模型',
      selected: await trigger.textContent(),
      choiceRequests,
    };
  }
  const originalInput = await input.elementHandle();
  const originalPanels = await page.locator('.client-panels').elementHandle();
  const newConversation = page.locator('.primary-navigation .new-session');
  const navigationStyle = async () =>
    newConversation.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        color: style.color,
        height: node.getBoundingClientRect().height,
        gap: style.gap,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        background: style.backgroundColor,
      };
    });
  const navigation = await navigationStyle();
  await newConversation.hover();
  const navigationHover = await navigationStyle();
  await page.mouse.move(width - 10, 900, { steps: 8 });
  const conversationReads = () =>
    page.evaluate(() =>
      window.liveAggregationFixture.requests.filter((request) =>
        ['attach', 'select', 'messages', 'draft.read'].includes(request.method),
      ),
    );
  const reads = await conversationReads();
  // Closing the settings dialog resumes the existing active Session exactly once.
  // Neither a category switch nor a provider refresh should read history underneath it.
  const expectResume = async () => {
    await page.waitForFunction(
      (length) =>
        window.liveAggregationFixture.requests.filter((entry) =>
          ['attach', 'select', 'messages', 'draft.read'].includes(entry.method),
        ).length > length,
      reads.length,
    );
    const current = await conversationReads();
    assert.deepEqual(current.slice(0, reads.length), reads);
    assert.equal(current.length, reads.length + 1);
    const resumed = current.at(-1)!;
    assert.ok(resumed.method === 'messages');
    assert.equal(resumed.expectedStoreId, 'store');
    assert.equal(resumed.generation, 1);
    assert.equal(resumed.sessionId, 'a');
    assert.equal(resumed.upperSeq, '2');
    reads.push(resumed);
  };
  if (settingsModels) await page.evaluate(() => window.liveAggregationFixture.settings('start'));
  const openSettings = async () => {
    assert.deepEqual(await conversationReads(), reads);
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.locator('.desktop-settings-dialog').waitFor();
  };
  const back = page.getByRole('button', { name: '关闭设置', exact: true });
  const settingsNavigation = page.locator('.native-settings-rail nav');
  const detailBack = page.locator('.native-settings-back[data-back-to="list"]');
  const showCategories = async () => {
    if (await detailBack.isVisible()) await detailBack.click();
    if (!(await settingsNavigation.isVisible()))
      await page.locator('.native-settings-back[data-back-to="categories"]').click();
    await settingsNavigation.waitFor();
  };
  const category = async (name: string, keyboard = false) => {
    await showCategories();
    const item = settingsNavigation.getByRole('button', { name, exact: true });
    if (keyboard) {
      await item.focus();
      await page.keyboard.press('Space');
    } else await item.click();
    await page
      .locator('.native-settings-layout')
      .getByRole('heading', { name, exact: true })
      .waitFor();
  };
  const geometry = async () =>
    back.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const settings = node.closest('.desktop-settings')!;
      const header = settings.querySelector('.native-settings-titlebar')!.getBoundingClientRect();
      return {
        box: [box.x, box.y, box.width, box.height],
        inside: box.top >= header.top && box.bottom <= header.bottom && box.right <= header.right,
        count: settings.querySelectorAll('.native-settings-close').length,
        nestedButtons: settings.querySelectorAll('button button').length,
        overflow: settings.scrollWidth > settings.clientWidth + 1,
        focusVisible: node.matches(':focus-visible'),
        background: getComputedStyle(node).backgroundColor,
      };
    });
  await stage('settings-draft');
  await openSettings();
  await page.mouse.move(width - 10, 900);
  await stage('settings-open');
  const normal = await geometry();
  assert.ok(normal.inside && !normal.overflow);
  assert.equal(normal.count, 1);
  assert.equal(normal.nestedButtons, 0);
  assert.ok(normal.box[2]! >= 28 && normal.box[3]! >= 28);
  await showCategories();
  const navigationLabels = await settingsNavigation.getByRole('button').allTextContents();
  assert.deepEqual(navigationLabels, [
    '常规',
    '外观',
    '模型与推理',
    '工具与能力',
    '执行环境',
    '模型提供商',
    '网络与安全',
  ]);
  const navigationAlignment = await settingsNavigation.getByRole('button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const icon = node.querySelector('svg')!.getBoundingClientRect();
      const button = node.getBoundingClientRect();
      return {
        name: node.textContent,
        left: icon.left,
        size: icon.width,
        height: button.height,
        centered: Math.abs(icon.top + icon.height / 2 - button.top - button.height / 2) < 1,
      };
    }),
  );
  assert.equal(new Set(navigationAlignment.map((entry) => entry.left)).size, 1);
  assert.ok(
    navigationAlignment.every((entry) => entry.size === 14 && entry.height >= 32 && entry.centered),
  );
  const closeGraphic = await back.locator('svg').boundingBox();
  assert.ok(closeGraphic && closeGraphic.width === 15 && closeGraphic.height === 15);
  const providersLink = settingsNavigation.getByRole('button', {
    name: '模型提供商',
    exact: true,
  });
  await defaultIcon('provider category', providersLink.locator('svg'), providersLink, {
    minHeight: 32,
  });
  assert.ok(
    await page
      .locator('.client-panels')
      .evaluate((node) => !!node.closest('[inert], [aria-hidden="true"]')),
  );
  await back.hover();
  await stage('settings-return-hover');
  const hover = await geometry();
  assert.deepEqual(hover.box, normal.box);
  assert.notEqual(hover.background, normal.background);
  await page.mouse.move(width - 10, 900, { steps: 8 });
  await settingsNavigation.getByRole('button', { name: '常规', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(
    await page
      .getByRole('searchbox', { name: '搜索设置' })
      .evaluate((node) => node === document.activeElement),
    true,
  );
  await page.keyboard.press('Shift+Tab');
  assert.equal(await back.evaluate((node) => node === document.activeElement), true);
  await stage('settings-return-focus');
  const focus = await geometry();
  assert.deepEqual(focus.box, normal.box);
  assert.ok(focus.focusVisible);
  let unifiedVerification: unknown;
  if (settingsModels) {
    await category('模型提供商');
    const state = () => page.evaluate(() => window.liveAggregationFixture.settings('state'));
    const waitForState = async (
      ready: (snapshot: Awaited<ReturnType<typeof state>>) => boolean,
    ) => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (ready(await state())) return;
        await page.waitForTimeout(40);
      }
      throw Error(`Settings condition timed out: ${ready.toString()}`);
    };
    const toggle = (id: string) =>
      page.getByRole('switch', { name: `启用模型 ${id}`, exact: true });
    const manager = (label: string) =>
      page.getByRole('button', { name: `管理 ${label} 的模型`, exact: true });
    const detail = (label: string) =>
      page.getByRole('complementary', { name: `${label} 的模型管理`, exact: true });
    const primary = page.getByRole('complementary', {
      name: /^Fixture Connection(?: Updated)? 的模型管理$/,
    });
    const secondary = detail('Second Fixture Connection');
    const cardGeometry = () =>
      page.locator('.provider-instance-list').evaluate((node) => ({
        width: node.getBoundingClientRect().width,
        height: node.getBoundingClientRect().height,
        cards: [...node.querySelectorAll<HTMLElement>(':scope > .provider-instance')].map(
          (card) => ({
            left: card.offsetLeft,
            top: card.offsetTop,
            width: card.getBoundingClientRect().width,
            height: card.getBoundingClientRect().height,
          }),
        ),
      }));
    const assertDetail = async (label: string, count: number) => {
      const panel = detail(label);
      await panel.waitFor();
      assert.equal(await page.locator('.native-settings-detail').count(), 1);
      assert.equal(await page.locator('.desktop-settings-dialog [role="dialog"]').count(), 0);
      assert.ok(!(await page.locator('.provider-instance-list').isVisible()));
      assert.ok(await detailBack.isVisible());
      assert.equal(
        await panel.locator('.model-effort-select').count(),
        label === '其他模型' ? 0 : 1,
      );
      assert.equal(await panel.locator('.settings-model-option .model-effort-select').count(), 0);
      assert.equal(await panel.locator('.settings-model-option').count(), count);
      assert.equal(await panel.getByRole('combobox', { name: /的上下文长度$/ }).count(), count);
      // At narrow widths the card's click point lands over the connection fields.
      // Compare idle surfaces after moving off controls and settling hover transitions.
      await page.mouse.move(1, 1);
      const bounds = await panel.evaluate(async (node) => {
        const header = getComputedStyle(node.querySelector('.native-settings-detail-header')!);
        const search = node.querySelector('.model-filter-trigger')!.getBoundingClientRect();
        const toolbar = node.querySelector('.connection-models-toolbar')!.getBoundingClientRect();
        const controls = [
          ...node.querySelectorAll(
            '.provider-connection-fields input,.provider-connection-fields [data-slot="select-trigger"],.provider-fixed-protocol,.model-capacity,.model-effort-select,.connection-models-search',
          ),
        ];
        await Promise.allSettled(
          controls.flatMap((control) =>
            control.getAnimations().map((animation) => animation.finished),
          ),
        );
        const rect = node.getBoundingClientRect();
        const dialog = node.closest('.desktop-settings-dialog')!.getBoundingClientRect();
        const rows = [...node.querySelectorAll<HTMLElement>('.settings-model-option')];
        return {
          width: rect.width,
          height: rect.height,
          headerRule: [header.borderBottomWidth, header.boxShadow],
          searchInToolbar: search.top >= toolbar.top - 1 && search.bottom <= toolbar.bottom + 1,
          surfaces: [
            ...new Set(controls.map((control) => getComputedStyle(control).backgroundColor)),
          ],
          inside:
            rect.x >= dialog.x - 1 &&
            rect.right <= dialog.right + 1 &&
            rect.y >= dialog.y - 1 &&
            rect.bottom <= dialog.bottom + 1,
          overflow: [node, ...rows].some((entry) => entry.scrollWidth > entry.clientWidth + 1),
          columns: [
            ...new Set(
              rows.map(
                (row) => row.querySelector('[role="switch"]')!.getBoundingClientRect().right,
              ),
            ),
          ],
        };
      });
      assert.ok(bounds.inside && !bounds.overflow);
      assert.deepEqual(bounds.headerRule, ['0px', 'none']);
      assert.ok(bounds.searchInToolbar);
      assert.deepEqual(bounds.surfaces, ['rgba(0, 0, 0, 0)']);
      assert.equal(bounds.columns.length, 1);
      return bounds;
    };
    await manager('Fixture Connection').waitFor();
    assert.equal(
      await page
        .locator('.provider-model-settings :is(.settings-page-heading, .provider-directory-tools)')
        .getByRole('button', { name: /刷新|重新读取/ })
        .count(),
      0,
    );
    assert.equal(await page.locator('.desktop-settings-dialog [role="switch"]').count(), 0);
    for (const label of ['Fixture Connection', 'Second Fixture Connection', '其他模型'])
      assert.equal(await manager(label).getAttribute('aria-expanded'), null);
    await stage('settings-catalog');
    const grid = await page.locator('.provider-instance-list').evaluate((node) => ({
      display: getComputedStyle(node).display,
      columns: getComputedStyle(node).gridTemplateColumns,
      cards: [...node.querySelectorAll(':scope > .provider-instance')].map((card) => {
        const box = card.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }),
      headingBottom: Math.max(
        node
          .closest('.provider-settings')!
          .querySelector('.settings-page-heading')!
          .getBoundingClientRect().bottom,
        node
          .closest('.native-settings-layout')!
          .querySelector('.native-settings-titlebar')!
          .getBoundingClientRect().bottom,
      ),
      directoryTop: node
        .closest('.provider-directory')!
        .querySelector('.provider-directory-tools')!
        .getBoundingClientRect().top,
    }));
    assert.equal(
      await page
        .locator(
          '.desktop-settings-dialog :is(.settings-model-current,[aria-label="默认模型"],[aria-label="搜索默认模型"])',
        )
        .count(),
      0,
    );
    assert.ok(
      grid.directoryTop - grid.headingBottom <= 40,
      'removed default model card left a reserved gap',
    );
    assert.equal(grid.display, 'grid');
    assert.equal(grid.cards.length, 2);
    assert.ok(grid.cards[0]!.height <= 88);
    assert.equal(grid.cards[0]!.y, grid.cards[1]!.y);
    assert.ok(grid.cards[0]!.x + grid.cards[0]!.width < grid.cards[1]!.x);
    const filter = page.getByRole('button', { name: '搜索与筛选', exact: true });
    const clearFilter = page.getByRole('button', { name: '全部', exact: true });
    await filter.click();
    await page.getByRole('button', { name: '更多提供商', exact: true }).click();
    assert.equal(await manager('Fixture Connection').isVisible(), false);
    await clearFilter.click();
    await page.keyboard.press('Escape');
    const closedCards = await cardGeometry();
    await manager('Fixture Connection').click();
    await toggle('model-a').waitFor();
    const modelSearch = primary.getByRole('searchbox', {
      name: '搜索 Fixture Connection 的模型',
    });
    await page.waitForFunction(() =>
      document.activeElement?.classList.contains('model-filter-trigger'),
    );
    assert.equal(await modelSearch.isVisible(), false);
    await filter.click();
    assert.equal(await primary.getByRole('switch').count(), 60);
    await modelSearch.fill('bulk-model-012');
    await page
      .locator('.model-filter-options')
      .getByRole('button', { name: '已启用', exact: true })
      .click();
    assert.equal(await primary.getByRole('switch').count(), 0);
    await clearFilter.click();
    assert.equal(await modelSearch.inputValue(), 'bulk-model-012');
    assert.equal(await primary.getByRole('switch').count(), 1);
    await modelSearch.fill('');
    await modelSearch.press('Enter');
    const primaryDetail = await assertDetail('Fixture Connection', 60);
    const list = page.getByRole('region', {
      name: 'Fixture Connection 的模型列表',
      exact: true,
    });
    const scrollState = async (viewport = list) =>
      viewport.evaluate((node) => {
        const style = getComputedStyle(node);
        const length = (value: string) => {
          const probe = document.createElement('span');
          probe.style.cssText =
            'position:absolute;visibility:hidden;pointer-events:none;width:1px;top:0';
          probe.style.height = value;
          node.append(probe);
          const height = probe.getBoundingClientRect().height;
          probe.remove();
          return height;
        };
        const box = node.getBoundingClientRect();
        const thumb = node
          .closest('.connection-models-scroll')!
          .querySelector('[data-slot="scroll-area-thumb"]')
          ?.getBoundingClientRect();
        const switches = [...node.querySelectorAll('[role="switch"]')]
          .map((entry) => entry.getBoundingClientRect())
          .filter((entry) => entry.bottom > box.top && entry.top < box.bottom);
        return {
          top: node.scrollTop,
          height: node.clientHeight,
          scrollHeight: node.scrollHeight,
          box: [box.x, box.y, box.width, box.height],
          fadeTop: length(style.getPropertyValue('--scroll-fade-t')),
          fadeBottom: length(style.getPropertyValue('--scroll-fade-b')),
          mask: style.maskImage,
          horizontal: node.scrollWidth > node.clientWidth + 1,
          thumbLeft: thumb && thumb.width > 0 ? thumb.left : null,
          switchRight: switches.length ? Math.max(...switches.map((entry) => entry.right)) : null,
        };
      });
    await list.scrollIntoViewIfNeeded();
    await list.focus();
    await page.keyboard.press('Home');
    await stage('settings-sixty-top');
    const more = primary.locator('.model-actions').first();
    await more.focus();
    await page.keyboard.press('ArrowDown');
    await page.getByRole('menuitem', { name: '移除模型 fixture-model-a' }).waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.classList.contains('model-actions'));
    assert.ok(await more.evaluate((node) => node === document.activeElement));
    await list.focus();
    const listTop = await scrollState();
    assert.ok(listTop.height > 0 && listTop.height < primaryDetail.height);
    assert.ok(listTop.scrollHeight > listTop.height);
    assert.equal(listTop.fadeTop, 0);
    assert.ok(listTop.fadeBottom > 0 && listTop.mask !== 'none');
    await page.keyboard.press('PageDown');
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>('[aria-label="Fixture Connection 的模型列表"]')!
          .scrollTop > 0,
    );
    await list.hover();
    await stage('settings-sixty-middle');
    const listMiddle = await scrollState();
    assert.deepEqual(listMiddle.box, listTop.box, 'model list geometry changed while scrolling');
    assert.ok(listMiddle.fadeTop > 0 && listMiddle.fadeBottom > 0);
    assert.ok(
      listMiddle.thumbLeft === null ||
        (listMiddle.switchRight !== null && listMiddle.thumbLeft > listMiddle.switchRight),
      'model scrollbar thumb covers switches',
    );
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLElement>(
        '[aria-label="Fixture Connection 的模型列表"]',
      )!;
      return Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) < 2;
    });
    await stage('settings-sixty-bottom');
    const listBottom = await scrollState();
    assert.deepEqual(listBottom.box, listTop.box);
    assert.equal(listBottom.fadeBottom, 0);
    assert.ok(listBottom.fadeTop > 0);
    assert.equal(listBottom.horizontal, false);
    await filter.click();
    await modelSearch.pressSequentially('BULK-MODEL-05');
    await stage('settings-search-by-name');
    assert.equal(await modelSearch.inputValue(), 'BULK-MODEL-05');
    assert.equal(await primary.getByRole('switch').count(), 10);
    assert.equal(await toggle('primary-059').count(), 1);
    assert.equal((await scrollState()).top, 0);
    assert.equal(await modelSearch.evaluate((node) => node === document.activeElement), true);
    await modelSearch.fill('primary-059');
    await stage('settings-search-no-name-match');
    assert.equal(await primary.getByRole('switch').count(), 0);
    assert.equal(await primary.getByRole('status').textContent(), '没有匹配的模型');
    await modelSearch.fill('');
    assert.equal(await primary.getByRole('switch').count(), 60);
    await modelSearch.fill('fixture-model-b');
    await stage('settings-search-disabled-model');
    assert.equal(await primary.getByRole('switch').count(), 1);
    assert.equal(await toggle('model-b').isChecked(), false);
    await page.keyboard.press('Escape');
    await modelSearch.waitFor({ state: 'hidden' });
    assert.equal(await primary.getByRole('switch').count(), 1);
    await page.keyboard.press('Escape');
    await primary.waitFor({ state: 'hidden' });
    await stage('settings-detail-escape');
    assert.equal(await page.locator('.desktop-settings-dialog').isVisible(), true);
    assert.equal(
      await manager('Fixture Connection').evaluate((node) => node === document.activeElement),
      true,
    );
    assert.deepEqual(await cardGeometry(), closedCards);
    await manager('Fixture Connection').click();
    await primary.waitFor();
    await filter.click();
    assert.equal(await modelSearch.inputValue(), '');
    await modelSearch.fill('fixture-model-a');
    const shortList = await scrollState();
    assert.equal(await primary.getByRole('switch').count(), 1);
    assert.equal(shortList.scrollHeight, shortList.height);
    await detailBack.click();
    await primary.waitFor({ state: 'hidden' });
    assert.deepEqual(await cardGeometry(), closedCards);
    await manager('Second Fixture Connection').click();
    assert.equal(await secondary.getByRole('switch').count(), 20);
    assert.equal(await primary.getByRole('switch').count(), 0);
    assert.equal(await toggle('secondary-001').count(), 1);
    const secondDetail = await assertDetail('Second Fixture Connection', 20);
    await stage('settings-second-connection-expanded');
    const secondList = page.getByRole('region', {
      name: 'Second Fixture Connection 的模型列表',
      exact: true,
    });
    await secondList.scrollIntoViewIfNeeded();
    await secondList.focus();
    const secondTop = await scrollState(secondList);
    assert.ok(secondTop.height > 0 && secondTop.height < secondDetail.height);
    assert.ok(secondTop.scrollHeight > secondTop.height);
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLElement>(
        '[aria-label="Second Fixture Connection 的模型列表"]',
      )!;
      return Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) < 2;
    });
    await stage('settings-second-connection-bottom');
    const secondBottom = await scrollState(secondList);
    assert.deepEqual(secondBottom.box, secondTop.box);
    assert.equal(secondBottom.fadeBottom, 0);
    assert.ok(secondBottom.fadeTop > 0);
    assert.equal(secondBottom.horizontal, false);
    await page.keyboard.press('Escape');
    await secondary.waitFor({ state: 'hidden' });
    await stage('settings-second-detail-escape');
    assert.equal(
      await manager('Second Fixture Connection').evaluate(
        (node) => node === document.activeElement,
      ),
      true,
    );
    assert.equal(await secondary.getByRole('switch').count(), 0);
    await manager('其他模型').click();
    await toggle('unmapped-model').waitFor();
    assert.equal(await detail('其他模型').getByRole('switch').count(), 1);
    const shortDetail = await assertDetail('其他模型', 1);
    await stage('settings-detail-fallback');
    await detailBack.click();
    await detail('其他模型').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.desktop-settings-dialog').isVisible(), true);
    assert.deepEqual(await cardGeometry(), closedCards);
    await stage('settings-detail-back');
    await manager('Fixture Connection').click();
    const modelLabels = [
      '启用模型 model-a',
      ...Array.from(
        { length: 58 },
        (_, index) => `启用模型 primary-${String(index + 3).padStart(3, '0')}`,
      ),
      '启用模型 model-b',
    ];
    const visibleRows = async () =>
      page
        .locator('.desktop-settings-dialog [role="switch"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')).sort());
    assert.deepEqual(await visibleRows(), [...modelLabels].sort());
    for (const id of ['model-a', 'model-b']) assert.equal(await toggle(id).count(), 1);
    assert.equal(await page.locator('.provider-instance [role="switch"]').count(), 0);
    assert.equal(await toggle('model-a').isChecked(), true);
    assert.equal(await toggle('model-a').isDisabled(), false);
    assert.equal(await toggle('model-b').isChecked(), false);
    await stage('settings-unified-loaded');
    const beforeSave = await page.evaluate(() => window.liveAggregationFixture.settings('state'));
    assert.equal(
      beforeSave.audit.filter((entry) => entry.method.startsWith('update')).length,
      0,
      'opening or scrolling model lists wrote configuration',
    );
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-edit-opening';
    });
    const nameField = primary.getByRole('textbox', { name: '提供商名称', exact: true });
    assert.equal(await settingsNavigation.isVisible(), false);
    await nameField.waitFor();
    const saveDraft = primary.getByRole('button', { name: '保存提供商配置' });
    const cancelDraft = primary.getByRole('button', { name: '取消', exact: true });
    assert.equal(await saveDraft.isDisabled(), true);
    await primary.getByRole('button', { name: '添加模型', exact: true }).click();
    await primary.locator('[data-model-name]').fill('draft-test');
    await primary.locator('.model-capacity').first().click();
    await page.getByRole('option', { name: '自定义…' }).click();
    await primary.locator('[data-model-window-input]').fill('192K');
    await page.keyboard.press('Enter');
    await toggle('model-a').click();
    await stage('settings-draft-edited');
    assert.equal(await saveDraft.isEnabled(), true);
    assert.equal(
      (await state()).audit.filter((entry) => entry.method.startsWith('update')).length,
      0,
    );
    await cancelDraft.click();
    assert.equal(await toggle('model-a').isChecked(), true);
    assert.equal(await primary.locator('[data-model-name]').count(), 0);
    await stage('settings-connection-expanded');
    assert.equal(await nameField.inputValue(), 'Fixture Connection');
    const originalRow = await toggle('model-a').elementHandle();
    assert.ok(await primary.isVisible());
    await page
      .getByRole('textbox', { name: '提供商名称', exact: true })
      .fill('Fixture Connection Updated');
    assert.equal(await toggle('model-a').isDisabled(), false);
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await page.getByRole('button', { name: '保存提供商配置', exact: true }).click();
    await waitForState((snapshot) => snapshot.pending === 1);
    assert.equal(
      await page.getByRole('button', { name: '保存提供商配置', exact: true }).isDisabled(),
      true,
    );
    await stage('settings-provider-held');
    const held = await page.evaluate(() => window.liveAggregationFixture.settings('state'));
    assert.equal(held.providerSettingsSubmissions.at(-1)?.phase, 'submitting');
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await detail('Fixture Connection Updated').waitFor();
    await page
      .getByRole('button', { name: '保存提供商配置', exact: true })
      .waitFor({ state: 'hidden' });
    assert.ok(await toggle('model-a').evaluate((node, original) => node === original, originalRow));
    assert.equal(
      await primary.locator('.connection-model-name input').first().inputValue(),
      'fixture-model-a',
    );
    await page.waitForFunction(
      () =>
        !document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="启用模型 model-b"]')
          ?.disabled,
    );
    await stage('settings-provider-applied');
    await nameField.waitFor({ state: 'hidden' });
    const providerApplied = await page.evaluate(() =>
      window.liveAggregationFixture.settings('state'),
    );
    for (const method of ['getProviderSettings', 'getModelSettings'])
      assert.ok(
        providerApplied.audit.filter((entry) => entry.method === method).length >
          beforeSave.audit.filter((entry) => entry.method === method).length,
        `${method} did not refresh after peer save`,
      );
    assert.deepEqual(await visibleRows(), [...modelLabels].sort());
    const cId = 'primary-060';
    const modelPosts = (snapshot: Awaited<ReturnType<typeof state>>) =>
      snapshot.audit.filter((entry) => entry.method === 'updateModelSettings');
    const ordinaryReads = (snapshot: Awaited<ReturnType<typeof state>>) =>
      snapshot.audit.filter(
        (entry) =>
          entry.method === 'settings.models.read' &&
          !(entry.input as { afterCommandId?: string }).afterCommandId,
      ).length;
    const focusState = () =>
      page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        label: document.activeElement?.getAttribute('aria-label'),
        body: document.activeElement === document.body,
        inModelList: !!document.activeElement?.closest('.connection-models-page'),
      }));
    const intent = async (id: string, checked: boolean) => {
      assert.equal(await toggle(id).isDisabled(), false, `${id}: normal queue disabled a switch`);
      if (checked) await toggle(id).check();
      else await toggle(id).uncheck();
      assert.equal(
        await toggle(id).isChecked(),
        checked,
        `${id}: UI did not immediately reflect the latest intent`,
      );
      assert.equal(await toggle(id).isDisabled(), false);
    };
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-queue-starting';
    });
    const enableViewport = primary.locator('.connection-models-viewport');
    await enableViewport.focus();
    await page.keyboard.press('End');
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await page.evaluate(() => window.liveAggregationFixture.settings('hold-model-reads'));
    const updatedSearch = primary.getByRole('searchbox');
    await filter.click();
    await updatedSearch.fill('fixture-model-b');
    await updatedSearch.press('Enter');
    await page.waitForFunction(() =>
      document.activeElement?.classList.contains('model-filter-trigger'),
    );
    assert.equal(await primary.getByRole('switch').count(), 1);
    const filteredRow = await toggle('model-b').elementHandle();
    for (let step = 0; step < 8 && (await focusState()).label !== '启用模型 model-b'; step++)
      await page.keyboard.press('Tab');
    assert.equal((await focusState()).label, '启用模型 model-b');
    await page.keyboard.press('Space');
    await waitForState((snapshot) => snapshot.pending === 1);
    await stage('settings-search-switch-pending');
    assert.equal(await filter.getAttribute('data-active'), 'true');
    assert.equal(await primary.getByRole('switch').count(), 1);
    assert.equal(await toggle('model-b').isChecked(), true);
    assert.equal(await toggle('model-b').isDisabled(), false);
    assert.equal(
      await toggle('model-b').evaluate((node, previous) => node === previous, filteredRow),
      true,
    );
    assert.equal((await focusState()).label, '启用模型 model-b');
    await filter.click();
    assert.equal(await updatedSearch.inputValue(), 'fixture-model-b');
    await updatedSearch.fill('');
    await updatedSearch.press('Enter');
    await intent('model-b', false);
    await intent('model-b', true);
    await intent('model-b', false);
    await intent(cId, true);
    await stage('settings-queue-head-held');
    const enabledPending = await state();
    assert.equal(modelPosts(enabledPending).length, 1);
    assert.equal(enabledPending.maxConcurrentWrites, 1);
    assert.equal(await primary.getByRole('switch').count(), 60);
    assert.equal(await saveDraft.count(), 0);
    await stage('settings-queue-provider-blocked');
    const beforeVerification = await state();
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await waitForState((snapshot) => snapshot.pendingModelReads === 1);
    const heldVerification = await state();
    assert.equal(modelPosts(heldVerification).length, 1);
    assert.equal(ordinaryReads(heldVerification), ordinaryReads(beforeVerification));
    assert.equal(await toggle('model-b').isChecked(), false);
    assert.equal(await toggle(cId).isChecked(), true);

    await enableViewport.focus();
    await page.keyboard.press('End');
    await toggle('model-b').focus();
    const enableViewportNode = await enableViewport.elementHandle();
    const enableScrollBefore = await enableViewport.evaluate((node) => node.scrollTop);
    const settingsScrollBefore = await page
      .locator('.connection-models-page')
      .evaluate((node) => node.scrollTop);
    assert.ok(enableScrollBefore > 0);
    const beforeEnableFocus = await focusState();
    await intent('model-b', true);
    await intent('model-b', false);
    await stage('settings-queue-own-read-held');
    const pendingEnableFocus = await focusState();
    assert.equal(pendingEnableFocus.label, '启用模型 model-b');
    assert.equal(pendingEnableFocus.body, false);
    assert.equal(
      await enableViewport.evaluate((node, previous) => node === previous, enableViewportNode),
      true,
    );
    assert.equal(await enableViewport.evaluate((node) => node.scrollTop), enableScrollBefore);
    await page.evaluate(() => window.liveAggregationFixture.settings('hold-provider-reads'));
    await page.evaluate(() => window.liveAggregationFixture.settings('release-model-reads'));
    await waitForState((snapshot) => snapshot.pendingProviderReads === 1);
    const beforeFlushIntents = await state();
    assert.equal(modelPosts(beforeFlushIntents).length, 3);
    assert.equal(await toggle('model-b').isChecked(), false);
    assert.equal(await toggle(cId).isChecked(), true);
    await intent('model-b', true);
    await intent(cId, false);
    await toggle('model-b').focus();
    await stage('settings-queue-flush-held');
    assert.equal(await toggle('model-b').isDisabled(), false);
    assert.equal(await toggle(cId).isDisabled(), false);
    assert.equal((await focusState()).label, '启用模型 model-b');
    assert.equal(
      await enableViewport.evaluate((node, previous) => node === previous, enableViewportNode),
      true,
    );
    assert.equal(await enableViewport.evaluate((node) => node.scrollTop), enableScrollBefore);
    // A transient Provider flush error must not reject the model tail.
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-provider-flush-failing';
    });
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await page.evaluate(() => window.liveAggregationFixture.settings('failed-provider-read-next'));
    await page.evaluate(() => window.liveAggregationFixture.settings('release-provider-reads'));
    await page.waitForFunction(
      () =>
        !!document.querySelector(
          '.native-toast-card, .connection-models-page .provider-notice[role="alert"]',
        ),
    );
    await waitForState((snapshot) => snapshot.pending === 1);
    await stage('settings-provider-flush-failed');
    const providerFlushFailed = await state();
    assert.equal(
      modelPosts(providerFlushFailed).length,
      4,
      'Provider GET failure discarded accepted model tail',
    );
    assert.equal(await toggle('model-b').isDisabled(), false);
    assert.equal(await toggle(cId).isDisabled(), false);
    assert.equal(await toggle('model-b').isChecked(), true);
    assert.equal(await toggle(cId).isChecked(), false);
    await waitForState((snapshot) => snapshot.pendingProviderReads > 0);
    await page.evaluate(() => window.liveAggregationFixture.settings('release-provider-reads'));
    await page.waitForFunction(
      () => !document.querySelector('.connection-models-page .provider-notice[role="alert"]'),
    );
    await stage('settings-provider-flush-auto-recovered');
    const providerFlushRecovered = await state();
    assert.equal(modelPosts(providerFlushRecovered).length, modelPosts(providerFlushFailed).length);
    assert.equal(
      await enableViewport.evaluate((node, previous) => node === previous, enableViewportNode),
      true,
    );
    assert.equal(await toggle('model-b').isDisabled(), false);
    assert.equal(await toggle(cId).isDisabled(), false);
    // Keep focus and the scroll anchor during the whole drain. Deferred navigation
    // is exercised with held writes below, separately from the retained-list checks.
    await stage('settings-queue-tail-held');
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await waitForState((snapshot) => {
      return (
        snapshot.audit.filter((entry) => entry.method === 'updateModelSettings').length === 5 &&
        snapshot.modelSettingsSubmissions.every((entry) => entry.phase === 'applied') &&
        snapshot.pending === 0 &&
        snapshot.pendingModelReads === 0 &&
        snapshot.pendingProviderReads === 0
      );
    });
    await stage('settings-queue-drained');
    const queueDrained = await state();
    assert.equal(queueDrained.maxConcurrentWrites, 1);
    assert.equal(queueDrained.models.find((entry) => entry.id === 'model-b')!.enabled, true);
    assert.equal(queueDrained.models.find((entry) => entry.id === cId)!.enabled, false);
    assert.deepEqual(
      modelPosts(queueDrained).map((entry) => (entry.input as ModelSettingsRequest).operation),
      [
        { kind: 'enabled', modelId: 'model-b', enabled: true },
        { kind: 'enabled', modelId: 'model-b', enabled: false },
        { kind: 'enabled', modelId: cId, enabled: true },
        { kind: 'enabled', modelId: 'model-b', enabled: true },
        { kind: 'enabled', modelId: cId, enabled: false },
      ],
    );
    for (const [index, entry] of modelPosts(queueDrained).entries()) {
      const input = entry.input as ModelSettingsRequest;
      const receipt = queueDrained.receipts.find((value) => value.commandId === input.commandId)!;
      assert.ok(receipt.state === 'applied' && 'postReadSet' in receipt.receipt);
      assert.equal(
        queueDrained.audit.filter(
          (value) =>
            value.method === 'settings.models.read' &&
            (value.input as { afterCommandId?: string }).afterCommandId === input.commandId,
        ).length,
        1,
      );
      const next = modelPosts(queueDrained)[index + 1]?.input as ModelSettingsRequest | undefined;
      if (next)
        assert.deepEqual(
          next.expectedReadSet,
          receipt.receipt.postReadSet,
          'next model POST did not use the exact prior publication proof',
        );
    }
    const appliedEnableFocus = await focusState();
    await Bun.write(
      path.join(artifact, `${label}-queue-focus.json`),
      JSON.stringify(
        {
          beforeEnableFocus,
          pendingEnableFocus,
          appliedEnableFocus,
          trace: await page.evaluate(() =>
            window.liveAggregationSamples
              .filter((sample) =>
                [
                  'settings-queue-own-read-held',
                  'settings-queue-flush-held',
                  'settings-provider-flush-failing',
                  'settings-provider-flush-failed',
                  'settings-provider-flush-auto-recovered',
                  'settings-queue-tail-held',
                  'settings-queue-drained',
                ].includes(sample.phase),
              )
              .map((sample) => ({
                phase: sample.phase,
                cause: sample.cause,
                time: sample.time,
                focus: sample.settings?.focus,
                models: sample.settings?.models.filter((row) =>
                  ['启用模型 model-b', '启用模型 primary-060'].includes(row.label ?? ''),
                ),
              })),
          ),
        },
        null,
        2,
      ),
    );
    assert.equal(appliedEnableFocus.label, '启用模型 model-b');
    assert.equal(appliedEnableFocus.body, false);
    assert.equal(
      await enableViewport.evaluate((node, previous) => node === previous, enableViewportNode),
      true,
    );
    const enableScrollAfter = await enableViewport.evaluate((node) => node.scrollTop);
    assert.equal(enableScrollAfter, enableScrollBefore);
    assert.equal(
      await page.locator('.connection-models-page').evaluate((node) => node.scrollTop),
      settingsScrollBefore,
    );
    console.log(
      JSON.stringify({
        theme,
        width,
        queue: {
          posts: modelPosts(queueDrained).length,
          maxConcurrent: queueDrained.maxConcurrentWrites,
          beforeEnableFocus,
          pendingEnableFocus,
          appliedEnableFocus,
          enableScrollBefore,
          enableScrollAfter,
        },
      }),
    );
    const queueVerification = {
      beforeVerification,
      heldVerification,
      beforeFlushIntents,
      providerFlushFailed,
      providerFlushRecovered,
      queueDrained,
    };
    await stage('settings-model-enabled');
    // Explicit fixture setup through the existing closed Bridge, not an implicit UI write.
    const defaultSetup = await page.evaluate(async () => {
      const facts = await window.kiteNative!.request({
        method: 'settings.models.read',
        generation: 1,
        scope: 'user',
      });
      if (
        !facts ||
        !('kind' in facts) ||
        facts.kind !== 'settings.models' ||
        !('observationId' in facts) ||
        facts.storeId !== 'store' ||
        facts.scope !== 'user'
      )
        throw Error('fixture_settings_setup_scope');
      return window.kiteNative!.request({
        method: 'settings.models.default',
        generation: 1,
        observationId: facts.observationId,
        modelId: 'model-b',
      });
    });
    assert.ok(
      defaultSetup &&
        'kind' in defaultSetup &&
        defaultSetup.kind === 'settings.models.submission' &&
        'phase' in defaultSetup &&
        defaultSetup.phase === 'applied',
    );
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-default-setup';
    });
    const beforeDefaultReopen = await page.evaluate(() =>
      window.liveAggregationFixture.settings('state'),
    );
    await back.click();
    await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
    await expectResume();
    assert.equal(await input.inputValue(), draft);
    await stage('settings-default-setup-closed');
    await openSettings();
    await category('模型提供商');
    await manager('Fixture Connection Updated').click();
    await toggle('model-a').waitFor();
    await page.waitForFunction(
      () =>
        !document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="启用模型 model-a"]')
          ?.disabled,
    );
    assert.equal(await toggle('model-b').isDisabled(), false);
    await stage('settings-default-changed');
    const defaultReopened = await page.evaluate(() =>
      window.liveAggregationFixture.settings('state'),
    );
    for (const method of ['getProviderSettings', 'getModelSettings'])
      assert.equal(
        defaultReopened.audit.filter((entry) => entry.method === method).length,
        beforeDefaultReopen.audit.filter((entry) => entry.method === method).length + 1,
        `${method}: reopening did not perform one lifecycle read`,
      );
    const defaultToggleSnapshots: Awaited<ReturnType<typeof state>>[] = [];
    for (const enabled of [false, true]) {
      const before = await state();
      const row = await toggle('model-b').elementHandle();
      await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
      await intent('model-b', enabled);
      await waitForState((snapshot) => snapshot.pending === 1);
      await stage(enabled ? 'settings-default-reenable-held' : 'settings-default-disable-held');
      assert.equal(await toggle('model-b').isDisabled(), false);
      await page.evaluate(() => window.liveAggregationFixture.settings('release'));
      await waitForState((snapshot) => {
        const entry = snapshot.modelSettingsSubmissions.at(-1);
        return (
          entry?.phase === 'applied' &&
          snapshot.models.find((model) => model.id === 'model-b')?.enabled === enabled &&
          snapshot.audit.some(
            (event) =>
              event.method === 'settings.models.read' &&
              (event.input as { afterCommandId?: string }).afterCommandId === entry.commandId,
          ) &&
          snapshot.pendingModelReads === 0
        );
      });
      await stage(enabled ? 'settings-default-reenabled' : 'settings-default-disabled');
      const after = await state();
      assert.equal(
        after.defaultModelId,
        'model-b',
        'toggling the default model silently selected a replacement',
      );
      assert.equal(after.models.find((model) => model.id === 'model-b')!.enabled, enabled);
      assert.equal(modelPosts(after).length, modelPosts(before).length + 1);
      assert.equal(
        await toggle('model-b').evaluate((node, previous) => node === previous, row),
        true,
      );
      const input = modelPosts(after).at(-1)!.input as ModelSettingsRequest;
      const receipt = after.receipts.find((entry) => entry.commandId === input.commandId)!;
      assert.ok(receipt.state === 'applied' && 'postReadSet' in receipt.receipt);
      const fresh = before.audit
        .filter((entry) => entry.method === 'getModelSettings.return')
        .at(-1)!.input as { readSet: ModelSettingsRequest['expectedReadSet'] };
      assert.deepEqual(
        input.expectedReadSet,
        fresh.readSet,
        'default toggle did not use its fresh observation',
      );
      assert.equal(
        after.audit.filter(
          (entry) =>
            entry.method === 'settings.models.read' &&
            (entry.input as { afterCommandId?: string }).afterCommandId === input.commandId,
        ).length,
        1,
      );
      if (defaultToggleSnapshots.length) {
        const previous = defaultToggleSnapshots.at(-1)!;
        const published = previous.receipts.at(-1)!;
        assert.ok(published.state === 'applied' && 'postReadSet' in published.receipt);
        assert.deepEqual(
          input.expectedReadSet,
          published.receipt.postReadSet,
          'reenable did not use the exact disable publication proof',
        );
      }
      defaultToggleSnapshots.push(after);
    }
    const beforeUnknown = await page.evaluate(() =>
      window.liveAggregationFixture.settings('state'),
    );
    await page.evaluate(() => window.liveAggregationFixture.settings('hold-lookups'));
    await page.evaluate(() => window.liveAggregationFixture.settings('unknown-next'));
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await intent('model-a', false);
    await waitForState((snapshot) => snapshot.pending === 1);
    await intent('model-a', true);
    await intent(cId, true);
    await stage('settings-queue-unknown-tail-held');
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    const unresolved = page.getByRole('region', { name: '待确认的模型更改', exact: true });
    await unresolved.getByRole('button', { name: '查看结果', exact: true }).waitFor();
    await stage('settings-model-unknown');
    assert.equal(await toggle('model-a').isDisabled(), true);
    assert.equal(await toggle('model-b').isDisabled(), true);
    assert.equal(await toggle(cId).isChecked(), false, 'unknown head retained an unissued tail');
    const unknown = await page.evaluate(() => window.liveAggregationFixture.settings('state'));
    assert.equal(unknown.modelSettingsSubmissions.at(-1)?.phase, 'unknown');
    assert.equal(
      unknown.audit.filter((entry) => entry.method === 'updateModelSettings').length,
      beforeUnknown.audit.filter((entry) => entry.method === 'updateModelSettings').length + 1,
    );
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-unknown-closing';
    });
    await back.click();
    await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
    await expectResume();
    assert.equal(await input.inputValue(), draft);
    await openSettings();
    await category('模型提供商');
    await unresolved.getByRole('button', { name: '查看结果', exact: true }).waitFor();
    assert.equal(await page.locator('.desktop-settings-dialog [role="switch"]').count(), 0);
    await stage('settings-unknown-reopened');
    const reopened = await page.evaluate(() => window.liveAggregationFixture.settings('state'));
    assert.equal(
      reopened.audit.filter((entry) => entry.method === 'updateModelSettings').length,
      unknown.audit.filter((entry) => entry.method === 'updateModelSettings').length,
    );
    await waitForState((snapshot) => snapshot.pendingLookups > 0);
    const lookupHeld = await state();
    assert.equal(modelPosts(lookupHeld).length, modelPosts(unknown).length);
    assert.ok(
      lookupHeld.audit
        .filter((entry) => entry.method === 'getHostMutation')
        .every(
          (entry) =>
            (entry.input as { commandId: string }).commandId ===
            unknown.modelSettingsSubmissions.at(-1)!.commandId,
        ),
    );
    await stage('settings-unknown-auto-lookup-held');
    await page.evaluate(() => window.liveAggregationFixture.settings('release-lookups'));
    await unresolved.waitFor({ state: 'hidden' });
    await manager('Fixture Connection Updated').click();
    await page.waitForFunction(
      () =>
        !document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="启用模型 model-a"]')
          ?.disabled,
    );
    assert.equal(await toggle('model-a').isChecked(), false);
    assert.equal(await toggle('model-b').isChecked(), true);
    assert.equal(await toggle('model-b').isDisabled(), false);
    assert.equal(await toggle(cId).isChecked(), false, 'lookup revived the discarded tail');
    await stage('settings-model-confirmed');
    const confirmed = await page.evaluate(() => window.liveAggregationFixture.settings('state'));
    assert.equal(
      confirmed.audit.filter((entry) => entry.method === 'updateModelSettings').length,
      unknown.audit.filter((entry) => entry.method === 'updateModelSettings').length,
    );
    assert.equal(
      confirmed.audit
        .filter((entry) => entry.method === 'getHostMutation')
        .every(
          (entry) =>
            (entry.input as { commandId: string }).commandId ===
            unknown.modelSettingsSubmissions.at(-1)!.commandId,
        ),
      true,
    );
    assert.equal(
      confirmed.audit.filter((entry) => entry.method === 'updateProviderSettings').length,
      1,
    );
    assert.equal(
      confirmed.audit.filter((entry) => entry.method === 'updateModelSettings').length,
      9,
    );
    assert.deepEqual(
      confirmed.audit
        .filter((entry) => entry.method === 'updateModelSettings')
        .map((entry) => (entry.input as ModelSettingsRequest).operation),
      [
        { kind: 'enabled', modelId: 'model-b', enabled: true },
        { kind: 'enabled', modelId: 'model-b', enabled: false },
        { kind: 'enabled', modelId: cId, enabled: true },
        { kind: 'enabled', modelId: 'model-b', enabled: true },
        { kind: 'enabled', modelId: cId, enabled: false },
        { kind: 'default', modelId: 'model-b' },
        { kind: 'enabled', modelId: 'model-b', enabled: false },
        { kind: 'enabled', modelId: 'model-b', enabled: true },
        { kind: 'enabled', modelId: 'model-a', enabled: false },
      ],
    );
    assert.deepEqual(await visibleRows(), [...modelLabels].sort());
    const recovery = async (phase: string) => {
      assert.equal(await page.locator('.provider-read-recovery').count(), 0);
      await page.evaluate(() => window.liveAggregationFixture.settings('release-model-reads'));
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLButtonElement>(
            '[role="switch"][aria-label="启用模型 primary-060"]',
          )?.disabled,
      );
      await stage(phase);
      assert.equal(await page.locator('.provider-model-settings [role="alert"]').count(), 0);
      assert.equal(await page.locator('.provider-read-recovery').count(), 0);
      return state();
    };
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-known-failure-starting';
    });
    await page.evaluate(() => window.liveAggregationFixture.settings('failed-next'));
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await intent(cId, true);
    await waitForState((snapshot) => snapshot.pending === 1);
    await intent('model-a', true);
    await page.evaluate(() => window.liveAggregationFixture.settings('hold-model-reads'));
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>(
          '[role="switch"][aria-label="启用模型 primary-060"]',
        )?.disabled === true,
    );
    assert.equal(
      await page.getByRole('button', { name: '重新读取提供商与模型配置', exact: true }).count(),
      0,
    );
    await stage('settings-known-failure-stopped');
    const knownFailure = await state();
    assert.equal(modelPosts(knownFailure).length, modelPosts(confirmed).length + 1);
    assert.equal(knownFailure.modelSettingsSubmissions.at(-1)?.phase, 'failed');
    assert.equal(await toggle(cId).isChecked(), false);
    assert.equal(await toggle('model-a').isChecked(), false);
    assert.equal(await toggle(cId).isDisabled(), true);
    const knownRecovered = await recovery('settings-known-failure-recovered');
    assert.equal(modelPosts(knownRecovered).length, modelPosts(knownFailure).length);
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-foreign-read-starting';
    });
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await page.evaluate(() => window.liveAggregationFixture.settings('foreign-read-next'));
    await intent(cId, true);
    await waitForState((snapshot) => snapshot.pending === 1);
    await intent('model-a', true);
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>(
          '[role="switch"][aria-label="启用模型 primary-060"]',
        )?.disabled === true,
    );
    assert.equal(
      await page.getByRole('button', { name: '重新读取提供商与模型配置', exact: true }).count(),
      0,
    );
    await stage('settings-foreign-read-stopped');
    const foreignFailure = await state();
    assert.equal(modelPosts(foreignFailure).length, modelPosts(knownRecovered).length + 1);
    assert.equal(
      await toggle(cId).isChecked(),
      true,
      'applied head was rolled back after a failed continuation',
    );
    assert.equal(
      await toggle('model-a').isChecked(),
      false,
      'foreign continuation drained an unissued tail',
    );
    assert.equal(await toggle(cId).isDisabled(), true);
    const published = foreignFailure.receipts.at(-1)!;
    assert.ok(published.state === 'applied' && 'postReadSet' in published.receipt);
    const foreignRead = foreignFailure.audit
      .filter((entry) => entry.method === 'getModelSettings.return')
      .at(-1)!.input as { readSet: ModelSettingsRequest['expectedReadSet'] };
    assert.notDeepEqual(
      foreignRead.readSet,
      published.receipt.postReadSet,
      'foreign read did not differ from frozen publication proof',
    );
    const foreignRecovered = await recovery('settings-foreign-read-recovered');
    assert.equal(modelPosts(foreignRecovered).length, modelPosts(foreignFailure).length);
    assert.equal(foreignRecovered.maxConcurrentWrites, 1);
    assert.equal(await toggle('model-a').isChecked(), false);
    assert.equal(await toggle(cId).isChecked(), true);
    await intent(cId, false);
    await waitForState((snapshot) => {
      return (
        snapshot.modelSettingsSubmissions.at(-1)?.phase === 'applied' &&
        snapshot.models.find((model) => model.id === 'primary-060')?.enabled === false
      );
    });
    await stage('settings-recovered-new-intent');
    const recoveredNewIntent = await state();
    assert.equal(modelPosts(recoveredNewIntent).length, modelPosts(foreignRecovered).length + 1);
    assert.equal(
      await toggle('model-a').isChecked(),
      false,
      'automatic recovery replayed discarded tail',
    );
    // A connection-wide choice and an independent row edit drain through the same queue.
    // A close request made mid-save must not drop either or unmount the form early.
    const efforts = primary.getByRole('button', {
      name: 'Fixture Connection Updated 的思考强度',
      exact: true,
    });
    assert.equal(await efforts.count(), 1);
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await efforts.click();
    await page.getByRole('menuitemcheckbox', { name: '极高', exact: true }).click();
    await page.keyboard.press('Escape');
    await waitForState((snapshot) => snapshot.pending === 1);
    const windowField = primary.getByRole('combobox', {
      name: 'fixture-model-a 的上下文长度',
      exact: true,
    });
    await windowField.click();
    await page.getByRole('option', { name: '128K', exact: true }).click();
    await back.click();
    await stage('settings-connection-choice-close-deferred');
    assert.ok(await primary.isVisible());
    assert.ok((await efforts.innerText()).includes('5 档'));
    assert.equal((await windowField.innerText()).trim(), '128K');
    const beforeDeferredClose = await state();
    assert.equal(modelPosts(beforeDeferredClose).length, modelPosts(recoveredNewIntent).length + 1);
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
    await expectResume();
    await stage('settings-queue-closed');
    assert.equal(await input.inputValue(), draft);
    await openSettings();
    await category('模型提供商');
    await manager('Fixture Connection Updated').click();
    await windowField.waitFor();
    assert.equal((await windowField.innerText()).trim(), '128K');
    assert.ok((await efforts.innerText()).includes('5 档'));
    const afterDeferredClose = await state();
    assert.equal(afterDeferredClose.maxConcurrentWrites, 1);
    assert.deepEqual(
      modelPosts(afterDeferredClose)
        .slice(modelPosts(recoveredNewIntent).length)
        .map((entry) => (entry.input as ModelSettingsRequest).operation),
      [
        {
          kind: 'providerEfforts',
          connectionId: 'e'.repeat(64),
          choices: ['low', 'medium', 'high', 'max', 'ultar'],
        },
        { kind: 'contextWindow', modelId: 'model-a', contextWindowTokens: 131072 },
      ],
    );
    await detailBack.click();
    await manager('Second Fixture Connection').click();
    assert.ok((await secondary.locator('.model-effort-select').innerText()).includes('全部 6 档'));
    await detailBack.click();
    await stage('settings-connection-choice-confirmed');
    unifiedVerification = {
      beforeDeferredClose,
      afterDeferredClose,
      beforeSave,
      queueVerification,
      knownFailure,
      knownRecovered,
      foreignFailure,
      foreignRecovered,
      recoveredNewIntent,
      held,
      providerApplied,
      beforeUnknown,
      unknown,
      reopened,
      lookupHeld,
      confirmed,
      defaultSetup,
      defaultReopened,
      defaultToggleSnapshots,
      beforeDefaultReopen,
      listTop,
      listMiddle,
      listBottom,
      grid,
      secondTop,
      secondBottom,
      primaryDetail,
      shortDetail,
      shortList,
      secondDetail,
      closedCards,
      enabledPending,
      enableFocus: {
        before: beforeEnableFocus,
        pending: pendingEnableFocus,
        applied: appliedEnableFocus,
      },
      enableScroll: {
        viewportBefore: enableScrollBefore,
        settingsBefore: settingsScrollBefore,
        viewportAfter: enableScrollAfter,
      },
    };
  }
  const categoryChecks = [];
  for (const name of ['常规', '外观', '网络与安全', '模型提供商']) {
    await category(name, name === '网络与安全');
    const pressed = await settingsNavigation
      .locator('button[aria-pressed="true"]')
      .allTextContents();
    assert.deepEqual(pressed, [name]);
    await stage(`settings-category-${name}`);
    categoryChecks.push({ category: name, pressed, keyboard: name === '网络与安全' });
  }
  await back.click();
  await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
  await expectResume();
  await stage('settings-returned');
  assert.equal(await input.inputValue(), draft);
  assert.equal(await input.evaluate((node, original) => node === original, originalInput), true);
  assert.equal(
    await page
      .locator('.client-panels')
      .evaluate((node, original) => node === original, originalPanels),
    true,
  );
  assert.equal(await page.locator('.client-panels').getAttribute('aria-hidden'), null);
  assert.equal(
    await page.locator('.client-panels').evaluate((node) => node.hasAttribute('inert')),
    false,
  );
  assert.deepEqual(
    await conversationReads(),
    reads,
    'settings navigation reread or switched the conversation',
  );
  await openSettings();
  await stage('settings-reopened');
  await showCategories();
  assert.deepEqual(
    await settingsNavigation.locator('button[aria-pressed="true"]').allTextContents(),
    ['常规'],
  );
  await category('常规');
  await back.focus();
  await page.keyboard.press('Enter');
  await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
  await expectResume();
  await stage('settings-keyboard-returned');
  assert.equal(await input.inputValue(), draft);
  assert.deepEqual(await conversationReads(), reads);
  if (settingsModels) {
    const beforePreparing = await page.evaluate(
      () => window.liveAggregationFixture.requests.length,
    );
    await newConversation.click();
    const newInput = page.getByRole('textbox', { name: '新对话草稿', exact: true });
    await newInput.waitFor();
    const preparedPicker = page.getByRole('region', { name: '下一轮模型选择', exact: true });
    const remembered = preparedPicker.getByRole('button', {
      name: /^模型：Model B/,
      disabled: false,
    });
    await remembered.waitFor();
    assert.ok(await remembered.isEnabled());
    await stage('settings-new-conversation-remembered-model');
    assert.equal(
      await page.evaluate(
        () =>
          window.liveAggregationFixture.requests.filter(
            (request) => request.method === 'conversation.send',
          ).length,
      ),
      0,
    );
    // Only the explicit browser preference can restore a prepared route; no preference
    // must still ignore the configured default and the adjacent Session selection.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage))
        if (key.startsWith('kite.desktop.recommended-model.')) localStorage.removeItem(key);
    });
    await newConversation.click();
    const unselected = preparedPicker.getByRole('button', {
      name: '模型：选择模型',
      exact: true,
      disabled: false,
    });
    await unselected.waitFor();
    assert.ok(await unselected.isEnabled());
    await newInput.fill('new unsent draft requires an explicit model 雪🙂');
    assert.equal(
      await page.getByRole('button', { name: '发送首条消息', exact: true }).isDisabled(),
      true,
    );
    await newInput.press('Enter');
    await stage('settings-new-conversation-model-unselected');
    const preparingRequests = await page.evaluate(
      (offset) => window.liveAggregationFixture.requests.slice(offset),
      beforePreparing,
    );
    assert.equal(
      preparingRequests.filter((request) => request.method === 'conversation.models.read').length,
      2,
    );
    assert.equal(
      preparingRequests.filter((request) => request.method === 'conversation.send').length,
      0,
    );
    assert.equal(
      preparingRequests.filter((request) =>
        [
          'settings.providers.save',
          'settings.models.enabled',
          'settings.models.default',
          'settings.models.contextWindow',
          'settings.models.providerEfforts',
        ].includes(request.method),
      ).length,
      0,
    );
    assert.deepEqual(
      await conversationReads(),
      [...reads, { method: 'draft.read', generation: 1, sessionId: 'new-conversation' }],
      'preparing created or selected a Session before sending',
    );
    modelChoiceVerification = {
      ...modelChoiceVerification,
      remembered: 'Model B',
      preparing: '选择模型',
      sendDisabled: true,
      preparingRequests,
      originalDraftNotSubmitted: draft,
    };
  }
  const samples = await page.evaluate(() => window.liveAggregationSamples);
  await cdp.send('Page.stopScreencast');
  assert.deepEqual(errors, []);
  if (settingsModels) {
    for (const phases of [
      ['settings-unified-loaded'],
      ['settings-provider-applied'],
      ['settings-queue-head-held'],
      [
        'settings-queue-own-read-held',
        'settings-queue-flush-held',
        'settings-provider-flush-failing',
        'settings-provider-flush-failed',
        'settings-provider-flush-auto-recovered',
      ],
      ['settings-queue-tail-held', 'settings-queue-drained', 'settings-model-enabled'],
      [
        'settings-default-changed',
        'settings-default-disable-held',
        'settings-default-disabled',
        'settings-default-reenable-held',
        'settings-default-reenabled',
        'settings-model-unknown',
      ],
    ]) {
      const workflow = samples.filter((sample) => phases.includes(sample.phase));
      const rows = workflow[0]!.settings!.models;
      assert.equal(rows.length, 60);
      for (const sample of workflow) {
        assert.deepEqual(
          sample.settings?.models.map((row) => [row.label, row.node]),
          rows.map((row) => [row.label, row.node]),
          `${sample.phase}: model rows duplicated or remounted during refresh`,
        );
        assert.equal(sample.overflow, false, `${sample.phase}: page overflow`);
        if (['settings-queue-own-read-held', 'settings-queue-tail-held'].includes(phases[0]!)) {
          assert.equal(
            sample.settings?.focus.inModelList,
            true,
            `${sample.phase}: focus escaped the provider detail`,
          );
          assert.ok(
            ['启用模型 model-b', '启用模型 primary-060'].includes(
              sample.settings?.focus.label ?? '',
            ),
            `${sample.phase}: normal queue lost checkbox focus`,
          );
          for (const row of sample.settings?.models ?? [])
            if (row.label === '启用模型 model-b' || row.label === '启用模型 primary-060')
              assert.equal(
                row.disabled,
                false,
                `${sample.phase}: normal queue disabled live controls`,
              );
        }
      }
    }
    for (const sample of samples) {
      if (
        [
          'settings-queue-starting',
          'settings-queue-head-held',
          'settings-queue-provider-inspect',
          'settings-queue-provider-blocked',
          'settings-queue-own-read-held',
          'settings-queue-flush-held',
          'settings-queue-tail-held',
          'settings-queue-drained',
        ].includes(sample.phase)
      ) {
        assert.equal(
          sample.settings?.recoveryControls ?? 0,
          0,
          `${sample.phase}: unexpected recovery control`,
        );
        assert.equal(
          sample.settings?.errors ?? 0,
          0,
          `${sample.phase}: unexpected configuration error`,
        );
        assert.equal(
          sample.settings?.readOnly ?? false,
          false,
          `${sample.phase}: unexpected readonly configuration`,
        );
      }
      const labels = sample.settings?.models.map((row) => row.label) ?? [];
      assert.equal(new Set(labels).size, labels.length, `${sample.phase}: duplicate model ID`);
      assert.equal(
        sample.settings?.defaultControls ?? 0,
        0,
        `${sample.phase}: default model control reappeared`,
      );
      assert.equal(
        sample.settings?.defaultBadges ?? 0,
        0,
        `${sample.phase}: default badge reappeared`,
      );
      assert.equal(
        sample.settings?.headerRefreshControls ?? 0,
        0,
        `${sample.phase}: header refresh control reappeared`,
      );
    }
  }
  report.cases.push({
    theme,
    width,
    errors,
    screenshotFrames: sample.screenshotFrames,
    samples,
    verification: {
      normal,
      hover,
      focus,
      navigation,
      navigationHover,
      navigationAlignment,
      categoryChecks,
      modelChoiceVerification,
      unifiedVerification,
      iconChecks,
      preservedDraft: draft,
      conversationReads: reads.length,
      settingsDataCoverage: settingsModels
        ? 'Production Native UI and Main managers with shared anonymous in-memory Client views/receipts; no real Service or keychain persistence.'
        : 'Navigation only: existing Bridge has no settings data reader; null replies exercise the real unavailable state.',
    },
  });
  await Bun.write(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({
      theme,
      width,
      samples: samples.length,
      screenshotFrames: sample.screenshotFrames,
      errors,
    }),
  );
  await page.close();
}
