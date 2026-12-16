import type { ReactNode } from 'react';
import { SharedLabels } from '../shared-labels';
import { useTranslation } from './i18n';
export function DesktopLabels({ children }: { children: ReactNode }) {
  const text = useTranslation('activity');
  return <SharedLabels.Provider value={text}>{children}</SharedLabels.Provider>;
}
