export const maxTitleCharacters = 10;

/** Keep a bounded title-only copy with whitespace collapsed to single spaces. */
export function sessionTitleInput(input: string, maxCharacters = 8192): string {
  let text = '';
  let length = 0;
  let pendingSpace = false;
  for (const character of input) {
    if (/\s/u.test(character)) {
      pendingSpace = length > 0;
      continue;
    }
    if (pendingSpace) {
      if (length + 1 >= maxCharacters) break;
      text += ' ';
      length++;
    }
    pendingSpace = false;
    text += character;
    if (++length >= maxCharacters) break;
  }
  return text;
}

/** Preserve the first input's text, normalizing only title whitespace. */
export function fallbackSessionTitle(input: string): string {
  return sessionTitleInput(input, maxTitleCharacters) || '新会话';
}
