import { createHash, randomUUID } from 'node:crypto';
import { privateValue } from '../execution/shell-assessment';
import type { Json } from '../extensions';
import { credential, restrictedReviewText } from '../permissions/review-material';

type Args = Record<string, Json>;
type Control = {
  name: string;
  ref: string;
  action: string;
  expanded?: boolean;
  role: string;
  states: string[];
  actions: string[];
  bounds?: Json;
};
// Only the original host-side controls carry lookup evidence. Neither a
// structured clone nor a script-provided ref can expose native identifiers.
const lookupFields = new WeakMap<
  Control,
  { nativeId?: string; value?: string; description?: string }
>();
function searchable(field: Json | undefined): field is string {
  return (
    typeof field === 'string' &&
    field.length <= 8192 &&
    !credential.test(field) &&
    !privateValue.test(field) &&
    !restrictedReviewText(field)
  );
}
export type View = {
  count?: number;
  window: string;
  state: string;
  controls: Control[];
  text: string[];
  complete: boolean;
  surface: string;
};

export function check(
  condition: unknown,
  reason = 'invalid_computer_arguments',
): asserts condition {
  if (!condition) throw Error(reason);
}
export function record(value: Json | undefined): Args {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}
export function exactKeys(args: Args, keys: string[]) {
  check(Object.keys(args).every((k) => keys.includes(k)));
}

// GetWindowRect and GetMonitorInfoW use the same signed virtual-desktop
// pixel space. Never round, rescale, or substitute an unknown rectangle.
function desktopRect(raw: Json | undefined) {
  const { x, y, width, height } = bounds(raw);
  check(
    [x, y, width, height, x + width, y + height].every(
      (v) => Number.isInteger(v) && v >= -2147483648 && v <= 2147483647,
    ) &&
      width > 0 &&
      height > 0,
    'computer_geometry_unavailable',
  );
  return { x, y, width, height };
}

export function windowsWindowInfo(raw: Args) {
  const { is_focused, accessible, minimized, visible } = raw;
  return {
    ...(raw.bounds != null ? { bounds: desktopRect(raw.bounds) } : {}),
    ...(typeof is_focused === 'boolean' ? { focused: is_focused } : {}),
    ...(typeof accessible === 'boolean' ? { accessible } : {}),
    ...(typeof minimized === 'boolean' ? { minimized } : {}),
    ...(typeof visible === 'boolean' ? { visible } : {}),
  };
}

export function pinWindowsOwner(
  owners: Map<string, { pid: number; instance: string }>,
  id: string,
  pid: Json | undefined,
  instance: Json | undefined,
) {
  const prior = owners.get(id);
  check(
    typeof pid === 'number' &&
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      typeof instance === 'string' &&
      !!instance &&
      (!prior || (prior.pid === pid && prior.instance === instance)),
    'computer_target_unavailable',
  );
  owners.set(id, { pid, instance });
}

export async function windowsDisplays(
  before: Args,
  inventory: () => Promise<Json>,
  recheck: () => Promise<Args>,
) {
  const usable = (win: Args) => {
    check(
      win.visible === true && win.accessible === true && win.minimized === false && win.bounds,
      'computer_geometry_unavailable',
    );
    return desktopRect(win.bounds);
  };
  const area = usable(before);
  const monitors = await inventory();
  const after = await recheck();
  const current = usable(after);
  check(
    before.id === after.id &&
      area.x === current.x &&
      area.y === current.y &&
      area.width === current.width &&
      area.height === current.height,
    'computer_target_unavailable',
  );
  check(Array.isArray(monitors) && monitors.length > 0, 'computer_geometry_unavailable');
  const displays = [];
  for (const raw of monitors) {
    const monitor = record(raw);
    const screen = desktopRect(monitor.bounds);
    const x = Math.max(area.x, screen.x),
      y = Math.max(area.y, screen.y);
    const width = Math.min(area.x + area.width, screen.x + screen.width) - x;
    const height = Math.min(area.y + area.height, screen.y + screen.height) - y;
    if (width <= 0 || height <= 0) continue;
    const scale = monitor.scale;
    check(
      typeof scale === 'number' && Number.isFinite(scale) && scale > 0,
      'computer_geometry_unavailable',
    );
    displays.push({ bounds: { x, y, width, height }, scale });
  }
  // The CLI orders primary first. Do not indirectly reveal that designation.
  displays.sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  return displays;
}

