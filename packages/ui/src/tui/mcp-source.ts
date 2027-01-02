export interface TuiMcpSourceIdentity {
  kind: 'user' | 'workspace';
  pathDigest: string;
  rootIdentity: string;
}
export interface TuiMcpSourceRead {
  identity: TuiMcpSourceIdentity;
  etag: string | null;
  error: string | null;
}
export interface TuiMcpSourceReadSet {
  scopeDigest: string;
  user: TuiMcpSourceRead;
  workspace: TuiMcpSourceRead | null;
  approvalEtag: string | null;
  bindingEtag: string | null;
  variablesDigest: string;
}
export interface TuiMcpSourceItem {
  id: string;
  name: string;
  source: TuiMcpSourceIdentity;
  rawEntryDigest: string;
  transportDigest: string | null;
  transport: 'http' | 'stdio' | null;
  enabled: boolean;
  admitted: boolean;
  reason: string | null;
  configDigest: string | null;
}
export interface TuiMcpSourceSnapshot {
  storeId: string;
  sessionId: string;
  workspaceId: string;
  workspaceIdentity: string;
  readSet: TuiMcpSourceReadSet | null;
  registryRevision: string | null;
  items: readonly TuiMcpSourceItem[];
  errors:
    | {
        user: string | null;
        workspace: string | null;
        approval: string | null;
        binding: string | null;
      }
    | readonly string[];
}
export interface TuiMcpSourcePort {
  read(sessionId: string, signal: AbortSignal): Promise<TuiMcpSourceSnapshot>;
}
