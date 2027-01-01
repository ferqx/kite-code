import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { createBrowserWebMcp } from '../../electron/browser-webmcp';

const request = { name: 'lookup', input: { city: 'Paris' } };
const current = () => true;
const signal = new AbortController().signal;
function fixture(optIn = true) {
  const events = new EventEmitter();
  const frame = {
    id: 'main',
    loaderId: 'first',
    url: 'https://test.invalid/',
    securityOrigin: 'https://test.invalid',
  };
  const tool = {
    name: 'lookup',
    frameId: 'main',
    inputSchema: {
      type: 'object',
      properties: { city: { type: 'string', description: 'Never display this' } },
      required: ['city'],
    },
  };
  const input = JSON.stringify(request.input);
  const state = {
    approved: true,
    duplicate: false,
    cancelEvent: true,
    confirm: () => {},
    disable: () => {},
    start: () => {},
    reply: Promise.resolve(),
    startEvent: true,
    cancelReply: Promise.resolve(),
    marks: 0,
    invokes: 0,
    confirmations: 0,
    cancels: 0,
  };
  const emit = (method: string, params: object) =>
    events.emit('message', {}, `WebMCP.${method}`, params);
  const complete = (output: string) =>
    emit('toolResponded', { invocationId: 'native', status: 'Completed', output });
  const debuggerApi = Object.assign(events, {
    isAttached: () => true,
    async sendCommand(command: string, args: unknown) {
      switch (command) {
        case 'Page.getFrameTree':
          return { frameTree: { frame: { ...frame } } };
        case 'WebMCP.enable':
          emit('toolsAdded', { tools: state.duplicate ? [tool, tool] : [tool] });
          return {};
        case 'WebMCP.disable':
          state.disable();
          return {};
        case 'WebMCP.invokeTool':
          state.invokes++;
          expect(args).toEqual({ frameId: 'main', toolName: 'lookup', input: request.input });
          if (state.startEvent)
            emit('toolInvoked', {
              invocationId: 'native',
              frameId: 'main',
              toolName: 'lookup',
              input,
            });
          state.start();
          await state.reply;
          return { invocationId: 'native' };
        case 'WebMCP.cancelInvocation':
          expect(args).toEqual({ invocationId: 'native' });
          state.cancels++;
          if (state.cancelEvent)
            emit('toolResponded', { invocationId: 'native', status: 'Canceled' });
          await state.cancelReply;
          return {};
        default:
          throw Error(command);
      }
    },
  });
  const api = createBrowserWebMcp(
    { debugger: debuggerApi as unknown as Electron.Debugger, getURL: () => frame.url },
    async (details) => {
      state.confirmations++;
      expect(details).toEqual({ ...request, url: frame.url, origin: frame.securityOrigin });
      state.confirm();
      return state.approved;
    },
    optIn,
  );
  const list = () => api.list(current, signal);
  const invoke = (value = request) =>
    api.invoke(value, current, signal, () => {
      state.marks++;
    });
  const change = () => emit('toolsRemoved', { tools: [tool] });
  return { state, frame, events, api, list, invoke, complete, change, tool, emit };
}
async function refused(work: Promise<unknown>) {
  expect(
    await work.then(
      () => false,
      () => true,
    ),
  ).toBe(true);
}
test('WebMCP defaults to discovery and exposes only bounded ordinary fields on opt-in', async () => {
  for (const enabled of [false, true]) {
    const f = fixture(enabled);
    try {
      const report = await f.list();
      expect(report.invocable).toBe(enabled);
      expect(report.tools).toEqual([
        {
          name: 'lookup',
          readOnlyHint: false,
          invocable: enabled,
          ...(enabled ? { inputType: 'string', inputKeys: ['city'], requiredKeys: ['city'] } : {}),
        },
      ]);
      await refused(f.invoke({ name: 'lookup', input: { city: 'session token' } }));
      expect(f.state.confirmations).toBe(0);
    } finally {
      await f.api.dispose();
    }
  }
  const f = fixture();
  f.tool.inputSchema.properties.city.description = 'password';
  expect((await f.list()).invocable).toBe(false);
  await refused(f.invoke());
  expect(f.state.confirmations).toBe(0);
  await f.api.dispose();
});
test('WebMCP rejects duplicate registration, denial, declaration loss and loader replacement before dispatch', async () => {
  for (const mode of ['duplicate', 'denied', 'change', 'reload']) {
    const f = fixture();
    try {
      if (mode === 'duplicate') {
        f.state.duplicate = true;
        await refused(f.list());
      } else {
        await f.list();
        if (mode === 'denied') f.state.approved = false;
        if (mode === 'change') f.state.confirm = f.change;
        if (mode === 'reload')
          f.state.confirm = () => {
            f.frame.loaderId = 'next';
          };
        await refused(f.invoke());
      }
      expect(f.state.invokes).toBe(0);
      expect(f.state.marks).toBe(0);
    } finally {
      await f.api.dispose();
    }
  }
});
test('WebMCP correlates early events and filters sensitive output, invalid handles and reload during teardown', async () => {
  for (const mode of ['ok', 'secret', 'reload']) {
    const f = fixture();
    await f.list();
    f.state.start = () => f.complete(mode === 'secret' ? 'token value' : 'sample-ok');
    const { handle } = await f.invoke();
    expect(f.state.marks).toBe(1);
    await refused(f.api.cancel({ handle: 'native' }, current, signal));
    if (mode === 'reload')
      f.state.disable = () => {
        f.frame.loaderId = 'next';
      };
    expect(await f.api.result({ handle }, current, signal)).toEqual({
      handle,
      status: mode === 'reload' ? 'outcome_unknown' : 'completed',
      ...(mode === 'ok' ? { output: 'sample-ok' } : {}),
    });
    expect(f.state.cancels).toBe(0);
    await f.api.dispose();
  }
});
test('WebMCP waits remain pending, cancellation requires a terminal event, dispose never repeats cancellation', async () => {
  for (const mode of ['confirmed', 'missing', 'dispose', 'changed', 'reloaded']) {
    const f = fixture();
    await f.list();
    const { handle } = await f.invoke();
    expect((await f.api.result({ handle, timeoutMs: 5 }, current, signal)).status).toBe('pending');
    if (mode === 'changed') {
      f.change();
      await Bun.sleep(5);
      expect((await f.api.result({ handle }, current, signal)).status).toBe('outcome_unknown');
    } else if (mode === 'reloaded') f.frame.loaderId = 'next';
    else if (mode !== 'dispose') {
      f.state.cancelEvent = mode === 'confirmed';
      expect((await f.api.cancel({ handle, timeoutMs: 20 }, current, signal)).status).toBe(
        mode === 'confirmed' ? 'cancelled' : 'outcome_unknown',
      );
    }
    if (mode === 'missing' || mode === 'reloaded') {
      await expect(f.api.dispose()).rejects.toThrow('browser_page_webmcp_unconfirmed');
    } else await f.api.dispose();
    expect(f.state.cancels).toBe(mode === 'reloaded' ? 0 : 1);
    expect(f.events.listenerCount('message')).toBe(0);
  }
});

