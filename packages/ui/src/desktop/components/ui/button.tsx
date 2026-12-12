import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../../lib/utils';
import { useReadGate } from '../../ReadGate';
import { buttonLabelChildren } from './button-label';

const buttonVariants = cva(
  "box-border inline-flex shrink-0 items-center justify-center gap-2 rounded-[var(--button-radius,8px)] border-0 text-sm font-medium whitespace-nowrap text-foreground transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[disabled=true]:pointer-events-none aria-invalid:border-destructive aria-invalid:ring-destructive/75 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[var(--ui-icon-size,14px)]",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        destructive:
          'bg-[var(--destructive-fill)] text-white hover:bg-[var(--destructive-fill-hover)] active:bg-[var(--destructive-fill-pressed)] focus-visible:ring-destructive/75',
        outline:
          'border border-border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        ghost:
          'bg-transparent hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        plain: 'bg-transparent transition-none',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        xs: "h-6 gap-1 px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-8 gap-1.5 px-3 has-[>svg]:px-2.5',
        lg: 'h-10 px-6 has-[>svg]:px-4',
        icon: 'size-[var(--icon-button-size,32px)]',
        'icon-xs': 'size-[var(--icon-button-size-xs,24px)]',
        'icon-sm': 'size-[var(--icon-button-size-sm,28px)]',
        'icon-lg': "size-[var(--icon-button-size-lg,36px)] [&_svg:not([class*='size-'])]:size-5",
      },
    },
    compoundVariants: [
      {
        size: ['icon', 'icon-xs', 'icon-sm', 'icon-lg'],
        className: 'min-h-0 gap-0 p-0',
      },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  disabled,
  readOnly,
  type = 'button',
  children,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    readOnly?: boolean;
  }) {
  const Comp = asChild ? Slot : 'button';
  const gated = useReadGate() || readOnly;

  return (
    <Comp
      type={type}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
      disabled={disabled || gated}
      data-disabled={disabled || undefined}
      data-read-gated={(gated && !disabled) || undefined}
    >
      {asChild ? children : buttonLabelChildren(children)}
    </Comp>
  );
}

function NativeButton({ children, ...props }: React.ComponentProps<'button'>) {
  return <button {...props}>{buttonLabelChildren(children)}</button>;
}

export { Button, buttonVariants, NativeButton };
