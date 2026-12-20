import { shellToolIds } from '@kite-ai/agent/permissions/shell';

/** Minimal embedded-host defaults; registrations do not imply capability selection. */
export const defaultConfiguration = {
  modelId: null,
  models: [],
  tools: [{ id: 'ask_user' }],
  skills: [],
  mcp: [],
};

/** Ordinary packaged clients have a useful tool surface before any tool settings exist.
 * Selection never grants execution permission, and absent host capabilities stay unavailable.
 */
export function ordinaryHostConfigurationDefaults(
  shellAvailable: boolean,
  taskAvailable: boolean,
  browserAllowed = true,
  unifiedBrowser = false,
  gitWorktreeAvailable = true,
  computerAvailable = false,
) {
  return {
    ...defaultConfiguration,
    tools: [
      ...defaultConfiguration.tools,
      ...[
        'files.read',
        'files.view_images',
        // The Run resolver removes this legacy default from fresh bindings.
        // Keep its original order here to reconstruct older sealed configurations.
        'files.reinspect_images',
        'files.write',
        'files.edit',
        ...(shellAvailable
          ? shellToolIds.filter((id) =>
              id === 'computer.execute'
                ? computerAvailable
                : id !== 'git.worktree' || gitWorktreeAvailable,
            )
          : []),
        'web_fetch',
        ...(browserAllowed && unifiedBrowser ? ['browser.execute'] : []),
        ...(shellAvailable || (browserAllowed && unifiedBrowser) ? ['skills.load'] : []),
        ...(taskAvailable
          ? [
              'task.spawn',
              'task.message',
              'task.follow_up',
              'task.events',
              'task.list',
              'task.interrupt',
            ]
          : []),
      ].map((id) => ({ id })),
    ],
  };
}
