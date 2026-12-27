import {
  Add01Icon,
  AiBrain01Icon,
  AiChipIcon,
  ArrowDown01Icon,
  Cancel01Icon,
  CloudDownloadIcon,
  ComputerIcon,
  Delete02Icon,
  Edit02Icon,
  FilterHorizontalIcon,
  Folder01Icon,
  InformationCircleIcon,
  Key01Icon,
  Link01Icon,
  ListFilterIcon,
  LockedIcon,
  MoreHorizontalIcon,
  RefreshIcon,
  Search01Icon,
  Settings02Icon,
  SourceCodeIcon,
  SquareTerminalIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

const icons = {
  refresh: RefreshIcon,
  more: MoreHorizontalIcon,
  expand: ArrowDown01Icon,
  folder: Folder01Icon,
  computer: ComputerIcon,
  compatible: SourceCodeIcon,
  codex: SquareTerminalIcon,
  edit: Edit02Icon,
  remove: Delete02Icon,
  plus: Add01Icon,
  reasoning: AiBrain01Icon,
  filter: FilterHorizontalIcon,
  listFilter: ListFilterIcon,
  settings: Settings02Icon,
  search: Search01Icon,
  clear: Cancel01Icon,
  connection: Link01Icon,
  locked: LockedIcon,
  shield: Key01Icon,
  models: AiChipIcon,
  confirm: Tick02Icon,
  discover: CloudDownloadIcon,
  info: InformationCircleIcon,
} as const;

export function SettingsActionIcon({
  name,
  className,
}: {
  name: keyof typeof icons;
  className?: string;
}) {
  return (
    <HugeiconsIcon icon={icons[name]} strokeWidth={1.75} className={className} aria-hidden="true" />
  );
}
