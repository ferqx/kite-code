import { expect, test } from 'bun:test';
import { parse } from '@babel/parser';
import type { Json } from '../../../src/extensions';
import { scriptBrowser, scriptCells } from '../../../src/tools/browser/executor/script-browser';
import type { BrowserPageState } from '../../../src/tools/browser/page-operations';
import { BrowserScriptInputError, scriptDispatch } from '../../../src/tools/browser/script-api';
import { scriptFailure, scriptInputReceipt } from '../../../src/tools/browser/script-result';

const url = 'https://example.test/';
function fixture(inputResult: Json = null, interrupted = 'click') {
  const state: BrowserPageState = {
    prefix: 'test',
    next: 0,
    elements: new Map(),
    tabIds: new Map(),
  };
  const actions: { method: string; args: Json }[] = [];
  const finished: Json[] = [];
  const observation = {
    snapshot:
      '- list\n  - listitem\n    - statictext "杭州"\n    - statictext "西湖"\n  - listitem\n    - statictext "苏州"\n- button "查询" [ref=e1]',
    url,
    truncated: false,
    elements: [{ ref: 'internal-1', backendRef: '@e1', role: 'button', name: '查询' }],
  };
  const call = async (method: string, args: Json): Promise<Json> => {
    actions.push({ method, args });
    if (method === 'pages')
      return [{ id: 'private-page', identity: 'private-id', title: 'Title', url }];
    if (method === 'open') return 'private-page';
    if (method === 'observationPage')
      return { url: observation.url, title: 'Title', navigation: 1 };
    if (method === interrupted) return inputResult;
    if (method === 'snapshot') return observation;
    if (method === 'dialogs') return { dialogs: [{ dialogRef: 'dialog-x', type: 'confirm' }] };
    return null;
  };
  const dispatch = scriptDispatch(state, call, (value) => finished.push(value));
  const browser = scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  );
  return { state, actions, dispatch, browser, finished, observation, call };
}
test('the script surface only returns scoped aliases, and a successful finish retires it', async () => {
  const f = fixture();
  expect(f.browser).not.toHaveProperty('call');
  const tab = await f.browser.open(url);
  const listed = await f.browser.tabs.list();
  expect(JSON.parse(JSON.stringify(listed))).toEqual([
    { id: tab.id, state: 'active', url, title: 'Title' },
  ]);
  expect(JSON.stringify(listed)).not.toContain('private-');
  const snap = (await tab.snapshot()) as { elements: { ref: string }[] };
  expect(JSON.stringify(snap)).not.toContain('internal-1');
  const ref = snap.elements[0]!.ref;
  expect(ref).toMatch(/^etest-/);
  await tab.click(ref);
  expect(f.actions.at(-1)).toEqual({
    method: 'click',
    args: { page: 'private-page', args: ['internal-1'] },
  });
  await expect(tab.click(ref)).rejects.toThrow('browser_stale_element');
  await f.browser.finish({ result: '已核实' });
  expect(f.actions.at(-1)?.method).toBe('switchAway');
  const count = f.actions.length;
  await expect(tab.snapshot()).rejects.toThrow('browser_task_finished');
  await expect(f.browser.finish()).rejects.toThrow('browser_task_finished');
  expect(f.actions.length).toBe(count);
  expect(f.finished).toEqual(['已核实']);
});

test('direct release data is preserved without interpreting it as control or bypassing the result bound', async () => {
  for (const release of ['finish', 'handoff'] as const) {
    const f = fixture();
    await f.browser.open(url);
    await expect(f.browser[release]({ text: '字'.repeat(1400000) })).rejects.toThrow(
      'browser_script_result_limit',
    );
    expect(f.finished).toEqual([]);
    const data = { url, text: '回执', released: false };
    await f.browser[release](data);
    expect(f.finished).toEqual([data]);
  }
});

test('a known URL reuses its exact tab and ambiguous addresses cannot create a third page', async () => {
  const f = fixture();
  const first = await f.browser.open(url);
  const again = await f.browser.open(url);
  expect(again.id).toBe(first.id);
  expect(f.actions.filter((a) => a.method === 'open')).toHaveLength(1);
  expect(await f.browser.pages()).toEqual(await f.browser.tabs.list());
  const [listed] = await f.browser.pages();
  expect(await listed!.getByRole('listitem').allTextContents()).toEqual(['杭州 西湖', '苏州']);
  expect(await f.browser.page(first.id).snapshot()).toMatchObject({ url });
  let opened = false;
  const dispatch = scriptDispatch(
    f.state,
    async (method) => {
      if (method === 'pages')
        return [
          { id: 'private-page', identity: 'private-id', title: 'First', state: 'active', url },
          {
            id: 'different-page',
            identity: 'different-id',
            title: 'Other',
            state: 'released',
            url,
          },
        ];
      opened = true;
      throw Error('unexpected effect');
    },
    () => {},
  );
  await expect(dispatch('open', { url })).rejects.toThrow('browser_page_existing_ambiguous');
  expect(opened).toBe(false);
});

test('scoped locators reject missing, ambiguous, truncated or unselected targets before dispatch', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  await expect(f.dispatch('click', { id: 'other', target: 'e1' })).rejects.toThrow(
    'browser_tab_stale',
  );
  await expect(tab.getByRole('button', { name: '不存在' }).click()).rejects.toThrow(
    'browser_locator_not_found',
  );
  f.observation.truncated = true;
  await expect(tab.getByRole('button').click()).rejects.toThrow('browser_locator_incomplete');
  const clipped = ((await tab.snapshot()) as { elements: { ref: string }[] }).elements[0]!.ref;
  await expect(tab.click(clipped)).rejects.toThrow('browser_locator_incomplete');
  await expect(tab.fill(clipped, 'text')).rejects.toThrow('browser_locator_incomplete');
  expect(f.actions.some((a) => a.method === 'click' || a.method === 'fill')).toBeFalse();
  f.observation.truncated = false;
  f.observation.elements.push({
    ref: 'internal-2',
    backendRef: '@e2',
    role: 'button',
    name: '查询',
  });
  await expect(tab.getByRole('button', { name: '查询' }).click()).rejects.toThrow(
    'browser_locator_ambiguous',
  );
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
});

