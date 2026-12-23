import { expect, test } from 'bun:test';
import { registerDecisionsTests } from './authorization-check/decisions.cases';
import { finish, fixture } from './authorization-check/fixture';

registerDecisionsTests();

test('legacy check cannot acquire resources or begin a human wait', async () => {
  let held = 0;
  let changed = false;
  let reviews = 0;
  const f = await fixture(
    {
      async *stream() {
        reviews++;
        expect(held).toBe(0);
        yield { type: 'text_delta', text: '{"decision":"approve_once","reason":"before permit"}' };
        yield finish;
      },
    },
    {
      async authorize(request) {
        if (request.kind === 'model') return { allowed: true, revision: 'p1' };
        return changed
          ? { allowed: false, revision: 'p2', approval: { request: { title: 'new policy' } } }
          : { allowed: false, revision: 'p1', check: { request: { task: 'original' } } };
      },
    },
    {
      workspaceSerialLocks: {
        async acquire() {
          held++;
          changed = true;
          return () => {
            held--;
          };
        },
      },
    },
  );
  try {
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(0);
    expect(reviews).toBe(0);
    expect(changed).toBe(false);
    expect(held).toBe(0);
    expect(
      (await f.runtime.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 's' }))
        .interactions,
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('Files scope guidance cannot bypass a protected-resource policy denial', async () => {
  let reviews = 0;
  const f = await fixture(
    {
      async *stream() {
        reviews++;
        yield {
          type: 'text_delta',
          text: '{"decision":"approve_once","reason":"Must never be consulted"}',
        };
        yield finish;
      },
    },
    {
      async authorize(request) {
        return request.kind === 'model'
          ? { allowed: true, revision: 'p1' }
          : { allowed: false, revision: 'p1', reason: 'protected_resource' };
      },
    },
  );
  try {
    await f.runtime.waitForCommand('work');
    expect(reviews).toBe(0);
    expect(f.effects()).toBe(0);
    expect(
      (await f.runtime.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 's' }))
        .interactions,
    ).toEqual([]);
  } finally {
    await f.close();
  }
});
