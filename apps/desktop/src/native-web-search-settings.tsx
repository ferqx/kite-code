import { NativeSettingsHeading } from './native-settings-heading';
import './native-web-search-settings.css';
import { Button } from '@kite-ai/ui/desktop';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsSelect } from './native-settings-select';
import { nativeSearchSettingsPort } from './native-web-search-bridge';
import type { SearchView, WebSearchSettingsPort } from './web-search-settings-model';

type SettingsPort = Pick<WebSearchSettingsPort, 'read' | 'save'>;
export function NativeBoundWebSearchSettings({
  bridge,
  generation,
  storeId,
  sessionId,
  onManageProviders,
  onWritingChange,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  storeId: string;
  sessionId?: string;
  onManageProviders: () => void;
  onWritingChange: (pending: boolean) => void;
}) {
  const port = useMemo(
    () => nativeSearchSettingsPort(bridge, { generation, expectedStoreId: storeId }, sessionId),
    [bridge, generation, storeId, sessionId],
  );
  return (
    <NativeWebSearchSettings
      key={JSON.stringify([generation, storeId, sessionId])}
      port={port}
      onManageProviders={onManageProviders}
      onWritingChange={onWritingChange}
    />
  );
}

const automatic = { value: 'auto', label: '自动' };
function selection(facts: SearchView) {
  const { draft, bindingChoices } = facts;
  if (draft.mode === 'disabled') return 'disabled';
  if (draft.mode === 'auto') return 'auto';
  return bindingChoices?.some((choice) => choice.id === draft.providerId)
    ? draft.providerId!
    : 'unavailable';
}

function selectionHint(facts: SearchView, value: string) {
  if (value === 'disabled') return '网页搜索已关闭。';
  if (!facts.bindingChoices) return '当前服务仅支持查看搜索设置。';
  if (value === 'unavailable') return '原绑定已不可用。请选择自动或重新绑定。';
  if (value !== 'auto') return '所有会话的新任务都用此提供商搜索，只发送搜索词。';
  return facts.bindingChoices.length
    ? '按会话模型自动选择，或为所有会话手动绑定一个提供商。'
    : '暂无可手动绑定的提供商。请先配置支持网页搜索的连接。';
}

export function NativeWebSearchSettings({
  port,
  onManageProviders,
  onWritingChange,
}: {
  port: SettingsPort;
  onManageProviders?: () => void;
  onWritingChange?: (pending: boolean) => void;
}) {
  const field = useId();
  const [facts, setFacts] = useState<SearchView>();
  const [saving, setSaving] = useState<string>();
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const pending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const read = useCallback(async () => {
    if (pending.current) return;
    const token = ++epoch.current;
    pending.current = true;
    setError('');
    try {
      const view = await port.read();
      if (token === epoch.current) setFacts(view);
    } catch {
      if (token === epoch.current) setError('暂时无法读取搜索提供商。');
    } finally {
      if (token === epoch.current) pending.current = false;
    }
  }, [port]);
  useEffect(() => {
    void read();
    return () => {
      epoch.current++;
      pending.current = false;
    };
  }, [read]);

  const current = facts && selection(facts);
  const value = saving ?? current ?? 'loading';
  const options = [
    automatic,
    ...(facts?.bindingChoices ?? []).map(({ id, name }) => ({ value: id, label: name })),
  ];
  const editable =
    facts?.canWrite &&
    facts.bindingChoices !== undefined &&
    (options.length > 1 || current !== 'auto');
  useLayoutEffect(() => {
    if (saving || !facts || !restoreFocus.current) return;
    restoreFocus.current = false;
    const node = trigger.current;
    if (
      node &&
      (document.activeElement === document.body ||
        document.activeElement === node.closest('[role="dialog"]'))
    )
      node.focus({ preventScroll: true });
  }, [saving, facts]);
  useLayoutEffect(() => {
    if (!saving) return;
    onWritingChange?.(true);
    return () => onWritingChange?.(false);
  }, [saving, onWritingChange]);
  async function save(next: string) {
    if (
      !facts ||
      !editable ||
      pending.current ||
      next === current ||
      !options.some((option) => option.value === next)
    )
      return;
    const token = ++epoch.current;
    pending.current = true;
    restoreFocus.current = true;
    setSaving(next);
    setError('');
    try {
      const updated = await port.save(
        facts.revision,
        next === 'auto'
          ? { mode: 'auto', providers: [] }
          : { mode: 'provider', providerId: next, providers: [] },
        [],
      );
      if (token !== epoch.current) return;
      setFacts(updated);
      if (selection(updated) !== next) setError('配置已更改，请核对当前选择。');
    } catch {
      if (token !== epoch.current) return;
      // Reconcile a lost acknowledgement or stale read set without repeating the write.
      const latest = await port.read().catch(() => undefined);
      if (token !== epoch.current) return;
      setFacts(latest);
      if (!latest) setError('无法确认保存结果，请重新读取。');
      else if (selection(latest) !== next) setError('未能保存搜索提供商，请重新选择。');
    } finally {
      if (token === epoch.current) {
        pending.current = false;
        setSaving(undefined);
      }
    }
  }
  const busy = !!saving || (!facts && !error);
  const placeholder = value === 'disabled' ? '已关闭' : value === 'unavailable' ? '绑定不可用' : '';
  return (
    <section
      className="general-settings web-search-preferences"
      aria-label="网页搜索设置"
      aria-busy={busy}
    >
      <NativeSettingsHeading
        title="网页搜索"
        actions={
          onManageProviders && (
            <Button
              type="button"
              variant="ghost"
              className="search-manage"
              onClick={onManageProviders}
            >
              管理提供商
              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
                <path
                  d="m6 4 4 4-4 4"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </Button>
          )
        }
      />
      <div className="settings-row">
        <span>
          <label htmlFor={field}>
            <strong>搜索提供商</strong>
          </label>
          <small id={`${field}-hint`} role={error ? 'alert' : undefined}>
            {error || (facts ? selectionHint(facts, value) : null)}
          </small>
        </span>
        {!facts && error ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              restoreFocus.current = true;
              void read();
            }}
          >
            重新读取
          </Button>
        ) : (
          <NativeSettingsSelect
            ref={trigger}
            id={field}
            aria-label="搜索提供商"
            aria-describedby={`${field}-hint`}
            className="search-provider-trigger"
            contentClassName="search-provider-menu"
            disabled={busy || !editable}
            value={options.some((option) => option.value === value) ? value : ''}
            placeholder={placeholder}
            options={options}
            onValueChange={(next) => void save(next)}
          />
        )}
      </div>
    </section>
  );
}
