import { join } from 'node:path';
import type { AuthorizationRequest, Json, ToolDefinition } from '../extensions';
import {
  type CapabilityBinding,
  type GrantCandidate,
  grantDigest,
  grantScopeDigest,
  taskCandidate,
} from '../permission-grants';
import type { TrustedToolBehavior } from '../tool-behavior';
import { fileQueueKey } from './file-queue-key';
import type { WorkspaceFiles } from './files';

/** Exact ordinary file locations only. Private adapters keep their own contracts. */
export function createFileToolBehaviors(options: {
  readonly tools: readonly ToolDefinition[];
  readonly fileEditBatchTarget?: TrustedToolBehavior['fileEditBatchTarget'];
  readonly readFiles: (request: AuthorizationRequest) => Promise<{
    workspaceId: string;
    root: string;
    files: WorkspaceFiles;
    externalWorkspaceDigest?: string;
  }>;
}): TrustedToolBehavior[] {
  const definitions = options.tools.filter(
    (tool) =>
      (tool.id === 'files.write' && tool.version === '3') ||
      (tool.id === 'files.edit' && tool.version === '2'),
  );
  if (definitions.length !== 2) return [];
  const bindings: CapabilityBinding[] = definitions.map((tool) => ({
    kind: 'tool',
    definitionId: tool.id,
    definitionVersion: tool.version,
  }));
  return definitions.map((definition) => ({
    definition,
    capability: {
      kind: 'tool',
      definitionId: definition.id,
      definitionVersion: definition.version,
    },
    contractRef: 'builtin.files.exact-location',
    fileQueueKey,
    ...(definition.id === 'files.edit' && options.fileEditBatchTarget
      ? { fileEditBatchTarget: options.fileEditBatchTarget }
      : {}),
    // Both bindings describe the same scope. Batch planning is an execution
    // detail and must not invalidate the edit half of an ordinary grant.
    configurationDigest: grantDigest({
      bindings: bindings as unknown as Json,
      scope: 'workspace-parent-slot-edit-write',
    }),
    async grantOffers(request, mode): Promise<GrantCandidate[]> {
      if (
        !request.input ||
        typeof request.input !== 'object' ||
        Array.isArray(request.input) ||
        typeof request.input.path !== 'string'
      )
        return [];
      let bound: Awaited<ReturnType<typeof options.readFiles>> | undefined;
      try {
        bound = await options.readFiles(request);
        request.signal.throwIfAborted();
        const path = bound.files.relativePath(request.input.path);
        const rootIdentity = await bound.files.inspectRootIdentity?.();
        if (!rootIdentity) return [];
        const actual = await bound.files.inspectIdentity(path);
        request.signal.throwIfAborted();
        const candidate = {
          ruleId: 'builtin.files.location',
          contractId: 'builtin.files.exact-location',
          scope: {
            workspaceId: bound.workspaceId,
            root: bound.root,
            rootIdentity,
            parent: actual.parent,
            path,
            actions: ['edit', 'write'],
            ...(bound.externalWorkspaceDigest
              ? { externalWorkspaceDigest: bound.externalWorkspaceDigest }
              : {}),
          } as unknown as Json,
          bindings,
          presentation: {
            label: bound.externalWorkspaceDigest ? '允许后续编辑' : '本会话内对此文件编辑和写入',
            details: [
              `Session: ${request.sessionId}`,
              `File: ${join(bound.root, path)}`,
              'Actions: edit, write; this exact location only, no recursive directory access.',
              `Tools: ${bindings.map((binding) => `${binding.definitionId}@${binding.definitionVersion}`).join(', ')}`,
              'Current baseline, content conflicts, protected paths and current permissions are checked for every call.',
            ],
          },
        };
        const offers: GrantCandidate[] = [
          { ...candidate, scopeDigest: grantScopeDigest(candidate) },
        ];
        // An export is explicit, task-only and limited to absent direct children.
        if (
          mode === 'accept_edits' &&
          definition.id === 'files.write' &&
          bound.externalWorkspaceDigest &&
          !actual.file &&
          /^[^./\\\p{C}][^/\\\p{C}]*\.(?:txt|csv)$/iu.test(path)
        ) {
          const exportLocation = {
            ruleId: 'builtin.files.export',
            contractId: 'builtin.files.export-new',
            scope: {
              workspaceId: bound.workspaceId,
              root: bound.root,
              rootIdentity,
              parent: actual.parent,
              externalWorkspaceDigest: bound.externalWorkspaceDigest,
            } as unknown as Json,
            bindings: bindings.filter((b) => b.definitionId === definition.id),
            presentation: {
              label: '本任务内允许在此目录新建文本文件',
              details: [bound.root, '仅在此目录新建 .txt 和 .csv 文件，不包括子目录、读取或覆盖。'],
            },
          };
          const task = taskCandidate(request, {
            ...exportLocation,
            scopeDigest: grantScopeDigest(exportLocation),
          });
          if (task) offers.push(task);
        }
        return offers;
      } catch {
        request.signal.throwIfAborted();
        return [];
      } finally {
        await bound?.files.close();
      }
    },
  }));
}
