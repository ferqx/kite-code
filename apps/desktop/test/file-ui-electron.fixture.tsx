// Test-only synthetic Native bridge, never imported by a production entrypoint.
import { Fragment, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SessionPage } from '../../../packages/ui/src/desktop/SessionPage';
import { ToolActivity } from '../../../packages/ui/src/desktop/ToolActivity';
import { desktopToolMessage, liveToolMessages } from '../src/native-tool-messages';
import { renderNativeToolGroup } from '../src/native-tool-renderer';
import type {
  NativeRunFact,
  NativeToolExecution,
  NativeToolMessageFact,
} from '../src/tool-messages-bridge';
import '../src/native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';

const events: string[] = [];
type Case =
  | 'running-edit'
  | 'running-write'
  | 'completed-edit'
  | 'completed-write'
  | 'failed-edit'
  | 'failed-write'
  | 'running-tools'
  | 'completed-tools';
const readPath = 'src/desktop-reasoning-turns.test.tsx';
const handledTools = [
  ['read', 'files.read', '5', { path: readPath }, readPath],
  ['plan', 'planning.write', '1', { planId: 'release', title: '交付检查方案' }, 'plan-v1.md'],
  [
    'web-single',
    'web_fetch',
    '1',
    { url: 'https://example.test/guide' },
    'https://example.test/guide',
  ],
  [
    'web',
    'web_fetch',
    '1',
    { urls: ['https://example.test/a', 'https://example.test/b', 'https://example.test/c'] },
    '请求 3 页',
  ],
  ['agent', 'task.follow_up', '1', { agentId: 'a21', content: '复核交付清单。' }, 'a21'],
] as const;
const liveRows = liveToolMessages(
  {
    storeId: 'fixture',
    session: { id: 'fixture' },
    runs: [
      {
        id: 'run',
        isActive: true,
        sessionId: 'fixture',
        originStoreId: 'fixture',
      } as NativeRunFact,
    ],
    executions: handledTools.map(
      ([id, definitionId, definitionVersion, input]) =>
        ({
          id,
          kind: 'tool',
          definitionId,
          definitionVersion,
          originStoreId: 'fixture',
          sessionId: 'fixture',
          runId: 'run',
          status: 'running',
          resultRevision: '0',
          cancelRequestedAt: null,
          toolInput: input,
        }) as NativeToolExecution,
    ),
  },
  [],
);
const facts: NativeToolMessageFact[] = handledTools.map(
  ([id, definitionId, definitionVersion, , target]) => ({
    messageId: `receipt:${id}`,
    executionId: id,
    definitionId,
    definitionVersion,
    status: 'succeeded',
    resultRevision: '1',
    target,
    ...(id === 'plan' ? { planWriteFile: true } : {}),
    ...(id === 'web'
      ? {
          webFetchBatch: {
            pages: [
              { index: 0, outcome: 'succeeded' },
              { index: 1, outcome: 'failed', reason: 'http', httpStatus: 404 },
              { index: 2, outcome: 'succeeded' },
            ],
          },
        }
      : {}),
    ...(id === 'agent'
      ? {
          agentMessageBody: { text: '复核交付清单。', truncated: false },
          agentControl: {
            kind: 'follow_up',
            target: 'a21',
            childSessionId: 'child',
            dispatchId: 'next-work',
            mode: 'new_turn',
            state: 'running',
            name: '交付复核',
          },
        }
      : {}),
  }),
);

function ToolTransitions({ completed }: { completed: boolean }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (id: string, expanded: boolean) =>
    setOpen((current) => ({ ...current, [id]: expanded }));
  return liveRows.map(({ message }, index) => {
    const fact = facts[index]!;
    const id = fact.executionId;
    const model = completed
      ? {
          ...desktopToolMessage(fact, fact.messageId, ''),
          presentationKey: message.presentationKey,
        }
      : message;
    return (
      <Fragment key={message.presentationKey}>
        <div data-operation={id}>
          {renderNativeToolGroup(
            [model],
            {
              activityId: id,
              inTrace: true,
              parentDisclosureOpen: true,
              expandedItems: open,
              expanded: open[id],
              restoredExpanded: new Set(),
              onToggle: (expanded) => toggle(id, expanded),
              onToggleItem: toggle,
            },
            {
              tools: completed ? facts : [],
              retainedFact: () => undefined,
              targets:
                completed && id === 'read'
                  ? [
                      {
                        messageId: fact.messageId,
                        changeId: 'read-target',
                        path: readPath,
                        operation: 'read',
                        openable: true,
                        preview: 'available',
                      },
                    ]
                  : [],
              liveTools: liveRows,
              executionUnconfirmed: false,
              observationUnavailable: false,
              diagnostics: false,
              renderOriginal: () => null,
              followUpName: (target) => (target === 'a21' ? '交付复核' : undefined),
              openFileForTarget: () => (path) => events.push(`read:${path}`),
              openPlanFile: (receipt) => events.push(`plan:${receipt.target}`),
              agentProps: () => ({
                childDetail: { label: '交付复核', onOpen: () => events.push('child:next-work') },
              }),
            },
          )}
        </div>
      </Fragment>
    );
  });
}
function App() {
  const [current, setCurrent] = useState<Case>('running-edit');
  const [expanded, setExpanded] = useState(false);
  const status = current.startsWith('running')
    ? 'running'
    : current.startsWith('failed')
      ? 'failed'
      : 'completed';
  const tool = current.endsWith('write') ? 'write_file' : 'edit_file';
  Object.assign(window, {
    fileUiFixture: {
      select(next: Case) {
        setCurrent(next);
        setExpanded(false);
      },
      snapshot() {
        return { current, events: [...events] };
      },
    },
  });
  const path = readPath;
  return (
    <div className="kite-client dark" data-theme="dark" style={{ height: '100vh' }}>
      <SessionPage
        workspaces={[]}
        readingKey="fixture"
        tabsScopeKey="fixture"
        sessionLabel={
          current.endsWith('-tools') ? '工具状态回归' : 'Isolated Electron · synthetic bridge'
        }
        loading={false}
        connected
        connectionLabel=""
        actions={{}}
        messages={[{ id: 'fixture', role: 'assistant', text: '', settled: true }]}
        renderMessage={() => (
          <div data-file-ui-fixture>
            {current.endsWith('-tools') ? (
              <ToolTransitions completed={status === 'completed'} />
            ) : (
              <ToolActivity
                messages={[
                  {
                    id: 'message',
                    role: 'tool',
                    toolName: tool,
                    text: status === 'failed' ? 'synthetic operation failed' : '',
                    target: path,
                    changeConfirmed: status === 'completed',
                    status,
                    settled: status !== 'running',
                  },
                ]}
                expanded={expanded}
                onToggle={setExpanded}
                openFile={(path) => events.push(`editor:${path}`)}
                renderChildren={() => null}
              />
            )}
          </div>
        )}
        composer={{
          draft: '',
          onChange: () => {},
          active: false,
          stopping: false,
          disabled: false,
        }}
        renderBrowser={() => null}
      />
    </div>
  );
}
declare global {
  interface Window {
    fileUiFixture: {
      select(next: Case): void;
      snapshot(): { current: Case; events: string[] };
    };
  }
}
// Keep exact Chinese UI assertions independent of host locale without seeding storage.
Object.defineProperty(window.navigator, 'language', { configurable: true, value: 'zh-CN' });
createRoot(document.getElementById('root')!).render(<App />);
