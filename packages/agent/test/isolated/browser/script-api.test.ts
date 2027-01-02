import { expect, test } from 'bun:test';
import { parse } from '@babel/parser';
import type { Json } from '../../../src/extensions';
import { scriptBrowser, scriptCells } from '../../../src/tools/browser/executor/script-browser';
import type { BrowserPageState } from '../../../src/tools/browser/page-operations';
import { BrowserScriptInputError, scriptDispatch } from '../../../src/tools/browser/script-api';
import { scriptFailure, scriptInputReceipt } from '../../../src/tools/browser/script-result';

const url = 'https://example.test/';
const confirmDialog = {
  dialogRef: 'dialog-x',
  type: 'confirm',
  message: 'Post draft?',
  origin: 'https://example.test',
};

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
    if (method === 'dialogs') return { dialogs: [{ ...confirmDialog }] };
    return null;
  };
  const dispatch = scriptDispatch(state, call, (value) => finished.push(value));
  const browser = scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  );
  return { state, actions, dispatch, browser, finished, observation, call };
}
test('new windows, background policy and WebMCP calls keep their private host bindings', async () => {
  const f = fixture();
  const handle = '00000000-0000-4000-8000-000000000001';
  const dispatch = scriptDispatch(
    f.state,
    async (method, args): Promise<Json> => {
      const result = await f.call(method, args);
      if (method === 'windowNew') return { value: { opened: true } };
      if (method === 'tabKeep') return { value: { mode: 'live' } };
      if (method === 'webMcpList') return { value: { invocable: true } };
      if (method === 'webMcpInvoke' || method === 'webMcpResult')
        return { value: { handle, status: 'pending' } };
      if (method === 'webMcpCancel') return { value: { handle, status: 'cancelled' } };
      return result;
    },
    () => {},
  );
  const browser = scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  );
  await expect(browser.tabs.new(url, { webMCP: 'yes' } as never)).rejects.toThrow(
    'browser_api_arguments',
  );
  expect(f.actions).toHaveLength(0);
  const t = await browser.windows.new(url, { label: 'temporary', webMCP: true });
  expect(f.actions.find((x) => x.method === 'open')?.args).toEqual({ url, newPage: 'webMCP' });
  expect(f.actions.find((x) => x.method === 'windowNew')?.args).toMatchObject({ args: [1, {}] });
  await expect(t.keep('frozen', { timeoutMs: 60001 })).rejects.toThrow('browser_api_arguments');
  await expect(t.keep('throttled', { timeoutMs: 2000 })).rejects.toThrow('browser_api_arguments');
  expect(await t.keep('live', { timeoutMs: 2000 })).toEqual({ mode: 'live' });
  expect(f.actions.find((x) => x.method === 'tabKeep')?.args).toMatchObject({
    args: [1, { mode: 'live', timeoutMs: 2000 }],
  });
  await expect(
    t.webMCP.invoke('sample_echo', { city: 'Paris' }, { detach: true, waitTimeoutMs: 20 }),
  ).rejects.toThrow('browser_api_arguments');
  await expect(t.webMCP.invoke('sample_echo', { city: 'a\nb' })).rejects.toThrow(
    'browser_api_arguments',
  );
  await expect(t.webMCP.result(handle)).rejects.toThrow('webmcp_handle_invalid');
  expect(await t.webMCP.list()).toEqual({ invocable: true });
  const job = await t.webMCP.invoke('sample_echo', { city: 'Paris' }, { detach: true });
  expect(job).toEqual({ handle, status: 'pending' });
  await expect(t.keyboard.type('x')).rejects.toThrow('webmcp_pending');
  await expect(t.webMCP.cancel('wrong')).rejects.toThrow('webmcp_handle_invalid');
  await expect(browser.tabs.new(url)).rejects.toThrow('webmcp_pending');
  expect(await t.webMCP.result(handle, 25)).toMatchObject({ status: 'pending' });
  expect(await t.webMCP.cancel(handle)).toMatchObject({ status: 'cancelled' });
  await expect(t.webMCP.result(handle)).rejects.toThrow('webmcp_handle_invalid');
  expect(f.actions.filter((x) => x.method === 'webMcpInvoke')).toHaveLength(1);
  expect(f.actions.filter((x) => x.method === 'webMcpCancel')).toHaveLength(1);
});

