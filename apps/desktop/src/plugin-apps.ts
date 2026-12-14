import type { NativePluginTool } from './plugin-bridge';
import tools from './plugin-packages/0.1.0/tools.json';

type PluginPackage = {
  tools: readonly NativePluginTool[];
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
  category: string;
  bearer?: true;
};
export const apps: readonly PluginApp[] = [
  {
    entryId: 'kite-apps:feishu',
    name: '飞书',
    category: '团队协作',
    examples: [
      {
        icon: 'Checklist',
        text: '查找上周的项目会议纪要，按负责人整理待办事项。',
      },
      {
        icon: 'FileText',
        text: '找到最新的产品方案，列出上次评审后修改的内容。',
      },
      {
        icon: 'Comments',
        text: '整理项目文档里的未解决评论，按主题归类。',
      },
    ],
    description: '搜索云文档和群消息，整理会议纪要与待办事项。',
  },
  {
    entryId: 'kite-apps:linear',
    name: 'Linear',
    category: '项目管理',
    examples: [
      {
        icon: 'Checklist',
        text: '列出本周分配给我的任务，按优先级排序。',
      },
      {
        icon: 'Workflow',
        text: '找出当前周期里被阻塞的任务，列出负责人和依赖。',
      },
      {
        icon: 'Chart',
        text: '汇总本周已完成的任务，整理成一份团队周报。',
      },
    ],
    description: '追踪项目进展，查找并更新分配给你的任务。',
  },
  {
    entryId: 'kite-apps:notion',
    name: 'Notion',
    category: '文档与知识库',
    examples: [
      {
        icon: 'Search',
        text: '查找最近更新的产品需求文档，汇总关键变化。',
      },
      {
        icon: 'Comments',
        text: '从最近的项目会议记录中提取决定和待办事项。',
      },
      {
        icon: 'Calendar',
        text: '阅读发布计划，按时间整理里程碑和负责人。',
      },
    ],
    description: '搜索知识库，阅读页面并整理项目文档。',
  },
  {
    entryId: 'kite-apps:github',
    name: 'GitHub',
    category: '开发工具',
    examples: [
      {
        icon: 'PullRequest',
        text: '查看当前仓库尚未合并的 PR，汇总审核和 CI 情况。',
      },
      {
        icon: 'Workflow',
        text: '阅读最近提交的变更，列出需要重点回归的功能。',
      },
      {
        icon: 'Checklist',
        text: '查找指派给我的未关闭 Issue，按紧急程度排序。',
      },
    ],
    description: '浏览代码仓库，查看 Issue、PR 和构建结果。',
    bearer: true,
  },
];

export function pluginApp(entryId?: string) {
  return apps.find((app) => app.entryId === entryId);
}
