export interface HumanWorkIdentity {
  rootWorkCommandId: string;
  rootWorkSeq: string;
}
export interface HumanWorkScope {
  expectedStoreId: string;
  sessionId: string;
  subjectId: string;
}
export interface HumanWorkState {
  controlRevision: string;
  selectedWork: HumanWorkIdentity | null;
}
export interface HumanWorkEligibility extends HumanWorkState {
  state: 'eligible' | 'revoked';
  reason: string | null;
}
export interface ReadHumanWorkEligibility extends HumanWorkScope, HumanWorkIdentity {
  contextSelectionId?: string;
}
