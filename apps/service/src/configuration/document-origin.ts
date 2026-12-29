import { createHash } from 'node:crypto';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AgentRuntime } from '@kite-ai/agent';
import { createWorkspaceFiles, fileObjectKey, isSessionOutputName } from '@kite-ai/agent/files';

export const prefixes = [
  '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" ',
  '& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER ',
];

type Origin = { root: string; path: string; replyKeys?: string[] };
type Base = Origin & { hash: string | null };
type Version = {
  fileId: string;
  sourceExecutionId: string;
  sourceRunId: string;
  name: string;
  relativePath: string;
};
type Provenance = Pick<AgentRuntime, 'getExecution' | 'getRun'>;

async function rootKey(workspace: string) {
  const path = await realpath(workspace);
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw Error('document_workspace_changed');
  return createHash('sha256')
    .update(JSON.stringify([path, String(info.dev), String(info.ino)]))
    .digest('hex');
}

function literal(token: string) {
  if (/^'[^'\r\n‘’]*'$/u.test(token) || /^"[^"$`\\\r\n“”]*"$/u.test(token))
    return token.slice(1, -1);
  if (/^[\p{L}\p{N}_.:/-]+$/u.test(token)) return token;
  return undefined;
}

/** Match the entire helper invocation, never just the basename of a collected file. */
export function deliveryPath(command: string, workspace: string) {
  const standalone = command
    .trim()
    .replace(/^set -(?:eu|ue|e)\r?\n(?="\$KITE_DOCUMENTS_BUN")/u, '');
  const prefix = prefixes.find((value) => standalone.startsWith(value));
  if (!prefix) return;
  const args = standalone.slice(prefix.length);
  const publish = /^publish --input (.+) --out (.+)$/.exec(args);
  if (publish && isSessionOutputName(literal(publish[1]!))) {
    const name = literal(publish[2]!);
    if (isSessionOutputName(name)) return name;
  }
  const stage = /^stage --input (.+)$/.exec(args);
  if (!stage) return;
  const source = literal(stage[1]!);
  if (!source || source.split(/[\\/]/u).includes('..')) return;
  const path = relative(workspace, resolve(workspace, source));
  if (!path || isAbsolute(path) || !path.split(sep).every(isSessionOutputName)) return;
  return path;
}

export interface DocumentScope {
  expectedStoreId: string;
  subjectId: string;
  workspace: string;
  protectedPaths: readonly string[];
  bases: Map<string, Base>;
}

export async function documentOrigin(
  script: string,
  workspace: string,
  publication?: { kind: 'stage'; source: string } | { kind: 'publish'; name: string },
  scope?: { storeId: string; sessionId: string },
): Promise<Origin | undefined> {
  // The approved argv may have replaced the original command completely.
  // In particular, a relative stage input was resolved in the Job's actual cwd.
  const path =
    publication?.kind === 'stage'
      ? relative(workspace, publication.source)
      : (publication?.name ?? deliveryPath(script, workspace));
  if (!path || isAbsolute(path) || !path.split(sep).every(isSessionOutputName)) return;
  const root = await rootKey(workspace);
  if (!scope) return { path, root };
  // Do not put either spelling of the workspace path in the file list.
  const replyKeys = [path, join(workspace, path)].map((target) =>
    createHash('sha256')
      .update(JSON.stringify([scope.storeId, scope.sessionId, target.split(sep).join('/')]))
      .digest('hex'),
  );
  return { path, root, replyKeys };
}

export async function verifyProjectRevision(
  runtime: Pick<AgentRuntime, 'requiredProjectRevision'>,
  executionId: string,
  workspace: string,
  source: string,
  signal: AbortSignal,
) {
  const files = createWorkspaceFiles({ root: workspace, strictReads: true, protectReads: true });
  try {
    const path = relative(workspace, source).split(sep).join('/');
    const { file } = await files.inspectIdentity(path);
    if (!file) return;
    const prior = await runtime.requiredProjectRevision(executionId, fileObjectKey(file));
    if (!prior) return;
    const snapshot = await files.readBytes(path, { maxBytes: 8 * 1024 * 1024, signal });
    if (
      fileObjectKey(snapshot.baseline) !== fileObjectKey(file) ||
      snapshot.baseline.hash === prior
    )
      throw Error('document_version_conflict');
  } finally {
    await files.close();
  }
}

