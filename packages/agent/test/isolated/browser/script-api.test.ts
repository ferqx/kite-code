import { expect, test } from 'bun:test';
import type { Json } from '../../../src/extensions';
import { scriptBrowser, scriptCells } from '../../../src/tools/browser/executor/script-browser';
import { BrowserScriptInputError, scriptDispatch } from '../../../src/tools/browser/script-api';
import type { StructuredBrowserState } from '../../../src/tools/browser/structured';

const url = 'https://example.test/';
function fixture() {
  const state: StructuredBrowserState = {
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
    if (method === 'snapshot') return observation;
    return null;
  };
  const dispatch = scriptDispatch(state, call, (value) => finished.push(value));
  const browser = scriptBrowser((method, args) =>
    dispatch(method, JSON.parse(JSON.stringify(args))),
  );
  return { state, actions, dispatch, browser, finished, observation };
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
  await expect(f.browser.finish({ result: '字'.repeat(6000) })).rejects.toThrow(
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
  const scriptSource = scriptCells();
  const plain =
    'const tab = await browser.open("https://example.test/"); const fn=()=>{return tab.id}';
  expect(scriptSource(plain)).toBe(plain);
  expect(scriptSource('await tab.snapshot()')).toBe('await tab.snapshot()');
  expect(scriptSource('const inner = () => {const tab = 2;return tab}')).toBe(
    'const inner = () => {const tab = 2;return tab}',
  );
  const repeated = 'const tab = await browser.tabs.select(id); await tab.snapshot()';
  expect(scriptSource(repeated)).toBe(`await (async () => {\n${repeated}\n})()`);
  expect(scriptSource('var i=1')).toBe('var i=1');
  expect(scriptSource('var i=2')).toBe('var i=2');
  const body =
    'const first = await browser.open("https://example.test/"); return await browser.finish({result:first.id});';
  expect(scriptSource(body)).toBe(`await (async () => {\n${body}\n})()`);
});
