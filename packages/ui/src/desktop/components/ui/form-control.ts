/** Shared appearance and states; single-line fields share one height. */
export const formControlClassName =
  'ui-form-control box-border rounded-[var(--form-control-radius,8px)] text-sm text-foreground placeholder:text-muted-foreground';

export const singleLineControlClassName = `${formControlClassName} h-8 min-w-0 px-2.5 py-1`;
