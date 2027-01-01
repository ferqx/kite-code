import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import type { SendCommand } from '../../src/browser-script/inputs';
import { inspectElement } from '../../src/browser-script/inspect';
import { keyboardInput } from '../../src/browser-script/keyboard-input';

function fixture() {
  const { window } = new JSDOM('<input id="first"><input id="second">', {
    runScripts: 'outside-only',
  });
  const doc = window.document;
  const field = doc.querySelector('input')!;
  const other = doc.querySelectorAll('input')[1]!;
  field.focus();
  doc.elementFromPoint = () => field;
  const events: string[] = [];
  for (const el of [field, other])
    for (const name of ['keydown', 'keyup'])
      el.addEventListener(name, (event) => {
        const key = event as KeyboardEvent;
        events.push([el.id, key.type, key.key, String(key.isTrusted)].join('/'));
      });
  doc.execCommand = (_command, _ui, value) => {
    if (doc.activeElement !== field) throw Error('wrong recipient');
    field.setRangeText(value!, field.selectionStart!, field.selectionEnd!, 'end');
    return true;
  };
  let binding: unknown;
  let beforeEdit = () => {};
  const send: SendCommand = async (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'DOM.resolveNode') return { object: { objectId: 'field' } };
    if (method === 'Runtime.releaseObject') return {};
    if (method !== 'Runtime.callFunctionOn') throw Error('Unexpected unbound input');
    const fn = window.Function(`return (${params.functionDeclaration})`)();
    const args = (params.arguments as { value: unknown }[]).map((a) => a.value);
    if (args[0] === 'type') beforeEdit();
    const value = fn.apply(params.objectId === 'field' ? field : binding, args);
    if (params.returnByValue === false && value) {
      binding = value;
      return { result: { objectId: 'session' } };
    }
    return { result: { value } };
  };
  const node = { backendNodeId: 1, navigation: 1, role: 'textbox', name: 'City', disabled: false };
  const type = () =>
    keyboardInput(
      send,
      node,
      { action: 'keyboard', mode: 'type', value: 'ab' },
      new AbortController().signal,
    );
  const attr = (name: string) => inspectElement(send, node, 'getAttribute', name);
  return {
    field,
    other,
    events,
    type,
    attr,
    styles: () => inspectElement(send, node, 'getStyles'),
    before: (fn: () => void) => {
      beforeEdit = fn;
    },
  };
}

test('a focus change between validation and delivery leaks no raw character event', async () => {
  const f = fixture();
  f.before(() => f.other.focus());
  await expect(f.type()).rejects.toMatchObject({ dispatched: false });
  expect(f.events).toEqual([]);
  expect(f.other.value).toBe('');
});
test('the original control can cancel a character, move focus or remove itself without sending the next character elsewhere', async () => {
  for (const mode of ['cancel', 'replace', 'redirect', 'success']) {
    const f = fixture();
    f.field.onkeydown = (e) => {
      if (mode === 'cancel') e.preventDefault();
      if (mode === 'redirect') f.other.focus();
      if (mode === 'replace') {
        const replacement = f.field.cloneNode() as HTMLInputElement;
        replacement.onkeydown = () => {
          f.events.push('replacement');
        };
        f.field.replaceWith(replacement);
        replacement.focus();
      }
    };
    if (mode === 'success') await f.type();
    else await expect(f.type()).rejects.toMatchObject({ dispatched: true });
    expect(f.other.value).toBe('');
    expect(f.field.value).toBe(mode === 'success' ? 'ab' : '');
    expect(f.events).toEqual([
      'first/keydown/a/false',
      ...(['success', 'cancel'].includes(mode) ? ['first/keyup/a/false'] : []),
      ...(mode === 'success' ? ['first/keydown/b/false', 'first/keyup/b/false'] : []),
    ]);
  }
});
test('bounded semantic attributes and layout properties exclude sensitive or unstructured content', async () => {
  const f = fixture();
  f.field.className = 'search-field compact';
  f.field.setAttribute('aria-current', 'page');
  f.field.setAttribute('aria-level', '2');
  f.field.style.cssText = 'padding:8px;background-image:url(https://other.invalid/private)';
  expect(await f.attr('class')).toBe('search-field compact');
  expect(await f.attr('aria-current')).toBe('page');
  expect(await f.attr('aria-level')).toBe('2');
  const styles = await f.styles();
  expect(styles).toMatchObject({ paddingLeft: '8px' });
  expect(JSON.stringify(styles)).not.toContain('other.invalid');
  for (const attribute of ['value', 'style', 'onclick', 'aria-valuetext'])
    await expect(f.attr(attribute)).rejects.toThrow('browser_control_arguments_invalid');
  for (const [attribute, value] of [
    ['class', 'session-token'],
    ['class', 'A'.repeat(260)],
    ['aria-current', 'private'],
    ['aria-level', 'https://other.invalid/'],
  ] as const) {
    f.field.setAttribute(attribute, value);
    await expect(f.attr(attribute)).rejects.toThrow('browser_property_not_applicable');
  }
});
