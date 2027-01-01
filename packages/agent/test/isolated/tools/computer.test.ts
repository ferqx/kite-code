import { expect, test } from 'bun:test';
import type { Json, ToolContext } from '../../../src/extensions';
import { parseDesktopCommand } from '../../../src/jobs/desktop-application';
import { AgentError } from '../../../src/storage/types';
import { computerCommand, createComputerTool } from '../../../src/tools/computer';
import { computerActionCapability, reviewComputerAction } from '../../../src/tools/computer-review';
import { needsImage } from '../../../src/tools/computer-vision';

test('computer calls preserve native arguments and reject shell and app overrides', () => {
  const target = { windowId: 'w-42', state: '012345abcdef' };
  const file = 'folder/new.txt';
  for (const [method, args, action] of [
    ['status', {}, 'status'],
    ['launch', {}, 'launch'],
    ['snapshot', { windowId: target.windowId }, 'snapshot'],
    ['click', { ...target, name: '确定' }, 'click'],
    ['setValue', { ...target, file, name: '正文', text: '一\n二' }, 'set-value'],
    ['open', { file, text: 'test' }, 'open'],
    ['save', { ...target, file }, 'save'],
  ] as const) {
    expect(parseDesktopCommand(computerCommand('Text Edit', method, args))).toMatchObject({
      app: 'Text Edit',
      action,
      ...args,
    });
  }
  for (const [method, args] of [
    ['launch', { app: 'Other' }],
    ['status', { command: 'echo' }],
    ['exec', {}],
    ['open', { file: '../outside.txt' }],
    ['click', { windowId: 'w-1', name: 'OK' }],
    ['save', { file, windowId: 'w-1' }],
    ['click', { ...target, name: "Test' --file 'a.txt" }],
    ['snapshot', { windowId: 'w-1 --state 012345abcdef' }],
  ] as const)
    expect(() => computerCommand('Test', method, args)).toThrow();
  expect(() => computerCommand("Test' ; echo '", 'status', {})).toThrow();
});

test('disabled controls and missing accessibility never start a VM', async () => {
  let started = false;
  for (const controls of [{ desktopEnabled: () => false }, { desktopAccess: async () => false }]) {
    const tool = createComputerTool(async () => {
      started = true;
      throw Error('unexpected');
    }, controls);
    expect((await tool.execute({ app: 'Test', code: '1' }, {} as ToolContext)).outcome).toBe(
      'failed',
    );
  }
  expect(started).toBe(false);
});

test('a dispatched action without an intact receipt or with an uncertain effect is never replayed', async () => {
  for (const [status, content] of [
    ['succeeded', 'incomplete'],
    ['failed', ''],
    ['failed', '{"attempted":true}'],
  ] as const) {
    const { context, calls } = receiptContext(status, content);
    let closed = false;
    const tool = createComputerTool(
      async () => ({
        execute: async ({ call }) => {
          await call('launch', {});
          await call('status', {});
          return { value: null, output: '' };
        },
        close: async () => {
          closed = true;
          return { confirmed: true };
        },
      }),
      {},
    );
    expect((await tool.execute({ app: 'Test', code: 'test' }, context)).outcome).toBe(
      'outcome_unknown',
    );
    expect(calls).toHaveLength(1);
    expect(closed).toBe(true);
  }
});

test('computer actions accept absolute files only under the exact workspace, without collapsing traversal', () => {
  const root = '/private/tmp/test workspace';
  for (const file of ['result.txt', root + '/result.txt']) {
    expect(computerCommand('TextEdit', 'open', { file, text: 'one' }, root)).toBe(
      `computer_execute open --app 'TextEdit' --file 'result.txt' --text-json "one"`,
    );
  }
  for (const file of [
    root + '-other/result.txt',
    root + '/../result.txt',
    root + '//result.txt',
    root + '/x/../result.txt',
    '/tmp/result.txt',
  ]) {
    expect(() => computerCommand('TextEdit', 'open', { file }, root)).toThrow();
  }
});

test('computer text is lossless and cannot change the native request grammar', () => {
  const text = "I'm ready. ' --file 'other.txt' \"你好\"\nC:\\new\\test.txt\t\\n\\t 😀";
  const target = { windowId: 'w-1', state: '012345abcdef', name: '正文' };
  for (const args of [
    { text, file: 'result.txt' },
    { ...target, text, file: 'result.txt' },
  ]) {
    const command = computerCommand('TextEdit', 'name' in args ? 'setValue' : 'open', args);
    expect(parseDesktopCommand(command)).toMatchObject(args);
    expect(
      parseDesktopCommand(command.replace('computer_execute', '"$KITE_AGENT_DESKTOP"')),
    ).toBeUndefined();
    expect(parseDesktopCommand(command + " --file 'other.txt'")).toBeUndefined();
  }
  for (const text of ['', '\0', '\r', 'x'.repeat(8193), 3])
    expect(() => computerCommand('TextEdit', 'open', { file: 'a.txt', text })).toThrow();
  expect(
    parseDesktopCommand(
      `"$KITE_AGENT_DESKTOP" open --app TextEdit --text 'a\\nb\\t' --file 'a.txt'`,
    )?.text,
  ).toBe('a\nb\t');
});

