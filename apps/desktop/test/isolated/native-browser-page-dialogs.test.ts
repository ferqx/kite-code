import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { pageDialogs } from '../../electron/browser/page-dialogs';
import type { BrowserControlPhase } from '../../electron/browser-lease';

function tab(initial: BrowserControlPhase) {
  const contents = new EventEmitter();
  const messages: string[] = [];
  const decisions: boolean[] = [];
  let phase = initial;
  contents.on(
    '-run-dialog',
    function (
      this: EventEmitter,
      info: { dialogType: string },
      reply: (accept: boolean, value: string) => void,
    ) {
      expect(this).toBe(contents);
      messages.push(info.dialogType);
      reply(true, '');
    },
  );
  const owner = pageDialogs(contents, () => phase);
  return {
    owner,
    messages,
    decisions,
    set(next: BrowserControlPhase) {
      phase = next;
    },
    show(dialogType = 'confirm') {
      contents.emit('-run-dialog', { dialogType }, (value: boolean) => decisions.push(value));
    },
    destroyed() {
      contents.emit('destroyed');
    },
  };
}

test('the native dialog handler stays on human tabs and is restored on the same tab after release', () => {
  const a = tab('human'),
    b = tab('agent');
  expect(a.owner.ready).toBe(true);
  a.show();
  b.show();
  expect(a.messages).toEqual(['confirm']);
  expect(b.messages).toEqual([]);
  expect(b.decisions).toEqual([]);
  b.owner.closed();
  b.owner.cancel();
  expect(b.decisions).toEqual([]);
  b.set('human');
  b.show('alert');
  expect(b.messages).toEqual(['alert']);
  expect(b.decisions).toEqual([true]);
  a.set('agent');
  a.show('alert');
  expect(a.messages).toEqual(['confirm']);
  a.owner.cancel();
  a.owner.cancel();
  expect(a.decisions).toEqual([true, false]);
});

test('late responses never accept a prompt or a replacement dialog on a transition or a destroyed guest', () => {
  for (const state of ['acquiring', 'revoking', 'unknown'] as const) {
    const a = tab(state);
    a.show();
    expect(a.messages).toEqual([]);
    expect(a.decisions).toEqual([false]);
  }
  const a = tab('agent');
  a.show('prompt');
  a.show();
  a.show('alert');
  expect(a.messages).toEqual([]);
  expect(a.decisions).toEqual([false, false]);
  expect(a.owner.sequence).toBe(3);
  a.destroyed();
  a.owner.cancel();
  expect(a.decisions).toEqual([false, false]);
});

test('an absent or ambiguous Electron handler cannot be taken over or silently removed', () => {
  for (const count of [0, 2]) {
    const emitter = new EventEmitter();
    for (let n = 0; n < count; n++) emitter.on('-run-dialog', () => {});
    const initial = emitter.listeners('-run-dialog');
    expect(pageDialogs(emitter, () => 'agent').ready).toBe(false);
    expect(emitter.listeners('-run-dialog')).toEqual(initial);
  }
});

test('revocation waits for a negative Chromium decision on the exact pending guest', async () => {
  for (const mode of ['dismissed', 'accepted', 'unknown', 'replaced', 'late', 'destroyed']) {
    const a = tab('agent');
    a.show();
    expect(await a.owner.dismissOnRevoke()).toBe(false);
    expect(a.decisions).toEqual([]);
    a.set('revoking');
    const waiting = a.owner.dismissOnRevoke();
    expect(a.decisions).toEqual([false]);
    expect(await a.owner.dismissOnRevoke()).toBe(false);
    if (mode === 'replaced') a.show();
    if (mode === 'late') a.set('human');
    if (mode === 'destroyed') a.destroyed();
    a.owner.closed(mode === 'unknown' ? undefined : mode === 'accepted');
    expect(await waiting).toBe(mode === 'dismissed');
    expect(a.decisions).toEqual(mode === 'replaced' ? [false, false] : [false]);
    expect(a.messages).toEqual([]);
  }
});