test('nested frame observations pass only the original parent token and scope the audit', async () => {
  const f = fixture();
  let next = 0;
  const dispatch = scriptDispatch(
    f.state,
    async (method, args): Promise<Json> => {
      const result = await f.call(method, args);
      if (method === 'frame')
        return {
          value: { token: 'frame-' + ++next, depth: next, url, title: 'Frame', snapshot: '- main' },
        };
      if (method === 'frameRead' || method === 'a11y') return { value: { observed: true } };
      return result;
    },
    () => {},
  );
  const t = await scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  ).open(url);
  const parent = await t.frame({ name: 'outer' });
  const child = await parent.frame({ url });
  expect(child.depth).toBe(2);
  expect(f.actions.at(-1)?.args).toMatchObject({ args: [{ parentToken: 'frame-1', url }] });
  expect(await child.a11y({ tags: ['names'] })).toEqual({ observed: true });
  expect(f.actions.at(-1)?.args).toMatchObject({
    args: [{ frameToken: 'frame-2', tags: ['names'] }],
  });
  expect(() => child.a11y({ tags: ['names'], rules: ['no_headings'] })).toThrow(
    'browser_api_arguments',
  );
  expect(() => child.getByRole('button', { name: 'Apply', exact: false })).toThrow(
    'browser_api_arguments',
  );
  expect(() => child.getByLabel('City', { exact: false })).toThrow('browser_api_arguments');
  expect(await child.getByRole('button', { name: 'Apply', exact: true }).count()).toEqual({
    observed: true,
  });
  expect(f.actions.at(-1)?.args).toMatchObject({
    args: ['frame-2', { role: 'button', name: 'Apply' }, { action: 'count' }],
  });
  expect(await child.getByLabel('City', { exact: true }).getBox()).toEqual({ observed: true });
  expect(f.actions.at(-1)?.args).toMatchObject({
    args: ['frame-2', { kind: 'label', value: 'City' }, { action: 'getBox' }],
  });
  await expect(parent.frame({ name: 'inner', parentToken: 'forged' } as never)).rejects.toThrow(
    'browser_api_arguments',
  );
});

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

test('script handles keep listing metadata, exact scoped locators and evidence separate from input', async () => {
  const f = fixture({ value: true }, 'inspect');
  const tab = await f.browser.open(url);
  const [entry] = await f.browser.tabs.list();
  expect(entry?.url).toBe(url);
  expect(entry?.title).toBe('Title');
  expect(await tab.url()).toBe(url);
  expect(await tab.title()).toBe('Title');
  expect(await tab.getByText('西湖').count()).toBe(1);
  expect(await tab.getByText('西湖').getText()).toBe('西湖');
  expect(await tab.getByText('西湖').isVisible()).toBe(true);
  expect(await tab.getByRole('listitem').first().getText()).toBe('杭州 西湖');
  expect(await tab.getByLabel('Unavailable').isVisible()).toBe(false);
  await expect(tab.isVisible('old')).rejects.toThrow('browser_stale_element');
  expect(await tab.getByRole('listitem').last().innerText()).toBe('苏州');
  const before = (await tab.snapshot({ interactive: true })) as {
    snapshot: string;
    elements: { ref: string }[];
  };
  expect(before.snapshot).not.toContain('西湖');
  expect(before.elements).toHaveLength(1);
  f.observation.elements.push({
    ref: 'internal-2',
    backendRef: '@e2',
    role: 'checkbox',
    name: '早班',
  });
  f.observation.snapshot += '\n- checkbox "早班" [ref=e2]';
  expect(await tab.getByLabel('早班').isChecked()).toBe(true);
  expect(f.actions.at(-1)).toMatchObject({
    method: 'inspect',
    args: { args: ['internal-2', 'isChecked'] },
  });
  await expect(tab.click(before.elements[0]!.ref)).rejects.toThrow('browser_stale_element');
  const full = (await tab.snapshot()) as { snapshot: string };
  expect(await tab.diffSnapshot(full)).toMatchObject({ added: [], removed: [] });
  expect(await tab.getByRole('button').nth(1).count()).toBe(0);
  await expect(tab.screenshot({ clip: { x: -1, y: 0, width: 12, height: 12 } })).rejects.toThrow(
    'browser_api_arguments',
  );
  expect(f.actions.some((action) => action.method === 'screenshot')).toBe(false);
  expect(
    scriptInputReceipt(
      ['waitFor', 'a11y', 'locate', 'inspect', 'pdf'].map((action) => ({
        definitionId: 'browser.control',
        action,
        outcome: 'succeeded',
      })),
    ).confirmedInputs,
  ).toBeUndefined();
});

test('filtered text, outline, scoped comparisons and partial names stay in the observed tree', async () => {
  const f = fixture({ url, title: 'Title' }, 'waitFor');
  const tab = await f.browser.open(url);
  f.observation.snapshot += '\n- heading "杭州西湖"';
  expect(await tab.read({ filter: '杭州', outline: true })).toMatchObject({
    text: '杭州',
    outline: ['杭州西湖'],
  });
  const baseline = (await tab.snapshot({ scope: { role: 'list' }, depth: 1 })) as {
    snapshot: string;
  };
  expect(await tab.diffSnapshot(baseline, { scope: { role: 'list' }, depth: 1 })).toMatchObject({
    removed: [],
    added: [],
  });
  expect(await tab.getByText('杭', { exact: false }).getText()).toBe('杭州');
  expect(await tab.getByText('杭').count()).toBe(0);
  const control = tab.getByRole('button', { name: '查', exact: false });
  await control.waitFor({ state: 'visible' });
  expect(f.actions.at(-1)?.args).toMatchObject({
    args: [
      { kind: 'element', state: 'visible', locator: { role: 'button', name: '查', exact: false } },
      expect.any(Number),
    ],
  });
  await control.click();
  f.observation.elements.push({
    ref: 'internal-2',
    backendRef: '@e2',
    role: 'button',
    name: '查看',
  });
  await expect(control.click()).rejects.toThrow('browser_locator_ambiguous');
  expect(f.actions.filter((e) => e.method === 'click')).toHaveLength(1);
});

