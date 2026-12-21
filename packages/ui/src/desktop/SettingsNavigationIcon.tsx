import {
  ArrowLeft02Icon,
  BookOpen01Icon,
  BrowserIcon,
  CommandLineIcon,
  Cursor01Icon,
  DashboardSquare01Icon,
  Globe02Icon,
  Link01Icon,
  PlugSocketIcon,
  Search01Icon,
  Settings02Icon,
  UserCogIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

const icons = {
  tools: DashboardSquare01Icon,
  environment: CommandLineIcon,
  computer: Cursor01Icon,
  browser: BrowserIcon,
  back: ArrowLeft02Icon,
  general: Settings02Icon,
  network: Globe02Icon,
  providers: Link01Icon,
  roles: UserCogIcon,
  webSearch: Search01Icon,
  mcp: PlugSocketIcon,
  skills: BookOpen01Icon,
};

export function SettingsNavigationIcon({ name }: { name: keyof typeof icons }) {
  return <HugeiconsIcon icon={icons[name]} data-icon="inline-start" aria-hidden="true" />;
}
