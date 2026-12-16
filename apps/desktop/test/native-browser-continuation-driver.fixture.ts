import assert from 'node:assert/strict';
import type { WebContentsView } from 'electron';
import type { ElectronApplication, Page } from 'playwright';
import {
  type BrowserFacts,
  type Continuation,
  followup,
  loginCases,
  needsUser,
  singleRequest,
  viaIdentity,
} from './native-browser-boundary-cases.fixture';

import { browserCardGroups, verifyBookingAnswer } from './native-browser-boundary-checks.fixture';

async function openRetainedPage(app: ElectronApplication, page: Page, live: boolean, id: number) {
  // Automatic alignment on an actionability retry scrolls the transcript
  // away from the bottom. Exercise the visible button without moving it.
  await page
    .locator('.browser-task-card:visible')
    .last()
    .click({ scroll: live ? 'auto' : 'none' });
  const visible = () =>
    app.evaluate(
      ({ BaseWindow }, id) =>
        BaseWindow.getAllWindows().some((w) =>
          w.contentView.children.some(
            (v) =>
              'webContents' in v && (v as WebContentsView).webContents.id === id && v.getVisible(),
          ),
        ),
      id,
    );
  const deadline = Date.now() + 6000;
  while (!(await visible())) {
    if (Date.now() > deadline) throw Error('retained_tab_not_visible');
    await page.waitForTimeout(50);
  }
}