test('a flow cannot issue input when resolving its locator has crossed documents', async () => {
  const f = fixture();
  let changed = false;
  let navigation = 1;
  const dispatch = scriptDispatch(
    f.state,
    async (method, args) => {
      const response = await f.call(method, args);
      if (changed && method === 'snapshot') navigation++;
      return method === 'observationPage' ? { url, navigation } : response;
    },
    () => {},
  );
  const tab = await scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  ).open(url);
  await tab.flows.save('run', [{ action: 'click', role: 'button', name: '查询' }]);
  changed = true;
  await expect(tab.flows.run('run', { allowWrite: true })).rejects.toThrow(
    'browser_flow_unavailable',
  );
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
});

test('link newTab refuses buttons, unavailable addresses and mixed click effects', async () => {
  const f = fixture({ value: null }, 'inspect');
  const t = await f.browser.open(url);
  await expect(t.getByRole('button').click({ newTab: true })).rejects.toThrow(
    'browser_api_arguments',
  );
  f.observation.elements[0]!.role = 'link';
  await expect(t.getByRole('link').click({ newTab: true, button: 'left' })).rejects.toThrow(
    'browser_api_arguments',
  );
  await expect(t.getByRole('link').click({ newTab: true })).rejects.toThrow(
    'browser_link_destination_unavailable',
  );
  expect(
    f.actions.filter((a) => ['open', 'click', 'modifiedClick'].includes(a.method)),
  ).toHaveLength(1);
});

test('one image authorizes a bounded pointer path, never a sequence of separate clicks', async () => {
  const f = fixture();
  const t = await f.browser.open(url);
  const input = {
    action: 'move',
    imageRef: 'image',
    from: { x: 8, y: 7 },
    to: { x: 100, y: 90 },
    durationMs: 120,
    steps: 4,
  };
  for (const bad of [
    { steps: 25 },
    { durationMs: -1 },
    { action: 'click' },
    { action: 'tap' },
    { to: undefined },
  ])
    await expect(t.pointer({ ...input, ...bad })).rejects.toThrow('browser_api_arguments');
  await t.pointer(input);
  expect(f.actions.filter((e) => e.method === 'pointer').map((e) => e.args)).toEqual([
    {
      page: 'private-page',
      args: [
        {
          imageRef: 'image',
          from: input.from,
          to: input.to,
          steps: 4,
          durationMs: 120,
          kind: 'move',
        },
      ],
    },
  ]);
});

test('waits carry bounded data and selection uses the observed option mode', async () => {
  const f = fixture({ url, title: 'Title' }, 'waitFor');
  const tab = await f.browser.open(url);
  await tab.getByTestId('query').waitFor({ state: 'attached', timeoutMs: 250 });
  expect(f.actions.at(-1)).toMatchObject({
    method: 'waitFor',
    args: {
      args: [
        { kind: 'element', state: 'attached', locator: { kind: 'data-testid', value: 'query' } },
        250,
      ],
    },
  });
  await tab.waitForLoadState('networkidle', 1500);
  expect(f.actions.at(-1)).toMatchObject({
    method: 'waitFor',
    args: { args: [{ kind: 'load', state: 'networkidle' }, 1500] },
  });
  await expect(tab.waitForLoadState('almostidle')).rejects.toThrow('browser_api_arguments');
  await expect(tab.waitForTimeout(0)).rejects.toThrow('browser_wait_timeout_invalid');
  f.observation.elements[0]!.role = 'combobox';
  await tab.getByLabel('查询').selectOption(['A', 'B'], { by: 'label' });
  expect(f.actions.at(-1)).toMatchObject({
    method: 'select',
    args: { args: ['internal-1', ['A', 'B'], 'label'] },
  });
  await expect(tab.getByLabel('查询').selectOption(['A', 'A'])).rejects.toThrow(
    'browser_api_arguments',
  );
  expect(f.actions.filter((a) => a.method === 'select')).toHaveLength(1);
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

test('complete text beyond the reference limit supports count and getText without authorizing a click', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  Object.assign(f.observation, {
    truncated: true,
    textComplete: true,
    snapshot: '- button "第240项：LAST"\n  - statictext "第240项：LAST"',
  });
  const last = tab.getByText('第240项', { exact: false });
  expect(await last.count()).toBe(1);
  expect(await last.getText()).toBe('第240项：LAST');
  await expect(last.click()).rejects.toThrow('browser_locator_incomplete');
  f.observation.snapshot += '\n- statictext "第240项：SECOND"';
  await expect(last.getText()).rejects.toThrow('browser_locator_ambiguous');
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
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
  await expect(f.browser.tabs.list({ url: 'https://example.test:invalid/' })).rejects.toThrow(
    'browser_tab_filter_invalid',
  );
  const filter = scriptFailure({ outcome: 'failed', content: 'browser_tab_filter_invalid' });
  expect(JSON.parse(filter.content)).toMatchObject({
    recoverable: true,
    actionExecuted: false,
    replayAllowed: false,
  });
  const refused = scriptFailure({ outcome: 'failed', content: 'browser_url_denied' });
  expect(JSON.parse(refused.content).recoverable).toBe(false);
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
    ['pointer', { action: 'swipe', imageRef: 'x', from: { x: 2, y: 3 } }],
    ['pointer', { action: 'tap', imageRef: 'x', from: { x: 2, y: 3 }, to: { x: 2, y: 5 } }],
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
  expect(JSON.parse(JSON.stringify(pending))).toEqual({ dialogs: [confirmDialog] });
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

test('pointer motion and touch target one image, with an endpoint only for a swipe', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  const from = { x: 7, y: 8 };
  for (const action of ['move', 'tap', 'swipe']) {
    const args = {
      imageRef: 'image-' + action,
      from,
      ...(action === 'swipe' ? { to: { x: 12, y: 54 } } : {}),
    };
    await tab.pointer({ action, ...args });
    expect(f.actions.at(-2)).toMatchObject({
      method: 'pointer',
      args: { args: [{ kind: action, ...args }] },
    });
    expect(f.actions.at(-1)?.method).toBe('snapshot');
  }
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
    [first, { ...first, waitUntil: 'javascript' }],
    [first, { ...first, timeoutMs: 300001 }],
    [first, { ...first, scope: { role: 'main', exact: false } }],
    [first, { ...first, depth: -1 }],
    [first, { ...first, compact: 0 }],
    [first, { url, observe: 'screenshot', scope: { role: 'main' } }],
    [first, { ...first, fullPage: true }],
    [first, { ...image, fullPage: 'false' }],
  ]) {
    await expect(f.browser.observePages(items)).rejects.toBeInstanceOf(BrowserScriptInputError);
  }
  const run = scriptDispatch(f.state, f.call, () => {}, { images: () => 3, interrupted: () => {} });
  await expect(run('observePages', { items: [image, image] })).rejects.toThrow(
    'browser_observation_image_limit',
  );
  expect(f.actions).toHaveLength(0);
});

