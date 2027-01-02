export function mcpReviewResponse() {
  const content = JSON.stringify({
    review: {
      risk: 'medium',
      authorization: 'high',
      scope: 'within',
      prerequisite: 'none',
      reason: 'Use the requested fixture operation.',
      consent: null,
      catastrophicEffect: 'none',
      acceptsConsequence: false,
    },
  });
  const frame = (delta: unknown, finishReason: string | null) =>
    `data: ${JSON.stringify({ id: 'review', object: 'chat.completion.chunk', model: 'local', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
  return new Response(frame({ content }, null) + frame({}, 'stop') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
}
