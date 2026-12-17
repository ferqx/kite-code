import { hasAppCredential, standardMcpApps } from './standard-mcp';
import tools from './tool-previews/0.1.0/tools.json';

type PluginPackage = {
  tools: readonly { name: string; description: string; access: 'unknown' }[];
  partial: boolean;
};
const packages = new Map<string, PluginPackage>();
for (const id of Object.keys(tools) as (keyof typeof tools)[]) {
  packages.set(`${id}@0.1.0`, {
    tools: tools[id].map(({ name, description }) => ({ name, description, access: 'unknown' })),
    partial: id === 'kite-apps:linear',
  });
}
export function pluginPackage(entryId: string, version: string | undefined) {
  return packages.get(`${entryId}@${version}`);
}

export const appCategoryLabels = {
  all: '全部分类',
  knowledge: '文档与知识库',
  collaboration: '团队协作',
  design: '设计与内容创作',
  projects: '项目管理',
  development: '开发工具',
  research: '搜索与调研',
  infrastructure: '云服务与运维',
  data: '数据与分析',
  support: '客户支持',
  maps: '地图与出行',
  custom: '自定义插件',
} as const;

export type AppCategoryFilter = keyof typeof appCategoryLabels;
export type AppCategory = Exclude<AppCategoryFilter, 'all' | 'custom'>;

export type PluginApp = {
  entryId: string;
  name: string;
  description: string;
  examples: readonly {
    icon:
      | 'Checklist'
      | 'FileText'
      | 'Comments'
      | 'Workflow'
      | 'Chart'
      | 'Calendar'
      | 'Search'
      | 'PullRequest';
    text: string;
  }[];
  category: AppCategory;
  ecosystem: 'china' | 'global';
  automatic?: true;
  personalToken?: true;
  connectionForm?: { defaultUrl?: string; mode: import('./standard-mcp').McpAuthMode };
  /** Existing installations keep their original identity and management. */
  retired?: true;
  credentialGuide?: { label: string; url: string };
};
export const apps: readonly PluginApp[] = standardMcpApps.map((app) => ({
  entryId: 'kite-apps:' + app.id,
  ...app.display,
  ...(app.address && { connectionForm: { ...app.address, mode: app.authentication } }),
  ...(app.authentication === 'auto' && { automatic: true as const }),
  ...(hasAppCredential(app) && {
    personalToken: true as const,
  }),
}));
export const appEcosystemLabels = { china: '国内', global: '海外' } as const;

export function matchesAppCategory(category: AppCategoryFilter, entryId?: string) {
  return category === 'all' || category === (pluginApp(entryId)?.category ?? 'custom');
}

export function pluginApp(entryId?: string) {
  return apps.find((app) => app.entryId === entryId);
}
