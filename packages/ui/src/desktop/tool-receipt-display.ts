import type { Message } from './types';

// A retained receipt can describe this row while its metadata reloads.
// This is display evidence only, never permission to read or act.
export function canDisplayToolOutcome(message: Message): boolean {
  return (
    !message.executionUnconfirmed ||
    (message.retainedVerifiedReceipt === true && message.settled === true)
  );
}
