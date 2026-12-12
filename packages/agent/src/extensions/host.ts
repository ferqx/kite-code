import { ExtensionHost as ExtensionHostCore } from './host/core';

export type ExtensionHost = Pick<
  ExtensionHostCore,
  | 'catalogue'
  | 'validateAction'
  | 'conditionContext'
  | 'contextSources'
  | 'contextSourcesBatch'
  | 'initializationContext'
  | 'query'
  | 'run'
  | 'toolContext'
  | 'hasActiveOperations'
  | 'operationCount'
  | 'hasUnconfirmedCleanup'
  | 'resumeChildOperation'
  | 'drain'
>;
export const ExtensionHost: {
  new (...args: ConstructorParameters<typeof ExtensionHostCore>): ExtensionHost;
  readonly prototype: ExtensionHost;
} = ExtensionHostCore;

export type { ExtensionHostOptions } from './host/contracts';
