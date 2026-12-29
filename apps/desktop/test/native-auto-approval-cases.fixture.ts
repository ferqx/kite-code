// The renderer driver and the standalone provider observe the same sessions.
export const cases = [
  'approved',
  'rejected',
  'external',
  'external-rejected',
  'external-unavailable',
  'external-stopped',
  'manual',
  'unavailable',
  'stopped',
] as const;

export const external = (id: string) => id === 'external' || id.startsWith('external-');
export const stopped = (id: string) => id === 'stopped' || id === 'external-stopped';
export const rejected = (id: string) => id === 'rejected' || id === 'external-rejected';
export const unavailable = (id: string) => id === 'unavailable' || id === 'external-unavailable';

// One user turn and one final message, except when cancelled before completion.
// Each Auto operation gets one review. The clarification uses two reviews and
// five business model calls. The workspace write makes no review request.
export const expectedRequests = cases.reduce(
  (n, id) => n + 1 + Number(!stopped(id)) + Number(id !== 'manual'),
  7 + 2,
);
