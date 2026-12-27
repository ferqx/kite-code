import { FileDiff, Spinner } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useEffect, useState } from 'react';
import type { NativeBridge } from './native-bridge';
import { NativeDisplayCache } from './native-display-cache';
import type {
  NativeWorkspaceChange,
  NativeWorkspaceChangeDetail,
  NativeWorkspaceChangeRoot,
  NativeWorkspaceChangeTarget,
  NativeWorkspaceComparison,
} from './workspace-changes-bridge';

export const worktreeReadErrors: Record<
  Exclude<NativeWorkspaceChangeRoot['state'], 'ready'>,
  string
> = {
  get missing() {
    return displayText('activity', 'worktreeFolderMissing');
  },
  get changed() {
    return displayText('activity', 'worktreeFolderOrGitRegistrationReplaced');
  },
  get unavailable() {
    return displayText('activity', 'worktreeUnreadable');
  },
};
export function nativeWorktreeChangeError(root: NativeWorkspaceChangeRoot | undefined) {
  return root && root.state !== 'ready' ? worktreeReadErrors[root.state] : undefined;
}
export type WorkspaceDetailCache = RefObject<
  NativeDisplayCache<{ observationId: string; body: NativeWorkspaceChangeDetail }> | undefined
>;
export function workspaceReadError(cause: unknown, fallback: string): string {
  const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
  const known: Record<string, string> = {
    workspace_changes_filters_unsupported: displayText('activity', 'gitFiltersSuchAsLfsMayRun'),
    workspace_changes_attributes_unsupported: displayText(
      'activity',
      'repositoryOrGlobalAttributesPreventSafePreview',
    ),
    workspace_changes_split_index_unsupported: displayText(
      'activity',
      'splitIndexUnsupportedUseLocalGit',
    ),
    workspace_changes_index_too_large: displayText('activity', 'gitIndexTooLargeToLoadUse'),
    workspace_changes_protected_root: displayText(
      'activity',
      'protectedFoldersPreventSafeRepositoryWideReading',
    ),
    workspace_changes_excludes_unsupported: displayText(
      'activity',
      'gitIgnoreFileTooLargeOrUnsafe',
    ),
    workspace_changes_config_unsupported: displayText(
      'activity',
      'gitSettingsPreventSafePreviewUseLocal',
    ),
  };
  if (code?.startsWith('workspace_changes_related_')) {
    const state = code.slice('workspace_changes_related_'.length);
    if (state === 'missing' || state === 'changed' || state === 'unavailable')
      return worktreeReadErrors[state];
  }
  return known[code ?? ''] ?? fallback;
}

// A Git reader owns one in-flight detail per checkout. Drain after effect cleanup
// so closing the tab or replacing the observation also cancels queued files.
export function createWorkspaceDetailQueue() {
  type Read = () => Promise<void>;
  const waiting = new Set<Read>();
  let reading: Read | undefined;
  function next() {
    if (reading) return;
    const read = waiting.values().next().value;
    if (!read) return;
    waiting.delete(read);
    reading = read;
    void read().finally(() => {
      if (reading === read) {
        reading = undefined;
        next();
      }
    });
  }
  return (read: Read) => {
    waiting.add(read);
    queueMicrotask(next);
    return () => {
      if (waiting.delete(read)) return false;
      if (reading === read) {
        reading = undefined;
        queueMicrotask(next);
      }
      return true;
    };
  };
}

