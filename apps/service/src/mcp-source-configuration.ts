import { createResolver } from './mcp-sources/create-resolver';
import { createSelection } from './mcp-sources/create-selection';
import { createSourceContext } from './mcp-sources/create-source-context';
import { createSourceEntries } from './mcp-sources/create-source-entries';

/** Late host composition: only explicitly supplied Linux assets are read here; sources, vault and transport remain lazy. */
export function createMcpSourceConfiguration(...args: Parameters<typeof createSourceContext>) {
  const sourceContext = createSourceContext(...args);
  const selectionContext = createSelection(sourceContext);
  const resolver = createResolver(sourceContext, selectionContext);
  return createSourceEntries(sourceContext, selectionContext, resolver);
}
export {
  assertMcpSourceStdioAssetsClosed,
  type McpChildSourceInheritance,
  type McpChildSourceInput,
  type McpSelectedSourceSnapshot,
  type McpSourceCapture,
  type McpSourceConfigurationOptions,
  type McpSourceSelectionInput,
  mcpSourceRegistrationToolId,
  mcpSourcesDirectoryToolId,
  mcpSourcesExtensionId,
} from './mcp-sources/shared';
