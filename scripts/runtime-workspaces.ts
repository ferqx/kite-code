/** Production workspaces in dependency order, shared by inventory checks and the test runner. */
export const UNIFIED_WORKSPACES = Object.freeze([
  'packages/trajectory',
  'packages/trace-extension-sdk',
  'packages/ai',
  'packages/office',
  'packages/agent',
  'packages/client',
  'packages/plugins',
  'packages/i18n',
  'packages/ui',
  'apps/service',
  'apps/cli',
  'apps/desktop',
  'apps/web',
] as const);
