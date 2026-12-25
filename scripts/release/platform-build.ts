import { dlopen, ptr } from '../../packages/agent/src/platform/native-ffi';
import { runUnifiedRelease } from './unified';

// Elevated hosted runners can default to the Administrators group. Request
// only TOKEN_QUERY and TOKEN_ADJUST_DEFAULT on this disposable build process.
// Never change an existing file, the account, group membership or privileges.
export function selectBuildOwner() {
  const kernel = dlopen('kernel32.dll', {
    GetCurrentProcess: { args: [], returns: 'u64' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
    GetSystemDirectoryW: { args: ['ptr', 'u32'], returns: 'u32' },
  });
  try {
    const dir = new Uint16Array(32768);
    const n = kernel.symbols.GetSystemDirectoryW(ptr(dir), dir.length);
    if (!n || n >= dir.length) throw Error('probe_system_directory_invalid');
    const adv = dlopen(Buffer.from(dir.buffer, 0, n * 2).toString('utf16le') + '\\advapi32.dll', {
      OpenProcessToken: { args: ['u64', 'u32', 'ptr'], returns: 'bool' },
      GetTokenInformation: { args: ['u64', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
      SetTokenInformation: { args: ['u64', 'u32', 'ptr', 'u32'], returns: 'bool' },
      EqualSid: { args: ['ptr', 'ptr'], returns: 'bool' },
    });
    try {
      const token = new BigUint64Array(1);
      if (!adv.symbols.OpenProcessToken(kernel.symbols.GetCurrentProcess(), 0x88, ptr(token)))
        throw Error('probe_owner_open_failed');
      try {
        const read = (kind: number) => {
          const buf = new Uint8Array(new ArrayBuffer(65536));
          const size = new Uint32Array(1);
          if (
            !adv.symbols.GetTokenInformation(token[0]!, kind, ptr(buf), buf.length, ptr(size)) ||
            size[0]! < 8
          )
            throw Error('probe_owner_query_failed');
          return buf;
        };
        const user = read(1);
        const sid = (info: Uint8Array) =>
          Number(
            new DataView(info.buffer).getBigUint64(0, true),
          ) as import('../../packages/agent/src/platform/native-ffi').Pointer;
        const matches = (owner: Uint8Array) => adv.symbols.EqualSid(sid(user), sid(owner));
        // TOKEN_USER and TOKEN_OWNER both begin with the SID pointer on x64.
        if (
          !matches(read(4)) &&
          (!adv.symbols.SetTokenInformation(token[0]!, 4, ptr(user), 8) || !matches(read(4)))
        )
          throw Error('probe_owner_set_failed');
      } catch (error) {
        kernel.symbols.CloseHandle(token[0]!);
        throw error;
      }
      if (!kernel.symbols.CloseHandle(token[0]!)) throw Error('probe_owner_close_failed');
    } finally {
      adv.close();
    }
  } finally {
    kernel.close();
  }
}

if (import.meta.main) {
  if (process.platform === 'win32' && process.arch === 'x64') selectBuildOwner();
  console.log(JSON.stringify(await runUnifiedRelease(['build', ...process.argv.slice(2)])));
}
