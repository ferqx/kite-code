/** Runtime-safe model-facing MCP result metadata and text policy. This module
 * has no transport, tool implementation, artifact access or authorization. */
export const mcpInlineResultBytes = 16 * 1024;

export function isMcpResultDefinition(id?: string): boolean {
  return (
    !!id &&
    /^(?:builtin\.mcp\/)?mcp\.(?:[^.]+\.[a-f0-9]{32}(?:\.task)?|resources\.(?:list|read)|prompts\.(?:list|get)|result\.read)$/.test(
      id,
    )
  );
}

export function boundedMcpHistory(content: string, executionId?: string): string {
  if (Buffer.byteLength(content) <= mcpInlineResultBytes) return content;
  const note =
    'An oversized historical MCP result was omitted to protect the model context. The original operation remains in session history; do not repeat it just to recover the result.';
  return executionId
    ? note +
        ' Read the original persisted result with read_mcp_result, execution_id=' +
        executionId +
        ' (omit artifact_id); use image_index for an original image block.'
    : note;
}
