import { appCategoryLabels, type PluginApp, pluginApp, pluginPackage } from '@kite-ai/plugins';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  Spinner,
  Switch,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import type { useMarketCatalogue } from './native-plugin-catalogue';
import { catalogueText } from './native-plugin-display';
import type { PluginSession } from './native-plugin-mcp-settings';
import {
  PluginSkillBody,
  PluginToolPreview,
  PluginToolReader,
  type SkillReadRequest,
} from './native-plugin-reading';
import { CatalogueDetail, StoreIcon } from './native-plugin-storefront';
import type { NativeSettingsState } from './native-settings-bridge';
import { SkillMenu, TrySkill } from './native-skill-actions';
import type {
  NativeInstalledPlugin,
  NativePluginComponentToggle,
  NativePluginRemoteSkill,
  NativePluginTool,
  NativePluginToolsPage,
} from './plugin-bridge';

import '../../../packages/plugins/assets/styles/native-plugin-contents.css';

type Base = {
  bridge: NativeSettingsRequestPort;
  plugin?: NativeInstalledPlugin;
  app?: PluginApp;
  bundledVersion?: string;
  onComponentChange?(change: NativePluginComponentToggle): void;
  componentPending?: boolean;
  onTry?(draft: string): void;
  information?: { version?: string };
  session?: PluginSession;
  onAccountChange?(): void;
  scope: Pick<NativeSettingsState, 'generation' | 'storeId' | 'workspaceId'>;
};
type Service = NativeInstalledPlugin['mcp'][number];
type ServerScope = PluginSession & { pluginId: string; revision: string; serverId: string };
type AccountScope = Omit<ServerScope, 'workspaceId' | 'sessionId'>;

export function usePluginContentsState(
  plugin: NativeInstalledPlugin | undefined,
  session: PluginSession | undefined,
  catalogue: ReturnType<typeof useMarketCatalogue>,
) {
  const [reload, setReload] = useState(0);
  const [accountCheck, setAccountCheck] = useState(0);
  const context = JSON.stringify([
    session,
    plugin?.pluginId,
    plugin?.revision,
    plugin?.enabled,
    plugin?.account,
    plugin?.disabledComponents?.mcp,
    plugin?.mcp.map((server) => [server.serverId, server.ready, server.available]),
  ]);
  return {
    key: `${context}/${reload}`,
    accountCheck,
    onAccountChange: () => setAccountCheck((value) => value + 1),
    onConnectionChange(
      ready: boolean | undefined,
      serverId: string,
      opened = false,
      account = plugin?.account,
    ) {
      if (opened) setReload((value) => value + 1);
      if (plugin) catalogue.observeConnection(plugin, serverId, ready, account);
    },
  };
}