// In 1.4.1 --window-id identifies the process for list-surfaces. A menu's
// root HWND and a popover's HWND need not be the originating document HWND.
export function windowsSurfaces(
  data: Json,
  windowId: string,
  pid: Json | undefined,
  onlyWindow = false,
) {
  const inventory = record(data);
  check(
    typeof pid === 'number' && inventory.pid === pid && Array.isArray(inventory.surfaces),
    'computer_target_unavailable',
  );
  const surfaces = inventory.surfaces.map((item) => {
    const { id, type, title, unclassified } = record(item);
    check(
      typeof id === 'string' &&
        /^w-\d+$/.test(id) &&
        typeof type === 'string' &&
        ['window', 'focused', 'menu', 'popover', 'sheet'].includes(type),
      'computer_snapshot_incomplete',
    );
    check(
      unclassified === undefined ||
        (Array.isArray(unclassified) && unclassified.every((v) => typeof v === 'string')),
      'computer_snapshot_incomplete',
    );
    return {
      id,
      type,
      scope: id === windowId ? 'window' : 'application',
      ...(typeof title === 'string' ? { title } : {}),
      ...(Array.isArray(unclassified) ? { unclassified } : {}),
    };
  });
  const anchor = surfaces.find((s) => s.id === windowId && s.type === 'window');
  check(anchor, 'computer_snapshot_incomplete');
  if (onlyWindow) {
    // A launched browser is pinned to one window. Never leak sibling titles
    // or turn a hidden menu into evidence that the menu closed.
    if (
      surfaces.some(
        (s) => s.id !== windowId && (s.type === 'menu' || s.unclassified?.includes('menu')),
      )
    )
      anchor.unclassified = [...new Set([...(anchor.unclassified ?? []), 'menu'])];
    return { windowId, surfaces: surfaces.filter((s) => s.id === windowId) };
  }
  return { windowId, surfaces };
}

// Windows uses SendInput even for right-click in this pinned adapter.
// Plain image gestures never consume a semantic ref. A verified HWND button
// uses a separate path with its own proof and mandatory action review.
export function checkWindowsPointerMethod(method: string, args: Args) {
  if (
    ['hover', 'tripleClick'].includes(method) ||
    (['doubleClick', 'rightClick'].includes(method) && ('ref' in args || 'name' in args))
  )
    throw Error(
      'computer_native_ACTION_NOT_SUPPORTED Background control by reference is unavailable for this gesture.',
    );
}

// Keep native aliases, skipped records and any unrelated process metadata private.
export function selectedWindowsApps(
  data: Json,
  processName: string,
  launchedInstance: Json | undefined,
  verify: (pid: number, instance: string) => void,
) {
  const inventory = record(data);
  check(Array.isArray(inventory.apps), 'computer_target_unavailable');
  const apps: Json[] = [];
  const seen = new Set<number>();
  for (const raw of inventory.apps) {
    const { name, pid, process_instance, presentation } = record(raw);
    check(
      typeof name === 'string' &&
        name.replace(/\.exe$/i, '').toLowerCase() === processName.toLowerCase() &&
        typeof pid === 'number' &&
        Number.isSafeInteger(pid) &&
        pid > 0 &&
        pid <= 0xffffffff &&
        !seen.has(pid) &&
        typeof process_instance === 'string' &&
        /^windows-proc-v1:\d+:\d+$/.test(process_instance),
      'computer_target_unavailable',
    );
    seen.add(pid);
    if (launchedInstance && launchedInstance !== process_instance) continue;
    verify(pid, process_instance);
    apps.push({
      name,
      pid,
      processInstance: process_instance,
      ...(presentation === 'foreground' || presentation === 'background' ? { presentation } : {}),
    });
  }
  return { apps, complete: inventory.complete !== false && inventory.skipped === undefined };
}