test('load gates precede each observation and reject invalid waits before navigation', async () => {
  const f = fixture();
  await expect(f.browser.open(url, { timeoutMs: 0 })).rejects.toThrow(
    'browser_wait_timeout_invalid',
  );
  await expect(f.browser.windows.new(url, { waitUntil: 'idle' as 'load' })).rejects.toThrow(
    'browser_api_arguments',
  );
  expect(f.actions).toHaveLength(0);
  const tab = await f.browser.open(url, { timeoutMs: 111 });
  await tab.reload({ waitUntil: 'networkidle', timeoutMs: 456 });
  await tab.navigate(url, { waitUntil: 'domcontentloaded', timeoutMs: 999 });
  await expect(tab.back({ timeoutMs: 1.2 })).rejects.toThrow('browser_wait_timeout_invalid');
  expect(f.actions.some((a) => a.method === 'back')).toBe(false);
  const actions = f.actions.filter((a) => a.method !== 'pages');
  expect(actions.map((a) => a.method)).toEqual([
    'open',
    'waitFor',
    'snapshot',
    'reload',
    'waitFor',
    'snapshot',
    'navigate',
    'waitFor',
    'snapshot',
  ]);
  expect(actions[4]?.args).toEqual({
    page: 'private-page',
    args: [{ kind: 'load', state: 'networkidle' }, 456],
  });
});

test('scoped reads and URL comparisons keep text and structure separate from live targets', async () => {
  const f = fixture({}, 'navigate');
  const tab = await f.browser.open(url);
  const scope = { role: 'list' };
  expect(await tab.read({ scope, filter: '杭州' })).toMatchObject({ text: '杭州' });
  await expect(tab.snapshot({ maxLinks: 5 })).rejects.toThrow('browser_api_arguments');
  await expect(tab.snapshot({ maxLinks: 33, includeUrls: true })).rejects.toThrow(
    'browser_api_arguments',
  );
  const compared = await f.browser.diffURL(url, url, {
    waitUntil: 'load',
    scope,
    compact: true,
    depth: 2,
  });
  expect(compared).toMatchObject({ compared: true, added: [], removed: [] });
  expect(f.actions.filter((a) => a.method === 'waitFor')).toHaveLength(2);
  const tree = await f.browser.observePages([{ url, observe: 'text', compact: true }]);
  expect(JSON.stringify(tree)).toContain('查询');
  expect(JSON.stringify(tree)).not.toContain('ref=');
  const missing = await f.browser.diffURL(url, url, { scope: { role: 'main' } });
  expect(missing).toMatchObject({
    compared: false,
    status: 'stopped',
    items: [{ reason: 'browser_locator_not_found' }, { status: 'not_run' }],
  });
});

test('URL-aware snapshot diffs ignore alias churn and keep link changes and incomplete results distinct', async () => {
  const reply = { value: url + 'report' };
  const f = fixture(reply, 'inspect');
  f.observation.snapshot = '- link "Read" [ref=e1]';
  f.observation.elements[0]!.role = 'link';
  const t = await f.browser.open(url);
  const opts = { includeUrls: true };
  const before = (await t.snapshot(opts)) as { snapshot: string };
  expect(await t.diffSnapshot(before, opts)).toMatchObject({ added: [], removed: [] });
  reply.value = url + 'other';
  expect(await t.diffSnapshot(before, opts)).toMatchObject({
    added: ['- link "Read" "' + url + 'other"'],
    removed: ['- link "Read" "' + url + 'report"'],
  });
  await expect(t.diffSnapshot(before.snapshot, opts)).rejects.toThrow('browser_locator_incomplete');
});
test('WebMCP discovery filters visible names and does not promote a non-invocable hint', async () => {
  const f = fixture(
    {
      value: {
        invocable: true,
        tools: [
          { name: 'sample', invocable: true },
          { name: 'search', invocable: false },
        ],
      },
    },
    'webMcpList',
  );
  const t = await f.browser.open(url);
  expect(await t.webMCP.list({ tool: 'search' })).toEqual({
    invocable: false,
    tools: [{ name: 'search', invocable: false }],
  });
  await expect(t.webMCP.list({ tool: '*' })).rejects.toThrow('browser_api_arguments');
});

