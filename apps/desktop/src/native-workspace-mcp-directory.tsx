import { useEffect, useState } from 'react';
import type { NativeWorkspaceMcpDirectory, NativeWorkspaceMcpRequest } from './mcp-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';

const labels = {
  configured: '已配置',
  needs_approval: '待确认来源',
  disabled: '已停用',
  unavailable: '暂不可用',
} as const;

export function NativeWorkspaceMcpDirectoryView({
  bridge,
  scope,
}: {
  bridge: NativeSettingsRequestPort;
  scope: Omit<NativeWorkspaceMcpRequest, 'method'>;
}) {
  const [open, setOpen] = useState(false);
  const [facts, setFacts] = useState<NativeWorkspaceMcpDirectory>();
  const [failed, setFailed] = useState(false);
  const { generation, expectedStoreId, workspaceId, sessionId } = scope;
  useEffect(() => {
    if (!open) return;
    let current = true;
    setFailed(false);
    setFacts(undefined);
    void bridge
      .request({
        method: 'settings.workspaceMcp.read',
        generation,
        expectedStoreId,
        workspaceId,
        sessionId,
      })
      .then((result) => {
        if (!current) return;
        if (
          result &&
          'kind' in result &&
          result.kind === 'settings.workspaceMcp.directory' &&
          'directoryScope' in result &&
          result.directoryScope.generation === generation &&
          result.directoryScope.expectedStoreId === expectedStoreId &&
          result.directoryScope.workspaceId === workspaceId &&
          result.directoryScope.sessionId === sessionId
        )
          setFacts(result);
        else setFailed(true);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [bridge, open, generation, expectedStoreId, workspaceId, sessionId]);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="catalogue-settings"
      aria-label="工作区 MCP"
    >
      <summary>工作区 MCP</summary>
      {open &&
        (failed ? (
          <p role="status">暂时无法读取当前工作区的 MCP。</p>
        ) : facts ? (
          facts.sources.length ? (
            <ul aria-label="当前工作区已配置的 MCP">
              {facts.sources.map((source) => (
                <li key={source.name}>
                  {source.name} · {labels[source.state]}
                </li>
              ))}
            </ul>
          ) : (
            <p>当前工作区没有自定义 MCP。</p>
          )
        ) : null)}
    </details>
  );
}
