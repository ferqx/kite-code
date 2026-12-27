import { expect, test } from 'bun:test';
import type { ModelSteering } from '@kite-ai/ai';
import { responsesSteering } from '../../src/responses-steering';

const endpoint = 'https://api.openai.com/v1/responses';
const user = (text: string) => ({ role: 'user', content: [{ type: 'input_text', text }] });
const header = { role: 'developer', content: 'sealed' };
const notice = 'same trailing runtime notice';
const settings = {
  model: 'gpt-6-luna',
  stream: true,
  store: false,
  tools: [{ type: 'function', name: 'read' }],
};
function fixture() {
  const step = new AbortController();
  const sent: Record<string, unknown>[] = [];
  const posts: string[] = [];
  let closed = 0;
  const socket = {
    readyState: 1,
    close() {
      closed++;
    },
    send(json: string) {
      sent.push(JSON.parse(json));
    },
  } as unknown as WebSocket;
  const open = () => {
    queueMicrotask(() => socket.onopen?.(new Event('open')));
    return { socket, dispose() {} };
  };
  const http = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      posts.push(String(init?.body));
      return new Response('HTTP');
    },
    { preconnect: fetch.preconnect },
  );
  const emit = (type: string, values: Record<string, unknown> = {}) =>
    socket.onmessage?.(
      new MessageEvent('message', {
        data: JSON.stringify({ type, ...values }),
      }),
    );
  const created = (id: string, previous?: string) =>
    emit('response.created', {
      response: { id, previous_response_id: previous, model: settings.model },
    });
  const steered = (id: string) =>
    emit('response.incomplete', { response: { id, incomplete_details: { reason: 'steered' } } });
  function start(
    inputs: string[],
    options: { identity?: string; history?: unknown[]; extra?: object; down?: boolean } = {},
  ) {
    const abort = new AbortController();
    const control: ModelSteering = {
      signal: abort.signal,
      lifetime: step.signal,
      inputs,
      trailingNotice: notice,
    };
    const input = options.history ?? [header, user('original'), ...inputs.map(user), user(notice)];
    const serve = responsesSteering(
      options.identity ?? 'binding',
      options.down
        ? () => {
            throw Error('offline');
          }
        : open,
    );
    const promise = serve(http, control)(endpoint, {
      method: 'POST',
      body: JSON.stringify({ ...settings, input, ...options.extra }),
      headers: { authorization: 'Bearer fixture' },
    });
    return {
      promise,
      control,
      interrupt() {
        control.interrupt?.();
        abort.abort();
      },
      stop: () => abort.abort(),
    };
  }
  async function active() {
    const first = start([]);
    await Bun.sleep(0);
    expect(sent[0]).toMatchObject({ type: 'response.create', store: false });
    expect(sent[0]).not.toHaveProperty('stream');
    created('one');
    emit('response.output_item.added', { item: { type: 'reasoning' } });
    await first.promise;
    return first;
  }
  return {
    step,
    active,
    start,
    sent,
    posts,
    emit,
    created,
    steered,
    get closed() {
      return closed;
    },
    drop: () => socket.onerror?.(new Event('error')),
  };
}

test('two pending guides stay on one socket, hide late text and deliver just the committed successor', async () => {
  const f = fixture();
  const first = await f.active();
  first.interrupt();
  const second = f.start(['guide B']);
  const cancelled = second.promise.catch(() => null);
  f.emit('response.steer.accepted', { steer: { id: 'b', previous_response_id: 'one' } });
  second.interrupt();
  const third = f.start(['guide B', 'guide C']);
  expect(await cancelled).toBeNull();
  expect(f.sent.slice(1)).toEqual(
    ['guide B', 'guide C'].map((content) => ({
      type: 'response.steer',
      previous_response_id: 'one',
      input: [user(content)],
    })),
  );
  f.emit('response.steer.accepted', { steer: { id: 'c', previous_response_id: 'one' } });
  f.emit('response.output_text.delta', { delta: 'superseded' });
  f.emit('response.incomplete', {
    response: { id: 'one', incomplete_details: { reason: 'steered' } },
  });
  f.created('two', 'one');
  f.emit('response.output_text.delta', { delta: 'updated' });
  f.emit('response.completed', { response: { id: 'two' } });
  const text = await (await third.promise).text();
  expect(text).toContain('updated');
  expect(text).not.toContain('superseded');
  expect(text).not.toContain('response.incomplete');
  expect(f.closed).toBe(1);
  expect(f.posts).toHaveLength(0);
});

