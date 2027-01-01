import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { AccessibleDocument } from '../../src/browser-script/accessibility';
import { operateElement, type SendCommand } from '../../src/browser-script/inputs';

const page = { url: 'https://option.invalid/', title: 'Form', navigation: 1 };
function ax(owner = 1, multiple = false) {
  return {
    nodes: [
      { nodeId: 'root', role: { value: 'RootWebArea' }, childIds: ['select'] },
      {
        nodeId: 'select',
        backendDOMNodeId: owner,
        role: { value: multiple ? 'listbox' : 'combobox' },
        properties: [{ name: 'multiselectable', value: { value: multiple } }],
        childIds: ['popup'],
      },
      { nodeId: 'popup', role: { value: 'MenuListPopup' }, childIds: ['group'] },
      { nodeId: 'group', role: { value: 'group' }, childIds: ['wrap'] },
      { nodeId: 'wrap', ignored: true, childIds: ['option'] },
      {
        nodeId: 'option',
        backendDOMNodeId: 2,
        name: { value: 'Train' },
        role: { value: 'option' },
      },
    ],
  };
}
function fixture() {
  const { window } = new JSDOM(
    '<select><option selected>Car</option><optgroup label="Group"><option value="">Train</option></optgroup></select><select><option>Bus</option></select>',
    { runScripts: 'outside-only' },
  );
  const doc = window.document;
  const [owner, other] = Array.from(doc.querySelectorAll('select')) as [
    HTMLSelectElement,
    HTMLSelectElement,
  ];
  const option = owner.options[1]!;
  const objects = new Map([
    ['1', owner as Element],
    ['2', option as Element],
  ]);
  owner.checkVisibility = () => true;
  owner.getBoundingClientRect = () => new window.DOMRect(10, 20, 100, 20);
  owner.scrollIntoView = () => {};
  doc.elementFromPoint = () => owner;
  const events: string[] = [];
  for (const type of ['input', 'change'])
    doc.addEventListener(type, (event) => {
      events.push(event.target === owner ? type : 'wrong');
    });
  const observed = new AccessibleDocument();
  const view = observed.observe(ax(), page);
  const node = observed.target('@e2', 1);
  const send: SendCommand = async (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'DOM.resolveNode') return { object: { objectId: String(params.backendNodeId) } };
    if (method === 'Runtime.releaseObject') return {};
    if (method !== 'Runtime.callFunctionOn') throw Error('unexpected mouse or keyboard input');
    const args = (params.arguments as { objectId?: string; value?: unknown }[]).map((arg) =>
      arg.objectId ? objects.get(arg.objectId) : arg.value,
    );
    const fn = window.Function(`return (${params.functionDeclaration})`)();
    return { result: { value: fn.apply(objects.get(String(params.objectId)), args) } };
  };
  return {
    owner,
    other,
    option,
    doc,
    node,
    observed,
    view,
    events,
    send,
    click: () => operateElement(send, node, { action: 'click' }),
  };
}

test('native option click follows private AX ownership and emits one change pair, including empty values', async () => {
  const f = fixture();
  expect(f.view.refs.e2).toEqual({ role: 'option', name: 'Train' });
  expect(f.node.optionOwner?.backendNodeId).toBe(1);
  expect(await f.click()).toEqual({ sent: true });
  expect(f.owner.value).toBe('');
  expect(await f.click()).toEqual({ sent: false });
  expect(f.events).toEqual(['input', 'change']);
  f.observed.observe(ax(3), page);
  expect(() => f.observed.target('@e2', 1)).toThrow('browser_stale_element');
});

test('disabled, covered, reparented, ambiguous or multiple options never redirect a click', async () => {
  for (const mode of [
    'disabled',
    'group',
    'owner',
    'hidden',
    'cover',
    'duplicate',
    'moved',
    'multiple',
    'renamed',
    'changed',
    'removed',
    'no-owner',
  ]) {
    const f = fixture();
    if (mode === 'disabled') f.option.disabled = true;
    if (mode === 'group') f.option.parentElement!.setAttribute('disabled', '');
    if (mode === 'owner') f.owner.disabled = true;
    if (mode === 'hidden') f.option.hidden = true;
    if (mode === 'cover') f.doc.elementFromPoint = () => f.other;
    if (mode === 'duplicate') f.owner.appendChild(f.option.cloneNode(true));
    if (mode === 'moved') f.other.appendChild(f.option);
    if (mode === 'multiple') f.owner.multiple = true;
    if (mode === 'renamed') f.option.label = 'Other';
    if (mode === 'changed')
      f.owner.scrollIntoView = () => {
        f.option.value = 'different';
      };
    if (mode === 'removed') f.option.remove();
    if (mode === 'no-owner') delete f.node.optionOwner;
    await expect(f.click()).rejects.toMatchObject({ dispatched: false });
    expect(f.events).toEqual([]);
    expect(f.owner.value).toBe('Car');
    expect(f.other.value).toBe('Bus');
  }
});

test('native option activation never consumes a modified click or a cancelled preflight', async () => {
  const f = fixture();
  await expect(
    operateElement(f.send, f.node, { action: 'click', modifiers: ['Control'] }),
  ).rejects.toMatchObject({ dispatched: false });
  const controller = new AbortController();
  controller.abort(Error('cancelled'));
  await expect(
    operateElement(f.send, f.node, { action: 'click' }, undefined, {
      signal: controller.signal,
      cancelTouch: async () => {},
    }),
  ).rejects.toThrow('cancelled');
  expect(f.events).toEqual([]);
});

test('a page reverting or replacing the selected option after dispatch stops with unknown outcome', async () => {
  for (const type of ['input', 'change']) {
    const f = fixture();
    f.owner.addEventListener(type, () => {
      if (type === 'input') f.owner.selectedIndex = 0;
      else f.option.replaceWith(f.option.cloneNode(true));
    });
    await expect(f.click()).rejects.toMatchObject({
      dispatched: true,
      message: 'browser_action_interrupted',
    });
    expect(f.events).toEqual(type === 'input' ? ['input'] : ['input', 'change']);
  }
});