export function PluginContents({
  bridge,
  plugin,
  app = pluginApp(plugin?.marketplaceEntryId),
  bundledVersion,
  onComponentChange,
  componentPending,
  onTry,
  information,
  scope,
  session,
  onAccountChange,
}: Base) {
  const settingsCopy = useTranslation('settings');

  const servers: readonly Service[] =
    plugin?.mcp ?? (app ? [{ name: app.name, available: true, transport: 'streamable-http' }] : []);
  const disclosure = useContentDisclosure();
  const bundled =
    app && !app.connectionForm
      ? pluginPackage(app.entryId, plugin ? plugin.manifest.version : bundledVersion)
      : undefined;
  const localSkills = plugin?.skills ?? [];
  const revision = plugin?.revision;
  return (
    <div className="plugin-contents">
      {servers.map((item, index) => {
        const disabled =
          !!plugin && (!plugin.enabled || !!plugin.disabledComponents?.mcp?.includes(item.name));
        const account =
          app &&
          plugin?.account === 'authorized' &&
          scope.storeId &&
          item.available &&
          !disabled &&
          item.serverId
            ? {
                generation: scope.generation,
                expectedStoreId: scope.storeId,
                serverId: item.serverId,
                pluginId: plugin.pluginId,
                revision: plugin.revision,
              }
            : undefined;
        const target =
          session &&
          plugin &&
          item.available &&
          !disabled &&
          item.serverId &&
          item.ready === true &&
          (!app || !plugin.account || account)
            ? {
                ...session,
                serverId: item.serverId,
                pluginId: plugin.pluginId,
                revision: plugin.revision,
              }
            : undefined;
        const preview = !target && plugin?.account !== 'authorized' ? bundled : undefined;
        return (
          <ServerContents
            key={JSON.stringify([
              item.name,
              revision,
              item.ready,
              disabled,
              target,
              account,
              bundledVersion,
            ])}
            account={account}
            needsConnection={
              !!app &&
              !disabled &&
              item.available &&
              (!plugin ||
                plugin.account === 'missing' ||
                plugin.account === 'reauth' ||
                plugin.account === 'pending')
            }
            catalogue={preview?.tools}
            partial={preview?.partial}
            app={app}
            item={item}
            target={target}
            bridge={bridge}
            autoRead={index < 4}
            multiple={servers.length > 1}
            disclosure={disclosure}
            onAccountChange={onAccountChange}
          />
        );
      })}
      {plugin && localSkills.length > 0 && (
        <section className="plugin-skill-section" aria-label={settingsCopy('bundledSkills')}>
          <h3>
            {settingsCopy('skills')}
            <span>{localSkills.length}</span>
          </h3>
          {localSkills.map((item) => {
            const disabled =
              !plugin.enabled || plugin.disabledComponents?.skill?.includes(item.name);
            return (
              <PluginSkillRow
                key={item.name}
                name={item.name}
                description={item.description}
                tag={disabled ? settingsCopy('disabled') : undefined}
                bridge={bridge}
                source={plugin.manifest.name}
                actions={
                  onComponentChange && (
                    <Switch
                      aria-label={settingsCopy('enable0', { 0: String(item.name) })}
                      checked={!disabled}
                      disabled={componentPending || !plugin.enabled}
                      onCheckedChange={(enabled) =>
                        onComponentChange({
                          pluginId: plugin.pluginId,
                          revision: plugin.revision,
                          component: 'skill',
                          name: item.name,
                          enabled,
                        })
                      }
                    />
                  )
                }
                footer={
                  onTry &&
                  item.skillId && (
                    <footer className="skill-actions">
                      <TrySkill
                        id={item.skillId}
                        name={item.name}
                        onTry={onTry}
                        disabled={!!disabled || !!componentPending}
                      />
                    </footer>
                  )
                }
                request={
                  scope.storeId
                    ? {
                        method: 'settings.plugins.skill.document',
                        generation: scope.generation,
                        expectedStoreId: scope.storeId,
                        workspaceId: scope.workspaceId,
                        pluginId: plugin.pluginId,
                        revision: plugin.revision,
                        name: item.name,
                      }
                    : undefined
                }
              />
            );
          })}
        </section>
      )}
      {information && (
        <details className="plugin-detail-info" open>
          <summary>
            {settingsCopy('pluginInformation')}
            {information.version && <span>{information.version}</span>}
            <StoreIcon name="ChevronDown" size={14} />
          </summary>
          <dl>
            <div>
              <dt>{settingsCopy('pluginContentsSource')}</dt>
              <dd dir="auto">{app ? settingsCopy('builtIntoKite') : plugin?.source}</dd>
            </div>
            {app && (
              <>
                <div>
                  <dt>{settingsCopy('category')}</dt>
                  <dd>{catalogueText(appCategoryLabels[app.category])}</dd>
                </div>
                <div>
                  <dt>{settingsCopy('authorization')}</dt>
                  <dd>
                    {app.automatic
                      ? settingsCopy('automatic')
                      : app.personalToken
                        ? (catalogueText(app.credentialGuide?.label) ??
                          settingsCopy('personalAccessToken'))
                        : settingsCopy('browserAuthorization')}
                  </dd>
                </div>
              </>
            )}
            {plugin?.manifest.author?.name && (
              <div>
                <dt>{settingsCopy('developer')}</dt>
                <dd dir="auto">{plugin.manifest.author.name}</dd>
              </div>
            )}
            {!information.version && plugin && (
              <div>
                <dt>{settingsCopy('commitID')}</dt>
                <dd>{plugin.revision.slice(0, 8)}</dd>
              </div>
            )}
          </dl>
        </details>
      )}
    </div>
  );
}

