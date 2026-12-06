import { Button, NativeButton } from '@kite-ai/ui/desktop';
import { useId } from 'react';
import { type NativeMcpMarketId, nativeMcpMarketPicks } from './native-mcp-market-picks';
import './native-plugins-settings.css';

export function NativeFeaturedMcp({
  onPick,
  disabled,
}: {
  onPick(id: NativeMcpMarketId): void;
  disabled: boolean;
}) {
  const label = useId();
  if (!nativeMcpMarketPicks.length) return null;
  return (
    <section className="plugin-market-picks" aria-labelledby={label}>
      <h3 id={label}>精选 MCP</h3>
      <ul className="provider-instance-list">
        {nativeMcpMarketPicks.map((pick) => (
          <li className="settings-list-row" key={pick.id}>
            <Button
              type="button"
              variant="ghost"
              className="settings-list-row-trigger"
              aria-label={`添加 ${pick.name}`}
              disabled={disabled}
              onClick={() => onPick(pick.id)}
            >
              <span className="provider-instance-info">
                <strong>{pick.name}</strong>
                <span className="settings-catalogue-summary">{pick.description}</span>
              </span>
              <span className="settings-list-row-status">添加</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function NativePluginArtwork({ id }: { id: NativeMcpMarketId }) {
  const docs = nativeMcpMarketPicks.find((pick) => pick.id === id)?.work === 'research';
  return (
    <div className={`kite-plugin-art ${docs ? 'is-docs' : 'is-code'}`} aria-hidden="true">
      <svg viewBox="0 0 420 144" fill="none" focusable="false" aria-hidden="true">
        <g className="kite-plugin-orbits">
          <ellipse cx="210" cy="72" rx="182" ry="56" />
          <ellipse cx="210" cy="72" rx="143" ry="43" />
          <ellipse cx="210" cy="72" rx="112" ry="32" />
          <path d="M76 45h8m-4-4v8m251 32h10m-5-5v10M117 109h8m-4-4v8m194-75h7m-3-3v6" />
        </g>
        <rect className="kite-plugin-art-shadow" x="158" y="39" width="113" height="75" rx="10" />
        <rect className="kite-plugin-paper" x="146" y="29" width="113" height="75" rx="10" />
        {docs ? (
          <>
            <path className="kite-plugin-paper-rule" d="M146 40v55m16-25h53m-53 10h44m-44 10h30" />
            <rect className="kite-plugin-art-shadow" x="161" y="45" width="38" height="16" rx="4" />
            <path className="kite-plugin-icon-fill" d="M221 29h22v30l-11-6-11 6z" />
            <circle className="kite-plugin-accent" cx="263" cy="96" r="24" />
            <path
              className="kite-plugin-accent-ink"
              d="m269 101 7 7m-4-13a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"
            />
          </>
        ) : (
          <>
            <path
              className="kite-plugin-paper-rule"
              d="M146 50h113m-96 15h56m-56 11h38m-38 11h51"
            />
            <path className="kite-plugin-icon-stroke" d="M160 39h1m8 0h1m8 0h1" />
            <rect className="kite-plugin-accent" x="236" y="67" width="68" height="52" rx="10" />
            <path className="kite-plugin-accent-ink" d="m257 85-9 8 9 8m26-16 9 8-9 8m-9-19-7 22" />
          </>
        )}
      </svg>
    </div>
  );
}

export function NativePluginCards({
  onPick,
  selected,
  installed,
}: {
  onPick(id: NativeMcpMarketId, trigger: HTMLElement): void;
  selected?: NativeMcpMarketId;
  installed: ReadonlySet<NativeMcpMarketId>;
}) {
  if (!nativeMcpMarketPicks.length) return null;
  return (
    <section className="kite-plugin-discovery" aria-label="开发者精选">
      <h3>开发者精选</h3>
      <div className="kite-plugin-cards">
        {nativeMcpMarketPicks.map((pick) => (
          <NativeButton
            key={pick.id}
            type="button"
            className="kite-plugin-card"
            aria-label={`查看 ${pick.name} 详情`}
            aria-expanded={selected === pick.id}
            onClick={(event) => onPick(pick.id, event.currentTarget)}
          >
            <NativePluginArtwork id={pick.id} />
            <span className="kite-plugin-card-copy">
              <span className="kite-plugin-card-name">
                {pick.name}
                {installed.has(pick.id) && <span className="kite-plugin-added">已添加</span>}
              </span>
              <strong>{pick.title}</strong>
              <span>{pick.description}</span>
              <span className="kite-plugin-card-link">
                查看详情 <span aria-hidden="true">→</span>
              </span>
            </span>
          </NativeButton>
        ))}
      </div>
    </section>
  );
}

export function NativeFeaturedMcpDetail({ id }: { id: NativeMcpMarketId }) {
  const pick = nativeMcpMarketPicks.find((row) => row.id === id);
  if (!pick) return null;
  return (
    <div className="kite-plugin-feature-detail">
      <NativePluginArtwork id={pick.id} />
      <h3>{pick.name}</h3>
      <p>{pick.description}</p>
      <div className="kite-plugin-example">
        <strong>试着问 Kite</strong>
        <p>{pick.example}</p>
      </div>
      <dl>
        <div>
          <dt>来源</dt>
          <dd>
            <a href={pick.documentation} target="_blank" rel="noreferrer">
              {pick.publisher}
            </a>
          </dd>
        </div>
        <div>
          <dt>服务地址</dt>
          <dd>{new URL(pick.url).hostname}</dd>
        </div>
      </dl>
      <details>
        <summary>连接详情</summary>
        <p>流式 HTTP</p>
        <code>{pick.url}</code>
      </details>
    </div>
  );
}
