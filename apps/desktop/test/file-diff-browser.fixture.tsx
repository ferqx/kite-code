// Isolated synthetic bridge only; never imported by ordinary Native entrypoints.
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BackgroundExecutions } from '../../../packages/ui/src/desktop/BackgroundExecutions';
import { SessionPage } from '../../../packages/ui/src/desktop/SessionPage';
import { SessionSummaryOverview } from '../../../packages/ui/src/desktop/SessionSummaryOverview';
import { ToolActivity } from '../../../packages/ui/src/desktop/ToolActivity';
import type { NativeFileChangeDetail } from '../src/file-changes-bridge';
import type { NativeBridge, NativeResult, NativeSelection } from '../src/native-bridge';
import { NativeDisplayCache } from '../src/native-display-cache';
import { NativeOperationDiff, NativeOutputFile } from '../src/native-file-changes';
import {
  NativeWorkspaceChanges,
  NativeWorkspaceChangesPreview,
  useNativeWorkspaceChangeObservation,
  workspaceChangeSummary,
} from '../src/native-workspace-changes';
import '../src/native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';

const events: string[] = [];
let largeStatsRevision = 0;
const sessionIds = new Map<number, string>();
const switchTarget = 'switch-target';
const targetTotals = { added: 9, removed: 2 };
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
  ...Array.from({ length: 98 }, (_, index) => ({
    id: (index + 100).toString(16).padStart(40, '0'),
    subject: `Earlier change ${index + 1}`,
    author: 'Kite Fixture',
    timestamp: 1795785599000 - index * 1000,
  })),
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
      request.method === 'workspaceChanges.lineStats' ||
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
      if (request.method === 'workspaceChanges.lineStats') {
        const revision = largeStatsRevision++;
        return {
          kind: 'workspaceChanges.lineStats',
          readId: request.readId,
          lineCounts: {
            [`branch-${request.readId}`]: { added: 42, removed: 13 },
            [`large-6272-${request.readId}`]: { added: 100 + revision, removed: 20 },
          },
          lineTotals: { added: 1234567 + revision, removed: 98765 },
        };
      }
      const comparison = request.review?.comparison ?? { kind: 'worktree' };
      const moreHistory = (request.review?.historyLimit ?? 100) > 100;
      const largeComparison =
        comparison.kind === 'branch' && comparison.ref === 'refs/remotes/origin/feature-39';
      const sessionId = sessionIds.get(request.viewSelection) ?? `s${request.viewSelection}`;
      const target = sessionId === switchTarget;
      const targetEntries = target
        ? [
            {
              changeId: `git-target-${request.readId}`,
              path: 'target-only.txt',
              indexStatus: 'M',
              worktreeStatus: 'M',
              untracked: false,
              lineCounts: targetTotals,
            },
          ]
        : undefined;
      return {
        kind: 'workspaceChanges.page',
        readId: request.readId,
        scope: {
          generation: 1,
          viewSelection: request.viewSelection,
          storeId: 'store',
          sessionId,
          workspaceId: 'workspace',
        },
        repository: true,
        repositoryIdentity: target ? 'target-repository' : 'repository',
        executionRootUri: target ? 'file:///target-repo' : 'file:///repo',
        executionRootRevision: `root-${sessionId}`,
        truncated: false,
        ...(largeComparison && { totalCount: 6274, lineStatsPending: true }),
        lineTotals: largeComparison
          ? undefined
          : comparison.kind === 'worktree'
            ? target
              ? targetTotals
              : { added: 1836349, removed: 433759 }
            : comparison.kind === 'branch'
              ? { added: 42, removed: 13 }
              : { added: 1, removed: 1 },
        review: {
          comparison,
          branches: [
            { ref: 'refs/heads/main', name: 'main' },
            ...Array.from({ length: 40 }, (_, index) => ({
              ref: `refs/remotes/origin/feature-${index + 1}`,
              name: `origin/feature-${index + 1}`,
            })),
          ],
          commits: moreHistory ? commitHistory : commitHistory.slice(0, 100),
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
                  lineCounts: largeComparison
                    ? undefined
                    : comparison.kind === 'branch'
                      ? { added: 42, removed: 13 }
                      : { added: 1, removed: 1 },
                },
                ...(largeComparison
                  ? Array.from({ length: 6273 }, (_, index) => ({
                      changeId: `large-${index}-${request.readId}`,
                      path: `large/file-${index}.txt`,
                      indexStatus: ' ',
                      worktreeStatus: ' ',
                      untracked: false,
                      comparisonStatus: 'M',
                    }))
                  : []),
              ]
            : (targetEntries ?? [
                {
                  changeId: `git-${request.viewSelection}-${request.readId}`,
                  path: 'src/example.ts',
                  indexStatus: 'M',
                  worktreeStatus: 'M',
                  untracked: false,
                  lineCounts: { added: 1836348, removed: 433759 },
                },
                {
                  changeId: `new-${request.viewSelection}-${request.readId}`,
                  path: 'new.txt',
                  indexStatus: '?',
                  worktreeStatus: '?',
                  untracked: true,
                  lineCounts: { added: 1, removed: 0 },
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
              ]),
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
    [selected, setSelected] = useState({ view: 1, sessionId: 's1' }),
    [operationRevision, setOperationRevision] = useState(0),
    [withSummary, setWithSummary] = useState(false),
    [changesVisible, setChangesVisible] = useState(false),
    [switching, setSwitching] = useState(false),
    [draft, setDraft] = useState('Unsent original draft');
  const { view: selection, sessionId } = selected;
  sessionIds.set(selection, sessionId);
  const target = sessionId === switchTarget;
  const nativeSelection = {
    viewSelection: selection,
    viewGeneration: selection,
    storeId: 'store',
    session: { id: sessionId, workspaceId: 'workspace' },
  } as NativeSelection;
  const workspaceGit = {
    executionRootUri: target ? 'file:///target-repo' : 'file:///repo',
    executionRootRevision: `root-${sessionId}`,
    repository: true,
    count: target ? 1 : 77,
    truncated: false,
    lineTotals: target ? targetTotals : { added: 1836349, removed: 433759 },
  };
  const observation = useNativeWorkspaceChangeObservation({
    bridge,
    generation: 1,
    selection: switching ? undefined : nativeSelection,
    preview: switching ? { storeId: 'store', workspaceId: 'workspace', sessionId } : undefined,
    enabled: withSummary && changesVisible && !switching,
    verifiedRoot: workspaceGit,
  });
  Object.assign(window, {
    fileDiffFixture: {
      release(method: string, fail = false) {
        const index = pending.findIndex((item) => item.method === method);
        if (index < 0) throw Error(`No pending ${method}`);
        pending.splice(index, 1)[0]!.release(fail);
      },
      switchSession(nextSession?: string, hold = false) {
        setSelected(({ view }) => ({ view: view + 1, sessionId: nextSession ?? `s${view + 1}` }));
        setExpanded(false);
        setSwitching(hold);
      },
      finishSwitch: () => setSwitching(false),
      nextOperation() {
        setOperationRevision((value) => value + 1);
      },
      enableSummary: () => setWithSummary(true),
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
    <div
      className="kite-client dark"
      data-theme="dark"
      data-fixture-session={sessionId}
      style={{ height: '100vh' }}
    >
      <SessionPage
        workspaces={[]}
        readingKey={`fixture-${selection}`}
        tabsScopeKey={`fixture-${sessionId}`}
        sessionLabel="Native file diff · isolated components"
        loading={switching}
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
        environmentInformation={
          withSummary
            ? (openChanges, closeButton) => (
                <BackgroundExecutions
                  id="session-environment-information"
                  currentOnly
                  executions={[]}
                  closeButton={closeButton}
                  overview={
                    <SessionSummaryOverview
                      {...workspaceChangeSummary(observation, workspaceGit, changesVisible)}
                      onOpenChanges={openChanges}
                    />
                  }
                />
              )
            : undefined
        }
        onWorkspaceChangesVisibilityChange={setChangesVisible}
        fileChangesPreview={switching}
        fileChangesContent={(closeButton) =>
          switching ? (
            <NativeWorkspaceChangesPreview
              bridge={bridge}
              generation={1}
              observation={observation}
              closeButton={closeButton}
            />
          ) : (
            <NativeWorkspaceChanges
              bridge={bridge}
              closeButton={closeButton}
              generation={1}
              selection={nativeSelection}
              observation={withSummary ? observation : undefined}
            />
          )
        }
      />
    </div>
  );
}
declare global {
  interface Window {
    fileDiffFixture: {
      release(method: string, fail?: boolean): void;
      switchSession(sessionId?: string, hold?: boolean): void;
      finishSwitch(): void;
      nextOperation(): void;
      enableSummary(): void;
      copiedText(): string;
      snapshot(): { events: string[]; pending: string[]; selection: number };
    };
  }
}
createRoot(document.getElementById('root')!).render(<App />);