test('disposal fences an invocation even before its command reply, and never cancels a completed call', async () => {
  for (const complete of [true, false]) {
    const f = fixture();
    const started = Promise.withResolvers<void>(),
      reply = Promise.withResolvers<void>();
    f.state.start = () => started.resolve();
    f.state.reply = reply.promise;
    await f.list();
    const invocation = refused(f.invoke());
    await started.promise;
    const first = f.api.dispose(),
      second = f.api.dispose();
    expect(f.state.cancels).toBe(0);
    if (complete) f.complete('done');
    reply.resolve();
    await Promise.all([first, second, invocation]);
    expect(f.state.cancels).toBe(complete ? 0 : 1);
    expect(f.events.listenerCount('message')).toBe(0);
    expect(f.events.listenerCount('detach')).toBe(0);
    await f.api.dispose();
    await refused(f.invoke());
  }
});

test('cleanup waits for the actual start event and terminal even after the cancellation ACK', async () => {
  const f = fixture();
  f.state.startEvent = false;
  f.state.cancelEvent = false;
  await f.list();
  await f.invoke();
  let done = false;
  const closing = f.api.dispose().then(() => {
    done = true;
  });
  await Bun.sleep(5);
  expect(f.state.cancels).toBe(0);
  f.emit('toolInvoked', {
    invocationId: 'native',
    frameId: 'main',
    toolName: 'lookup',
    input: JSON.stringify(request.input),
  });
  await Bun.sleep(5);
  expect(f.state.cancels).toBe(1);
  expect(done).toBe(false);
  f.emit('toolResponded', { invocationId: 'native', status: 'Canceled' });
  await closing;
  expect(done).toBe(true);
});

test('cancel and dispose share one cancellation when a terminal precedes the command reply', async () => {
  const f = fixture();
  const reply = Promise.withResolvers<void>();
  f.state.cancelReply = reply.promise;
  await f.list();
  const { handle } = await f.invoke();
  const cancellation = f.api.cancel({ handle }, current, signal);
  await Bun.sleep(5);
  expect(f.state.cancels).toBe(1);
  await f.api.dispose();
  reply.resolve();
  expect((await cancellation).status).toBe('outcome_unknown');
  expect(f.state.cancels).toBe(1);
});

test('cleanup refuses a replacement debugger, mismatched invocation or changed loader', async () => {
  for (const mode of ['detach', 'wrong-id', 'loader']) {
    const f = fixture();
    await f.list();
    await f.invoke();
    if (mode === 'detach') f.events.emit('detach');
    if (mode === 'wrong-id')
      f.emit('toolResponded', { invocationId: 'foreign', status: 'Canceled' });
    if (mode === 'loader') f.frame.loaderId = 'replacement';
    await expect(f.api.dispose()).rejects.toThrow('browser_page_webmcp_unconfirmed');
    await expect(f.api.dispose()).rejects.toThrow('browser_page_webmcp_unconfirmed');
    expect(f.state.cancels).toBe(0);
    expect(f.events.listenerCount('message')).toBe(0);
  }
});
