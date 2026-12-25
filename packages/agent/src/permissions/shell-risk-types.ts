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
};
export type ShellRisk = {
  cwd: string;
  shell?: string;
  actions?: ShellAction[];
  reasons: Hazard[];
  evidence: string;
  fingerprint: string;
  incomplete: boolean;
  /** Present only when the installed Windows shell runs as the non-elevated user. */
  nativeScope?: { filesystem: 'full_access'; network: 'internet' };
};
