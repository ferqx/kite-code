import { realpathSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import { windowsExecutableCandidates } from '../jobs/windows-command-lookup';
import { dlopen, ptr } from '../platform/native-ffi';
import { associatedBrowser, windowsBrowser } from './windows-browser';
import { windowsCalculator } from './windows-calculator';

function unavailable(): never {
  throw Error('computer_target_unavailable');
}
function kernel() {
  return dlopen('kernel32.dll', {
    CreateToolhelp32Snapshot: { args: ['u32', 'u32'], returns: 'u64' },
    Process32FirstW: { args: ['u64', 'ptr'], returns: 'bool' },
    Process32NextW: { args: ['u64', 'ptr'], returns: 'bool' },
    GetLastError: { args: [], returns: 'u32' },
    OpenProcess: { args: ['u32', 'bool', 'u32'], returns: 'u64' },
    QueryFullProcessImageNameW: { args: ['u64', 'u32', 'ptr', 'ptr'], returns: 'bool' },
    GetPackageFamilyName: { args: ['u64', 'ptr', 'ptr'], returns: 'i32' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
  });
}
function processPath(api: ReturnType<typeof kernel>['symbols'], pid: number, family?: string) {
  const handle = api.OpenProcess(0x1000, false, pid);
  if (!handle) return unavailable();
  try {
    const bytes = Buffer.alloc(65536),
      length = new Uint32Array([32768]);
    if (family) {
      if (
        api.GetPackageFamilyName(handle, ptr(length), ptr(bytes)) !== 0 ||
        bytes.toString('utf16le', 0, (length[0]! - 1) * 2) !== family
      )
        return unavailable();
      length[0] = 32768;
    }
    if (!api.QueryFullProcessImageNameW(handle, 0, ptr(bytes), ptr(length))) return unavailable();
    return bytes.toString('utf16le', 0, length[0]! * 2);
  } finally {
    api.CloseHandle(handle);
  }
}
type ActivationTarget = { launch: string; process: string };
type WindowsTarget = { launch: string; app: string; identity: string[]; http?: string };

function resolveExecutable(name: string): string | ActivationTarget {
  // This adapter launches Store applications by activation ID rather than path.
  const activation = windowsCalculator(name);
  if (activation) return activation;
  const exe = name.toLowerCase().replace(/\.exe$/, '') + '.exe';
  const lib = kernel(),
    api = lib.symbols;
  try {
    const snapshot = api.CreateToolhelp32Snapshot(2, 0);
    if (!snapshot || snapshot === 0xffffffffffffffffn) return unavailable();
    try {
      const bytes = Buffer.alloc(568);
      bytes.writeUInt32LE(568);
      let path: string | undefined;
      for (
        let next = api.Process32FirstW(snapshot, ptr(bytes));
        next;
        next = api.Process32NextW(snapshot, ptr(bytes))
      ) {
        if (bytes.toString('utf16le', 44, 564).split('\0')[0]!.toLowerCase() !== exe) continue;
        const candidate = processPath(api, bytes.readUInt32LE(8));
        if (path && fileStamp(path) !== fileStamp(candidate)) return unavailable();
        path = candidate;
      }
      if (api.GetLastError() !== 18) return unavailable();
      if (path) return path;
    } finally {
      api.CloseHandle(snapshot);
    }
  } finally {
    lib.close();
  }
  const candidates = windowsExecutableCandidates(exe, process.env)?.candidates;
  // Resolve before approval, then launch this exact path (no name search at dispatch).
  const selected =
    candidates?.find((c) => c.source === 'user_app_paths') ??
    candidates?.find((c) => c.source === 'machine_app_paths') ??
    candidates?.[0];
  if (!selected) return unavailable();
  return selected.path;
}
function fileStamp(path: string) {
  if (!/^[a-z]:\\/i.test(path)) return unavailable();
  const canonical = realpathSync.native(path);
  const stat = statSync(canonical, { bigint: true });
  if (!stat.isFile()) return unavailable();
  return [canonical.toLowerCase(), stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(
    '|',
  );
}
export function windowsTargetIdentity(
  app: string,
  association = associatedBrowser,
  stamp?: (path: string) => string,
  resolve = resolveExecutable,
): WindowsTarget {
  function image(path: string) {
    if (!/^[a-z]:[\\/]/i.test(path)) return unavailable();
    const finalPath = stamp ? win32.normalize(path) : realpathSync.native(path);
    const normalized = finalPath.toLowerCase();
    const name = win32.basename(normalized, '.exe');
    if (!name || !normalized.endsWith('.exe')) return unavailable();
    return {
      launch: finalPath,
      app: name,
      identity: [normalized, (stamp ?? fileStamp)(finalPath)],
    };
  }
  const browser = windowsBrowser(app, undefined, association);
  const https = browser?.args[1];
  if (https && win32.isAbsolute(https)) {
    const http = windowsBrowser(app, 'http://example.invalid/', association)!.args[1]!;
    const secure = image(https),
      plain = image(http);
    if (secure.identity.every((part, i) => part === plain.identity[i])) return secure;
    return {
      launch: secure.launch,
      http: plain.launch,
      app: 'default-browser',
      identity: ['http', ...plain.identity, 'https', ...secure.identity],
    };
  }
  const launch = resolve(browser?.processName ?? app);
  return typeof launch === 'string'
    ? image(launch)
    : { launch: launch.launch, app: launch.process, identity: [launch.launch] };
}
export function verifyWindowsOwner(pid: unknown, launch: string) {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff)
    return unavailable();
  const lib = kernel();
  try {
    const packaged = launch.includes('!') && !win32.isAbsolute(launch);
    const path = processPath(lib.symbols, pid, packaged ? launch.split('!')[0] : undefined);
    if (!packaged && fileStamp(path) !== fileStamp(launch)) return unavailable();
  } finally {
    lib.close();
  }
}
