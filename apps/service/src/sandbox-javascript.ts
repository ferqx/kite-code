import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import { engineDigest, verifyTraceEngineAssets } from './trace-extensions/engine/assets';
import { selectTraceRuntimeAssetPaths } from './trace-runtime';

// Pin the binary shipped by @jitl/quickjs-wasmfile-release-sync 0.32.0.
const expectedWasm = '105c3bed22d457e43e3d1c3c1c6959fda62a8fe06f0fc8a985303c3a2be72232';
let cached: ReturnType<typeof loadEngine>;
export function sandboxJavaScript() {
  cached ??= loadEngine(selectTraceRuntimeAssetPaths().engine);
  return cached;
}
// No host functions are installed. The guest receives only an immutable copy
// of request data, never the live HTTP request, socket, headers or a path.
function loadEngine(directory: string) {
  try {
    const manifest = readFileSync(join(directory, 'manifest.json'));
    verifyTraceEngineAssets({ directory, manifestSha256: engineDigest(manifest) });
    const bytes = readFileSync(join(directory, 'quickjs.wasm'));
    const digest = engineDigest(bytes);
    if (
      digest !== expectedWasm ||
      !JSON.parse(manifest.toString()).files.some(
        (f: { name: string; sha256: string }) => f.name === 'quickjs.wasm' && f.sha256 === digest,
      )
    )
      return;
    return {
      digest,
      async evaluate(
        source: string,
        request: { method: string; path: string; query: string } | null,
        signal: AbortSignal,
        inputs: Record<string, string> = {},
      ) {
        signal.throwIfAborted();
        if (Buffer.byteLength(source) > 262144) throw Error('script_too_large');
        const module = await newQuickJSWASMModuleFromVariant(
          newVariant(variant, { wasmBinary: new Uint8Array(bytes).buffer }),
        );
        signal.throwIfAborted();
        const runtime = module.newRuntime();
        try {
          runtime.setMemoryLimit(16 * 1024 * 1024);
          runtime.setMaxStackSize(256 * 1024);
          runtime.removeModuleLoader();
          const deadline = performance.now() + 250;
          const expired = () => signal.aborted || performance.now() >= deadline;
          runtime.setInterruptHandler(expired);
          const vm = runtime.newContext();
          try {
            const program = `(() => {
 "use strict";
 const encode=JSON.stringify;
 let output="";
 const console=Object.freeze({log(...args){output+=args.map(v=>typeof v==='string'?v:encode(v)).join(' ')+'\\n';if(output.length>65536)throw Error('output_limit')}});
 const files=Object.freeze(JSON.parse(${JSON.stringify(JSON.stringify(inputs))}));
 const request=Object.freeze(${JSON.stringify(request)});
 const value=(function(console,request){
 ${source}
 ${request ? 'return handle(request);' : ''}
 })(console,request);
 if(value && typeof value.then==='function')throw Error('async_unsupported');
 return request?encode(value):output;
 })()`;
            const result = vm.evalCode(program, 'sandbox.js', { type: 'global' });
            try {
              if (expired()) throw Error('script_timeout');
              if (result.error || vm.typeof(result.value) !== 'string')
                throw Error('script_evaluation_failed');
              const text = vm.getString(result.value);
              if (Buffer.byteLength(text) > 65536 || text.includes('\0'))
                throw Error('script_output_limit');
              if (request) JSON.parse(text);
              return text;
            } finally {
              result.dispose();
            }
          } finally {
            vm.dispose();
          }
        } finally {
          runtime.dispose();
        }
      },
    };
  } catch {
    return;
  }
}
