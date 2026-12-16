import {
  createContext,
  type MouseEvent,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from './components/ui/dropdown-menu';
import { useReadErrorFeedback } from './error-feedback';
import { useTranslation } from './i18n';
import { MenuIcon, type SidebarMenuIcon, sidebarMenuIcons } from './menu-icons';

export type { SidebarMenuIcon } from './menu-icons';

type MenuItem = { label: string; icon: SidebarMenuIcon; disabled?: boolean; checked?: boolean };
type Point = { x: number; y: number };
export type SidebarContextMenuRequest = Point & { items: readonly (MenuItem | null)[] };
export const SidebarContextMenuHost = createContext<
  ((request: SidebarContextMenuRequest) => Promise<number | null>) | undefined
>(undefined);

type Action = MenuItem & {
  id: string;
  className?: string;
  ariaLabel?: string;
  select: () => void;
};
export type SidebarMenuEntries = (Action | { sections: Action[] } | null)[];

function flatten(entries: SidebarMenuEntries) {
  return entries.flatMap((entry) => (entry && 'sections' in entry ? entry.sections : [entry]));
}

/** Both presentations use the same actions. Only display data crosses the host boundary. */
export function SidebarMenuItems({ entries }: { entries: () => SidebarMenuEntries }) {
  const uiText = useTranslation('activity');

  return (
    <DropdownMenuGroup>
      {entries().map((entry, index) => {
        if (!entry) return <DropdownMenuSeparator key={`separator-${index}`} />;
        if ('sections' in entry)
          return (
            <DropdownMenuRadioGroup
              key="sections"
              aria-label={uiText('section')}
              value={entry.sections.find((item) => item.checked)?.id ?? ''}
              onValueChange={(id) => entry.sections.find((item) => item.id === id)?.select()}
            >
              {entry.sections.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id} indicatorPosition="end">
                  <MenuIcon glyph={sidebarMenuIcons[item.icon]} />
                  <span className="session-section-name">{item.label}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          );
        return (
          <DropdownMenuItem
            key={entry.id}
            aria-label={entry.ariaLabel}
            className={entry.className}
            disabled={entry.disabled}
            onSelect={entry.select}
          >
            <MenuIcon glyph={sidebarMenuIcons[entry.icon]} />
            {entry.label}
          </DropdownMenuItem>
        );
      })}
    </DropdownMenuGroup>
  );
}

export function useSidebarMenu(
  busy: boolean | undefined,
  entries: () => SidebarMenuEntries,
  onVisibilityChange?: () => void,
) {
  const uiText = useTranslation('activity');

  const host = useContext(SidebarContextMenuHost);
  const readErrorFeedback = useReadErrorFeedback();
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  const [open, setOpen] = useState(false);
  const [nativeOpen, setNativeOpen] = useState(false);
  const [pointerAnchor, setPointerAnchor] = useState<{ alignOffset: number; sideOffset: number }>();
  const current = useRef(entries);
  const pending = useRef<symbol | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = entries;
    if (busy && pending.current) {
      pending.current = undefined;
      setNativeOpen(false);
    }
  });

  function changeOpen(next: boolean, anchor?: typeof pointerAnchor) {
    if (next) {
      openingDialog.current = false;
      setPointerAnchor(anchor);
    }
    setOpen(next);
    onVisibilityChange?.();
  }

  async function openContextMenu(point?: Point) {
    const button = trigger.current;
    if (!button || button.disabled || busy) return;
    const rect = button.getBoundingClientRect();
    if (!host) {
      changeOpen(
        true,
        point && { alignOffset: point.x - rect.left, sideOffset: point.y - rect.bottom },
      );
      return;
    }
    const options = flatten(entries());
    if (!options.length) return;
    const reportError = readErrorFeedback();
    const token = Symbol();
    pending.current = token;
    changeOpen(false);
    setNativeOpen(true);
    let index: number | null = null;
    try {
      index = await host({
        ...(point ?? {
          x: Math.max(0, rect.left),
          y: Math.min(button.ownerDocument.documentElement.clientHeight, rect.bottom),
        }),
        items: options.map(
          (item) =>
            item && {
              label: item.label,
              icon: item.icon,
              disabled: item.disabled,
              checked: item.checked,
            },
        ),
      });
      if (pending.current !== token) return;
    } catch {
      if (pending.current === token && trigger.current === button)
        reportError?.(uiText('couldNotOpenMenuTryAgain'));
    } finally {
      if (pending.current === token) {
        pending.current = undefined;
        setNativeOpen(false);
        onVisibilityChange?.();
      }
    }
    if (
      trigger.current !== button ||
      !button.isConnected ||
      button.disabled ||
      button.closest('[inert]')
    )
      return;
    if (index === null) {
      if (!point && button.ownerDocument.activeElement === button.ownerDocument.body)
        button.focus({ preventScroll: true });
      return;
    }
    // Directory updates can reorder sections or change the meaning of a toggle while open.
    const chosen = options[index];
    if (!chosen || chosen.disabled) return;
    const action = flatten(current.current()).find((item) => item?.id === chosen.id);
    if (
      action &&
      !action.disabled &&
      action.label === chosen.label &&
      action.checked === chosen.checked
    )
      action.select();
  }

  function openAtPointer(event: MouseEvent<HTMLButtonElement>) {
    if (!trigger.current) return;
    event.preventDefault();
    void openContextMenu({ x: event.clientX, y: event.clientY });
  }

  return {
    trigger,
    openingDialog,
    open,
    active: open || nativeOpen,
    changeOpen,
    pointerAnchor,
    openAtPointer,
    openContextMenu,
  };
}
