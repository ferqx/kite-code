import { win32 } from 'node:path';
import { dlopen, ptr } from '../platform/native-ffi';
import { browserUrl } from './browser/page-api';

const aliases = new Map([
  ['google chrome', 'chrome'],
  ['microsoft edge', 'msedge'],
  ['edge', 'msedge'],
  ['mozilla firefox', 'firefox'],
  ['brave browser', 'brave'],
]);
const supported = new Set(['chrome', 'msedge', 'firefox', 'brave', 'vivaldi', 'opera', 'chromium']);
const defaults = new Set(['default-browser', 'default browser', 'browser', '默认浏览器', '浏览器']);

// Ask Windows for the effective per-user URL association. Do not parse or
// execute a registry command template, or guess another installed browser.
export function associatedBrowser(scheme: 'http' | 'https') {
  const lib = dlopen('shlwapi.dll', {
    AssocQueryStringW: { args: ['u32', 'u32', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
  });
  try {
    const protocol = Buffer.from(scheme + '\0', 'utf16le');
    const verb = Buffer.from('open\0', 'utf16le');
    const output = Buffer.alloc(65536);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(output.length / 2);
    // ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE.
    const hr = lib.symbols.AssocQueryStringW(
      0x1000,
      2,
      ptr(protocol),
      ptr(verb),
      ptr(output),
      ptr(size),
    );
    const length = size.readUInt32LE();
    if (hr !== 0 || length < 2 || length > output.length / 2)
      throw Error('computer_default_browser_unavailable');
    return output.toString('utf16le', 0, (length - 1) * 2);
  } finally {
    lib.close();
  }
}

export function windowsBrowser(app: string, url?: unknown, resolve = associatedBrowser) {
  const name = app.toLowerCase().replace(/\.exe$/, '');
  const useDefault = defaults.has(name);
  const requested = aliases.get(name) ?? name;
  if (!useDefault && !supported.has(requested)) {
    if (url !== undefined) throw Error('invalid_computer_browser');
    return;
  }
  let address: string | undefined;
  if (url !== undefined) {
    if (
      typeof url !== 'string' ||
      url.length > 8192 ||
      !/^https?:\/\//i.test(url) ||
      /\p{Cc}/u.test(url)
    )
      throw Error('invalid_computer_url');
    try {
      address = browserUrl(url);
    } catch {
      throw Error('invalid_computer_url');
    }
  }
  const executable = useDefault
    ? resolve(address?.startsWith('http:') ? 'http' : 'https')
    : requested;
  const processName = win32
    .basename(executable)
    .toLowerCase()
    .replace(/\.exe$/, '');
  if (useDefault && (!/^[a-z]:\\.*\.exe$/i.test(executable) || !supported.has(processName)))
    throw Error('computer_default_browser_unsupported');
  const args = ['--app', executable];
  if (address) {
    args.push(
      processName === 'firefox' ? '--arg=-new-window' : '--arg=--new-window',
      '--arg=' + address,
    );
  }
  return { processName, args, address };
}
