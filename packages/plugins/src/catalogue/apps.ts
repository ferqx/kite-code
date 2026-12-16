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
  personalToken?: true;
  /** Existing installations keep their original identity and management. */
  retired?: true;
  credentialGuide?: { label: string; url: string };
};
export const apps: readonly PluginApp[] = [
  {
    entryId: 'kite-apps:memos',
    name: 'Memos',
    category: 'knowledge',
    ecosystem: 'global',
    description: '搜索、记录和更新自托管的碎片笔记。',
    personalToken: true,
    credentialGuide: {
      label: 'Memos Access Token',
      url: 'https://usememos.com/docs/integrations/mcp',
    },
    examples: [{ icon: 'Search', text: '按主题整理最近一周的 Memos 笔记。' }],
  },
  {
    entryId: 'kite-apps:siyuan',
    name: '思源笔记 SiYuan',
    category: 'knowledge',
    ecosystem: 'china',
    description: '搜索思源笔记，读取和编辑本机文档块。',
    personalToken: true,
    credentialGuide: {
      label: 'API Token',
      url: 'https://github.com/siyuan-note/siyuan/blob/master/docs/API.zh-CN.md',
    },
    examples: [{ icon: 'Search', text: '在思源笔记中查找与项目计划有关的内容。' }],
  },
  {
    entryId: 'kite-apps:joplin',
    name: 'Joplin',
    category: 'knowledge',
    ecosystem: 'global',
    description: '使用 Joplin 内置 MCP 搜索和整理桌面笔记。',
    personalToken: true,
    credentialGuide: { label: 'Web Clipper Token', url: 'https://joplinapp.org/help/apps/ai_mcp/' },
    examples: [{ icon: 'Search', text: '汇总 Joplin 中本月的待办事项。' }],
  },
  {
    entryId: 'kite-apps:zotero',
    name: 'Zotero',
    category: 'knowledge',
    ecosystem: 'global',
    description: '通过 Zotero MCP 插件搜索本机文献和阅读批注。',
    personalToken: true,
    credentialGuide: {
      label: '本机文献库访问授权',
      url: 'https://github.com/cookjohn/zotero-mcp/releases',
    },
    examples: [{ icon: 'Search', text: '查找 Zotero 中有关知识管理的论文并整理批注。' }],
  },
  {
    entryId: 'kite-apps:obsidian',
    name: 'Obsidian',
    category: 'knowledge',
    ecosystem: 'global',
    description:
      '搜索、读取和编辑本机笔记。通过社区插件 Local REST API 连接，使用期间请保持目标库打开。',
    personalToken: true,
    credentialGuide: {
      label: 'Local REST API Key',
      url: 'https://github.com/coddingtonbear/obsidian-local-rest-api#readme',
    },
    examples: [
      { icon: 'Search', text: '在 Obsidian 中搜索本周的会议笔记，按项目汇总待办并标注来源。' },
    ],
  },
  {
    entryId: 'kite-apps:yuque',
    name: '语雀',
    category: 'knowledge',
    ecosystem: 'china',
    description: '只读搜索知识库文档、浏览文档列表和读取正文。仅支持语雀主站，不会修改文档。',
    personalToken: true,
    credentialGuide: { label: '语雀 API Token', url: 'https://www.yuque.com/settings/tokens' },
    examples: [{ icon: 'Search', text: '在语雀搜索项目交接文档，整理要点并保留原文链接。' }],
  },
  {
    entryId: 'kite-apps:zhihu',
    name: '知乎 · 内容调研',
    category: 'research',
    ecosystem: 'china',
    description:
      '搜索知乎问答和文章、查看热榜并保留原文链接。需使用知乎数据开放平台的 Access Secret；不提供内容发布。',
    personalToken: true,
    credentialGuide: {
      label: '知乎 Access Secret',
      url: 'https://developer.zhihu.com/docs?key=unified_mcp',
    },
    examples: [
      { icon: 'Search', text: '找三篇关于小团队知识管理的知乎讨论，列出观点和原文链接。' },
    ],
  },
  {
    entryId: 'kite-apps:gaoding',
    name: '稿定设计',
    retired: true,
    category: 'design',
    ecosystem: 'china',
    description: '查找素材与创作结果，也可生成营销图。生成可能消耗稿豆；连接不会创建作品。',
    examples: [{ icon: 'Search', text: '查看可用的创作能力，不上传素材、不生成图片。' }],
  },
  {
    entryId: 'kite-apps:pixso',
    name: 'Pixso',
    category: 'design',
    ecosystem: 'china',
    description: '读取已授权的设计稿、组件和素材。需要相应席位和文件权限；写回不是连接的一部分。',
    examples: [{ icon: 'FileText', text: '读取指定图层链接的布局、字号和颜色，不修改设计稿。' }],
  },
  {
    entryId: 'kite-apps:modao',
    name: '墨刀',
    category: 'design',
    ecosystem: 'china',
    description: '按授权范围读取和管理产品原型；也可用规范在本地生成原型草稿。',
    examples: [
      { icon: 'Workflow', text: '阅读指定原型，梳理页面跳转和异常状态，不修改云端文件。' },
    ],
  },
  {
    entryId: 'kite-apps:hugging-face',
    name: 'Hugging Face',
    category: 'development',
    ecosystem: 'global',
    description:
      '检索模型、数据集和论文。请用仅限所需资源的细粒度只读令牌，不启用推理或计算任务权限。',
    examples: [{ icon: 'Search', text: '比较三个公开模型的参数量和许可证。' }],
    personalToken: true,
    credentialGuide: {
      label: 'Hugging Face 细粒度只读令牌',
      url: 'https://huggingface.co/settings/tokens',
    },
  },
  {
    entryId: 'kite-apps:intercom',
    name: 'Intercom（美国站）',
    retired: true,
    category: 'support',
    ecosystem: 'global',
    description: '查询美国工作区已授权的客服对话和帮助中心文章。授权可能包含编辑文章的权限。',
    examples: [{ icon: 'Comments', text: '整理指定客服对话中的常见问题，不修改文章。' }],
  },
  {
    entryId: 'kite-apps:intercom-eu',
    name: 'Intercom（欧洲站）',
    category: 'support',
    ecosystem: 'global',
    retired: true,
    description: '查询欧洲工作区已授权的客服对话和帮助中心文章。授权可能包含编辑文章的权限。',
    examples: [{ icon: 'Comments', text: '整理指定客服对话中的常见问题，不修改文章。' }],
  },
  {
    entryId: 'kite-apps:tencent-docs',
    name: '腾讯文档',
    category: 'knowledge',
    ecosystem: 'china',
    description: '检索授权范围内的文档、表格和演示。个人令牌可能包含编辑权限，不限于只读。',
    examples: [{ icon: 'FileText', text: '汇总指定文档中的待办，不修改原文。' }],
    personalToken: true,
    credentialGuide: {
      label: '腾讯文档个人令牌',
      url: 'https://docs.qq.com/open/auth/mcp.html',
    },
  },
  {
    entryId: 'kite-apps:gitbook',
    name: 'GitBook',
    category: 'knowledge',
    ecosystem: 'global',
    description: '检索和整理已授权的 GitBook 知识库、产品文档和帮助中心。',
    examples: [{ icon: 'FileText', text: '阅读帮助中心最近更新的 FAQ，整理入门文档缺少的步骤。' }],
  },
  {
    entryId: 'kite-apps:pandadoc',
    name: 'PandaDoc（全球站）',
    category: 'knowledge',
    ecosystem: 'global',
    description: '查看提案、模板和文档状态。OAuth 权限可能包含写入和发送；欧盟工作区不使用此预设。',
    examples: [{ icon: 'FileText', text: '列出待处理文档和状态，不编辑或发送。' }],
  },
  {
    entryId: 'kite-apps:buffer',
    name: 'Buffer',
    category: 'design',
    ecosystem: 'global',
    description: '整理社媒选题和草稿，查看排期与表现。连接不等于授权发布。',
    examples: [{ icon: 'Calendar', text: '整理下周各渠道已排期的内容并指出空缺，不修改排期。' }],
  },
  {
    entryId: 'kite-apps:feishu',
    name: '飞书',
    category: 'collaboration',
    ecosystem: 'china',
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
    category: 'projects',
    ecosystem: 'global',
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
    entryId: 'kite-apps:todoist',
    name: 'Todoist',
    category: 'projects',
    ecosystem: 'global',
    examples: [
      { icon: 'Checklist', text: '列出今天到期的待办，按优先级整理。' },
      { icon: 'Calendar', text: '按项目汇总这周的待办和截止日期。' },
    ],
    description: '查看项目、整理待办和截止日期。官方授权包含任务读写权限。',
  },
  {
    entryId: 'kite-apps:notion',
    name: 'Notion',
    category: 'knowledge',
    ecosystem: 'global',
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
    category: 'development',
    ecosystem: 'global',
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
    personalToken: true,
    credentialGuide: {
      label: '个人访问令牌',
      url: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
    },
  },
  {
    entryId: 'kite-apps:gitee',
    name: 'Gitee',
    category: 'development',
    ecosystem: 'china',
    description: '查看码云仓库、Issue 和 Pull Request。',
    examples: [{ icon: 'PullRequest', text: '汇总这个仓库待审的 Pull Request，只查看状态。' }],
    personalToken: true,
    credentialGuide: {
      label: 'Gitee 私人令牌',
      url: 'https://gitee.com/oschina/mcp-gitee/blob/master/docs/install/continue.md',
    },
  },
  {
    entryId: 'kite-apps:firecrawl',
    name: 'Firecrawl',
    category: 'research',
    ecosystem: 'global',
    description: '搜索公开网页并提取页面正文，用于调研与资料整理。',
    examples: [{ icon: 'Search', text: '找出这项功能的官方文档并提取配置要求。' }],
    personalToken: true,
    credentialGuide: {
      label: 'API Key',
      url: 'https://docs.firecrawl.dev/mcp-server',
    },
  },
  {
    entryId: 'kite-apps:zhipu-search',
    name: '智谱联网搜索',
    category: 'research',
    ecosystem: 'china',
    description: '搜索中文和海外网页并查看来源。需要支持联网搜索的 GLM Coding Plan Key。',
    examples: [{ icon: 'Search', text: '搜索这个软件的官方更新记录，整理主要变化与来源。' }],
    personalToken: true,
    credentialGuide: {
      label: 'GLM Coding Plan API Key',
      url: 'https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server',
    },
  },
  {
    entryId: 'kite-apps:tavily',
    name: 'Tavily',
    category: 'research',
    ecosystem: 'global',
    personalToken: true,
    credentialGuide: {
      label: 'Tavily API Key',
      url: 'https://github.com/tavily-ai/tavily-mcp#remote-mcp-server',
    },
    examples: [
      { icon: 'Search', text: '搜索最近发布的行业公告，给出原始链接。' },
      { icon: 'FileText', text: '提取指定网页的正文，整理可核对的异同点。' },
    ],
    description: '搜索网页、提取正文并整理可追溯的资料。',
  },
  {
    entryId: 'kite-apps:perplexity',
    name: 'Perplexity',
    category: 'research',
    ecosystem: 'global',
    description: '检索网页、核对来源并整理调研结果。工具调用使用你的 Perplexity API 额度。',
    examples: [{ icon: 'Search', text: '查找这个问题的一手文档，列出可复核的来源。' }],
    personalToken: true,
    credentialGuide: {
      label: 'API Key',
      url: 'https://github.com/perplexityai/modelcontextprotocol',
    },
  },
  {
    entryId: 'kite-apps:cloudbase-cn',
    name: '腾讯云开发',
    category: 'infrastructure',
    ecosystem: 'china',
    description: '查看国内站云开发环境、部署资源及日志。',
    retired: true,
    examples: [{ icon: 'Search', text: '列出已授权的云开发环境，汇总部署状态。' }],
  },
  {
    entryId: 'kite-apps:yunxiao',
    retired: true,
    name: '阿里云云效',
    category: 'development',
    ecosystem: 'china',
    description: '查询云效项目、代码仓库与流水线。授权沿用云效账号的现有权限，不限于只读。',
    examples: [{ icon: 'Search', text: '汇总当前云效项目最近的流水线状态。' }],
  },
  {
    entryId: 'kite-apps:maxcompute-cn',
    name: 'MaxCompute',
    category: 'data',
    ecosystem: 'china',
    description: '查询阿里云中国站已授权的 MaxCompute 项目与数据目录。',
    examples: [{ icon: 'Search', text: '列出当前账号可访问的 MaxCompute 项目和表元数据。' }],
  },
  {
    entryId: 'kite-apps:atlassian',
    name: 'Atlassian Rovo',
    category: 'projects',
    ecosystem: 'global',
    description: '在 Jira 与 Confluence 中检索问题单和团队文档。',
    examples: [{ icon: 'Search', text: '找出当前项目里尚未解决的 Jira 问题并汇总。' }],
  },
  {
    entryId: 'kite-apps:clickup',
    name: 'ClickUp',
    category: 'projects',
    ecosystem: 'global',
    description: '查找任务、列表与文档，梳理团队进度。',
    examples: [{ icon: 'Search', text: '列出分配给我的未完成任务，按截止日期整理。' }],
  },
  {
    entryId: 'kite-apps:monday',
    name: 'monday.com',
    category: 'projects',
    ecosystem: 'global',
    description: '读取工作板、条目与进度，汇总团队工作。',
    examples: [{ icon: 'Search', text: '查看项目工作板，汇总还未更新状态的条目。' }],
  },
  {
    entryId: 'kite-apps:gitlab',
    name: 'GitLab.com',
    category: 'development',
    ecosystem: 'global',
    description: '搜索 GitLab.com 项目中的议题、合并请求和流水线。',
    examples: [{ icon: 'Search', text: '汇总当前 GitLab 项目等待审查的合并请求。' }],
  },
  {
    entryId: 'kite-apps:render',
    name: 'Render',
    category: 'infrastructure',
    ecosystem: 'global',
    personalToken: true,
    credentialGuide: {
      label: 'Render 工作空间 API Key',
      url: 'https://render.com/docs/mcp-server',
    },
    examples: [
      { icon: 'Checklist', text: '检查此工作空间中服务的部署状态。' },
      { icon: 'Search', text: '整理最近一次部署失败前后的日志。' },
    ],
    description: '查看云服务、部署和日志。建议配置仅有读取权限的工作空间 API Key。',
  },
  {
    entryId: 'kite-apps:guance-hangzhou',
    name: '观测云 OWL（杭州）',
    retired: true,
    category: 'infrastructure',
    ecosystem: 'china',
    personalToken: true,
    credentialGuide: {
      label: '观测云 API Key（杭州）',
      url: 'https://docs.guance.com/owl/mcp-quickstart/',
    },
    examples: [
      { icon: 'Search', text: '查看最近一小时的应用错误，按服务汇总。' },
      { icon: 'Chart', text: '比较发布前后的请求延迟和错误率。' },
    ],
    description: '查询指标、日志和监控事件。仅适用于中国区 1（杭州）的工作空间。',
  },
  {
    entryId: 'kite-apps:sentry',
    name: 'Sentry',
    category: 'infrastructure',
    ecosystem: 'global',
    description: '查询应用异常、问题和相关诊断信息。',
    examples: [{ icon: 'Search', text: '查看最近出现频率最高的错误，列出影响范围。' }],
  },
  {
    entryId: 'kite-apps:cloudflare',
    name: 'Cloudflare',
    category: 'infrastructure',
    ecosystem: 'global',
    description: '查看已授权的 Cloudflare 账户资源和服务配置。',
    examples: [{ icon: 'Search', text: '列出当前账户的 Workers，并整理可见的部署信息。' }],
  },
  {
    entryId: 'kite-apps:posthog',
    name: 'PostHog',
    category: 'data',
    ecosystem: 'global',
    description: '查看产品事件、分析报表与功能开关。',
    examples: [{ icon: 'Search', text: '汇总最近一周的关键产品事件趋势。' }],
  },
  {
    entryId: 'kite-apps:airtable',
    name: 'Airtable',
    category: 'data',
    ecosystem: 'global',
    description: '查找数据表和记录，从结构化数据中提取结果。',
    examples: [{ icon: 'Search', text: '列出当前工作区可访问的表和各表的关键字段。' }],
  },
  {
    entryId: 'kite-apps:miro',
    name: 'Miro',
    category: 'design',
    ecosystem: 'global',
    description: '查找团队白板，整理便签和协作内容。',
    examples: [{ icon: 'Search', text: '总结选定白板上的决策、疑问与下一步。' }],
  },
  {
    entryId: 'kite-apps:context7',
    name: 'Context7',
    category: 'development',
    ecosystem: 'global',
    description: '按库和版本查找开发文档及代码示例。此预设使用你的 Context7 API Key。',
    examples: [{ icon: 'Search', text: '查找当前版本的框架文档，核对这个 API 的参数。' }],
    personalToken: true,
    credentialGuide: { label: 'Context7 API Key', url: 'https://context7.com/docs/installation' },
  },
  {
    entryId: 'kite-apps:zread',
    name: '智谱 ZRead',
    retired: true,
    category: 'development',
    ecosystem: 'china',
    description: '检索 GitHub 开源仓库的文档、目录和代码；不连接私有仓库。',
    examples: [{ icon: 'Search', text: '读这个开源库的目录和文档，说明客户端从哪里启动。' }],
    personalToken: true,
    credentialGuide: {
      label: 'GLM Coding Plan API Key',
      url: 'https://docs.bigmodel.cn/cn/coding-plan/mcp/zread-mcp-server',
    },
  },
  {
    entryId: 'kite-apps:exa',
    name: 'Exa',
    category: 'research',
    ecosystem: 'global',
    description: '搜索公开网页并提取正文。此预设使用你的 Exa API Key，不启用外部 Agent 工具。',
    examples: [{ icon: 'Search', text: '查找近期的官方公告，附上原始链接。' }],
    personalToken: true,
    credentialGuide: {
      label: 'Exa API Key',
      url: 'https://github.com/exa-labs/exa-mcp-server#authentication',
    },
  },
  {
    entryId: 'kite-apps:bailian-search',
    name: '阿里云百炼联网搜索',
    retired: true,
    category: 'research',
    ecosystem: 'china',
    description: '使用阿里云百炼中国站的联网搜索。需在百炼开通服务并使用对应 API Key。',
    examples: [{ icon: 'Search', text: '找出阿里云百炼最近的官方公告及原文。' }],
    personalToken: true,
    credentialGuide: {
      label: '阿里云百炼 API Key',
      url: 'https://help.aliyun.com/zh/model-studio/mcp-external-calls',
    },
  },
];

export const appEcosystemLabels = { china: '国内', global: '海外' } as const;

export function matchesAppCategory(category: AppCategoryFilter, entryId?: string) {
  return category === 'all' || category === (pluginApp(entryId)?.category ?? 'custom');
}

export function pluginApp(entryId?: string) {
  return apps.find((app) => app.entryId === entryId);
}
