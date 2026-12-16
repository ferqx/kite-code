import type { PluralForms } from '../../resources';

// The base translation is used for "other". Each override identifies its count argument.
export default {
  'content.toolRequestCount': { count: 'count', one: '{count} tool request in this message' },
  'content.retryCount': { count: 'count', one: 'Reconnects: {retries} · {count} saved request' },
  'activity.queuedCount': { count: 'count', one: '{count} message queued' },
  'activity.annotationCount': { count: 'count', one: '{count} web annotation' },
  'activity.attachmentCount': { count: 'count', one: '{count} attachment' },
  'activity.backgroundCount': { count: 'count', one: 'Loaded {count} background item.' },
  'activity.lastInteractionCount': { count: 'count', one: 'Last loaded: {count} interaction.' },
  'activity.interactionCount': { count: 'count', one: 'Loaded {count} interaction.' },
  'activity.listedCount': { count: 'count', one: 'Showing {count} item' },
  'activity.changedFileCount': { count: 'count', one: '{count} changed file' },
  'content.libraryFileCount': { count: 'count', one: '{count} file' },
  'content.operationCount': { count: 'count', one: '{count} file operation' },
  'content.traceEntryCount': { count: 'count', one: '{label} {count} entry' },
  'content.traceToolCount': { count: 'count', one: '{label} {count} tool' },
  'content.savedRequestCount': { count: 'count', one: 'Request attempts · {count} saved request' },
  'settings.modelCount': { count: 'count', one: '{count} model' },
  'settings.foundModelCount': { count: 'count', one: 'Found {count} model' },
  'settings.unavailableMcpCount': { count: 'count', one: '{count} MCP service is unavailable.' },
  'settings.unavailableExternalCount': {
    count: 'count',
    one: '{count} external service is unavailable.',
  },
  'activity.modelsEnabled': { count: '1', one: '{0} / {1} model enabled' },
  'settings.item01Files': { count: '1', one: '{0} / {1} file' },
  'content.runs': { count: 'count', one: '{count} run' },
  'activity.daysAgo': { count: '0', one: '{0} day ago' },
  'activity.workspaceChangePanelsFiles': { count: '0', one: '{0} file' },
  'activity.askUserItems': { count: '0', one: 'Ask user · {0} item' },
  'content.unknownTimeItemsEventOrder': {
    count: '0',
    one: 'Time unavailable · {0} item · Event order',
  },
  'settings.add0Models': { count: '0', one: 'Add {0} model' },
  'settings.providerSettingsAdd0Models': { count: '0', one: 'Add {0} model' },
} satisfies PluralForms;
