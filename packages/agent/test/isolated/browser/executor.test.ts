import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json } from '../../../src/extensions';
import { ownedProcessKernelState } from '../../../src/platform/process/owned-process-observation';
import {
  BrowserExecutorStartupError,
  createBrowserExecutor,
} from '../../../src/tools/browser/executor';
import { createExecutorCpuBudget } from '../../../src/tools/browser/executor/cpu-budget';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-executor-test-')));
const built = await Bun.build({
  entrypoints: [
    join(import.meta.dir, '../../../src/tools/browser/executor/worker.ts'),
    join(import.meta.dir, '../../../src/mcp/stdio-guardian.ts'),
  ],
  target: 'bun',
  outdir: root,
  naming: '[name].js',
});
if (!built.success) throw Error('fixture_build_failed');
afterAll(() => rmSync(root, { recursive: true, force: true }));
const macTest = process.platform === 'darwin' ? test : test.skip;
const signal = () => new AbortController().signal;
const fixture = () =>
  createBrowserExecutor({
    scope: crypto.randomUUID(),
    workerPath: join(root, 'worker.js'),
    guardianPath: join(root, 'stdio-guardian.js'),
  });

macTest(
  'evaluation failure preserves the same suspended VM and variables for the next batch',
  async () => {
    const executor = await fixture();
    try {
      await executor.execute({
        code: 'var retained = 7;',
        signal: signal(),
        call: async () => null,
      });
      expect(
        await executor.execute({
          code: 'throw new TypeError("known_evaluation");',
          signal: signal(),
          call: async () => null,
        }),
      ).toMatchObject({ failure: { kind: 'evaluation', message: 'TypeError: known_evaluation' } });
      const budget = createExecutorCpuBudget(executor.readProcessEvidence().root!);
      try {
        expect(budget.isSuspended()).toBe(true);
      } finally {
        budget.close();
      }
      expect(
        await executor.execute({
          code: 'retained += 1; retained',
          signal: signal(),
          call: async () => null,
        }),
      ).toEqual({ value: 8, output: '' });
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest(
  'old timer and promise continuations cannot borrow a later batch API identity',
  async () => {
    const executor = await fixture();
    const seen: string[] = [];
    const call = async (method: string) => {
      seen.push(method);
      return null;
    };
    try {
      await executor.execute({
        code: 'var late = new Promise(resolve => setTimeout(resolve, 60)).then(() => browser.finish()).catch(() => null); 7',
        signal: signal(),
        call,
      });
      await executor.execute({
        code: 'await new Promise(resolve => setTimeout(resolve, 150)); await browser.screenshot()',
        signal: signal(),
        call,
      });
      expect(seen).toEqual(['screenshot']);
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest(
  'OS sandbox runs persistent await and page handles over the original owned-program channel',
  async () => {
    const executor = await fixture();
    const calls: unknown[] = [];
    const call = async (method: string, args: unknown): Promise<Json> => {
      calls.push([method, args]);
      return method === 'open'
        ? 'opaque-page'
        : method === 'dialogs'
          ? { dialogs: [] }
          : { snapshot: 'verified' };
    };
    try {
      expect(
        await executor.execute({
          code: 'var p = await browser.open("http://localhost/example"); var count = 4; const signature="kept"; let mutable=1; await p.dialogs(); await p.snapshot()',
          signal: signal(),
          call,
        }),
      ).toMatchObject({ value: { snapshot: 'verified' } });
      expect(
        await executor.execute({
          code: 'count += mutable; console.log(signature, p.id); count',
          signal: signal(),
          call,
        }),
      ).toEqual({ value: 5, output: 'kept opaque-page\n' });
      expect(calls).toEqual([
        ['open', { url: 'http://localhost/example' }],
        ['dialogs', { id: 'opaque-page' }],
        ['snapshot', { id: 'opaque-page' }],
      ]);
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest(
  'API failure is sticky even when caught, and queued dependent calls never reach host',
  async () => {
    const executor = await fixture();
    const seen: string[] = [];
    try {
      await expect(
        executor.execute({
          code: 'try { await browser.finish() } catch {} await browser.screenshot()',
          signal: signal(),
          call: async (method) => {
            seen.push(method);
            throw Error('explicit_denial');
          },
        }),
      ).rejects.toThrow('browser_executor_failed');
      expect(seen).toEqual(['finish']);
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest('deadline terminates an actual infinite loop and closes its owned tree', async () => {
  const executor = await fixture();
  await expect(
    executor.execute({
      code: 'while (true) {}',
      signal: signal(),
      call: async () => null,
      timeoutMs: 100,
    }),
  ).rejects.toThrow('browser_executor_timeout');
  expect(await executor.close()).toEqual({ confirmed: true });
});

macTest(
  'cancellation hard-stops code after API dispatch and prevents subsequent calls',
  async () => {
    const executor = await fixture();
    const cancellation = new AbortController();
    let count = 0;
    await expect(
      executor.execute({
        code: 'await browser.finish(); await browser.screenshot()',
        signal: cancellation.signal,
        call: async () => {
          count++;
          cancellation.abort();
          return null;
        },
      }),
    ).rejects.toThrow('browser_executor_cancelled');
    expect(count).toBe(1);
    expect(await executor.close()).toEqual({ confirmed: true });
  },
);

macTest(
  'OS denies private-file reads, writes and subprocesses without removing JS globals',
  async () => {
    const executor = await fixture();
    const secret = join(root, 'synthetic-secret');
    writeFileSync(secret, 'SYNTHETIC_PRIVATE_MATERIAL');
    const dataAlias = `/System/Volumes/Data${secret}`;
    const original = statSync(secret, { bigint: true }),
      alias = statSync(dataAlias, { bigint: true });
    expect([alias.dev, alias.ino]).toEqual([original.dev, original.ino]);
    try {
      const value = await executor.execute({
        code: `var failures = []; for (var action of [async () => await Bun.file(${JSON.stringify(secret)}).text(), async () => await Bun.file(${JSON.stringify(dataAlias)}).text(), async () => await Bun.write(${JSON.stringify(secret)}, "changed"), async () => Bun.spawn(["/bin/echo", "forbidden"])]) { try { await action(); failures.push(false) } catch { failures.push(true) } }; failures`,
        signal: signal(),
        call: async () => null,
      });
      expect(value.value).toEqual([true, true, true, true]);
      expect(readFileSync(secret, 'utf8')).toBe('SYNTHETIC_PRIVATE_MATERIAL');
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest(
  'actual TCP and Unix listeners accept host controls but zero sandbox connections',
  async () => {
    let accepted = 0;
    const tcp = createServer((socket) => {
      accepted++;
      socket.end();
    });
    const unix = createServer((socket) => {
      accepted++;
      socket.end();
    });
    const unixPath = join(root, 'network.sock');
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => unix.listen(unixPath, resolve));
    const port = (tcp.address() as { port: number }).port;
    const targets = [{ hostname: '127.0.0.1', port }, { unix: unixPath }];
    const executor = await fixture();
    try {
      const socket = {
        open(value: Bun.Socket<undefined>) {
          value.end();
        },
        data() {},
      };
      for (const target of targets) {
        if (target.unix !== undefined) await Bun.connect({ unix: target.unix, socket });
        else await Bun.connect({ hostname: target.hostname, port: target.port, socket });
      }
      await Bun.sleep(25);
      expect(accepted).toBe(2);
      accepted = 0;
      const result = await executor.execute({
        code: `var denied = []; for(var target of ${JSON.stringify(targets)}) { try { await Bun.connect({...target, socket:{open(s){s.end()},data(){}}}); denied.push(false) } catch { denied.push(true) } }; denied`,
        signal: signal(),
        call: async () => null,
      });
      expect(result.value).toEqual([true, true]);
      expect(accepted).toBe(0);
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
      await Promise.all(
        [tcp, unix].map(
          (server) =>
            new Promise<void>((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            ),
        ),
      );
    }
  },
);

macTest('missing fixed runtime assets report unavailable without a fallback process', async () => {
  try {
    await createBrowserExecutor({
      scope: 'missing',
      workerPath: join(root, 'missing.js'),
      guardianPath: join(root, 'stdio-guardian.js'),
    });
    throw Error('expected_startup_failure');
  } catch (error) {
    expect(error).toBeInstanceOf(BrowserExecutorStartupError);
    expect((error as BrowserExecutorStartupError).cleanupConfirmed).toBe(true);
    expect((error as Error).message).toBe('browser_executor_unavailable');
    expect((error as BrowserExecutorStartupError).startupStage).toBe('assets');
  }
});

macTest(
  'host approval wait pauses wall budget while kernel CPU budget still kills a spinning caller',
  async () => {
    const executor = await fixture();
    try {
      expect(
        await executor.execute({
          code: 'await browser.screenshot()',
          signal: signal(),
          timeoutMs: 100,
          call: async () => {
            await Bun.sleep(250);
            return 'allowed';
          },
        }),
      ).toMatchObject({ value: 'allowed' });
      const started = performance.now();
      await expect(
        executor.execute({
          code: 'browser.screenshot(); while (true) {}',
          signal: signal(),
          timeoutMs: 100,
          call: async () => {
            await Bun.sleep(250);
            return 'too late';
          },
        }),
      ).rejects.toThrow('browser_executor_timeout');
      expect(performance.now() - started).toBeLessThan(1000);
      expect(await executor.close()).toEqual({ confirmed: true });
    } finally {
      await executor.close();
    }
  },
);

macTest('forged replayed worker RPC IDs are rejected before the host dispatch', async () => {
  const executor = await fixture();
  let calls = 0;
  try {
    await expect(
      executor.execute({
        code: 'process.stdout.write(JSON.stringify({type:"call",batch:1,id:2,method:"forged",args:null})+"\\n"); await new Promise(() => {})',
        signal: signal(),
        call: async () => {
          calls++;
          return null;
        },
      }),
    ).rejects.toThrow('browser_executor_call_limit');
    expect(calls).toBe(0);
    expect(await executor.close()).toEqual({ confirmed: true });
  } finally {
    await executor.close();
  }
});

macTest('distinct host scopes have distinct JavaScript state', async () => {
  const a = await fixture(),
    b = await fixture();
  try {
    await a.execute({ code: 'var onlyA = 42', signal: signal(), call: async () => null });
    expect(
      await b.execute({ code: 'typeof onlyA', signal: signal(), call: async () => null }),
    ).toMatchObject({ value: 'undefined' });
    expect(a.scope).not.toBe(b.scope);
  } finally {
    expect(await a.close()).toEqual({ confirmed: true });
    expect(await b.close()).toEqual({ confirmed: true });
  }
});

macTest(
  'rejected top-level await returns a real evaluation failure without destroying its VM',
  async () => {
    const executor = await fixture();
    expect(
      await executor.execute({
        code: 'await Promise.reject(Error("synthetic_failure"))',
        signal: signal(),
        call: async () => null,
      }),
    ).toMatchObject({ failure: { kind: 'evaluation', message: 'Error: synthetic_failure' } });
    expect(await executor.close()).toEqual({ confirmed: true });
  },
);

for (const [name, code, expected] of [
  ['missing browser method', 'await browser.help()', /TypeError:.*browser\.help/],
  [
    'rejected top-level await',
    'await Promise.reject(Object.assign(new TypeError("synthetic_rejected_await"), {privateDetail:"DIAGNOSTIC_PRIVATE_SENTINEL"}))',
    /TypeError:.*synthetic_rejected_await/,
  ],
  ['long UTF8 message', 'await Promise.reject(Error("雪".repeat(400)))', /Error:.*雪/],
  [
    'synchronous exception',
    'throw new ReferenceError("synthetic_sync_failure")',
    /ReferenceError:.*synthetic_sync_failure/,
  ],
  [
    'private stack',
    'await Promise.reject(Object.assign(Error("synthetic_stack_message"), {stack: "Error: synthetic_stack_message\\n    at DIAGNOSTIC_PRIVATE_SENTINEL"}))',
    /Error:.*synthetic_stack_message/,
  ],
  [
    'non-Error rejection',
    'await Promise.reject({privateDetail:"DIAGNOSTIC_PRIVATE_SENTINEL"})',
    /browser_executor_evaluation_failed/,
  ],
] as const)
  macTest(
    `packaged worker preserves a bounded safe diagnostic for ${name} and can be reused`,
    async () => {
      const executor = await fixture();
      let calls = 0;
      try {
        const result = await executor.execute({
          code,
          signal: signal(),
          call: async () => {
            calls++;
            return null;
          },
        });
        expect(result.failure?.kind).toBe('evaluation');
        const message = result.failure!.message;
        expect(message).toMatch(expected);
        expect(Buffer.byteLength(message, 'utf8')).toBeLessThanOrEqual(512);
        expect(message).not.toContain('\n');
        expect(message).not.toContain('DIAGNOSTIC_PRIVATE_SENTINEL');
        expect(message).not.toContain('browser-use:');
        expect(message).not.toContain('\u001b');
        expect(message).not.toContain('\ufffd');
        expect(calls).toBe(0);
        expect(
          await executor.execute({ code: '42', signal: signal(), call: async () => null }),
        ).toEqual({ value: 42, output: '' });
        expect(await executor.close()).toEqual({ confirmed: true });
      } finally {
        await executor.close();
      }
    },
  );

macTest('forged done cannot leave generated code running between batches', async () => {
  const executor = await fixture();
  try {
    expect(
      await executor.execute({
        code: 'process.stdout.write(JSON.stringify({type:"done",batch:1,pending:0,value:"forged"})+"\\n"); while(true){}',
        signal: signal(),
        call: async () => null,
      }),
    ).toMatchObject({ value: 'forged' });
    const budget = createExecutorCpuBudget(executor.readProcessEvidence().root!);
    try {
      expect(budget.isSuspended()).toBe(true);
      const before = budget.read();
      await Bun.sleep(100);
      expect(budget.isSuspended()).toBe(true);
      // Kernel accounting may charge a few microseconds after SSTOP; a genuine
      // running dead loop would consume the whole interval.
      expect(budget.read() - before).toBeLessThan(1000000n);
    } finally {
      budget.close();
    }
    await expect(
      executor.execute({ code: '42', signal: signal(), timeoutMs: 100, call: async () => null }),
    ).rejects.toThrow('browser_executor_timeout');
    expect(await executor.close()).toEqual({ confirmed: true });
  } finally {
    await executor.close();
  }
});

macTest(
  'parent SIGKILL closes the private channel and original guardian kills sandbox dead loop',
  async () => {
    const source = join(root, 'parent-fixture.ts');
    writeFileSync(
      source,
      `import {createBrowserExecutor} from ${JSON.stringify(join(import.meta.dir, '../../../src/tools/browser/executor/index.ts'))};
const executor=await createBrowserExecutor({scope:'parent-death',workerPath:${JSON.stringify(join(root, 'worker.js'))},guardianPath:${JSON.stringify(join(root, 'stdio-guardian.js'))}});
await executor.execute({code:'await browser.screenshot(); while(true){}',signal:new AbortController().signal,timeoutMs:30000,call:async()=>{console.log(JSON.stringify(executor.readProcessEvidence()));return null;}});`,
    );
    const parentBuilt = await Bun.build({
      entrypoints: [source],
      target: 'bun',
      outdir: root,
      naming: 'parent-fixture.js',
    });
    expect(parentBuilt.success).toBe(true);
    const child = Bun.spawn([process.execPath, parentBuilt.outputs[0]!.path], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    try {
      const reader = child.stdout.getReader();
      let bytes = '';
      while (!bytes.includes('\n')) {
        const read = await reader.read();
        if (read.done) throw Error('parent_fixture_ended_before_ready');
        bytes += new TextDecoder().decode(read.value);
      }
      reader.releaseLock();
      const evidence = JSON.parse(bytes.slice(0, bytes.indexOf('\n')));
      expect(evidence.phase).toBe('ready');
      child.kill('SIGKILL');
      await child.exited;
      const until = Date.now() + 4000;
      const identities = [evidence.broker, evidence.guardian, evidence.root];
      while (
        identities.some((identity) => ownedProcessKernelState(identity) !== 'absent') &&
        Date.now() < until
      )
        await Bun.sleep(20);
      expect(identities.map((identity) => ownedProcessKernelState(identity))).toEqual([
        'absent',
        'absent',
        'absent',
      ]);
    } finally {
      child.kill('SIGKILL');
      await child.exited;
    }
  },
);

macTest(
  'Host-classified failure blocks caught and queued dependencies but retains the VM',
  async () => {
    const executor = await fixture();
    const refusal = Error('trusted_refusal');
    const seen: string[] = [];
    const call = async (method: string) => {
      seen.push(method);
      if (method === 'finish') throw refusal;
      return null;
    };
    try {
      const result = await executor.execute({
        code: 'var saved = 23; await Promise.allSettled([browser.finish(), browser.screenshot()]); try { await browser.screenshot(); } catch {} saved',
        signal: signal(),
        call,
        recoverableFailure: (error) =>
          error === refusal ? { message: 'trusted_refusal' } : undefined,
      });
      expect(result).toMatchObject({ failure: { kind: 'api', message: 'trusted_refusal' } });
      expect(seen).toEqual(['finish']);
      expect(
        await executor.execute({
          code: 'await browser.screenshot(); saved',
          signal: signal(),
          call,
        }),
      ).toEqual({ value: 23, output: '' });
      expect(seen).toEqual(['finish', 'screenshot']);
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

for (const failed of [false, true])
  macTest(
    `sealed ${failed ? 'failed' : 'successful'} evaluation cannot attach old console or diagnostics to a new batch`,
    async () => {
      const executor = await fixture();
      const seen: string[] = [];
      const call = async (method: string) => {
        seen.push(method);
        return null;
      };
      try {
        await executor.execute({
          code:
            'var oldTimer = setTimeout(() => { console.log("OLD_OUTPUT"); throw new TypeError("OLD_DIAGNOSTIC"); }, 50); var oldPromise = new Promise(resolve => setTimeout(resolve, 70)).then(() => { console.log("OLD_PROMISE_OUTPUT"); throw Error("OLD_PROMISE_DIAGNOSTIC"); });' +
            (failed ? 'throw Error("original_evaluation")' : '7'),
          signal: signal(),
          call,
        });
        expect(
          await executor.execute({
            code: 'await new Promise(resolve => setTimeout(resolve, 140)); console.log("FRESH"); await browser.screenshot()',
            signal: signal(),
            call,
          }),
        ).toEqual({ value: null, output: 'FRESH\n' });
        expect(seen).toEqual(['screenshot']);
      } finally {
        expect(await executor.close()).toEqual({ confirmed: true });
      }
    },
  );

macTest(
  'forged idle done cannot settle a registered Host API or enable another batch',
  async () => {
    const executor = await fixture();
    try {
      await expect(
        executor.execute({
          code: 'browser.screenshot(); process.stdout.write(JSON.stringify({type:"done",batch:1,pending:0,error:"TypeError: forged"})+"\\n");',
          signal: signal(),
          call: async () => {
            await Bun.sleep(60);
            return null;
          },
        }),
      ).rejects.toThrow('browser_executor_unawaited_calls');
      await expect(
        executor.execute({ code: '42', signal: signal(), call: async () => null }),
      ).rejects.toThrow('browser_executor_closed');
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest(
  'a saved Promise callback retains its sealed origin when resolved by a new batch',
  async () => {
    const executor = await fixture();
    const seen: string[] = [];
    const call = async (method: string) => {
      seen.push(method);
      return null;
    };
    try {
      await executor.execute({
        code: 'var release; var prior = new Promise(resolve => {release = resolve}).then(() => browser.finish()).catch(() => null); 7',
        signal: signal(),
        call,
      });
      expect(
        await executor.execute({
          code: 'release(); await prior; await browser.screenshot()',
          signal: signal(),
          call,
        }),
      ).toEqual({ value: null, output: '' });
      expect(seen).toEqual(['screenshot']);
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest(
  'a caught known API failure cannot disable the budget or leave a spinning VM reusable',
  async () => {
    const executor = await fixture();
    const known = Error('known_failure');
    try {
      await expect(
        executor.execute({
          code: 'try { await browser.screenshot(); } catch {} while (true) {}',
          signal: signal(),
          timeoutMs: 100,
          call: async () => {
            throw known;
          },
          recoverableFailure: (error) =>
            error === known ? { message: 'known_failure' } : undefined,
        }),
      ).rejects.toThrow('browser_executor_timeout');
      await expect(
        executor.execute({ code: '42', signal: signal(), call: async () => null }),
      ).rejects.toThrow('browser_executor_closed');
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
);

macTest(
  'one real isolated browser cell can complete 100 sequential calls and return multi-frame Unicode output',
  async () => {
    const executor = await fixture();
    let calls = 0;
    try {
      const result = await executor.execute({
        code: 'for(let i=0;i<100;i++) await browser.tabs.list(); console.log("界".repeat(35000)); return "🪁".repeat(300000)',
        signal: signal(),
        call: async () => {
          calls++;
          return [];
        },
      });
      expect(calls).toBe(100);
      expect(result.value).toBe('🪁'.repeat(300000));
      expect(result.output).toBe(`${'界'.repeat(35000)}\n`);
      // The retained environment can continue after exceeding the old 64 KiB lifetime quota.
      expect(
        await executor.execute({ code: 'return 7', signal: signal(), call: async () => null }),
      ).toEqual({ value: 7, output: '' });
    } finally {
      expect(await executor.close()).toEqual({ confirmed: true });
    }
  },
  30000,
);

macTest(
  'guest pending flood stops before exceeding the unfinished-request budget without replay',
  async () => {
    const executor = await fixture();
    let calls = 0;
    try {
      await expect(
        executor.execute({
          code: 'await Promise.all(Array.from({length:5000},()=>browser.tabs.list()))',
          signal: signal(),
          call: async () => {
            calls++;
            await Bun.sleep(20);
            return [];
          },
        }),
      ).rejects.toThrow(/browser_executor_(?:call_limit|unawaited_calls)/);
      expect(calls).toBeLessThanOrEqual(256);
      expect(await executor.close()).toEqual({ confirmed: true });
    } finally {
      await executor.close();
    }
  },
  30000,
);
