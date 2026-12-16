import {
  BrowserIcon,
  Cancel01Icon,
  FileDiffIcon,
  Flowchart01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { ScrollArea } from './components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { displayText } from './i18n';
import { Button } from './ui';

export const RIGHT_SIDEBAR_MIN_WIDTH = 320;
export const RIGHT_SIDEBAR_FORM_DEFAULT_WIDTH = 420;

const sessionDockTitles = {
  changes: {
    icon: FileDiffIcon,
    get label() {
      return displayText('activity', 'changes');
    },
  },
  trajectory: {
    icon: Flowchart01Icon,
    get label() {
      return displayText('activity', 'executionTrace');
    },
  },
  browser: {
    icon: BrowserIcon,
    get label() {
      return displayText('activity', 'browser');
    },
  },
};

export function SessionDockTitle({ kind }: { kind: keyof typeof sessionDockTitles }) {
  const { icon, label } = sessionDockTitles[kind];
  return (
    <h2 className="session-dock-title">
      <HugeiconsIcon icon={icon} size={14} aria-hidden="true" />
      {label}
    </h2>
  );
}

export interface RightSidebarTab {
  readonly value: string;
  readonly label: string;
  readonly content: ReactNode;
}

export interface RightSidebarProps {
  readonly id?: string;
  readonly label: string;
  readonly title?: string;
  readonly tabs?: readonly RightSidebarTab[];
  readonly children?: ReactNode;
  readonly onClose: () => void;
}

export function RightSidebarCloseButton({
  label = displayText('activity', 'close'),
  onClose,
}: {
  label?: string;
  onClose: () => void;
}) {
  return (
    <Button
      type="button"
      className="ghost right-sidebar-close"
      size="icon-sm"
      aria-label={label}
      title={label}
      onClick={onClose}
    >
      <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
    </Button>
  );
}

/** Shared rightmost page rail. Content decides whether its header is titled or tabbed. */
export function RightSidebar({ id, label, title, tabs, children, onClose }: RightSidebarProps) {
  const close = <RightSidebarCloseButton onClose={onClose} />;
  if (tabs?.length) {
    return (
      <aside className="right-sidebar" id={id} aria-label={label}>
        <Tabs className="right-sidebar-tabs" defaultValue={tabs[0]!.value}>
          <header className="right-sidebar-heading">
            <TabsList aria-label={label}>
              {tabs.map((tab) => (
                <TabsTrigger key={tab.value} value={tab.value}>
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {close}
          </header>
          <ScrollArea className="right-sidebar-scroll">
            {tabs.map((tab) => (
              <TabsContent key={tab.value} value={tab.value}>
                {tab.content}
              </TabsContent>
            ))}
          </ScrollArea>
        </Tabs>
      </aside>
    );
  }

  return (
    <aside className="right-sidebar" id={id} aria-label={label}>
      <header className="right-sidebar-heading">
        <h2>{title ?? label}</h2>
        {close}
      </header>
      <div className="right-sidebar-content">{children}</div>
    </aside>
  );
}
