export type Hazard = 'data_loss' | 'remote_change' | 'sensitive_data' | 'security_change';
export type ShellAction = { reason: Hazard; program: string; targets: string[]; unbound?: boolean };
export type ShellRisk = {
  cwd: string;
  reasons: Hazard[];
  evidence: string;
  fingerprint: string;
  incomplete: boolean;
};