const commands = new Map([
  ['click', 'click'],
  ['check', 'check'],
  ['uncheck', 'uncheck'],
  ['select', 'select'],
  ['toggle', 'toggle'],
  ['expand', 'expand'],
  ['collapse', 'collapse'],
  ['scrollTo', 'scroll-to'],
  ['scroll', 'scroll'],
  ['type', 'type'],
  ['setValue', 'set-value'],
]);
export const mutations = new Set([
  ...commands.values(),
  'launch',
  'disclosure',
  'move-window',
  'resize-window',
  'restore',
  'maximize',
  'minimize',
]);
const capabilities = new Map([
  ['Click', 'click'],
  ['SetValue', 'setValue'],
  ['Toggle', 'toggle'],
  ['Check', 'check'],
  ['Uncheck', 'uncheck'],
  ['Select', 'select'],
  ['Expand', 'expand'],
  ['Collapse', 'collapse'],
  ['ScrollTo', 'scrollTo'],
  ['Scroll', 'scroll'],
  ['TypeText', 'type'],
]);
function closes(node: Args, name: string) {
  return [
    name,
    node.native_role,
    node.subrole,
    node.native_subrole,
    node.native_id && record(node.native_id).value,
  ].some(
    (v) =>
      typeof v === 'string' &&
      /^(?:CloseButton|close(?: window| document| tab)?|关闭(?:窗口|文稿|标签页)?|關閉(?:視窗|文件)?|×)$/iu.test(
        v.trim(),
      ),
  );
}
function bounds(raw: Json | undefined) {
  const { x, y, width, height } = record(raw);
  check(
    typeof x === 'number' &&
      typeof y === 'number' &&
      typeof width === 'number' &&
      typeof height === 'number' &&
      [x, y, width, height].every(Number.isFinite),
  );
  return { x, y, width, height };
}

const staticLabels = new WeakMap<View, string[]>();
export function batchWindowView(view: View) {
  return {
    state: view.state,
    lines: staticLabels.get(view) ?? [],
    controls: view.controls.map((c) => ({
      name: c.name,
      role: c.role,
      ref: c.ref,
      actions: c.actions,
      value: lookupFields.get(c)?.value,
      checked: c.states.includes('checked'),
    })),
  };
}
// The public object never owns the native token. Only this invocation holds the mapping.
export function windowsView(
  data: Json,
  id: string,
  refs = new Map<string, string>(),
  surface = 'window',
  skeleton = false,
  match?: (field: string) => boolean,
): View {
  const snapshot = record(data);
  check(
    record(snapshot.window).id === id &&
      (snapshot.complete === true || (skeleton && snapshot.complete === false)),
    'computer_snapshot_incomplete',
  );
  const controls: Control[] = [],
    text: string[] = [];
  const seen = new Set<string>();
  const lines: string[] = [];
  let count = 0;
  function visit(raw: Json, hidden = false) {
    const node = record(raw);
    if (match) check(node.subtree_truncated !== true, 'computer_snapshot_incomplete');
    check(
      node.states === undefined ||
        (Array.isArray(node.states) && node.states.every((s) => typeof s === 'string')),
    );
    const states = (node.states ?? []) as string[];
    hidden ||= states.includes('hidden') || states.includes('offscreen');
    if (
      states.includes('protected') ||
      states.includes('secure') ||
      node.role === 'securetextfield'
    )
      return;
    const name = typeof node.name === 'string' ? node.name : '';
    if (
      match &&
      [name, node.value, node.description].some(
        (field) => typeof field === 'string' && match(field),
      )
    )
      count++;
    const role = typeof node.role === 'string' ? node.role : 'unknown';
    if (!hidden && role === 'statictext' && name.trim() && searchable(name)) lines.push(name);
    if (name) text.push(name);
    if (typeof node.value === 'string' && node.value) text.push(node.value);
    const native = node.ref_id;
    if (
      typeof native === 'string' &&
      /^@[a-zA-Z0-9_-]+:e[0-9]+$/.test(native) &&
      !closes(node, name)
    ) {
      const actions: string[] = [];
      if (!skeleton && !states.includes('disabled') && Array.isArray(node.available_actions)) {
        for (const [capability, method] of capabilities) {
          if (!node.available_actions.includes(capability)) continue;
          if (method === 'click' && !name) continue;
          if (
            (method === 'setValue' || method === 'type') &&
            (states.includes('readonly') ||
              !['textfield', 'textarea', 'textbox', 'edit'].includes(role) ||
              (node.value ?? '') !== '')
          )
            continue;
          actions.push(method);
        }
        if (actions.includes('toggle'))
          for (const action of ['check', 'uncheck'])
            if (!actions.includes(action)) actions.push(action);
      }
      check(!seen.has(native), 'computer_snapshot_incomplete');
      seen.add(native);
      const ref = randomUUID();
      refs.set(ref, native);
      const control: Control = {
        name,
        ref,
        role,
        states,
        actions,
        action: actions[0] ?? 'read',
        ...(node.bounds ? { bounds: bounds(node.bounds) } : {}),
        ...(role === 'menubutton' &&
        actions.includes('expand') &&
        (states.includes('collapsed') || states.includes('expanded'))
          ? { expanded: states.includes('expanded') }
          : {}),
      };
      controls.push(control);
      if (!hidden && !skeleton) {
        const identifier = node.native_id ? record(node.native_id) : undefined;
        lookupFields.set(control, {
          ...(identifier?.kind === 'automation_id' && searchable(identifier.value)
            ? { nativeId: identifier.value }
            : {}),
          ...(searchable(node.value) ? { value: node.value } : {}),
          ...(searchable(node.description) ? { description: node.description } : {}),
        });
      }
    }
    if (Array.isArray(node.children)) for (const child of node.children) visit(child, hidden);
  }
  visit(snapshot.tree!);
  const view: View = {
    window: id,
    state: randomUUID(),
    controls,
    text,
    complete: snapshot.complete,
    surface,
    ...(match ? { count } : {}),
  };
  staticLabels.set(view, lines);
  return view;
}

