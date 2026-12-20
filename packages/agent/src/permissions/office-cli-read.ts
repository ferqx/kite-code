import { lstatSync, realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { BundledOfficeCliInvocation } from '../jobs/officecli-runtime';
import { quote } from './shell-search';

type Asset = { readonly path: string; readonly digest: string };
export type OfficeCliReadLaunch = {
  command: string;
  officeCliDigest: string;
  officeCli?: BundledOfficeCliInvocation;
  officeCliInputIdentity?: string;
};

const topics = /^(?:docx|xlsx|pptx|get|validate|query|view)$/u;
const selector = /^\/(?:[A-Za-z_][A-Za-z0-9_-]*(?:\[[1-9][0-9]{0,5}\])?(?:\/|$))*$/u;
const privatePath =
  /(?:^|\/)(?:\.[^/]+|[^/]+\.(?:pem|key|p12|pfx)|id_(?:rsa|ed25519|ecdsa))(?:\/|$)/iu;

const normalized = (value: string) => value.replaceAll('\\', '/');
const dosDevice = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;
const windowsAbsolute = /^[A-Za-z]:[\\/]/u;
function within(api: typeof posix, root: string, path: string) {
  const delta = api.relative(root, path);
  return delta !== '..' && !delta.startsWith(`..${api.sep}`) && !api.isAbsolute(delta);
}

function matching(api: typeof posix, left: string, right: string) {
  return api === win32
    ? api.normalize(left).toLowerCase() === api.normalize(right).toLowerCase()
    : left === right;
}

function inputFile(
  api: typeof posix,
  root: string,
  cwd: string,
  operand: string,
  protectedPaths: readonly string[],
) {
  const windows = api === win32;
  const spelling = windows ? normalized(operand) : operand;
  if (
    !/\.(?:docx|xlsx|pptx)$/iu.test(operand) ||
    operand.startsWith('-') ||
    /[\p{Cc}\p{Cf}]/u.test(operand) ||
    spelling
      .split('/')
      .some(
        (part) =>
          part === '..' ||
          (windows && (dosDevice.test(part) || (/[. ]$/u.test(part) && part !== '.'))),
      ) ||
    (windows
      ? /[*?"<>|]/u.test(spelling) ||
        /:/u.test(spelling.replace(/^[A-Za-z]:\//u, '')) ||
        (spelling.startsWith('/') && !windowsAbsolute.test(operand))
      : operand.includes('\\'))
  )
    return;
  const path = api.resolve(cwd, spelling);
  const local = normalized(api.relative(root, path));
  if (
    !within(api, root, path) ||
    privatePath.test(local) ||
    !matching(api, realpathSync.native(path), path)
  )
    return;
  for (const item of protectedPaths) {
    if (within(api, item, path)) return;
    try {
      if (within(api, realpathSync.native(item), path)) return;
    } catch {
      // The original protected spelling still excludes files created there.
    }
  }
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) return;
  return { path, identity: `${stat.dev}:${stat.ino}` };
}

/** Prove this exact source invocation, never infer safety from the command name alone. */
export function planBundledOfficeRead(input: {
  readonly windows?: boolean;
  readonly root: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly protectedPaths: readonly string[];
  readonly invocation?: { readonly argv: readonly string[]; readonly configuredAlias: boolean };
  readonly asset: () => Asset | undefined;
}): OfficeCliReadLaunch | undefined {
  const words = input.invocation?.argv;
  if (!words || words.length < 2 || words.length > 4) return;
  const [program, verb, operand, selected] = words;
  const api = input.windows ? win32 : posix;
  const bare = input.windows ? /^officecli(?:[.]exe)?$/iu.test(program!) : program === 'officecli';
  const configured = input.env.KITE_OFFICE_CLI;
  if (!configured || (!bare && (!api.isAbsolute(program!) || !matching(api, program!, configured))))
    return;
  try {
    if (
      !within(api, input.root, input.cwd) ||
      privatePath.test(normalized(api.relative(input.root, input.cwd))) ||
      !matching(api, realpathSync.native(input.cwd), input.cwd) ||
      input.protectedPaths.some((item) => within(api, item, input.cwd))
    )
      return;
    const help =
      (words.length === 2 && ['--help', '-h', '--version', 'help'].includes(verb!)) ||
      (words.length === 3 && verb === 'help' && topics.test(operand!));
    const read =
      (words.length === 3 && verb === 'validate') ||
      (words.length === 4 && verb === 'get' && selector.test(selected!)) ||
      (words.length === 4 && verb === 'query' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(selected!));
    if (!help && !read) return;
    const file = read
      ? inputFile(api, input.root, input.cwd, operand!, input.protectedPaths)
      : undefined;
    if (read && !file) return;
    const asset = input.asset();
    if (
      !asset ||
      !matching(api, configured, asset.path) ||
      (!input.invocation?.configuredAlias &&
        bare &&
        !matching(api, input.env.PATH?.split(api.delimiter)[0] ?? '', api.dirname(asset.path)))
    )
      return;
    const argv = read
      ? [verb!, file!.path, ...(selected === undefined ? [] : [selected])]
      : words.slice(1);
    return {
      // TMPDIR is native, isolated, and populated by the owning Shell Job.
      // Do not expose the user's HOME or run automatic update/resident code.
      command: input.windows
        ? JSON.stringify([asset.path, ...argv])
        : `exec /usr/bin/env -i PATH=/usr/bin:/bin HOME="\${TMPDIR:?}" TMPDIR="$TMPDIR" ` +
          'OFFICECLI_SKIP_UPDATE=1 OFFICECLI_NO_AUTO_RESIDENT=1 ' +
          [asset.path, ...argv].map(quote).join(' '),
      officeCliDigest: asset.digest,
      ...(input.windows ? { officeCli: { ...asset, argv } } : {}),
      ...(file ? { officeCliInputIdentity: file.identity } : {}),
    };
  } catch {
    // Unverified package, path, or options stay on the normal approval path.
    return;
  }
}
