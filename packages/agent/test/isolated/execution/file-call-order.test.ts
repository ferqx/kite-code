import { expect, test } from 'bun:test';
import { linkSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ScopedBindings } from '../../../src/execution';
import { fileCallOrder, waitForFileCall } from '../../../src/runtime/file-call-order';
import { fileQueueKey } from '../../../src/tools/file-queue-key';

const call = (id: string, name: string, path = 'a.txt') => ({
  id,
  name: 'files.' + name,
  arguments: JSON.stringify({ path }),
});
const tools = [
  { id: 'files.write', version: '3' },
  { id: 'files.read', version: '5' },
  { id: 'files.edit', version: '2' },
];
const bindings = (owner = 'builtin.files') =>
  ({
    extensions: [{ id: owner, tools }],
    tools: new Map(tools.map((t) => [t.id, t])),
  }) as unknown as ScopedBindings;
test('all file operations wait only on their own path, including restored calls', async () => {
  const calls = [
    call('a', 'write'),
    call('b', 'edit', 'b.txt'),
    call('c', 'edit'),
    call('d', 'read'),
    call('e', 'read', 'b.txt'),
  ];
  expect(fileCallOrder(calls, bindings('other'))).toBeUndefined();
  const order = fileCallOrder(calls, bindings())!;
  expect([...order.waits.keys()]).toEqual(['c', 'd', 'e']);
  let ready = false;
  const done = order.waits.get('d')!.then(() => {
    ready = true;
  });
  order.complete('c');
  order.complete('b');
  await order.waits.get('e');
  expect(ready).toBe(false);
  order.complete('a');
  await done;
  expect(ready).toBe(true);
});
test('independent writes can hold the response permit together, restore waits for both', async () => {
  const order = fileCallOrder([call('a', 'write'), call('b', 'edit', 'b.txt')], bindings())!;
  let acquired = 0,
    released = 0;
  const take = async () => {
    acquired++;
    return () => {
      released++;
    };
  };
  const signal = new AbortController().signal;
  const [a, b] = await Promise.all(
    ['a', 'b'].map((id) => order.mutationBatch(id)!.acquire(take, signal)),
  );
  expect(acquired).toBe(1);
  a!();
  expect(released).toBe(0);
  b!();
  expect(released).toBe(1);
});

test('physical aliases share the predecessor while different files stay independent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'file-queue-'));
  const file = join(root, 'a.txt'),
    alias = join(root, 'alias.txt');
  writeFileSync(file, 'data');
  linkSync(file, alias);
  try {
    const scope = {
      ...bindings(),
      toolBehaviors: [{ fileQueueKey }],
      executionRoot: { effectiveRootUri: pathToFileURL(root).href },
    } as unknown as ScopedBindings;
    const order = fileCallOrder(
      [call('a', 'write'), call('b', 'read', 'alias.txt'), call('c', 'write', 'other.txt')],
      scope,
    )!;
    expect([...order.waits.keys()]).toEqual(['b']);
    order.retire('a');
    order.complete('a');
    expect(await order.waits.get('b')).toBe(true);
  } finally {
    unlinkSync(alias);
    unlinkSync(file);
    rmdirSync(root);
  }
});

test('batch-local stop leaves queued calls available for durable non-dispatch receipts', async () => {
  const signal = new AbortController();
  const before = Promise.withResolvers<void>();
  const waiting = waitForFileCall(before.promise, signal.signal);
  signal.abort({ code: 'tool_batch_stopped' });
  before.resolve();
  await waiting;
  await waitForFileCall(Promise.resolve(), signal.signal);
});

test('ancestor and descendant effects wait; siblings remain independently reviewable', async () => {
  const order = fileCallOrder(
    [
      call('parent', 'write', 'dir'),
      call('child-a', 'write', 'dir/a.txt'),
      call('child-b', 'write', 'dir/b.txt'),
      call('next-parent', 'read', 'dir'),
      call('sibling', 'write', 'other/else.txt'),
    ],
    bindings(),
  )!;
  expect([...order.waits.keys()]).toEqual(['child-a', 'child-b', 'next-parent']);
  let parentReady = false;
  const done = order.waits.get('next-parent')!.then(() => {
    parentReady = true;
  });
  order.complete('parent');
  await Promise.all([order.waits.get('child-a'), order.waits.get('child-b')]);
  order.complete('child-a');
  await Promise.resolve();
  expect(parentReady).toBe(false);
  order.complete('child-b');
  await done;
  expect(parentReady).toBe(true);
  expect(order.waits.has('sibling')).toBe(false);
});

test('read-only ancestors may overlap without weakening exact same-file ordering', async () => {
  const order = fileCallOrder(
    [
      call('parent-read', 'read', 'dir'),
      call('child-read', 'read', 'dir/a.txt'),
      call('same-read', 'read', 'dir/a.txt'),
      call('parent-write', 'write', 'dir'),
      call('descendant-after-write', 'read', 'dir/b.txt'),
    ],
    bindings(),
  )!;
  expect([...order.waits.keys()]).toEqual(['same-read', 'parent-write', 'descendant-after-write']);
  let completed = false;
  const waiting = order.waits.get('parent-write')!.then(() => {
    completed = true;
  });
  order.complete('parent-read');
  order.complete('child-read');
  await order.waits.get('same-read');
  expect(completed).toBe(false);
  order.complete('same-read');
  await waiting;
  expect(completed).toBe(true);
  order.complete('parent-write');
  await order.waits.get('descendant-after-write');
});

