export class McpAdapterError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** Private exit values emitted by the fixed Registry launcher before it runs the application. */
export const registryLocalStartupFailure = {
  dependencies: { exit: 71, code: 'mcp_registry_dependencies_failed' },
  entry: { exit: 72, code: 'mcp_registry_entry_invalid' },
} as const;

/** Trusted HTTP port proof of a settled refusal before creating an MCP transport. */
export class McpHttpPreWireError extends McpAdapterError {
  constructor(
    code: 'mcp_http_dns_unavailable' | 'mcp_http_destination_denied' | 'mcp_oauth_reauth_required',
  ) {
    if (
      code !== 'mcp_http_dns_unavailable' &&
      code !== 'mcp_http_destination_denied' &&
      code !== 'mcp_oauth_reauth_required'
    )
      throw new McpAdapterError('mcp_http_configuration_invalid');
    super(code);
  }
}