test('role text preserves ordered rows and does not conflate labels with visible text', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  expect(await tab.getByRole('listitem').allTextContents()).toEqual(['杭州 西湖', '苏州']);
  expect(await tab.getByRole('list').innerText()).toBe('杭州 西湖 苏州');
  expect(await tab.waitForText('杭州')).toBe('杭州');
  await expect(tab.waitForText('listitem')).rejects.toThrow('browser_wait_failed');
});

test('invalid URLs, raw protocol commands and oversized results never reach the page', async () => {
  const f = fixture();
  await expect(f.browser.open('file:///local')).rejects.toBeInstanceOf(BrowserScriptInputError);
  await expect(f.browser.open('https://user:password@example.test/')).rejects.toThrow(
    'browser_url_denied',
  );
  expect(f.actions).toHaveLength(0);
  const tab = await f.browser.open(url);
  await expect(f.dispatch('Runtime.evaluate', { id: tab.id })).rejects.toThrow(
    'browser_api_unavailable',
  );
  await expect(f.browser.finish({ result: '字'.repeat(1400000) })).rejects.toThrow(
    'browser_script_result_limit',
  );
  expect(f.finished).toEqual([]);
  expect(f.actions.every((a) => ['pages', 'snapshot', 'open'].includes(a.method))).toBe(true);
});

test('a failed release preserves the host failure and never confirms a script result', async () => {
  const f = fixture();
  await f.browser.open(url);
  const unknown = Error('browser_action_outcome_unknown');
  const dispatch = scriptDispatch(
    f.state,
    async (method) => {
      if (method === 'pages')
        return [{ id: 'private-page', identity: 'private-id', url, title: 'Title' }];
      throw unknown;
    },
    (value) => f.finished.push(value),
  );
  await expect(dispatch('finish', { result: 'invalid' })).rejects.toBe(unknown);
  expect(f.finished).toEqual([]);
});

test('the worker parses returns and duplicate declarations without evaluating or replaying a cell', () => {
  const scriptSource = scriptCells(parse);
  const plain =
    'const tab = await browser.open("https://example.test/"); const fn=()=>{return tab.id}';
  expect(scriptSource(plain)).toBe(plain);
  expect(scriptSource('await tab.snapshot()')).toBe('await tab.snapshot()');
  expect(scriptSource('const inner = () => {const tab = 2;return tab}')).toBe(
    'const inner = () => {const tab = 2;return tab}',
  );
  const repeated = 'const tab = await browser.tabs.select(id); await tab.snapshot()';
  expect(scriptSource(repeated)).toBe(
    'await (async () => {\nconst tab = await browser.tabs.select(id); return (await tab.snapshot())\n})()',
  );
  expect(scriptSource('const tab = "a;b"; ({text:tab}); // last;')).toBe(
    'await (async () => {\nconst tab = "a;b"; return (({text:tab})); // last;\n})()',
  );
  expect(scriptSource('const tab = "do not run"; // ; await tab.click()')).not.toContain(
    'return (',
  );
  expect(scriptSource('const tab = 1; if (tab) { doSomething(); }')).not.toContain('return (');
  expect(scriptSource('var i=1')).toBe('var i=1');
  expect(scriptSource('var i=2')).toBe('var i=2');
  const body =
    'const first = await browser.open("https://example.test/"); return await browser.finish({result:first.id});';
  expect(scriptSource(body)).toBe(`await (async () => {\n${body}\n})()`);
});

test('malformed inputs never start an action or consume the current page reference', async () => {
  const cases: [string, Record<string, Json>][] = [
    ['press', { key: 'Control+Shift+Alt+Meta+H' }],
    ['press', { key: 'Escape\n' }],
    ['press', { key: 'Unassigned' }],
    ['scroll', { direction: 'down', amount: '600' }],
    ['scroll', { direction: 'left', amount: 0 }],
    ['scroll', { direction: 'up', amount: 1.5 }],
    ['scroll', { direction: 'right', amount: 2001 }],
    ['scroll', { direction: 'side' }],
    ['waitForText', { text: '杭州', timeoutMs: 0 }],
    ['waitForText', { text: '杭州', timeoutMs: 300001 }],
    ['waitForText', { text: '杭州', timeoutMs: '200' }],
    ['dialog', { response: 'ignore', target: 'current' }],
    ['dialog', { response: 'dismiss', target: 'not a valid id' }],
    ['pointer', { action: 'click', imageRef: 'x', from: { x: 1, y: -1 } }],
    ['pointer', { action: 'click', imageRef: 'x', from: { x: 1, y: 1081 } }],
    ['pointer', { action: 'drag', imageRef: 'x', from: { x: 2, y: 3 } }],
    ['pointer', { action: 'drag', imageRef: 'x', from: { x: 1, y: 2 }, to: { x: '2', y: 9 } }],
    ['pointer', { action: 'click', imageRef: 'x', from: { x: 1, y: 2, backendNodeId: 1 } }],
    ['navigate', { url: 'data:text/plain,hello' }],
  ];
  for (const [method, args] of cases) {
    const f = fixture();
    const tab = await f.browser.open(url);
    const target = [...f.state.elements.keys()][0]!;
    const start = f.actions.length;
    await expect(f.dispatch(method, { id: tab.id, ...args })).rejects.toBeInstanceOf(
      BrowserScriptInputError,
    );
    expect(f.actions.slice(start).map((a) => a.method)).toEqual(['pages']);
    expect(f.state.elements.has(target)).toBe(true);
  }
});

