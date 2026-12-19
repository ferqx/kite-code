# Agent Note: MCP registration through existing entry points

Status: implemented

## Problem

`propose_mcp_source` let the model start a second registration workflow for a workspace MCP source. Kite already provides a plugin marketplace, a custom MCP form, and project configuration. The user chose to remove the conversational registration workflow and use the existing entry points.

## Decision

Exclude `propose_mcp_source` from new Runs, including explicit selections in older configuration files. Use the persisted extension ID, tool ID, and version in the original Run manifest to rebind the historical adapter. Keep the existing source management Actions and the model tools that discover and use configured sources. The marketplace and custom MCP form remain the desktop entry points.

## Alternatives considered

- Retain the proposal tool with its confirmation card. This still lets the model begin a separate registration workflow in a new Run.
- Add an `/mcp installer` shortcut. The user chose the existing marketplace and settings navigation for MCP.
- Delete the historical definition immediately. This would prevent old Runs from reproducing their tool manifest and answering or inspecting the original request through its existing lifecycle.

## Consequences

The same source discovery, connection and tool authorization apply after configuration. The compatibility path checks the original manifest identity without publishing a new definition version. See the [Service implementation and recovery tests](../../../../apps/service/README.md#自定义-mcp-表单与启动配置) and [product entry points](../../../../docs/handbook/features/extensions.md).
