import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { DocumentOperation, ShellOutputCollection } from '../jobs/output-collection';
import type { Json } from '../storage/types';
import { AgentError } from '../storage/types';
import {
  verifyDocumentHelper,
  verifyDocumentNodeLauncher,
} from '../tools/documents/document-runtime';
import { isSessionOutputName } from '../tools/session-output-path';
import type { ShellConfigurationOptions } from './shell';
import { asset } from './shell-assets';
import type { ShellRiskScope } from './shell-risk-facts';
import { quote } from './shell-search';
import { defaultShellScope } from './workspace-shell-read';

const posixPrefix = '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" stage --input ';
const powershellPrefix =
  '& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER stage --input ';

function contained(parent: string, path: string) {
  const rel = relative(parent, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function canonicalOrOriginal(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function literal(raw: string, powershell: boolean) {
  if (powershell && /^[\p{L}\p{N}_.:/-]+$/u.test(raw)) return raw;
  if (!powershell && /^[^\s"'`$;&|<>(){}*?[\]!#~\\‘’“”]+$/u.test(raw)) return raw;
  if (/^'[^'\r\n‘’]*'$/u.test(raw)) return raw.slice(1, -1);
  if (!powershell && /^"\$PWD\/[^"`$\\\r\n]+"$/u.test(raw)) return raw.slice(6, -1);
  if (/^"[^"`$\\\r\n“”]+"$/u.test(raw)) return raw.slice(1, -1);
  return undefined;
}

export type DocumentDelivery = {
  source: string;
  sourceRoot: string;
  sourceIdentity: string;
  outputName: string;
};

/**
 * Only describe the existing literal, standalone helper invocation. A command
 * with scripts, sequencing, environment assignments, or redirects is not this
 * operation. Never infer authority from a mention of the helper or output dir.
 */
export function describeDocumentDelivery(input: {
  command: string;
  root: string;
  cwd: string;
  powershell: boolean;
  enabled: boolean;
  boundWorkspace?: boolean;
  protectedPaths: readonly string[];
}): DocumentDelivery | 'invalid-source' | undefined {
  if (!input.enabled) return;
  const prefix = input.powershell ? powershellPrefix : posixPrefix;
  const command = input.command.trim();
  if (!command.startsWith(prefix)) return;
  const token = command.slice(prefix.length);
  // Only the host-bound root has this meaning. Never expand arbitrary shell
  // expressions or read an environment variable supplied by the command.
  const workspacePath =
    input.boundWorkspace && !input.powershell
      ? /^"\$KITE_WORKSPACE_DIR\/([^"$`\\\r\n“”]+)"$/u.exec(token)?.[1]
      : undefined;
  const value = workspacePath ?? literal(token, input.powershell);
  if (value === undefined) return;
  if (
    !value ||
    value.startsWith('-') ||
    /[\p{Cc}\p{Cf}]/u.test(value) ||
    value.replace(/^[A-Za-z]:[\\/]/u, '').includes(':') ||
    value.split(/[\\/]/u).some((part) => part === '..')
  )
    return 'invalid-source';
  if (workspacePath && isAbsolute(workspacePath)) return 'invalid-source';
  const path = resolve(workspacePath ? input.root : input.cwd, value);
  const sourceRoot = input.root;
  if (
    !contained(sourceRoot, path) ||
    /(?:^|[\\/])(?:\.[^\\/]+|[^\\/]+\.(?:key|pem|p12|pfx)|id_(?:rsa|ed25519|ecdsa))(?:[\\/]|$)/iu.test(
      relative(sourceRoot, path),
    )
  )
    return 'invalid-source';
  try {
    const canonical = realpathSync.native(path);
    if (
      (process.platform === 'win32'
        ? canonical.toLowerCase() !== path.toLowerCase()
        : canonical !== path) ||
      input.protectedPaths.some(
        (root) => contained(root, path) || contained(canonicalOrOriginal(root), path),
      )
    )
      return 'invalid-source';
    // Checking the full chain separately also rejects aliases that happen to
    // canonicalize to the same spelling, and avoids using a final symlink.
    for (let current = dirname(path); current !== sourceRoot; current = dirname(current)) {
      if (current === dirname(current) || lstatSync(current).isSymbolicLink())
        return 'invalid-source';
    }
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size === 0n || stat.size > 268435456n)
      return 'invalid-source';
    return {
      source: canonical,
      sourceRoot,
      outputName: basename(canonical),
      sourceIdentity: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
    };
  } catch {
    return 'invalid-source';
  }
}

async function verifiedDocumentDeliveryBinding(
  env: Readonly<Record<string, string>>,
  executable: string,
) {
  const {
    KITE_DOCUMENTS_HELPER: helper,
    KITE_DOCUMENTS_BUN: runner,
    KITE_DOCUMENTS_NODE: node,
  } = env;
  if (!helper || !runner || (node ?? runner) !== executable) return;
  try {
    if ((await verifyDocumentHelper()) !== helper) return;
    if (node && (await verifyDocumentNodeLauncher()) !== runner) return;
    // The configured Node is the same executable already bound by the Shell
    // installation. Attest only the helper and launcher here.
    const bind = () => Promise.all([asset(helper, false), ...(node ? [asset(runner, true)] : [])]);
    return { helper, runner, node, assets: await bind(), bind };
  } catch {
    return;
  }
}

export function documentDeliveryReview(
  delivery: DocumentDelivery,
  command: string,
  cwd: string,
  scope: ShellRiskScope,
): Record<string, Json> {
  return {
    command,
    cwd,
    scope: { ...scope },
    commandFacts: {
      availability: 'available',
      operation: 'stage_existing_workspace_output',
      source: delivery.source,
      workspaceRoot: delivery.sourceRoot,
      destination: 'host_owned_current_shell_job_output_directory',
      outputName: delivery.outputName,
      overwrites: false,
      modifiesSource: false,
      network: false,
      collector: 'current_run_only_after_success',
    },
  };
}

export function documentDeliveryCommand(
  delivery: DocumentDelivery,
  binding: { helper: string; runner: string; node?: string },
  powershell: boolean,
) {
  const argv = [
    binding.runner,
    '--no-install',
    binding.helper,
    'stage',
    '--input',
    delivery.source,
    '--source-identity',
    delivery.sourceIdentity,
  ];
  if (powershell) {
    // Keep values literal in PowerShell, including its smart-quote delimiters.
    const literal = (s: string) => `'${s.replace(/['‘’]/gu, '$&$&')}'`;
    return `& ${argv.map(literal).join(' ')}`;
  }
  return `exec ${argv.map(quote).join(' ')}`;
}

// Only the literal POSIX operation documented by the bundled Office skills.
// Never execute the caller's shell syntax on the direct publication path.
export function officePublication(command: string) {
  const match =
    /^"\$KITE_DOCUMENTS_BUN" --no-install "\$KITE_DOCUMENTS_HELPER" publish --input '([^']+)' --out '([^']+)'$/u.exec(
      command,
    );
  if (!match || match[0] !== command) return;
  const [, source, target] = match;
  if (!isSessionOutputName(source) || !isSessionOutputName(target)) return;
  const suffix = /\.(docx|xlsx|pptx|pdf)$/iu;
  const format = suffix.exec(source)?.[1]?.toLowerCase();
  if (!format || format !== suffix.exec(target)?.[1]?.toLowerCase()) return;
  return { source, target };
}

type BoundDelivery = ReturnType<typeof describeDocumentDelivery>;

export async function createDocumentDelivery(
  input: { workspaceRoot: string; protectedPaths: readonly string[]; binding: Json },
  options: ShellConfigurationOptions,
) {
  const powershell = options.windows?.kind === 'powershell';
  const binding =
    options.outputCollection &&
    options.host?.temporaryRoot &&
    (await verifiedDocumentDeliveryBinding(options.env, options.bunExecutable));
  type Request = { command: string; gui: boolean; executionScope: ShellRiskScope };
  function inspect(value: Request, cwd: string) {
    return describeDocumentDelivery({
      ...input,
      root: input.workspaceRoot,
      boundWorkspace: options.platform === 'darwin' && !!options.scratch,
      powershell,
      command: value.command,
      cwd,
      enabled: !!binding && !value.gui && defaultShellScope(value.executionScope),
    });
  }
  const reviewed = new Map<string, BoundDelivery>();
  return {
    inspect,
    // Program locations are installation facts. They carry no attachment or workspace access.
    scratchPrograms:
      binding && options.platform === 'darwin'
        ? {
            KITE_DOCUMENTS_BUN: binding.runner,
            KITE_DOCUMENTS_HELPER: binding.helper,
            ...(binding.node ? { KITE_DOCUMENTS_NODE: binding.node } : {}),
          }
        : undefined,
    collection(
      command: string,
      publication?: Exclude<DocumentOperation, { kind: 'scratch' }>,
      scratch?: { invocation?: string },
    ): ShellOutputCollection | undefined {
      const collection = options.outputCollection;
      if (!collection) return;
      let operation: DocumentOperation | undefined = publication;
      if (!operation && scratch && options.platform === 'darwin') {
        operation = {
          kind: 'scratch',
          invocation: scratch.invocation,
          async verify() {
            if (!binding || !isDeepStrictEqual(await binding.bind(), binding.assets))
              throw new AgentError('shell_asset_changed');
          },
        };
      }
      if (!operation) return collection;
      return {
        prepare(context, identity, script) {
          if (operation.kind === 'scratch' && operation.invocation && script !== command)
            throw new AgentError('shell_asset_changed');
          return collection.prepare(context, identity, script, operation);
        },
      };
    },
    publication(value: Request & { workdir?: string }, cwd: string, sessionId: string) {
      if (
        !binding ||
        options.platform !== 'darwin' ||
        !options.scratch ||
        value.gui ||
        !defaultShellScope(value.executionScope)
      )
        return;
      const publication = officePublication(value.command);
      if (!publication || value.workdir === undefined) return publication;
      const scratch = options.scratch.existingDirectory(sessionId, input.workspaceRoot);
      if (
        scratch?.canonical === cwd &&
        (value.workdir === '$KITE_SCRATCH_DIR' || value.workdir === cwd)
      )
        return publication;
      return undefined;
    },
    async publish(names: NonNullable<ReturnType<typeof officePublication>>) {
      if (!binding || !isDeepStrictEqual(await binding.bind(), binding.assets))
        throw new AgentError('shell_asset_changed');
      return (
        'exec ' +
        [
          binding.runner,
          '--no-install',
          binding.helper,
          'publish',
          '--input',
          names.source,
          '--out',
          names.target,
        ]
          .map(quote)
          .join(' ')
      );
    },
    inspectForDispatch(value: Request, cwd: string, executionId: string) {
      const actual = inspect(value, cwd);
      const expected = reviewed.get(executionId);
      reviewed.delete(executionId);
      if (expected && !isDeepStrictEqual(actual, expected))
        throw new AgentError('shell_review_entry_changed');
      return actual;
    },
    fingerprint(delivery: BoundDelivery) {
      return delivery
        ? { documentDelivery: delivery, documentAssets: binding ? binding.assets : null }
        : {};
    },
    review(value: Request, cwd: string, scope: ShellRiskScope, executionId?: string) {
      if (executionId) reviewed.delete(executionId);
      const delivery = inspect(value, cwd);
      if (!binding || !delivery || delivery === 'invalid-source') return;
      if (executionId) reviewed.set(executionId, delivery);
      const material = documentDeliveryReview(delivery, value.command, cwd, scope);
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify({ binding: input.binding, delivery, material, assets: binding.assets }),
        )
        .digest('hex');
      return { material, fingerprint, reusable: false };
    },
    async launch(delivery: BoundDelivery) {
      if (!binding || !delivery || delivery === 'invalid-source') return;
      if (!isDeepStrictEqual(await binding.bind(), binding.assets))
        throw new AgentError('shell_asset_changed');
      return documentDeliveryCommand(delivery, binding, powershell);
    },
  };
}