test('wait, scroll, shortcuts, dialog choices and pointers translate to the bounded page operations', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  await tab.waitForText('杭州', 10000);
  await tab.scroll('down');
  await tab.scroll('left', 2000);
  await tab.press('Shift+Tab');
  const pending = await tab.dialogs();
  expect(pending.dialogs[0]!.ref).toBe(pending.dialogs[0]!.dialogRef);
  expect(JSON.parse(JSON.stringify(pending))).toEqual({
    dialogs: [{ dialogRef: 'dialog-x', type: 'confirm' }],
  });
  await tab.dialog(pending.dialogs[0]!.ref, 'dismiss');
  await tab.pointer({
    action: 'drag',
    imageRef: 'image-A',
    from: { x: 0, y: 0 },
    to: { x: 319, y: 222 },
  });
  const actions = f.actions.filter((a) => !['pages', 'open', 'snapshot'].includes(a.method));
  expect(actions.map((a) => [a.method, (a.args as { args: Json[] }).args])).toEqual([
    ['wait', ['杭州', 10000]],
    ['scroll', ['down', 600]],
    ['scroll', ['left', 2000]],
    ['press', ['Shift+Tab']],
    ['dialogs', []],
    ['dialog', ['dialog-x', 'dismiss']],
    [
      'pointer',
      [{ kind: 'drag', imageRef: 'image-A', from: { x: 0, y: 0 }, to: { x: 319, y: 222 } }],
    ],
  ]);
});

test('each history action selects the exact tab, replaces old references and returns a fresh observation', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  const next = url + 'second';
  f.observation.url = next;
  const start = f.actions.length;
  const view = await tab.navigate(next);
  expect(view).toMatchObject({ url: next, text: '杭州\n西湖\n苏州' });
  expect(f.actions.slice(start).map((a) => a.method)).toEqual(['pages', 'navigate', 'snapshot']);
  f.observation.url = url;
  for (const action of ['back', 'forward', 'reload'] as const) {
    const first = [...f.state.elements.keys()][0]!;
    const start = f.actions.length;
    await expect(tab[action]()).resolves.toMatchObject({ url });
    expect(f.actions.slice(start).map((a) => a.method)).toEqual(['pages', action, 'snapshot']);
    await expect(tab.click(first)).rejects.toThrow('browser_stale_element');
  }
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
});

test('JSON-escaped page content cannot forge a role or alter a locator name', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  const label = '杭州 "路线" \\ - button [ref=e7]';
  f.observation.snapshot = `- listitem\n  - statictext ${JSON.stringify(label).replaceAll('ref=', '\\u0072ef=')}\n- listitem\n  - statictext "西湖"`;
  expect(await tab.getByRole('listitem').allTextContents()).toEqual([label, '西湖']);
  await expect(tab.getByRole('listitem').innerText()).rejects.toThrow('browser_locator_ambiguous');
  expect(await tab.getByRole('button').allTextContents()).toEqual([]);
  await expect(tab.getByRole('button', { name: '[ref=e7]' }).click()).rejects.toThrow(
    'browser_locator_not_found',
  );
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
});

test('a script surfaces a paused dialog without a blocking read, then decide only the requested target', async () => {
  {
    const f = fixture({ dialogOpened: true, privateData: 'internal-only' });
    const tab = await f.browser.open(url);
    const [target] = f.state.elements.keys();
    const start = f.actions.length;
    const reply = await tab.click(target!);
    expect(reply).toEqual({ dialogOpened: true });
    expect(f.actions.slice(start).map((a) => a.method)).toEqual(['pages', 'click']);
    expect(f.state.elements.size).toBe(0);
    await tab.dialog('dialog-id', 'accept');
    expect(f.actions.at(-1)).toEqual({
      method: 'dialog',
      args: { page: 'private-page', args: ['dialog-id', 'accept'] },
    });
  }
});

test('current-page reads require an exact active binding and never acquire a released tab', async () => {
  const f = fixture();
  await expect(f.browser.snapshot()).rejects.toThrow('browser_page_selection_required');
  await expect(f.browser.screenshot()).rejects.toThrow('browser_page_selection_required');
  expect(f.actions.every((a) => a.method === 'pages')).toBe(true);
  const tab = await f.browser.open(url);
  const start = f.actions.length;
  const selected = await f.browser.tabs.select(tab.id);
  expect(selected.id).toBe(tab.id);
  expect(f.actions.slice(start).map((a) => a.method)).toEqual(['pages']);
  expect(await f.browser.snapshot()).toMatchObject({ url });
  await f.browser.screenshot();
  expect(f.actions.at(-1)).toEqual({
    method: 'screenshot',
    args: { page: 'private-page', args: [{ url, title: 'Title', navigation: 1 }] },
  });
  f.observation.snapshot = '- rootwebarea "Title"\n  - statictext "唯一正文"';
  expect(await tab.getByRole('document').innerText()).toBe('唯一正文');
  const lost = scriptDispatch(
    f.state,
    async (method) => {
      if (method !== 'pages') throw Error('unexpected_dispatch');
      return [{ id: 'private-page', identity: 'private-id', state: 'released', url, title: 'old' }];
    },
    () => {},
  );
  await expect(lost('snapshot', {})).rejects.toThrow('browser_page_selection_required');
});

