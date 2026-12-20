/**
 * Presence is a display fact. Retain only the IDs of turns that actually
 * showed a native page. The desktop host separately owns completed result thumbnails.
 */
export function browserTaskRecords(scope: string | undefined) {
  const key = scope && `kite.browserCards:${scope}`;
  const turns = new Set<string>();
  if (key && typeof window !== 'undefined') {
    try {
      const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
      if (Array.isArray(saved))
        for (const turn of saved) if (typeof turn === 'string') turns.add(turn);
    } catch {
      // Browser storage can be unavailable in an embedded window.
    }
  }
  return {
    turns,
    remember(turn: string) {
      if (turns.has(turn)) return;
      turns.add(turn);
      if (!key || typeof window === 'undefined') return;
      try {
        window.localStorage.setItem(key, JSON.stringify([...turns]));
      } catch {
        // Keep the in-memory record even when the window cannot persist it.
      }
    },
  };
}
