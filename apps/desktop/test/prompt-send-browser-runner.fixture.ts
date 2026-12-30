import assert from 'node:assert/strict';
import path from 'node:path';
import { verifyHistoryIsolation, verifyReplyMetadata } from './history-isolation-browser.fixture';
import {
  artifact,
  browser,
  historyIsolation,
  server,
  verifyPrimaryButtonPress,
} from './prompt-browser-session.fixture';
import { promptText } from './prompt-editor-text.fixture';
import { verifyCompression, verifyReferences } from './prompt-references.fixture';
import type {} from './prompt-send-browser.fixture';
import { verifyPlanShortcut, verifyPromptScenarios } from './prompt-send-feedback.fixture';

async function verifyInstallerText() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const input = page.locator('textarea.prompt-editor');
  const text = '/skill installer';
  const installer = page.getByRole('option', { name: /\/skill installer/ });
  try {
    await page.goto(server.url.toString());
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await input.fill('/');
    await page.getByRole('option', { name: /\/new/ }).waitFor();
    assert.equal(await installer.count(), 0);
    await input.fill(text);
    assert.equal(await input.inputValue(), text);
    assert.equal(await page.locator('.kite-marketplace').count(), 0);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    await input.press('Enter');
    const pending = page.locator('.message.user.sending .user-message-body');
    await pending.waitFor();
    assert.equal(await pending.innerText(), text);
    assert.equal(await input.inputValue(), '');
    assert.equal(await page.locator('.kite-marketplace').count(), 0);
    await page.evaluate(() => window.promptSendFixture.accept());
    await page.evaluate(() => window.promptSendFixture.save());
    const saved = page.locator('.message.user[data-message-id^="saved-"] .user-message-body');
    await saved.waitFor();
    assert.equal(await saved.innerText(), text);
    assert.equal(await page.locator('.message.user').count(), 1);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 1);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function verifyMessageEdit(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: theme });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => localStorage.setItem('kite.desktop.theme', value), theme);
  const screenshot = (phase: string) =>
    page.screenshot({ path: path.join(artifact, `${theme}-${width}-message-edit-${phase}.png`) });
  try {
    await page.goto(new URL('?message-edit', server.url).toString());
    const original = page.locator('[data-message-id="original-input"]');
    const originalReply = page.locator('[data-message-id="original-reply"]');
    await original.waitFor();
    const hideSummary = page.getByRole('button', { name: /^(隐藏|关闭)会话摘要$/ }).first();
    if (await hideSummary.isVisible()) await hideSummary.press('Enter');
    await original.hover();
    const edit = original.getByRole('button', { name: '编辑并重发' });
    const toast = page.locator('.native-toast-card');
    await page.waitForFunction(() => {
      const metadata = document.querySelector('[data-message-id="original-input"] .message-meta');
      return metadata && Number(getComputedStyle(metadata).opacity) > 0.95;
    });
    await edit.waitFor();
    await screenshot('reading');
    const bubble = original.locator('.user-message-body');
    const background = await bubble.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await page.evaluate(() => window.promptSendFixture.setMessageEditWork('run'));
    await original.locator('[data-message-edit]').waitFor({ state: 'detached' });
    assert.equal(
      await original.getByRole('button', { name: '复制本轮用户消息' }).isVisible(),
      true,
    );
    assert.equal(await toast.count(), 0);
    assert.equal(await original.getByRole('textbox', { name: '编辑用户消息' }).count(), 0);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    await screenshot('running');
    await page.evaluate(() => window.promptSendFixture.setMessageEditWork('idle'));
    await edit.click();
    const editor = original.getByRole('textbox', { name: '编辑用户消息' });
    assert.equal(await editor.inputValue(), '原始问题');
    assert.equal(
      await bubble.evaluate((element) => getComputedStyle(element).backgroundColor),
      background,
    );
    assert.deepEqual(
      await editor.evaluate((element) => {
        const input = element as HTMLTextAreaElement;
        return [
          getComputedStyle(input.form!).backgroundColor,
          getComputedStyle(input).backgroundColor,
        ];
      }),
      ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'],
    );
    assert.equal(await originalReply.isVisible(), true);
    assert.equal(await editor.evaluate((element) => element === document.activeElement), true);
    assert.equal(await original.locator('.message-meta').isVisible(), false);
    assert.equal(await editor.getAttribute('data-slot'), 'textarea');
    await editor.hover();
    const send = original.getByRole('button', { name: '发送', exact: true });
    assert.deepEqual(
      await original
        .locator('.message-edit-actions button')
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height)),
      [28, 28],
    );
    const sendWidth = (await send.boundingBox())?.width;
    assert.equal(await send.getAttribute('data-slot'), 'button');
    assert.equal(await send.getAttribute('data-variant'), 'default');
    const sendColors = await send.evaluate((button) => {
      const style = getComputedStyle(button);
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.fillStyle = style.getPropertyValue('--primary').trim();
      const primary = canvas.fillStyle;
      canvas.fillStyle = style.backgroundColor;
      return { actual: canvas.fillStyle, primary };
    });
    assert.equal(sendColors.actual, sendColors.primary);
    await verifyPrimaryButtonPress(send);
    assert.equal(
      await original.evaluate(
        (element) =>
          Math.abs(
            element.getBoundingClientRect().width -
              element.closest('.reading-column')!.getBoundingClientRect().width,
          ) < 2,
      ),
      true,
    );
    await original.getByText('原消息附件.pdf').waitFor();
    assert.equal(await original.locator('form input[type="file"]').count(), 0);
    assert.equal(await original.locator('form').getByRole('button', { name: /^移除/ }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '编辑并重发' }).count(), 0);
    await screenshot('open');
    await editor.press('Space');
    assert.equal(await editor.inputValue(), '原始问题 ');
    await editor.press('Home');
    await editor.press('a');
    await editor.press('b');
    assert.equal(await editor.inputValue(), 'ab原始问题 ');
    await editor.press('Escape');
    await original.getByText('原始问题').waitFor();
    assert.equal(await originalReply.isVisible(), true);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    await edit.click();
    await editor.fill('已修改的问题');
    await original.getByText('原消息附件.pdf').waitFor();
    for (const [kind, reason] of [
      ['run', '当前会话正在执行'],
      ['child', '子 Agent 尚未结束'],
      ['job', '后台 Shell 尚未结束'],
      ['unknown', '当前会话有任务的结果待确认'],
    ] as const) {
      await page.evaluate((work) => window.promptSendFixture.setMessageEditWork(work), kind);
      const blocked = send.and(page.locator('[aria-disabled="true"]'));
      await blocked.waitFor({ state: 'attached' });
      const editorBefore = await editor.boundingBox();
      const sendBefore = await send.boundingBox();
      assert.equal(await toast.count(), 0);
      if (kind === 'run')
        await editor.evaluate((element) => (element as HTMLTextAreaElement).form!.requestSubmit());
      else if (theme === 'dark') await blocked.press('Enter');
      else await blocked.click({ force: true });
      await toast.getByText(reason, { exact: false }).waitFor();
      assert.equal(await original.getByRole('alert').count(), 0);
      assert.deepEqual(await editor.boundingBox(), editorBefore);
      assert.deepEqual(await send.boundingBox(), sendBefore);
      assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
      assert.equal(await editor.inputValue(), '已修改的问题');
      assert.equal(await originalReply.isVisible(), true);
      assert.equal(
        await original.getByRole('button', { name: '取消', exact: true }).isEnabled(),
        true,
      );
      if (kind === 'job') await screenshot('background-shell-blocked');
      await toast.getByRole('button', { name: '关闭提示' }).click();
      await page.evaluate(() => window.promptSendFixture.setMessageEditWork('idle'));
      await send.and(page.locator(':enabled:not([aria-disabled="true"])')).waitFor();
    }
    await send.dblclick();
    assert.equal(await send.isDisabled(), true);
    await page.waitForFunction(() => {
      const button = document.querySelector('.message-edit-actions button[type="submit"]:disabled');
      return (
        window.promptSendFixture.posts.length === 1 &&
        button &&
        Number(getComputedStyle(button).opacity) < 0.7
      );
    });
    assert.equal(await originalReply.isVisible(), true);
    assert.equal(await send.getAttribute('aria-busy'), 'true');
    assert.equal(await send.locator('[data-slot="spinner"]').isVisible(), true);
    assert.equal((await send.boundingBox())?.width, sendWidth);
    await screenshot('pending');
    const failure = theme === 'dark' ? 'unsettled' : 'failed';
    if (failure === 'unsettled')
      await page.evaluate(() => window.promptSendFixture.settleMessageEdit('unsettled'));
    else await page.evaluate(() => window.promptSendFixture.settleMessageEdit('failed'));
    await toast
      .getByText(failure === 'unsettled' ? '原会话还有任务或消息尚未处理完' : '原附件已不可用', {
        exact: false,
      })
      .waitFor();
    assert.equal(await original.getByRole('alert').count(), 0);
    await originalReply.waitFor();
    assert.equal(await editor.inputValue(), '已修改的问题');
    await screenshot('failed');
    const cancelWaiting = theme === 'light';
    if (!cancelWaiting) await page.clock.install();
    await send.click();
    await page.waitForFunction(() => window.promptSendFixture.posts.length === 2);
    await toast.waitFor({ state: 'detached' });
    if (cancelWaiting) {
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await original.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
    }
    await send.locator('[data-slot="spinner"]').waitFor();
    assert.equal(await editor.inputValue(), '已修改的问题');
    if (cancelWaiting) await original.getByRole('button', { name: '取消', exact: true }).dblclick();
    else await page.clock.fastForward(25_000);
    await toast.getByText('重发结果待确认。请点击「查询重发结果」。').waitFor();
    await editor.dispatchEvent('keydown', { key: 'Escape', repeat: true });
    const lookupButton = original.getByRole('button', { name: '查询重发结果' });
    await lookupButton.dispatchEvent('keydown', { key: 'Enter', repeat: true });
    assert.equal(await lookupButton.isEnabled(), true);
    assert.equal(
      await page.evaluate(() => window.promptSendFixture.posts.length),
      cancelWaiting ? 3 : 2,
    );
    assert.equal(await send.count(), 0);
    assert.equal(await original.locator('[data-slot="spinner"]').count(), 0);
    assert.equal(await editor.inputValue(), '已修改的问题');
    await originalReply.waitFor();
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await original.waitFor({ state: 'detached' });
    await page.evaluate(() => window.promptSendFixture.settleMessageEdit('unknown'));
    assert.equal(await toast.count(), 0);
    assert.equal(await original.count(), 0);
    assert.equal(
      await page.evaluate(() => window.promptSendFixture.messageEditSelectionPending()),
      false,
    );
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await originalReply.waitFor();
    await lookupButton.dblclick();
    const methods = [
      'messageEdit.send',
      'messageEdit.send',
      ...(cancelWaiting ? ['messageEdit.cancel'] : []),
      'messageEdit.lookup',
    ];
    await page.waitForFunction(
      (count) => window.promptSendFixture.posts.length === count,
      methods.length,
    );
    const posts = await page.evaluate(() => window.promptSendFixture.posts);
    assert.deepEqual(
      posts.map((post) => post.method),
      methods,
    );
    const lookup = posts.at(-1);
    assert.ok(
      posts[0]?.method === 'messageEdit.send' &&
        posts[1]?.method === 'messageEdit.send' &&
        lookup?.method === 'messageEdit.lookup',
    );
    assert.deepEqual(Object.keys(posts[0]).sort(), [
      'commandId',
      'content',
      'generation',
      'messageId',
      'method',
      'modelId',
      'reasoningEffort',
      'sessionId',
    ]);
    assert.equal(posts[0].modelId, 'model-a');
    assert.equal(posts[0].reasoningEffort, 'medium');
    assert.notEqual(posts[0].commandId, posts[1].commandId);
    assert.equal(posts[1].commandId, lookup.commandId);
    const editHandoff = await page.evaluateHandle(() => {
      let bubble: HTMLElement | undefined;
      let position: number[] | undefined;
      let sampledSavedInput = false;
      let frame = 0;
      const issues = new Set<string>();
      const sample = () => {
        const messages = document.querySelectorAll<HTMLElement>(
          'article[data-message-id="original-input"], article[data-message-id="edited-input"]',
        );
        const message = messages[0];
        if (
          message?.querySelector('.user-message-body')?.textContent === '已修改的问题' &&
          !message.closest('[inert]')
        ) {
          bubble ??= message;
          if (message !== bubble) issues.add('replacement remounted');
          if (messages.length !== 1) issues.add('replacement duplicated');
          if (message.dataset.messageId === 'edited-input') sampledSavedInput = true;
          if (!document.querySelector('[data-message-id="edited-reply"]')) {
            const { x, y, width, height } = message.getBoundingClientRect();
            position ??= [x, y, width, height];
            if (
              [x, y, width, height].some((value, index) => Math.abs(value - position![index]!) > 1)
            )
              issues.add('replacement moved before the new reply');
            if (document.querySelector('.agent-turn[data-turn-status="completed"]'))
              issues.add('old turn reappeared');
          }
        } else if (bubble) {
          issues.add('replacement disappeared');
        }
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
      return () => {
        cancelAnimationFrame(frame);
        return { issues: [...issues], sampledSavedInput };
      };
    });
    const edited = page.locator('[data-message-id="edited-input"]');
    if (theme === 'light') {
      await page.evaluate(() => window.promptSendFixture.publishMessageEditInput());
      await edited.waitFor();
      assert.equal(await originalReply.count(), 0);
    }
    await page.evaluate(() => window.promptSendFixture.settleMessageEdit('applied'));
    await page.waitForFunction(() => window.promptSendFixture.messageEditSelectionPending());
    if (theme === 'dark') {
      await originalReply.waitFor({ state: 'detached' });
      await original.getByText('已修改的问题').waitFor();
      await original.getByText('原消息附件.pdf').waitFor();
      await page.evaluate(async () => {
        window.promptSendFixture.publishMessageEditPrefix();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });
      assert.equal(await original.getByText('已修改的问题').count(), 1);
      assert.equal(await original.getByText('原消息附件.pdf').count(), 1);
      await page.evaluate(() => window.promptSendFixture.publishMessageEditInput());
    }
    await edited.waitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    assert.equal(await originalReply.count(), 0);
    assert.equal(await page.locator('[data-message-id="original-guidance"]').count(), 0);
    assert.equal(
      await page.locator('.agent-turn[data-turn-status="completed"]').count(),
      0,
      'the previous turn must not reappear when the saved input arrives ahead of Run metadata',
    );
    await page.evaluate(() => window.promptSendFixture.releaseMessageEditSelection());
    const reply = page.locator('[data-message-id="edited-reply"]');
    await edited.waitFor();
    assert.equal(await originalReply.count(), 0);
    await edited.getByText('原消息附件.pdf').waitFor();
    await reply.waitFor();
    assert.equal(await edited.count(), 1);
    assert.equal(await edited.innerText().then((value) => value.includes('已修改的问题')), true);
    assert.ok(
      await edited.evaluate(
        (element) =>
          !!(
            element.compareDocumentPosition(
              document.querySelector('[data-message-id="edited-reply"]')!,
            ) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
      ),
    );
    assert.deepEqual(await editHandoff.evaluate((finish) => finish()), {
      issues: [],
      sampledSavedInput: true,
    });
    await editHandoff.dispose();
    await screenshot('original-session-updated');
    const sourceReturn = await page.evaluateHandle(() => {
      let editorReappeared = false;
      const observer = new MutationObserver(() => {
        editorReappeared ||= !!document.querySelector(
          '[data-message-id="original-input"] .message-edit-form',
        );
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return {
        finish() {
          observer.disconnect();
          return editorReappeared;
        },
      };
    });
    const sessions = page.locator('button.session-row');
    assert.equal(await sessions.count(), 2);
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await edited.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await edited.waitFor();
    await reply.waitFor();
    assert.equal(await sourceReturn.evaluate((observation) => observation.finish()), false);
    await sourceReturn.dispose();
    assert.equal(await edited.getByText('原消息附件.pdf').count(), 1);
    assert.equal(await original.count(), 0);
    assert.equal(await originalReply.count(), 0);
    assert.equal(await page.locator('[data-message-id="original-guidance"]').count(), 0);
    await page.reload();
    if (!(await edited.isVisible()))
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await edited.waitFor();
    assert.equal(await originalReply.count(), 0);
    assert.equal(await sessions.count(), 2);

    const editAgain = edited.getByRole('button', { name: '编辑并重发', exact: true });
    const currentEditor = edited.getByRole('textbox', { name: '编辑用户消息' });
    const composer = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
    const sendNew = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
    const beforeNewSend = await page.evaluate(() => window.promptSendFixture.posts.length);
    await editAgain.click();
    await currentEditor.fill('尚未提交的行内编辑');
    await composer.fill('来自主输入框的新消息');
    await sendNew.and(page.locator(':enabled')).waitFor();
    if (theme === 'dark') await composer.press('Enter');
    else await sendNew.click();
    await page.waitForFunction(
      (count) => window.promptSendFixture.posts.length === count + 1,
      beforeNewSend,
    );
    const newMessage = await page.evaluate(() => window.promptSendFixture.posts.at(-1));
    assert.ok(newMessage?.method === 'submit' && newMessage.intent.kind === 'run.start');
    assert.equal(newMessage.intent.content, '来自主输入框的新消息');
    await currentEditor.waitFor({ state: 'detached' });
    await edited.getByText('已修改的问题').waitFor();
    await reply.waitFor();
    if (theme === 'dark')
      assert.equal(await composer.evaluate((element) => element === document.activeElement), true);

    await page.evaluate(() => window.promptSendFixture.reject());
    await page.locator('.composer-action:not([aria-busy])').waitFor();
    await currentEditor.waitFor({ state: 'detached' });
    await editAgain.click();
    assert.equal(await currentEditor.inputValue(), '已修改的问题');
    await edited.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForFunction(
      () => window.promptSendFixture.posts.at(-1)?.method === 'messageEdit.send',
    );
    await page.evaluate(() => window.promptSendFixture.settleMessageEdit('unknown'));
    const pendingNotice = toast.getByText('重发结果待确认。请点击「查询重发结果」。');
    await pendingNotice.waitFor();
    await currentEditor.press('Escape');
    await currentEditor.waitFor({ state: 'detached' });
    await pendingNotice.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  } catch (error) {
    await screenshot('exception').catch(() => {});
    console.error(
      JSON.stringify({
        errors,
        message: await page
          .locator('[data-message-id="original-input"]')
          .allTextContents()
          .catch(() => []),
      }),
    );
    throw error;
  } finally {
    await page.close();
  }
}

async function verifySummaryLayout() {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1600, height: 850 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(new URL('?message-fork', server.url).toString());
    const panel = page.locator('.client-main-panel');
    const summary = panel.locator('#session-environment-information');
    const reply = page.locator('[data-message-id="original-reply"]');
    const composer = page.locator('[role="textbox"].prompt-editor, textarea.prompt-editor');
    const summaryToggle = page.locator('button.environment-information-toggle');
    const waitForMode = (mode: 'docked' | 'overlay' | 'closed') =>
      page.waitForFunction(
        (expected) =>
          document.querySelector('.client-main-panel')?.getAttribute('data-environment-mode') ===
          expected,
        mode,
      );
    await waitForMode('docked');
    await reply.waitFor();
    await composer.fill('保留当前草稿');
    const summaryCard = await summary.elementHandle();
    const replyNode = await reply.elementHandle();
    const composerNode = await composer.elementHandle();
    const visibility = await panel.evaluateHandle((element) => {
      const modes = new Set<string | null>();
      const observer = new MutationObserver(() =>
        modes.add(element.getAttribute('data-environment-mode')),
      );
      observer.observe(element, { attributes: true, attributeFilter: ['data-environment-mode'] });
      return () => {
        observer.disconnect();
        return [...modes];
      };
    });
    for (const [width, mode] of [
      [1120, 'overlay'],
      [1600, 'docked'],
    ] as const) {
      await page.setViewportSize({ width, height: 850 });
      await waitForMode(mode);
      assert.equal(
        await summary.evaluate((node, original) => node === original, summaryCard),
        true,
      );
      assert.equal(await reply.evaluate((node, original) => node === original, replyNode), true);
      assert.equal(
        await composer.evaluate((node, original) => node === original, composerNode),
        true,
      );
      assert.equal(await promptText(composer), '保留当前草稿');
      assert.equal(await composer.evaluate((node) => node === document.activeElement), true);
      const box = (await summary.boundingBox())!;
      const inputBox = (await composer.boundingBox())!;
      if (mode === 'overlay') assert.ok(box.y + box.height < inputBox.y);
    }
    const browserToggle = page.getByRole('button', { name: '浏览面板', exact: true });
    await browserToggle.click();
    await waitForMode('overlay');
    assert.equal(await summary.evaluate((node, original) => node === original, summaryCard), true);
    assert.equal(await promptText(composer), '保留当前草稿');
    await browserToggle.click();
    await waitForMode('docked');
    assert.deepEqual(await visibility.evaluate((stop) => stop()), ['overlay', 'docked']);
    await visibility.dispose();

    await summaryToggle.click();
    await waitForMode('closed');
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await page.locator('[data-message-id="other-reply"]').waitFor();
    await waitForMode('closed');
    await page.reload();
    await waitForMode('closed');
    await page.setViewportSize({ width: 1120, height: 850 });
    await summaryToggle.click();
    await waitForMode('overlay');
    await page.reload();
    await waitForMode('overlay');
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await reply.waitFor();
    await waitForMode('overlay');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function verifyMessageFork(theme: 'dark' | 'light') {
  const page = await browser.newPage({
    colorScheme: theme,
    viewport: { width: theme === 'dark' ? 1600 : 800, height: 850 },
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => localStorage.setItem('kite.desktop.theme', value), theme);
  try {
    await page.goto(new URL('?message-fork', server.url).toString());
    const input = page.locator('[data-message-id="original-input"]');
    const reply = page.locator('[data-message-id="original-reply"]');
    const later = page.locator('[data-message-id="later-input"]');
    const divider = page.locator('[data-fork-divider]:visible');
    const openSource = divider.getByRole('button', { name: '从聊天中继续', exact: true });
    const target = reply;
    const submit = target.getByRole('button', { name: '从此处创建分支' });
    const model = page.getByRole('button', { name: '模型：Model A，思考程度：高', exact: true });
    const permission = page.getByRole('button', { name: /自动审核/ });
    const copyThenFork =
      'footer.message-meta > button[aria-label="复制本轮Agent回复"] + button[data-message-fork]';
    const summary = page.locator('#session-environment-information');
    const environment = summary.getByRole('heading', { name: '环境', exact: true });
    const mode = theme === 'dark' ? 'docked' : 'overlay';
    const summaryPanel = page.locator('.client-main-panel');
    const visibleSummary = page.locator(`[data-environment-mode="${mode}"]`).locator(summary);
    await later.waitFor();
    await model.waitFor();
    if (theme === 'light') await page.getByRole('button', { name: '隐藏会话摘要' }).click();
    assert.equal(await divider.count(), 0);
    const folder = summary.getByRole('button', { name: 'Workspace，在文件管理器中打开' });
    const originalProcess = page.getByRole('button', { name: /^用时/ });
    await originalProcess.waitFor();
    assert.equal(await originalProcess.getAttribute('aria-expanded'), 'false');
    await input.getByText('分支附件.pdf', { exact: true }).waitFor();
    await input.hover();
    assert.equal(await input.getByRole('button', { name: '从此处创建分支' }).count(), 0);
    await input.getByRole('button', { name: '编辑并重发' }).waitFor();
    await input.getByRole('button', { name: '编辑并重发' }).click();
    const editDraft = page.getByRole('textbox', { name: '编辑用户消息' });
    await editDraft.fill('会话 A 的编辑草稿');
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    const otherInput = page.locator('[data-message-id="other-input"]');
    await otherInput.hover();
    const otherEdit = otherInput.getByRole('button', { name: '编辑并重发' });
    const otherFork = page
      .locator('[data-message-id="other-reply"]')
      .getByRole('button', { name: '从此处创建分支' });
    await otherFork.waitFor();
    assert.equal(await otherEdit.isEnabled(), true);
    assert.equal(await otherFork.isEnabled(), true);
    await otherEdit.click();
    await editDraft.fill('会话 B 的编辑草稿');
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await editDraft.waitFor();
    assert.equal(await editDraft.inputValue(), '会话 A 的编辑草稿');
    await input.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await later.getByRole('button', { name: '从此处创建分支' }).count(), 0);
    assert.equal(
      await page
        .locator('[data-message-id="original-intermediate"]')
        .getByRole('button', { name: '从此处创建分支' })
        .count(),
      0,
    );
    assert.equal(await page.getByRole('button', { name: '从此处创建分支' }).count(), 1);
    await reply.locator(copyThenFork).waitFor({ state: 'attached' });
    if (theme === 'light') await page.getByRole('button', { name: '显示会话摘要' }).click();
    await visibleSummary.waitFor();
    await environment.waitFor();
    await summary.locator('[title="5678 / 8000 tokens"]').waitFor();
    const originalDirectory = await folder.textContent();
    assert.match(originalDirectory ?? '', /workspace/);
    await submit.focus();
    assert.equal(await submit.getAttribute('data-slot'), 'button');
    assert.equal(await submit.evaluate((button) => document.activeElement === button), true);
    if (theme === 'dark') await submit.press('Enter');
    else await submit.click();
    await submit.locator('[data-slot="spinner"]').waitFor();
    assert.equal(await submit.getAttribute('aria-busy'), 'true');
    assert.equal(await submit.isDisabled(), true);
    assert.equal(await reply.count(), 1);
    assert.equal(await later.count(), 1);
    const sourceRow = page.getByRole('button', { name: 'Session A', exact: true });
    const otherRow = page.getByRole('button', { name: 'Session B', exact: true });
    await sourceRow.and(page.locator(':not([aria-keyshortcuts])')).waitFor({ state: 'attached' });
    await sourceRow.press('Shift+F10');
    assert.equal(
      await page.getByRole('menu', { name: 'Session A 更多操作', exact: true }).count(),
      0,
    );
    await otherRow.press('Shift+F10');
    const otherMenu = page.getByRole('menu', { name: 'Session B 更多操作', exact: true });
    await otherMenu.waitFor();
    await page.keyboard.press('Escape');
    await otherMenu.waitFor({ state: 'hidden' });
    assert.equal(await visibleSummary.isVisible(), true);
    assert.equal(await environment.isVisible(), true);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-pending.png`) });
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await target.waitFor({ state: 'detached' });
      await page.evaluate(() => window.promptSendFixture.settleMessageFork('unknown'));
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
    } else {
      await page.evaluate(() => window.promptSendFixture.settleMessageFork('unknown'));
    }
    const query = target.getByRole('button', { name: '查询分支创建结果' });
    await query.click();
    await query.locator('[data-slot="spinner"]').waitFor();
    assert.equal(await visibleSummary.isVisible(), true);
    const bounds = await summary.boundingBox();
    assert.ok(bounds);
    const monitor = await summaryPanel.evaluateHandle((panel) => {
      let disappeared = false;
      const observer = new MutationObserver(() => {
        const mode = panel.getAttribute('data-environment-mode');
        if (!mode || mode === 'closed' || !panel.querySelector('#session-environment-information'))
          disappeared = true;
      });
      observer.observe(panel, { attributes: true, childList: true });
      return () => {
        observer.disconnect();
        return disappeared;
      };
    });
    await page.evaluate(() => window.promptSendFixture.settleMessageFork('applied'));
    await page.waitForFunction(() => window.promptSendFixture.messageForkSelectionPending());
    await environment.waitFor({ state: 'detached' });
    assert.equal(await visibleSummary.isVisible(), true);
    assert.equal(await summary.getAttribute('aria-busy'), 'true');
    assert.equal(await page.getByRole('button', { name: 'First Session', exact: true }).count(), 0);
    const loadingBounds = await summary.boundingBox();
    assert.equal(loadingBounds?.x, bounds.x);
    assert.equal(loadingBounds?.width, bounds.width);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-handoff.png`) });
    await page.evaluate(() => window.promptSendFixture.releaseMessageForkSelection());
    const branchInput = page.locator('[data-message-id="fork-original-input"]');
    const branchReply = page.locator('[data-message-id="fork-original-reply"]');
    const copyLabel = { name: '复制本轮Agent回复', exact: true };
    const branchCopy = branchReply.getByRole('button', copyLabel);
    const process = page.getByRole('button', { name: /^处理过程，/ });
    await branchInput.waitFor();
    assert.equal(await page.locator('[data-message-id="fork-later-input"]').count(), 0);
    await branchReply.waitFor();
    await model.waitFor();
    await permission.waitFor();
    await environment.waitFor();
    await summary.locator('[title="1242 / 8000 tokens"]').waitFor();
    await openSource.waitFor();
    assert.equal(await divider.count(), 1);
    const replyBounds = (await branchReply.boundingBox())!;
    assert.ok((await divider.boundingBox())!.y >= replyBounds.y + replyBounds.height);
    assert.equal(await visibleSummary.isVisible(), true);
    assert.equal(await monitor.evaluate((stop) => stop()), false);
    await monitor.dispose();
    const posts = await page.evaluate(() => window.promptSendFixture.posts);
    assert.deepEqual(
      posts.map((request) => request.method),
      ['session.message.fork', 'lookupSessionMutation'],
    );
    assert.ok(posts[0]?.method === 'session.message.fork');
    assert.equal(posts[0].messageId, 'original-reply');
    assert.deepEqual(posts[0].modelSelection, { modelId: 'model-a', reasoningEffort: 'high' });
    await process.waitFor();
    assert.equal(await process.count(), 1);
    assert.equal(await process.getAttribute('aria-expanded'), 'false');
    await branchCopy.waitFor();
    await branchReply.locator(copyThenFork).waitFor({ state: 'attached' });
    assert.equal(
      await page
        .locator('[data-message-id="fork-original-intermediate"]')
        .getByRole('button', copyLabel)
        .count(),
      0,
    );
    assert.equal(await folder.textContent(), originalDirectory);
    await branchInput.getByText('分支附件.pdf', { exact: true }).waitFor();
    await branchInput.getByRole('button', { name: '预览图片：分支图片.png' }).waitFor();
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-applied.png`) });
    await folder.click();
    await process.click();
    assert.equal(await process.getAttribute('aria-expanded'), 'true');
    const processContent = page.locator('.agent-turn-content');
    await processContent.waitFor();
    await processContent.evaluate(async (element) => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await Promise.allSettled(
        element
          .getAnimations({ subtree: true })
          .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
          .map((animation) => animation.finished),
      );
    });
    assert.match((await processContent.textContent()) ?? '', /读取/);
    assert.ok(((await processContent.boundingBox())?.height ?? 0) >= 24);
    assert.equal(await branchReply.isVisible(), true);
    assert.equal(await branchInput.getByText('分支附件.pdf', { exact: true }).isVisible(), true);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-expanded.png`) });
    await process.click();
    assert.equal(await process.getAttribute('aria-expanded'), 'false');
    await processContent.waitFor({ state: 'hidden' });
    await branchCopy.click();
    assert.deepEqual(await page.evaluate(() => window.promptSendFixture.copiedForkReplies), [
      '原始回复\n\n[核验文件](src/report.md)',
    ]);
    await branchReply.getByText('核验文件', { exact: true }).click();
    const fileRequests = await page.evaluate(() => window.promptSendFixture.forkFileRequests);
    assert.ok(
      fileRequests.some(
        (request) =>
          request.method === 'workspace.openFolder' &&
          request.executionRootRevision === 'shared-checkout',
      ),
    );
    assert.ok(
      fileRequests.some(
        (request) =>
          request.method === 'messageFile.open' &&
          request.messageId === 'fork-original-reply' &&
          request.path === 'src/report.md',
      ),
    );
    assert.ok(
      fileRequests.some(
        (request) =>
          request.method === 'input.image.open' && request.messageId === 'fork-original-input',
      ),
    );
    const hideSummary = page.getByRole('button', { name: '隐藏会话摘要', exact: true });
    if (theme === 'light' && (await hideSummary.isVisible())) await hideSummary.click();
    await divider.locator('button:enabled').waitFor();
    assert.equal(
      await openSource.evaluate((button) => getComputedStyle(button).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
    assert.equal(
      await openSource.evaluate((button) => getComputedStyle(button).color),
      await branchReply
        .getByText('核验文件', { exact: true })
        .evaluate((link) => getComputedStyle(link).color),
    );
    await page.screenshot({ path: path.join(artifact, `${theme}-fork-divider.png`) });
    await openSource.press('Enter');
    await later.waitFor();
    assert.equal(await reply.count(), 1);
    assert.equal(await divider.count(), 0);
    await page.reload();
    await page.getByRole('button', { name: 'First Session', exact: true }).click();
    await branchReply.waitFor();
    await branchCopy.waitFor();
    await model.waitFor();
    await permission.waitFor();
    await openSource.waitFor();
    assert.equal(await divider.count(), 1);
    await process.waitFor();
    assert.equal(await process.getAttribute('aria-expanded'), 'false');
    await branchInput.getByText('分支附件.pdf', { exact: true }).waitFor();
    await branchInput.getByRole('button', { name: '预览图片：分支图片.png' }).waitFor();
    await folder.waitFor();
    await summary.locator('[title="1242 / 8000 tokens"]').waitFor();
    assert.equal(await folder.textContent(), originalDirectory);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-reopened.png`) });
    // Reselecting the same route leaves the inherited effort active even though the choice has no explicit effort.
    await model.click();
    await page.locator('[aria-label="选择模型 model-a"]').click();
    await page.locator('[aria-label="模型与思考程度"]').press('Escape');
    await model.waitFor();
    const nestedFork = branchReply.getByRole('button', { name: '从此处创建分支' });
    await nestedFork.press('Enter');
    await nestedFork.locator('[data-slot="spinner"]').waitFor();
    const nestedRequest = await page.evaluate(() => window.promptSendFixture.posts.at(-1));
    assert.ok(nestedRequest?.method === 'session.message.fork');
    assert.deepEqual(nestedRequest.modelSelection, { modelId: 'model-a', reasoningEffort: 'high' });
    await page.evaluate(() => window.promptSendFixture.settleMessageFork('applied'));
    await page
      .locator('[data-message-id="fork-fork-original-reply"]')
      .getByRole('button', copyLabel)
      .waitFor();
    await model.waitFor();
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-nested-effort.png`) });
    assert.equal(await page.locator('[data-message-id="fork-fork-later-input"]').count(), 0);
    await process.waitFor();
    await openSource.waitFor();
    const branchPrompt = '二级分支自己的新输入';
    const dividerNode = await divider.elementHandle();
    const assertDividerBeforeInput = async () => {
      assert.equal(await divider.count(), 1);
      assert.equal(
        await dividerNode!.evaluate((node, prompt) => {
          const input = [...node.parentElement!.querySelectorAll('article.message.user')].find(
            (message) => message.textContent?.includes(prompt),
          );
          return (
            !!input && !!(node.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING)
          );
        }, branchPrompt),
        true,
      );
    };

    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).fill(branchPrompt);
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
    await page.waitForFunction(() => window.promptSendFixture.phase() === 'sending');
    await page.locator('article.message.user').filter({ hasText: branchPrompt }).waitFor();
    await assertDividerBeforeInput();
    await page.evaluate(() => window.promptSendFixture.accept());
    await assertDividerBeforeInput();
    await page.evaluate(() => window.promptSendFixture.save());
    await assertDividerBeforeInput();
    await page.evaluate(() => window.promptSendFixture.reply());
    const ownReply = page.locator('article.message.assistant').filter({ hasText: branchPrompt });
    const ownFork = ownReply.getByRole('button', { name: '从此处创建分支', exact: true });
    const ownReplyId = await ownReply.getAttribute('data-message-id');
    assert.ok(ownReplyId);
    await assertDividerBeforeInput();
    await dividerNode?.dispose();
    await ownFork.press('Enter');
    await ownFork.locator('[data-slot="spinner"]').waitFor();
    await page.evaluate(() => window.promptSendFixture.settleMessageFork('applied'));
    const inheritedOwnReply = page.locator(`[data-message-id="fork-${ownReplyId}"]`);
    await inheritedOwnReply.getByRole('button', copyLabel).waitFor();
    await page.getByRole('button', { name: '预览图片：分支图片.png' }).waitFor();
    assert.equal(await ownReply.count(), 1);
    const lastFork = await page.evaluate(() => window.promptSendFixture.posts.at(-1));
    assert.ok(lastFork?.method === 'session.message.fork');
    assert.equal(lastFork.sessionId, 'message-fork-nested');
    assert.equal(lastFork.messageId, ownReplyId);
    await openSource.click();
    await ownReply.waitFor();
    await inheritedOwnReply.waitFor({ state: 'hidden' });
    await openSource.click();
    await page.waitForFunction(
      () => window.promptSendFixture.forkSelections().at(-1) === 'message-fork',
    );
    await branchReply.waitFor();
    await ownReply.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.promptSendFixture.deleteForkSource('a'));
    const unavailable = divider.getByRole('button', { name: '来源会话不可用', exact: true });
    await unavailable.waitFor();
    assert.equal(await unavailable.isDisabled(), true);
    assert.equal(await branchReply.isVisible(), true);
    assert.equal(await divider.count(), 1);
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-failure.png`) });
    throw error;
  } finally {
    await page.close();
  }
}

declare global {
  interface Window {
    queuedGuidanceFrames: { ordinary: boolean; queued: number; displayed: number }[];
  }
}

async function verifyQueuedGuidance(mode: 'active' | 'finishing') {
  const page = await browser.newPage({ viewport: { width: 1040, height: 700 } });
  const body = '引导发送逐帧验证 雪🙂';
  const nextDraft = '继续编写的草稿';
  try {
    await page.goto(new URL(`?guidance=${mode}`, server.url).href);
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    const input = page.locator('textarea.prompt-editor');
    const queued = page.locator('[data-queued-prompt]').filter({ hasText: body });
    const displayed = page.locator('.message.user').filter({ hasText: body });
    const guide = queued.getByRole('button', { name: '引导发送排队消息' });
    await page.getByText('原始回复', { exact: true }).waitFor();
    await input.fill(body);
    await page.locator('.composer-action:not([disabled])').waitFor();
    await page.evaluate((body) => {
      window.queuedGuidanceFrames = [];
      const frame = () => {
        const count = (selector: string) =>
          [...document.querySelectorAll<HTMLElement>(selector)].filter(
            (node) => node.getClientRects().length && node.textContent?.includes(body),
          ).length;
        window.queuedGuidanceFrames.push({
          ordinary: !window.promptSendFixture.posts.some(
            ({ method }) => method === 'input.queue.steer',
          ),
          queued: count('[data-queued-prompt]'),
          displayed: count('.message.user'),
        });
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, body);
    await input.press('Enter');
    await page.waitForFunction(() =>
      window.promptSendFixture.posts.some(({ method }) => method === 'submit'),
    );
    await page.waitForFunction(() => window.queuedGuidanceFrames.length > 4);
    assert.equal(await displayed.count(), 0);
    await page.evaluate(() => window.promptSendFixture.publishQueuedGuidance());
    await queued.waitFor();
    await input.fill(nextDraft);
    await guide.click();
    await displayed.waitFor();
    await page.waitForFunction(() =>
      window.queuedGuidanceFrames.some((frame) => !frame.ordinary && frame.displayed === 1),
    );
    assert.equal(await queued.count(), 0);
    await page.screenshot({ path: path.join(artifact, `guidance-${mode}-pending.png`) });
    await page.evaluate(() => {
      window.promptSendFixture.accept();
      window.promptSendFixture.settleGuidance();
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(await displayed.count(), 1);
    const preview = await displayed.elementHandle();
    await page.evaluate(() => window.promptSendFixture.saveGuidance());
    await page
      .locator(
        mode === 'active' ? '[data-message-id="saved-guide"]' : '[data-message-id="saved-1"]',
      )
      .waitFor();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    if (mode === 'active')
      assert.equal(await displayed.evaluate((node, previous) => node === previous, preview), true);
    assert.equal(await promptText(input), nextDraft);
    const frames = await page.evaluate(() => window.queuedGuidanceFrames);
    assert.ok(frames.some(({ ordinary, queued }) => ordinary && queued === 1));
    assert.ok(frames.filter(({ ordinary }) => ordinary).every(({ displayed }) => displayed === 0));
    const firstGuidance = frames.findIndex(
      ({ ordinary, displayed }) => !ordinary && displayed === 1,
    );
    assert.ok(firstGuidance >= 0);
    assert.ok(
      frames.slice(firstGuidance).every(({ queued, displayed }) => queued === 0 && displayed === 1),
      JSON.stringify(frames.slice(firstGuidance)),
    );
    assert.deepEqual(
      await page.evaluate(() => window.promptSendFixture.posts.map(({ method }) => method)),
      ['submit', 'input.queue.steer'],
    );
    await page.screenshot({ path: path.join(artifact, `guidance-${mode}-saved.png`) });
  } finally {
    await page.close();
  }
}

try {
  if (process.argv.includes('--token-install-ui')) {
    const { verifyTokenInstallationForm } = await import('./plugin-connections-browser.fixture');
    await verifyTokenInstallationForm();
    console.log(JSON.stringify({ tokenInstallCases: 1, artifact }));
  } else if (process.argv.includes('--google-connect-ui')) {
    const { verifyPluginConnections } = await import('./plugin-connections-browser.fixture');
    await verifyPluginConnections('dark', 1280, 'google-connect');
    console.log(JSON.stringify({ googleConnectCases: 1, artifact }));
  } else if (process.argv.includes('--catalogue-icons')) {
    const { verifyPluginConnections } = await import('./plugin-connections-browser.fixture');
    await verifyPluginConnections('light', 1280, 'catalogue-icons');
    await verifyPluginConnections('dark', 1280, 'catalogue-icons');
    console.log(JSON.stringify({ catalogueIconCases: 2, artifact }));
  } else if (process.argv.includes('--plugin-connections')) {
    const { verifyPluginConnections, verifyGlobalPluginAccounts } = await import(
      './plugin-connections-browser.fixture'
    );
    await verifyGlobalPluginAccounts();
    await verifyPluginConnections('light', 1280);
    await verifyPluginConnections('dark', 640);
    console.log(JSON.stringify({ pluginConnectionCases: 3, artifact }));
  } else if (process.argv.includes('--guidance')) {
    await verifyQueuedGuidance('active');
    await verifyQueuedGuidance('finishing');
    console.log(JSON.stringify({ guidanceCases: 2, artifact }));
  } else if (process.argv.includes('--summary-layout')) {
    await verifySummaryLayout();
    console.log(JSON.stringify({ summaryLayoutCases: 1 }));
  } else if (process.argv.includes('--message-fork')) {
    await verifyMessageFork('dark');
    await verifyMessageFork('light');
    console.log(JSON.stringify({ messageForkCases: 2, artifact }));
  } else if (process.argv.includes('--message-edit')) {
    await verifyMessageEdit('dark', 1280);
    await verifyMessageEdit('light', 800);
    console.log(JSON.stringify({ messageEditCases: 2, artifact }));
  } else if (process.argv.includes('--installer-text')) {
    await verifyInstallerText();
    console.log(JSON.stringify({ installerTextCases: 1, artifact }));
  } else if (process.argv.includes('--compression')) {
    await verifyCompression();
    console.log(JSON.stringify({ compressionCases: 1, artifact }));
  } else if (process.argv.includes('--plan')) {
    await verifyPlanShortcut(false);
    await verifyPlanShortcut(true);
    console.log(JSON.stringify({ planCases: 2, artifact }));
  } else if (process.argv.includes('--references')) {
    await verifyReferences('dark', 1280);
    await verifyReferences('light', 480);
    console.log(JSON.stringify({ referenceCases: 2, artifact }));
  } else if (process.argv.includes('--reply-metadata')) {
    console.log(JSON.stringify({ ...(await verifyReplyMetadata(browser, server.url)), artifact }));
  } else if (historyIsolation)
    console.log(
      JSON.stringify({
        ...(await verifyHistoryIsolation(browser, server.url, artifact)),
        artifact,
      }),
    );
  else await verifyPromptScenarios();
} finally {
  await browser.close();
  server.stop(true);
}
