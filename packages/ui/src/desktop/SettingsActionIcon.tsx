import {
  Add01Icon,
  ArrowDown01Icon,
  Cancel01Icon,
  CloudDownloadIcon,
  Delete02Icon,
  Edit02Icon,
  InformationCircleIcon,
  Key01Icon,
  Layers01Icon,
  Link01Icon,
  LockedIcon,
  MoreHorizontalIcon,
  RefreshIcon,
  Search01Icon,
  SourceCodeIcon,
  SquareTerminalIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

const icons = {
  refresh: RefreshIcon,
  more: MoreHorizontalIcon,
  expand: ArrowDown01Icon,
  compatible: SourceCodeIcon,
  codex: SquareTerminalIcon,
  edit: Edit02Icon,
  remove: Delete02Icon,
  plus: Add01Icon,
  search: Search01Icon,
  clear: Cancel01Icon,
  connection: Link01Icon,
  locked: LockedIcon,
  shield: Key01Icon,
  models: Layers01Icon,
  confirm: Tick02Icon,
  discover: CloudDownloadIcon,
  info: InformationCircleIcon,
};

export function SettingsActionIcon({
  name,
  className,
}: {
  name: keyof typeof icons;
  className?: string;
}) {
  return <HugeiconsIcon icon={icons[name]} className={className} aria-hidden="true" />;
}
