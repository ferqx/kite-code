// Lightweight presentation entry. No window components or React DOM.

export { type Language, resolveLanguage } from '@kite-ai/i18n/locale';
export { modelRetryLink, supersededInterruptedReplies } from '../model-retry';
export { DesktopLabels } from './desktop-labels';
export { currentLanguage, displayText, useLanguage, useTranslation } from './i18n';
