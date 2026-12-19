import { SessionPage } from '@kite-ai/ui/desktop';
import { useState } from 'react';
import type { NativeBridge, NativeSelection } from '../src/native-bridge';
import { desktopTranscript } from '../src/native-transcript';
import { NativeTurnDiff, TurnDiffSource } from '../src/native-turn-diff';
import { NativeWorkspaceChanges } from '../src/native-workspace-changes';

let failOnce = true;
const bridge: NativeBridge = {
  watch: () => () => {},
  async request(request) {
    if (request.method === 'workspaceChanges.list')
      return {
        kind: 'workspaceChanges.page',
        readId: request.readId,
        scope: {
          generation: 1,
          viewSelection: 1,
          storeId: 'store',
          sessionId: 's',
          workspaceId: 'workspace',
        },
        repository: true,
        repositoryIdentity: 'repo',
        truncated: false,
        entries: ['search.test.ts', 'useSearch.ts'].map((path, i) => ({
          path,
          changeId: i ? 'source' : 'test',
          indexStatus: ' ',
          worktreeStatus: 'M',
          untracked: false,
        })),
      };
    if (request.method === 'workspaceChanges.detail')
      return {
        kind: 'workspaceChanges.detail',
        readId: request.readId,
        changeId: request.changeId,
        truncated: false,
        text:
          request.changeId === 'source'
            ? '@@ -1,1 +1,2 @@\n-setItems(result)\n+const result = await search(query)\n+if (id === latest.current) setItems(result)'
            : '@@ -0,0 +1,1 @@\n+test("忽略过时的结果", async () => {})',
      };
    if (request.method !== 'fileChanges.detail') return null;
    const first = request.changeId === 'a';
    if (!first && failOnce) {
      failOnce = false;
      throw Error('unavailable');
    }
    return {
      kind: 'fileChanges.detail',
      changeId: request.changeId,
      turn: {
        status: 'changed',
        created: !first,
        added: first ? 8 : 23,
        removed: first ? 2 : 0,
        truncated: first,
        text: first
          ? '@@ -1,2 +1,8 @@\n-const result = search(query)\n-setItems(result)\n+const id = ++latest.current\n+const result = await search(query)\n+if (id === latest.current) setItems(result)'
          : '@@ -0,0 +1,23 @@\n+test("忽略过时的结果", async () => {\n+  await search("kite")\n+})',
      },
    };
  },
};
export function TurnDiffFixture() {
  const [draft, setDraft] = useState('保留草稿');
  const [step, setStep] = useState(location.search === '?history' ? 1 : 0);
  const status = (['running', 'completed', 'running', 'cancelled'] as const)[step]!;
  const done = status !== 'running';
  const transcript = desktopTranscript({
    traceTurns: true,
    storeId: 'store',
    sessionId: 's',
    tools: [],
    runs: [
      {
        id: 'r',
        sessionId: 's',
        originStoreId: 'store',
        createdAt: 1000,
        reason: null,
        isActive: !done,
        status,
        finishedAt: done ? 3000 : null,
      },
    ],
    messages: [
      {
        id: 'input',
        sessionId: 's',
        runId: 'r',
        role: 'user',
        content: '修复搜索结果更新顺序',
        seq: '1',
        status: 'complete',
      },
      ...(status === 'completed'
        ? [
            {
              id: 'reply',
              createdAt: Date.now(),
              sessionId: 's',
              runId: 'r',
              role: 'assistant' as const,
              content: '已修复。现在只有最后一次搜索能更新列表，输入后仍然立即查询。',
              seq: '2',
              status: 'complete' as const,
            },
          ]
        : []),
    ],
  });
  return (
    <div className="kite-client dark" data-theme="dark" style={{ height: '100vh' }}>
      <button
        type="button"
        style={{ position: 'fixed', left: 10, bottom: 10, zIndex: 500 }}
        onClick={() => setStep((step + 1) % 4)}
      >
        切换轮次状态
      </button>
      <TurnDiffSource
        value={{
          bridge,
          storeId: 'store',
          sessionId: 's',
          generation: 1,
          loading: false,
          viewSelection: 1,
          messages: transcript.messages,
          entries: ['a', 'b'].map((changeId, i) => ({
            changeId,
            messageId: changeId,
            turnOwner: 'r',
            turnSeq: String(i + 1),
            openable: false,
            preview: 'available',
            path: i ? 'search.test.ts' : 'useSearch.ts',
          })),
        }}
      >
        <SessionPage
          workspaces={[]}
          sessionLabel="Turn Diff"
          readingKey="s"
          traceTurns
          renderBrowser={() => null}
          fileChangesContent={(closeButton, request) => (
            <NativeWorkspaceChanges
              bridge={bridge}
              closeButton={closeButton}
              requestedFile={request}
              generation={1}
              selection={
                {
                  viewSelection: 1,
                  viewGeneration: 1,
                  storeId: 'store',
                  session: { id: 's', workspaceId: 'workspace' },
                } as NativeSelection
              }
            />
          )}
          loading={false}
          connected
          connectionLabel=""
          actions={{}}
          composer={{ draft, onChange: setDraft, active: false, stopping: false, disabled: false }}
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          renderTurnDiff={(turnId, owner) => <NativeTurnDiff turnId={turnId} owner={owner} />}
        />
      </TurnDiffSource>
    </div>
  );
}