test('scoped snapshots retain only their subtree and delta ignores ref churn on one document', async () => {
  const f = fixture({ value: url + 'report.txt' }, 'inspect');
  const tab = await f.browser.open(url);
  f.observation.snapshot =
    '- main "Orders"\n  - statictext "Pending"\n  - link "Read" [ref=e2]\n- button "查询" [ref=e1]';
  f.observation.elements.push({ ref: 'internal-2', backendRef: '@e2', role: 'link', name: 'Read' });
  const options = { scope: { role: 'main', name: 'Orders' }, includeUrls: true, delta: true };
  const first = (await tab.snapshot(options)) as {
    delta: null;
    text: string;
    elements: { ref: string }[];
  };
  expect(first.delta).toBeNull();
  expect(first.text).toBe('Pending');
  expect(first.elements).toHaveLength(1);
  expect(first).toMatchObject({
    urls: [{ ref: first.elements[0]!.ref, url: url + 'report.txt' }],
    urlsIncomplete: false,
  });
  expect(f.actions.filter((a) => a.method === 'inspect')).toEqual([
    {
      method: 'inspect',
      args: { page: 'private-page', args: ['internal-2', 'getAttribute', 'href'] },
    },
  ]);
  f.observation.snapshot = f.observation.snapshot.replace('Pending', 'Ready');
  expect(await tab.snapshot(options)).toMatchObject({
    delta: { start: 1, removed: ['  - statictext "Pending"'], added: ['  - statictext "Ready"'] },
  });
  await expect(tab.click(first.elements[0]!.ref)).rejects.toThrow('browser_stale_element');
  expect(await tab.snapshot({ ...options, depth: 0 })).toMatchObject({
    elements: [],
    delta: null,
    snapshot: '- main "Orders"',
  });
  await expect(tab.snapshot({ scope: { role: 'list' } })).rejects.toThrow(
    'browser_locator_not_found',
  );
  f.observation.snapshot += '\n- main "Orders"';
  await expect(tab.snapshot(options)).rejects.toThrow('browser_locator_ambiguous');
  f.observation.truncated = true;
  await expect(tab.snapshot(options)).rejects.toThrow('browser_locator_incomplete');
});

test('bound keyboard, button, container scroll and wheel options cannot inject an unobserved ref', async () => {
  const f = fixture({ value: ['e3'] }, 'locate');
  f.observation.elements.push({
    ref: 'private-focus',
    backendRef: '@e3',
    name: 'Destination',
    role: 'textbox',
  });
  f.observation.snapshot += '\n- textbox "Destination" [ref=e3]';
  const t = await f.browser.open(url);
  await t.keyboard.type('abc', { delayMs: 40 });
  expect(f.actions.at(-1)).toEqual({
    method: 'keyboard',
    args: { page: 'private-page', args: ['private-focus', 'abc', 'type', 40] },
  });
  await t.keyboard.insertText('west');
  expect(f.actions.at(-1)?.args).toMatchObject({ args: ['private-focus', 'west', 'insert'] });
  const btn = t.getByRole('button', { name: '查询' });
  await btn.click({ button: 'right', modifiers: ['Control', 'Shift'] });
  expect(f.actions.at(-1)).toMatchObject({
    method: 'modifiedClick',
    args: { args: ['internal-1', 'right', ['Control', 'Shift']] },
  });
  await btn.scroll('left', 45);
  expect(f.actions.at(-1)).toMatchObject({
    method: 'elementScroll',
    args: { args: ['internal-1', 'left', 45] },
  });
  await t.wheel(24, -40);
  expect(f.actions.at(-1)).toMatchObject({ method: 'wheel', args: { args: [24, -40] } });
  await expect(t.wheel(0, 0)).rejects.toThrow('browser_scroll_arguments');
  await expect(t.keyboard.type('a'.repeat(257))).rejects.toThrow('browser_api_arguments');
  await expect(btn.click({ modifiers: ['Alt', 'Alt'] })).rejects.toThrow('browser_api_arguments');
  await expect(t.dialog('pending', 'dismiss', 'new')).rejects.toThrow('browser_api_arguments');
  expect(f.actions.filter((a) => a.method === 'modifiedClick')).toHaveLength(1);
  const foreign = fixture({ value: ['e1'] }, 'locate');
  await expect((await foreign.browser.open(url)).keyboard.insertText('word')).rejects.toThrow(
    'browser_focus_required',
  );
  expect(foreign.actions.some((a) => a.method === 'keyboard')).toBe(false);
});

