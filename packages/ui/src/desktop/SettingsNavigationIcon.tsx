import {
  AiBrain01Icon,
  AiBrowserIcon,
  AiCloud01Icon,
  AiComputerIcon,
  AiElementsIcon,
  AiProgrammingIcon,
  AiSearch01Icon,
  AiSecurity01Icon,
  Archive01Icon,
  ArrowLeft02Icon,
  ContrastIcon,
  Database01Icon,
  GitBranchIcon,
  PlugSocketIcon,
  Settings02Icon,
  SlidersHorizontalIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { skillIcon } from './skill-icon';

const icons = {
  general: Settings02Icon,
  preferences: SlidersHorizontalIcon,
  appearance: ContrastIcon,
  storage: Database01Icon,
  worktrees: GitBranchIcon,
  archive: Archive01Icon,
  roles: AiBrain01Icon,
  tools: AiElementsIcon,
  environment: AiProgrammingIcon,
  providers: AiCloud01Icon,
  network: AiSecurity01Icon,
  computer: AiComputerIcon,
  browser: AiBrowserIcon,
  back: ArrowLeft02Icon,
  webSearch: AiSearch01Icon,
  mcp: PlugSocketIcon,
  skills: skillIcon,
} as const;

export function SettingsNavigationIcon({ name }: { name: keyof typeof icons }) {
  return (
    <HugeiconsIcon
      icon={icons[name]}
      strokeWidth={name === 'skills' ? undefined : 1.75}
      data-icon="inline-start"
      aria-hidden="true"
    />
  );
}
