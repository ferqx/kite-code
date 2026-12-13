/** Inline checkpoints rewrite the entire prefix. Keep first output immediate,
 * then amortize larger prefixes without waiting indefinitely for a size step.
 * Lengths are UTF-16 code units, as in the provider stream. */
export function shouldCheckpointModel(
  length: number,
  savedLength: number,
  elapsedMs: number,
  firstText = false,
): boolean {
  if (length <= savedLength) return false;
  if (!savedLength || firstText || length - savedLength >= 32768) return true;
  const interval = Math.min(1000, 100 * (1 + Math.floor(savedLength / 1024)));
  return elapsedMs >= interval;
}
