import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  NativeButton,
  PluginIdentity,
  SettingsActionIcon,
  Spinner,
} from '@kite-ai/ui/desktop';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import {
  compatibilityLabels,
  type Entry,
  entryName,
  isMarketplaceResult,
  marketplaceError,
  optionReasons,
  type Scope,
} from './native-marketplace-catalogue';
import {
  checkPluginRegistration,
  pluginComponentIssueLabel,
  pluginError,
} from './native-plugin-catalogue';
import { StorefrontIcon } from './native-plugin-storefront';
import type {
  NativeInstalledPlugin,
  NativeMarketplaceComponent,
  NativeMarketplaceResult,
  NativePluginInspection,
} from './plugin-bridge';

export function MarketplaceCard({
  entry,
  summary,
  installed,
  removing,
  removeDisabled,
  status,
  busy,
  installLabel,
  installDisabled,
  onOpen,
  onInstall,
  onRemove,
  onTrial,
}: {
  entry: Entry;
  summary: string;
  installed: boolean;
  removing: boolean;
  removeDisabled: boolean;
  status?: string;
  busy: boolean;
  installLabel: string;
  installDisabled: boolean;
  onOpen(trigger: HTMLButtonElement): void;
  onInstall(trigger: HTMLButtonElement): void;
  onRemove?(): void;
  onTrial?(): void;
}) {
  const detailButton = useRef<HTMLButtonElement>(null);
  const restoreDetailFocus = useRef(false);
  const name = entryName(entry);
  const componentSummary = [
    entry.componentTypes
      ?.filter((type) => type !== 'extension')
      .map((type) => (type === 'mcp' ? 'MCP' : '技能'))
      .join(' + '),
    entry.compatibility === 'unsupported' ? compatibilityLabels.unsupported : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="kite-marketplace-card" data-marketplace-entry={entry.id}>
      <NativeButton
        ref={detailButton}
        type="button"
        className="kite-marketplace-card-entry"
        aria-label={`查看 ${name} 详情`}
        aria-haspopup="dialog"
        aria-description={removing ? '正在卸载' : (status ?? (installed ? '已安装' : undefined))}
        aria-disabled={removing || undefined}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <PluginIdentity id={entry.id} name={name} />
        <span className="kite-marketplace-card-copy">
          <strong title={name}>{name}</strong>
          <span className="kite-marketplace-description" title={summary}>
            {summary}
          </span>
          {componentSummary && (
            <span className="kite-marketplace-card-meta">{componentSummary}</span>
          )}
        </span>
      </NativeButton>
      <div className="kite-marketplace-card-actions">
        {onRemove ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${name} 更多操作`}
                aria-busy={removing || undefined}
                disabled={removing}
                title="更多操作"
              >
                {removing ? <Spinner size={14} /> : <SettingsActionIcon name="more" />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                if (!restoreDetailFocus.current) return;
                restoreDetailFocus.current = false;
                event.preventDefault();
                detailButton.current?.focus({ preventScroll: true });
              }}
            >
              <DropdownMenuItem disabled={!onTrial} onSelect={onTrial}>
                试用
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={removeDisabled}
                onSelect={() => {
                  restoreDetailFocus.current = true;
                  onRemove();
                }}
              >
                卸载
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`${installLabel} ${name}`}
            aria-haspopup="dialog"
            aria-busy={busy || undefined}
            disabled={installDisabled}
            onClick={(event) => onInstall(event.currentTarget)}
          >
            {installLabel}
          </Button>
        )}
      </div>
    </li>
  );
}

const componentLabels = {
  supported: '支持导入',
  unsupported: '不支持',
  configuration: '需配置',
  unknown: '待核对',
};

type ListedComponent = Omit<NativeMarketplaceComponent, 'status'> & {
  status?: NativeMarketplaceComponent['status'];
};

export function ComponentGroup({
  kind,
  components,
}: {
  kind: 'mcp' | 'skill';
  components: readonly (ListedComponent | string)[];
}) {
  if (!components.length) return null;
  return (
    <section className="kite-marketplace-component-group">
      <h4>
        {kind === 'mcp' ? 'MCP' : '技能'} <span>{components.length}</span>
      </h4>
      <ul>
        {components.map((item) => {
          const component: ListedComponent = typeof item === 'string' ? { name: item } : item;
          const reason =
            kind === 'mcp' &&
            component.reason &&
            (pluginComponentIssueLabel(component.reason) ??
              (Object.hasOwn(optionReasons, component.reason)
                ? optionReasons[component.reason]
                : undefined));
          return (
            <li key={component.name}>
              <StorefrontIcon kind={kind} />
              <div>
                <strong>{component.name}</strong>
                {(reason || component.description) && <p>{reason || component.description}</p>}
              </div>
              {kind === 'mcp' && (
                <small data-status={component.status ?? 'unknown'}>
                  {componentLabels[component.status ?? 'unknown']}
                </small>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type RepositoryCandidate = Pick<NativePluginInspection, 'source' | 'revision'>;

export function MarketplaceAddPlugin({
  bridge,
  scope,
  onClose,
  onInstalled,
  onSourceAdded,
  restoreFocus,
}: {
  bridge: NativeSettingsRequestPort;
  scope: Scope;
  onClose(): void;
  onInstalled(plugin: NativeInstalledPlugin): void;
  onSourceAdded(result: NativeMarketplaceResult): void;
  restoreFocus(): void;
}) {
  const [repository, setRepository] = useState('');
  const [ref, setRef] = useState('');
  const [gitMarket, setGitMarket] = useState(false);
  const [indexPath, setIndexPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: string; candidate?: RepositoryCandidate }>();
  const formId = useId();
  const addressInput = useRef<HTMLInputElement>(null);
  const flight = useRef(false);
  const active = useRef(false);
  const finish = useRef(onInstalled);
  finish.current = onInstalled;

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function verify(candidate: RepositoryCandidate, error?: unknown) {
    const result = await checkPluginRegistration(bridge, scope, candidate.source, {
      revision: candidate.revision,
      error,
    });
    if (!active.current) return;
    if (result.state === 'installed') finish.current(result.plugin);
    else
      setFeedback({
        error: result.message,
        candidate: result.state === 'unknown' ? candidate : undefined,
      });
  }

  async function add() {
    const address = repository.trim();
    const version = ref.trim();
    if (!address || flight.current) return;
    let candidate = feedback?.candidate;
    flight.current = true;
    setBusy(true);
    setFeedback(candidate ? { candidate } : undefined);
    try {
      if (candidate) {
        await verify(candidate);
        return;
      }
      if (gitMarket) {
        const index = indexPath.trim();
        const result = await bridge.request({
          method: 'settings.plugins.marketplace.add',
          ...scope,
          repository: address,
          ...(version ? { ref: version } : {}),
          ...(index ? { indexPath: index } : {}),
        });
        if (!active.current) return;
        if (!isMarketplaceResult(result)) throw Error('marketplace_result_unavailable');
        onSourceAdded(result);
        return;
      }
      const result = await bridge.request({
        method: 'settings.plugins.inspect',
        ...scope,
        repository: address,
        ...(version ? { ref: version } : {}),
      });
      if (!active.current) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.inspection' ||
        !('inspection' in result)
      )
        throw Error('plugin_inspection_unavailable');
      const { source, revision, inspectionId } = result.inspection;
      candidate = { source, revision };
      const registered = await bridge.request({
        method: 'settings.plugins.install',
        ...scope,
        inspectionId,
      });
      if (!active.current) return;
      const plugin =
        registered &&
        'kind' in registered &&
        registered.kind === 'settings.plugins.list' &&
        'plugins' in registered
          ? registered.plugins.find(
              (plugin) =>
                !plugin.marketplaceEntryId &&
                plugin.revision === revision &&
                plugin.source.toLowerCase() === source.toLowerCase(),
            )
          : undefined;
      if (!plugin) throw Error('plugin_result_unavailable');
      finish.current(plugin);
    } catch (cause) {
      if (!active.current) return;
      if (candidate) await verify(candidate, cause);
      else
        setFeedback({
          error: gitMarket
            ? marketplaceError(cause, '无法添加 Git 市场，请检查仓库地址和索引。')
            : pluginError(cause, 'inspect'),
        });
    } finally {
      flight.current = false;
      if (active.current) setBusy(false);
    }
  }

  const readOnly = busy || !!feedback?.candidate;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !flight.current) onClose();
      }}
    >
      <DialogContent
        className="kite-client native-management-dialog kite-marketplace-source-dialog max-w-md gap-3 border-border p-5"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          addressInput.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="m-0 font-medium">添加插件</DialogTitle>
          <DialogDescription className="m-0">
            {gitMarket ? (
              <>填写公开的 HTTPS Git 仓库地址。目录条目须指向符合 Agent Plugins 1.0 的插件。</>
            ) : (
              <>
                使用公开的 GitHub 仓库链接或「组织/仓库」。根目录须包含符合 Agent Plugins 1.0 的{' '}
                <code>plugin.json</code>。
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="kite-marketplace-source-form"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <div className="kite-marketplace-source-fields">
            <label htmlFor={`${formId}-kind`}>
              添加类型
              <select
                id={`${formId}-kind`}
                value={gitMarket ? 'market' : 'plugin'}
                onChange={(event) => {
                  setGitMarket(event.currentTarget.value === 'market');
                  setFeedback(undefined);
                }}
                disabled={readOnly}
              >
                <option value="plugin">插件</option>
                <option value="market">Git 市场</option>
              </select>
            </label>
            <label htmlFor={`${formId}-repository`}>
              仓库地址
              <Input
                id={`${formId}-repository`}
                ref={addressInput}
                value={repository}
                onChange={(event) => {
                  setRepository(event.currentTarget.value);
                  setFeedback(undefined);
                }}
                required
                maxLength={512}
                placeholder={gitMarket ? 'https://git.example.com/team/plugins' : '组织/仓库'}
                readOnly={readOnly}
              />
            </label>
            {gitMarket && (
              <label htmlFor={`${formId}-index`}>
                索引路径（可选）
                <Input
                  id={`${formId}-index`}
                  value={indexPath}
                  onChange={(event) => {
                    setIndexPath(event.currentTarget.value);
                    setFeedback(undefined);
                  }}
                  maxLength={512}
                  placeholder="marketplace.json"
                  readOnly={readOnly}
                />
              </label>
            )}
            {feedback?.error && (
              <p className="kite-marketplace-error" role="alert">
                {feedback.error}
              </p>
            )}
            <details className="kite-marketplace-source-options">
              <summary className="plugin-disclosure-row">
                指定版本（可选）
                <SettingsActionIcon name="expand" />
              </summary>
              <label htmlFor={`${formId}-ref`}>
                分支、标签或完整提交编号
                <Input
                  id={`${formId}-ref`}
                  value={ref}
                  onChange={(event) => {
                    setRef(event.currentTarget.value);
                    setFeedback(undefined);
                  }}
                  maxLength={256}
                  placeholder="留空使用默认分支"
                  readOnly={readOnly}
                />
              </label>
            </details>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                取消
              </Button>
            </DialogClose>
            <Button
              type="submit"
              className="primary relative"
              disabled={!repository.trim()}
              aria-disabled={busy || undefined}
              aria-busy={busy || undefined}
            >
              <span className={busy ? 'opacity-0' : undefined}>
                {feedback?.candidate ? '核对安装结果' : '添加'}
              </span>
              {busy && <Spinner className="absolute" aria-hidden="true" />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