test('keyboard input and text edits surface a pending confirm without observing a paused document', async () => {
  for (const operation of ['press', 'fill'] as const) {
    const f = fixture({ dialogOpened: true, privateData: 'not shared' }, operation);
    f.observation.elements[0]!.role = 'textbox';
    const tab = await f.browser.open(url);
    const [target] = f.state.elements.keys();
    const start = f.actions.length;
    const reply =
      operation === 'press' ? await tab.press('Enter') : await tab.fill(target!, '行程');
    expect(reply).toEqual({ dialogOpened: true });
    expect(f.actions.slice(start).map((a) => a.method)).toEqual(['pages', operation]);
    expect(f.state.elements.size).toBe(0);
  }
});
test('visible text fragments preserve their prefixes and punctuation without snapshot markup', async () => {
  const f = fixture();
  const line = '当前路线 "湖畔" · 编号 R-8';
  f.observation.snapshot =
    '- heading "行程"\n  - statictext "行程"\n- status\n  - statictext ' + JSON.stringify(line);
  const tab = await f.browser.open(url);
  const fragments = await tab.getByRole('statictext').allTextContents();
  expect(fragments).toEqual(['行程', line]);
  expect(await tab.getByRole('status').innerText()).toBe(line);
  f.observation.truncated = true;
  await expect(tab.getByRole('statictext').allTextContents()).rejects.toThrow(
    'browser_locator_incomplete',
  );
});

test('a role text read invalidates older button refs and a fresh target dispatches exactly once', async () => {
  for (const useOld of [true, false]) {
    const f = fixture();
    const tab = await f.browser.open(url);
    const previous = (await tab.snapshot()) as { elements: { ref: string }[] };
    const texts = await tab.getByRole('statictext').allTextContents();
    expect(texts).toEqual(['杭州', '西湖', '苏州']);
    if (useOld) {
      await expect(tab.click(previous.elements[0]!.ref)).rejects.toThrow('browser_stale_element');
    } else {
      await tab.getByRole('button', { name: '查询' }).click();
    }
    expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(useOld ? 0 : 1);
  }
});

test('the local text and controls share one observation without serializing another copy', async () => {
  const f = fixture();
  const fragment = '当前草稿 "周末" · 路线 A';
  f.observation.snapshot =
    '- heading "非正文"\n- status\n  - statictext ' +
    JSON.stringify(fragment) +
    '\n- button "查询" [ref=e1]\n  - statictext "查询"';
  const tab = await f.browser.open(url);
  const view = (await tab.snapshot()) as { text: string; elements: { ref: string }[] };
  const before = f.actions.length;
  expect(view.text).toBe(fragment + '\n查询');
  expect(Object.getOwnPropertyDescriptor(view, 'text')).toMatchObject({
    writable: false,
    enumerable: false,
  });
  expect(JSON.parse(JSON.stringify(view))).not.toHaveProperty('text');
  expect(f.actions).toHaveLength(before);
  await tab.click(view.elements[0]!.ref);
  expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(1);
  const current = (await f.browser.snapshot()) as { text: string };
  expect(current.text).toBe(view.text);
  f.observation.snapshot = '- statictext "刷新后的内容"';
  expect(((await tab.reload()) as { text: string }).text).toBe('刷新后的内容');
  expect(view.text).toBe(fragment + '\n查询');
});

test('reselecting the current controlled tab leaves the current refs usable exactly once', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  const snap = (await tab.snapshot()) as { elements: { ref: string }[] };
  const ref = snap.elements[0]!.ref;
  const [meta] = await f.browser.tabs.list();
  const same = await f.browser.tabs.select(meta!.id);
  await same.click(ref);
  await expect(tab.click(ref)).rejects.toThrow('browser_stale_element');
  const next = (await tab.snapshot()) as { elements: { ref: string }[] };
  await same.snapshot();
  await expect(tab.click(next.elements[0]!.ref)).rejects.toThrow('browser_stale_element');
  expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(1);
});

test('released metadata indicates reattachment, but listing or stale selection grants no control', async () => {
  const f = fixture();
  const page = {
    id: 'private-page',
    identity: 'private-id',
    title: 'Title',
    url,
    state: 'released',
  };
  let present = true;
  const run = scriptDispatch(
    f.state,
    async (method, args) => (method === 'pages' ? (present ? [page] : []) : f.call(method, args)),
    () => {},
  );
  const [candidate] = (await run('tabs', {})) as { id: string }[];
  expect(candidate).toMatchObject({
    state: 'released',
    canReattach: true,
    requiresObservation: true,
    lastKnown: true,
    urlUsage: expect.stringContaining('tab matching only'),
  });
  expect(f.state.active).toBeUndefined();
  present = false;
  await expect(run('select', { id: candidate!.id })).rejects.toThrow('browser_tab_stale');
  expect(f.state.unreadCandidates?.has(candidate!.id)).toBe(true);
  expect(f.actions).toEqual([]);
  present = true;
  await run('snapshot', { id: candidate!.id });
  expect(f.state.unreadCandidates?.size).toBe(0);
  expect(f.actions.map((a) => a.method)).toEqual(['snapshot']);
});

test('resume follows the current tab state and never upgrades a human hold', async () => {
  const f = fixture();
  let held = true;
  let bound = false;
  const run = scriptDispatch(
    f.state,
    async (method, args) => {
      if (method === 'pages')
        return [
          {
            id: 'private-page',
            identity: 'retained',
            state: bound ? 'active' : 'released',
            ...(held ? { waitingForUser: true } : {}),
            url,
            title: 'retained',
          },
        ];
      if (method === 'snapshot') bound = true;
      return f.call(method, args);
    },
    () => {},
  );
  const [item] = (await run('tabs', {})) as { id: string }[];
  const id = item!.id;
  await expect(run('resume', { id })).rejects.toThrow('browser_waiting_for_user');
  expect(f.actions).toHaveLength(0);
  held = false;
  await expect(run('resume', { id })).resolves.toBe(id);
  await expect(run('resume', { id })).resolves.toBe(id);
  expect(f.actions.map((a) => a.method)).toEqual(['snapshot']);
});

