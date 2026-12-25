import { win32 } from 'node:path';
import type { JobHandle } from '../extensions';
import { windowsSystemDirectory } from '../jobs/windows-powershell';
import { dlopen, ptr } from '../platform/native-ffi';
import type { WindowsOwnedChild } from '../platform/process/windows-owned-child';
import type { Listener } from './listeners';

const owners = new WeakMap<JobHandle, WindowsOwnedChild>();
export function bindWindowsListeners(handle: JobHandle, owner: WindowsOwnedChild) {
  owners.set(handle, owner);
}

// TCP_TABLE_OWNER_PID_LISTENER. MIB_TCPROW_OWNER_PID and MIB_TCP6ROW_OWNER_PID
// encode addresses and ports in network order. Only return retained live Job members.
export function windowsListeners(handle: JobHandle): Listener[] | undefined {
  const owner = owners.get(handle);
  if (!owner || process.platform !== 'win32') return;
  const api = dlopen(win32.join(windowsSystemDirectory(), 'iphlpapi.dll'), {
    GetExtendedTcpTable: { args: ['ptr', 'ptr', 'bool', 'u32', 'u32', 'u32'], returns: 'u32' },
  });
  try {
    const members = owner.retainMembers();
    try {
      const allowed = new Map(members.map((member) => [member.pid, member]));
      const found: Listener[] = [];
      for (const family of [2, 23]) {
        const size = new Uint32Array(1);
        const read = (table: Buffer | null) =>
          api.symbols.GetExtendedTcpTable(
            table ? ptr(table) : null,
            ptr(size),
            false,
            family,
            3,
            0,
          );
        if (read(null) !== 122 || size[0]! < 4 || size[0]! > 16 * 1024 * 1024) return;
        const table = Buffer.alloc(size[0]!);
        if (read(table) !== 0) return;
        const count = table.readUInt32LE(0),
          stride = family === 2 ? 24 : 56;
        if (4 + count * stride > table.length) return;
        for (let i = 0; i < count; i++) {
          const offset = 4 + i * stride;
          const pid = table.readUInt32LE(offset + stride - 4);
          if (allowed.get(pid)?.inspect() !== 'alive') continue;
          const port = table.readUInt16BE(offset + (family === 2 ? 8 : 20));
          const address =
            family === 2
              ? table.subarray(offset + 4, offset + 8).join('.')
              : Array.from({ length: 8 }, (_, index) =>
                  table.readUInt16BE(offset + 2 * index).toString(16),
                ).join(':');
          found.push({ pid, address, port });
        }
      }
      return found;
    } finally {
      for (const member of members) member.close();
    }
  } finally {
    api.close();
  }
}
