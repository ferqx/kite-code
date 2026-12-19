import * as ResizablePrimitive from 'react-resizable-panels';

import { cn } from '../../lib/utils';

const ResizablePanelGroup = ({
  className,
  ...props
}: React.ComponentProps<typeof ResizablePrimitive.Group>) => (
  <ResizablePrimitive.Group
    data-slot="resizable-panel-group"
    className={cn('flex h-full w-full data-[panel-group-direction=vertical]:flex-col', className)}
    {...props}
  />
);

const ResizablePanel = ResizablePrimitive.Panel;

const ResizableHandle = (props: React.ComponentProps<typeof ResizablePrimitive.Separator>) => (
  <ResizablePrimitive.Separator data-slot="resizable-handle" {...props} />
);

export type { GroupImperativeHandle as ResizableGroupHandle } from 'react-resizable-panels';
export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