test('an accepted update is not a commit and connection loss never falls back to another POST', async () => {
  const f = fixture();
  (await f.active()).interrupt();
  const second = f.start(['guide']);
  f.emit('response.steer.accepted', { steer: { id: 'queued', previous_response_id: 'one' } });
  f.drop();
  await expect(second.promise).rejects.toThrow('model_stream_unavailable');
  expect(second.control.unconfirmed).toBe(true);
  expect(f.posts).toHaveLength(0);
  expect(f.closed).toBe(1);
});

test('a different successor parent cannot deliver or replay the reserved input', async () => {
  const f = fixture();
  (await f.active()).interrupt();
  const second = f.start(['guide']);
  f.emit('response.steer.accepted', { steer: { id: 'queued', previous_response_id: 'one' } });
  f.steered('one');
  f.created('other', 'foreign');
  await expect(second.promise).rejects.toThrow();
  expect(second.control.unconfirmed).toBe(true);
  expect(f.posts).toHaveLength(0);
});

for (const failure of ['disconnect', 'changed binding', 'hosted tool'] as const)
  test(`a parked, accepted steer cannot be replayed after ${failure}`, async () => {
    const f = fixture();
    (await f.active()).interrupt();
    const second = f.start(['guide B']);
    const cancelled = second.promise.catch(() => null);
    f.emit('response.steer.accepted', { steer: { id: 'b', previous_response_id: 'one' } });
    second.interrupt();
    if (failure === 'disconnect') f.drop();
    const third = f.start(['guide B', 'guide C'], {
      identity: failure === 'changed binding' ? 'another' : undefined,
      extra: failure === 'hosted tool' ? { tools: [{ type: 'web_search' }] } : {},
    });
    await expect(third.promise).rejects.toThrow('model_stream_unavailable');
    expect(await cancelled).toBeNull();
    expect(third.control.unconfirmed).toBe(true);
    expect(f.sent).toHaveLength(2);
    expect(f.posts).toHaveLength(0);
    expect(f.closed).toBe(1);
  });

test('a second steer during successor reasoning references the new response, even for identical text', async () => {
  const f = fixture();
  (await f.active()).interrupt();
  const second = f.start(['same']);
  f.emit('response.steer.accepted', { steer: { id: 'b', previous_response_id: 'one' } });
  f.steered('one');
  f.created('two', 'one');
  f.emit('response.output_item.added', { item: { type: 'reasoning' } });
  await second.promise;
  second.interrupt();
  const third = f.start(['same', 'same']);
  expect(f.sent[2]).toEqual({
    type: 'response.steer',
    previous_response_id: 'two',
    input: [user('same')],
  });
  f.emit('response.steer.accepted', { steer: { id: 'c', previous_response_id: 'two' } });
  f.emit('response.completed', { response: { id: 'two' } });
  f.created('three', 'two');
  f.emit('response.completed', { response: { id: 'three' } });
  expect(await (await third.promise).text()).toContain('three');
  expect(f.closed).toBe(1);
  expect(f.posts).toHaveLength(0);
});

test('new guides between the terminal and successor events use only the new parent', async () => {
  const f = fixture();
  (await f.active()).interrupt();
  const second = f.start(['B']);
  const cancelled = second.promise.catch(() => null);
  f.emit('response.steer.accepted', { steer: { id: 'b', previous_response_id: 'one' } });
  f.steered('one');
  second.interrupt();
  const third = f.start(['B', 'C']);
  const replaced = third.promise.catch(() => null);
  third.interrupt();
  const fourth = f.start(['B', 'C', 'D']);
  expect(f.sent).toHaveLength(2);
  f.created('two', 'one');
  expect(f.sent.slice(2)).toEqual([
    { type: 'response.steer', previous_response_id: 'two', input: [user('C'), user('D')] },
  ]);
  f.emit('response.steer.accepted', { steer: { id: 'cd', previous_response_id: 'two' } });
  f.steered('two');
  f.created('three', 'two');
  f.emit('response.completed', { response: { id: 'three' } });
  expect(await cancelled).toBeNull();
  expect(await replaced).toBeNull();
  expect(await (await fourth.promise).text()).toContain('three');
  expect(f.posts).toHaveLength(0);
});

