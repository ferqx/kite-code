import type { ComponentProps, ComponentType } from 'react';
import * as ResizablePrimitive from 'react-resizable-panels';

import { cn } from '../../lib/utils';

const ResizablePanelGroup = ({
  className,
  ...props
}: React.ComponentProps<typeof ResizablePrimitive.Group>) => (
  // The library captures the pointer while dragging. Keep the cursor on the
  // separator instead of installing a universal cursor rule on each hover.
  <ResizablePrimitive.Group
    disableCursor
    data-slot="resizable-panel-group"
    className={cn('flex h-full w-full data-[panel-group-direction=vertical]:flex-col', className)}
    {...props}
  />
);

type PanelProps = ComponentProps<typeof ResizablePrimitive.Panel>;
// The pinned resizable library uses null, not undefined, to opt out of
// a per-panel observer that reads every sibling's size on each window resize.
const PanelWithoutImplicitObserver = ResizablePrimitive.Panel as ComponentType<
  Omit<PanelProps, 'onResize'> & { onResize: PanelProps['onResize'] | null }
>;
const ResizablePanel = ({ onResize, ...props }: PanelProps) => (
  <PanelWithoutImplicitObserver {...props} onResize={onResize ?? null} />
);

const ResizableHandle = (props: React.ComponentProps<typeof ResizablePrimitive.Separator>) => (
  <ResizablePrimitive.Separator data-slot="resizable-handle" {...props} />
);

export type { GroupImperativeHandle as ResizableGroupHandle } from 'react-resizable-panels';
export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
