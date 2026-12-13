// Local examples only. Live names, descriptions and hints always come from the selected server.
import type { NativePluginTool } from './plugin-bridge';
export type PluginApp = {
  entryId: string;
  name: string;
  description: string;
  examples: readonly {
    title: string;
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
  samples: readonly NativePluginTool[];
  bearer?: true;
};
export const apps: readonly PluginApp[] = [
  {
    entryId: 'kite-apps:feishu',
    name: '飞书',
    category: '团队协作',
    examples: [
      {
        'title': '会议待办',
        'icon': 'Checklist',
        'text': '查找上周的项目会议纪要，按负责人整理待办事项。',
      },
      {
        'title': '方案变更',
        'icon': 'FileText',
        'text': '找到最新的产品方案，列出上次评审后修改的内容。',
      },
      {
        'title': '整理评论',
        'icon': 'Comments',
        'text': '整理项目文档里的未解决评论，按主题归类。',
      },
    ],
    samples: [
      { name: 'search-doc', description: '按关键词搜索你有权查看的飞书云文档。', access: 'read' },
      { name: 'fetch-doc', description: '读取一篇云文档的内容。', access: 'read' },
      { name: 'get-comments', description: '查看文档中的全文评论和划词评论。', access: 'read' },
      { name: 'create-doc', description: '根据标题和正文新建云文档。', access: 'write' },
      { name: 'update-doc', description: '修改已有云文档中的内容。', access: 'write' },
    ],
    description: '搜索云文档和群消息，整理会议纪要与待办事项。',
  },
  {
    entryId: 'kite-apps:linear',
    name: 'Linear',
    category: '项目管理',
    examples: [
      {
        'title': '本周任务',
        'icon': 'Checklist',
        'text': '列出本周分配给我的任务，按优先级排序。',
      },
      {
        'title': '排查阻塞',
        'icon': 'Workflow',
        'text': '找出当前周期里被阻塞的任务，列出负责人和依赖。',
      },
      {
        'title': '团队周报',
        'icon': 'Chart',
        'text': '汇总本周已完成的任务，整理成一份团队周报。',
      },
    ],
    samples: [
      { name: 'list_issues', description: '按负责人、团队、项目或状态筛选任务。', access: 'read' },
      { name: 'get_issue', description: '查看一项任务的说明、优先级和负责人。', access: 'read' },
      {
        name: 'save_issue',
        description: '新建任务，或更新已有任务的内容和状态。',
        access: 'write',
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
        'title': '查找文档',
        'icon': 'Search',
        'text': '查找最近更新的产品需求文档，汇总关键变化。',
      },
      {
        'title': '会议结论',
        'icon': 'Comments',
        'text': '从最近的项目会议记录中提取决定和待办事项。',
      },
      {
        'title': '发布计划',
        'icon': 'Calendar',
        'text': '阅读发布计划，按时间整理里程碑和负责人。',
      },
    ],
    samples: [
      { name: 'notion-search', description: '在工作区中查找相关页面和数据库。', access: 'read' },
      { name: 'notion-fetch', description: '读取指定页面或数据库的内容。', access: 'read' },
      {
        name: 'notion-query-meeting-notes',
        description: '按会议主题或时间查找会议记录。',
        access: 'read',
      },
      {
        name: 'notion-create-pages',
        description: '在指定位置创建一个或多个页面。',
        access: 'write',
      },
      { name: 'notion-update-page', description: '更新现有页面的内容或属性。', access: 'write' },
    ],
    description: '搜索知识库，阅读页面并整理项目文档。',
  },
  {
    entryId: 'kite-apps:github',
    name: 'GitHub',
    category: '开发工具',
    examples: [
      {
        'title': '审查请求',
        'icon': 'PullRequest',
        'text': '查看当前仓库尚未合并的 PR，汇总审核和 CI 情况。',
      },
      {
        'title': '回归范围',
        'icon': 'Workflow',
        'text': '阅读最近提交的变更，列出需要重点回归的功能。',
      },
      {
        'title': '我的 Issue',
        'icon': 'Checklist',
        'text': '查找指派给我的未关闭 Issue，按紧急程度排序。',
      },
    ],
    samples: [
      {
        name: 'get_file_contents',
        description: '查看仓库中的文件内容和目录结构。',
        access: 'read',
      },
      { name: 'issue_read', description: '读取 Issue 的详细信息与讨论内容。', access: 'read' },
      {
        name: 'pull_request_read',
        description: '查看拉取请求的变更、状态和评审情况。',
        access: 'read',
      },
      { name: 'create_pull_request', description: '为指定分支创建拉取请求。', access: 'write' },
    ],
    description: '浏览代码仓库，查看 Issue、PR 和构建结果。',
    bearer: true,
  },
];

export function pluginApp(entryId?: string) {
  return apps.find((app) => app.entryId === entryId);
}
