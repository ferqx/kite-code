import type { Json } from '../extensions';

export const windowWrites = new Set(['moveWindow', 'resizeWindow', 'minimize']);
export const axWrites = new Set([
  ...windowWrites,
  'check',
  'uncheck',
  'toggle',
  'expand',
  'collapse',
  'select',
  'scroll',
  'scrollTo',
  'type',
  'focus',
]);
export const axMethods = new Set([
  'permissions',
  'version',
  'listApps',
  'listDisplays',
  'listWindows',
  'listSurfaces',
  'find',
  'get',
  'is',
  'waitFor',
  ...axWrites,
]);
type Args = Record<string, Json>;
const label = (v: Json | undefined): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= 160 && !/\p{C}/u.test(v);
const integer = (v: Json | undefined, max: number) =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= max;
function valid(action: string, args: Args) {
  const only = (...keys: string[]) => Object.keys(args).every((k) => keys.includes(k));
  const { role, name, exact, limit, property, direction, amount, predicate, timeoutMs, value } =
    args;
  switch (action) {
    case 'type':
      return (
        only('text') &&
        typeof args.text === 'string' &&
        args.text.length > 0 &&
        args.text.length <= 8192 &&
        Buffer.byteLength(args.text) <= 10000 &&
        !/[^\P{C}\n\t]/u.test(args.text)
      );
    case 'focus':
      return only();
    case 'moveWindow':
    case 'resizeWindow':
    case 'minimize': {
      if (args.preview !== undefined && args.preview !== true) return false;
      if (action === 'minimize') return only('preview');
      if (action === 'moveWindow')
        return (
          only('preview', 'x', 'y') &&
          [args.x, args.y].every(
            (v) => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 100000,
          )
        );
      return (
        only('preview', 'width', 'height') &&
        integer(args.width, 32768) &&
        integer(args.height, 32768)
      );
    }
    case 'inspect':
      return (
        only('maxDepth', 'compact', 'interactiveOnly', 'includeBounds', 'skeleton') &&
        (args.maxDepth === undefined || integer(args.maxDepth, 50)) &&
        ['compact', 'interactiveOnly', 'includeBounds', 'skeleton'].every(
          (k) => args[k] === undefined || typeof args[k] === 'boolean',
        )
      );
    case 'find': {
      const { states, actions, nth, first, last, count } = args;
      const filter = (v: Json | undefined, pattern: RegExp) =>
        v === undefined ||
        (Array.isArray(v) &&
          v.length > 0 &&
          v.length <= 20 &&
          v.every((s) => typeof s === 'string' && pattern.test(s)) &&
          new Set(v.map((s) => String(s).split('=')[0])).size === v.length);
      return (
        only(
          'role',
          'name',
          'exact',
          'limit',
          'states',
          'actions',
          'nth',
          'first',
          'last',
          'count',
          'text',
          'value',
          'description',
          'nativeId',
        ) &&
        [name, role, states, actions, args.text, args.value, args.description, args.nativeId].some(
          (v) => v !== undefined,
        ) &&
        [args.text, args.value, args.description, args.nativeId].every(
          (v) => v === undefined || label(v),
        ) &&
        filter(
          states,
          /^(focused|disabled|expanded|collapsed|checked|selected|hidden|busy|modal|required|indeterminate|pressed|readonly|offscreen|invalid|multiselectable|haspopup)(=(true|false))?$/,
        ) &&
        filter(
          actions,
          /^(click|check|uncheck|select|toggle|expand|collapse|scrollTo|scroll|setValue|type|focus)$/,
        ) &&
        [count, first, last].every((v) => v === undefined || v === true) &&
        [count, first, last, nth, limit].filter((v) => v !== undefined).length <= 1 &&
        (nth === undefined || (typeof nth === 'number' && Number.isSafeInteger(nth) && nth >= 0)) &&
        (role === undefined || label(role)) &&
        (name === undefined || label(name)) &&
        (exact === undefined || typeof exact === 'boolean') &&
        (limit === undefined || integer(limit, 200))
      );
    }
    case 'get':
    case 'is':
      return (
        only('property') &&
        typeof property === 'string' &&
        (action === 'get'
          ? ['text', 'value', 'title', 'bounds', 'role', 'states']
          : ['visible', 'enabled', 'checked', 'focused', 'expanded', 'selected']
        ).includes(property)
      );
    case 'select':
      return only('value') && label(value) && !value.startsWith('-');
    case 'scroll':
      return (
        only('direction', 'amount') &&
        typeof direction === 'string' &&
        ['up', 'down', 'left', 'right'].includes(direction) &&
        (amount === undefined || integer(amount, 100))
      );
    case 'waitFor':
      if (timeoutMs !== undefined && !integer(timeoutMs, 15000)) return false;
      if (args.count !== undefined)
        return (
          only('text', 'count', 'timeoutMs') &&
          typeof args.count === 'number' &&
          Number.isSafeInteger(args.count) &&
          args.count >= 0 &&
          typeof args.text === 'string' &&
          args.text.length <= 512 &&
          !!args.text.trim()
        );
      if (args.event !== undefined) {
        if (args.event === 'surface-appeared' || args.event === 'surface-dismissed')
          return (
            only('event', 'surface', 'timeoutMs') &&
            typeof args.surface === 'string' &&
            ['menu', 'sheet', 'popover', 'alert'].includes(args.surface)
          );
        return (
          only('event', 'timeoutMs') &&
          typeof args.event === 'string' &&
          ['window-closed', 'window-opened', 'focus-changed'].includes(args.event)
        );
      }
      if (args.window !== undefined) return only('window', 'timeoutMs') && label(args.window);
      if (args.menu !== undefined)
        return only('menu', 'timeoutMs') && (args.menu === 'open' || args.menu === 'closed');
      if (args.surface !== undefined)
        return (
          only('surface', 'timeoutMs') &&
          typeof args.surface === 'string' &&
          ['menu', 'sheet', 'popover', 'alert'].includes(args.surface)
        );
      return (
        only('predicate', 'action', 'timeoutMs', 'expected') &&
        typeof predicate === 'string' &&
        ['exists', 'visible', 'enabled', 'actionable', 'value'].includes(predicate) &&
        (predicate === 'actionable'
          ? args.action === 'click' || args.action === 'setValue' || args.action === 'type'
          : args.action === undefined) &&
        (predicate === 'value'
          ? typeof args.expected === 'string' && /^[a-f0-9]{64}$/.test(args.expected)
          : args.expected === undefined)
      );
    default:
      return only();
  }
}

