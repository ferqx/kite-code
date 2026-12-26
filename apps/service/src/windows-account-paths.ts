import { win32 } from 'node:path';
import { windowsSystemDirectory } from '@kite-ai/agent/jobs/shell';
import { dlopen, type Pointer, ptr, toArrayBuffer } from '@kite-ai/agent/native-ffi';
import { isToolLocationKey } from '@kite-ai/agent/platform-runtime';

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
            const value = line.slice(split + 1);
            if (
              key === 'PATH' ||
              key === 'PATHEXT' ||
              (isToolLocationKey(key) && /^[a-z]:[\\/]/i.test(value) && !value.includes(';'))
            )
              env[key] = value;
          }
          return env;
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

// Reject mapped and disconnected drives before issuing any filesystem probes.
export function fixedDrivePaths(entries: string[]) {
  if (process.platform !== 'win32' || !entries.length) return entries;
  const kernel = dlopen('kernel32.dll', { GetDriveTypeW: { args: ['ptr'], returns: 'u32' } });
  try {
    const drives = new Map<string, boolean>();
    return entries.filter((entry) => {
      if (!/^[a-z]:[\\/]/i.test(entry)) return false;
      const root = win32.parse(entry).root.toUpperCase().replace('/', '\\');
      if (!drives.has(root)) {
        const wide = Buffer.from(root + '\0', 'utf16le');
        drives.set(root, kernel.symbols.GetDriveTypeW(ptr(wide)) === 3);
      }
      return drives.get(root);
    });
  } finally {
    kernel.close();
  }
}
