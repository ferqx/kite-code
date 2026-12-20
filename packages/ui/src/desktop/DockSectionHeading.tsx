import type { Ref } from 'react';
import { cn } from './lib/utils';
import { Button } from './ui';

export function DockSectionHeading({
  title,
  open,
  contentId,
  onOpenChange,
  count,
  announceCount,
  className,
  buttonRef,
}: {
  title: string;
  open: boolean;
  contentId: string;
  onOpenChange: (open: boolean) => void;
  count?: string;
  announceCount?: boolean;
  className?: string;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const countId = `${contentId}-count`;
  return (
    <h3 className={cn('dock-section-heading', className)}>
      <Button
        ref={buttonRef}
        className="dock-section-toggle"
        variant="ghost"
        aria-label={title}
        aria-describedby={count ? countId : undefined}
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => onOpenChange(!open)}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
        {title}
        {count !== undefined && (
          <span
            id={countId}
            className="dock-section-count"
            role={announceCount ? 'status' : undefined}
          >
            {count}
          </span>
        )}
      </Button>
    </h3>
  );
}
