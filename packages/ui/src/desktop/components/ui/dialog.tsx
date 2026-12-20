import { Cancel01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as React from 'react';
import { displayText } from '../../i18n';

import { cn } from '../../lib/utils';
import { buttonVariants } from './button';
import { dialogOverlayClass, promptDialogClass } from './dialog-layout';

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogClose = DialogPrimitive.Close;
const DialogPortal = DialogPrimitive.Portal;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay ref={ref} className={cn(dialogOverlayClass, className)} {...props} />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    layout?: 'panel' | 'prompt';
    portalled?: boolean;
    showCloseButton?: boolean;
    closeDisabled?: boolean;
    showOverlay?: boolean;
  }
>(
  (
    {
      className,
      children,
      layout = 'panel',
      portalled = true,
      showCloseButton = layout === 'panel',
      showOverlay = true,
      closeDisabled,
      ...props
    },
    ref,
  ) => {
    const content = (
      <>
        {showOverlay && <DialogOverlay />}
        <DialogPrimitive.Content
          ref={ref}
          className={cn(
            layout === 'prompt'
              ? promptDialogClass
              : 'fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg border bg-background p-6 shadow-lg',
            className,
          )}
          {...props}
        >
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              disabled={closeDisabled}
              data-slot="button"
              data-variant="ghost"
              data-size="icon"
              className={buttonVariants({
                variant: 'ghost',
                size: 'icon',
                className: 'absolute right-4 top-4 appearance-none',
              })}
            >
              <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
              <span className="sr-only">{displayText('activity', 'close')}</span>
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Content>
      </>
    );
    return portalled ? <DialogPortal>{content}</DialogPortal> : content;
  },
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div className={cn('dialog-header flex flex-col gap-2 text-left', className)} {...props} />
);
const DialogFooter = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div className={cn('dialog-footer flex justify-end gap-2', className)} {...props} />
);
const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('dialog-title text-lg font-semibold', className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;
const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('dialog-description text-sm text-muted-foreground', className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