test('exact cancelled mutation propagates only to its existing dependency edges', async () => {
  const order = fileCallOrder(
    [
      call('first', 'write', 'dir/a.txt'),
      call('independent', 'write', 'dir/b.txt'),
      call('same', 'read', 'dir/a.txt'),
      call('parent', 'write', 'dir'),
      call('descendant', 'read', 'dir/c.txt'),
      call('other', 'read', 'other.txt'),
    ],
    bindings(),
  )!;
  order.retire('first');
  order.complete('first');
  order.complete('independent');
  expect(order.waits.has('independent')).toBe(false);
  expect(order.waits.has('other')).toBe(false);
  expect(await order.waits.get('same')).toBe(true);
  order.complete('same');
  expect(await order.waits.get('parent')).toBe(true);
  order.complete('parent');
  expect(await order.waits.get('descendant')).toBe(true);
});

test('image observation keeps all paths and aliases in dependency order across list_agents', async () => {
  const image = { id: 'files.view_images', version: '1' };
  const list = { id: 'task.list', version: '1' };
  const scope = {
    extensions: [
      { id: 'builtin.files', version: '1', tools: [...tools, image] },
      { id: 'builtin.task', version: '1', tools: [list] },
    ],
    tools: new Map([...tools, image, list].map((tool) => [tool.id, tool])),
    toolBehaviors: [
      {
        fileQueueKey: (_root: string, path: string) => (path === 'alias.png' ? 'a.png' : path),
      },
    ],
  } as unknown as ScopedBindings;
  const calls = [
    {
      id: 'view',
      name: image.id,
      arguments: JSON.stringify({ paths: ['a.png', 'alias.png', 'b.png'] }),
    },
    { id: 'agents', name: list.id, arguments: '{}' },
    call('alias', 'write', 'alias.png'),
    call('second-image', 'edit', 'b.png'),
    call('other', 'write', 'unrelated.txt'),
  ];
  const order = fileCallOrder(calls, scope)!;
  expect([...order.observations]).toEqual(['view', 'agents']);
  expect([...order.readiness.keys()]).toEqual(['alias', 'second-image', 'other']);
  expect([...order.waits.keys()]).toEqual(['alias', 'second-image']);
  order.retire('view');
  order.complete('view');
  expect(await order.waits.get('alias')).toBe(true);
  expect(await order.waits.get('second-image')).toBe(true);
  expect(
    fileCallOrder([{ ...calls[0]!, arguments: '{"paths":[]}' }], scope)!.observations.size,
  ).toBe(0);
  const wrongOwner = {
    ...scope,
    extensions: [scope.extensions[0]!, { ...scope.extensions[1]!, id: 'other' }],
  };
  expect(fileCallOrder(calls, wrongOwner)!.observations.has('agents')).toBe(false);
});

test('creation probe waits only earlier descendant mutation, not read or independent prefix', async () => {
  const order = fileCallOrder(
    [
      call('read', 'read', 'new/read.txt'),
      call('a', 'write', 'new/left/a.txt'),
      call('other', 'write', 'different/right.txt'),
      call('b', 'write', 'new/right/b.txt'),
      call('later', 'write', 'new/later/c.txt'),
    ],
    bindings(),
  )!;
  expect(order.observeCreation('a')?.('new')).toBeUndefined();
  expect(order.observeCreation('other')?.('different')).toBeUndefined();
  expect(order.observeCreation('b')?.('new/right')).toBeUndefined();
  const during = order.observeCreation('b')!;
  const b = during('new')!;
  expect(b).toBeDefined();
  let finished = false;
  const barrier = b.then(() => {
    finished = true;
  });
  await Promise.resolve();
  expect(finished).toBe(false);
  // Retired A had no effect. B’s own fresh create remains legitimate and no
  // read sibling or later mutation can block its initial approval.
  order.retire('a');
  order.complete('a');
  await barrier;
  expect(finished).toBe(true);
  expect(during('new')).toBeDefined(); // completion during observation still refreshes
  expect(order.observeCreation('b')?.('new')).toBeUndefined();
});

test('earlier edits and overwrites cannot create a missing sibling directory', () => {
  const overwrite = {
    ...call('overwrite', 'write', 'new/old.txt'),
    arguments: JSON.stringify({ path: 'new/old.txt', baseRef: 'retained' }),
  };
  const internal = {
    ...call('internal', 'write', 'new/old2.txt'),
    arguments: JSON.stringify({ path: 'new/old2.txt', base: { hash: 'x' } }),
  };
  const order = fileCallOrder(
    [
      call('edit', 'edit', 'new/old3.txt'),
      overwrite,
      internal,
      call('new', 'write', 'new/right/new.txt'),
    ],
    bindings(),
  )!;
  expect(order.observeCreation('new')?.('new')).toBeUndefined();
});
