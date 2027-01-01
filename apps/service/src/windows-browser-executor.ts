import variant from '@jitl/quickjs-wasmfile-release-sync';
import {
  type BrowserCodeExecutor,
  browserGuestSource,
  browserRoleText,
  browserScriptCodeBytes,
  browserScriptOutputBytes,
  browserScriptPendingCalls,
  browserScriptResultBytes,
  browserScriptWireBytes,
  prepareBrowserCells,
} from '@kite-ai/agent/browser/executor';
import type { Json } from '@kite-ai/agent/extensions';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';

// QuickJS JS_EVAL_FLAG_ASYNC runs a global script with top-level await and
// returns a promise for {value}. Unlike a function wrapper this preserves
// lexical bindings between cells without replaying any earlier source.
const asyncGlobal = 1 << 7;

function bootstrap() {
  return `
const kiteBridge = (() => {
  let queue, done, failed, output;
  const stringify = JSON.stringify;
  const request = (method, args) => new Promise((resolve, reject) => {
    if (queue.length >= ${browserScriptPendingCalls}) { failed = true; reject(Error('browser_executor_call_limit')); return; }
    queue.push({method, args, resolve});
  });
  const snapshot = async promise => {
    const { data, text } = await promise;
    return Object.defineProperty(data, 'text', { value: text });
  };
  globalThis.browser = Object.freeze((${browserGuestSource()})(request,snapshot));
  globalThis.console = Object.freeze({ log(...args) {
    output += args.map(v => typeof v === 'string' ? v : stringify(v)).join(' ') + '\\n';
    if (output.length > ${browserScriptOutputBytes}) throw Error('output_limit');
  }});
  return Object.freeze({
    start() { queue = []; done = undefined; failed = false; output = ''; },
    bind(promise) {
      promise.then(
        result => { done = stringify({ value: result.value ?? null, output }); },
        () => { failed = true; }
      );
    },
    read() {
      if (failed || (done && queue.length)) return 'failed';
      if (done) return 'done' + done;
      if (!queue.length) return 'failed';
      const { method, args } = queue[0];
      return 'call' + stringify({ method, args });
    },
    output() { return output; },
    respond(value) { queue.shift().resolve(value); }
  });
})();
`;
}

export async function createWindowsBrowserExecutor(
  scope: string,
  wasm: Uint8Array,
): Promise<BrowserCodeExecutor> {
  if (!scope) throw Error('browser_executor_configuration');
  const module = await newQuickJSWASMModuleFromVariant(
    newVariant(variant, { wasmBinary: wasm.slice().buffer }),
  );
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(64 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  runtime.removeModuleLoader();
  const vm = runtime.newContext();
  let closed = false;
  let active = false;
  let deadline = performance.now() + 15000;
  let signal: AbortSignal | undefined;
  const expired = () => closed || !!signal?.aborted || performance.now() >= deadline;
  runtime.setInterruptHandler(expired);
  const prepare = prepareBrowserCells();
  function evaluate(source: string, cell = false) {
    const result = vm.evalCode(source, 'browser.js', cell ? asyncGlobal : { type: 'global' });
    try {
      if (result.error) throw Error('browser_executor_evaluation_failed');
      if (cell) {
        const bind = vm.evalCode('kiteBridge.bind');
        try {
          if (bind.error) throw Error('browser_executor_evaluation_failed');
          const bound = vm.callFunction(bind.value, vm.undefined, result.value);
          try {
            if (bound.error) throw Error('browser_executor_evaluation_failed');
          } finally {
            bound.dispose();
          }
        } finally {
          bind.dispose();
        }
        return '';
      }
      return vm.typeof(result.value) === 'string' ? vm.getString(result.value) : '';
    } finally {
      result.dispose();
    }
  }
  function dispose() {
    if (vm.alive) vm.dispose();
    if (runtime.alive) runtime.dispose();
  }
  try {
    evaluate(bootstrap());
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    async close() {
      closed = true;
      dispose();
      return { confirmed: true };
    },
    async execute(input) {
      if (closed || active || Buffer.byteLength(input.code) > browserScriptCodeBytes)
        throw Error('browser_executor_invalid_input');
      active = true;
      signal = input.signal;
      deadline = performance.now() + 15000;
      try {
        signal.throwIfAborted();
        evaluate('kiteBridge.start()');
        evaluate(prepare(input.code), true);
        for (;;) {
          while (runtime.hasPendingJob()) {
            if (expired()) throw Error('browser_executor_timeout');
            const jobs = runtime.executePendingJobs(32);
            const failed = !!jobs.error;
            jobs.dispose();
            if (failed) throw Error('browser_executor_evaluation_failed');
          }
          signal.throwIfAborted();
          const frame = evaluate('kiteBridge.read()');
          if (Buffer.byteLength(frame) > browserScriptWireBytes)
            throw Error('browser_executor_result_limit');
          if (frame.startsWith('done')) {
            const { value, output } = JSON.parse(frame.slice(4));
            if (typeof output !== 'string' || Buffer.byteLength(output) > browserScriptOutputBytes)
              throw Error('browser_executor_output_limit');
            if (Buffer.byteLength(JSON.stringify(value ?? null)) > browserScriptResultBytes)
              return {
                value: null,
                output,
                failure: { kind: 'evaluation', message: 'browser_script_result_limit' },
              };
            return { value, output };
          }
          if (!frame.startsWith('call')) throw Error('browser_executor_evaluation_failed');
          const { method, args } = JSON.parse(frame.slice(4));
          if (typeof method !== 'string' || method.length > 64)
            throw Error('browser_executor_invalid_method');
          const before = performance.now();
          let data: Json;
          try {
            data = await input.call(method, args ?? null);
          } catch (error) {
            const known = input.recoverableFailure?.(error);
            if (!known || closed) throw error;
            deadline += performance.now() - before;
            const output = evaluate('kiteBridge.output()');
            if (Buffer.byteLength(output) > browserScriptOutputBytes)
              throw Error('browser_executor_output_limit');
            return { value: null, output, failure: { kind: 'api', message: known.message } };
          }
          deadline += performance.now() - before;
          signal.throwIfAborted();
          if (closed) throw Error('browser_executor_closed');
          const response = JSON.stringify(
            ['snapshot', 'frame', 'navigate', 'back', 'forward', 'reload'].includes(method) &&
              data &&
              typeof data === 'object' &&
              !Array.isArray(data) &&
              typeof data.snapshot === 'string'
              ? { data, text: browserRoleText(data.snapshot, 'statictext').join('\n') }
              : data,
          );
          if (Buffer.byteLength(response) > browserScriptWireBytes)
            throw Error('browser_executor_result_limit');
          evaluate(`kiteBridge.respond(JSON.parse(${JSON.stringify(response)}))`);
        }
      } catch (error) {
        closed = true;
        dispose();
        throw error;
      } finally {
        active = false;
        signal = undefined;
      }
    },
  };
}
