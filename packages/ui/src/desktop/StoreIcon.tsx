import {
  Add01Icon,
  AiBookIcon,
  AiChat01Icon,
  AiCloud01Icon,
  AiProgrammingIcon,
  AiSearch01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  BarChartIcon,
  Calendar03Icon,
  Cancel01Icon,
  CheckListIcon,
  Copy01Icon,
  DashboardSquare01Icon,
  File01Icon,
  GitPullRequestIcon,
  HeadsetIcon,
  Location01Icon,
  LockedIcon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
  Package01Icon,
  PaintBoardIcon,
  Search01Icon,
  Tick02Icon,
  WorkflowIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { skillIcon } from './skill-icon';

const icons = {
  Checklist: CheckListIcon,
  FileText: File01Icon,
  Comments: AiChat01Icon,
  NewChat: MessageSquarePlusIcon,
  Workflow: WorkflowIcon,
  Chart: BarChartIcon,
  Calendar: Calendar03Icon,
  PullRequest: GitPullRequestIcon,
  More: MoreHorizontalIcon,
  BookOpen: AiBookIcon,
  Skill: skillIcon,
  ChevronRight: ArrowRight01Icon,
  Plus: Add01Icon,
  Search: Search01Icon,
  Box: Package01Icon,
  Copy: Copy01Icon,
  Check: Tick02Icon,
  ChevronDown: ArrowDown01Icon,
  Lock: LockedIcon,
  X: Cancel01Icon,
  Grid: DashboardSquare01Icon,
  Code: AiProgrammingIcon,
  Cloud: AiCloud01Icon,
  Palette: PaintBoardIcon,
  Headset: HeadsetIcon,
  MapPin: Location01Icon,
  Research: AiSearch01Icon,
} as const;

export function StoreIcon({ name, size }: { name: keyof typeof icons; size: number }) {
  return (
    <HugeiconsIcon
      icon={icons[name]}
      strokeWidth={name === 'Skill' ? undefined : 1.75}
      size={size}
      aria-hidden="true"
    />
  );
}
