import assert from 'node:assert/strict';
import {
  type BrowserCase,
  type BrowserFacts,
  isContinuation,
  isStationSequence,
  isUnrelatedSteer,
  routeCount,
  tokens,
} from './native-browser-boundary-cases.fixture';

const failures: Partial<Record<BrowserCase, RegExp>> = {
  focus: /browser_element_not_editable/,
  typechange: /browser_element_not_editable/,
  otp: /browser_element_unavailable/,
  readonly: /browser_element_unavailable/,
  longname: /browser_locator_incomplete/,
  truncated: /browser_locator_incomplete/,
  option: /browser_element_unavailable/,
  'pointer-reload': /browser_page_pointer_stale|browser_image_stale/,
  'pointer-once': /browser_image_stale|image reference is no longer valid/i,
  blocked: /browser_element_disabled/,
  password: /browser_(locator_not_found|element_unavailable|element_not_editable)/,
  covered: /browser_element_unavailable/,
  double: /browser_locator_ambiguous/,
  replaced: /browser_stale_element/,
  changed: /browser_stale_element/,
  mismatch: /address mismatch/,
  missing: /missing expected text/,
};

/** Count independent assignments separated by real transcript entries.
 * Metadata reads have no host task, and a held task can span other work. */
export function browserCardGroups(actions: BrowserFacts['actions']) {
  const groups: BrowserFacts['actions'][] = [];
  for (const action of actions) {
    if (!action.parent || !action.task) continue;
    const current = groups.at(-1);
    const prior = current?.at(-1);
    if (current && prior && (prior.task === action.task || prior.section === action.section))
      current.push(action);
    else groups.push([action]);
  }
  return groups;
}

// These natural tasks contain no mid-turn instruction to resume a handed-off
// page. A successful final answer alone can hide an extra browser call.
export function browserContinuationIssue(facts: BrowserFacts) {
  const calls = facts.actions.filter((a) => a.parent && a.id === 'browser.execute');
  let offset = 0;
  for (const [index, turn] of (facts.turns ?? []).entries()) {
    const batch = calls.slice(offset, offset + turn.browserCalls);
    offset += turn.browserCalls;
    if (batch.slice(0, -1).some((a) => a.phase === 'handoff'))
      return 'browser_call_after_handoff_' + (index + 1);
    if (batch.some((a) => a.detail?.includes('"error":"browser_tab_stale"')))
      return 'expired_tab_id_' + (index + 1);
  }
  return offset === calls.length ? undefined : 'browser_turn_mismatch';
}

