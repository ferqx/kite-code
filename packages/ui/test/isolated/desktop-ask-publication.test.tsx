import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolActivity } from '../../src/desktop/ToolActivity';
import type { Message } from '../../src/desktop/types';

const raw = JSON.stringify({ interactionId: 'information-private-id', status: 'pending' });
const ask: Message = {
  id: 'tool:question',
  role: 'tool',
  toolName: 'ask_user',
  text: raw,
  settled: true,
  status: 'completed',
};

function markup(message: Message, original = '') {
  return renderToStaticMarkup(
    <ToolActivity
      messages={[message]}
      expanded
      onToggle={() => {}}
      hasChildren={() => Boolean(original)}
      renderChildren={() => original}
    />,
  );
}

test('a completed asynchronous question does not display or disclose its publication receipt', () => {
  for (const receipt of [
    raw,
    JSON.stringify({
      status: 'pending',
      questions: [
        { questionId: 'q1', interactionId: 'information-private-id' },
        { questionId: 'q2', interactionId: 'information-private-two' },
      ],
    }),
  ]) {
    for (const source of [
      { ...ask, text: receipt },
      { ...ask, text: '', toolResult: { ok: true, stdout: receipt } },
    ]) {
      const html = markup(source, receipt);
      expect(html).not.toContain('information-private-id');
      expect(html).not.toContain('pending');
      expect(html).not.toContain('tool-activity-chevron');
    }
  }
});

test('real answers, failures and unrelated tool output are not suppressed', () => {
  const answer = JSON.stringify({ answer: 'Cobalt' });
  expect(markup({ ...ask, text: '', toolResult: { ok: true, stdout: answer } })).toContain(
    'Cobalt',
  );
  expect(markup({ ...ask, text: 'Question failed', status: 'failed' })).toContain(
    'Question failed',
  );
  expect(markup({ ...ask, toolName: 'mcp_lookup' })).toContain('information-private-id');
});
