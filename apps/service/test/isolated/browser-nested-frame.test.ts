import { expect, test } from 'bun:test';
import type { Json } from '@kite-ai/agent/extensions';
import { createPageDriver } from '../../src/browser-script/page-driver';

function nested() {
  const origin = 'https://nested.invalid';
  const top = { id: 'root', url: `${origin}/`, securityOrigin: origin, loaderId: 'root-loader' };
  const outer = {
    id: 'outer',
    name: 'box',
    url: `${origin}/box`,
    securityOrigin: origin,
    loaderId: 'outer-loader',
    parentId: top.id,
  };
  const inner = {
    id: 'inner',
    name: 'box',
    url: `${origin}/details`,
    securityOrigin: origin,
    loaderId: 'inner-loader',
    parentId: outer.id,
  };
  const siblings = [{ frame: inner }];
  const tree = { frame: top, childFrames: [{ frame: outer, childFrames: siblings }] };
  const control = { challenge: false, readInner: () => {} };
  const calls: string[] = [];
  const driver = createPageDriver({
    async read() {
      return { url: top.url, title: 'Main', navigation: 3 };
    },
    async send(method, params, signal, navigation) {
      signal.throwIfAborted();
      expect(navigation).toBe(3);
      if (method === 'Page.getFrameTree') return { frameTree: structuredClone(tree) };
      expect(method).toBe('Accessibility.getFullAXTree');
      const id = String(params.frameId ?? 'root');
      calls.push(id);
      if (id === inner.id) control.readInner();
      const heading = control.challenge && id === outer.id ? '请完成安全验证' : 'Safe';
      return {
        nodes: [
          {
            nodeId: 'root',
            frameId: id,
            role: { value: 'RootWebArea' },
            childIds: ['heading', 'button'],
          },
          {
            nodeId: 'heading',
            role: { value: 'heading' },
            name: { value: heading },
            properties: [{ name: 'level', value: { value: 1 } }],
          },
          {
            nodeId: 'button',
            role: { value: 'button' },
            name: { value: id === inner.id ? '' : 'Parent' },
            backendDOMNodeId: 3,
          },
        ],
      };
    },
  });
  const signal = new AbortController().signal;
  const request = async (command: Record<string, Json>) =>
    ((await driver.request(command, signal)) as { data: { value: Record<string, Json> } }).data
      .value;
  const read = async (target: Json) =>
    request({ action: 'frame', target }) as Promise<{ token: string; depth: number }>;
  const child = async () => {
    const parent = await read({ name: 'box' });
    return { parent, leaf: await read({ parentToken: parent.token, name: 'box' }) };
  };
  return { driver, calls, request, read, child, outer, inner, siblings, control };
}

test('nested frame descriptors require their parent and are invalidated on replacement', async () => {
  const f = nested();
  const parent = await f.request({ action: 'frame', target: { name: 'box' } });
  const descriptor = (parent.frames as { ref: string }[])[0]!;
  expect(Object.keys(descriptor)).toEqual(['ref']);
  await expect(f.read({ token: descriptor.ref })).rejects.toThrow('browser_frame_unavailable');
  const target = { parentToken: parent.token!, token: descriptor.ref };
  expect((await f.read(target)).depth).toBe(2);
  f.outer.loaderId = 'changed';
  await expect(f.read(target)).rejects.toThrow('browser_page_observation_changed');
});
test('nested handles resolve each exact path and allow a verified return to the parent', async () => {
  const f = nested();
  const { parent, leaf } = await f.child();
  expect(parent.depth).toBe(1);
  expect(leaf.depth).toBe(2);
  expect(leaf.token).not.toBe(parent.token);
  expect(f.calls.slice(-5)).toEqual(['root', 'outer', 'inner', 'root', 'outer']);
  expect(await f.read({ token: parent.token })).toEqual(parent);
  const report = await f.request({
    action: 'a11y',
    options: { frameToken: leaf.token, tags: ['names'] },
  });
  expect(report).toMatchObject({
    controls: 1,
    issues: ['unnamed_controls'],
    rules: ['unnamed_controls', 'unnamed_headings', 'unnamed_images'],
  });
  expect(JSON.stringify(report)).not.toContain('https://');
  await expect(
    f.request({
      action: 'a11y',
      options: { frameToken: leaf.token, tags: ['names'], rules: ['unnamed_controls'] },
    }),
  ).rejects.toThrow('browser_control_arguments_invalid');
  await expect(f.read({ token: leaf.token, parentToken: parent.token })).rejects.toThrow(
    'browser_control_arguments_invalid',
  );
  await expect(nested().read({ parentToken: parent.token, name: 'box' })).rejects.toThrow(
    'browser_frame_unavailable',
  );
  await f.driver.close();
  await expect(f.read({ token: leaf.token })).rejects.toThrow();
});

test('foreign, ambiguous, replaced or challenged ancestors cannot redirect a nested handle', async () => {
  for (const mode of ['origin', 'challenge', 'loader', 'during', 'duplicate']) {
    const f = nested();
    const { leaf } = await f.child();
    f.calls.length = 0;
    if (mode === 'origin') f.outer.securityOrigin = 'null';
    if (mode === 'loader') f.outer.loaderId = 'replacement';
    if (mode === 'during')
      f.control.readInner = () => {
        f.outer.loaderId = 'replacement';
      };
    if (mode === 'duplicate') f.siblings.push({ frame: { ...f.inner, id: 'duplicate' } });
    if (mode === 'challenge') f.control.challenge = true;
    await expect(
      f.request({
        action: 'frameRead',
        token: leaf.token,
        command: { action: 'count' },
        locator: { role: 'button' },
      }),
    ).rejects.toThrow(
      mode === 'origin'
        ? 'browser_frame_unavailable'
        : mode === 'challenge'
          ? 'browser_user_action_required'
          : mode === 'duplicate'
            ? 'browser_locator_ambiguous'
            : 'browser_page_observation_changed',
    );
    if (mode !== 'during') expect(f.calls).not.toContain('inner');
  }
});
