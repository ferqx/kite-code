import type { Json } from '../extensions';
import { dlopen, ptr } from '../platform/native-ffi';
import { check, exactKeys, record, type View } from './windows-computer-controls';

type Args = Record<string, Json>;
type Box = { x: number; y: number; width: number; height: number };
type Owner = { pid: number; instance: string };
type PlacementEvidence = Box & { normal?: Box; foreground?: bigint; nonactivating?: boolean };
type ReadPlacement = (
  id: string,
  owner: Owner,
  expected: Box,
  maximized: boolean,
  minimized?: boolean,
  readNormal?: boolean,
) => PlacementEvidence;
const stale = 'computer_target_unavailable';
const unsafe = 'computer_geometry_unavailable';

function box(value: Json | undefined): Box {
  const { x, y, width, height } = record(value);
  check(
    typeof x === 'number' &&
      typeof y === 'number' &&
      typeof width === 'number' &&
      typeof height === 'number' &&
      width > 0 &&
      height > 0 &&
      [x, y, width, height, x + width, y + height].every(
        (n) => Number.isSafeInteger(n) && Math.abs(n) <= 1000000,
      ),
    unsafe,
  );
  return { x, y, width, height };
}
function same(a: Box, b: Box) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
function inside(area: Box, rect: Box) {
  return (
    rect.x >= area.x &&
    rect.y >= area.y &&
    rect.x + rect.width <= area.x + area.width &&
    rect.y + rect.height <= area.y + area.height
  );
}

export function windowPlacement(
  method: string,
  args: Args,
  view: View | undefined,
  snapshot: Args | undefined,
  owner: Owner | undefined,
  initialRead: ReadPlacement = readPlacement,
) {
  const move = method === 'moveWindow';
  const restore = method === 'restore';
  const maximize = method === 'maximize',
    minimize = method === 'minimize';
  const changeState = restore || maximize || minimize;
  check(move || changeState || method === 'resizeWindow');
  exactKeys(
    args,
    changeState
      ? ['windowId', 'state']
      : move
        ? ['windowId', 'state', 'x', 'y']
        : ['windowId', 'state', 'width', 'height'],
  );
  check(
    snapshot &&
      owner &&
      view?.complete &&
      view.surface === 'window' &&
      view.window === args.windowId &&
      view.state === args.state &&
      snapshot.id === view.window &&
      /^w-[1-9]\d*$/.test(view.window) &&
      /^windows-proc-v1:\d+:\d+$/.test(owner.instance),
    stale,
  );
  const from = box(snapshot.bounds);
  check(
    snapshot.focused === false &&
      snapshot.visible === true &&
      snapshot.minimized === false &&
      snapshot.accessible === true,
    stale,
  );
  const initial = changeState
    ? initialRead(view.window, owner, from, restore, false, true)
    : undefined;
  if (changeState)
    check(initial?.normal && initial.foreground && inside(initial, initial.normal), unsafe);
  if (maximize || minimize)
    check(initial?.nonactivating && initial.normal && same(initial.normal, from), unsafe);
  const to = box(
    restore
      ? initial!.normal
      : maximize || minimize
        ? from
        : move
          ? { ...from, x: args.x!, y: args.y! }
          : { ...from, width: args.width!, height: args.height! },
  );
  const command = changeState ? method : move ? 'move-window' : 'resize-window';
  return {
    from,
    to,
    command,
    changeState,
    unchanged: !changeState && same(from, to),
    argv: [
      '--window-id',
      view.window,
      ...(changeState
        ? []
        : move
          ? [`--x=${to.x}`, `--y=${to.y}`]
          : ['--width', String(to.width), '--height', String(to.height)]),
    ],
    verify(live: Args, after = false, read: ReadPlacement = initialRead) {
      const expected = after ? (maximize ? box(live.bounds) : to) : from;
      const iconic = after && minimize;
      check(
        live.id === view.window &&
          live.title === snapshot.title &&
          live.visible === true &&
          (iconic || live.accessible === true) &&
          live.minimized === iconic &&
          live.focused === false &&
          (iconic || same(box(live.bounds), expected)),
        stale,
      );
      const area = read(
        view.window,
        owner,
        expected,
        after ? maximize : restore,
        iconic,
        changeState,
      );
      if (initial) {
        check(
          same(initial, area) &&
            initial.foreground === area.foreground &&
            (restore || area.nonactivating === true) &&
            ((restore && after) || (area.normal && same(area.normal, to))),
          stale,
        );
      }
      if (after && maximize) {
        check(
          inside(expected, area) &&
            expected.width <= area.width + 128 &&
            expected.height <= area.height + 128,
          unsafe,
        );
      }
      check((restore || inside(area, from)) && inside(area, to), unsafe);
      return expected;
    },
    receipt(value: Json) {
      const data = record(value),
        target = record(data.target),
        process = record(target.process);
      check(
        data.action === command &&
          record(data.disposition).delivery === 'delivered_verified' &&
          target.kind === 'window' &&
          target.id === view.window &&
          process.pid === owner.pid &&
          process.instance === owner.instance &&
          (!changeState ||
            (target.title === snapshot.title &&
              data.focus_returned === undefined &&
              (data.details === undefined || record(data.details).focus_returned === undefined))) &&
          (changeState ||
            (move
              ? data.x === to.x && data.y === to.y
              : data.width === to.width && data.height === to.height)),
        'computer_native_delivered_state_conflict',
      );
    },
  };
}