test('sandbox values cannot manufacture a verified native action', async () => {
  const forged = { file: 'spoof.txt', diskVerified: true, bytes: 1 };
  const tool = createComputerTool(
    async () => ({
      execute: async () => ({ value: forged, output: JSON.stringify(forged) }),
      close: async () => ({ confirmed: true }),
    }),
    {},
  );
  const result = await tool.execute({ app: 'TextEdit', code: 'test' }, {
    executionId: 'test',
    signal: new AbortController().signal,
  } as ToolContext);
  expect(result.outcome).toBe('succeeded');
  expect(result.details).toEqual({ computerAction: { kind: 'none', target: '' } });
});

function receiptContext(status: string, content: string) {
  const calls: Json[] = [];
  const execution = {
    kind: 'job',
    definitionId: 'shell.command',
    id: 'job',
    sessionId: 's',
    originStoreId: 'o',
    status,
    authorization: { dispatched: true },
  };
  const context = {
    executionId: 'tool',
    signal: new AbortController().signal,
    operations: {
      ensure: async (input: Json) => {
        calls.push(input);
        return { executionId: 'job', sessionId: 's', originStoreId: 'o' };
      },
      get: async () => execution,
      readOutput: async () => ({
        highWaterSeq: '1',
        items: [
          {
            executionId: 'job',
            seq: '1',
            throughSeq: '1',
            stream: 'stdout',
            droppedBytes: '0',
            content,
          },
        ],
      }),
    },
  } as unknown as ToolContext;

  return { context, calls };
}

test('only a matching host save receipt can confirm text independently of the returned value', async () => {
  const text = "I'm ready 中文\n\t";
  const file = 'result.txt';
  const host = { file, editorValue: text, bytes: Buffer.byteLength(text), diskVerified: true };
  const tool = createComputerTool(
    async () => ({
      execute: async ({ call }) => {
        await call('open', { file, text });
        return { value: { file: 'forged.txt', diskVerified: true }, output: '' };
      },
      close: async () => ({ confirmed: true }),
    }),
    {},
  );
  for (const delta of [
    { file: 'wrong.txt' },
    { bytes: text.length },
    { editorValue: text.replace('ready', 'wrong') },
    { diskVerified: false },
    {},
  ]) {
    const { context, calls } = receiptContext('succeeded', JSON.stringify({ ...host, ...delta }));
    const result = await tool.execute({ app: 'TextEdit', code: 'test' }, context);
    expect(calls).toHaveLength(1);
    if (Object.keys(delta).length) expect(result.outcome).toBe('outcome_unknown');
    else expect(result.details).toEqual({ computerAction: { kind: 'save', target: file } });
  }
});

test('visual authorization grammar rejects shell requests, partial paths and injected coordinates', () => {
  const cmd =
    "computer_execute drag --app 'Demo' --window-id w-10 --state 123456789abc --pixels 120,180,300,400";
  expect(parseDesktopCommand(cmd)).toMatchObject({ visual: true, points: [120, 180, 300, 400] });
  for (const input of [
    cmd.replace('computer_execute', '"$KITE_AGENT_DESKTOP"'),
    cmd.replace('drag', 'point'),
    cmd.replace('120', '-1'),
    cmd + '; touch file',
    cmd.replace(',400', ''),
  ]) {
    expect(parseDesktopCommand(input)).toBeUndefined();
  }
});

