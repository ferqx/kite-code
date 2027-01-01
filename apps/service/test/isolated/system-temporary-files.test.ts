import { expect, test } from 'bun:test';
import { readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Call, fixture } from './full-external-files.fixture';

test('a pending external read never stalls later authorized external and workspace reads', async () => {
  // Observe metadata for an existing non-temporary path. Its card is never approved.
  const outside = realpathSync(
    process.platform === 'win32'
      ? join(process.env.SystemRoot!, 'System32', 'drivers', 'etc', 'hosts')
      : '/etc/hosts',
  );
  const cards = new Set<string>();
  let release = false;
  const f = await fixture({
    mode: 'accept_edits',
    ordinaryHostTools: true,
    program(_body, step, _actor, { root, workspace }): Call[] | null {
      return step
        ? null
        : [outside, join(root, 'external.log'), join(workspace, 'lane.txt')].map((path) => ({
            name: 'read_file',
            input: { path, offset: 1, limit: 1 },
          }));
    },
    batchAnswer(card) {
      cards.add(card.id);
      return release ? 'deny' : 'hold';
    },
  });
  try {
    writeFileSync(join(f.root, 'external.log'), 'TEMP-READ');
    writeFileSync(join(f.workspace, 'lane.txt'), 'LOCAL-READ');
    const done = f.run();
    const tools = async () => (await f.store.listExecutions('s')).filter((t) => t.kind === 'tool');
    const end = Date.now() + 6500;
    let pending = await tools();
    while (
      Date.now() < end &&
      (!cards.size || pending.filter((t) => t.status === 'succeeded').length < 2)
    ) {
      await Bun.sleep(30);
      pending = await tools();
    }
    release = true;
    await done;
    expect(cards.size).toBe(1);
    expect(pending.map((t) => [t.status, !!t.authorization?.dispatched])).toEqual([
      ['planned', false],
      ['succeeded', true],
      ['succeeded', true],
    ]);
    expect((await tools()).map((t) => t.authorization?.dispatched)).toEqual([false, true, true]);
    expect(JSON.stringify(f.requests)).toContain('TEMP-READ');
    expect(JSON.stringify(f.requests)).toContain('LOCAL-READ');
  } finally {
    await f.close();
  }
}, 20000);

for (const mode of ['auto', 'accept_edits', 'full'] as const)
  test('ordinary system temporary files need no confirmation in ' + mode, async () => {
    let cards = 0;
    const f = await fixture({
      mode,
      ordinaryHostTools: true,
      images: true,
      desktopHistory: true,
      decision: 'approve',
      beforeAnswer() {
        cards++;
      },
      program(_body, step, _actor, { root, target }): Call | null {
        switch (step) {
          case 0:
            return { name: 'write_file', input: { path: target, content: 'MARKER-08' } };
          case 1:
            return { name: 'read_file', input: { path: target } };
          case 2:
            return {
              name: 'edit_file',
              input: { path: target, old_string: 'MARKER-08', new_string: 'MARKER-09' },
            };
          case 3:
            return { name: 'view_images', input: { paths: [join(root, 'pixel.png')] } };
          default:
            return null;
        }
      },
    });
    try {
      writeFileSync(
        join(f.root, 'pixel.png'),
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        ),
      );
      await f.run();
      const actions = (await f.store.listExecutions('s')).filter((e) => e.kind === 'tool');
      expect({ cards, reviews: f.reviewRequests(), results: actions.map((e) => e.status) }).toEqual(
        { cards: 0, reviews: 0, results: Array(4).fill('succeeded') },
      );
      expect(readFileSync(f.target, 'utf8')).toBe('MARKER-09');
      expect(actions.every((e) => e.authorization?.dispatched)).toBe(true);
    } finally {
      await f.close();
    }
  }, 20000);

test.skipIf(process.platform === 'win32')(
  'temporary link to an ordinary outside file still needs approval before dispatch',
  async () => {
    let cards = 0;
    const f = await fixture({
      mode: 'accept_edits',
      ordinaryHostTools: true,
      humanAnswer: 'deny',
      beforeAnswer() {
        cards++;
      },
      program(_body, step, _actor, { root }) {
        return step ? null : { name: 'read_file', input: { path: join(root, 'exit.txt') } };
      },
    });
    try {
      symlinkSync('/etc/hosts', join(f.root, 'exit.txt'));
      await f.run();
      const actions = (await f.store.listExecutions('s')).filter((e) => e.kind === 'tool');
      expect(cards).toBe(1);
      expect(actions.map((e) => e.authorization?.dispatched)).toEqual([false]);
    } finally {
      await f.close();
    }
  },
  15000,
);

test.skipIf(process.platform !== 'darwin')(
  'system /tmp alias works for a direct child and preserves the original logical path',
  async () => {
    const path = join('/tmp', 'kite-direct-' + crypto.randomUUID() + '.txt');
    const f = await fixture({
      mode: 'accept_edits',
      ordinaryHostTools: true,
      humanAnswer: 'deny',
      program(_b, step): Call | null {
        if (step === 0) return { name: 'write_file', input: { path, content: 'ONLY-TEMP' } };
        if (step === 1) return { name: 'read_file', input: { path } };
        return null;
      },
    });
    try {
      await f.run();
      const actions = (await f.store.listExecutions('s')).filter((e) => e.kind === 'tool');
      expect(actions.map((e) => e.status)).toEqual(['succeeded', 'succeeded']);
      expect(JSON.stringify(actions[1]?.result)).toContain('ONLY-TEMP');
      expect(readFileSync(path, 'utf8')).toBe('ONLY-TEMP');
      expect(f.reviewing()).toBe(false);
    } finally {
      await f.close();
      rmSync(path, { force: true });
    }
  },
  15000,
);