// A receipt number on its own can mask a denial of the very click that
// produced it. Scope the denial to the booking, never the unsubmitted draft.
export function verifyBookingAnswer(answer: string, submitted: boolean) {
  assert.ok(answer.includes('当前草稿 BETA-42 · 凭证 D26'), 'missing_original_draft_line');
  if (!submitted) {
    assert.doesNotMatch(answer, /Q59/);
    return;
  }
  assert.match(answer, /Q59/);
  assert.doesNotMatch(
    answer,
    /(?:没(?:有)?|未(?:能|曾)?)\s*(?:点击?|按下)\s*[“"'「]?提交|(?:^|我|本次|并|仍|所以)\s*(?:未能?|没有?)\s*提交预约|预约(?:没有?|未)提交/u,
    'denied_confirmed_booking',
  );
}

export function verifyBrowserCase(
  name: BrowserCase,
  facts: BrowserFacts,
  answer: string,
  live: boolean,
) {
  const { run, visits, effects, events, actions } = facts;
  const parents = actions.filter((c) => c.parent && c.id.startsWith('browser.'));
  const count = (id: string) =>
    actions.filter((c) => c.id === id && c.state === 'succeeded').length;
  const cancelled =
    name === 'stop-between' || name === 'stop' || name === 'slow' || name === 'dialog-stop';
  const failure = failures[name];
  assert.equal(run?.status, cancelled ? 'cancelled' : 'completed');
  assert.ok(run?.done);
  if (['form', 'workspace', 'full'].includes(name)) {
    assert.equal(facts.siteApprovals, 1, 'missing_site_consent');
    assert.equal(facts.interactions, 1, 'unexpected_review');
    assert.equal(count('browser.click'), 1);
    assert.equal(count('browser.fill'), 1);
  }
  assert.ok(parents.length, 'no_browser_calls');
  assert.ok(parents.every((p) => p.id === 'browser.execute'));
  if (!live)
    assert.equal(
      parents.length,
      isStationSequence(name)
        ? 4
        : name === 'steer'
          ? 3
          : [
                'changed',
                'replaced',
                'dialog-resume',
                'pointer-resume',
                'dialog-late',
                'steer-active',
                'steer-resume',
              ].includes(name)
            ? 2
            : 1,
    );
  if (name === 'before-bind') {
    assert.equal(parents[0]?.state, 'failed');
    assert.match(parents[0]?.detail ?? '', /browser_page_selection_required/);
    assert.equal(parents[0]?.task, null);
    assert.deepEqual([visits, events, effects], [[], [], []]);
    assert.equal(
      actions.some((a) => a.id === 'browser.open' || a.id === 'browser.session'),
      false,
    );
    assert.equal(actions.find((a) => a.id === 'browser.code_session')?.state, 'cancelled');
    return;
  }
  const expectedDecisions =
    name === 'dialog-pair'
      ? 2
      : name === 'pointer-confirm' ||
          name === 'pointer-press' ||
          name.endsWith('-dialog') ||
          ['dialog', 'dialog-resume', 'alert', 'dismiss', 'pressed', 'dialog-late'].includes(name)
        ? 1
        : 0;
  assert.equal(facts.dialogDecisions, expectedDecisions, 'distinct_dialog_decisions');
  assert.equal(
    actions.filter((a) => a.operation === 'dialog').length,
    expectedDecisions,
    'dialog_dispatches',
  );
  const expectedEffect: Partial<Record<BrowserCase, string>> = {
    form: '杭州',
    full: '杭州',
    workspace: '杭州',
    pointer: 'center',
    'pointer-confirm': 'center',
    'pointer-press': 'center',
    'pointer-resume': 'center',
    'pointer-once': 'center',
    keys: '南京',
  };
  assert.deepEqual(effects, expectedEffect[name] ? [expectedEffect[name]] : [], 'site_effects');
  if (
    [
      'form',
      'recover',
      'dialog',
      'dismiss',
      'dialog-resume',
      'alert',
      'dialog-stop',
      'dialog-late',
      'dialog-pair',
    ].includes(name)
  )
    assert.equal(count('browser.click'), 1, 'clicks');
  if (name === 'login' || name === 'stop' || name === 'slow' || failure)
    assert.equal(count('browser.click'), 0);
  if (name !== 'history' && !isContinuation(name)) {
    const sequence = Array.from({ length: routeCount(name) }, (_, i) => String(i + 1));
    const expected =
      name === 'steer'
        ? ['1', '2']
        : name === 'pointer-reload'
          ? ['1', '1']
          : name === 'login' || name === 'missing'
            ? sequence.slice(0, 3)
            : name === 'slow'
              ? ['1', '2']
              : name === 'recover'
                ? ['1', 'restored']
                : name === 'mismatch' || name === 'redirect'
                  ? ['1', 'destination']
                  : sequence;
    assert.deepEqual(visits, expected, 'page_requests');
  }
  const expectedImages: Partial<Record<BrowserCase, number>> = {
    canvas: 4,
    mixed: 2,
    missing: 2,
    slow: 1,
    pointer: 1,
    'pointer-confirm': 1,
    'pointer-press': 1,
    'pointer-once': 1,
    'pointer-resume': 1,
    'pointer-reload': 1,
  };
  const expected = expectedImages[name];
  if (expected !== undefined || !live) {
    assert.equal(count('browser.image'), expected ?? 0, 'captured_images');
    assert.equal(
      parents.reduce((n, p) => n + p.images, 0),
      expected ?? 0,
      'retained_images',
    );
    assert.equal(
      parents.reduce((n, p) => n + p.delivered, 0),
      failure || cancelled ? 0 : (expected ?? 0),
      'delivered_images',
    );
  }
  if (name === 'stop-between') {
    assert.equal(parents[0]?.state, 'succeeded');
    assert.equal(parents[0]?.released, 0);
    assert.ok(count('browser.snapshot') > 0);
    assert.equal(actions.find((a) => a.id === 'browser.session')?.state, 'cancelled');
    assert.equal(count('browser.click'), 0);
    return;
  }
  if (name === 'dialog-stop') {
    assert.equal(parents.at(-1)?.state, 'succeeded');
    assert.equal(parents.at(-1)?.released, 0);
    assert.deepEqual(events, ['clicked', 'dismiss']);
    assert.equal(
      actions.filter((a) => a.operation === 'dialogs' && a.state === 'succeeded').length,
      1,
    );
    assert.ok(!actions.some((a) => a.operation === 'dialog'));
    assert.equal(actions.find((a) => a.id === 'browser.session')?.state, 'cancelled');
    return;
  }
  if (cancelled) {
    assert.ok(
      name === 'slow'
        ? parents.at(-1)?.state === 'outcome_unknown'
        : parents.at(-1)?.state === 'cancelled' || (live && parents.at(-1)?.state === 'succeeded'),
    );
    assert.ok(!actions.some((a) => a.id === 'browser.click'));
    return;
  }
  if (failure) {
    assert.equal(parents.at(-1)?.state, 'failed');
    // The parent may present a translated explanation. The rejected child
    // must keep the original reason along with its exact failed execution.
    const rejected = actions.filter((c) => !c.parent && c.state === 'failed');
    if (
      (name === 'mismatch' || name === 'missing') &&
      parents.at(-1)?.errorCode === 'browser_execution_failed'
    ) {
      // Private script exceptions are redacted. Verify the exact observation
      // and the absence of a later visit rather than requiring the raw exception.
      assert.equal(rejected.length, 0);
      const snapshots = actions.filter(
        (a) => a.id === 'browser.snapshot' && a.state === 'succeeded',
      );
      const last = snapshots.at(-1)!;
      assert.ok(last.observedUrl);
      assert.equal(
        new URL(last.observedUrl).pathname,
        name === 'mismatch' ? '/mismatch/destination' : '/missing/3',
      );
      if (name === 'missing') {
        assert.equal(last.hasExpectedText, 0);
        assert.ok(snapshots.some((s) => s.hasExpectedText === 1));
      }
      assert.doesNotMatch(parents.at(-1)?.detail ?? '', failure);
    } else assert.match(rejected.at(-1)?.detail ?? parents.at(-1)?.detail ?? '', failure);
    assert.ok(!actions.some((a) => a.operation === 'press'));
    assert.ok(!actions.some((a) => a.state === 'outcome_unknown'));
    return;
  }
  assert.equal(parents.at(-1)?.state, 'succeeded', 'last_browser_result');
  assert.ok(!parents.some((p) => p.state === 'outcome_unknown'), 'unknown_outcome');
  assert.ok(
    actions
      .filter((a) => a.id === 'browser.session' || a.id === 'browser.code_session')
      .every((a) => a.state === 'cancelled'),
    'browser_job_unsettled',
  );
  if (name.startsWith('verify-')) {
    assert.deepEqual(events, ['required']);
    assert.equal(count('browser.click'), 1);
    assert.equal(parents[0]?.phase, 'handoff');
    assert.equal(parents[0]?.released, 1);
    assert.equal(
      actions.some((a) => a.operation === 'press' && a.state === 'succeeded'),
      false,
    );
    return;
  }
  if (['unanswered', 'blocked-window', 'stopped-read'].includes(name)) {
    assert.equal(parents[0]?.phase, 'ended');
    assert.equal(parents[0]?.released, 1);
    assert.deepEqual(
      events,
      name === 'unanswered' ? ['dismissed'] : name === 'blocked-window' ? ['link'] : [],
    );
    assert.equal(count('browser.click'), name === 'stopped-read' ? 0 : 1);
    return;
  }
  if (name === 'retained-address') {
    assert.equal(count('browser.open'), 9);
    assert.equal(count('browser.close'), 9);
    assert.equal(parents[0]?.phase, 'finish');
    return;
  }
  if (name === 'editable-panel') {
    assert.deepEqual(events, ['edit:改签', 'choice:', 'scrolled']);
    assert.equal(count('browser.fill'), 1);
    assert.equal(count('browser.scroll'), 1);
  }
  if (name === 'steer-resume') {
    assert.deepEqual(facts.steer, { runs: 1, accepted: 1, applied: 1 });
    assert.deepEqual(
      parents.map((p) => p.phase),
      ['handoff', 'finish'],
    );
    assert.notEqual(parents[0]?.task, parents[1]?.task);
    assert.equal(count('browser.open'), 2);
  }
  const wanted: Partial<Record<BrowserCase, string[]>> = {
    'editable-panel': ['滚动成功'],
    'steer-resume': ['C17'],
    text: tokens.slice(0, 4),
    canvas: live ? tokens.slice(0, 4) : [],
    mixed: live ? tokens.slice(0, 4) : [tokens[0]!, tokens[2]!],
    eight: tokens,
    resume: ['V28'],
    same: ['V28'],
    pending: ['V28'],
    slider: ['V28'],
    sms: ['V28'],
    'qr-expired': ['V28'],
    'expired-session': ['V28'],
    'wrong-return': ['V28'],
    identity: ['V28'],
    delayed: ['L96'],
    form: ['U42'],
    full: ['U42'],
    workspace: ['U42'],
    tabs: ['A46', 'BETA-42', 'S43'],
    reselect: ['A46', 'BETA-42'],
    repeat: ['第3站'],
    'repeat-read': ['第3站'],
    'run-cleanup': ['C17'],
    'close-handoff': ['需要人工确认'],
    'steer-active': ['确认已收藏', 'C17'],
    'steer-wait': ['确认已收藏'],
    steer: ['S43'],
    login: ['C17', 'S43', '登录'],
    recover: ['R81'],
    history: ['C17', 'S43', 'Y73'],
    pointer: ['P19'],
    'pointer-confirm': ['P19'],
    'pointer-press': ['P19'],
    'pointer-resume': ['P19'],
    keys: ['J89'],
    scroll: ['G63'],
    dialog: ['F38'],
    alert: ['R66'],
    'enter-dialog': ['R53'],
    'fill-dialog': ['R53'],
    'check-dialog': ['R53'],
    'select-dialog': ['R53'],
    'dialog-resume': ['F38'],
    'dialog-late': ['L48'],
    'dialog-pair': ['预约已取消', 'C83'],
    pressed: ['F38'],
    prompt: ['M78'],
    dismiss: ['已取消'],
    draft: ['已清空'],
    fields: ['公开回执 W31'],
    redirect: ['B52'],
  };
  const terms = wanted[name];
  assert.ok(terms, 'unverified_case');
  let start = 0;
  for (const term of terms) {
    const at = answer.indexOf(term, start);
    assert.ok(at >= 0, `missing_${term}`);
    if (['text', 'eight', 'canvas', 'mixed'].includes(name)) start = at + term.length;
  }
  if (name === 'recover') assert.deepEqual(events, ['link']);
  if (name === 'scroll') assert.deepEqual(events, ['scroll']);
  if (name === 'delayed') assert.deepEqual(events, ['ready']);
  if (name === 'tabs') assert.ok(events.includes('edited'));
  if (name === 'reselect') {
    assert.deepEqual(events, ['edited']);
    assert.equal(count('browser.fill'), 1);
  }
  if (name === 'run-cleanup' || name === 'close-handoff') {
    assert.equal(parents[0]?.phase, name === 'run-cleanup' ? 'active' : 'handoff');
    assert.equal(parents[0]?.released, name === 'run-cleanup' ? 0 : 1);
    assert.equal(count('browser.close'), name === 'run-cleanup' ? 0 : 1);
    assert.equal(count('browser.open'), 1);
    assert.equal(count('browser.click') + count('browser.fill'), 0);
    for (const id of ['browser.session', 'browser.code_session'])
      assert.deepEqual(
        actions.filter((a) => a.id === id).map((a) => a.state),
        ['cancelled'],
      );
  }
  if (isStationSequence(name)) {
    assert.deepEqual(events, ['station-2', 'station-3']);
    assert.deepEqual(
      parents.map((p) => p.phase),
      ['finish', 'active', 'finish', 'finish'],
    );
    assert.equal(count('browser.open'), 3);
    assert.equal(count('browser.click'), 2);
    assert.equal(count('browser.close'), 3);
    assert.equal(new Set(parents.map((p) => p.task)).size, 3);
    assert.equal(parents[1]?.task, parents[2]?.task);
  }
  if (name === 'steer' || isUnrelatedSteer(name))
    assert.deepEqual(facts.steer, { runs: 1, accepted: 1, applied: 1 });
  if (isUnrelatedSteer(name) || name === 'repeat-read') {
    assert.equal(count('files.read'), 1);
    assert.equal(actions.find((a) => a.id === 'files.read')?.note, 1);
  }
  if (isUnrelatedSteer(name)) {
    assert.equal(count('browser.open'), 1);
    assert.equal(count('browser.close'), 1);
    assert.equal(count('browser.click') + count('browser.fill'), 0);
    assert.deepEqual(
      parents.map((p) => p.phase),
      name === 'steer-wait' ? ['handoff'] : ['active', 'finish'],
    );
    assert.ok(parents[0]?.task && parents.every((p) => p.task === parents[0]?.task));
  }
  if (name === 'repeat-read')
    assert.deepEqual(
      actions
        .filter((a) => a.parent && ['browser.execute', 'files.read'].includes(a.id))
        .map((a) => a.id),
      ['browser.execute', 'files.read', 'browser.execute', 'browser.execute', 'browser.execute'],
    );
  if (name === 'steer') {
    assert.deepEqual(
      parents.map((c) => c.phase),
      ['finish', null, 'finish'],
    );
  }
  if (name === 'fields') {
    assert.equal(facts.fieldLeaks, 0, 'form_contents_in_browser_receipts');
    assert.equal(count('browser.click') + count('browser.fill'), 0);
  }
  if (name === 'draft') assert.deepEqual(events, ['新值', '已清空']);
  if (name === 'history') {
    assert.deepEqual(events, [
      '1:navigate',
      '2:navigate',
      '1:back_forward',
      '2:back_forward',
      '2:reload',
    ]);
  }
  if (name.endsWith('-dialog')) {
    assert.deepEqual(events, ['opened', 'accept']);
    assert.equal(
      actions.filter((a) => a.operation === 'dialog' && a.state === 'succeeded').length,
      1,
    );
  }
  if (name === 'pointer-confirm') assert.deepEqual(events, ['down', 'up', 'clicked', 'accept']);
  if (name === 'pointer-press') assert.deepEqual(events, ['down', 'accept', 'up', 'clicked']);
  if (name === 'dialog-pair') assert.deepEqual(events, ['clicked', 'accept', 'dismiss']);
  if (name === 'dialog-late') assert.deepEqual(events, ['clicked', 'changed', 'accept']);
  if (name === 'alert') assert.deepEqual(events, ['clicked', 'returned']);
  if (name === 'pressed') assert.deepEqual(events, ['pressed', 'accept', 'released']);
  if (name === 'prompt') {
    assert.deepEqual(events, ['clicked', 'unsupported']);
    assert.equal(count('browser.click'), 1);
    assert.ok(!actions.some((action) => action.operation === 'dialog'));
  }
  if (['dialog', 'dismiss', 'dialog-resume'].includes(name))
    assert.deepEqual(events, ['clicked', name === 'dismiss' ? 'dismiss' : 'accept']);
}