test('handing off requires a live page and a successful host release', async () => {
  const f = fixture();
  await expect(f.browser.handoff()).rejects.toThrow('browser_page_selection_required');
  await f.browser.open(url);
  const failed = scriptDispatch(
    f.state,
    (method, args) =>
      method === 'switchAway' ? Promise.reject(Error('unconfirmed')) : f.call(method, args),
    () => {
      throw Error('false handoff');
    },
  );
  await expect(failed('handoff', {})).rejects.toThrow('unconfirmed');
  expect(f.finished).toEqual([]);
  const phases: string[] = [];
  const release = scriptDispatch(f.state, f.call, (_value, phase) => phases.push(phase));
  expect(await release('handoff', { result: 'pending' })).toBe('pending');
  expect(phases).toEqual(['handoff']);
  expect(f.state.active).toBeUndefined();
  await expect(release('finish', {})).rejects.toThrow('browser_task_finished');
});

test('observePages validates every URL, assertion, mode and shared image budget before opening', async () => {
  const f = fixture();
  const first = { url, observe: 'text' };
  const image = { url, observe: 'both' };
  for (const items of [
    [],
    Array(5).fill(image),
    [first, null],
    [first, { ...first, url: 'file:///a' }],
    [first, { ...first, expect: { finalUrl: 'https://a:b@example.org' } }],
    [first, { ...first, observe: 'snapshot' }],
    [first, { ...first, expect: { missing: 'unexpected' } }],
    [first, { ...first, expected: 'x' }],
    [first, { ...first, expect: { visibleText: '' } }],
  ]) {
    await expect(f.browser.observePages(items)).rejects.toBeInstanceOf(BrowserScriptInputError);
  }
  const run = scriptDispatch(f.state, f.call, () => {}, { images: () => 3, interrupted: () => {} });
  await expect(run('observePages', { items: [image, image] })).rejects.toThrow(
    'browser_observation_image_limit',
  );
  expect(f.actions).toHaveLength(0);
});

test('a stopped observation list cannot dispatch a later action in the same script', async () => {
  const f = fixture();
  const run = scriptDispatch(
    f.state,
    async (method, args) =>
      method === 'observationPage' ? { url, title: 'page', navigation: 1 } : f.call(method, args),
    () => {},
  );
  const result = await run('observePages', {
    items: [
      { url, observe: 'both', expect: { visibleText: 'ref=e1' } },
      { url, observe: 'text' },
    ],
  });
  expect(result).toMatchObject({
    status: 'stopped',
    items: [
      {
        status: 'stopped',
        reason: 'expected_text_missing',
        text: '杭州\n西湖\n苏州',
        finalUrl: url,
      },
      { status: 'not_run' },
    ],
  });
  await expect(run('open', { url })).rejects.toThrow('browser_observation_stopped');
  expect(f.actions.map((a) => a.method)).toEqual(['open', 'snapshot']);
  await run('handoff', {});
  expect(f.actions.at(-1)?.method).toBe('switchAway');
});

for (const [line, kind] of [
  ['请拖动滑块完成安全验证', 'slider'],
  ['请使用微信扫码登录', 'qr_code'],
  ['二维码已过期，请重新扫码登录', 'qr_expired'],
  ['短信验证码', 'verification_code'],
  ['请先完成身份验证', 'verification'],
  ['登录状态已失效，请重新登录', 'sign_in'],
  ['授权回调地址不匹配', 'unexpected_destination'],
  ['未能返回原应用，请重新操作', 'unexpected_destination'],
  ['无法跳回指定业务网站', 'unexpected_destination'],
  ['Error 400: redirect_uri_mismatch', 'unexpected_destination'],
])
  test(`the script stops input and capture for ${kind} (${line})`, async () => {
    const f = fixture();
    f.observation.snapshot = `- statictext "${line}"\n- button "查询" [ref=e1]`;
    const tab = await f.browser.open(url);
    const view = (await tab.snapshot()) as { userAction: string; elements: { ref: string }[] };
    expect(view.userAction).toBe(kind!);
    const ref = view.elements[0]!.ref;
    for (const attempt of [
      () => tab.click(ref),
      () => tab.press('Enter'),
      () => tab.screenshot(),
      () => tab.pointer({ action: 'click', imageRef: 'img', from: { x: 1, y: 2 } }),
      () => tab.getByRole('button', { name: '查询' }).click(),
      () => f.browser.observePages([{ url, observe: 'text' }]),
    ])
      await expect(attempt()).rejects.toThrow('browser_user_action_required');
    expect(f.actions.every((a) => ['pages', 'snapshot', 'open'].includes(a.method))).toBe(true);
    await f.browser.handoff({ result: kind });
    expect(f.finished).toEqual([kind!]);
  });
test('a public login link and ordinary range do not block a normal page', async () => {
  const f = fixture();
  f.observation.snapshot =
    '- link "登录"\n  - statictext "登录"\n- slider "价格"\n- statictext "如何配置授权回调地址"\n- statictext "回调地址不匹配的排查方法"\n- statictext "返回原网站"\n- button "查询" [ref=e1]';
  const tab = await f.browser.open(url);
  expect(await tab.snapshot()).not.toHaveProperty('userAction');
  await tab.getByRole('button', { name: '查询' }).click();
  expect(f.actions.at(-1)?.method).toBe('click');
});