// Read only the selected HWND. The CLI reports monitor bounds, not rcWork.
// Comparing both rectangles also rejects incompatible DPI coordinate spaces.
function readPlacement(
  id: string,
  owner: Owner,
  expected: Box,
  maximized: boolean,
  minimized = false,
  readNormal = false,
): PlacementEvidence {
  const hwnd = BigInt(id.slice(2));
  check(hwnd > 0n && hwnd <= 0xffffffffn, stale);
  const user = dlopen('user32.dll', {
    SetThreadDpiAwarenessContext: { args: ['i64'], returns: 'i64' },
    GetWindowThreadProcessId: { args: ['u64', 'ptr'], returns: 'u32' },
    GetWindowRect: { args: ['u64', 'ptr'], returns: 'i32' },
    GetWindowPlacement: { args: ['u64', 'ptr'], returns: 'i32' },
    GetWindowLongW: { args: ['u64', 'i32'], returns: 'i32' },
    GetForegroundWindow: { args: [], returns: 'u64' },
    IsZoomed: { args: ['u64'], returns: 'i32' },
    IsIconic: { args: ['u64'], returns: 'i32' },
    IsWindowVisible: { args: ['u64'], returns: 'i32' },
    MonitorFromWindow: { args: ['u64', 'u32'], returns: 'u64' },
    GetMonitorInfoW: { args: ['u64', 'ptr'], returns: 'i32' },
  });
  let previous: bigint | undefined;
  try {
    const api = user.symbols;
    // Match the native CLI's physical-pixel view on scaled displays. Restore
    // the caller's thread context synchronously before doing any asynchronous work.
    previous = BigInt(api.SetThreadDpiAwarenessContext(-4n));
    check(previous !== 0n, unsafe);
    const pid = Buffer.alloc(4),
      rect = Buffer.alloc(16),
      monitor = Buffer.alloc(40);
    const read = (buffer: Buffer, i: number) => {
      const x = buffer.readInt32LE(i),
        y = buffer.readInt32LE(i + 4);
      return { x, y, width: buffer.readInt32LE(i + 8) - x, height: buffer.readInt32LE(i + 12) - y };
    };
    const foreground = api.GetForegroundWindow();
    check(
      foreground &&
        BigInt(foreground) !== hwnd &&
        api.GetWindowThreadProcessId(hwnd, ptr(pid)) &&
        pid.readUInt32LE() === owner.pid &&
        api.IsWindowVisible(hwnd) &&
        !!api.IsZoomed(hwnd) === maximized &&
        !!api.IsIconic(hwnd) === minimized &&
        api.GetWindowRect(hwnd, ptr(rect)),
      stale,
    );
    if (!minimized) check(same(read(rect, 0), expected), 'computer_window_geometry_changed');
    verifyGeneration(owner);
    const handle = api.MonitorFromWindow(hwnd, 0);
    monitor.writeUInt32LE(40);
    check(handle && api.GetMonitorInfoW(handle, ptr(monitor)), unsafe);
    const work = read(monitor, 20);
    if (!readNormal) return { ...work, foreground: BigInt(foreground) };
    // rcNormalPosition uses workspace coordinates. Only use it directly
    // where taskbar placement introduces no offset. Exclude borderless
    // fullscreen and tool windows. Windows can also report
    // WPF_RESTORETOMAXIMIZED for an already maximized window. That bit only
    // applies to SW_SHOWMINIMIZED. Check showCmd and IsZoomed/IsIconic.
    const screen = read(monitor, 4),
      placement = Buffer.alloc(44);
    placement.writeUInt32LE(44);
    const style = api.GetWindowLongW(hwnd, -16),
      extended = api.GetWindowLongW(hwnd, -20);
    check(
      screen.x === work.x &&
        screen.y === work.y &&
        (style & 0xc00000) === 0xc00000 &&
        !(extended & 0x80) &&
        api.GetWindowPlacement(hwnd, ptr(placement)) &&
        placement.readUInt32LE(8) === (maximized ? 3 : minimized ? 2 : 1) &&
        (!minimized || !(placement.readUInt32LE(4) & 2)),
      unsafe,
    );
    return {
      ...work,
      foreground: BigInt(foreground),
      normal: read(placement, 28),
      nonactivating: !!(extended & 0x08000000),
    };
  } finally {
    try {
      if (previous) check(user.symbols.SetThreadDpiAwarenessContext(previous), unsafe);
    } finally {
      user.close();
    }
  }
}

function verifyGeneration(owner: Owner) {
  const kernel = dlopen('kernel32.dll', {
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'u64' },
    GetProcessTimes: { args: ['u64', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
  });
  try {
    const handle = kernel.symbols.OpenProcess(0x1000, 0, owner.pid);
    check(handle, stale);
    try {
      // Keep the four output pointers independent across Bun FFI and Node.
      // Aliased backing memory can overwrite the creation FILETIME.
      const creation = Buffer.alloc(8),
        exit = Buffer.alloc(8),
        kernelTime = Buffer.alloc(8),
        userTime = Buffer.alloc(8);
      check(
        kernel.symbols.GetProcessTimes(
          handle,
          ptr(creation),
          ptr(exit),
          ptr(kernelTime),
          ptr(userTime),
        ),
        stale,
      );
      const ticks = creation.readBigUInt64LE();
      check(
        ticks > 0n &&
          owner.instance === `windows-proc-v1:${ticks / 10000000n}:${ticks % 10000000n}`,
        'computer_window_instance_changed',
      );
    } finally {
      kernel.symbols.CloseHandle(handle);
    }
  } finally {
    kernel.close();
  }
}
