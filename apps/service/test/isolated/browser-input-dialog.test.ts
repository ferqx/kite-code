import { expect, test } from 'bun:test';
import type { Json } from '@kite-ai/agent/extensions';
import { InputDialog } from '../../src/browser-script/input-dialog';

const target = 'dialog-A';
const none = async () => [];
const list = async () => [{ dialogRef: target }];
const success = { success: true, data: {} };

test('a synchronous confirm yields control and only its exact response completes the original click', async () => {
  const gate = new InputDialog(),
    operation = Promise.withResolvers<Json>();
  const click = gate.track('a', () => operation.promise);
  let answers = 0,
    finished = false;
  const answer = async () => {
    answers++;
  };
  await gate.opening('b', list);
  await gate.opening('a', async () => []);
  expect(gate.pending('a')).toBe(false);
  await gate.opening('a', list);
  expect(await click).toEqual({ success: true, data: { dialogOpened: true } });
  expect(gate.pending('a')).toBe(true);
  await expect(gate.respond('b', target, answer, none)).rejects.toMatchObject({
    dispatched: false,
  });
  await expect(gate.respond('a', 'older', answer, none)).rejects.toMatchObject({
    dispatched: false,
  });
  expect(answers).toBe(0);
  const reply = gate.respond('a', target, answer, none).then(() => {
    finished = true;
  });
  await expect(gate.respond('a', target, answer, none)).rejects.toMatchObject({
    dispatched: false,
  });
  expect(answers).toBe(1);
  expect(finished).toBe(false);
  operation.resolve(success);
  await reply;
  expect(finished).toBe(true);
  expect(gate.pending('a')).toBe(false);
});

test('late or unrelated dialog notifications cannot interrupt a different input', async () => {
  const gate = new InputDialog(),
    old = Promise.withResolvers<Json>(),
    stale = Promise.withResolvers<{ dialogRef: string }[]>();
  const first = gate.track('a', () => old.promise);
  const late = gate.opening('a', () => stale.promise);
  old.resolve(success);
  expect(await first).toBe(success);
  const current = Promise.withResolvers<Json>();
  const next = gate.track('a', () => current.promise);
  stale.resolve(await list());
  await late;
  expect(gate.pending('a')).toBe(false);
  current.resolve(success);
  expect(await next).toBe(success);
});

test('lost acknowledgements and rejected input after responding remain uncertain and cannot trigger replay', async () => {
  for (const mode of ['input', 'negative', 'answer']) {
    const gate = new InputDialog(),
      operation = Promise.withResolvers<Json>();
    const click = gate.track('a', () => operation.promise);
    await gate.opening('a', list);
    await click;
    let count = 0;
    const answer = async () => {
      count++;
      if (mode === 'answer') throw Error('lost dialog decision');
    };
    const original = gate.respond('a', target, answer, none);
    if (mode === 'input') operation.reject(Error('lost click receipt'));
    else operation.resolve({ success: mode === 'answer' });
    if (mode === 'answer') await expect(original).rejects.toThrow('lost dialog decision');
    else await expect(original).rejects.toMatchObject({ dispatched: true });
    await expect(gate.respond('a', target, answer, none)).rejects.toMatchObject({
      dispatched: false,
    });
    expect(count).toBe(1);
    expect(gate.revoked('a', target)).toBe(false);
    expect(gate.pending('a')).toBe(true);
  }
});

test('lease revocation accepts only Main’s matching dismissal of an unanswered dialog', async () => {
  const gate = new InputDialog(),
    operation = Promise.withResolvers<Json>();
  const click = gate.track('a', () => operation.promise);
  await gate.opening('a', list);
  await click;
  expect(gate.revoked('b', target)).toBe(false);
  expect(gate.revoked('a', undefined)).toBe(false);
  expect(gate.revoked('a', 'replacement')).toBe(false);
  expect(gate.pending('a')).toBe(true);
  expect(gate.revoked('a', target)).toBe(true);
  expect(gate.pending('a')).toBe(false);
  operation.resolve(success);
});

test('a second attempted input cannot replace the original receipt or run another dispatch', async () => {
  const gate = new InputDialog(),
    original = Promise.withResolvers<Json>();
  let starts = 0;
  const run = () =>
    gate.track('owned', () => {
      starts++;
      return original.promise;
    });
  const current = run();
  await expect(run()).rejects.toMatchObject({ dispatched: false });
  await gate.opening('owned', list);
  expect(await current).toEqual({ success: true, data: { dialogOpened: true } });
  await expect(run()).rejects.toMatchObject({ dispatched: false });
  expect(starts).toBe(1);
  original.resolve(success);
  await gate.respond('owned', target, async () => {}, none);
  expect(gate.pending('owned')).toBe(false);
});

test('a second confirm from one edit has a fresh target and never inherits the previous decision', async () => {
  const gate = new InputDialog(),
    typing = Promise.withResolvers<Json>();
  const write = gate.track('a', () => typing.promise);
  await gate.opening('a', list);
  await write;
  const answers: string[] = [];
  const first = gate.respond(
    'a',
    target,
    async () => {
      answers.push(target);
    },
    none,
  );
  await gate.opening('a', list); // stale opening for the already answered prompt
  await gate.opening('a', async () => [{ dialogRef: 'B' }]);
  expect(await first).toEqual({ dialogOpened: true });
  await expect(
    gate.respond(
      'a',
      target,
      async () => {
        answers.push('wrong');
      },
      none,
    ),
  ).rejects.toMatchObject({ dispatched: false });
  const second = gate.respond(
    'a',
    'B',
    async () => {
      answers.push('B');
    },
    none,
  );
  typing.resolve(success);
  await second;
  expect(answers).toEqual([target, 'B']);
  expect(gate.pending('a')).toBe(false);
});

test('a second synchronous confirm outlives an early input receipt and still needs its own decision', async () => {
  for (const held of [false, true]) {
    const gate = new InputDialog();
    if (held) {
      const operation = Promise.withResolvers<Json>();
      const click = gate.track('a', () => operation.promise);
      await gate.opening('a', list);
      await click;
      operation.resolve({ success: true, data: { dialogOpened: true } });
    }
    const log: string[] = [];
    const result = await gate.respond(
      'a',
      target,
      async () => {
        log.push('first');
      },
      async () => {
        log.push('read current');
        return [{ dialogRef: 'second' }];
      },
    );
    expect(result).toEqual({ dialogOpened: true });
    expect(log).toEqual(['first', 'read current']);
    expect(
      await gate.respond(
        'a',
        'second',
        async () => {
          log.push('second');
        },
        none,
      ),
    ).toBeUndefined();
    expect(log).toEqual(['first', 'read current', 'second']);
  }
});

test('a stale, lost or ambiguous list after a dispatched decision stays uncertain', async () => {
  for (const read of [
    list,
    async () => [{ dialogRef: '' }],
    async () => [{ dialogRef: 'two' }, { dialogRef: 'three' }],
    async () => {
      throw Error('page changed');
    },
  ]) {
    const gate = new InputDialog();
    let calls = 0;
    await expect(
      gate.respond(
        'a',
        target,
        async () => {
          calls++;
        },
        read,
      ),
    ).rejects.toMatchObject({
      dispatched: true,
      message: 'browser_action_interrupted',
    });
    expect(calls).toBe(1);
  }
});
