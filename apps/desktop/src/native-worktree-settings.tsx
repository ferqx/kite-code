import { Button, ButtonSpinner, Input, useErrorFeedback } from '@kite-ai/ui/desktop';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { NativeSettingsRequestPort, NativeWorktreeSettingsFacts } from './native-bridge';

export function NativeWorktreeSettings({
  bridge,
  generation,
  storeId,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const observation = useRef<AbortController | null>(null);
  const requestPending = useRef(false);
  const [facts, setFacts] = useState<NativeWorktreeSettingsFacts>();
  const [draft, setDraft] = useState<string | null>(null);
  const [activity, setActivity] = useState<'read' | 'pick' | 'save' | undefined>('read');
  const busy = activity !== undefined;
  const saving = activity === 'save';
  const [needsRead, setNeedsRead] = useState(false);
  const [error, setError] = useState('');
  const reportError = useErrorFeedback();

  const request = useCallback(
    async (directory?: string | null) => {
      const result = await bridge.request(
        directory === undefined
          ? { method: 'settings.general.worktree.read', generation }
          : { method: 'settings.general.worktree.save', generation, directory },
      );
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.general.worktree' ||
        !('customDirectory' in result) ||
        result.storeId !== storeId
      )
        throw Error('desktop_worktree_settings_unavailable');
      return result;
    },
    [bridge, generation, storeId],
  );

  const refresh = useCallback(() => {
    observation.current?.abort();
    const current = new AbortController();
    observation.current = current;
    setActivity('read');
    void request()
      .then((value) => {
        if (current.signal.aborted) return;
        setFacts(value);
        setNeedsRead(false);
      })
      .catch(() => {
        if (current.signal.aborted) return;
        setNeedsRead(true);
        reportError?.('无法读取工作树目录，请重新读取。');
      })
      .finally(() => {
        if (!current.signal.aborted) setActivity(undefined);
      });
  }, [reportError, request]);

  useEffect(() => {
    refresh();
    return () => observation.current?.abort();
  }, [refresh]);

  const saved = facts?.customDirectory ?? '';
  const defaultPlaceholder = facts?.defaultDirectory.replace(
    /^\/(?:.*\/)?\.kite-code\/worktrees$/su,
    '~/.kite-code/worktrees',
  );
  const value = draft ?? saved;
  async function pickDirectory() {
    const current = observation.current;
    if (!facts || needsRead || busy || requestPending.current || !current || current.signal.aborted)
      return;
    requestPending.current = true;
    setActivity('pick');
    try {
      const result = await bridge.request({ method: 'settings.general.worktree.pick', generation });
      if (current.signal.aborted) return;
      if (result === null) {
        browse.current?.focus();
        return;
      }
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.general.worktree.picked' ||
        !('directoryPath' in result)
      )
        throw Error('desktop_worktree_directory_picker_unavailable');
      setDraft(result.directoryPath);
      setError('');
      input.current?.focus();
    } catch {
      if (current.signal.aborted) return;
      reportError?.('无法打开文件夹选择器，请重试或手动输入目录。');
      browse.current?.focus();
    } finally {
      requestPending.current = false;
      if (!current.signal.aborted) setActivity(undefined);
    }
  }

  async function save(directory: string | null) {
    const current = observation.current;
    if (!facts || needsRead || busy || requestPending.current || !current || current.signal.aborted)
      return;
    requestPending.current = true;
    setActivity('save');
    setError('');
    try {
      const updated = await request(directory);
      if (current.signal.aborted) return;
      setFacts(updated);
      setDraft(null);
    } catch (failure) {
      if (current.signal.aborted) return;
      if (failure instanceof Error && failure.message === 'desktop_worktree_directory_invalid') {
        setError('请选择可写的本机私有目录，或在已有目录下指定一个新目录。');
        input.current?.focus();
        return;
      }
      const updated = await request().catch(() => undefined);
      if (current.signal.aborted) return;
      if (updated) {
        setFacts(updated);
        if (updated.customDirectory === directory) {
          setDraft(null);
        } else if (updated.customDirectory === facts.customDirectory) {
          reportError?.('未能确认保存，已读取当前目录，可以重试。');
        } else {
          setDraft(null);
          reportError?.('未收到保存回执，已重新读取当前目录。');
        }
      } else {
        setNeedsRead(true);
        reportError?.('无法确认工作树目录是否已保存，请重新读取。');
      }
    } finally {
      requestPending.current = false;
      if (!current.signal.aborted) setActivity(undefined);
    }
  }

  return (
    <form
      className="settings-row settings-worktree-row"
      aria-labelledby={`${id}-label`}
      aria-busy={busy || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void save(value.trim() || null);
      }}
    >
      <span>
        <label id={`${id}-label`} htmlFor={id}>
          <strong>默认工作树目录</strong>
        </label>
        <small id={`${id}-hint`}>用于新对话创建工作树。留空并保存会使用默认目录。</small>
      </span>
      <div className="settings-worktree-controls">
        <div className="settings-worktree-field">
          <Input
            ref={input}
            id={id}
            name="directory"
            value={value}
            placeholder={defaultPlaceholder}
            maxLength={4096}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={busy || needsRead}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
            onChange={(event) => {
              setDraft(event.target.value);
              setError('');
            }}
          />
          <Button
            ref={browse}
            type="button"
            variant="outline"
            className="aria-disabled:opacity-50"
            disabled={!facts || needsRead}
            aria-disabled={busy || undefined}
            aria-haspopup="dialog"
            onClick={() => void pickDirectory()}
          >
            浏览
          </Button>
        </div>
        {needsRead ? (
          <Button type="button" disabled={busy} onClick={refresh}>
            重新读取
          </Button>
        ) : (
          <Button
            type="submit"
            aria-busy={saving || undefined}
            disabled={busy || value.trim() === saved}
          >
            <ButtonSpinner active={saving} />
            保存
          </Button>
        )}
      </div>
      {error && (
        <p id={`${id}-error`} className="text-destructive" role="status">
          {error}
        </p>
      )}
    </form>
  );
}