export function currentControl(view: View | undefined, ref: Json | undefined) {
  check(view, 'computer_snapshot_required');
  const control = view.controls.find((c) => c.ref === ref);
  check(control, 'computer_target_unavailable');
  return control;
}
export function controlAutomationId(control: Control) {
  return lookupFields.get(control)?.nativeId;
}

export function windowsButton(view: View, args: Args) {
  exactKeys(args, ['ref']);
  const control = currentControl(view, args.ref);
  const id = lookupFields.get(control)?.nativeId;
  const unavailable = 'computer_target_unavailable';
  check(
    view.complete &&
      view.surface === 'window' &&
      control.role === 'button' &&
      control.actions.includes('click') &&
      id &&
      /^[1-9]\d{0,8}$/.test(id) &&
      view.controls.filter((c) => lookupFields.get(c)?.nativeId === id).length === 1 &&
      searchable(control.name) &&
      control.name.length <= 160 &&
      !/\p{Cc}/u.test(control.name) &&
      control.bounds,
    unavailable,
  );
  const { x, y, width, height } = bounds(control.bounds);
  check(
    [x, y, width, height].every(Number.isSafeInteger) &&
      Math.abs(x) <= 32767 &&
      Math.abs(y) <= 32767 &&
      width >= 2 &&
      height >= 2 &&
      width <= 4096 &&
      height <= 4096,
    unavailable,
  );
  const buttonHash = createHash('sha256')
    .update(id + '\0' + control.name, 'utf16le')
    .digest('hex');
  return { name: control.name, buttonHash, coords: [x, y, width, height] };
}
// agent-desktop 1.4.1 groups combining marks, joiners, emoji modifiers and
// CRLF before pacing. This differs from both UTF-16 length and Intl.Segmenter.
function keystrokeCount(text: string) {
  let previous = '',
    units = 0;
  for (const character of text) {
    const joins =
      previous === '\u200d' ||
      (previous === '\r' && character === '\n') ||
      /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe00-\ufe0f\ufe20-\ufe2f\u200d\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]/u.test(
        character,
      );
    if (!units || !joins) units++;
    previous = character;
  }
  return units;
}

