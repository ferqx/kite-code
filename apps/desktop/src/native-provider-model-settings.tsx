import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  NativeModelSettingsSubmission,
  NativeProviderSubmission,
  NativeSettingsCommit,
  NativeSettingsEditorControl,
  NativeSettingsRequestPort,
  NativeSettingsSelection,
} from './native-bridge';
import { useNativeModelSettings } from './native-model-settings';
import {
  NativeProviderSettings,
  type NativeProviderSettingsActivity,
} from './native-provider-settings';

export function NativeProviderModelSettings({
  bridge,
  retentionKey,
  generation,
  selection,
  storeId = selection?.storeId,
  providerSubmissions,
  modelSubmissions,
  onSaved,
  onModelWritingChange,
  panelHost,
  toastHost,
  editorControl,
  onRequestEditorClose,
}: {
  bridge: NativeSettingsRequestPort;
  retentionKey?: object;
  generation: number;
  selection?: NativeSettingsSelection;
  storeId?: string;
  providerSubmissions: readonly NativeProviderSubmission[];
  modelSubmissions: readonly NativeModelSettingsSubmission[];
  onSaved?: (commit: NativeSettingsCommit) => void | Promise<void>;
  onModelWritingChange?: (writing: boolean) => void;
  panelHost: HTMLElement | null;
  toastHost?: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose?: () => void;
}) {
  const providerReader = useRef<(() => Promise<boolean>) | null>(null);
  const [activity, setActivity] = useState<NativeProviderSettingsActivity>({
    busy: false,
    writing: false,
    pending: false,
  });
  const providerPending = providerSubmissions.some(
    (submission) =>
      (!storeId || submission.storeId === storeId) &&
      ['submitting', 'unknown'].includes(submission.phase),
  );
  const modelPending = modelSubmissions.some(
    (submission) =>
      (!storeId || submission.storeId === storeId) &&
      ['submitting', 'unknown'].includes(submission.phase),
  );
  const pending =
    activity.storeId && activity.storeId === storeId ? activity.pending : providerPending;
  const blocked = useRef(pending || modelPending);
  const scope = `${generation}/${storeId}/${selection?.session.id}/${selection?.viewSelection}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const acquireWrite = useMemo(() => {
    let held = false;
    return () => {
      if (held || blocked.current || currentScope.current !== scope) return undefined;
      held = true;
      return () => {
        held = false;
      };
    };
  }, [scope]);
  const onActivityChange = useCallback((next: NativeProviderSettingsActivity) => {
    setActivity((previous) =>
      previous.busy === next.busy &&
      previous.writing === next.writing &&
      previous.pending === next.pending &&
      previous.storeId === next.storeId
        ? previous
        : next,
    );
  }, []);
  const models = useNativeModelSettings({
    bridge,
    generation,
    selection,
    submissions: modelSubmissions,
    blocked: pending || activity.writing,
    hardBlocked: pending,
    acquireWrite,
    onRecovered: () => {
      if (currentScope.current === scope) void providerReader.current?.();
    },
    onSaved: async (commit) => {
      onSaved?.(commit);
      if (currentScope.current !== scope) return;
      const reader = providerReader.current;
      if (!reader) return;
      await reader();
    },
  });
  blocked.current = pending || models.pending || (!models.facts && modelPending);
  useLayoutEffect(() => {
    onModelWritingChange?.(models.writing);
  }, [models.writing, onModelWritingChange]);
  return (
    <NativeProviderSettings
      bridge={bridge}
      retentionKey={retentionKey}
      generation={generation}
      selection={selection}
      submissions={providerSubmissions}
      refreshControl={providerReader}
      panelHost={panelHost}
      toastHost={toastHost}
      editorControl={editorControl}
      onRequestEditorClose={onRequestEditorClose}
      models={models}
      onActivityChange={onActivityChange}
      acquireWrite={acquireWrite}
      onRecovered={() => void models.refresh()}
      onSaved={async (commit) => {
        onSaved?.(commit);
        await models.refresh();
      }}
    />
  );
}
