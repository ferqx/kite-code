import type { PluralForms } from '../../resources';

// The base translation is used for "other". Each override identifies its count argument.
export default {
  'content.runs': { count: 'count', one: '{count} run' },
  'activity.daysAgo': { count: '0', one: '{0} day ago' },
  'activity.workspaceChangePanelsFiles': { count: '0', one: '{0} file' },
  'activity.askUserItems': { count: '0', one: 'Ask user · {0} item' },
  'content.unknownTimeItemsEventOrder': {
    count: '0',
    one: 'Unknown time · {0} item · Event order',
  },
  'settings.add0Models': { count: '0', one: 'Add {0} model' },
  'settings.providerSettingsAdd0Models': { count: '0', one: 'Add {0} model' },
} satisfies PluralForms;
