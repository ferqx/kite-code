import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';
import { singleLineControlClassName } from './form-control';

type InputProps = ComponentProps<'input'> & { variant?: 'default' | 'outline' };

export function Input({ className, type, variant = 'default', ...props }: InputProps) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        singleLineControlClassName,
        'w-full',
        variant === 'outline' &&
          'inset-ring inset-ring-border [--field-background:transparent] [--field-focus-background:transparent]',
        className,
      )}
      {...props}
    />
  );
}