export function windowsTarget(view: View | undefined, method: string, args: Args) {
  check(view?.complete && commands.has(method), 'computer_snapshot_required');
  const keys = [args.ref !== undefined ? 'ref' : 'name', 'windowId', 'state'];
  if (args.ref === undefined || args.windowId !== undefined || args.state !== undefined)
    check(
      args.windowId === view.window && args.state === view.state,
      'computer_target_unavailable',
    );
  if (method === 'setValue' || method === 'type') {
    keys.push('text');
    check(
      typeof args.text === 'string' &&
        args.text.length > 0 &&
        args.text.length <= 8192 &&
        Buffer.byteLength(args.text) <= 10000 &&
        !args.text.includes('\0'),
    );
    if (method === 'type' && args.intervalMs !== undefined) {
      keys.push('intervalMs');
      check(
        typeof args.intervalMs === 'number' &&
          Number.isInteger(args.intervalMs) &&
          args.intervalMs >= 1 &&
          args.intervalMs <= 2000 &&
          (keystrokeCount(args.text) - 1) * args.intervalMs <= 15000,
      );
    }
  }
  if (method === 'select') {
    keys.push('value');
    check(
      typeof args.value === 'string' &&
        args.value.trim() &&
        args.value.length <= 512 &&
        !/^-|\p{Cc}/u.test(args.value),
    );
    check(
      !privateValue.test(args.value) &&
        !credential.test(args.value) &&
        !restrictedReviewText(args.value),
      'computer_user_action_required',
    );
  }
  if (method === 'scroll') {
    keys.push('direction', 'amount');
    check(
      typeof args.direction === 'string' &&
        ['up', 'down', 'left', 'right'].includes(args.direction),
    );
    check(
      args.amount === undefined ||
        (typeof args.amount === 'number' &&
          Number.isInteger(args.amount) &&
          args.amount >= 1 &&
          args.amount <= 100),
    );
  }
  exactKeys(args, keys);
  const matches = view.controls.filter(
    (c) =>
      c.actions.includes(method) &&
      (args.ref !== undefined ? args.ref === c.ref : args.name && args.name === c.name),
  );
  check(matches.length === 1, 'computer_target_unavailable');
  return matches[0]!;
}

export function actionCommand(method: string, ref: string, args: Args) {
  const command = commands.get(method);
  check(command);
  const argv = [ref];
  if (method === 'select') argv.push(args.value as string);
  if (method === 'scroll')
    argv.push('--direction', args.direction as string, '--amount', String(args.amount ?? 3));
  if (method === 'setValue' || method === 'type') argv.push('--stdin');
  if (method === 'type' && args.intervalMs !== undefined)
    argv.push('--interval-ms', String(args.intervalMs));
  return { command, argv };
}
export function verifyIntervalInput(data: Args, text: string, intervalMs: number) {
  const count = data.keystrokes;
  check(
    data.interval_ms === intervalMs &&
      typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count >= 1 &&
      count === keystrokeCount(text) &&
      data.post_state &&
      record(data.post_state).value === text,
    'computer_native_delivered_state_conflict',
  );
}
export function alreadySatisfied(data: Args) {
  if (
    record(data.disposition).delivery !== 'not_delivered' ||
    !Array.isArray(data.steps) ||
    data.steps.length !== 1
  )
    return false;
  const step = record(data.steps[0]);
  return step.label === 'AlreadyInState' && step.outcome === 'skipped' && step.verified === true;
}

