// Share appearance while each Radix primitive keeps its own dismissal and focus behavior.
export const dialogOverlayClass =
  'fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0';

export const promptDialogClass =
  'kite-client dialog-prompt fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 border shadow-lg';
