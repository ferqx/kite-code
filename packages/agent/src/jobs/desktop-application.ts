import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JobContext, Json } from '../extensions';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import worker from './desktop-app-worker.mjs' with { type: 'text' };
import { axWrites, parseAxCommand } from './desktop-ax';
import { launchIdentity } from './launch-identity';

export const desktopGrant = 'builtin.shell.desktop-application';
export const visualKeys = [
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Meta+F',
  'Meta+A',
  'Meta+Plus',
  'Meta+Minus',
  'Meta+0',
];
export function parseDesktopCommand(command: string) {
  const ax = parseAxCommand(command);
  if (ax) return ax;
  const computer = command.startsWith('computer_execute ');
  const visual =
    /^computer_execute (capture|point|drag|doubleClick|tripleClick|rightClick|scroll|press) --app '([\p{L}\p{N}][\p{L}\p{N} ._-]{0,99})' --window-id (w-\d{1,10}) --state ([a-f0-9]{12})(?: --pixels (\d{1,4},\d{1,4}(?:,\d{1,4},\d{1,4})?))?(?: --scroll (up|down|left|right) ([1-9]\d{0,3}))?(?: --key ([a-zA-Z0-9+]{1,20}))?(?: --axes (0|-?[1-9]\d{0,3}) (0|-?[1-9]\d{0,3}))?(?: --timing ([1-9]\d{2,3}) (0|[1-9]\d{0,2}))?$/u.exec(
      command,
    );
  if (visual && visual[0] === command) {
    const [
      ,
      action,
      app,
      windowId,
      state,
      pixels,
      direction,
      amount,
      key,
      dx,
      dy,
      duration,
      release,
    ] = visual;
    const points = pixels?.split(',').map(Number) ?? [];
    if (
      points.length !==
        (action === 'capture' || action === 'press' ? 0 : action === 'drag' ? 4 : 2) ||
      (action === 'scroll') !== (!!direction || !!dx) ||
      (dx &&
        (direction ||
          (Number(dx) === 0 && Number(dy) === 0) ||
          Math.abs(Number(dx)) + Math.abs(Number(dy)) > 2000)) ||
      (duration &&
        (action !== 'drag' ||
          Number(duration) < 120 ||
          Number(duration) > 1000 ||
          Number(release) > 500)) ||
      Number(amount) > 2000 ||
      (action === 'press') !== !!key ||
      (key && !visualKeys.includes(key))
    )
      return;
    return {
      action: action!,
      app: app!,
      windowId,
      state,
      points,
      direction,
      amount: amount ? Number(amount) : undefined,
      key,
      ...(dx ? { deltaX: Number(dx), deltaY: Number(dy) } : {}),
      ...(duration ? { durationMs: Number(duration), releaseDelayMs: Number(release) } : {}),
      visual: true,
      name: undefined,
      file: undefined,
      text: undefined,
    };
  }
  if (computer) command = '"$KITE_AGENT_DESKTOP" ' + command.slice('computer_execute '.length);
  const match =
    /^"\$KITE_AGENT_DESKTOP" (status|launch|snapshot|click|set-value|open|save) --app (?:'([\p{L}\p{N}][\p{L}\p{N} ._-]{0,99})'|([\p{L}\p{N}][\p{L}\p{N}._-]{0,99}))(?: --window-id (w-\d{1,12}))?(?: --name '([^'\p{C}]{1,100})')?(?: --text '((?:[^'\p{C}]|[\t\n]){1,8192})')?(?: --file '([\p{L}\p{N} _./()-]{1,500}\.txt)')?(?: --state ([0-9a-f]{12}))?(?: --text-json ("(?:[^"\\\p{C}]|\\["\\nt]){1,8192}"))?$/u.exec(
      command,
    );
  if (!match || match[0] !== command) return;
  const [, action, quoted, bare, windowId, name, shellText, file, state, encoded] = match;
  // Keep the Shell escape convention out of JavaScript strings. Only the
  // internal GUI request can carry the JSON string, never a Shell command.
  if (encoded && (!computer || shellText)) return;
  const text: string | undefined = encoded
    ? JSON.parse(encoded)
    : shellText?.replaceAll('\\n', '\n').replaceAll('\\t', '\t');
  if (
    (state && (!windowId || !['click', 'set-value', 'save'].includes(action!))) ||
    (action === 'click' || action === 'set-value') !== !!name ||
    (action !== 'open' && (action === 'set-value') !== !!text) ||
    (action !== 'set-value' && (action === 'open' || action === 'save') !== !!file) ||
    (windowId && !['click', 'set-value', 'save', 'snapshot'].includes(action!)) ||
    ((action === 'save' || action === 'set-value') && !windowId) ||
    file?.split('/').some((part) => !part.trim() || part.startsWith('.') || part.startsWith('-'))
  )
    return;
  return {
    ...(state ? { state } : {}),
    action: action!,
    app: quoted ?? bare!,
    name,
    windowId,
    text,
    file,
  };
}
const extendedActions = new Map([
  ['doubleClick', '双击'],
  ['tripleClick', '三击'],
  ['rightClick', '右键点击'],
  ['scroll', '滚动'],
  ['press', '向已在前台的窗口发送限定的导航和快捷键'],
]);
export function desktopRiskMaterial(
  desktop: NonNullable<ReturnType<typeof desktopTarget>>,
  command: string,
  cwd: string,
): Record<string, Json> {
  return {
    command,
    cwd,
    desktopApplication: desktop.digest,
    application: desktop.bundle,
    scope: desktopRiskScope(desktop),
  };
}
function desktopRiskScope(desktop: NonNullable<ReturnType<typeof desktopTarget>>) {
  if ('ax' in desktop && axWrites.has(desktop.action))
    return (
      'Control a uniquely identified accessibility element in this application using ' +
      desktop.action +
      '. Recheck the window and control before delivery. No arbitrary commands.'
    );
  return 'visual' in desktop
    ? extendedActions.has(desktop.action)
      ? 'Separate session permission for ' +
        desktop.action +
        ' in this app, after a visual window check. ' +
        (desktop.action === 'press'
          ? 'Allows only arrows, Home, End, PageUp, PageDown and Command+F/A/Plus/Minus/0 in an already foreground window.'
          : 'Uses window-relative image coordinates.') +
        ' Assess the entire reusable action scope.'
      : 'Separate session permission to send this app window to the model as a stored screenshot and click or drag within a verified window using image coordinates. Assess exposure and input risks.'
    : 'Session authorization for this single verified macOS application: check permission, launch, list and inspect windows and dialogs, click a unique named control, fill empty non-secure text fields, open an empty workspace .txt in the background and save a matching workspace .txt. May close only a newly opened background document after verifying its URL and exact input in the same job. The host invokes a fixed adapter with pinned binaries and no shell evaluation. No arbitrary commands, keyboard, clipboard or network operations. Evaluate the requested task and this entire reusable scope.';
}
export function desktopTarget(command: string, gui: string | undefined, cli: string | undefined) {
  const input = parseDesktopCommand(command);
  if (!cli || !input || input.app !== gui || process.platform !== 'darwin') return;
  const paths = [
    '/System/Applications',
    '/System/Applications/Utilities',
    '/Applications',
    '/System/Library/CoreServices',
  ]
    .map((dir) => join(dir, `${input.app}.app`))
    .filter((path) => existsSync(path));
  const bundle = paths[0];
  if (paths.length !== 1 || !bundle || realpathSync.native(bundle) !== bundle) return;
  const stat = statSync(bundle, { bigint: true });
  if (!stat.isDirectory()) return;
  const identity = [stat.dev, stat.ino, stat.ctimeNs].join(':');
  const extended = 'visual' in input && extendedActions.has(input.action);
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        bundle,
        identity,
        cli,
        worker,
        'ax' in input && axWrites.has(input.action)
          ? 'ax-' + input.action
          : extended
            ? input.action
            : 'visual' in input,
      ]),
    )
    .digest('hex');
  return { ...input, bundle, identity, cli, digest };
}

