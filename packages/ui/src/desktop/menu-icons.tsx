import {
  Add01Icon,
  Archive01Icon,
  ArchiveRestoreIcon,
  Cancel01Icon,
  ClipboardPasteIcon,
  Copy01Icon,
  Delete02Icon,
  Folder01Icon,
  GitForkIcon,
  Layers01Icon,
  PencilEdit02Icon,
  Redo03Icon,
  ScissorsIcon,
  TextSelectIcon,
  Tick02Icon,
  Undo03Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { BackspaceIcon, PushPinSimpleIcon } from '@phosphor-icons/react';

export const sidebarMenuIcons = {
  archive: Archive01Icon,
  unarchive: ArchiveRestoreIcon,
  folder: Folder01Icon,
  edit: PencilEdit02Icon,
  trash: Delete02Icon,
  read: ViewIcon,
  unread: ViewOffSlashIcon,
  section: Layers01Icon,
  add: Add01Icon,
  fork: GitForkIcon,
  copy: Copy01Icon,
  check: Tick02Icon,
  remove: Cancel01Icon,
  pin: { icon: PushPinSimpleIcon, weight: 'regular' },
  unpin: { icon: PushPinSimpleIcon, weight: 'fill' },
} as const;
export type SidebarMenuIcon = keyof typeof sidebarMenuIcons;

export const editingMenuIcons = {
  undo: Undo03Icon,
  redo: Redo03Icon,
  cut: ScissorsIcon,
  paste: ClipboardPasteIcon,
  delete: { icon: BackspaceIcon, weight: 'regular' },
  selectAll: TextSelectIcon,
} as const;

export type DesktopMenuIcon = SidebarMenuIcon | keyof typeof editingMenuIcons;

type Glyph =
  | (typeof sidebarMenuIcons)[SidebarMenuIcon]
  | (typeof editingMenuIcons)[keyof typeof editingMenuIcons];

export function MenuIcon({
  glyph,
  size,
  strokeWidth,
}: {
  glyph: Glyph;
  size?: number;
  strokeWidth?: number;
}) {
  return 'icon' in glyph ? (
    <glyph.icon weight={glyph.weight} size={size} aria-hidden="true" />
  ) : (
    <HugeiconsIcon icon={glyph} size={size} strokeWidth={strokeWidth} aria-hidden="true" />
  );
}
