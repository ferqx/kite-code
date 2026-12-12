import { dlopen, ptr } from 'bun:ffi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { windowsSystemDirectory } from '../../packages/agent/src/jobs/windows-powershell';

/** Embed the window's ICO as the primary icon group of a private build image. */
export function embedWindowsExecutableIcon(path: string): void {
  const ico = readFileSync(join(import.meta.dir, '../../apps/desktop/app-icon.ico'));
  const count = ico.readUInt16LE(4);
  const group = Buffer.alloc(6 + 14 * count);
  ico.copy(group, 0, 0, 6);

  const kernel = dlopen(join(windowsSystemDirectory(), 'kernel32.dll'), {
    BeginUpdateResourceW: { args: ['ptr', 'i32'], returns: 'ptr' },
    UpdateResourceW: { args: ['ptr', 'ptr', 'ptr', 'u16', 'ptr', 'u32'], returns: 'i32' },
    EndUpdateResourceW: { args: ['ptr', 'i32'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
  });
  const api = kernel.symbols;
  const error = () => Error(`windows_executable_icon_update_failed:${api.GetLastError()}`);
  try {
    const handle = api.BeginUpdateResourceW(ptr(Buffer.from(`${path}\0`, 'utf16le')), 0);
    if (!handle) throw error();
    try {
      // Electron ships group 1 in en-US. Replace that group and use distinct
      // image IDs so other resources keep their original references.
      const update = (type: number, id: number, bytes: Buffer) => {
        if (!api.UpdateResourceW(handle, type, id, 1033, ptr(bytes), bytes.length)) throw error();
      };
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
    } catch (cause) {
      api.EndUpdateResourceW(handle, 1);
      throw cause;
    }
    if (!api.EndUpdateResourceW(handle, 0)) throw error();
  } finally {
    kernel.close();
  }
}
