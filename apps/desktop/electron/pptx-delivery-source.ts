import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OutputFileTarget } from '@kite-ai/client';
import { officeKindFromMediaType } from '@kite-ai/trajectory';
import { previewSnapshotType } from './file-preview-source';
import { LocalFilePreview } from './local-file-preview';
import type { NativeCaller } from './native-caller';

// Never substitute current workspace bytes for a historical delivery. The name
// can veto a stale version, but only the verified producer can establish a path.
async function latestDelivery(
  caller: NativeCaller,
  target: OutputFileTarget,
  name: string,
  signal: AbortSignal,
  origin?: string,
) {
  if (target.locator.kind !== 'delivery') return false;
  const scope = { storeId: target.storeId, sessionId: target.sessionId };
  const lookup = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let beforeKey: string | undefined;
  do {
    const page = await caller.client.queryOutputFiles(
      { scope, beforeKey, limit: 50 },
      { signal: lookup },
    );
    for (const row of page.items) {
      if (row.locator.kind !== 'delivery' || row.name !== name) continue;
      if (row.fileId === target.fileId) return row.locator.key === target.locator.key;
      if (!origin) return false;
      // Two verified originals in different directories can have the same name.
      let other: string | undefined;
      await caller.client.resolveOutputFile(row, {
        signal: lookup,
        outputOrigin: (value) => {
          other = value;
        },
      });
      if (!other || other === origin) return false;
    }
    beforeKey = page.nextCursor;
  } while (beforeKey && !beforeKey.startsWith('legacy/'));
  return false;
}

async function deliverySource(
  caller: NativeCaller,
  generation: number,
  target: OutputFileTarget,
  hash: string,
  signal: AbortSignal,
  check: () => void,
  editing: boolean,
  kind: 'powerpoint' | 'word' | 'excel' = 'powerpoint',
) {
  if (!caller.localFileReferences || target.locator.kind !== 'delivery') return;
  const { sessionId, storeId } = target;
  const workspaceId = caller.messageReadSnapshot()?.view.session.workspaceId;
  if (!workspaceId) return;
  const current = () => {
    signal.throwIfAborted();
    check();
    const scope = caller.messagePreviewScope(generation);
    if (
      scope.sessionId !== sessionId ||
      scope.storeId !== storeId ||
      caller.messageReadSnapshot()?.view.session.workspaceId !== workspaceId
    )
      throw Error('local_preview_replaced');
  };
  const resolve = async () => {
    current();
    const lookup = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    let proof: string | undefined;
    const receive = (value: string) => {
      proof = value;
    };
    const { summary, reference } = await caller.client.resolveOutputFile(target, {
      signal: lookup,
      ...(editing && kind === 'powerpoint' ? { slideOrigin: receive } : { outputOrigin: receive }),
    });
    if (
      !proof ||
      !/^[a-f0-9]{64}\./.test(proof) ||
      reference.hash !== hash ||
      (editing &&
        (!summary.name
          .toLowerCase()
          .endsWith('.' + { powerpoint: 'pptx', word: 'docx', excel: 'xlsx' }[kind]) ||
          BigInt(summary.size) > 33554432n))
    )
      throw Error('local_preview_changed');
    const parts = decodeURIComponent(proof.slice(65)).split('/');
    if (
      parts.at(-1) !== summary.name ||
      parts.some((p) => !p || p === '.' || p === '..' || /[\\:\p{Cc}]/u.test(p))
    )
      throw Error('local_preview_changed');
    const binding = await caller.client.getSessionExecutionRoot(sessionId, {
      storeId,
      workspaceId,
      signal: lookup,
    });
    current();
    const root = fileURLToPath(binding.rootUri);
    const path = join(root, ...parts);
    const within = (base: string) => {
      const diff = relative(base, path);
      return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep);
    };
    if (!within(root) || caller.referenceProtectedRoots.some(within))
      throw Error('local_preview_changed');
    return { root, path, parts, proof, key: proof.slice(0, 64), revision: binding.revision };
  };
  const source = await resolve();
  const validate = () => {
    current();
    const info = lstatSync(source.root, { bigint: true });
    const key = createHash('sha256')
      .update(JSON.stringify([source.root, String(info.dev), String(info.ino)]))
      .digest('hex');
    if (key !== source.key || realpathSync.native(source.root) !== source.root)
      throw Error('local_preview_changed');
    let path = source.root;
    for (const part of source.parts) {
      path = join(path, part);
      const stat = lstatSync(path, { bigint: true });
      if (
        stat.isSymbolicLink() ||
        (path === source.path
          ? !stat.isFile() || stat.nlink !== 1n || (editing && stat.size > 33554432n)
          : !stat.isDirectory())
      )
        throw Error('local_preview_changed');
    }
    if (realpathSync.native(path) !== path) throw Error('local_preview_changed');
  };
  return { source, resolve, validate, current };
}

export async function workspaceDelivery(
  caller: NativeCaller,
  generation: number,
  target: OutputFileTarget,
  hash: string,
  name: string,
  check: () => void,
) {
  const signal = AbortSignal.timeout(5000);
  const binding = await deliverySource(caller, generation, target, hash, signal, check, false);
  if (!binding || basename(binding.source.path) !== name) return;
  const { source, validate } = binding;
  if (!(await latestDelivery(caller, target, name, signal, source.proof))) return;
  validate();
  return { path: source.path, validate };
}

export async function deliverySlideSource(
  caller: NativeCaller,
  generation: number,
  target: OutputFileTarget,
  hash: string,
  signal: AbortSignal,
  check: () => void,
  destination: string,
  kind: 'powerpoint' | 'word' | 'excel' = 'powerpoint',
) {
  const binding = await deliverySource(caller, generation, target, hash, signal, check, true, kind);
  if (!binding) return;
  const { source, resolve, validate, current } = binding;
  let admitted = false;
  const handle = await LocalFilePreview.create(async (use) => {
    if (admitted) {
      if (
        kind !== 'powerpoint' &&
        !(await latestDelivery(caller, target, basename(source.path), signal, source.proof))
      )
        throw Error('local_preview_changed');
      const fresh = await resolve();
      if (
        fresh.revision !== source.revision ||
        fresh.path !== source.path ||
        fresh.key !== source.key
      )
        throw Error('local_preview_changed');
    }
    validate();
    await use(source.path);
  }, current);
  const snapshot = await handle.materialize(destination, signal);
  if (kind !== 'powerpoint' || snapshot.sourceHash !== hash) {
    if (
      !(await latestDelivery(
        caller,
        target,
        basename(source.path),
        signal,
        kind === 'powerpoint' ? undefined : source.proof,
      ))
    )
      return;
    const type = await previewSnapshotType(destination, Number(snapshot.size), signal);
    if (officeKindFromMediaType(type ?? '') !== kind) return;
    const fresh = await resolve();
    if (
      fresh.revision !== source.revision ||
      fresh.path !== source.path ||
      fresh.key !== source.key
    )
      throw Error('local_preview_changed');
  }
  validate();
  admitted = true;
  return { ...handle.startSlideSession(signal, snapshot.sourceHash, validate, kind), snapshot };
}
