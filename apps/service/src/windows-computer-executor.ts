import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import {
  type BrowserCodeExecutor,
  computerBatchApi,
  computerScriptCell,
  computerScriptMethods,
} from '@kite-ai/agent/browser/executor';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import { engineDigest, verifyTraceEngineAssets } from './trace-extensions/engine/assets';
import { selectTraceRuntimeAssetPaths } from './trace-runtime';

import { createWindowsBrowserExecutor } from './windows-browser-executor';

const methods: readonly string[] = computerScriptMethods;
// Only JSON crosses the WASM boundary. Even a script replacing the guest bridge
// cannot select a different application or obtain a native host object.
const bootstrap = String.raw`
const computerBridge = (() => {
  let pending, reply, result, failure = false, output = '';
  const stringify = JSON.stringify;
  const request = (method, args = {}) => new Promise((resolve, reject) => {
    if (pending) { failure = true; reject(Error('concurrent_action')); return; }
    pending = stringify({method, args});
    reply = resolve;
  });
  globalThis.computer = Object.freeze(Object.assign(Object.fromEntries(
    ${JSON.stringify(methods)}.map(method => [method, (...args) => { if (args.length > 1) { failure = true; throw Error("invalid_computer_arguments"); } return request(method, args[0]); }])
  ),(${computerBatchApi.toString()})(request)));
  globalThis.console = Object.freeze({log(...args) {
    output += args.map(v => typeof v === 'string' ? v : stringify(v)).join(' ') + '\n';
    if (output.length > 16384) throw Error('output_limit');
  }});
  return Object.freeze({
    settle: value => { result = stringify({value: value ?? null, output}); },
    fail: () => { failure = true; },
    read: () => failure || (result && pending) ? 'failed' :
      result ? 'done' + result : pending ? 'call' + pending : 'failed',
    respond: value => { pending = undefined; reply(value); },
  });
})();`;

export function windowsComputerExecutor(directory = selectTraceRuntimeAssetPaths().engine) {
  const asset = join(directory, 'quickjs.wasm');
  let wasm: Uint8Array;
  try {
    const manifest = readFileSync(join(directory, 'manifest.json'));
    verifyTraceEngineAssets({ directory, manifestSha256: engineDigest(manifest) });
    wasm = new Uint8Array(readFileSync(asset));
    if (
      !JSON.parse(manifest.toString()).files.some(
        (f: { name: string; sha256: string }) =>
          f.name === 'quickjs.wasm' && f.sha256 === engineDigest(wasm),
      )
    )
      return;
  } catch {
    return;
  }
  return {
    asset,
    browser: (scope: string) => createWindowsBrowserExecutor(scope, wasm),
    async create(scope: string): Promise<BrowserCodeExecutor> {
      if (!scope) throw Error('browser_executor_configuration');
      let used = false;
      let running = false;
      return {
        async close() {
          used = true;
          return { confirmed: !running };
        },
        async execute({ code, signal, call }) {
          if (used || code.length > 16384) throw Error('browser_executor_invalid_input');
          used = true;
          signal.throwIfAborted();
          const module = await newQuickJSWASMModuleFromVariant(
            newVariant(variant, { wasmBinary: wasm.slice().buffer }),
          );
          const runtime = module.newRuntime();
          runtime.setMemoryLimit(16 * 1024 * 1024);
          runtime.setMaxStackSize(256 * 1024);
          runtime.removeModuleLoader();
          let deadline = performance.now() + 500;
          const expired = () => signal.aborted || performance.now() >= deadline;
          runtime.setInterruptHandler(expired);
          const vm = runtime.newContext();
          running = true;
          function evaluate(source: string) {
            const result = vm.evalCode(source, 'computer.js', { type: 'global' });
            try {
              if (result.error) throw Error('browser_executor_evaluation_failed');
              return vm.typeof(result.value) === 'string' ? vm.getString(result.value) : '';
            } finally {
              result.dispose();
            }
          }
          try {
            evaluate(bootstrap);
            evaluate(
              `(async () => ${computerScriptCell(code)})().then(computerBridge.settle, computerBridge.fail)`,
            );
            for (let calls = 0; ; calls++) {
              while (runtime.hasPendingJob()) {
                if (expired()) throw Error('browser_executor_timeout');
                const jobs = runtime.executePendingJobs(32);
                const failed = !!jobs.error;
                jobs.dispose();
                if (failed) throw Error('browser_executor_evaluation_failed');
              }
              signal.throwIfAborted();
              const frame = evaluate('computerBridge.read()');
              if (Buffer.byteLength(frame) > 65536) throw Error('browser_executor_result_limit');
              if (frame.startsWith('done')) {
                const { value, output } = JSON.parse(frame.slice(4));
                if (typeof output !== 'string' || Buffer.byteLength(output) > 16384)
                  throw Error('browser_executor_result_limit');
                return { value, output };
              }
              if (!frame.startsWith('call') || calls >= 32)
                throw Error('browser_executor_evaluation_failed');
              const { method, args } = JSON.parse(frame.slice(4));
              if (!methods.includes(method)) throw Error('browser_executor_invalid_method');
              const before = performance.now();
              const response = JSON.stringify(await call(method, args));
              deadline += performance.now() - before;
              signal.throwIfAborted();
              if (Buffer.byteLength(response) > 768 * 1024)
                throw Error('browser_executor_result_limit');
              evaluate(`computerBridge.respond(JSON.parse(${JSON.stringify(response)}))`);
            }
          } finally {
            vm.dispose();
            runtime.dispose();
            running = false;
          }
        },
      };
    },
  };
}
