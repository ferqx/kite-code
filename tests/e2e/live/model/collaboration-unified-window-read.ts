import { relative, resolve } from 'node:path';

export type Row = Record<string, string | number | null>;
export type Scenario = 'idle' | 'active';
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const parse = (value: unknown) => object(JSON.parse(String(value ?? '{}')));
export function check(value: unknown, code: string): asserts value {
  if (!value) throw Error(`unified_window_${code}`);
}

/** Qualify actual paired wire messages; the Read presentation omits Store bookkeeping IDs. */
export function hasCompleteUnifiedWindowRead(
  messages: readonly Record<string, unknown>[],
  expected: { workspace: string; path: string; content: string },
): boolean {
  const lines =
    expected.content === ''
      ? 0
      : expected.content.split('\n').length - Number(expected.content.endsWith('\n'));
  const path = relative(expected.workspace, expected.path).replaceAll('\\', '/');
  const heading = `Read ${JSON.stringify(path)}; from_line=1; lines=${lines === 0 ? 'none' : `1-${lines}`}/${lines}; next_line=null; complete file.\n`;
  const body = `Content (${Buffer.byteLength(expected.content)} UTF-8 bytes; starts on next line):\n${expected.content}`;
  return messages.some((row, index) => {
    if (
      row.role !== 'tool' ||
      typeof row.tool_call_id !== 'string' ||
      !row.tool_call_id ||
      typeof row.content !== 'string' ||
      !row.content.startsWith(heading) ||
      messages.filter((item) => item.role === 'tool' && item.tool_call_id === row.tool_call_id)
        .length !== 1
    )
      return false;
    const calls = messages
      .slice(0, index)
      .filter((prior) => prior.role === 'assistant' && Array.isArray(prior.tool_calls))
      .flatMap((prior) => (prior.tool_calls as unknown[]).map(object))
      .filter((call) => call.id === row.tool_call_id);
    if (calls.length !== 1 || object(calls[0]!.function).name !== 'read_file') return false;
    try {
      const input = parse(object(calls[0]!.function).arguments);
      if (
        typeof input.path !== 'string' ||
        resolve(expected.workspace, input.path) !== expected.path ||
        Object.keys(input).some((key) => !['path', 'start_line', 'max_lines'].includes(key)) ||
        (input.start_line !== undefined && input.start_line !== 1)
      )
        return false;
      const remainder = row.content.slice(heading.length);
      const boundary = remainder.indexOf('\n');
      const reference = remainder.slice(0, boundary);
      if (boundary < 0 || !reference.startsWith('base_ref=')) return false;
      const baseRef: unknown = JSON.parse(reference.slice('base_ref='.length));
      return (
        typeof baseRef === 'string' && baseRef.length > 0 && remainder.slice(boundary + 1) === body
      );
    } catch {
      return false;
    }
  });
}
