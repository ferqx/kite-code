export type PromptShortcut = {
  id: string;
  trigger: '@' | '/';
  label: string;
  search?: string;
  group?: 'file' | 'skill' | 'plugin' | 'plugin-connection';
  tag?: string;
  detail?: string;
  standalone?: boolean;
  wholeDraft?: boolean;
  commit?: (draft: string) => boolean;
  insert?: string;
  action?: () => void;
  open?: (origin: HTMLElement, insert: () => boolean) => void;
};

export type PromptShortcutToken = {
  start: number;
  end: number;
  trigger: '@' | '/';
  query: string;
};

export function promptShortcutToken(
  text: string,
  start: number,
  end: number,
): PromptShortcutToken | undefined {
  if (start !== end || (end < text.length && !/\s/u.test(text[end]!))) return;
  const prefix = text.slice(0, end);
  const token = /(?:^|[\s，。；：！？（【])(?:@([^\s@\\]*)|\/([^\s@/\\]*))$/u.exec(prefix);
  if (!token) return;
  const trigger = token[1] !== undefined ? '@' : '/';
  const query = (token[1] ?? token[2])!;
  const offset = end - query.length - 1;
  // A slash in prose (or a path) is not a command.
  if (trigger === '/' && text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset).trim()) return;
  return { start: offset, end, trigger, query };
}