test('a flow binds to this original page and document, needs explicit writes and never records field values', async () => {
  const f = fixture();
  const t = await f.browser.open(url);
  const recipe = [
    { action: 'count', role: 'button', name: '查询' },
    { action: 'click', role: 'button', name: '查询' },
  ];
  expect(await t.flows.save('search', recipe)).toEqual({ name: 'search', writes: true, steps: 2 });
  expect(await t.flows.steps('search')).toEqual(recipe);
  expect(await t.flows.list()).toEqual([{ name: 'search', writes: true, steps: 2 }]);
  await expect(t.flows.save('search', recipe)).rejects.toThrow('browser_flow_name_unavailable');
  await expect(
    t.flows.save('unsafe', [{ action: 'fill', label: 'password', value: 'data' }]),
  ).rejects.toThrow('browser_flow_arguments_invalid');
  await expect(t.flows.save('nested', [{ action: 'flowRun', label: 'other' }])).rejects.toThrow(
    'browser_flow_arguments_invalid',
  );
  await expect(t.flows.run('search')).rejects.toThrow('browser_flow_write_required');
  await expect(
    t.flows.run('search', { allowWrite: true, fields: { other: 'unexpected' } }),
  ).rejects.toThrow('browser_flow_arguments_invalid');
  expect(f.actions.some((a) => a.method === 'click')).toBe(false);
  expect(await t.flows.run('search', { allowWrite: true })).toMatchObject({
    completed: true,
    results: [
      { action: 'count', value: 1 },
      { action: 'click', value: null },
    ],
  });
  f.observation.url = url + 'changed';
  expect(await t.flows.list()).toEqual([]);
  await expect(t.flows.run('search', { allowWrite: true })).rejects.toThrow(
    'browser_flow_unavailable',
  );
  expect(f.actions.filter((a) => a.method === 'click')).toHaveLength(1);
});

test('unexpected selection and capture options cannot silently widen the target', async () => {
  const f = fixture();
  const tab = await f.browser.open(url);
  const size = f.actions.length;
  for (const invoke of [
    () => tab.screenshot({ path: 'out.png' } as never),
    () => Reflect.apply(tab.getByLabel('File').upload, null, ['C:/sample.txt']),
    () => tab.getByRole('link').download({ url } as never),
    () => tab.snapshot({ frame: 'hidden' } as never),
    () => tab.snapshot({ scope: { selector: 'body' } as never }),
    () => tab.getByRole('button', { index: 0 } as never),
    () => tab.getByLabel('name').waitFor({ timeout: 5 } as never),
    () => tab.getByLabel('name').selectOption({ label: 'A' }, { by: 'value' }),
  ])
    expect(invoke).toThrow('browser_api_arguments');
  expect(f.actions).toHaveLength(size);
});

test('transfer handlers consume the selected ref once and resume the same download without input', async () => {
  const f = fixture({ downloadId: 'd1', completed: false }, 'download');
  const tab = await f.browser.open(url);
  const view = (await tab.snapshot()) as { elements: { ref: string }[] };
  const ref = view.elements[0]!.ref;
  expect(await tab.download(ref, { timeoutMs: 100 })).toEqual({
    downloadId: 'd1',
    completed: false,
  });
  expect(f.actions.at(-1)).toEqual({
    method: 'download',
    args: { page: 'private-page', args: ['internal-1', 100] },
  });
  await expect(tab.upload(ref)).rejects.toThrow('browser_stale_element');
  await expect(tab.waitForDownload('d1', 20001)).rejects.toThrow('browser_api_arguments');
  await tab.waitForDownload('d1', 2000);
  expect(f.actions.at(-1)).toEqual({
    method: 'waitForDownload',
    args: { page: 'private-page', args: ['d1', 2000] },
  });
  expect(f.actions.filter((a) => a.method === 'download')).toHaveLength(1);
  expect(await tab.getByRole('button', { name: '查询' }).upload()).toEqual({ selected: true });
  expect(f.actions.at(-1)).toEqual({
    method: 'upload',
    args: { page: 'private-page', args: ['internal-1'] },
  });
});

