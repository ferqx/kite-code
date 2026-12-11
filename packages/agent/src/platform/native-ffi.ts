import type { FFIFunction, Library, Pointer } from 'bun:ffi';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopAsset } from './desktop-assets';
import { windowsBootstrapFfi } from './windows-native-frontdoors';

export type { Pointer } from 'bun:ffi';

const require = createRequire(import.meta.url);
const bun = process.versions.bun ? (require('bun:ffi') as typeof import('bun:ffi')) : undefined;
declare const __KITE_DESKTOP_ASSETS__: boolean;
declare const __KITE_NATIVE_ACCESS_HELPER__: 'desktop' | 'terminal' | 'windows-bootstrap';

let ffiBinding: typeof import('koffi') | undefined;

function loadPackagedFfi(path: string): typeof import('koffi') {
  const addon = { exports: {} };
  process.dlopen(addon, path);
  return addon.exports as typeof import('koffi');
}

function resolveNodeFfi(): typeof import('koffi') {
  if (typeof __KITE_NATIVE_ACCESS_HELPER__ !== 'undefined') {
    if (__KITE_NATIVE_ACCESS_HELPER__ === 'windows-bootstrap')
      return loadPackagedFfi(join(dirname(process.execPath), windowsBootstrapFfi));
    const root = dirname(fileURLToPath(import.meta.url));
    if (__KITE_NATIVE_ACCESS_HELPER__ === 'desktop')
      return loadPackagedFfi(join(root, '../terminal/assets/ffi/koffi.node'));
    const requireTerminal = createRequire(
      join(root, '../terminal/node_modules/@kite-ai/agent/package.json'),
    );
    return requireTerminal('koffi');
  }
  if (typeof __KITE_DESKTOP_ASSETS__ !== 'undefined' && __KITE_DESKTOP_ASSETS__) {
    const addon = desktopAsset('assets/ffi/koffi.node');
    if (!addon) throw Error('native_ffi_asset_unavailable');
    return loadPackagedFfi(addon);
  } else {
    return require('koffi');
  }
}

export function nodeFfi(): typeof import('koffi') {
  // Pointer conversion is on every native file check. Keep the resolved binding in this isolate.
  ffiBinding ??= resolveNodeFfi();
  return ffiBinding;
}

export function nodeFfiAsset(): string {
  const name = `@koromix/koffi-${process.platform}-${process.arch}`;
  const loader = desktopAsset('assets/ffi/koffi.node');
  if (loader) return loader;
  const binding = createRequire(require.resolve('koffi')).resolve(name);
  return join(dirname(binding), `${process.platform}_${process.arch}`, 'koffi.node');
}

const nativeTypes = new Map([
  ['ptr', 'void *'],
  ['i16', 'int16_t'],
  ['u16', 'uint16_t'],
  ['i32', 'int32_t'],
  ['u32', 'uint32_t'],
  ['i64', 'int64_t'],
  ['u64', 'uint64_t'],
  ['bool', 'bool'],
  ['void', 'void'],
]);

function nativeType(type: unknown): string {
  // Win32 BOOL is a signed 32-bit integer. The bridge exposes it as a JS boolean.
  if (type === 'bool' && process.platform === 'win32') return 'int32_t';
  const mapped = nativeTypes.get(String(type));
  if (!mapped) throw Error('native_ffi_type_unsupported');
  return mapped;
}

// Keep the exact pointer and integer conventions used at the OS call sites.
function address(value: bigint): Pointer {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw Error('native_ffi_address_invalid');
  return number as Pointer;
}

export function dlopen<Fns extends Record<string, FFIFunction>>(
  path: string,
  definitions: Fns,
): Library<Fns> {
  if (bun) return bun.dlopen(path, definitions);
  const ffi = nodeFfi();
  const library = ffi.load(path);
  try {
    const symbols = Object.fromEntries(
      Object.entries(definitions).map(([name, definition]) => {
        const args = definition.args ?? [];
        const result = definition.returns ?? 'void';
        const call = library.func(name, nativeType(result), args.map(nativeType));
        return [
          name,
          (...values: unknown[]) => {
            const converted = values.map((value, index) =>
              args[index] === 'ptr' && typeof value === 'number'
                ? value === 0
                  ? null
                  : BigInt(value)
                : process.platform === 'win32' && args[index] === 'bool'
                  ? Number(value)
                  : value,
            );
            const value: unknown = call(...converted);
            if (result === 'ptr') return value === null ? null : address(ffi.address(value));
            if (result === 'bool') return Boolean(value);
            if (result === 'i64' || result === 'u64') return BigInt(value as number | bigint);
            return value;
          },
        ];
      }),
    );
    return { symbols, close: () => library.unload() } as unknown as Library<Fns>;
  } catch (error) {
    library.unload();
    throw error;
  }
}

let firstByte: ((bytes: Buffer, value: number, size: number) => bigint | null) | undefined;

export function ptr(buffer: Parameters<typeof import('bun:ffi').ptr>[0]): Pointer {
  if (bun) return bun.ptr(buffer);
  const ffi = nodeFfi();
  const bytes = ArrayBuffer.isView(buffer)
    ? Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : Buffer.from(buffer);
  if (!bytes.byteLength) throw Error('native_ffi_empty_buffer');
  // Electron disables external ArrayBuffers. Read a real pointer through the C ABI
  // and keep the caller's original buffer as the owner of that address.
  firstByte ??= ffi
    .load(
      process.platform === 'win32'
        ? 'msvcrt.dll'
        : process.platform === 'darwin'
          ? '/usr/lib/libSystem.B.dylib'
          : 'libc.so.6',
    )
    .func('memchr', 'void *', ['void *', 'int', 'size_t']);
  const pointer = firstByte!(bytes, bytes[0]!, 1);
  if (pointer === null) throw Error('native_ffi_address_invalid');
  return address(pointer);
}

export function toArrayBuffer(
  pointer: Pointer | bigint,
  offset: number,
  length: number,
): ArrayBuffer {
  if (bun) return bun.toArrayBuffer(pointer, offset, length);
  const bytes: Uint8Array = nodeFfi().decode(BigInt(pointer) + BigInt(offset), 'uint8_t', length);
  return Uint8Array.from(bytes).buffer;
}

let windowsStringLength: ((pointer: bigint) => number | bigint) | undefined;

export class CString {
  readonly #text: string;
  constructor(pointer: Pointer) {
    if (bun) {
      this.#text = new bun.CString(pointer).toString();
      return;
    }
    const ffi = nodeFfi();
    const address = BigInt(pointer);
    if (process.platform !== 'win32') {
      this.#text = ffi.decode(address, 'str');
      return;
    }
    // Koffi's null-terminated string decoder aborts in Windows Electron Node.
    windowsStringLength ??= ffi.load('msvcrt.dll').func('strlen', 'size_t', ['void *']);
    const length = Number(windowsStringLength!(address));
    this.#text =
      length === 0
        ? ''
        : Buffer.from(ffi.decode(address, 'uint8_t', length) as Uint8Array).toString('utf8');
  }
  toString(): string {
    return this.#text;
  }
}
