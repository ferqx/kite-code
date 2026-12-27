import { dlopen, ptr } from 'bun:ffi';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { windowsSystemDirectory } from '../../packages/agent/src/jobs/windows-powershell';

function kiteVersion(name: string) {
  const wide = (s: string) => Buffer.from(`${s}\0`, 'utf16le');
  const align = (b: Buffer) => Buffer.concat([b, Buffer.alloc(-b.length & 3)]);
  // VERSIONINFO lengths are bytes except for UTF-16 string values.
  function block(key: string, value: Buffer, text: boolean, ...children: Buffer[]) {
    const header = align(Buffer.concat([Buffer.alloc(6), wide(key)]));
    header.writeUInt16LE(text ? value.length / 2 : value.length, 2);
    header.writeUInt16LE(Number(text), 4);
    const bytes = Buffer.concat([header, value, ...children.map(align)]);
    bytes.writeUInt16LE(bytes.length);
    return bytes;
  }
  const { version } = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8'));
  const [major, minor, patch] = version.split('.').map(Number);
  const fixed = Buffer.alloc(52);
  for (const offset of [8, 16]) {
    fixed.writeUInt16LE(major, offset + 2);
    fixed.writeUInt16LE(minor, offset);
    fixed.writeUInt16LE(patch, offset + 6);
  }
  fixed.writeUInt32LE(0xfeef04bd);
  fixed.writeUInt32LE(0x10000, 4);
  fixed.writeUInt32LE(0x40004, 32); // VOS_NT_WINDOWS32
  fixed.writeUInt32LE(1, 36); // VFT_APP
  const empty = Buffer.alloc(0);
  const strings = block(
    '040904B0',
    empty,
    true,
    block('FileDescription', wide(name), true),
    block('FileVersion', wide(version), true),
    block('ProductName', wide(name), true),
  );
  return block(
    'VS_VERSION_INFO',
    fixed,
    false,
    block('StringFileInfo', empty, true, strings),
    block('VarFileInfo', empty, true, block('Translation', Buffer.from([9, 4, 176, 4]), false)),
  );
}

function electronVersion(path: string) {
  const version = dlopen(join(windowsSystemDirectory(), 'version.dll'), {
    GetFileVersionInfoSizeW: { args: ['ptr', 'ptr'], returns: 'u32' },
    GetFileVersionInfoW: { args: ['ptr', 'u32', 'u32', 'ptr'], returns: 'i32' },
  });
  try {
    const file = Buffer.from(`${path}\0`, 'utf16le');
    const size = version.symbols.GetFileVersionInfoSizeW(ptr(file), ptr(Buffer.alloc(4)));
    const data = Buffer.alloc(size);
    if (!size || !version.symbols.GetFileVersionInfoW(ptr(file), 0, size, ptr(data)))
      throw Error('electron_version_unavailable');
    const bytes = data.subarray(0, data.readUInt16LE());
    // Keep Electron's fixed version, attribution and other strings intact.
    for (const key of ['FileDescription', 'ProductName']) {
      const name = Buffer.from(`${key}\0`, 'utf16le');
      const offset = bytes.indexOf(name);
      const start = (offset + name.length + 3) & ~3;
      const end = start + bytes.readUInt16LE(offset - 4) * 2;
      if (offset < 6 || bytes.toString('utf16le', start, end) !== 'Electron\0')
        throw Error('electron_version_string_invalid');
      bytes.fill(0, start, end);
      bytes.write('Kite', start, 'utf16le');
      bytes.writeUInt16LE(5, offset - 4);
    }
    return bytes;
  } finally {
    version.close();
  }
}

export function brandWindowsExecutable(
  path: string,
  kind: 'electron' | 'launcher' | 'runner' | 'guard',
): void {
  const info =
    kind === 'electron'
      ? electronVersion(path)
      : kiteVersion(kind === 'guard' ? basename(path, '.exe') : 'Kite');
  const kernel = dlopen(join(windowsSystemDirectory(), 'kernel32.dll'), {
    BeginUpdateResourceW: { args: ['ptr', 'i32'], returns: 'ptr' },
    UpdateResourceW: { args: ['ptr', 'ptr', 'ptr', 'u16', 'ptr', 'u32'], returns: 'i32' },
    EndUpdateResourceW: { args: ['ptr', 'i32'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
  });
  const api = kernel.symbols;
  const error = () => Error(`windows_executable_resource_update_failed:${api.GetLastError()}`);
  try {
    const handle = api.BeginUpdateResourceW(ptr(Buffer.from(`${path}\0`, 'utf16le')), 0);
    if (!handle) throw error();
    try {
      // Electron ships group 1 in en-US. Replace that group and use distinct
      // image IDs so other resources keep their original references.
      const update = (type: number, id: number, bytes: Buffer) => {
        if (!api.UpdateResourceW(handle, type, id, 1033, ptr(bytes), bytes.length)) throw error();
      };
      update(16, 1, info);
      if (kind !== 'runner') {
        const ico = readFileSync(join(import.meta.dir, '../../apps/desktop/app-icon.ico'));
        const count = ico.readUInt16LE(4);
        const group = Buffer.alloc(6 + 14 * count);
        ico.copy(group, 0, 0, 6);

        for (let i = 0; i < count; i++) {
          const entry = 6 + 16 * i;
          const groupEntry = 6 + 14 * i;
          const size = ico.readUInt32LE(entry + 8);
          const offset = ico.readUInt32LE(entry + 12);
          const id = 30000 + i;
          ico.copy(group, groupEntry, entry, entry + 12);
          group.writeUInt16LE(id, groupEntry + 12);
          update(3, id, ico.subarray(offset, offset + size));
        }
        update(14, 1, group);
      }
    } catch (cause) {
      api.EndUpdateResourceW(handle, 1);
      throw cause;
    }
    if (!api.EndUpdateResourceW(handle, 0)) throw error();
  } finally {
    kernel.close();
  }
}