export function snapshotFlags(args: Args, root?: string) {
  exactKeys(args, [
    'windowId',
    'root',
    'surface',
    'compact',
    'skeleton',
    'interactiveOnly',
    'maxDepth',
    'includeBounds',
    'gesture',
  ]);
  if (args.gesture !== undefined) exactKeys(args, ['windowId', 'gesture']);
  for (const key of ['compact', 'skeleton', 'interactiveOnly', 'includeBounds'])
    check(args[key] === undefined || typeof args[key] === 'boolean');
  const { maxDepth = 25, surface = 'window' } = args;
  check(
    typeof maxDepth === 'number' && Number.isInteger(maxDepth) && maxDepth >= 1 && maxDepth <= 50,
  );
  check(typeof surface === 'string' && ['window', 'sheet', 'popover', 'menu'].includes(surface));
  const flags = ['--max-depth', String(maxDepth)];
  if (args.compact !== false) flags.push('--compact');
  if (args.interactiveOnly) flags.push('--interactive-only');
  if (args.includeBounds) flags.push('--include-bounds');
  if (args.skeleton) flags.push('--skeleton');
  if (root) flags.push('--root', root);
  // A native root already carries its surface. The CLI rejects an additional --surface.
  if (!root && surface !== 'window') flags.push('--surface', surface);
  return flags;
}

const findStates = new Set(
  'focused disabled expanded collapsed checked selected hidden busy modal required indeterminate pressed readonly offscreen invalid multiselectable haspopup'.split(
    ' ',
  ),
);
// UIA omits false flags. Pattern-specific absence is meaningful only for
// controls with evidence of that pattern. In particular Select can belong
// to a collection, and an ExpandCollapse leaf has neither state.
function observedState(control: Control, state: string): boolean | undefined {
  const { states, actions, role } = control;
  const present = states.includes(state);
  if (state === 'expanded' || state === 'collapsed') {
    const opposite = states.includes(state === 'expanded' ? 'collapsed' : 'expanded');
    return present === opposite ? undefined : present;
  }
  const mixed = states.includes('indeterminate') || states.includes('mixed');
  if (state === 'checked' || state === 'indeterminate') {
    if (!['checkbox', 'switch', 'radiobutton'].includes(role)) return undefined;
    if (mixed) return state === 'indeterminate' && !states.includes('checked') ? true : undefined;
    if (present) return true;
    if (
      actions.includes('toggle') ||
      actions.includes('check') ||
      actions.includes('uncheck') ||
      (role === 'radiobutton' && actions.includes('select'))
    )
      return false;
    return undefined;
  }
  if (state === 'selected') {
    if (mixed) return undefined;
    if (present) return true;
    return actions.includes('select') &&
      ['option', 'listitem', 'tab', 'treeitem', 'radiobutton', 'row', 'cell'].includes(role)
      ? false
      : undefined;
  }
  if (present) return true;
  if (['disabled', 'focused', 'offscreen'].includes(state)) return false;
  if (state === 'readonly' && actions.includes('setValue')) return false;
  return undefined;
}
export function findControls(view: View, args: Args) {
  exactKeys(args, [
    'windowId',
    'role',
    'name',
    'nativeId',
    'text',
    'value',
    'description',
    'exact',
    'limit',
    'root',
    'surface',
    'states',
    'actions',
    'first',
    'last',
    'count',
    'nth',
  ]);
  const { role, name, exact = false, limit = 100 } = args;
  check(typeof args.windowId === 'string' && args.windowId === view.window);
  const { states = [], actions = [], first, last, nth, count } = args;
  check(
    Array.isArray(states) &&
      Array.isArray(actions) &&
      states.length <= findStates.size &&
      actions.length <= commands.size,
  );
  const extra = [args.nativeId, args.text, args.value, args.description];
  const byAttribute = extra.some((field) => field !== undefined);
  check(role !== undefined || name !== undefined || states.length || actions.length || byAttribute);
  for (const field of extra) {
    if (field === undefined) continue;
    check(typeof field === 'string' && field.trim() && field.length <= 512);
    check(searchable(field), 'computer_user_action_required');
  }
  const required = new Map<string, boolean>();
  for (const state of states) {
    check(typeof state === 'string');
    const [token, flag = 'true'] = state.split('=');
    check(
      token &&
        findStates.has(token) &&
        !required.has(token) &&
        /^[a-z]+(?:=(?:true|false))?$/.test(state),
    );
    required.set(token, flag === 'true');
  }
  const wanted = actions.map((action) => {
    check(typeof action === 'string' && commands.has(action));
    return action;
  });
  check(new Set(wanted).size === wanted.length);
  for (const flag of [first, last, count]) check(flag === undefined || typeof flag === 'boolean');
  check(nth === undefined || (typeof nth === 'number' && Number.isSafeInteger(nth) && nth >= 0));
  check(
    [
      first === true,
      last === true,
      count === true,
      nth !== undefined,
      args.limit !== undefined,
    ].filter(Boolean).length <= 1,
  );
  for (const filter of [role, name])
    check(
      filter === undefined || (typeof filter === 'string' && filter.trim() && filter.length <= 512),
    );
  check(
    typeof exact === 'boolean' &&
      typeof limit === 'number' &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 200,
  );
  const predicates = [...required];
  function match(actual: string | undefined, expected: Json | undefined) {
    if (expected === undefined) return true;
    if (actual === undefined || typeof expected !== 'string') return false;
    const needle = expected.toLowerCase();
    return exact ? actual.toLowerCase() === needle : actual.toLowerCase().includes(needle);
  }
  function attributes(control: Control) {
    const fields = lookupFields.get(control);
    return (
      !!fields &&
      (args.nativeId === undefined || fields.nativeId === args.nativeId) &&
      match(fields.value, args.value) &&
      match(fields.description, args.description) &&
      (args.text === undefined ||
        [control.name, fields.description, fields.value].some(
          (field) => searchable(field) && match(field, args.text),
        ))
    );
  }
  const matches = view.controls.filter(
    (c) =>
      (!byAttribute || attributes(c)) &&
      (role === undefined || role === c.role) &&
      predicates.every(([state, expected]) => observedState(c, state) === expected) &&
      wanted.every((action) => c.actions.includes(action)) &&
      (typeof name !== 'string' ||
        (exact ? c.name === name : c.name.toLowerCase().includes(name.toLowerCase()))),
  );
  const index = first ? 0 : last ? matches.length - 1 : nth;
  if (count || index !== undefined) {
    const hit = typeof index === 'number' ? matches[index] : undefined;
    return {
      matches: hit ? [structuredClone(hit)] : [],
      totalMatches: matches.length,
      truncated: false,
    };
  }
  return {
    matches:
      matches.length > limit
        ? matches
            .slice(0, limit)
            .map(({ ref: _ref, ...control }) => ({ ...control, action: 'read', actions: [] }))
        : structuredClone(matches),
    totalMatches: matches.length,
    truncated: matches.length > limit,
  };
}