test('return URL comparison rejects incorrect authority until a clean match, then permits browsing', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  const expected = 'https://business.example.test/confirm';
  f.observation.url = 'https://account.example.test/confirm';
  const view = (await tab.snapshot({ expectUrl: expected })) as {
    userAction: string;
    elements: { ref: string }[];
  };
  expect(view.userAction).toBe('unexpected_destination');
  await expect(tab.click(view.elements[0]!.ref)).rejects.toThrow('browser_user_action_required');
  await expect(tab.getByRole('button', { name: '查询' }).click()).rejects.toThrow(
    'browser_user_action_required',
  );
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
  f.observation.url = expected;
  expect(await tab.snapshot()).not.toHaveProperty('userAction');
  // A successfully checked return is no longer a permanent navigation lock.
  f.observation.url = 'https://business.example.test/article';
  expect(await tab.snapshot()).not.toHaveProperty('userAction');
  await tab.press('Enter');
  expect(f.actions.some((a) => a.method === 'press')).toBe(true);
  await tab.getByRole('button', { name: '查询' }).click();
  expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(1);
});
test('matching a return URL during actual verification does not consume the requirement', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  f.observation.snapshot = '- statictext "请扫码登录"';
  expect(await tab.snapshot({ expectUrl: url })).toMatchObject({ userAction: 'qr_code' });
  f.observation.snapshot = '- statictext "已核对"';
  f.observation.url = url + 'other';
  expect(await tab.snapshot()).toMatchObject({ userAction: 'unexpected_destination' });
  await expect(tab.press('Enter')).rejects.toThrow('browser_user_action_required');
});

test('a keyDown navigation receipt is visible and does not require another input', async () => {
  const f = fixture({ keyReleaseSkipped: true }, 'press');
  const tab = await f.browser.open(url);
  expect(await tab.press('Enter')).toEqual({ keyReleaseSkipped: true });
  f.observation.url = url + 'results';
  expect(await tab.snapshot()).toMatchObject({ url: f.observation.url });
  expect(f.actions.filter((a) => a.method === 'press')).toHaveLength(1);
});

test('a newly visible verification prompt blocks locator dispatch and a batch stops before its image', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  f.observation.snapshot = '- iframe "滑块验证"\n- button "查询" [ref=e1]';
  await expect(tab.getByRole('button', { name: '查询' }).click()).rejects.toThrow(
    'browser_user_action_required',
  );
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
  const batch = fixture();
  batch.observation.snapshot = f.observation.snapshot;
  const dispatch = scriptDispatch(
    batch.state,
    async (method, args) =>
      method === 'observationPage'
        ? { url, title: '验证', navigation: 1 }
        : batch.call(method, args),
    () => {},
  );
  const report = await dispatch('observePages', {
    items: [
      { url, observe: 'screenshot' },
      { url, observe: 'text' },
    ],
  });
  expect(report).toMatchObject({
    status: 'stopped',
    items: [
      { status: 'stopped', reason: 'user_action_required', userAction: 'slider' },
      { status: 'not_run' },
    ],
  });
  expect(batch.actions.map((a) => a.method)).toEqual(['open', 'snapshot']);
});

test('an asynchronous QR prompt between snapshots prevents a formal screenshot', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  f.observation.snapshot = '- statictext "请扫码登录"';
  await expect(tab.screenshot()).rejects.toThrow('browser_user_action_required');
  expect(f.actions.map((a) => a.method)).not.toContain('screenshot');
  await f.browser.handoff();
  expect(f.actions.at(-1)?.method).toBe('switchAway');
});

test('more than eight reports preserve useful text and check visible text before clipping', async () => {
  const f = fixture();
  const long = '多语种🌿"'.repeat(2048);
  const label = '末尾已确认';
  const destination = url + 'x'.repeat(1600);
  const snap = `- statictext ${JSON.stringify(long + label)}`;
  const run = scriptDispatch(
    f.state,
    async (method, args) => {
      switch (method) {
        case 'observationPage':
          return { url: destination, title: long, navigation: 1 };
        case 'navigate':
          return {};
        case 'snapshot':
          return { ...f.observation, snapshot: snap, url: destination };
        default:
          return f.call(method, args);
      }
    },
    () => {},
  );
  const batch = (await run('observePages', {
    items: Array(12).fill({ url: destination, observe: 'text', expect: { visibleText: label } }),
  })) as { status: string; items: { text: string; truncated: boolean }[] };
  expect(batch.status).toBe('completed');
  expect(batch.items).toHaveLength(12);
  for (const item of batch.items) {
    expect(item.truncated).toBe(true);
    expect(item.text).toContain(label);
    expect(item.text).not.toContain('\uFFFD');
  }
  expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThan(2 * 1024 * 1024);
});