export function WorkspaceChangeDetail({
  bridge,
  generation,
  entry,
  layout,
  observationId,
  observationBinding,
  side,
  retainedReadId,
  detailCache,
  comparison,
  refreshing,
  listFailed,
  contextFolds,
  enqueue,
}: {
  bridge: NativeBridge;
  generation: number;
  entry: NativeWorkspaceChange;
  layout: 'split' | 'unified';
  observationId: string;
  observationBinding?: true;
  side?: NativeWorkspaceChangeTarget;
  retainedReadId?: string;
  detailCache?: WorkspaceDetailCache;
  comparison?: NativeWorkspaceComparison;
  refreshing: boolean;
  listFailed: boolean;
  contextFolds: Map<string, ReadonlySet<number>>;
  enqueue: ReturnType<typeof createWorkspaceDetailQueue>;
}) {
  const uiText = useTranslation('activity');

  const [body, setBody] = useState<NativeWorkspaceChangeDetail | undefined>(() => {
    const known = detailCache?.current?.get(entry.path);
    return known?.body.changeId === entry.changeId && known.observationId === observationId
      ? known.body
      : undefined;
  });
  const [error, setError] = useState('');
  useEffect(() => {
    // A replaced list lease cancels an in-flight read, but the last verified body
    // remains readable until the successor is available. It is never another path.
    if (refreshing || listFailed) return;
    const known = detailCache?.current?.get(entry.path);
    if (
      detailCache &&
      known?.body.changeId === entry.changeId &&
      (known.observationId === observationId || known.observationId === retainedReadId)
    ) {
      detailCache.current?.set(entry.path, { observationId, body: known.body });
      setBody(known.body);
      setError('');
      return;
    }
    const readId = `${observationId}-${crypto.randomUUID()}`;
    let active = true;
    const cancel = enqueue(() =>
      bridge
        .request({
          method: 'workspaceChanges.detail',
          generation,
          changeId: entry.changeId,
          ...(side && { side }),
          readId,
          ...(observationBinding && { listReadId: observationId }),
        })
        .then((value) => {
          if (!active) return;
          if (
            !value ||
            !('readId' in value) ||
            !('kind' in value) ||
            value.kind !== 'workspaceChanges.detail' ||
            value.readId !== readId ||
            value.changeId !== entry.changeId
          )
            throw Error('workspace_change_identity_mismatch');
          if (detailCache) {
            detailCache.current ??= new NativeDisplayCache();
            detailCache.current.set(entry.path, { observationId, body: value });
          }
          setError('');
          setBody((previous) =>
            previous?.text === value.text &&
            previous?.reason === value.reason &&
            previous?.truncated === value.truncated
              ? previous
              : value,
          );
        })
        .catch((cause) => {
          if (active)
            setError(
              workspaceReadError(cause, displayText('activity', 'couldNotReadDiffReopenChangesTo')),
            );
        }),
    );
    return () => {
      active = false;
      if (!cancel()) return;
      void bridge
        .request({ method: 'workspaceChanges.close', generation, readId, ...(side && { side }) })
        .catch(() => {});
    };
  }, [
    bridge,
    generation,
    entry.changeId,
    entry.path,
    enqueue,
    observationId,
    observationBinding,
    side,
    retainedReadId,
    detailCache,
    refreshing,
    listFailed,
  ]);
  if (!body) {
    const unavailable = listFailed ? uiText('couldNotReadDiffReopenChangesTo') : error;
    return unavailable ? (
      <p className="workspace-change-notice" role="alert">
        {unavailable}
      </p>
    ) : (
      <div
        className="workspace-change-empty"
        role="status"
        aria-label={uiText('loadingCurrentDiff')}
        aria-busy="true"
      >
        <Spinner aria-hidden="true" size={16} />
      </div>
    );
  }
  const reasons = {
    binary: uiText('noTextDiffForBinaryFiles'),
    too_large: uiText('fileTooLargeForFullDiffUse'),
    unsupported: uiText('textPreviewUnavailableForThisFileType'),
    unavailable: uiText('diffUnavailableReopenChanges'),
  };
  return (
    <>
      {error && (
        <p className="workspace-change-notice" role="alert">
          {error} {uiText('showingPreviousContent')}
        </p>
      )}
      <div className="workspace-change-live-body">
        {body.reason && (
          <p className="workspace-change-notice" role="status">
            {reasons[body.reason]}
          </p>
        )}
        {body.truncated && (
          <p className="workspace-change-notice" role="status">
            {uiText('truncatedPreviewSomeChangesHidden')}
          </p>
        )}
        {body.text ? (
          <FileDiff
            path={entry.path}
            scope="workspace"
            layout={layout}
            header={false}
            initialFolds={contextFolds.get(entry.changeId)}
            onFoldsChange={(expanded) => {
              if (expanded.size) contextFolds.set(entry.changeId, expanded);
              else contextFolds.delete(entry.changeId);
            }}
            sides={
              comparison?.kind === 'branch'
                ? {
                    before: uiText('baseVersion'),
                    beforeTitle: uiText('mergeBase'),
                    after: uiText('currentWorkspace'),
                  }
                : comparison?.kind === 'commit'
                  ? { before: uiText('beforeCommit'), after: uiText('selectedCommit') }
                  : { before: 'HEAD', after: uiText('currentWorkspace') }
            }
            message={{
              id: entry.path,
              role: 'tool',
              text: '',
              settled: true,
              toolResult: { ok: true, stdout: body.text },
            }}
          />
        ) : (
          !body.reason && (
            <p className="workspace-change-notice">
              {uiText('currentFileMatchesHeadStagedChangesMay')}
            </p>
          )
        )}
      </div>
    </>
  );
}