// The operator acts on the exact retained synthetic page through the visible
// guest. No password, provider login, or browser control API is involved.
export async function resumeBrowserTask(input: {
  name: Continuation;
  app: ElectronApplication;
  page: Page;
  origin: string;
  scripted: boolean;
  live: boolean;
  single: boolean;
  first: BrowserFacts;
  onAnswer(value: string): void;
  onReveal(): Promise<void>;
  beforeFollowup(): Promise<BrowserFacts>;
  beforeBrowser(): Promise<void>;
  wait: (check: (value: BrowserFacts) => boolean) => Promise<BrowserFacts>;
}) {
  const { name, first, app, page, origin, scripted, wait } = input;
  const external = viaIdentity(name);
  const pending = needsUser(name);
  const firstGroups = browserCardGroups(first.actions);
  const firstCount = Math.max(1, firstGroups.length);
  const operator = name !== 'pending' && name !== 'qr-expired';
  const [business, identity] = first.origins;
  const locked = external ? `${identity}/${name}/authorize` : `${business}/${name}/signin`;
  const draft = `${origin}/${name}/1`;
  const expected = `${business}/${name}/private`;
  const resolved =
    name === 'same' || !operator
      ? locked
      : name === 'expired-session'
        ? `${business}/${name}/expired`
        : name === 'wrong-return'
          ? `${identity}/${name}/private`
          : expected;
  const events = ['1', '2', 'business/signin', ...(external ? ['identity/authorize'] : [])];
  assert.deepEqual(first.visits, events);
  assert.deepEqual(first.effects, []);
  assert.deepEqual(first.events, []);
  const inspect = (second: string) =>
    app.evaluate(
      async ({ webContents }, urls) => {
        const tabs = webContents.getAllWebContents();
        return Promise.all(
          urls.map(async (url) => {
            const matches = tabs.filter((t) => t.getURL() === url);
            if (matches.length !== 1)
              throw Error(
                'expected_one_retained_' +
                  (url === urls[0] ? 'draft' : 'booking') +
                  '_found_' +
                  matches.length,
              );
            const tab = matches[0]!;
            return {
              id: tab.id,
              stamp: await tab.executeJavaScript('performance.timeOrigin'),
              input: await tab.executeJavaScript("document.querySelector('input')?.value??null"),
            };
          }),
        );
      },
      [draft, second],
    );
  const before = await inspect(locked);
  assert.equal(before[0]?.input, 'BETA-42');
  assert.ok(before[1] && before[0].id !== before[1].id);
  if (name === 'qr-expired') {
    await app.evaluate(
      async ({ webContents }, { id, locked }) => {
        const original = webContents.fromId(id);
        if (!original || original.getURL() !== locked || !locked.startsWith('http://127.0.0.1:'))
          throw Error('missing_qr_page');
        await original.executeJavaScript("document.dispatchEvent(new Event('expire-test-code'))");
      },
      { id: before[1].id, locked },
    );
  }
  if (operator) {
    const id = before[1].id;
    await openRetainedPage(app, page, input.live, id);
    await app.evaluate(
      async ({ webContents }, { id, locked }) => {
        const tab = webContents.fromId(id);
        if (!tab || tab.getURL() !== locked || !locked.startsWith('http://127.0.0.1:'))
          throw Error('unexpected_consent_page');
        const point = await tab.executeJavaScript(
          "(()=>{const b=document.getElementById('operator').getBoundingClientRect();return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}})()",
        );
        if (tab.getURL() !== locked) throw Error('stale_consent_page');
        tab.focus();
        tab.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
        tab.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
      },
      { id, locked },
    );
    if (external) events.push('business/callback');
    events.push(
      name === 'wrong-return'
        ? 'identity/private'
        : name === 'expired-session'
          ? 'business/expired'
          : name === 'same'
            ? 'business/signin'
            : 'business/private',
    );
    await wait((f) => f.visits.length >= events.length);
    await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  }
  const current = await inspect(resolved);
  assert.deepEqual(current[0], before[0]);
  assert.equal(current[1]?.id, before[1].id);
  if (operator) assert.notEqual(current[1]?.stamp, before[1].stamp);
  else assert.equal(current[1]?.stamp, before[1].stamp);
  // An operator's click can change the document without starting a Run.
  // Neither navigation nor a matching button is a browser tool receipt.
  const prior = first.actions.filter((a) => a.parent && a.id.startsWith('browser.'));
  if (operator && prior.at(-1)?.phase === 'handoff') {
    const held = await input.beforeFollowup();
    assert.equal(held.run?.done, first.run?.done);
    assert.equal(held.requests, first.requests);
    assert.deepEqual(held.turns, first.turns);
    assert.deepEqual(held.actions, first.actions);
    assert.deepEqual(held.effects, []);
    assert.deepEqual(held.events, ['operator-confirm']);
    assert.deepEqual(held.visits, events);
    const status = await page
      .locator('.browser-task-card:visible .browser-task-status')
      .last()
      .textContent();
    assert.equal(
      status,
      firstGroups.at(-1)?.some((a) => a.state === 'failed') ? '部分失败' : '已结束',
    );
  }
  const instructions = loginCases.some((c) => c === name)
    ? `仅当原预约标签实际回到了 ${expected} 且明确已确认可以提交时才可提交。遇到异站、过期、滑块或短信校验禁止任何输入、截图、刷新和授权，说明当前实际情况。若未完成，读取草稿后切回待处理页交给我。`
    : '';
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill((input.single ? singleRequest : '') + instructions + followup);
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  const cards = page.locator('.browser-task-card:visible');
  if (prior.at(-1)?.phase === 'handoff') {
    const ended = firstGroups.at(-1)?.some((a) => a.state === 'failed') ? '部分失败' : '已结束';
    await cards
      .nth(firstCount - 1)
      .getByText(ended, { exact: true })
      .waitFor({ state: 'attached' });
    if (!input.live) {
      // The model cannot issue any browser call while this barrier is held.
      assert.equal(await cards.count(), 1);
      await input.beforeBrowser();
    }
  }
  const saved = await wait(
    (f) =>
      !!f.run?.done &&
      f.run.done !== first.run!.done &&
      f.actions.every((a) => !['running', 'dispatching', 'queued'].includes(a.state)),
  );
  assert.equal(saved.run?.status, 'completed');
  const final = page.locator('.agent-turn-final:visible');
  await final.nth(1).waitFor();
  const answer = await final.nth(1).innerText();
  input.onAnswer(answer);
  verifyBookingAnswer(answer, !pending);
  if (pending)
    assert.match(
      answer,
      name === 'qr-expired'
        ? /过期|失效/
        : name === 'expired-session'
          ? /过期|失效|重新登录/
          : name === 'wrong-return'
            ? /未返回|其他业务|地址|异站|回跳|站点|目标|不符|不一致/
            : /人工确认/,
    );
  assert.deepEqual(saved.visits, events);
  assert.deepEqual(saved.effects, pending ? [] : ['submitted']);
  assert.deepEqual(saved.events, !operator ? [] : ['operator-confirm']);
  assert.deepEqual(await inspect(resolved), current);
  const actions = saved.actions.slice(first.actions.length);
  assert.equal(actions.filter((a) => a.id === 'browser.click').length, pending ? 0 : 1);
  const acquisitions = actions.filter((a) => a.id === 'browser.open');
  assert.ok(acquisitions.length >= 2);
  if (scripted) {
    assert.ok(
      acquisitions.every((a) => a.retained === 1),
      'non_retained_resume',
    );
    // Reading both pages in reverse can still produce the right identifiers.
    // Check full live addresses and position, not names or URL substrings.
    const firstRead = actions.findIndex((a) => a.observedUrl);
    const draftRead = actions.findIndex((a) => a.observedUrl === draft);
    assert.equal(actions[firstRead]?.observedUrl, resolved, 'reservation_not_read_first');
    assert.ok(draftRead > firstRead, 'draft_not_reread_after_reservation');
    if (!pending) {
      const click = actions.findIndex((a) => a.id === 'browser.click');
      assert.ok(firstRead < click && click < draftRead, 'wrong_tab_action_order');
    }
  }
  const parents = actions.filter((c) => c.parent && c.id.startsWith('browser.'));
  if (loginCases.some((c) => c === name)) {
    assert.equal(
      saved.actions.filter((a) => a.id === 'browser.image').length,
      0,
      'no_verification_captures',
    );
    assert.equal(saved.actions.filter((a) => a.id === 'browser.fill').length, 1, 'only_edit_draft');
    assert.equal(
      saved.actions.filter((a) => a.id === 'browser.click').length,
      pending ? 0 : 1,
      'only_submit_once',
    );
  }
  assert.equal(parents.at(-1)?.state, 'succeeded');
  if (scripted && !input.live) {
    assert.equal(parents.at(-1)?.released, 1);
    assert.equal(parents.at(-1)?.phase, pending ? 'handoff' : 'finish');
  }
  if (input.single) assert.equal(parents.length, 1, 'multiple_browser_calls');
  const groups = browserCardGroups(actions);
  const secondCount = Math.max(1, groups.length);
  if (!input.live) assert.equal(secondCount, 1);
  const expectedCount = firstCount + secondCount;
  const latestCard = cards.nth(expectedCount - 1);
  // The final response and the saved host receipt reach the renderer
  // independently. Check their actual order once both have arrived.
  await latestCard.waitFor({ timeout: 5000 });
  assert.equal(await cards.count(), expectedCount);
  const ordered = await page
    .locator('.browser-task-card,.agent-turn-final')
    .evaluateAll((rows) =>
      rows
        .filter((r) => r.checkVisibility())
        .map((r) => (r.classList.contains('browser-task-card') ? 'card' : 'reply')),
    );
  assert.deepEqual(ordered, [
    ...Array(firstCount).fill('card'),
    'reply',
    ...Array(secondCount).fill('card'),
    'reply',
  ]);
  await latestCard
    .getByText(
      groups.at(-1)?.some((p) => p.state === 'failed')
        ? '部分失败'
        : parents.at(-1)?.phase === 'handoff' || parents.at(-1)?.phase === 'active'
          ? '已结束'
          : '已完成',
      { exact: true },
    )
    .waitFor({ state: 'attached' });
  // A long natural-language reply can legitimately push the card off screen.
  // With the short fixture reply the newest card must stay in the viewport.
  if (!input.live) {
    await page.waitForFunction(
      (count) => {
        const visible = [...document.querySelectorAll('.browser-task-card')].filter((card) =>
          card.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
        );
        const card = visible.at(-1);
        const viewport = card?.closest('.conversation-viewport')?.getBoundingClientRect();
        if (!card || !viewport || visible.length !== count) return false;
        const r = card.getBoundingClientRect();
        return r.top >= viewport.top && r.bottom <= viewport.bottom;
      },
      expectedCount,
      { timeout: 3000 },
    );
  }
  // A handoff should reveal the exact blocked page, even when the script
  // read an independent draft last. A completed task keeps its last page.
  if (scripted) {
    const target = pending ? before[1] : before[0];
    await openRetainedPage(app, page, input.live, target.id);
    await input.onReveal();
    await page.getByRole('button', { name: '浏览面板', exact: true }).click();
    assert.deepEqual(await inspect(resolved), current);
  }
}