test('release on a checked verification page stays a handoff even if the script reports success', async () => {
  for (const pending of [true, false]) {
    const f = fixture();
    const tab = await f.browser.open(url);
    f.observation.snapshot = '- statictext "需要人工确认"';
    await tab.snapshot();
    if (!pending) {
      f.observation.snapshot = '- statictext "已确认"';
      await tab.snapshot();
    }
    const phases: string[] = [];
    const release = scriptDispatch(f.state, f.call, (_value, phase) => phases.push(phase));
    await release('finish', { result: { phase: pending ? 'finish' : 'handoff' } });
    expect(phases).toEqual([pending ? 'handoff' : 'finish']);
    expect(f.actions.at(-1)?.method).toBe('switchAway');
  }
});
test('a verification page permits reading its current notice but does not poll for manual completion', async () => {
  const f = fixture();
  f.observation.snapshot = '- statictext "需要人工确认"';
  const tab = await f.browser.open(url);
  expect(await tab.waitForText('确认')).toBe('需要人工确认');
  await expect(tab.waitForText('已验证')).rejects.toThrow('browser_user_action_required');
  expect(f.actions.some((a) => a.method === 'wait')).toBe(false);
});
for (const reason of ['qr_expired', 'unexpected_destination']) {
  test(`checking another tab preserves ${reason} until the original page resolves it`, async () => {
    const required = 'https://business.example.test/auth';
    const redirect = reason === 'unexpected_destination';
    for (const resolved of [true, false]) {
      const f = fixture();
      let selected = 'auth';
      let checked = false;
      const phases: string[] = [];
      const dispatch = scriptDispatch(
        f.state,
        async (method, args) => {
          if (method === 'pages')
            return ['auth', 'draft'].map((id) => ({
              id,
              identity: id,
              state: selected === id ? 'active' : 'released',
              url: url + id,
              title: id,
            }));
          if (method === 'snapshot') {
            selected = (args as { page: string }).page;
            return {
              ...f.observation,
              url: selected === 'auth' && redirect && checked ? required : url + selected,
              snapshot:
                selected === 'auth' && !checked && !redirect
                  ? '- statictext "二维码已过期"'
                  : '- statictext "已核对"',
            };
          }
          if (method === 'switchAway') {
            selected = '';
            return { closed: true };
          }
          return f.call(method, args);
        },
        (_, phase) => phases.push(phase),
      );
      f.state.active = 'auth';
      const local = scriptBrowser((method, args) =>
        dispatch(method, JSON.parse(JSON.stringify(args))),
      );
      const [auth, draft] = await local.tabs.list();
      const original = await local.tabs.select(auth!.id);
      const first = await original.snapshot(redirect ? { expectUrl: required } : undefined);
      expect(first).toMatchObject({ userAction: reason });
      await local.tabs.select(draft!.id);
      expect(await local.snapshot()).not.toHaveProperty('userAction');
      expect((await local.tabs.list())[0]).toHaveProperty('lastUserAction', reason);
      if (redirect || resolved) {
        await local.tabs.select(auth!.id);
        expect(await local.snapshot()).toMatchObject({ userAction: reason });
        await expect(original.getByRole('button', { name: '查询' }).click()).rejects.toThrow(
          'browser_user_action_required',
        );
        expect(f.actions.some((a) => a.method === 'click')).toBe(false);
        if (resolved) {
          checked = true;
          expect(await local.snapshot()).not.toHaveProperty('userAction');
        }
      }
      await local.finish({ result: 'checked' });
      expect(phases).toEqual([resolved ? 'finish' : 'handoff']);
    }
  });
}

test('a clipped tab list can only be matched by a full host URL, including identical prefixes', async () => {
  const f = fixture();
  const prefix = url + '?token=' + 'p'.repeat(7300);
  const pages = Array.from({ length: 620 }, (_, i) => ({
    id: 'private-' + i,
    identity: 'identity-' + i,
    state: i ? 'released' : 'active',
    url: prefix + i,
    title: 'title',
  }));
  const last = pages.at(-1)!;
  f.state.active = pages[0]!.id;
  f.observation.url = last.url;
  const dispatch = scriptDispatch(
    f.state,
    async (method, args) => (method === 'pages' ? pages : f.call(method, args)),
    () => {},
  );
  const api = scriptBrowser((method, args) => dispatch(method, JSON.parse(JSON.stringify(args))));
  const listed = await api.tabs.list();
  expect(listed).toHaveLength(620);
  expect(listed.every((t) => 'truncated' in t && t.truncated)).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThanOrEqual(4 * 1024 * 1024);
  const exact = await api.tabs.list({ url: last.url });
  expect(exact).toHaveLength(1);
  expect(exact[0]).toMatchObject({ id: listed.at(-1)?.id, url: last.url });
  expect(await api.tabs.list({ url: prefix })).toEqual([]);
  expect(JSON.stringify(exact)).not.toContain('identity-');
  // A clipped prefix cannot hide an ambiguity and create a new page.
  pages[1]!.url = last.url;
  await expect(api.open(last.url)).rejects.toThrow('browser_page_existing_ambiguous');
  expect(f.actions).toEqual([]);
});

test('the observation that satisfied wait is the receipt, even if the page immediately changes', async () => {
  const f = fixture({ snapshot: '- statictext "回执 P26"', url }, 'wait');
  const tab = await f.browser.open(url);
  const before = (await tab.snapshot()) as { elements: { ref: string }[] };
  const reads = f.actions.filter((a) => a.method === 'snapshot').length;
  expect(await tab.waitForText('回执')).toBe('回执 P26');
  expect(f.actions.filter((a) => a.method === 'snapshot')).toHaveLength(reads);
  await expect(tab.click(before.elements[0]!.ref)).rejects.toThrow('browser_stale_element');
});

test('wait and a final check detect a prompt that appeared after the click', async () => {
  for (const waiting of [true, false]) {
    const challenge = { snapshot: '- statictext "请先完成身份验证"', url, title: 'check' };
    const f = fixture(challenge, 'wait');
    const phases: string[] = [];
    const dispatch = scriptDispatch(f.state, f.call, (_v, phase) => phases.push(phase));
    const api = scriptBrowser((method, args) => dispatch(method, JSON.parse(JSON.stringify(args))));
    const tab = await api.open(url);
    await tab.getByRole('button').click();
    if (waiting)
      await expect(tab.waitForText('成功')).rejects.toThrow('browser_user_action_required');
    else f.observation.snapshot = challenge.snapshot;
    await api.finish();
    expect(phases).toEqual(['handoff']);
    expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(1);
  }
});

