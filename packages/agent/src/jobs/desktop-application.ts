import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JobContext } from '../extensions';
import { type GrantCandidate, grantScopeDigest } from '../permission-grants';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import worker from './desktop-app-worker.mjs' with { type: 'text' };
import { launchIdentity } from './launch-identity';

export const desktopGrant = 'builtin.shell.desktop-application';
export function parseDesktopCommand(command: string) {
  const computer = command.startsWith('computer_execute ');
  const visual =
    /^computer_execute (capture|point|drag) --app '([\p{L}\p{N}][\p{L}\p{N} ._-]{0,99})' --window-id (w-\d{1,10}) --state ([a-f0-9]{12})(?: --pixels (\d{1,4},\d{1,4}(?:,\d{1,4},\d{1,4})?))?$/u.exec(
      command,
    );
  if (visual && visual[0] === command) {
    const [, action, app, windowId, state, pixels] = visual;
    const points = pixels?.split(',').map(Number) ?? [];
    if (points.length !== (action === 'capture' ? 0 : action === 'point' ? 2 : 4)) return;
    return {
      action: action!,
      app: app!,
      windowId,
      state,
      points,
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
  const digest = createHash('sha256')
    .update(JSON.stringify([bundle, identity, cli, worker, 'visual' in input]))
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

export function desktopCapability(
  command: string,
  gui: string | undefined,
  cli: string | undefined,
) {
  const target = desktopTarget(command, gui, cli);
  if (!target) return {};
  const candidate = {
    ruleId: 'builtin.shell.application',
    contractId: desktopGrant,
    scope: { app: target.app, identity: target.digest },
    bindings: [{ kind: 'job' as const, definitionId: 'shell.command', definitionVersion: '1' }],
    presentation: {
      label:
        'visual' in target
          ? `本会话内允许向模型发送 ${target.app} 窗口截图并按图点击或拖拽`
          : `本会话内允许操控 ${target.app}`,
      details:
        'visual' in target
          ? [
              '窗口画面可能包含敏感内容。截图将保存在会话中并发送给模型，允许在窗口内按坐标点击和拖拽。',
              target.bundle,
            ]
          : [
              '允许启动、查看窗口、点击控件、填写空白非密码文本框，以及在后台打开工作区空白 .txt 并保存工作区文本。仅可自动关闭本次新开、路径与正文均已核实的后台文稿。',
              target.bundle,
            ],
    },
  };
  const offer: GrantCandidate = { ...candidate, scopeDigest: grantScopeDigest(candidate) };
  return {
    desktopApplication: target.digest,
    grantOffers: [offer],
    grantSatisfiesDefaultCheck: true as const,
  };
}
export function hasDesktopGrant(ctx: JobContext, digest: string) {
  const grant = ctx.dispatchAuthorization?.acceptedGrant;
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
