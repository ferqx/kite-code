import { createResolver } from './mcp-sources/create-resolver';
import { createSelection } from './mcp-sources/create-selection';
import { createSourceContext } from './mcp-sources/create-source-context';
import { createSourceEntries } from './mcp-sources/create-source-entries';

/** Late host composition: sources, vault and transport remain lazy. */
export function createMcpSourceConfiguration(options: Parameters<typeof createSourceContext>[0]) {
  const sourceContext = createSourceContext(options);
  const selectionContext = createSelection(sourceContext);
  const resolver = createResolver(sourceContext, selectionContext);
  return createSourceEntries(sourceContext, selectionContext, resolver);
}
export {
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
