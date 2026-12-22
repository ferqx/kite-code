import { createConnections } from './lifecycle/create-connections';
import { createLifecycle } from './lifecycle/create-lifecycle';
import { createMcpExtension } from './lifecycle/create-mcp-extension';
import { createRegistry } from './lifecycle/create-registry';

/** Optional bounded host composition. No connection, discovery or history restoration at construction. */
export function createMcpLifecycle(...args: Parameters<typeof createRegistry>) {
  const registryState = createRegistry(...args);
  const connectionActions = createConnections(registryState);
  const mcpExtension = createMcpExtension(registryState, connectionActions);
  return {
    ...createLifecycle(registryState, mcpExtension),
    verifyConnectionReviewJob: connectionActions.verifyConnectionReviewJob,
  };
}
export {
  type McpLifecycleOptions,
  type McpLifecycleTransportPort,
  type McpManagedPublicationSource,
  type McpPublicationCarrier,
  type McpPublicationReservation,
  type McpScopedSourcePort,
  type McpScopedSourceResolution,
  mcpLifecycleExtensionId,
  mcpReadToolIds,
  mcpSourceConnectionJobId,
} from './lifecycle/shared';
