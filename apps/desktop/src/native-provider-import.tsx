import { Button, Input } from '@kite-ai/ui/desktop';
import { type RefObject, useRef, useState } from 'react';

/** Discovery is additive. A checkbox only changes the unsaved IDs, never an existing route. */
export function NativeProviderImport({
  names,
  existing,
  selected,
  onChange,
  disabled,
  listRef,
}: {
  names: readonly string[];
  existing: readonly string[];
  selected: ReadonlySet<string>;
  onChange: (ids: string[]) => void;
  disabled: boolean;
  listRef: RefObject<HTMLUListElement | null>;
}) {
  const [filter, setFilter] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const prior = new Set(existing);
  const needle = filter.trim().toLocaleLowerCase();
  const matches = names.filter((name) => name.toLocaleLowerCase().includes(needle));
  const candidates = matches.filter((name) => !prior.has(name));
  const allSelected = candidates.length > 0 && candidates.every((name) => selected.has(name));
  const apply = (items: readonly string[], checked: boolean) => {
    const next = new Set(selected);
    for (const name of items) {
      if (prior.has(name)) continue;
      if (checked) next.add(name);
      else next.delete(name);
    }
    onChange([...next]);
  };
  return (
    <div className="provider-import">
      <div className="provider-import-toolbar">
        <span role="status">获取到 {names.length} 个模型</span>
        <Input
          ref={search}
          type="search"
          aria-label="筛选服务商模型目录"
          placeholder="筛选模型 ID"
          value={filter}
          onInput={(event) => {
            setFilter(event.currentTarget.value);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
          }}
        />
        <Button
          className="provider-button"
          type="button"
          variant="ghost"
          disabled={disabled || !candidates.length}
          onClick={() => apply(candidates, !allSelected)}
        >
          {allSelected ? '取消全选' : needle ? '全选匹配项' : '全选'}
        </Button>
      </div>
      <ul ref={listRef} className="provider-model-directory" aria-label="服务商模型目录">
        {matches.map((model) => (
          <li key={model}>
            <label className="provider-model-directory-row">
              <input
                type="checkbox"
                checked={prior.has(model) || selected.has(model)}
                disabled={disabled || prior.has(model)}
                onChange={(event) => apply([model], event.currentTarget.checked)}
              />
              <span>{model}</span>
              {prior.has(model) && <small>已添加</small>}
            </label>
          </li>
        ))}
        {!matches.length && (
          <li className="provider-no-results">
            没有匹配的模型
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setFilter('');
                search.current?.focus();
              }}
            >
              清空筛选
            </Button>
          </li>
        )}
      </ul>
    </div>
  );
}
