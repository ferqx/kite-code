export type DesktopApplicationId = `app:${string}`;

export function isDesktopApplicationId(value: unknown): value is DesktopApplicationId {
  return typeof value === 'string' && /^app:[a-f0-9]{32}$/u.test(value);
}

export type DesktopEditor =
  | 'auto'
  | 'vscode'
  | 'zed'
  | 'textedit'
  | 'system-default'
  | 'file-manager'
  | 'terminal'
  | 'wsl'
  | DesktopApplicationId;

export function isDesktopEditor(value: unknown): value is DesktopEditor {
  return (
    value === 'auto' ||
    value === 'vscode' ||
    value === 'zed' ||
    value === 'textedit' ||
    value === 'system-default' ||
    value === 'file-manager' ||
    value === 'terminal' ||
    value === 'wsl' ||
    isDesktopApplicationId(value)
  );
}

export type DesktopFileApplication = {
  id: Exclude<DesktopEditor, 'auto'>;
  label: string;
  icon?: string;
};

export type DesktopFileApplications = {
  kind: 'settings.general.fileApplications';
  applications: DesktopFileApplication[];
  preferred: DesktopFileApplication['id'];
  incomplete: boolean;
};
export type NativeFileChangeScope = {
  generation: number;
  viewSelection: number;
  historyEpoch: number;
  storeId: string;
  sessionId: string;
  workspaceId: string;
};
export type NativeFileChange = {
  changeId: string;
  messageId: string;
  path?: string;
  preview: 'available' | 'unavailable';
  openable: boolean;
  operation?: 'read' | 'write' | 'edit';
  snapshot?: boolean;
  diff?: boolean;
  turnOwner?: string;
  turnSeq?: string;
  diffCounts?: { added: number; removed: number };
};
export type NativeFileChangePage = {
  kind: 'fileChanges.page';
  readId: string;
  scope: NativeFileChangeScope;
  entries: NativeFileChange[];
};
export type NativeFileChangeDetail = {
  kind: 'fileChanges.detail';
  turn?:
    | { status: 'incomplete' | 'unchanged' | 'large' }
    | {
        status: 'changed';
        created: boolean;
        added: number;
        removed: number;
        text: string;
        truncated: boolean;
      };
  format?: 'line_diff' | 'file_content';
  unavailableReason?: 'snapshot_too_large';
  changeId: string;
  text?: string;
  truncated?: boolean;
  snapshot?: boolean;
  offset?: number;
  nextOffset?: number | null;
};
export type NativeFileTargetPage = Omit<NativeFileChangePage, 'kind'> & {
  kind: 'fileTargets.page';
};
export type NativeFileChangeRequest =
  | {
      method: 'fileChanges.list';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      readId: string;
      messageIds: string[];
    }
  | {
      method: 'fileTargets.list';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      readId: string;
      messageIds: string[];
    }
  | {
      method: 'fileChanges.detail';
      generation: number;
      changeId: string;
      readId: string;
      offset?: number;
      view?: 'diff' | 'snapshot' | 'turn';
    }
  | { method: 'fileChanges.close'; generation: number; readId: string }
  | { method: 'fileChanges.open'; generation: number; changeId: string; editor: DesktopEditor }
  | {
      method: 'messageFile.open';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      messageId: string;
      path: string;
      expectedSourceIdentity?: string;
      line?: number;
      editor: DesktopEditor;
    };