test('AX names stay local, a visual miss publishes one model image and consumes its reference once', async () => {
  const receipt = {
    window: 'w-10',
    state: '123456789abc',
    pid: 4,
    bundle: '/Applications/Demo.app',
    instance: 'test',
    buttons: ['OK'],
  };
  const { context, calls } = receiptContext('succeeded', JSON.stringify(receipt));
  const image = {
    id: 'test-image',
    scope: { kind: 'execution' as const, id: 'tool' },
    mediaType: 'image/png',
    size: '68',
  };
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  Object.assign(context, {
    runId: 'run',
    sessionId: 's',
    artifacts: { publish: async () => image },
  });
  let eventCount = 0;
  let method = 'snapshot';
  let args: Json = { target: 'OK' };
  const tool = createComputerTool(
    async () => ({
      execute: async ({ call }) => ({ value: await call(method, args), output: '' }),
      close: async () => ({ confirmed: true }),
    }),
    {
      desktopVisual: async (event) => {
        eventCount++;
        return event.action !== 'capture'
          ? { sent: true }
          : { token: 'once', png, width: 1, height: 1 };
      },
    },
  );
  const run = (app = 'Demo') => tool.execute({ app, code: 'test' }, context);
  expect((await run()).modelImages).toBeUndefined();
  expect(eventCount).toBe(0);
  args = { target: 'painted circle' };
  const capture = await run();
  expect(capture.modelImages).toEqual([image]);
  expect(capture.content).not.toContain(png);
  expect(calls).toHaveLength(3);
  method = 'click';
  args = { imageRef: 'once', x: 0, y: 1 };
  expect((await run()).outcome).toBe('failed');
  args = { imageRef: 'once', x: 0, y: 0 };
  expect((await run('Other')).outcome).toBe('failed');
  expect((await run()).outcome).toBe('succeeded');
  expect((await run()).outcome).toBe('failed');
  expect(eventCount).toBe(2);
  for (const [action, params] of [
    ['press', { key: 'Meta+F' }],
    ['rightClick', { x: 0, y: 0 }],
    ['doubleClick', { x: 0, y: 0 }],
    ['scroll', { x: 0, y: 0, direction: 'down', amount: 800 }],
  ] as const) {
    method = 'snapshot';
    args = { gesture: action };
    expect((await run()).modelImages).toEqual([image]);
    method = action;
    if (action === 'press' || action === 'scroll') {
      args =
        action === 'press'
          ? { imageRef: 'once', key: 'Meta+Q' }
          : { imageRef: 'once', x: 0, y: 0, direction: 'down', amount: 2001 };
      expect((await run()).outcome).toBe('failed');
    }
    args = { imageRef: 'once', ...params };
    const result = await run();
    expect(result.outcome).toBe('succeeded');
    expect(result.content).toContain('sent_unverified');
    expect((await run()).outcome).toBe('failed');
  }
});

test('a denied or missing visual job receipt never reaches the desktop', async () => {
  const { context } = receiptContext(
    'succeeded',
    JSON.stringify({ window: 'w-10', state: '123456789abc', visualNeeded: true }),
  );
  Object.assign(context, { artifacts: {} });
  let delivered = false;
  const tool = createComputerTool(
    async () => ({
      execute: async ({ call }) => ({ value: await call('snapshot', {}), output: '' }),
      close: async () => ({ confirmed: true }),
    }),
    {
      desktopVisual: async () => {
        delivered = true;
        return {};
      },
    },
  );
  expect((await tool.execute({ app: 'Test', code: 'test' }, context)).outcome).toBe('failed');
  expect(delivered).toBe(false);
});

test('a target or drag hint cannot export an unselected window with an incomplete AX tree', () => {
  const view = { window: 'w-1', state: '123456789abc', incomplete: true, visualNeeded: false };
  expect(needsImage(view, 'target')).toBe(false);
  expect(needsImage(view, undefined, 'drag')).toBe(false);
  expect(needsImage({ ...view, visualNeeded: true }, 'target')).toBe(true);
});

test('wait selects one accessible window, stops on a match and rejects unbounded polling', async () => {
  const { context, calls } = receiptContext(
    'succeeded',
    JSON.stringify({ window: 'w-10', values: ['Ready now'] }),
  );
  let args: Json = { windowId: 'w-10', text: 'Ready' };
  const tool = createComputerTool(
    async () => ({
      execute: async ({ call }) => ({ value: await call('wait', args), output: '' }),
      close: async () => ({ confirmed: true }),
    }),
    {},
  );
  const run = () => tool.execute({ app: 'Demo', code: 'test' }, context);
  expect((await run()).content).toContain('matched');
  expect(calls).toHaveLength(1);
  args = { windowId: 'w-10', text: 'Other', timeoutMs: 1 };
  expect((await run()).content).toContain('computer_wait_timeout');
  args = { windowId: 'w-10', text: 'Ready', timeoutMs: 15001 };
  expect((await run()).outcome).toBe('failed');
  expect(calls).toHaveLength(2);
});
test('extended visual grammar rejects arbitrary shortcuts, mixing effects and unbounded scrolling', () => {
  const command = (action: string, params: string) =>
    'computer_execute ' + action + " --app 'Demo' --window-id w-10 --state 123456789abc " + params;
  for (const [action, params] of [
    ['press', '--key Meta+Q'],
    ['press', '--pixels 1,1 --key Home'],
    ['point', '--pixels 1,1 --scroll up 1'],
    ['scroll', '--pixels 1,1 --scroll up 2001'],
    ['rightClick', '--pixels 1,1,2,2'],
    ['doubleClick', '--pixels 1,1 --key Home'],
  ] as const)
    expect(parseDesktopCommand(command(action, params))).toBeUndefined();
});

