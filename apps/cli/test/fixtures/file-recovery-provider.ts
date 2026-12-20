import { taskQualityPresentedRead } from '../../../../tests/e2e/live/model/agent-task-quality-fixture';

/** Each mutation requires a complete read. The host selects the sealed baseline. */
export function fileRecoveryProvider(secondMutation = false) {
  let requests = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: { role: string; content: string }[] };
      const n = requests++;
      const read = body.messages.filter((m) => m.role === 'tool').at(-1);
      if (n === 1 || (secondMutation && n === 4)) {
        const original = read && taskQualityPresentedRead(read.content);
        if (
          original?.path !== 'original.txt' ||
          !original.whole ||
          original.content !== (n === 1 ? 'original bytes\r\n' : 'actual changed bytes\r\n')
        ) {
          throw Error('actual_file_read_result_invalid');
        }
      }
      const call =
        n === 0 || (secondMutation && n === 3)
          ? { name: 'read_file', input: { path: 'original.txt', limit: 1000 } }
          : n === 1 || (secondMutation && n === 4)
            ? {
                name: 'write_file',
                input: {
                  path: 'original.txt',
                  content: n === 1 ? 'actual changed bytes\r\n' : 'later actual Run bytes\r\n',
                },
              }
            : null;
      const frame = (delta: unknown, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: `actual-${n}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      return new Response(
        frame(
          call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: `call-${n}`,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.input) },
                  },
                ],
              }
            : { content: 'completed' },
          null,
        ) +
          frame({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return { url: provider.url, calls: () => requests, stop: () => provider.stop(true) };
}