test('keyboard press uses original key validation and discovered frame refs remain read handles', async () => {
  const ref = 'frame-00000000-0000-4000-8000-000000000001';
  const f = fixture({ value: { token: 'pinned', url, snapshot: '- heading "Details"' } }, 'frame');
  const tab = await f.browser.open(url);
  await tab.keyboard.press('ArrowDown');
  expect(f.actions.some((x) => x.method === 'press')).toBe(true);
  await expect(tab.keyboard.press('invalid-key')).rejects.toThrow();
  Object.assign(f.observation, { frames: [{ ref }] });
  expect(await tab.frames()).toEqual([{ ref }]);
  const child = await tab.frame({ ref });
  expect(child.url).toBe(url);
  await expect(tab.frame({ ref: 'e1' })).rejects.toThrow();
});
test('frame timeout never falls back to top-level text or submits input', async () => {
  const f = fixture(
    { value: { token: 'bound', url, snapshot: '- statictext "Pending"' } },
    'frame',
  );
  const dispatch = scriptDispatch(
    f.state,
    async (method, args) => {
      const result = await f.call(method, args);
      if (method !== 'waitFor') return result;
      await Bun.sleep(25);
      return { url };
    },
    () => {},
  );
  const browser = scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  );
  const child = await (await browser.open(url)).frame({ name: 'form' });
  f.actions.length = 0;
  await expect(child.waitForText('杭州', 15)).rejects.toThrow('browser_wait_failed');
  expect(f.actions.some((x) => ['frameInput', 'click', 'snapshot'].includes(x.method))).toBe(false);
});
test('frame waits observe only the original document and stop on replacement or user action', async () => {
  const value = { token: 'bound', url, snapshot: '- button "Receipt"', userAction: '' };
  const f = fixture({ value }, 'frame');
  const dispatch = scriptDispatch(
    f.state,
    async (method, args) => {
      const result = await f.call(method, args);
      if (method === 'waitFor') {
        value.snapshot = '- statictext "Receipt P72"';
        return { url };
      }
      return result;
    },
    () => {},
  );
  const browser = scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  );
  const child = await (await browser.open(url)).frame({ name: 'form' });
  await expect(child.waitForText('Receipt', 30001)).rejects.toThrow('browser_wait_timeout_invalid');
  expect(await child.waitForText('Receipt')).toBe('Receipt P72');
  expect(
    f.actions
      .filter((x) => x.method === 'frame')
      .slice(1)
      .map((x) => x.args),
  ).toEqual(Array(2).fill({ page: 'private-page', args: [{ token: 'bound' }] }));
  value.token = 'replacement';
  await expect(child.waitForText('Receipt')).rejects.toThrow('browser_observation_stale');
  value.token = 'bound';
  value.userAction = 'challenge';
  await expect(child.waitForText('Receipt')).rejects.toThrow('browser_user_action_required');
  expect(f.actions.filter((x) => x.method === 'waitFor')).toHaveLength(1);
  expect(f.actions.some((x) => x.method === 'frameInput')).toBe(false);
});
test('requested child snapshot settles late static text without replay and supports chained reads', async () => {
  const f = fixture();
  let reads = 0,
    clicks = 0;
  const dispatch = scriptDispatch(
    f.state,
    async (method, args) => {
      const reply = await f.call(method, args);
      if (method === 'frame')
        return {
          value: {
            token: 'frame1',
            url,
            snapshot: ++reads < 5 ? '- statictext "Pending"' : '- statictext "Ticket ready"',
          },
        };
      if (method === 'frameInput') {
        clicks++;
        return { inputDispatched: true };
      }
      if (method === 'waitFor') return { url };
      return reply;
    },
    () => {},
  );
  const tab = await scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  ).open(url);
  const child = await tab.frame({ name: 'choice' });
  await child.getByRole('button', { name: 'Request' }).click();
  expect((await child.snapshot()).text).toBe('Ticket ready');
  expect(clicks).toBe(1);
  expect(f.actions.filter((op) => op.method === 'waitFor')).toHaveLength(3);
  expect((await (tab.frame({ name: 'choice' }) as unknown as typeof child).snapshot()).text).toBe(
    'Ticket ready',
  );
});
test('a stopped environment allows observation only after verified reads on an active task', () => {
  const check = (extra: Record<string, Json> = {}) =>
    JSON.parse(
      scriptFailure({
        outcome: 'failed',
        content: 'browser_execution_failed',
        details: {
          executorStopped: true,
          browserTask: { phase: 'active' },
          operations: [],
          ...extra,
        },
      }).content,
    );
  expect(check()).toMatchObject({ recoverable: true, replayAllowed: false, actionExecuted: false });
  expect(
    check({ operations: [{ definitionId: 'browser.snapshot', outcome: 'succeeded' }] }).recoverable,
  ).toBe(true);
  expect(
    check({ operations: [{ definitionId: 'browser.snapshot', outcome: 'pending' }] }).recoverable,
  ).toBe(false);
  const cases: Record<string, Json>[] = [
    { executorStopped: false },
    { browserTask: { phase: 'handoff' } },
    { releaseConfirmed: true },
    { operations: null },
    { operations: [{ definitionId: 'browser.click', outcome: 'succeeded' }] },
  ];
  for (const extra of cases) expect(check(extra).recoverable).toBe(false);
});
test('invalid child reads allow fresh observation only with a read-only host history', () => {
  const invalid = { definitionId: 'browser.control', action: 'frameRead', outcome: 'failed' };
  const prior = { definitionId: 'browser.control', action: 'frame', outcome: 'succeeded' };
  const result = (operations: Json[], released = false) =>
    JSON.parse(
      scriptFailure({
        outcome: 'failed',
        content: 'browser_control_arguments_invalid',
        details: { operations, releaseConfirmed: released, browserTask: { phase: 'handoff' } },
      }).content,
    );
  expect(result([prior, invalid])).toMatchObject({
    recoverable: true,
    actionExecuted: false,
    replayAllowed: false,
  });
  expect(result([prior, invalid], true).recoverable).toBe(false);
  for (const action of ['frameInput', 'navigate', 'unknown'])
    expect(result([{ ...prior, action }, invalid]).recoverable).toBe(false);
  expect(result([{ ...prior, outcome: 'pending' }, invalid]).recoverable).toBe(false);
  expect(result([{ ...invalid, action: 'frameInput' }]).recoverable).toBe(false);
});
test('only a proven preflight image refusal is recoverable as a stale image', () => {
  const result = scriptFailure({
    outcome: 'failed',
    content: 'Permission denied',
    details: {
      original: {
        adapterAttempted: false,
        reason: 'browser_image_stale',
        code: 'permission_denied',
      },
      operations: [],
    },
  });
  expect(JSON.parse(result.content)).toMatchObject({
    error: 'browser_image_stale',
    recoverable: true,
    replayAllowed: false,
  });
});
test('frame locators keep their document token, require a named input and retire main refs', async () => {
  const f = fixture(
    { value: { token: 'child-1', url: url + 'child', snapshot: '- textbox "City"' } },
    'frame',
  );
  const tab = await f.browser.open(url);
  const view = (await tab.snapshot()) as { elements: { ref: string }[] };
  const child = await tab.frame({ name: 'details' });
  await expect(child.getByRole('button').click()).rejects.toThrow('browser_api_arguments');
  expect(f.actions.some((a) => a.method === 'frameInput')).toBe(false);
  await child.getByLabel('City').fill('Hangzhou');
  expect(f.actions.at(-1)).toMatchObject({
    method: 'frameInput',
    args: {
      args: ['child-1', { kind: 'label', value: 'City' }, { action: 'fill', value: 'Hangzhou' }],
    },
  });
  await expect(child.main().click(view.elements[0]!.ref)).rejects.toThrow('browser_stale_element');
});

