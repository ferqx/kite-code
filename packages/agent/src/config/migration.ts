import { basename } from 'node:path';
import { migrateConfigurationFile as publish } from './files';
import { validateMcpMigration } from './mcp-sources';
import { ConfigurationError, object } from './types';

/** Environment and header maps are only valid inside checked MCP declarations. */
export function migrateConfigurationFile(options: Parameters<typeof publish>[0]) {
  if (basename(options.path) === 'mcp.json') {
    if (Object.keys(options.value).some((key) => key !== 'mcpServers'))
      throw new ConfigurationError('mcp_server_invalid');
    validateMcpMigration(
      object(options.value.mcpServers),
      options.windowsPathPolicy === 'private' ? 'user' : 'workspace',
    );
  }
  return publish(options);
}
