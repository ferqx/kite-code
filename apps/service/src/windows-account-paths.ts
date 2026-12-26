import { win32 } from 'node:path';
import { windowsSystemDirectory } from '@kite-ai/agent/jobs/shell';
import { dlopen, type Pointer, ptr, toArrayBuffer } from '@kite-ai/agent/native-ffi';
import { hostToolLocations } from '@kite-ai/agent/platform-runtime';

// Ask Windows for the logged-in token's current environment independently of
// Explorer's older process block. Never install it as the Service environment.
export function windowsAccountPaths(): Record<string, string> {
  const directory = windowsSystemDirectory();
  const kernel = dlopen('kernel32.dll', {
    GetCurrentProcess: { args: [], returns: 'u64' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
    lstrlenW: { args: ['u64'], returns: 'i32' },
  });
  try {
    const adv = dlopen(win32.join(directory, 'advapi32.dll'), {
      OpenProcessToken: { args: ['u64', 'u32', 'ptr'], returns: 'bool' },
    });
    const token = new BigUint64Array(1);
    try {
      // TOKEN_QUERY | TOKEN_DUPLICATE as required for a primary token.
      if (!adv.symbols.OpenProcessToken(kernel.symbols.GetCurrentProcess(), 10, ptr(token)))
        return {};
    } finally {
      adv.close();
    }
    try {
      const user = dlopen(win32.join(directory, 'userenv.dll'), {
        CreateEnvironmentBlock: { args: ['ptr', 'u64', 'bool'], returns: 'bool' },
        DestroyEnvironmentBlock: { args: ['u64'], returns: 'bool' },
      });
      try {
        const data = new BigUint64Array(1);
        if (!user.symbols.CreateEnvironmentBlock(ptr(data), token[0]!, false) || !data[0])
          return {};
        try {
          const env: Record<string, string> = {};
          let cursor = data[0];
          for (;;) {
            const size = kernel.symbols.lstrlenW(cursor);
            if (size <= 0) break;
            const line = Buffer.from(
              toArrayBuffer(Number(cursor) as Pointer, 0, size * 2),
            ).toString('utf16le');
            cursor += BigInt(2 * (size + 1));
            const split = line.indexOf('=');
            if (split <= 0) continue;
            const key = line.slice(0, split).toUpperCase();
            if (
              key === 'PATH' ||
              key === 'PATHEXT' ||
              /(_HOME|_ROOT|_PREFIX|_DIR|_SDK|_ENV|ROOT|PATH)$/.test(key)
            )
              env[key] = line.slice(split + 1);
          }
          return {
            ...hostToolLocations(env),
            ...(env.PATH ? { PATH: env.PATH } : {}),
            ...(env.PATHEXT ? { PATHEXT: env.PATHEXT } : {}),
          };
        } finally {
          user.symbols.DestroyEnvironmentBlock(data[0]);
        }
      } finally {
        user.close();
      }
    } finally {
      kernel.symbols.CloseHandle(token[0]!);
    }
  } finally {
    kernel.close();
  }
}