// The manifest alone is writable by the user. Pin the upstream macOS 1.4.1 artifacts as well.
const hashes =
  process.arch === 'arm64'
    ? [
        'be27bc095b059e6214b17eb81f0caac1547ff6a523a805dd6c98117b273696ca',
        'e140f59473406a56dda02a81921171df4b8b7cd49bb1b983f38e95eeae32d30d',
      ]
    : [
        '76649153d05146e70ba6237b1ead598a94a8901b34b4ea5a140cd74d01a10ea8',
        '44179e85d401e902031bc316e0d11711ab7bc7273f4f8e3b63235d73e799c140',
      ];
export function desktopProof(ctx: JobContext) {
  const auth = ctx.dispatchAuthorization;
  if (!auth?.revision) return;
  let digest: string | undefined;
  for (const { namespace, data } of dispatchScopeLeaves(auth.snapshot, 'desktop_scope_invalid')) {
    const cap = data.capability;
    if (!cap || typeof cap !== 'object' || Array.isArray(cap) || !cap.desktopApplication) return;
    if (
      namespace !== 'builtin.permissions' ||
      data.workspaceTrust !== true ||
      cap.kind !== 'job' ||
      cap.definitionId !== 'shell.command' ||
      cap.definitionVersion !== '1' ||
      cap.hardAllowed !== true ||
      cap.macosGuiShell !== true ||
      typeof cap.desktopApplication !== 'string' ||
      (digest && digest !== cap.desktopApplication)
    )
      throw Error('desktop_scope_invalid');
    digest = cap.desktopApplication;
  }
  return digest;
}
export function desktopLaunch(
  command: string,
  cli: string | undefined,
  digest: string,
  temp: string,
  workspace?: string,
) {
  const target = desktopTarget(command, parseDesktopCommand(command)?.app, cli);
  if (!target || target.digest !== digest) throw Error('desktop_application_changed');
  const assets = [target.cli, join(dirname(target.cli), 'agent-desktop-macos-helper')].map(
    (path, index) => {
      const fact = launchIdentity(path, true);
      if (fact.canonical !== path || fact.digest !== hashes[index])
        throw Error('desktop_program_changed');
      return fact;
    },
  );
  return {
    executable: process.execPath,
    argv: [
      '--input-type=module',
      '--eval',
      worker,
      '--',
      JSON.stringify({ ...target, workspace, computer: command.startsWith('computer_execute ') }),
    ],
    cwd: temp,
    assets,
    desktopEnv: { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin', HOME: temp },
  };
}

export function graphicalJob(
  value: { command: string; guiApplicationName?: string; workdir?: string },
  cli: string | undefined,
) {
  const desktop = desktopCapability(
    value.command,
    value.guiApplicationName,
    value.workdir ? undefined : cli,
  );
  if (!desktop.desktopApplication)
    return { hardAllowed: false, denialReason: 'computer_target_unavailable' };
  return { requiresApproval: true as const, ...desktop };
}
export function desktopCapability(
  command: string,
  gui: string | undefined,
  cli: string | undefined,
) {
  const target = desktopTarget(command, gui, cli);
  if (!target) return {};
  return {
    desktopApplication: target.digest,
    guiSession: 'computer.execute' as const,
    guiTarget: {
      app: target.app,
      identity: createHash('sha256')
        .update(JSON.stringify([target.bundle, target.identity, target.cli, worker]))
        .digest('hex'),
    },
  };
}
export function hasDesktopGrant(ctx: JobContext, digest: string) {
  const grant = ctx.dispatchAuthorization?.acceptedGrant;
  if (
    grant?.contractId === 'builtin.gui.session' &&
    grant.scope &&
    typeof grant.scope === 'object' &&
    !Array.isArray(grant.scope)
  ) {
    const { tool, app, identity } = grant.scope;
    if (tool !== 'computer.execute' || typeof app !== 'string' || typeof identity !== 'string')
      return false;
    const leaves = Array.from(
      dispatchScopeLeaves(ctx.dispatchAuthorization?.snapshot, 'desktop_scope_invalid'),
    );
    return (
      leaves.length > 0 &&
      leaves.every(({ data }) => {
        const cap = data.capability;
        if (
          !cap ||
          typeof cap !== 'object' ||
          Array.isArray(cap) ||
          cap.desktopApplication !== digest
        )
          return false;
        const target = cap.guiTarget;
        return (
          !!target &&
          typeof target === 'object' &&
          !Array.isArray(target) &&
          target.app === app &&
          target.identity === identity
        );
      })
    );
  }
  return (
    grant?.contractId === desktopGrant &&
    !!grant.scope &&
    typeof grant.scope === 'object' &&
    !Array.isArray(grant.scope) &&
    grant.scope.identity === digest
  );
}
export function fullDesktopDispatch(ctx: JobContext) {
  return Array.from(
    dispatchScopeLeaves(ctx.dispatchAuthorization?.snapshot, 'desktop_scope_invalid'),
  ).every((leaf) => leaf.data.mode === 'full');
}