export function propertyName(method: string, args: Args) {
  exactKeys(args, ['ref', 'property']);
  const properties =
    method === 'get'
      ? ['text', 'title', 'value', 'bounds', 'role', 'states']
      : ['visible', 'enabled', 'selected', 'focused', 'expanded', 'checked'];
  check(typeof args.property === 'string' && properties.includes(args.property));
  return args.property;
}

export function propertyReceipt(method: string, ref: string, property: string, data: Json): Json {
  const answer = record(data);
  check(answer.property === property && answer.ref === ref, 'computer_target_unavailable');
  if (method === 'is') {
    const { applicable, result } = answer;
    check(typeof applicable === 'boolean' && typeof result === 'boolean');
    return { property, applicable, result };
  }
  const { value } = answer;
  if (property === 'bounds' && value !== null) return { property, value: bounds(value) };
  check(
    property === 'states'
      ? Array.isArray(value) && value.every((s) => typeof s === 'string')
      : value === null || typeof value === 'string',
  );
  return { property, value: value ?? null };
}

// Delivery is already known at this point. Never retry a delivered action if a
// later observation conflicts with the native verification.
export function checkPostState(command: string, data: Args) {
  if (data.post_state === undefined) return;
  const states = record(data.post_state).states ?? [];
  check(Array.isArray(states), 'computer_native_delivered_invalid_state');
  if (command === 'check' || command === 'uncheck')
    check(
      !states.includes('indeterminate') && states.includes('checked') === (command === 'check'),
      'computer_native_delivered_state_conflict',
    );
  if (command === 'expand' || command === 'collapse')
    check(
      !states.includes(command === 'expand' ? 'collapsed' : 'expanded'),
      'computer_native_delivered_state_conflict',
    );
}