export async function deliveryProducer(
  runtime: Provenance,
  scope: Pick<DocumentScope, 'expectedStoreId'>,
  sessionId: string,
  item: Version,
) {
  const job = await runtime.getExecution(item.sourceExecutionId);
  if (
    !job ||
    job.sessionId !== sessionId ||
    job.originStoreId !== scope.expectedStoreId ||
    job.definitionId !== 'shell.command' ||
    job.status !== 'succeeded'
  )
    throw Error('document_origin_unverified');
  const parent = job.parentExecutionId
    ? await runtime.getExecution(job.parentExecutionId)
    : undefined;
  if (
    !parent ||
    parent.definitionId !== 'shell.execute' ||
    parent.runId !== item.sourceRunId ||
    parent.sessionId !== sessionId ||
    parent.originStoreId !== scope.expectedStoreId
  )
    throw Error('document_origin_unverified');
  return { job, parent };
}

async function originalPath(
  runtime: Provenance,
  scope: Pick<DocumentScope, 'workspace' | 'expectedStoreId'>,
  sessionId: string,
  item: Version,
) {
  const { job, parent } = await deliveryProducer(runtime, scope, sessionId, item);
  const input = parent.input as { command?: string; workdir?: string };
  const provenance = job.reference as {
    documentOrigin?: Origin;
    outputDirectoryOnly?: boolean;
  } | null;
  // A generic producer has no proven local counterpart. Never guess by basename.
  if (provenance?.outputDirectoryOnly === true && provenance.documentOrigin === undefined)
    return null;
  if (item.relativePath !== item.name) throw Error('document_origin_unverified');
  const proof = provenance?.documentOrigin;
  let path = proof?.path;
  if (proof) {
    if (proof.root !== (await rootKey(scope.workspace))) throw Error('document_workspace_changed');
  } else {
    // Older records did not store an origin. Only the exact standalone producer
    // in its original execution root can establish that association.
    const run = await runtime.getRun(item.sourceRunId);
    const cwd = (run?.configuration as { snapshot?: { shell?: { cwd?: string } } })?.snapshot?.shell
      ?.cwd;
    if (
      !run ||
      run.sessionId !== sessionId ||
      cwd !== scope.workspace ||
      !input.command ||
      input.workdir
    )
      throw Error('document_origin_unverified');
    path = deliveryPath(input.command, scope.workspace);
  }
  if (
    !path ||
    isAbsolute(path) ||
    !path.split(sep).every(isSessionOutputName) ||
    basename(path) !== item.name
  )
    throw Error('document_origin_unverified');
  return { path, root: proof?.root ?? (await rootKey(scope.workspace)) };
}

// The desktop independently checks its session root and the actual file. Never
// expose the workspace path or infer provenance from a matching display name.
export async function outputOriginHeader(
  runtime: Provenance,
  scope: Pick<DocumentScope, 'workspace' | 'expectedStoreId'>,
  sessionId: string,
  item: Version,
) {
  const origin = await originalPath(runtime, scope, sessionId, item);
  if (!origin) return;
  const { path, root } = origin;
  const encoded = encodeURIComponent(path.split(sep).join('/'));
  return encoded.length <= 4096 ? root + '.' + encoded : undefined;
}

export async function localDocument(
  runtime: Provenance,
  scope: DocumentScope,
  sessionId: string,
  item: Version,
  signal: AbortSignal,
) {
  const origin = await originalPath(runtime, scope, sessionId, item);
  if (!origin) return { bytes: undefined, hash: undefined };
  const { path, root } = origin;
  const full = join(scope.workspace, path);
  if (
    scope.protectedPaths.some((root) => {
      const diff = relative(root, full);
      return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep);
    })
  )
    throw Error('document_source_unavailable');
  const files = createWorkspaceFiles({
    root: scope.workspace,
    strictReads: true,
    protectReads: true,
  });
  try {
    let bytes: Uint8Array | undefined,
      hash: string | null = null;
    try {
      const snapshot = await files.readBytes(path.split(sep).join('/'), {
        signal,
        maxBytes: 256 * 1024 * 1024,
      });
      if (!snapshot.bytes.byteLength) throw Error('document_source_empty');
      bytes = snapshot.bytes;
      hash = snapshot.baseline.hash;
    } catch (error) {
      signal.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw Error('document_source_unavailable', { cause: error });
    }
    if (root !== (await rootKey(scope.workspace))) throw Error('document_workspace_changed');
    signal.throwIfAborted();
    const prior = scope.bases.get(path);
    if (prior && (prior.hash !== hash || prior.root !== root))
      throw Error('document_version_conflict');
    scope.bases.set(path, { path, hash, root });
    return { bytes, hash };
  } finally {
    await files.close();
  }
}

export async function writeDocumentBases(scope: DocumentScope, temp: string) {
  const bases = [...scope.bases.values()];
  if (bases.length)
    await writeFile(join(temp, 'document-bases.json'), JSON.stringify(bases), {
      flag: 'wx',
      mode: 0o600,
    });
  return bases.map(({ path }) => path);
}