// Only internal computer Jobs may use this grammar. No script-supplied CLI arguments,
// state directory, or native refs. A proof is the digest of a complete observation.
export function parseAxCommand(command: string) {
  const match =
    /^computer_execute ([A-Za-z]+) --app '([\p{L}\p{N}][\p{L}\p{N} ._-]{0,99})' --ax (\{[^\r\n]{0,17000}\})$/u.exec(
      command,
    );
  if (!match || match[0] !== command || (!axMethods.has(match[1]!) && match[1] !== 'inspect'))
    return;
  const action = match[1]!;
  if (action !== 'type' && match[3]!.length > 2050) return;
  let input: Args;
  try {
    input = JSON.parse(match[3]!);
    if (JSON.stringify(input) !== match[3]) return;
  } catch {
    return;
  }
  const { windowId, proof, owner, rootProof, sourceSurface, ...ax } = input;
  if (
    rootProof !== undefined &&
    (!['find', 'inspect'].includes(action) ||
      typeof rootProof !== 'string' ||
      !/^[0-9a-f]{64}$/.test(rootProof) ||
      ax.skeleton === true)
  )
    return;
  if (
    sourceSurface !== undefined &&
    (typeof sourceSurface !== 'string' ||
      !['window', 'sheet', 'popover', 'alert'].includes(sourceSurface) ||
      !(['find', 'inspect'].includes(action) || (proof !== undefined && !windowWrites.has(action))))
  )
    return;
  const scoped =
    !['listApps', 'listWindows', 'permissions', 'version'].includes(action) &&
    ax.window === undefined;
  const element =
    scoped &&
    !['find', 'listSurfaces', 'listDisplays', 'inspect'].includes(action) &&
    ax.event === undefined &&
    !(action === 'waitFor' && ax.count !== undefined) &&
    ax.menu === undefined &&
    ax.surface === undefined;
  if (
    (ax.event !== undefined && !owner) ||
    (owner !== undefined && (!scoped || typeof owner !== 'string' || !/^[a-f0-9]{64}$/.test(owner)))
  )
    return;
  if (
    scoped ? typeof windowId !== 'string' || !/^w-\d{1,12}$/.test(windowId) : windowId !== undefined
  )
    return;
  if (element ? typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof) : proof !== undefined)
    return;
  if (!valid(action, ax)) return;
  return {
    action,
    app: match[2]!,
    ax,
    rootProof: rootProof as string | undefined,
    sourceSurface: sourceSurface as string | undefined,
    owner: owner as string | undefined,
    proof: proof as string | undefined,
    windowId: windowId as string | undefined,
    state: undefined,
    name: undefined,
    text: action === 'type' ? (ax.text as string) : undefined,
    file: undefined,
  };
}
