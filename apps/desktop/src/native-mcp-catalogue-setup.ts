import type { NativeUserMcpOperation } from './mcp-bridge';
import type { MarketCatalogEntry } from './native-cline-catalog';

type Add = Extract<NativeUserMcpOperation, { kind: 'add' }>;
type Stdio = Extract<Add['entry'], { type: 'stdio' }>;
const launchers = new Map<string, Pick<Stdio, 'command' | 'args'>>([
  ['chrome-devtools-mcp', { command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] }],
  ['agent-browser', { command: 'npx', args: ['-y', 'agent-browser', 'mcp'] }],
  ['playwright-mcp', { command: 'npx', args: ['-y', '@playwright/mcp@latest'] }],
  ['mobile-mcp', { command: 'npx', args: ['-y', '@mobilenext/mobile-mcp@latest'] }],
  ['tools', { command: 'gopls', args: ['mcp'] }],
  ['godot-mcp', { command: 'npx', args: ['-y', '@coding-solo/godot-mcp'] }],
  ['markitdown', { command: 'markitdown-mcp' }],
  ['qmd', { command: 'npx', args: ['-y', '@tobilu/qmd', 'mcp'] }],
  ['wigolo', { command: 'npx', args: ['-y', 'wigolo'] }],
]);

export function mcpCatalogueSetup(item: MarketCatalogEntry): Add | undefined {
  if (item.kind !== 'mcp') return;
  if (item.action?.kind === 'http')
    return { kind: 'add', name: item.action.name, entry: { type: 'http', url: item.action.url } };
  const name = /^github:mcp:([a-z0-9][a-z0-9-]{0,62})$/u.exec(item.id)?.[1];
  if (!name) return;
  if (name === 'penpot')
    return { kind: 'add', name, entry: { type: 'http', url: 'http://localhost:4401/mcp' } };
  const launcher = launchers.get(name);
  return launcher ? { kind: 'add', name, entry: { type: 'stdio', ...launcher } } : undefined;
}