// Only one reader expands at a time. Escape returns to its row before leaving the page.
function useContentDisclosure() {
  const [expanded, setExpanded] = useState<string>();
  const readingPosition = useRef<{ scroller: HTMLElement; top: number }>(undefined);
  useLayoutEffect(() => {
    if (!expanded) {
      const saved = readingPosition.current;
      if (saved) saved.scroller.scrollTop = saved.top;
      readingPosition.current = undefined;
      return;
    }
    const row = document.getElementById(expanded);
    const scroller = row?.closest<HTMLElement>('.plugin-entry');
    if (!row || !scroller) return;
    const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    readingPosition.current = { scroller, top: scroller.scrollTop };
    if (offset > scroller.clientHeight / 3) scroller.scrollTop += offset - 8;
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    function dismiss(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(
          '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]',
        )
      )
        return;
      const trigger = expanded && document.getElementById(expanded);
      if (!trigger) return;
      event.preventDefault();
      setExpanded(undefined);
      trigger.focus({ preventScroll: true });
    }
    window.addEventListener('keydown', dismiss, true);
    return () => window.removeEventListener('keydown', dismiss, true);
  }, [expanded]);
  return {
    expanded,
    toggle: (id: string) => setExpanded((value) => (value === id ? undefined : id)),
    close: (id: string) => setExpanded((value) => (value === id ? undefined : value)),
  };
}
type Disclosure = ReturnType<typeof useContentDisclosure>;

