import { expect, test } from 'bun:test';
import { act } from 'react';
import { Conversation } from '../src/desktop/Conversation';
import type { Message } from '../src/desktop/types';
import { terminal, withConversationRoot } from './desktop-reasoning-turns/fixture';

const input = (turnId: string, text = 'Create the task output'): Message => ({
  id: `input:${turnId}`,
  turnId,
  role: 'user',
  text,
  settled: true,
});
const final = (turnId: string, text = 'Done'): Message => ({
  id: `assistant:${turnId}`,
  turnId,
  role: 'assistant',
  text,
  finalReply: true,
  settled: true,
  status: 'completed',
});
const shell = (turnId: string, id: string): Message => ({
  role: 'tool',
  turnId,
  id: `tool:${id}`,
  text: '',
  toolName: 'shell',
  settled: true,
  status: 'completed',
  shell: { operation: 'execute', command: `bun test ${id}`, jobStatus: 'succeeded', exitCode: 0 },
});
const browser = (turnId: string, phase: NonNullable<Message['browserTask']>['phase']): Message => ({
  role: 'tool',
  turnId,
  id: `tool:${turnId}:${phase}`,
  text: '',
  toolName: 'browser_execute',
  settled: true,
  status: 'completed',
  browserPageReceipt: true,
  browserTask: { id: 'same-task-id', phase, pages: ['exact-page'], handoffPage: 'exact-page' },
});

test('a shell receipt does not add an acceptance panel or invent an attachment', async () => {
  await withConversationRoot(async (host, root) => {
    await act(async () => {
      root.render(
        <Conversation
          traceTurns
          selected
          connected
          messages={[
            input('missing', 'Create an editable Excel workbook'),
            shell('missing', 'check'),
            final('missing', 'I created output.xlsx'),
            terminal('missing', 'completed'),
          ]}
          loading={false}
          saveReading={() => {}}
          renderMessage={(m) => m.text}
        />,
      );
    });
    expect(host.querySelector('.turn-acceptance')).toBeNull();
    expect(host.querySelector('.turn-output-files')).toBeNull();
    expect(host.textContent).toContain('I created output.xlsx');
  });
});

test('native output and exact snapshot actions stay on the owning turn, never borrow other evidence', async () => {
  await withConversationRoot(async (host, root) => {
    await act(async () => {
      root.render(
        <Conversation
          traceTurns
          selected
          connected
          messages={[
            input('one'),
            shell('one', 'a'),
            final('one'),
            terminal('one', 'completed'),
            input('two'),
            shell('two', 'b'),
            final('two'),
            terminal('two', 'completed'),
          ]}
          loading={false}
          saveReading={() => {}}
          renderMessage={(m) => m.text}
          renderTurnOutputs={({ turnId }) =>
            turnId === 'two' ? (
              <button type="button" className="turn-output-files">
                result.xlsx
              </button>
            ) : null
          }
          renderTurnDiff={(id, _owner, snapshotOnly) =>
            id === 'one' ? (
              <button type="button" data-snapshot-only={snapshotOnly}>
                change on one
              </button>
            ) : null
          }
        />,
      );
    });
    expect(host.querySelector('.turn-acceptance')).toBeNull();
    const changes = [...host.querySelectorAll('[data-snapshot-only]')];
    expect(changes).toHaveLength(1);
    expect(changes[0]?.getAttribute('data-snapshot-only')).toBe('true');
    expect(changes[0]?.textContent).toBe('change on one');
    const files = [...host.querySelectorAll('.turn-output-files')];
    expect(files.map((file) => file.textContent)).toEqual(['result.xlsx']);
  });
});

test('browser handoff and finished operations do not add an extra acceptance panel', async () => {
  await withConversationRoot(async (host, root) => {
    await act(async () => {
      root.render(
        <Conversation
          traceTurns
          selected
          connected
          messages={[
            input('handoff'),
            browser('handoff', 'handoff'),
            final('handoff'),
            terminal('handoff', 'completed'),
            input('finished'),
            browser('finished', 'finish'),
            final('finished'),
            terminal('finished', 'completed'),
            input('chat'),
            final('chat'),
            terminal('chat', 'completed'),
          ]}
          loading={false}
          saveReading={() => {}}
          renderMessage={(m) => m.text}
        />,
      );
    });
    expect(host.querySelector('.turn-acceptance')).toBeNull();
    expect(host.textContent).toContain('Done');
  });
});