test('a refusal for different input cannot authorize replay', async () => {
  const f = fixture();
  (await f.active()).interrupt();
  const second = f.start(['guide']);
  f.emit('response.steer.failed', { steer: { previous_response_id: 'one', input: 'other' } });
  await expect(second.promise).rejects.toThrow('model_stream_unavailable');
  expect(second.control.unconfirmed).toBe(true);
  expect(f.posts).toHaveLength(0);
});

for (const event of ['pending tool', 'wrong receipt', 'token limit'] as const)
  test(`an accepted steer cannot continue across a ${event}`, async () => {
    const f = fixture();
    (await f.active()).interrupt();
    const next = f.start(['guide']);
    f.emit('response.steer.accepted', { steer: { id: 'b', previous_response_id: 'one' } });
    if (event === 'pending tool') {
      f.emit('response.completed', { response: { id: 'one' } });
      f.emit('response.steer.pending', {
        steer: { id: 'b', previous_response_id: 'one' },
        required_input: [{ type: 'function_call_output', call_id: 'call' }],
      });
    } else if (event === 'wrong receipt') {
      f.emit('response.steer.failed', { steer: { id: 'c', previous_response_id: 'one' } });
    } else {
      f.emit('response.incomplete', {
        response: { id: 'one', incomplete_details: { reason: 'max_output_tokens' } },
      });
    }
    await expect(next.promise).rejects.toThrow('model_stream_unavailable');
    expect(next.control.unconfirmed).toBe(true);
    expect(f.sent).toHaveLength(2);
    expect(f.posts).toHaveLength(0);
    expect(f.closed).toBe(1);
  });

test('only an explicit refusal of the same single guide can issue a fresh HTTP request', async () => {
  const f = fixture();
  (await f.active()).interrupt();
  const second = f.start(['guide']);
  f.emit('response.steer.failed', {
    steer: { previous_response_id: 'one', input: [{ type: 'message', ...user('guide') }] },
    error: { code: 'steering_not_supported' },
  });
  expect(await (await second.promise).text()).toBe('HTTP');
  expect(f.posts).toHaveLength(1);
  expect(JSON.parse(f.posts[0]!).input).toEqual([
    header,
    user('original'),
    user('guide'),
    user(notice),
  ]);
});

for (const change of ['credential', 'history', 'tools', 'notice', 'effort', 'non-steer'] as const)
  test(`a changed ${change} cannot use native steering`, async () => {
    const f = fixture();
    (await f.active()).interrupt();
    const current = f.start(['guide'], {
      identity: change === 'credential' ? 'new' : 'binding',
      history: [
        header,
        user(change === 'history' ? 'replacement' : 'original'),
        user(change === 'non-steer' ? 'notification' : 'guide'),
        user(change === 'notice' ? 'updated' : notice),
      ],
      extra:
        change === 'tools'
          ? { tools: [] }
          : change === 'effort'
            ? { reasoning: { effort: 'low' } }
            : {},
    });
    expect(await (await current.promise).text()).toBe('HTTP');
    expect(f.posts).toHaveLength(1);
    expect(f.sent).toHaveLength(1);
    expect(f.closed).toBe(1);
  });

for (const scenario of ['text', 'cancel', 'stop-while-parked'] as const)
  test(`${scenario} closes the original without a native continuation`, async () => {
    const f = fixture();
    const first = await f.active();
    if (scenario === 'text') f.emit('response.output_item.added', { item: { type: 'message' } });
    if (scenario === 'cancel') first.stop();
    else first.interrupt();
    if (scenario === 'stop-while-parked') {
      expect(f.closed).toBe(0);
      f.step.abort();
    }
    expect(f.closed).toBe(1);
    expect(f.sent).toHaveLength(1);
    expect(f.posts).toHaveLength(0);
  });

test('handshake failure and hosted search stay on the existing HTTP binding', async () => {
  const f = fixture();
  expect(await (await f.start([], { down: true }).promise).text()).toBe('HTTP');
  expect(
    await (await f.start([], { extra: { tools: [{ type: 'web_search' }] } }).promise).text(),
  ).toBe('HTTP');
  expect(f.sent).toHaveLength(0);
  expect(f.posts).toHaveLength(2);
});
