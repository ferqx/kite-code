const iconPaths = {
  BookOpen: 'M12 6c-2-2-5-3-9-2v14c4-1 7 0 9 2 2-2 5-3 9-2V4c-4-1-7 0-9 2v14',
  ChevronRight: 'm9 18 6-6-6-6',
  Plus: 'M12 5v14M5 12h14',
  Search: 'm21 21-4.4-4.4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  Box: 'm12 3 9 5v9l-9 5-9-5V8l9-5Zm0 10L3 8m9 5 9-5m-9 5v9M7.5 5.5l9 5',
  Copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
  Check: 'm5 12 4 4L20 5',
  ChevronDown: 'm6 9 6 6 6-6',
  Wrench: 'M15 3a6 6 0 0 0-6 8L3 17a2.8 2.8 0 0 0 4 4l6-6a6 6 0 0 0 8-6l-4 3-4-4 3-5z',
  X: 'm6 6 12 12M18 6 6 18',
} as const;

export function StoreIcon({ name, size }: { name: keyof typeof iconPaths; size: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={iconPaths[name]} />
    </svg>
  );
}

export type PluginStoreDestination =
  | { kind: 'plugin-list' | 'skill-list' | 'register' | 'add-skill' }
  | { kind: 'app'; id: string; signIn?: { sessionId: string; revision: string } }
  | { kind: 'connect'; id: string }
  | { kind: 'plugin'; id: string }
  | { kind: 'plugin-detail'; id: string }
  | { kind: 'skill'; id: string };