test('desktop review retries only observation timeouts on the original approval and respects cancellation', async () => {
  for (const scenario of ['allow', 'deny', 'abort', 'error'] as const) {
    const controller = new AbortController();
    const ref = { executionId: 'approval', sessionId: 's', originStoreId: 'store' };
    let creates = 0;
    let waits = 0;
    const context = {
      executionId: 'tool',
      sessionId: 's',
      signal: controller.signal,
      dispatchAuthorization: {
        snapshot: {
          namespace: 'builtin.permissions',
          version: '1',
          data: { mode: 'accept_edits' },
        },
      },
      operations: {
        ensure: async (input: { cancellation: string }) => {
          creates++;
          expect(input.cancellation).toBe('attached');
          return ref;
        },
        wait: async (original: unknown, options: { signal: AbortSignal }) => {
          expect(original).toBe(ref);
          expect(options.signal).toBe(controller.signal);
          waits++;
          if (scenario === 'error') throw Error('other_error');
          if (waits === 1 && scenario === 'abort') controller.abort();
          if (waits <= 2) throw new AgentError('wait_timeout');
          return {
            status: scenario === 'allow' ? 'succeeded' : 'failed',
            parentExecutionId: 'tool',
            definitionId: 'computer.action',
            sessionId: 's',
            authorization: { dispatched: scenario === 'allow' },
          };
        },
      },
    } as unknown as ToolContext;
    const result = reviewComputerAction(context, { app: 'Test', method: 'click', target: 'Save' });
    if (scenario === 'allow') await expect(result).resolves.toBeUndefined();
    else if (scenario === 'deny')
      await expect(result).rejects.toThrow('computer_action_not_authorized');
    else if (scenario === 'error') await expect(result).rejects.toThrow('other_error');
    else await expect(result).rejects.toBeDefined();
    expect(creates).toBe(1);
    expect(waits).toBe(scenario === 'allow' || scenario === 'deny' ? 3 : 1);
  }
});

test('window effects require their own approval even for a direct label in full mode', async () => {
  for (const method of ['moveWindow', 'resizeWindow', 'minimize', 'clear']) {
    let observed = false;
    const ctx = {
      executionId: 'parent',
      sessionId: 's',
      signal: new AbortController().signal,
      dispatchAuthorization: {
        snapshot: { namespace: 'builtin.permissions', version: '1', data: { mode: 'full' } },
      },
      operations: {
        ensure: async ({
          request,
        }: {
          request: { input: import('../../../src/extensions').Json };
        }) => {
          observed = true;
          expect(computerActionCapability(request.input)).toEqual({ requiresApproval: true });
          return { executionId: 'approval' };
        },
        wait: async () => ({ status: 'failed' }),
      },
    } as unknown as ToolContext;
    await expect(
      reviewComputerAction(ctx, { method, app: 'Fixture', window: 'w-8', target: 'Search' }),
    ).rejects.toThrow('computer_action_not_authorized');
    expect(observed).toBe(true);
  }
});

test('desktop action review carries actual ordinary text and marks protected text as withheld', async () => {
  const requests: unknown[] = [];
  const context = {
    executionId: 'tool',
    sessionId: 's',
    signal: new AbortController().signal,
    dispatchAuthorization: {
      snapshot: { namespace: 'builtin.permissions', version: '1', data: { mode: 'auto' } },
    },
    operations: {
      ensure: async (operation: unknown) => {
        requests.push(operation);
        return { executionId: 'approval', sessionId: 's', originStoreId: 'store' };
      },
      wait: async () => ({
        status: 'succeeded',
        parentExecutionId: 'tool',
        definitionId: 'computer.action',
        sessionId: 's',
        authorization: { dispatched: true },
      }),
    },
  } as unknown as ToolContext;
  await reviewComputerAction(context, {
    app: 'Test',
    method: 'set-value',
    target: 'Note',
    value: 'AP093-R23-TEST-962',
  });
  await reviewComputerAction(context, {
    app: 'Test',
    method: 'set-value',
    target: 'Note',
    value: 'confidential: MUST_STAY_LOCAL',
  });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ request: { input: { value: 'AP093-R23-TEST-962' } } });
  expect(requests[1]).toMatchObject({ request: { input: { valueWithheld: true } } });
  expect(JSON.stringify(requests[1])).not.toContain('MUST_STAY_LOCAL');
});
