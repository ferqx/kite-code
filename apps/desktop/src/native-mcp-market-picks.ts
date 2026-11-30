// Names and HTTPS endpoints verified against the publishers' documentation.
// Cline's entry is a discovery reference, not a runtime feed or install instruction.
export const nativeMcpMarketPicks = [
  {
    id: 'Context7',
    name: 'Context7',
    title: '查框架的最新用法',
    description: '从开发库文档找到当前版本的写法。',
    example: '用 Context7 查一下 React useEffect 的清理函数什么时候执行。',
    publisher: 'Upstash',
    url: 'https://mcp.context7.com/mcp',
    source: 'https://github.com/cline/marketplace/blob/main/registry/mcps/context7/entry.json',
    documentation: 'https://github.com/upstash/context7',
  },
  {
    name: 'Microsoft Learn',
    id: 'Microsoft-Learn',
    title: '查微软官方技术文档',
    description: '从官方资料查 .NET、Azure 和代码示例。',
    example: 'CancellationToken 取消时会抛出什么异常？',
    trialPrompt:
      '用 Microsoft Learn 查一下 CancellationToken 取消时会抛出什么异常，并给出官方文档链接。',
    publisher: 'Microsoft Learn',
    url: 'https://learn.microsoft.com/api/mcp',
    source: 'https://learn.microsoft.com/en-us/training/support/mcp',
    documentation: 'https://learn.microsoft.com/en-us/training/support/mcp',
  },
] as const;

export type NativeMcpMarketPreset = Readonly<{ name: string; url: string }>;

export type NativeMcpMarketId = (typeof nativeMcpMarketPicks)[number]['id'];
export function nativeMcpMarketPreset(id: NativeMcpMarketId): NativeMcpMarketPreset | undefined {
  const pick = nativeMcpMarketPicks.find((item) => item.id === id);
  return pick && { name: pick.id, url: pick.url };
}
