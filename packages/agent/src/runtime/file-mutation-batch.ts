// Share one workspace permit only among overlapping mutations in this response.
// Other sessions and Checkpoint restore still take the original exclusive lock.
export class FileMutationBatch {
  readonly token = {};
  private acquiring = Promise.resolve();
  private release?: () => void;
  private users = 0;

  async acquire(acquire: () => Promise<() => void>, signal: AbortSignal) {
    const previous = this.acquiring;
    const gate = Promise.withResolvers<void>();
    this.acquiring = gate.promise;
    await previous;
    try {
      signal.throwIfAborted();
      this.release ??= await acquire();
      this.users++;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        if (--this.users === 0) {
          const release = this.release!;
          this.release = undefined;
          release();
        }
      };
    } finally {
      gate.resolve();
    }
  }
}
