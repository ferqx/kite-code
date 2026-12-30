export type Hazard =
  | 'data_loss'
  | 'remote_change'
  | 'sensitive_data'
  | 'security_change'
  | 'scope_change';
export type ShellAction = {
  reason: Hazard;
  program: string;
  targets: string[];
  unbound?: boolean;
  checkout?: boolean;
  /** The real Job must receive a fresh human decision, including in Full. */
  humanOnly?: true;
};
export type ShellRisk = {
  cwd: string;
  shell?: string;
  actions?: ShellAction[];
  reasons: Hazard[];
  evidence: string;
  fingerprint: string;
  incomplete: boolean;
  /** Host-derived egress for a process whose saved input contains no network request. */
  inferredScope?: { filesystem: 'workspace_write'; network: 'localhost' | 'public' | 'internet' };
  /** Present only when the installed Windows shell runs as the non-elevated user. */
  nativeScope?: { filesystem: 'full_access'; network: 'internet' };
};
