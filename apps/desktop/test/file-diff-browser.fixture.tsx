// Isolated synthetic bridge only; never imported by ordinary Native entrypoints.
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SessionPage } from '../../../packages/ui/src/desktop/SessionPage';
import { ToolActivity } from '../../../packages/ui/src/desktop/ToolActivity';
import type { NativeFileChangeDetail } from '../src/file-changes-bridge';
import type { NativeBridge, NativeResult, NativeSelection } from '../src/native-bridge';
import { NativeDisplayCache } from '../src/native-display-cache';
import { NativeOperationDiff, NativeOutputFile } from '../src/native-file-changes';
import { NativeWorkspaceChanges } from '../src/native-workspace-changes';
import '../src/native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';

const events: string[] = [];
const pending: { method: string; release: (fail?: boolean) => void }[] = [];
const patch = [
  'Line diff (bounded alignment; unchanged gaps omitted)',
  '1262  const original = true;',
  '1263 -const status = "old operation";',
  '1263 +const status = "new operation";',
  `1264 +${'x'.repeat(10000)}`,
  '... unchanged lines omitted ...',
  ...Array.from({ length: 1000 }, (_, i) => `${1524 + i} +synthetic line ${i}`),
].join('\n');
const workspacePatch = [
  'diff --git a/src/example.ts b/src/example.ts',
  'index 89bd4e2..c6e01e9 100644',
  '--- a/src/example.ts',
  '+++ b/src/example.ts',
  '@@ -1,31 +1,31 @@',
  ...Array.from({ length: 15 }, (_, i) => ` const retained${i} = ${i};`),
  '-const value = "before";',
  '+const value = "CURRENT WORKSPACE ONLY";',
  ...Array.from({ length: 15 }, (_, i) => ` const tail${i} = ${i};`),
  '@@ -410 +410 @@',
  `-const prior = "${'keep both versions readable '.repeat(10)}";`,
  `+const next = "${'长行仍在各自的栏内换行 '.repeat(10)}";`,
].join('\n');
const commitHistory = [
  {
    id: '1'.repeat(40),
    subject: 'Refine workspace review',
    author: 'Kite Fixture',
    timestamp: 1795872000000,
  },
  {
    id: '2'.repeat(40),
    subject: 'Add workspace reader',
    author: 'Kite Fixture',
    timestamp: 1795785600000,
  },
  {
    id: '3'.repeat(40),
    subject: 'Initial commit',
    author: 'Kite Fixture',
    timestamp: 1795699200000,
  },
];
const bridge: NativeBridge = {
  watch: () => () => {},
  async request(request): Promise<NativeResult> {
    events.push(request.method + ('view' in request ? `:${request.view}` : ''));
    if (
      request.method === 'fileChanges.detail' ||
      request.method === 'workspaceChanges.list' ||
      request.method === 'workspaceChanges.detail'
    ) {
      await new Promise<void>((resolve, reject) =>
        pending.push({
          method: request.method,
          release: (fail) => (fail ? reject(Error('synthetic failure')) : resolve()),
        }),
      );
      if (request.method === 'fileChanges.detail')
        return {
          kind: 'fileChanges.detail',
          changeId: request.changeId,
          text: request.view === 'snapshot' ? 'ORIGINAL HISTORICAL SNAPSHOT' : patch,
          snapshot: request.view === 'snapshot',
        };
      if (request.method === 'workspaceChanges.detail')
        return {
          kind: 'workspaceChanges.detail',
          changeId: request.changeId,
          readId: request.readId,
          text: request.changeId.startsWith('new-')
            ? '@@ -0,0 +1 @@\n+NEW FILE CONTENT'
            : request.changeId.startsWith('branch-')
              ? '@@ -1 +1 @@\n-BASE BRANCH\n+BRANCH COMPARISON'
              : request.changeId.startsWith('commit-')
                ? '@@ -1 +1 @@\n-FIRST PARENT\n+SELECTED COMMIT'
                : workspacePatch,
          truncated: false,
        };
      const comparison = request.review?.comparison ?? { kind: 'worktree' };
      const moreHistory = (request.review?.historyLimit ?? 100) > 100;
      return {
        kind: 'workspaceChanges.page',
        readId: request.readId,
        scope: {
          generation: 1,
          viewSelection: request.viewSelection,
          storeId: 'store',
          sessionId: `s${request.viewSelection}`,
          workspaceId: 'workspace',
        },
        repository: true,
        truncated: false,
        review: {
          comparison,
          branches: [
            { ref: 'refs/heads/main', name: 'main' },
            ...Array.from({ length: 40 }, (_, index) => ({
              ref: `refs/remotes/origin/feature-${index + 1}`,
              name: `origin/feature-${index + 1}`,
            })),
          ],
          commits: moreHistory ? commitHistory : commitHistory.slice(0, 2),
          historyHasMore: !moreHistory,
          historyTruncated: false,
          branchesTruncated: false,
        },
        entries:
          comparison.kind !== 'worktree'
            ? [
                {
                  changeId: `${comparison.kind}-${request.readId}`,
                  path: 'src/example.ts',
                  indexStatus: ' ',
                  worktreeStatus: ' ',
                  untracked: false,
                  comparisonStatus: 'M',
                },
              ]
            : [
                {
                  changeId: `git-${request.viewSelection}-${request.readId}`,
                  path: 'src/example.ts',
                  indexStatus: 'M',
                  worktreeStatus: 'M',
                  untracked: false,
                },
                {
                  changeId: `new-${request.viewSelection}-${request.readId}`,
                  path: 'new.txt',
                  indexStatus: '?',
                  worktreeStatus: '?',
                  untracked: true,
                },
                ...[
                  'src/components/WorkspaceFileList.tsx',
                  'src/components/WorkspaceFileRow.tsx',
                  'src/styles/workspace.css',
                  'src/styles/tokens.css',
                  'docs/notes/workspace-diff-behavior.md',
                  'test/fixtures/example-repository/config.json',
                  'test/workspace-refresh.test.ts',
                  'Dockerfile',
                  'bun.lock',
                  '.gitignore',
                  '.config/graphqlrc.json',
                  '.github/workflows/ci.yml',
                  'notes/roadmap.pdf',
                  'src/types.d.ts',
                  'scripts/release.go',
                  'src/backend.rs',
                  'photo.png',
                  'archive.zip',
                  'unknown.kite-fixture',
                  ...Array.from({ length: 56 }, (_, index) => `fixtures/file-${index}.ts`),
                ].map((path, index) => ({
                  changeId: `other-${index}-${request.readId}`,
                  path,
                  indexStatus: index === 0 ? 'A' : ' ',
                  worktreeStatus: index === 6 ? 'D' : 'M',
                  untracked: false,
                })),
              ],
      };
    }
    return null;
  },
};
const entry = {
  changeId: 'operation',
  messageId: 'message',
  path: 'src/example.ts',
  preview: 'available' as const,
  openable: false,
  operation: 'edit' as const,
  snapshot: true,
  diff: true,
  diffCounts: { added: 396, removed: 1 },
};
function App() {
  const operationDiffs = useRef(new NativeDisplayCache<NativeFileChangeDetail>());
  const copied = useRef('');
  const [expanded, setExpanded] = useState(false),
    [selection, setSelection] = useState(1),
    [operationRevision, setOperationRevision] = useState(0),
    [draft, setDraft] = useState('Unsent original draft');
  Object.assign(window, {
    fileDiffFixture: {
      release(method: string, fail = false) {
        const index = pending.findIndex((item) => item.method === method);
        if (index < 0) throw Error(`No pending ${method}`);
        pending.splice(index, 1)[0]!.release(fail);
      },
      switchSession() {
        setSelection((v) => v + 1);
        setExpanded(false);
      },
      nextOperation() {
        setOperationRevision((value) => value + 1);
      },
      copiedText: () => copied.current,
      snapshot() {
        return {
          events: [...events],
          pending: pending.map((item) => item.method),
          selection,
        };
      },
    },
  });
  return (
    <div className="kite-client dark" data-theme="dark" style={{ height: '100vh' }}>
      <SessionPage
        workspaces={[]}
        readingKey={`fixture-${selection}`}
        tabsScopeKey={`fixture-${selection}`}
        sessionLabel="Native file diff · isolated components"
        loading={false}
        connected
        connectionLabel=""
        actions={{}}
        writeClipboardText={async (text) => {
          copied.current = text;
        }}
        messages={[
          {
            id: 'operation-fixture',
            role: 'assistant',
            text: 'Original conversation',
            settled: true,
          },
        ]}
        renderMessage={() => (
          <div data-operation-fixture>
            <ToolActivity
              messages={[
                {
                  id: 'message',
                  role: 'tool',
                  toolName: 'edit_file',
                  text: '',
                  changedFile: 'src/example.ts',
                  changeConfirmed: true,
                  fileDiffCounts: entry.diffCounts,
                  status: 'completed',
                  settled: true,
                },
              ]}
              expanded={expanded}
              onToggle={setExpanded}
              openFile={(path) => {
                events.push(`editor:${path}`);
              }}
              renderChildren={() => null}
              renderFileChange={(_message, open, openFile) => (
                <NativeOperationDiff
                  key={`${selection}-${operationRevision}`}
                  bridge={bridge}
                  generation={1}
                  entry={{ ...entry, changeId: `operation-${selection}-${operationRevision}` }}
                  editor="vscode"
                  open={open}
                  openFile={openFile}
                  cache={operationDiffs.current}
                />
              )}
            />
            <NativeOutputFile
              key={selection}
              bridge={bridge}
              generation={1}
              entry={entry}
              editor="vscode"
            />
          </div>
        )}
        composer={{ draft, onChange: setDraft, active: false, stopping: false, disabled: false }}
        renderBrowser={() => null}
        fileChangesContent={(closeButton) => (
          <NativeWorkspaceChanges
            bridge={bridge}
            closeButton={closeButton}
            generation={1}
            selection={
              {
                viewSelection: selection,
                viewGeneration: selection,
                storeId: 'store',
                session: { id: `s${selection}`, workspaceId: 'workspace' },
              } as NativeSelection
            }
          />
        )}
      />
    </div>
  );
}
declare global {
  interface Window {
    fileDiffFixture: {
      release(method: string, fail?: boolean): void;
      switchSession(): void;
      nextOperation(): void;
      copiedText(): string;
      snapshot(): { events: string[]; pending: string[]; selection: number };
    };
  }
}
createRoot(document.getElementById('root')!).render(<App />);
