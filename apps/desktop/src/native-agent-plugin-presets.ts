import type { MarketCatalogEntry } from './native-cline-catalog';

type AgentPluginPreset = {
  id: string;
  repository: string;
  revision: string;
  category: MarketCatalogEntry['work'];
  name: string;
  description: string;
  setup?: string;
};

export const agentPluginPresets: readonly AgentPluginPreset[] = [
  {
    id: 'addyosmani-agent-skills',
    repository: 'addyosmani/agent-skills',
    revision: 'e997ac5b9a74eab332d5e9793bb38a38c8cfdd74',
    category: 'development',
    name: 'Agent Skills',
    description: '辅助网页无障碍检查、浏览器调试和代码审查。',
  },
  {
    id: 'chrome-devtools',
    repository: 'ChromeDevTools/chrome-devtools-mcp',
    revision: '2dc5cc690be7b333b0412c758f5a8bf03cfbccf4',
    category: 'development',
    name: 'Chrome DevTools MCP',
    description: '调试 Chrome 页面、检查网络请求并分析页面性能。',
    setup: '连接本地 MCP 需要 Chrome、Node.js 和 npx。',
  },
  {
    id: 'modern-web-guidance',
    repository: 'GoogleChrome/modern-web-guidance',
    revision: '9eb7c2884b645e85d6da1731fcaa96f5146f01a6',
    category: 'development',
    name: 'Modern Web Guidance',
    description: '查询现代 Web API 的用法和兼容性，辅助开发 Chrome 扩展。',
    setup: '查询指南需要 Node.js 和 npm。',
  },
  {
    id: 'mobile-mcp',
    repository: 'mobile-next/mobile-mcp',
    revision: 'd1e946953e533dfa047932b2b1b998fe944323e7',
    category: 'development',
    name: 'Mobile MCP',
    description: '在移动设备、模拟器或仿真器上检查应用界面和交互。',
    setup: '连接需要 Node.js 和 npx。操作应用需要已连接的设备或本机模拟器。',
  },
  {
    id: 'daisyui',
    repository: 'saadeghi/daisyui',
    revision: '42c76795161d81b723988e5b7848c07697abbce0',
    category: 'design',
    name: 'daisyUI',
    description: '在 Tailwind CSS 项目中使用 daisyUI 组件、主题和样式。',
  },
  {
    id: 'hyperframes',
    repository: 'heygen-com/hyperframes',
    revision: '4f6d0cd28b63450f0e8044f48b4a15adfed314e2',
    category: 'design',
    name: 'Hyperframes',
    description: '编排 HTML 视频场景、动画和转场，并导出成片。',
    setup: '本地渲染需要 Hyperframes 运行环境。',
  },
  {
    id: 'brag',
    repository: 'latent-spaces/brag',
    revision: '06379432a9243c951dfcc051153be18d2d261044',
    category: 'design',
    name: 'Brag',
    description: '用项目截图、界面和发布要点制作简短的演示视频。',
    setup: '本地渲染使用 Hyperframes。',
  },
  {
    id: 'worldmonitor',
    repository: 'koala73/worldmonitor',
    revision: '87850935acf8bf6da7d4ab06e0c65bd9fe7c15c3',
    category: 'research',
    name: 'World Monitor',
    description: '检索 World Monitor 的公开文档并使用其研究工作流。',
    setup: '文档 MCP 可直接连接。数据 MCP 需要在 World Monitor 登录。',
  },
];

export function agentPluginPreset(id: string) {
  return agentPluginPresets.find((preset) => preset.id === id);
}
