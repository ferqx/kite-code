import {
  initialTrajectoryViewState,
  MessageContent,
  SessionPage,
  TrajectoryPanel,
} from '@kite-ai/ui/desktop';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NativeBrowserPane } from '../src/native-browser-pane';
import {
  closeNativeBrowserTab,
  nativeBrowserDisplayHint,
  restoreNativeBrowserDraft,
} from '../src/native-browser-session';
import { NativeWindowFrame } from '../src/native-window-frame';
import '../src/native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';

let mountedReaders = 0;
let closedReaders = 0;
const noop = () => {};
function Changes() {
  useEffect(() => {
    mountedReaders++;
    return () => {
      closedReaders++;
    };
  }, []);
  return <section aria-label="变更内容">暂无文件变更</section>;
}
declare global {
  interface Window {
    browserTabsFixture: {
      setScope(scope: string): void;
      draft(): string;
      readers(): { mounted: number; closed: number };
      holdNextClose(): void;
      failHeldClose(): boolean;
    };
  }
}
let holdClose = false;
let failClose: (() => void) | undefined;
function Fixture() {
  const [scope, setScope] = useState('session-a');
  // This isolated UI has no Core Caller. Each displayed Session owns a distinct
  // Root-local manual inventory; changing selection only withdraws its display.
  const draft = scope === 'session-a' ? 'a'.repeat(32) : 'b'.repeat(32);
  window.browserTabsFixture = {
    setScope,
    draft: () => draft,
    readers: () => ({ mounted: mountedReaders, closed: closedReaders }),
    holdNextClose: () => {
      holdClose = true;
    },
    failHeldClose: () => {
      if (!failClose) return false;
      failClose();
      failClose = undefined;
      return true;
    },
  };
  return (
    <SessionPage
      workspaces={[]}
      selected={scope}
      readingKey={scope}
      sessionLabel="会话标题"
      messages={[
        {
          id: 'reply-with-links',
          role: 'assistant',
          settled: true,
          finalReply: true,
          text: '- [Excalidraw](https://github.com/excalidraw/excalidraw)\n- [Stirling-PDF](https://github.com/Stirling-Tools/Stirling-PDF)\n\n[跳转](#目标)\n\n## 目标\n\n链接后保留的回复。',
        },
      ]}
      loading={false}
      connected
      connectionLabel=""
      actions={{}}
      renderMessageContent={(message) => <MessageContent text={message.text} />}
      renderBrowser={(props) => (
        <NativeBrowserPane
          {...props}
          draft={draft}
          initialHint={nativeBrowserDisplayHint(props.id, undefined, draft)}
        />
      )}
      closeBrowser={(id) => {
        if (!holdClose) return closeNativeBrowserTab(id, draft);
        holdClose = false;
        return new Promise<void>((_resolve, reject) => {
          failClose = () => reject(Error('fixture_close_not_confirmed'));
        });
      }}
      restoreBrowser={() => restoreNativeBrowserDraft(draft)}
      browserRestoreKey={draft}
      fileChangesContent={<Changes />}
      renderTrajectory={({ closeButton }) => (
        <TrajectoryPanel
          closeButton={closeButton}
          state={initialTrajectoryViewState()}
          onStateChange={noop}
          events={[]}
          projection={null}
          integrity={{ facts: 'complete', identityConfidence: 'verified_origin', reasons: [] }}
          mode="history"
          playing={false}
          exhausted
          onSeek={noop}
          onStep={noop}
          onPlay={noop}
          onPause={noop}
          onReturnToLatest={noop}
        />
      )}
    />
  );
}
createRoot(document.getElementById('root')!).render(
  <NativeWindowFrame>
    <Fixture />
  </NativeWindowFrame>,
);
