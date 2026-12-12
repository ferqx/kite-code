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
    assert.deepEqual(choiceRequests, [], 'choosing a model submitted or persisted an intent');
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
  if (settingsModels) await page.evaluate(() => window.liveAggregationFixture.settings('start'));
  const openSettings = async () => {
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.locator('.desktop-settings-dialog').waitFor();
  };
  const back = page.getByRole('button', { name: '返回应用', exact: true });
  const geometry = async () =>
    back.evaluate((node) => {
      const rect = (element: Element) => {
        const box = element.getBoundingClientRect();
        return [box.x, box.y, box.width, box.height];
      };
      const style = getComputedStyle(node);
      const general = node.parentElement!.querySelector('button:nth-child(2)')!;
      return {
        box: rect(node),
        general: rect(general),
        header: rect(document.querySelector('.desktop-settings-header')!),
        gap: style.gap,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        color: style.color,
        background: style.backgroundColor,
        outline: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineOffset: style.outlineOffset,
        focusVisible: node.matches(':focus-visible'),
        first: node.parentElement!.firstElementChild === node,
        sameNavigation: node.parentElement === general.parentElement,
        navLabel: node.parentElement!.getAttribute('aria-label'),
        headerButtons: document.querySelectorAll('.desktop-settings-header button').length,
        nestedButtons: document.querySelectorAll('.desktop-settings-dialog button button').length,
        overflow: document.documentElement.scrollWidth > innerWidth,
        platform: document.documentElement.dataset.platform,
      };
    });
  await stage('settings-draft');
  await openSettings();
  await page.mouse.move(width - 10, 900);
  await stage('settings-open');
  const normal = await geometry();
  assert.ok(normal.first && normal.sameNavigation && normal.navLabel === '设置分类');
  assert.equal(normal.headerButtons, 0);
  assert.equal(normal.nestedButtons, 0);
  assert.equal(normal.gap, '10px');
  assert.equal(normal.color, navigation.color, 'return does not use the navigation foreground');
  assert.equal(normal.box[3], navigation.height);
  assert.equal(normal.gap, navigation.gap);
  assert.equal(normal.paddingLeft, navigation.paddingLeft);
  assert.equal(normal.paddingRight, navigation.paddingRight);
  assert.equal(normal.paddingLeft, '10px');
  assert.equal(normal.box[3], 32);
  assert.equal(normal.box[0], normal.general[0]);
  assert.equal(normal.box[2], normal.general[2]);
  assert.ok(normal.box[1]! >= normal.header[1]! + normal.header[3]!);
  assert.equal(normal.box[1]! - normal.header[1]! - normal.header[3]!, 8);
  assert.ok(normal.box[0]! < 80, 'return retained the traffic-light horizontal indent');
  assert.equal(normal.overflow, false);
  const settingsNavigation = page.getByRole('navigation', { name: '设置分类', exact: true });
  const navigationLabels = ['返回应用', '常规', '提供商与模型', 'MCP', 'Skills'];
  assert.equal(await settingsNavigation.getByRole('button').count(), navigationLabels.length);
  for (const label of navigationLabels) {
    const button = settingsNavigation.getByRole('button', { name: label, exact: true });
    await defaultIcon(`settings ${label}`, button.locator(':scope > svg'), button, {
      minHeight: 32,
    });
  }
  const navigationAlignment = await settingsNavigation.getByRole('button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const icon = node.querySelector('svg')!.getBoundingClientRect();
      const label = node.querySelector(':scope > span')!.getBoundingClientRect();
      return {
        name: node.textContent,
        iconLeft: icon.left,
        labelLeft: label.left,
        iconCenter: icon.top + icon.height / 2,
        labelCenter: label.top + label.height / 2,
      };
    }),
  );
  for (const item of navigationAlignment) {
    assert.equal(
      item.iconLeft,
      navigationAlignment[0]!.iconLeft,
      `${item.name} icon is misaligned`,
    );
    assert.equal(
      item.labelLeft,
      navigationAlignment[0]!.labelLeft,
      `${item.name} label is misaligned`,
    );
    assert.ok(
      Math.abs(item.iconCenter - item.labelCenter) <= 1,
      `${item.name} is not vertically aligned`,
    );
  }
  assert.equal(await page.locator('.client-panels').getAttribute('aria-hidden'), 'true');
  assert.equal(
    await page.locator('.client-panels').evaluate((node) => node.hasAttribute('inert')),
    true,
  );
  await back.hover();
  await stage('settings-return-hover');
  const hover = await geometry();
  assert.deepEqual(hover.box, normal.box);
  assert.notEqual(hover.background, normal.background);
  assert.equal(hover.background, navigationHover.background);
  await page.mouse.move(width - 10, 900, { steps: 8 });
  await page.getByRole('button', { name: '常规', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await back.evaluate((node) => node === document.activeElement), true);
  await stage('settings-return-focus');
  const focus = await geometry();
  assert.deepEqual(focus.box, normal.box);
  assert.ok(focus.focusVisible);
  assert.ok(
    focus.box[1]! -
      Number.parseFloat(focus.outlineWidth) -
      Number.parseFloat(focus.outlineOffset) >=
      focus.header[1]! + focus.header[3]!,
    'keyboard focus outline overlaps the native title area',
  );
  let unifiedVerification: unknown;
  if (settingsModels) {
    await settingsNavigation.getByRole('button', { name: '提供商与模型', exact: true }).click();
    const toggle = (id: string) =>
      page.getByRole('switch', { name: `启用模型 ${id}`, exact: true });
    const manager = (label: string) =>
      page.getByRole('button', { name: `管理 ${label} 的模型`, exact: true });
    const popup = (label: string) =>
      page.getByRole('dialog', { name: `${label} 的模型管理`, exact: true });
    const primary = page.getByRole('dialog', {
      name: /^Fixture Connection(?: Updated)? 的模型管理$/,
    });
    const secondary = popup('Second Fixture Connection');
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
    const popupGeometry = async (label: string) =>
      popup(label).evaluate((node, label) => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const color = document.createElement('canvas');
        color.width = color.height = 1;
        const context = color.getContext('2d')!;
        context.fillStyle = style.getPropertyValue('--card').trim();
        context.fillRect(0, 0, 1, 1);
        const cardColor = context.fillStyle;
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = style.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        const trigger = [...document.querySelectorAll('.connection-models-trigger')].find(
          (entry) => entry.getAttribute('aria-label') === `管理 ${label} 的模型`,
        )!;
        const triggerBox = trigger.getBoundingClientRect();
        const triggerFirst = trigger.querySelector(':scope > span')!.getBoundingClientRect();
        const triggerLast = trigger
          .querySelector(':scope > span:last-child')!
          .getBoundingClientRect();
        const row = node.querySelector('.settings-model-option')!;
        const name = row.querySelector('strong')!.getBoundingClientRect();
        const control = row.querySelector('[role="switch"]')!.getBoundingClientRect();
        return {
          box: [box.x, box.y, box.width, box.height],
          width: innerWidth,
          height: innerHeight,
          settingsContainer: !!node.closest('.desktop-settings'),
          cardContainer: !!node.closest('.provider-instance'),
          contentScroller: !!node.closest('.settings-content'),
          hidden: !!node.closest('[aria-hidden="true"],[inert]'),
          horizontal: node.scrollWidth > node.clientWidth + 1,
          visibility: style.visibility,
          background: context.fillStyle,
          backgroundAlpha: context.getImageData(0, 0, 1, 1).data[3],
          cardBackground: cardColor,
          filterControls: node.querySelectorAll('select,[role="combobox"]').length,
          searchControls: node.querySelectorAll('input:not([role="switch"]),[role="searchbox"]')
            .length,
          listCount: node.querySelectorAll('.connection-models-scroll').length,
          extraButtons: node.querySelectorAll(':is(button,[role="button"]):not([role="switch"])')
            .length,
          searchBottom: node.querySelector('input[type="search"]')!.getBoundingClientRect().bottom,
          listTop: node.querySelector('.connection-models-viewport')!.getBoundingClientRect().top,
          listBorderTop: getComputedStyle(node.querySelector('.connection-models-scroll')!)
            .borderTopWidth,
          triggerWidth: triggerBox.width,
          triggerTextLeft: triggerFirst.left - triggerBox.left,
          triggerTextRight: triggerBox.right - triggerLast.right,
          modelTextLeft: name.left - box.left,
          modelSwitchRight: box.right - control.right,
          optionsPadding: getComputedStyle(node.querySelector('.settings-model-options')!).padding,
        };
      }, label);
    const assertPopup = async (label: string) => {
      const geometry = await popupGeometry(label);
      assert.ok(
        geometry.settingsContainer &&
          !geometry.cardContainer &&
          !geometry.contentScroller &&
          !geometry.hidden,
        'model popup portal is clipped or hidden by settings modal',
      );
      assert.ok(
        geometry.box[0]! >= 0 &&
          geometry.box[1]! >= 0 &&
          geometry.box[0]! + geometry.box[2]! <= geometry.width + 1 &&
          geometry.box[1]! + geometry.box[3]! <= geometry.height + 1,
        'model popup escaped viewport',
      );
      assert.equal(geometry.horizontal, false);
      assert.equal(geometry.visibility, 'visible');
      assert.equal(geometry.backgroundAlpha, 255, 'model popup background is transparent');
      assert.equal(
        geometry.background,
        geometry.cardBackground,
        'model popup does not use the actual card surface',
      );
      assert.equal(geometry.filterControls, 0, 'removed status filter is still rendered');
      assert.equal(geometry.searchControls, 1);
      assert.equal(geometry.listCount, 1);
      assert.equal(geometry.extraButtons, 0);
      assert.ok(
        geometry.searchBottom <= geometry.listTop,
        'model search overlaps the scrolling list',
      );
      assert.equal(geometry.listBorderTop, '0px');
      assert.ok(
        geometry.box[2]! > 0 && geometry.box[2]! <= Math.min(320, geometry.triggerWidth) + 0.5,
        'model popup exceeds its width cap',
      );
      assert.ok(Math.abs(geometry.triggerTextLeft - 10) < 0.5);
      assert.ok(Math.abs(geometry.triggerTextRight - 10) < 0.5);
      assert.ok(Math.abs(geometry.modelTextLeft - 17) < 0.5, 'model name left inset differs');
      assert.ok(Math.abs(geometry.modelSwitchRight - 17) < 0.5, 'model switch right inset differs');
      assert.equal(geometry.optionsPadding, '0px');
      assert.equal(await page.locator('.connection-models-popover').count(), 1);
      return geometry;
    };
    await manager('Fixture Connection').waitFor();
    assert.equal(
      await page
        .locator('.provider-model-settings .settings-page-heading')
        .getByRole('button', { name: /刷新|重新读取/ })
        .count(),
      0,
    );
    assert.equal(await page.locator('.desktop-settings-dialog [role="switch"]').count(), 0);
    for (const label of ['Fixture Connection', 'Second Fixture Connection', '其他模型'])
      assert.equal(await manager(label).getAttribute('aria-expanded'), 'false');
    await stage('settings-catalog-collapsed');
    const grid = await page.locator('.provider-instance-list').evaluate((node) => ({
      display: getComputedStyle(node).display,
      columns: getComputedStyle(node).gridTemplateColumns,
      cards: [...node.querySelectorAll(':scope > .provider-instance')].map((card) => {
        const box = card.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }),
      headingBottom: node
        .closest('.provider-settings')!
        .querySelector('.settings-page-heading')!
        .getBoundingClientRect().bottom,
      directoryTop: node
        .closest('.provider-settings')!
        .querySelector('.provider-directory')!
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
    assert.equal(grid.cards[0]!.x, grid.cards[1]!.x);
    assert.ok(grid.cards[1]!.y >= grid.cards[0]!.y + grid.cards[0]!.height);
    const closedCards = await cardGeometry();
    await manager('Fixture Connection').click();
    await toggle('model-a').waitFor();
    const modelSearch = primary.getByRole('searchbox', {
      name: '搜索 Fixture Connection 的模型',
    });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '搜索 Fixture Connection 的模型',
    );
    assert.equal(await primary.getByRole('switch').count(), 60);
    const primaryPopup = await assertPopup('Fixture Connection');
    assert.deepEqual(
      await cardGeometry(),
      closedCards,
      'opening model popup changed card/grid geometry',
    );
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
    const listTop = await scrollState();
    assert.ok(listTop.height > 0 && listTop.height <= 320);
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
    await primary.waitFor({ state: 'hidden' });
    await stage('settings-popup-escape');
    assert.equal(await page.locator('.desktop-settings-dialog').isVisible(), true);
    assert.equal(
      await manager('Fixture Connection').evaluate((node) => node === document.activeElement),
      true,
    );
    assert.deepEqual(await cardGeometry(), closedCards);
    await page.setViewportSize({ width, height: 480 });
    const shortClosedCards = await cardGeometry();
    await manager('Fixture Connection').click();
    await primary.waitFor();
    await stage('settings-popup-short-viewport');
    assert.equal(await modelSearch.inputValue(), '');
    const shortPopup = await assertPopup('Fixture Connection');
    const shortList = await scrollState();
    assert.ok(shortList.height > 0 && shortList.height <= 320);
    assert.deepEqual(await cardGeometry(), shortClosedCards, 'short viewport popup resized cards');
    assert.equal(await primary.getByRole('switch').count(), 60);
    await page.keyboard.press('Escape');
    await primary.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width, height: 1000 });
    await manager('Fixture Connection').click();
    assert.equal(await primary.getByRole('switch').count(), 60);
    if (width < 800) {
      await page.keyboard.press('Escape');
      await primary.waitFor({ state: 'hidden' });
      await stage('settings-popup-close-before-switch');
      assert.equal(
        await manager('Fixture Connection').evaluate((node) => node === document.activeElement),
        true,
      );
      assert.deepEqual(await cardGeometry(), closedCards);
    }
    await manager('Second Fixture Connection').click();
    assert.equal(await secondary.getByRole('switch').count(), 20);
    assert.equal(await primary.getByRole('switch').count(), 0);
    assert.equal(await toggle('secondary-001').count(), 1);
    const secondPopup = await assertPopup('Second Fixture Connection');
    assert.deepEqual(
      await cardGeometry(),
      closedCards,
      'switching model popup changed grid geometry',
    );
    await stage('settings-second-connection-expanded');
    const secondList = page.getByRole('region', {
      name: 'Second Fixture Connection 的模型列表',
      exact: true,
    });
    await secondList.scrollIntoViewIfNeeded();
    await secondList.focus();
    const secondTop = await scrollState(secondList);
    assert.ok(secondTop.height > 0 && secondTop.height <= 320);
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
    await stage('settings-second-popup-escape');
    assert.equal(
      await manager('Second Fixture Connection').evaluate(
        (node) => node === document.activeElement,
      ),
      true,
    );
    assert.equal(await secondary.getByRole('switch').count(), 0);
    await manager('其他模型').click();
    await toggle('unmapped-model').waitFor();
    assert.equal(await popup('其他模型').getByRole('switch').count(), 1);
    await assertPopup('其他模型');
    await stage('settings-popup-fallback');
    await page.locator('.provider-model-settings .settings-page-heading h2').click();
    await popup('其他模型').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.desktop-settings-dialog').isVisible(), true);
    assert.deepEqual(await cardGeometry(), closedCards);
    await stage('settings-popup-outside');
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
    await page.getByRole('button', { name: '编辑 Fixture Connection', exact: true }).click();
    await primary.waitFor({ state: 'hidden' });
    await page
      .getByRole('textbox', { name: '提供商名称', exact: true })
      .fill('Fixture Connection Updated');
    await page
      .getByRole('textbox', { name: '模型名称', exact: true })
      .fill(
        beforeSave.connection.modelNames
          .map((name, index) => (index === 0 ? 'fixture-model-a-updated' : name))
          .join('\n'),
      );
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await page.getByRole('button', { name: '保存提供商配置', exact: true }).click();
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pending === 1,
    );
    assert.equal(
      await page.getByRole('button', { name: '保存提供商配置', exact: true }).isDisabled(),
      true,
    );
    await stage('settings-provider-held');
    const held = await page.evaluate(() => window.liveAggregationFixture.settings('state'));
    assert.equal(held.providerSettingsSubmissions.at(-1)?.phase, 'submitting');
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page
      .getByRole('button', { name: '编辑 Fixture Connection Updated', exact: true })
      .waitFor();
    await manager('Fixture Connection Updated').click();
    await toggle('model-a').waitFor();
    await page.waitForFunction(() =>
      document
        .querySelector('[role="switch"][aria-label="启用模型 model-a"]')
        ?.closest('label')
        ?.textContent?.includes('fixture-model-a-updated'),
    );
    await page.waitForFunction(
      () =>
        !document.querySelector<HTMLInputElement>('[role="switch"][aria-label="启用模型 model-b"]')
          ?.disabled,
    );
    await stage('settings-provider-applied');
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
    const state = () => page.evaluate(() => window.liveAggregationFixture.settings('state'));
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
        inPopup: !!document.activeElement?.closest('.connection-models-popover'),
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
    let enableViewport = primary.locator('.connection-models-viewport');
    await enableViewport.focus();
    await page.keyboard.press('End');
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await page.evaluate(() => window.liveAggregationFixture.settings('hold-model-reads'));
    const updatedSearch = primary.getByRole('searchbox');
    await updatedSearch.fill('fixture-model-b');
    assert.equal(await primary.getByRole('switch').count(), 1);
    const filteredRow = await toggle('model-b').elementHandle();
    await page.keyboard.press('Tab');
    assert.equal((await focusState()).label, 'Fixture Connection Updated 的模型列表');
    await page.keyboard.press('Tab');
    assert.equal((await focusState()).label, '启用模型 model-b');
    await page.keyboard.press('Space');
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pending === 1,
    );
    await stage('settings-search-switch-pending');
    assert.equal(await updatedSearch.inputValue(), 'fixture-model-b');
    assert.equal(await primary.getByRole('switch').count(), 1);
    assert.equal(await toggle('model-b').isChecked(), true);
    assert.equal(await toggle('model-b').isDisabled(), false);
    assert.equal(
      await toggle('model-b').evaluate((node, previous) => node === previous, filteredRow),
      true,
    );
    assert.equal((await focusState()).label, '启用模型 model-b');
    await updatedSearch.fill('');
    await intent('model-b', false);
    await intent('model-b', true);
    await intent('model-b', false);
    await intent(cId, true);
    await stage('settings-queue-head-held');
    const enabledPending = await state();
    assert.equal(modelPosts(enabledPending).length, 1);
    assert.equal(enabledPending.maxConcurrentWrites, 1);
    // Provider fields remain inspectable; a model drain retains the write lease.
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-queue-provider-inspect';
    });
    await page
      .getByRole('button', { name: '编辑 Fixture Connection Updated', exact: true })
      .click();
    await primary.waitFor({ state: 'hidden' });
    assert.equal(
      await page.getByRole('button', { name: '保存提供商配置', exact: true }).isDisabled(),
      true,
    );
    await stage('settings-queue-provider-blocked');
    await page
      .locator('.provider-editor-footer')
      .getByRole('button', { name: '取消', exact: true })
      .click();
    const beforeBusyClose = await state();
    await back.click();
    await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
    assert.equal(await input.textContent(), draft);
    await stage('settings-queue-detached');
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pendingModelReads === 1,
    );
    const detachedRead = await state();
    assert.equal(modelPosts(detachedRead).length, 1);
    await openSettings();
    await manager('Fixture Connection Updated').click();
    await toggle('model-b').waitFor();
    const afterBusyReopen = await state();
    assert.equal(
      ordinaryReads(afterBusyReopen),
      ordinaryReads(beforeBusyClose),
      'active controller reopen performed an ordinary model GET',
    );
    assert.equal(
      afterBusyReopen.audit.filter((entry) => entry.method === 'getProviderSettings').length,
      beforeBusyClose.audit.filter((entry) => entry.method === 'getProviderSettings').length + 1,
    );
    assert.equal(await toggle('model-b').isChecked(), false);
    assert.equal(await toggle(cId).isChecked(), true);
    enableViewport = primary.locator('.connection-models-viewport');
    await enableViewport.focus();
    await page.keyboard.press('End');
    await toggle('model-b').focus();
    let enableViewportNode = await enableViewport.elementHandle();
    const enableScrollBefore = await enableViewport.evaluate((node) => node.scrollTop);
    const settingsScrollBefore = await page
      .locator('.settings-content')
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
    await page.waitForFunction(
      async () =>
        (await window.liveAggregationFixture.settings('state')).pendingProviderReads === 1,
    );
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
    // General owns an independent readonly Main reader. Its read/close must not
    // invalidate the background queue's exact continuation observation.
    // A transient Provider flush error must not reject the model tail.
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-provider-flush-failing';
    });
    await page.evaluate(() => window.liveAggregationFixture.settings('hold'));
    await page.evaluate(() => window.liveAggregationFixture.settings('failed-provider-read-next'));
    await page.evaluate(() => window.liveAggregationFixture.settings('release-provider-reads'));
    await page.waitForFunction(
      () => !!document.querySelector('.provider-model-settings [role="alert"]'),
    );
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pending === 1,
    );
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
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pendingProviderReads > 0,
    );
    await page.evaluate(() => window.liveAggregationFixture.settings('release-provider-reads'));
    await page.waitForFunction(
      () => !document.querySelector('.provider-model-settings [role="alert"]'),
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
    const beforeGeneral = await state();
    await page.evaluate(() => {
      window.liveAggregationPhase = 'settings-provider-general-opening';
    });
    await page.getByRole('button', { name: '常规', exact: true }).click();
    const general = page.getByRole('region', { name: '常规设置', exact: true });
    await general.getByRole('combobox', { name: '默认编辑器' }).waitFor();
    assert.equal(await general.getByText('当前默认模型', { exact: true }).count(), 0);
    await stage('settings-queue-general-read');
    assert.equal(await general.getAttribute('aria-busy'), null);
    assert.equal(await general.getByRole('alert').count(), 0);
    await page.evaluate(() => window.liveAggregationFixture.settings('release-provider-reads'));
    await page.getByRole('button', { name: '提供商与模型', exact: true }).click();
    await manager('Fixture Connection Updated').click();
    await toggle('model-b').waitFor();
    const afterGeneral = await state();
    assert.equal(
      ordinaryReads(afterGeneral),
      ordinaryReads(beforeGeneral),
      'General navigation invalidated the retained model controller',
    );
    assert.equal(await toggle('model-b').isChecked(), true);
    assert.equal(await toggle(cId).isChecked(), false);
    assert.equal(await toggle('model-b').isDisabled(), false);
    assert.equal(await toggle(cId).isDisabled(), false);
    // Switching categories legitimately remounts this popup; identity and focus
    // remain strict within each mounted reading interval.
    enableViewport = primary.locator('.connection-models-viewport');
    await enableViewport.focus();
    await page.keyboard.press('End');
    await toggle('model-b').focus();
    enableViewportNode = await enableViewport.elementHandle();
    assert.equal(await enableViewport.evaluate((node) => node.scrollTop), enableScrollBefore);
    await stage('settings-queue-general-returned');
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page.waitForFunction(async () => {
      const snapshot = await window.liveAggregationFixture.settings('state');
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
                  'settings-queue-general-returned',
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
      await page.locator('.settings-content').evaluate((node) => node.scrollTop),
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
      beforeBusyClose,
      detachedRead,
      afterBusyReopen,
      beforeFlushIntents,
      providerFlushFailed,
      providerFlushRecovered,
      beforeGeneral,
      afterGeneral,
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
    assert.equal(await input.textContent(), draft);
    await stage('settings-default-setup-closed');
    await openSettings();
    await manager('Fixture Connection Updated').click();
    await toggle('model-a').waitFor();
    await page.waitForFunction(
      () =>
        !document.querySelector<HTMLInputElement>('[role="switch"][aria-label="启用模型 model-a"]')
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
      await page.waitForFunction(
        async () => (await window.liveAggregationFixture.settings('state')).pending === 1,
      );
      await stage(enabled ? 'settings-default-reenable-held' : 'settings-default-disable-held');
      assert.equal(await toggle('model-b').isDisabled(), false);
      await page.evaluate(() => window.liveAggregationFixture.settings('release'));
      await page.waitForFunction(async (enabled) => {
        const snapshot = await window.liveAggregationFixture.settings('state');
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
      }, enabled);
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
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pending === 1,
    );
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
    assert.equal(await input.textContent(), draft);
    await openSettings();
    await unresolved.getByRole('button', { name: '查看结果', exact: true }).waitFor();
    assert.equal(await page.locator('.desktop-settings-dialog [role="switch"]').count(), 0);
    await stage('settings-unknown-reopened');
    const reopened = await page.evaluate(() => window.liveAggregationFixture.settings('state'));
    assert.equal(
      reopened.audit.filter((entry) => entry.method === 'updateModelSettings').length,
      unknown.audit.filter((entry) => entry.method === 'updateModelSettings').length,
    );
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pendingLookups > 0,
    );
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
        !document.querySelector<HTMLInputElement>('[role="switch"][aria-label="启用模型 model-a"]')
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
          !document.querySelector<HTMLInputElement>(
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
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pending === 1,
    );
    await intent('model-a', true);
    await page.evaluate(() => window.liveAggregationFixture.settings('hold-model-reads'));
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLInputElement>(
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
    await page.waitForFunction(
      async () => (await window.liveAggregationFixture.settings('state')).pending === 1,
    );
    await intent('model-a', true);
    await page.evaluate(() => window.liveAggregationFixture.settings('release'));
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLInputElement>(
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
    await page.waitForFunction(async () => {
      const snapshot = await window.liveAggregationFixture.settings('state');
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
    unifiedVerification = {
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
      primaryPopup,
      shortPopup,
      shortList,
      secondPopup,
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
  for (const category of ['常规', '提供商与模型', 'MCP', 'Skills', '提供商与模型']) {
    const button = settingsNavigation.getByRole('button', { name: category, exact: true });
    if (category === 'Skills') {
      await button.focus();
      await page.keyboard.press('Space');
    } else await button.click();
    await page
      .locator('.settings-content')
      .getByRole('heading', { name: category, exact: true })
      .waitFor();
    const pressed = await settingsNavigation
      .locator('button[aria-pressed="true"]')
      .allTextContents();
    assert.deepEqual(pressed, [category]);
    await stage(`settings-category-${category}`);
    categoryChecks.push({ category, pressed, keyboard: category === 'Skills' });
  }
  await back.click();
  await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
  await stage('settings-returned');
  assert.equal(await input.textContent(), draft);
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
  assert.equal(
    await page
      .getByRole('button', { name: '提供商与模型', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  await page.getByRole('button', { name: '常规', exact: true }).click();
  await back.focus();
  await page.keyboard.press('Enter');
  await page.locator('.desktop-settings-dialog').waitFor({ state: 'hidden' });
  await stage('settings-keyboard-returned');
  assert.equal(await input.textContent(), draft);
  assert.deepEqual(await conversationReads(), reads);
  if (settingsModels) {
    const beforePreparing = await page.evaluate(
      () => window.liveAggregationFixture.requests.length,
    );
    await newConversation.click();
    const newInput = page.getByRole('textbox', { name: '新对话草稿', exact: true });
    await newInput.waitFor();
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLButtonElement>(
        '[data-model-picker] [data-model-trigger]',
      );
      return node?.textContent?.includes('Model B') && !node.disabled;
    });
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
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLButtonElement>(
        '[data-model-picker] [data-model-trigger]',
      );
      return node?.textContent === '选择模型' && !node.disabled;
    });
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
        ['settings.providers.save', 'settings.models.enabled', 'settings.models.default'].includes(
          request.method,
        ),
      ).length,
      0,
    );
    assert.deepEqual(
      await conversationReads(),
      reads,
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
      ['settings-queue-general-returned', 'settings-queue-drained', 'settings-model-enabled'],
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
        if (
          ['settings-queue-own-read-held', 'settings-queue-general-returned'].includes(phases[0]!)
        ) {
          assert.equal(
            sample.settings?.focus.inPopup,
            true,
            `${sample.phase}: focus escaped popup`,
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
          'settings-queue-detached',
          'settings-queue-own-read-held',
          'settings-queue-flush-held',
          'settings-queue-general-opening',
          'settings-queue-general-read',
          'settings-queue-general-returned',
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