test('only a checked generation can produce labeled, complete or JPEG page evidence', async () => {
  const f = fixture({ evidenceOnly: true }, 'pageImage');
  const tab = await f.browser.open(url);
  for (const options of [
    { fullPage: true, annotate: true },
    { format: 'jpeg', quality: 101 },
    { quality: 80 },
    { annotate: true, clip: { x: 0, y: 0, width: 1, height: 1 } },
  ] as const)
    await expect(tab.screenshot(options)).rejects.toThrow('browser_api_arguments');
  expect(f.actions.some((a) => a.method === 'pageImage')).toBe(false);
  expect(await tab.screenshot({ annotate: true, format: 'jpeg', quality: 84 })).toEqual({
    evidenceOnly: true,
  });
  expect(f.actions.at(-1)).toEqual({
    method: 'pageImage',
    args: {
      page: 'private-page',
      args: [{ kind: 'annotated', format: 'jpeg', quality: 84, navigation: 1 }],
    },
  });
  f.observation.truncated = true;
  await expect(tab.screenshot({ fullPage: true })).rejects.toThrow('browser_locator_incomplete');
  expect(f.actions.filter((a) => a.method === 'pageImage')).toHaveLength(1);
});

test('a single control capture uses only an observed element on the current page', async () => {
  const f = fixture({ evidenceOnly: true }, 'pageImage');
  const tab = await f.browser.open(url);
  const label = tab.getByRole('button', { name: '查询' });
  expect(() => label.screenshot({ path: 'out.png' })).toThrow('browser_api_arguments');
  expect(await label.screenshot()).toEqual({ evidenceOnly: true });
  expect(f.actions.at(-1)).toEqual({
    method: 'pageImage',
    args: {
      page: 'private-page',
      args: [{ kind: 'element', format: 'png', navigation: 1 }, 'internal-1'],
    },
  });
  f.observation.truncated = true;
  await expect(label.screenshot()).rejects.toThrow('browser_locator_incomplete');
  expect(f.actions.filter((a) => a.method === 'pageImage')).toHaveLength(1);
});

test('URL comparison consumes only two complete authorized observations and preserves any stop', async () => {
  const items = [
    { text: 'first\nold\nlast', finalUrl: url, status: 'completed', truncated: false },
    { text: 'first\nnew\nlast', finalUrl: url + 'next', status: 'completed', truncated: false },
  ];
  const browser = scriptBrowser(async (method, params) => {
    expect(method).toBe('observePages');
    expect(params).toEqual({
      items: [
        { url, observe: 'text' },
        { url: url + 'next', observe: 'text' },
      ],
    });
    return { items, status: 'completed' };
  });
  expect(await browser.diffURL(url, url + 'next')).toMatchObject({
    compared: true,
    start: 1,
    added: ['new'],
    removed: ['old'],
  });
  items[0]!.truncated = true;
  expect(await browser.diffURL(url, url + 'next')).toMatchObject({ compared: false, items });
  const f = fixture();
  f.observation.snapshot = '- statictext "短信验证码"';
  expect(await f.browser.diffURL(url, url + 'next')).toMatchObject({
    status: 'stopped',
    compared: false,
  });
  expect(f.actions.filter((a) => a.method === 'open')).toHaveLength(1);
  await expect(f.browser.open(url + 'next')).rejects.toThrow('browser_observation_stopped');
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

test('a declined close never erases an earlier effect or turns an unknown close into a refusal', () => {
  const close = { definitionId: 'browser.control', action: 'closeTab', outcome: 'failed' };
  const result = (operations: Json[], content = 'browser_tab_close_cancelled') =>
    JSON.parse(scriptFailure({ outcome: 'failed', content, details: { operations } }).content);
  expect(result([close])).toMatchObject({ actionExecuted: false, replayAllowed: false });
  expect(result([{ definitionId: 'browser.click', outcome: 'succeeded' }, close])).toMatchObject({
    actionExecuted: true,
    confirmedInputs: ['click'],
  });
  expect(result([close], 'browser_tab_close_unconfirmed').actionExecuted).toBe('unknown');
  expect(result([{ ...close, outcome: 'outcome_unknown' }]).actionExecuted).toBe('unknown');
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
