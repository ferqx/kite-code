import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { authorizedArtifactPath } from '../../artifact-publication';
import type { AuthorizationRequest, ToolContext } from '../../extensions';
import { canonicalJson } from '../../json';
import { grantScopeDigest } from '../../permission-grants';
import type { CapabilityDescription } from '../../permissions';
import { actionRisk } from '../../permissions/action-risk';
import { dispatchScopeLeaves } from '../../permissions/dispatch-scope';
import { filePathHazards, protectedReadPath } from '../../permissions/file-path-hazards';
import type { InputFileImport } from '../../storage/input-file-imports';
import { AgentError, type Json } from '../../storage/types';
import { imagePaths } from '../../tool-image-paths';
import { externalReadTarget } from '../external-file-reads';
import { createWorkspaceFiles } from '../files';
import { imageInputBytes } from './format';
import { createViewImagesTool, type ImageSource } from './tool';

type Request = Pick<AuthorizationRequest, 'sessionId' | 'runId' | 'executionId' | 'signal'>;
const scratchPrefix = '$KITE_SCRATCH_DIR/';

export function createImageFileReads(options: {
  profilePath: string;
  workspaceRoot(request: Request): Promise<string>;
  scratchRoot?(request: Request): Promise<{
    root: string;
    expectedRootIdentity: { dev: string; ino: string };
    revision: string;
  } | null>;
  protectedRoots(): readonly string[];
  readWorkspace(path: string, context: ToolContext, signal: AbortSignal): Promise<ImageSource>;
  resolveInput(request: Request, uri: string): Promise<InputFileImport | null>;
}) {
  const normalize = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
  const profile = normalize(resolve(options.profilePath));
  async function target(request: Request, input: Json, savedAttachmentOnly = false) {
    const path = (input as { path?: string } | null)?.path;
    if (
      typeof path !== 'string' ||
      !path ||
      path.length > 4096 ||
      path.includes('\0') ||
      Buffer.from(path).toString('utf8') !== path
    )
      throw new AgentError('file_path_invalid');
    const absolute = normalize(resolve(path));
    if (isAbsolute(path) && (absolute === profile || absolute.startsWith(`${profile}${sep}`))) {
      if (resolve(path) !== path) throw new AgentError('file_path_invalid');
      const imported = await options.resolveInput(request, pathToFileURL(path).href);
      request.signal.throwIfAborted();
      if (imported?.state !== 'bound' || imported.uri !== pathToFileURL(path).href)
        throw new AgentError('input_file_scope_denied');
      return {
        kind: 'input' as const,
        anchor: authorizedArtifactPath(
          options.profilePath,
          path,
          imported.reference,
          imported.name,
        ),
        path,
        imported,
        revision: `image-input:${createHash('sha256')
          .update(
            canonicalJson({
              path,
              sessionId: request.sessionId,
              importId: imported.id,
              reference: imported.reference,
            } as unknown as Json),
          )
          .digest('hex')}`,
      };
    }
    if (savedAttachmentOnly) throw new AgentError('input_file_scope_denied');
    if (path.startsWith(scratchPrefix)) {
      const relative = path.slice(scratchPrefix.length);
      if (!relative || isAbsolute(relative) || /^[a-z]:/i.test(relative))
        throw new AgentError('file_path_invalid');
      const scope = await options.scratchRoot?.(request);
      request.signal.throwIfAborted();
      if (!scope) throw new AgentError('image_scratch_unavailable');
      const files = createWorkspaceFiles(scope);
      try {
        if (files.relativePath(relative) !== relative) throw new AgentError('file_path_invalid');
        const { parent, file } = await files.inspectIdentity(relative);
        if (!file) throw new AgentError('file_not_found');
        request.signal.throwIfAborted();
        return {
          kind: 'scratch' as const,
          path,
          relative,
          scope,
          file,
          revision: canonicalJson({ scope, parent: { ...parent }, file: { ...file } }),
        };
      } finally {
        await files.close();
      }
    }
    const workspace = await options.workspaceRoot(request);
    const external = await externalReadTarget(
      path,
      workspace,
      options.protectedRoots(),
      request.signal,
    );
    if (!external) return { kind: 'workspace' as const, path };
    const stat = external.exists ? await lstat(external.actual, { bigint: true }) : null;
    if (stat && !stat.isFile()) throw new AgentError('file_not_regular');
    const stamp = stat
      ? {
          device: String(stat.dev),
          inode: String(stat.ino),
          size: String(stat.size),
          mtime: String(stat.mtimeNs),
          ctime: String(stat.ctimeNs),
        }
      : null;
    return { kind: 'external' as const, ...external, stamp };
  }
  type Target = Awaited<ReturnType<typeof target>>;
  async function targets(request: Request, paths: readonly string[], savedAttachmentOnly = false) {
    const selected: Target[] = [];
    for (const path of paths) selected.push(await target(request, { path }, savedAttachmentOnly));
    return selected;
  }
  function revision(selected: readonly Target[]) {
    return `image-read:${createHash('sha256')
      .update(
        canonicalJson(
          selected.map((item): Json => {
            if (item.kind === 'input' || item.kind === 'scratch')
              return { kind: item.kind, path: item.path, revision: item.revision };
            if (item.kind === 'external')
              return { kind: item.kind, path: item.path, actual: item.actual, stamp: item.stamp };
            return { kind: item.kind, path: item.path };
          }),
        ),
      )
      .digest('hex')}`;
  }
  const tool = createViewImagesTool({
    async prepare(paths, context) {
      // Preflight the complete batch once without retaining source bytes; a forbidden sibling denies it all.
      const all = await targets(context, paths);
      if (
        all.some(
          (item) =>
            item.kind === 'input' ||
            item.kind === 'scratch' ||
            (item.kind === 'external' && context.dispatchAuthorization?.snapshot),
        )
      ) {
        if (!context.dispatchAuthorization?.revision)
          throw new AgentError('file_dispatch_scope_unavailable');
        for (const leaf of dispatchScopeLeaves(
          context.dispatchAuthorization.snapshot,
          'file_dispatch_scope_unavailable',
        )) {
          const capability = (leaf.data as { capability?: Record<string, Json> }).capability;
          if (
            leaf.namespace !== 'builtin.permissions' ||
            capability?.kind !== 'tool' ||
            capability.definitionId !== 'files.view_images' ||
            capability.definitionVersion !== '1' ||
            capability.hardAllowed !== true ||
            capability.revision !== revision(all)
          )
            throw new AgentError('file_dispatch_scope_changed');
        }
      }
      return async (path, _context, signal) => {
        const request = { ...context, signal };
        const selected = all[paths.indexOf(path)]!;
        const before = await target(request, { path });
        if (revision([before]) !== revision([selected]))
          throw new AgentError('file_dispatch_scope_changed');
        if (selected.kind === 'workspace') return options.readWorkspace(path, context, signal);
        if (selected.kind === 'scratch') {
          const files = createWorkspaceFiles(selected.scope);
          try {
            const value = await files.readBytes(selected.relative, {
              maxBytes: imageInputBytes,
              signal,
            });
            const current = await target(request, { path });
            if (
              value.baseline.device !== selected.file.device ||
              value.baseline.inode !== selected.file.inode ||
              current.kind !== 'scratch' ||
              current.revision !== selected.revision
            )
              throw new AgentError('file_dispatch_scope_changed');
            signal.throwIfAborted();
            return { path, bytes: value.bytes, hash: value.baseline.hash };
          } finally {
            await files.close();
          }
        }
        if (selected.kind === 'input') {
          const files = createWorkspaceFiles({ root: dirname(selected.anchor), strictReads: true });
          try {
            const value = await files.readBytes(basename(selected.anchor), {
              maxBytes: imageInputBytes,
              signal,
            });
            signal.throwIfAborted();
            if (
              value.baseline.hash !== selected.imported.reference.hash ||
              String(value.baseline.size) !== selected.imported.reference.size
            )
              throw new AgentError('artifact_content_mismatch');
            const current = await target(request, { path });
            if (current.kind !== 'input' || current.revision !== selected.revision)
              throw new AgentError('file_dispatch_scope_changed');
            return { path, bytes: value.bytes, hash: value.baseline.hash };
          } finally {
            await files.close();
          }
        }
        // Anchor the resolved parent and leaf through the existing native no-follow engine.
        // Ordinary external reads retain hard-link/shared-file support, unlike private recovery bytes.
        const files = createWorkspaceFiles({ root: dirname(selected.actual) });
        try {
          const value = await files.readBytes(basename(selected.actual), {
            maxBytes: imageInputBytes,
            signal,
            sharedRead: true,
          });
          const current = await target(request, { path });
          if (
            current.kind !== 'external' ||
            revision([current]) !== revision([selected]) ||
            selected.stamp?.device !== value.baseline.device ||
            selected.stamp.inode !== value.baseline.inode
          )
            throw new AgentError('file_changed');
          signal.throwIfAborted();
          return { path, bytes: value.bytes, hash: value.baseline.hash };
        } finally {
          await files.close();
        }
      };
    },
  });
  return {
    tool,
    async describeRequest(
      request: AuthorizationRequest,
      savedAttachmentOnly = false,
      reviewExternal: boolean | 'manual' = false,
    ): Promise<CapabilityDescription | null> {
      if (
        request.kind !== 'tool' ||
        request.definitionId !== tool.id ||
        request.definitionVersion !== tool.version
      )
        return null;
      const identity = {
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
      };
      try {
        const selected = await targets(request, imagePaths(request.input), savedAttachmentOnly);
        const targetRestriction = selected.some(
          (item) => item.kind === 'external' && protectedReadPath.test(item.actual),
        )
          ? { protectedReadTarget: true as const }
          : {};
        const external = reviewExternal ? selected.filter((item) => item.kind === 'external') : [];
        if (reviewExternal === 'manual' && external.length) {
          const stamp = revision(selected);
          const offer = {
            ruleId: 'builtin.images.read',
            contractId: 'builtin.images.exact-batch',
            scope: { stamp },
            bindings: [identity],
            presentation: {
              label: '本会话内允许读取这组图片',
              details: external.map((item) => item.actual),
            },
          };
          const reusable = selected.every(
            (item) =>
              item.kind === 'workspace' ||
              (item.kind === 'external' &&
                item.stamp &&
                item.actual === item.path &&
                !filePathHazards(item.path).sensitive),
          );
          return {
            ...identity,
            ...targetRestriction,
            effects: ['external'],
            safeRead: false,
            hardAllowed: true,
            revision: stamp,
            ...(reusable
              ? { grantOffers: [{ ...offer, scopeDigest: grantScopeDigest(offer) }] }
              : {}),
          };
        }
        return {
          ...identity,
          ...targetRestriction,
          effects: ['read'],
          ...(external.length
            ? {
                actionRisk: actionRisk(
                  'images',
                  'read',
                  { paths: external.map((item) => item.actual), count: selected.length },
                  ['scope_change'],
                  { identity: revision(selected) },
                ),
              }
            : {}),
          safeRead: !external.length,
          hardAllowed: true,
          revision: revision(selected),
        };
      } catch (error) {
        request.signal.throwIfAborted();
        return {
          ...identity,
          effects: ['read'],
          safeRead: false,
          hardAllowed: false,
          revision: 'builtin.files:image-unavailable',
          denialReason: error instanceof AgentError ? error.code : 'image_read_failed',
        };
      }
    },
  };
}
