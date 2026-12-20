import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';
import { singleLineControlClassName } from './form-control';

export function Input({ className, type, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(singleLineControlClassName, 'w-full', className)}
      {...props}
    />
  );
}