test('an unanswered confirm or blocked popup never certifies task completion', async () => {
  for (const [field, reason] of [
    ['dialogOpened', 'dialog_pending'],
    ['popupBlocked', 'popup_blocked'],
  ] as const) {
    const f = fixture({ [field]: true });
    const outcomes: unknown[] = [];
    const dispatch = scriptDispatch(f.state, f.call, (_v, phase, why) =>
      outcomes.push({ phase, why }),
    );
    const api = scriptBrowser((method, args) => dispatch(method, JSON.parse(JSON.stringify(args))));
    const t = await api.open(url);
    expect(await t.getByRole('button').click()).toEqual({ [field]: true });
    const count = f.actions.length;
    await api.finish({ result: { phase: 'finish' } });
    expect(outcomes).toEqual([{ phase: 'ended', why: reason }]);
    if (field === 'dialogOpened')
      expect(
        f.actions
          .slice(count)
          .filter((a) => a.method !== 'pages')
          .map((a) => a.method),
      ).toEqual(['dialogs', 'switchAway']);
  }
});

test('finishing with a suspended input leaves its exact dialog available without another click', async () => {
  const f = fixture({ dialogOpened: true });
  const ended: string[] = [];
  const dispatch = scriptDispatch(
    f.state,
    async (method, args) =>
      method === 'dialogs'
        ? { dialogs: [{ dialogRef: 'dialog-x', type: 'confirm', inputPending: true }] }
        : f.call(method, args),
    (_, phase) => ended.push(phase),
  );
  const api = scriptBrowser((method, args) => dispatch(method, JSON.parse(JSON.stringify(args))));
  const tab = await api.open(url);
  await tab.getByRole('button').click();
  await expect(api.finish()).rejects.toThrow('browser_page_dialog_pending');
  await expect(api.handoff()).rejects.toThrow('browser_page_dialog_pending');
  await expect(api.tabs.new(url)).rejects.toThrow('browser_page_dialog_pending');
  expect(ended).toEqual([]);
  expect(f.actions.some((a) => a.method === 'switchAway')).toBeFalse();
  const { dialogs } = await tab.dialogs();
  expect(dialogs[0]).not.toHaveProperty('inputPending');
  await tab.dialog(dialogs[0]!.dialogRef, 'accept');
  await api.finish();
  expect(ended).toEqual(['finish']);
  expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(1);
});

test('a check that required no input is omitted from both success and error evidence', () => {
  const noop = {
    definitionId: 'browser.control',
    action: 'check',
    outcome: 'succeeded',
    inputDispatched: false,
  };
  expect(scriptInputReceipt([noop, noop])).toEqual({});
  const failure = (operations: Json[]) =>
    JSON.parse(
      scriptFailure({
        outcome: 'failed',
        content: 'browser_stale_element',
        details: { operations },
      }).content,
    );
  expect(failure([noop]).actionExecuted).toBe(false);
  expect(
    failure([noop, { definitionId: 'browser.click', outcome: 'succeeded' }, noop]),
  ).toMatchObject({ actionExecuted: true, confirmedInputs: ['click'], replayAllowed: false });
});

test('a pending modal cannot be handed to a human or read through after a click', async () => {
  const f = fixture({ dialogOpened: true });
  const ended: string[] = [];
  const dispatch = scriptDispatch(f.state, f.call, (_, phase) => ended.push(phase));
  const api = scriptBrowser((method, args) => dispatch(method, JSON.parse(JSON.stringify(args))));
  const tab = await api.open(url);
  await tab.getByRole('button').click();
  const before = f.actions.length;
  await expect(tab.snapshot()).rejects.toThrow('browser_page_dialog_pending');
  await expect(tab.press('Tab')).rejects.toThrow('browser_page_dialog_pending');
  await api.handoff();
  expect(ended).toEqual(['ended']);
  expect(
    f.actions
      .slice(before)
      .filter((a) => a.method !== 'pages')
      .map((a) => a.method),
  ).toEqual(['dialogs', 'switchAway']);
});

test('a keyDown navigation receipt never claims the whole key pair completed', () => {
  const operations: Json[] = [
    {
      definitionId: 'browser.control',
      action: 'press',
      outcome: 'succeeded',
      keyReleaseSkipped: true,
    },
    { definitionId: 'browser.click', outcome: 'succeeded' },
  ];
  expect(scriptInputReceipt(operations)).toEqual({
    confirmedInputs: ['click'],
    partialInputs: [{ action: 'press', keyReleaseSkipped: true }],
  });
  const failed = scriptFailure({
    outcome: 'failed',
    content: 'browser_page_observation_changed',
    details: {
      operations: [...operations, { definitionId: 'browser.snapshot', outcome: 'failed' }],
    },
  });
  expect(JSON.parse(failed.content)).toMatchObject({
    actionExecuted: true,
    recoverable: true,
    replayAllowed: false,
    partialInputs: [{ action: 'press', keyReleaseSkipped: true }],
  });
});

test('a link click carries a historical destination hint without doing another action', async () => {
  const linkNavigation = {
    status: 'unchanged',
    destination: 'https://example.test/article',
    observedUrl: url,
  };
  const f = fixture({ linkNavigation });
  const tab = await f.browser.open(url);
  const v = (await tab.snapshot()) as { elements: { ref: string }[] };
  expect(await tab.click(v.elements[0]!.ref)).toEqual({ linkNavigation });
  expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(1);
  expect(f.actions.filter((a) => a.method === 'navigate')).toHaveLength(0);
  expect(
    scriptInputReceipt([{ definitionId: 'browser.click', outcome: 'succeeded', linkNavigation }]),
  ).toEqual({ confirmedInputs: ['click'], lastLinkNavigation: linkNavigation });
});

test('confirmed load failure retains navigation dispatch without allowing replay', () => {
  const content = JSON.parse(
    scriptFailure({
      outcome: 'failed',
      content: 'browser_page_navigation_connection_refused',
      details: { operations: [{ definitionId: 'browser.open', outcome: 'succeeded' }] },
    }).content,
  );
  expect(content).toMatchObject({
    error: 'browser_page_navigation_connection_refused',
    navigationDispatched: true,
    recoverable: false,
    replayAllowed: false,
    operations: [['browser.open', 'accepted']],
  });
});