export function PluginSkillRow({
  name,
  description,
  tag,
  bridge,
  source,
  actions,
  footer,
  request,
  dynamic,
}: {
  name: string;
  description: string;
  tag?: string;
  bridge: NativeSettingsRequestPort;
  source: string;
  actions?: ReactNode;
  footer?: ReactNode;
  request?: SkillReadRequest;
  dynamic?: boolean;
}) {
  const settingsCopy = useTranslation('settings');

  const id = useId();
  const installed = request?.method === 'settings.plugins.skill.document';
  const heading = useRef<HTMLHeadingElement>(null);
  const [body, setBody] = useState<string>();
  return (
    <div className="plugin-skill-row">
      <Dialog
        onOpenChange={(open) => {
          if (!open) setBody(undefined);
        }}
      >
        <DialogTrigger asChild>
          <button
            type="button"
            data-slot="plugin-content"
            className="plugin-content-row"
            disabled={!request}
            aria-label={settingsCopy('viewSkill01', {
              0: String(name),
              1: String(tag ? `，${tag}` : ''),
            })}
          >
            <span className="kite-skill-icon">
              <StoreIcon name="BookOpen" size={18} />
            </span>
            <span>
              <strong dir="auto">{name}</strong>
              {tag && <small>{tag}</small>}
              <span dir="auto">{description || settingsCopy('noSkillDescription')}</span>
            </span>
            <StoreIcon name="ChevronRight" size={15} />
          </button>
        </DialogTrigger>
        <DialogContent
          className="plugin-skill-dialog kite-client"
          showCloseButton={false}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            heading.current?.focus({ preventScroll: true });
          }}
        >
          <DialogTitle className="sr-only">
            {name} {settingsCopy('details')}
          </DialogTitle>
          <CatalogueDetail
            id={id}
            label={settingsCopy('item0Details', { 0: String(name) })}
            title={name}
            description={description}
            cover="skill"
            source={
              <span className="skill-detail-source">
                {settingsCopy('source')}
                {source}
              </span>
            }
            detailFocus={heading}
            extra={
              <>
                {installed && actions}
                <SkillMenu body={body} />
                <DialogClose asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={settingsCopy('closeSkillDetails')}
                  >
                    <StoreIcon name="X" size={16} />
                  </Button>
                </DialogClose>
              </>
            }
            footer={installed ? footer : undefined}
          >
            <div className="skill-detail-content">
              {request && (
                <PluginSkillBody
                  bridge={bridge}
                  request={request}
                  dynamic={dynamic}
                  onBody={setBody}
                />
              )}
            </div>
          </CatalogueDetail>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ServerContents({
  bridge,
  app,
  item,
  multiple,
  target,
  account,
  catalogue,
  needsConnection,
  partial,
  autoRead,
  disclosure,
  onAccountChange,
}: {
  bridge: NativeSettingsRequestPort;
  app?: PluginApp;
  item: Service;
  multiple: boolean;
  target?: ServerScope;
  account?: AccountScope;
  catalogue?: readonly NativePluginTool[];
  needsConnection: boolean;
  partial?: boolean;
  autoRead: boolean;
  onAccountChange?(): void;
  disclosure: Disclosure;
}) {
  const settingsCopy = useTranslation('settings');

  const name = catalogueText(app?.name) ?? item.name;
  const toolRow = useId();
  const expanded = disclosure.expanded === toolRow;
  const [page, setPage] = useState<NativePluginToolsPage>();
  const source = target ?? account;
  const [loading, setLoading] = useState(!!source && autoRead);
  const [failed, setFailed] = useState(false);
  const [remote, setRemote] = useState<{
    skills: readonly NativePluginRemoteSkill[];
    invalid: number;
  }>();
  const [skillState, setSkillState] = useState<'idle' | 'reading' | 'failed'>('idle');
  const toolsEpoch = useRef(0);
  const skillsEpoch = useRef(0);
  async function readTools(append?: NativePluginToolsPage) {
    if (!source) return;
    const id = ++toolsEpoch.current;
    setLoading(true);
    setFailed(false);
    let readingAccount = false;
    try {
      let result = target
        ? await bridge.request({
            method: 'settings.plugins.mcp.tools',
            ...target,
            ...(append?.snapshot &&
              append.next !== null && { snapshot: append.snapshot, start: append.next }),
          })
        : undefined;
      if (toolsEpoch.current !== id) return;
      if (
        target &&
        !append &&
        result &&
        'kind' in result &&
        result.kind === 'settings.plugins.mcp.tools' &&
        'snapshot' in result &&
        result.revision === target.revision &&
        result.serverId === target.serverId
      ) {
        if (result.snapshot === null && account) result = undefined;
      }
      if (account && !append && result === undefined) {
        readingAccount = true;
        result = await bridge.request({
          method: 'settings.plugins.account',
          ...account,
          operation: 'tools',
        });
      }
      if (toolsEpoch.current !== id) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.mcp.tools' ||
        !('tools' in result) ||
        result.serverId !== source.serverId ||
        result.revision !== source.revision ||
        (account && !result.snapshot) ||
        (append && (result.snapshot !== append.snapshot || result.total !== append.total))
      )
        throw Error('plugin_mcp_scope_changed');
      if (readingAccount && result.credentialRefreshed) onAccountChange?.();
      if (!append && result.snapshot !== page?.snapshot) {
        skillsEpoch.current++;
        setRemote(undefined);
        setSkillState('idle');
      }
      if (!result.snapshot) disclosure.close(toolRow);
      if (append || failed || result.snapshot !== page?.snapshot)
        setPage({ ...result, tools: append ? [...append.tools, ...result.tools] : result.tools });
      return result;
    } catch {
      if (toolsEpoch.current === id) {
        setFailed(true);
        if (readingAccount) onAccountChange?.();
        if (!append) {
          skillsEpoch.current++;
          setSkillState('idle');
          disclosure.close(toolRow);
          setPage(undefined);
          setRemote(undefined);
        }
      }
      return undefined;
    } finally {
      if (toolsEpoch.current === id) setLoading(false);
    }
  }
  const readInitial = useEffectEvent(() => {
    void readTools();
  });
  // A different server, release, selection or session owns a different component.
  useEffect(() => {
    if (autoRead) readInitial();
    return () => {
      toolsEpoch.current++;
      skillsEpoch.current++;
    };
  }, [autoRead]);

  async function listSkills() {
    if (!target || !page?.snapshot || !page.supportsSkills || loading || skillState === 'reading')
      return;
    // A refresh or reconnect can retire the snapshot while the page is open.
    // Retry against the current local catalogue, never the failed selection.
    const current = skillState === 'failed' ? await readTools() : page;
    if (!current?.snapshot || !current.supportsSkills) return;
    const id = ++skillsEpoch.current;
    setSkillState('reading');
    try {
      const result = await bridge.request({
        method: 'settings.plugins.mcp.skills',
        ...target,
        snapshot: current.snapshot,
      });
      if (skillsEpoch.current !== id) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.mcp.skills' ||
        !('skills' in result) ||
        result.serverId !== target.serverId ||
        result.revision !== target.revision ||
        result.snapshot !== current.snapshot
      )
        throw Error('plugin_mcp_scope_changed');
      setRemote(result);
      setSkillState('idle');
    } catch {
      if (skillsEpoch.current === id) {
        setRemote(undefined);
        setSkillState('failed');
      }
    }
  }
  const tools = catalogue ?? page?.tools ?? [];
  const total = catalogue?.length ?? page?.total ?? 0;
  const noPage = source && !page;
  const waiting = !!noPage && loading;
  return (
    <>
      <section
        className="plugin-tools"
        aria-label={settingsCopy('mcpToolsFor0', { 0: String(name) })}
      >
        {waiting || tools.length ? (
          <>
            <h3 className="plugin-tools-heading">
              {settingsCopy('mcpTools')}
              {multiple && ` · ${name}`}
              {!waiting && <span>{total}</span>}
              {catalogue && (
                <span title={settingsCopy('fromPublicVendorDocsCheckActual')}>
                  {partial ? settingsCopy('partialList') : settingsCopy('publicList')}
                </span>
              )}
              {waiting ? (
                <Spinner aria-label={settingsCopy('loadTools')} />
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className="plugin-tools-open"
                  id={toolRow}
                  aria-expanded={expanded}
                  aria-label={settingsCopy('viewMCPToolsFor0', { 0: String(name) })}
                  onClick={() => disclosure.toggle(toolRow)}
                >
                  {expanded
                    ? settingsCopy('collapse')
                    : total > 3
                      ? settingsCopy('viewAll')
                      : settingsCopy('viewDetails')}
                  <StoreIcon name="ChevronDown" size={14} />
                </Button>
              )}
            </h3>
            {!expanded && <PluginToolPreview loading={waiting} tools={tools} />}
          </>
        ) : (
          <div className="plugin-tools-empty">
            <h3>
              {settingsCopy('mcpTools')}
              {multiple && ` · ${name}`}
            </h3>
            {(!noPage || failed) && (
              <span className="plugin-catalogue-note" role={failed ? 'alert' : undefined}>
                {settingsCopy(
                  needsConnection && !source && !failed
                    ? 'connectToViewToolList'
                    : 'toolsUnavailable',
                )}
              </span>
            )}
            {noPage && (
              <Button variant="ghost" size="sm" type="button" onClick={() => void readTools()}>
                {failed ? settingsCopy('retry') : settingsCopy('viewTools')}
              </Button>
            )}
          </div>
        )}
        {expanded && tools.length > 0 && (
          <PluginToolReader
            tools={tools}
            total={total}
            loading={loading}
            failed={failed && !catalogue}
            onMore={
              !catalogue && page?.next != null
                ? () => void readTools(failed ? undefined : page)
                : undefined
            }
          />
        )}
      </section>
      {page?.supportsSkills && page.snapshot && target && (
        <section
          className="plugin-skill-section"
          aria-label={settingsCopy('mcpSkillsFor0', { 0: String(name) })}
        >
          <h3>
            {settingsCopy('mcpSkills')}
            {!!remote?.skills.length && <span>{remote.skills.length}</span>}
            {multiple && <span>· {name}</span>}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={skillState === 'reading' || loading}
              onClick={() => void listSkills()}
            >
              {skillState === 'reading'
                ? settingsCopy('loading')
                : skillState === 'failed'
                  ? settingsCopy('retry')
                  : remote
                    ? settingsCopy('refreshSkills')
                    : settingsCopy('viewServiceSkills')}
            </Button>
          </h3>
          {(skillState === 'failed' || remote?.skills.length === 0) && (
            <p
              className="plugin-catalogue-note"
              role={skillState === 'failed' ? 'alert' : undefined}
            >
              {settingsCopy('skillsUnavailable')}
            </p>
          )}
          {!!remote?.skills.length && !!remote.invalid && (
            <p className="plugin-catalogue-note">
              {remote.invalid} {settingsCopy('skillsFailedValidation')}
            </p>
          )}
          {remote?.skills.map((entry) => {
            const duplicate = remote.skills.some(
              (other) => other.name === entry.name && other.id !== entry.id,
            );
            const source = duplicate ? `${name} · ${entry.id.slice(0, 8)}` : name;
            return (
              <PluginSkillRow
                key={entry.id}
                name={entry.name}
                description={entry.description}
                tag={duplicate ? source : entry.dynamic ? settingsCopy('dynamic') : undefined}
                bridge={bridge}
                source={source}
                dynamic={entry.dynamic}
                request={{
                  method: 'settings.plugins.mcp.skill',
                  ...target,
                  snapshot: page.snapshot!,
                  skillId: entry.id,
                }}
              />
            );
          })}
        </section>
      )}
    </>
  );
}
