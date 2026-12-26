// Recognize the public model message envelope without invoking production normalization.
export function askUserReply(content: string | undefined): Record<string, unknown> | undefined {
  if (!content) return undefined;
  try {
    const body: unknown = JSON.parse(content);
    if (body && typeof body === 'object' && 'kind' in body && body.kind === 'ask_user.reply')
      return body as Record<string, unknown>;
  } catch {
    // Ordinary user messages are commonly plain text, not this receipt.
  }
  return undefined;
}
