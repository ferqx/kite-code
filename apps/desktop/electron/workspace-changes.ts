import { NativeWorkspaceChanges as NativeWorkspaceChangesCore } from './workspace-changes/core';

export type NativeWorkspaceChanges = Pick<
  NativeWorkspaceChangesCore,
  | 'initializeProjects'
  | 'releaseProjects'
  | 'selectedOverview'
  | 'prepareSelectedBranch'
  | 'release'
  | 'releaseSelection'
  | 'invalidateExecutionRoot'
  | 'close'
  | 'list'
  | 'lineStats'
  | 'detail'
>;
export const NativeWorkspaceChanges: {
  new (...args: ConstructorParameters<typeof NativeWorkspaceChangesCore>): NativeWorkspaceChanges;
  readonly prototype: NativeWorkspaceChanges;
} = NativeWorkspaceChangesCore;
