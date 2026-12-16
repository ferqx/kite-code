import type { MarketplaceAppRelease } from '../releases';
import type { PluginApp } from './apps';
export type McpAuthMode = 'auto' | 'none' | 'oauth' | 'bearer' | 'apiKey' | 'custom';
type Adapter =
  | 'standard'
  | 'obsidian'
  | 'memos'
  | 'siyuan'
  | 'joplin'
  | 'zotero'
  | 'yuque'
  | 'tencentDocs';
export type McpConnectionConfig =
  | { type: 'stdio'; command: string; authentication: 'none' }
  | {
      type: 'http';
      endpoint: string;
      authentication: McpAuthMode;
      adapter: Adapter;
      editable: boolean;
    };
// The registry's legacy bearer flag identifies a vault slot, not necessarily
// a Bearer header on the wire. Keep that compatibility detail out of presets.
export function hasAppCredential(app: StandardMcpApp) {
  return app.authentication !== 'auto' && app.authentication !== 'oauth';
}
type Release = Omit<MarketplaceAppRelease, 'bearer'>;
type StandardMcpApp = Pick<
  Extract<McpConnectionConfig, { type: 'http' }>,
  'authentication' | 'adapter' | 'editable'
> & {
  id: string;
  releases: readonly [Release, ...Release[]];
  display: Omit<PluginApp, 'entryId' | 'automatic' | 'personalToken'>;
};
export const standardMcpApps: readonly StandardMcpApp[] = [
  {
    id: 'microsoft-learn',
    authentication: 'auto',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://learn.microsoft.com/api/mcp' }],
    display: {
      name: 'Microsoft Learn',
      category: 'development',
      ecosystem: 'global',
      description: '搜索微软官方文档，阅读技术指南并查找代码示例。',
      examples: [
        {
          icon: 'Search',
          text: '在 Microsoft Learn 查找 Azure Functions 的 TypeScript 快速入门，列出步骤并附上文档链接。',
        },
      ],
    },
  },
  {
    id: 'gitbook',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.gitbook.com/mcp' }],
    display: {
      name: 'GitBook',
      category: 'knowledge',
      ecosystem: 'global',
      description: '检索和整理已授权的 GitBook 知识库、产品文档和帮助中心。',
      examples: [
        { icon: 'FileText', text: '阅读帮助中心最近更新的 FAQ，整理入门文档缺少的步骤。' },
      ],
    },
  },
  {
    id: 'context7',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.context7.com/mcp' }],
    display: {
      name: 'Context7',
      category: 'development',
      ecosystem: 'global',
      description: '按库和版本查找开发文档及代码示例。此预设使用你的 Context7 API Key。',
      examples: [{ icon: 'Search', text: '查找当前版本的框架文档，核对这个 API 的参数。' }],
      credentialGuide: {
        label: 'Context7 API Key',
        url: 'https://context7.com/docs/installation',
      },
    },
  },
  {
    id: 'memos',
    authentication: 'bearer',
    adapter: 'memos',
    editable: true,
    releases: [{ version: '0.1.0', endpoint: 'https://memos.kite.invalid/mcp' }],
    display: {
      name: 'Memos',
      category: 'knowledge',
      ecosystem: 'global',
      description: '搜索、记录和更新自托管的碎片笔记。',
      credentialGuide: {
        label: 'Memos Access Token',
        url: 'https://usememos.com/docs/integrations/mcp',
      },
      examples: [{ icon: 'Search', text: '按主题整理最近一周的 Memos 笔记。' }],
    },
  },
  {
    id: 'siyuan',
    authentication: 'apiKey',
    adapter: 'siyuan',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://siyuan.kite.invalid/mcp' }],
    display: {
      name: '思源笔记 SiYuan',
      category: 'knowledge',
      ecosystem: 'china',
      description: '搜索思源笔记，读取和编辑本机文档块。',
      credentialGuide: {
        label: 'API Token',
        url: 'https://github.com/siyuan-note/siyuan/blob/master/docs/API.zh-CN.md',
      },
      examples: [{ icon: 'Search', text: '在思源笔记中查找与项目计划有关的内容。' }],
    },
  },
  {
    id: 'joplin',
    authentication: 'apiKey',
    adapter: 'joplin',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://joplin.kite.invalid/mcp' }],
    display: {
      name: 'Joplin',
      category: 'knowledge',
      ecosystem: 'global',
      description: '使用 Joplin 内置 MCP 搜索和整理桌面笔记。',
      credentialGuide: {
        label: 'Web Clipper Token',
        url: 'https://joplinapp.org/help/apps/ai_mcp/',
      },
      examples: [{ icon: 'Search', text: '汇总 Joplin 中本月的待办事项。' }],
    },
  },
  {
    id: 'zotero',
    authentication: 'none',
    adapter: 'zotero',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://zotero.kite.invalid/mcp' }],
    display: {
      name: 'Zotero',
      category: 'knowledge',
      ecosystem: 'global',
      description: '通过 Zotero MCP 插件搜索本机文献和阅读批注。',
      credentialGuide: {
        label: '本机文献库访问授权',
        url: 'https://github.com/cookjohn/zotero-mcp/releases',
      },
      examples: [{ icon: 'Search', text: '查找 Zotero 中有关知识管理的论文并整理批注。' }],
    },
  },
  {
    id: 'obsidian',
    authentication: 'bearer',
    adapter: 'obsidian',
    editable: true,
    releases: [{ version: '0.1.0', endpoint: 'https://127.0.0.1:27124/mcp/' }],
    display: {
      name: 'Obsidian',
      category: 'knowledge',
      ecosystem: 'global',
      description:
        '搜索、读取和编辑本机笔记。通过社区插件 Local REST API 连接，使用期间请保持目标库打开。',
      credentialGuide: {
        label: 'Local REST API Key',
        url: 'https://github.com/coddingtonbear/obsidian-local-rest-api#readme',
      },
      examples: [
        {
          icon: 'Search',
          text: '在 Obsidian 中搜索本周的会议笔记，按项目汇总待办并标注来源。',
        },
      ],
    },
  },
  {
    id: 'yuque',
    authentication: 'apiKey',
    adapter: 'yuque',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://www.yuque.com/api/v2' }],
    display: {
      name: '语雀',
      category: 'knowledge',
      ecosystem: 'china',
      description: '只读搜索知识库文档、浏览文档列表和读取正文。仅支持语雀主站，不会修改文档。',
      credentialGuide: {
        label: '语雀 API Token',
        url: 'https://www.yuque.com/settings/tokens',
      },
      examples: [{ icon: 'Search', text: '在语雀搜索项目交接文档，整理要点并保留原文链接。' }],
    },
  },
  {
    id: 'zhihu',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://developer.zhihu.com/api/mcp/v1' }],
    display: {
      name: '知乎 · 内容调研',
      category: 'research',
      ecosystem: 'china',
      description:
        '搜索知乎问答和文章、查看热榜并保留原文链接。需使用知乎数据开放平台的 Access Secret；不提供内容发布。',
      credentialGuide: {
        label: '知乎 Access Secret',
        url: 'https://developer.zhihu.com/docs?key=unified_mcp',
      },
      examples: [
        { icon: 'Search', text: '找三篇关于小团队知识管理的知乎讨论，列出观点和原文链接。' },
      ],
    },
  },
  {
    id: 'gaoding',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://www.gaoding.com/mcp' }],
    display: {
      name: '稿定设计',
      retired: true,
      category: 'design',
      ecosystem: 'china',
      description: '查找素材与创作结果，也可生成营销图。生成可能消耗稿豆；连接不会创建作品。',
      examples: [{ icon: 'Search', text: '查看可用的创作能力，不上传素材、不生成图片。' }],
    },
  },
  {
    id: 'pixso',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://pixso.cn/mcp' }],
    display: {
      name: 'Pixso',
      category: 'design',
      ecosystem: 'china',
      description: '读取已授权的设计稿、组件和素材。需要相应席位和文件权限；写回不是连接的一部分。',
      examples: [{ icon: 'FileText', text: '读取指定图层链接的布局、字号和颜色，不修改设计稿。' }],
    },
  },
  {
    id: 'modao',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://modao.cc/a2-mcp/api' }],
    display: {
      name: '墨刀',
      category: 'design',
      ecosystem: 'china',
      description: '按授权范围读取和管理产品原型；也可用规范在本地生成原型草稿。',
      examples: [
        { icon: 'Workflow', text: '阅读指定原型，梳理页面跳转和异常状态，不修改云端文件。' },
      ],
    },
  },
  {
    id: 'hugging-face',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://huggingface.co/mcp' }],
    display: {
      name: 'Hugging Face',
      category: 'development',
      ecosystem: 'global',
      description:
        '检索模型、数据集和论文。请用仅限所需资源的细粒度只读令牌，不启用推理或计算任务权限。',
      examples: [{ icon: 'Search', text: '比较三个公开模型的参数量和许可证。' }],
      credentialGuide: {
        label: 'Hugging Face 细粒度只读令牌',
        url: 'https://huggingface.co/settings/tokens',
      },
    },
  },
  {
    id: 'intercom',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.intercom.com/mcp' }],
    display: {
      name: 'Intercom（美国站）',
      retired: true,
      category: 'support',
      ecosystem: 'global',
      description: '查询美国工作区已授权的客服对话和帮助中心文章。授权可能包含编辑文章的权限。',
      examples: [{ icon: 'Comments', text: '整理指定客服对话中的常见问题，不修改文章。' }],
    },
  },
  {
    id: 'intercom-eu',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.eu.intercom.com/mcp' }],
    display: {
      name: 'Intercom（欧洲站）',
      category: 'support',
      ecosystem: 'global',
      retired: true,
      description: '查询欧洲工作区已授权的客服对话和帮助中心文章。授权可能包含编辑文章的权限。',
      examples: [{ icon: 'Comments', text: '整理指定客服对话中的常见问题，不修改文章。' }],
    },
  },
  {
    id: 'tencent-docs',
    authentication: 'custom',
    adapter: 'tencentDocs',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://docs.qq.com/openapi/mcp' }],
    display: {
      name: '腾讯文档',
      category: 'knowledge',
      ecosystem: 'china',
      description: '检索授权范围内的文档、表格和演示。个人令牌可能包含编辑权限，不限于只读。',
      examples: [{ icon: 'FileText', text: '汇总指定文档中的待办，不修改原文。' }],
      credentialGuide: {
        label: '腾讯文档个人令牌',
        url: 'https://docs.qq.com/open/auth/mcp.html',
      },
    },
  },
  {
    id: 'pandadoc',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.pandadoc.com/v1/mcp' }],
    display: {
      name: 'PandaDoc（全球站）',
      category: 'knowledge',
      ecosystem: 'global',
      description:
        '查看提案、模板和文档状态。OAuth 权限可能包含写入和发送；欧盟工作区不使用此预设。',
      examples: [{ icon: 'FileText', text: '列出待处理文档和状态，不编辑或发送。' }],
    },
  },
  {
    id: 'buffer',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.buffer.com/mcp' }],
    display: {
      name: 'Buffer',
      category: 'design',
      ecosystem: 'global',
      description: '整理社媒选题和草稿，查看排期与表现。连接不等于授权发布。',
      examples: [{ icon: 'Calendar', text: '整理下周各渠道已排期的内容并指出空缺，不修改排期。' }],
    },
  },
  {
    id: 'feishu',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://mcp.feishu.cn/mcp',
        previewRevision: 'b43453c84dbdfbfcb495803b12e9dcb201947e56',
      },
    ],
    display: {
      name: '飞书',
      category: 'collaboration',
      ecosystem: 'china',
      examples: [
        { icon: 'Checklist', text: '查找上周的项目会议纪要，按负责人整理待办事项。' },
        { icon: 'FileText', text: '找到最新的产品方案，列出上次评审后修改的内容。' },
        { icon: 'Comments', text: '整理项目文档里的未解决评论，按主题归类。' },
      ],
      description: '搜索云文档和群消息，整理会议纪要与待办事项。',
    },
  },
  {
    id: 'linear',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://mcp.linear.app/mcp',
        previewRevision: '084d9882388d3afc1282a07488c02cd7e6028c30',
      },
    ],
    display: {
      name: 'Linear',
      category: 'projects',
      ecosystem: 'global',
      examples: [
        { icon: 'Checklist', text: '列出本周分配给我的任务，按优先级排序。' },
        { icon: 'Workflow', text: '找出当前周期里被阻塞的任务，列出负责人和依赖。' },
        { icon: 'Chart', text: '汇总本周已完成的任务，整理成一份团队周报。' },
      ],
      description: '追踪项目进展，查找并更新分配给你的任务。',
    },
  },
  {
    id: 'todoist',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://ai.todoist.net/mcp' }],
    display: {
      name: 'Todoist',
      category: 'projects',
      ecosystem: 'global',
      examples: [
        { icon: 'Checklist', text: '列出今天到期的待办，按优先级整理。' },
        { icon: 'Calendar', text: '按项目汇总这周的待办和截止日期。' },
      ],
      description: '查看项目、整理待办和截止日期。官方授权包含任务读写权限。',
    },
  },
  {
    id: 'notion',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://mcp.notion.com/mcp',
        previewRevision: 'a6004a514b641dc517c2e88aaff0e95b8758c7de',
      },
    ],
    display: {
      name: 'Notion',
      category: 'knowledge',
      ecosystem: 'global',
      examples: [
        { icon: 'Search', text: '查找最近更新的产品需求文档，汇总关键变化。' },
        { icon: 'Comments', text: '从最近的项目会议记录中提取决定和待办事项。' },
        { icon: 'Calendar', text: '阅读发布计划，按时间整理里程碑和负责人。' },
      ],
      description: '搜索知识库，阅读页面并整理项目文档。',
    },
  },
  {
    id: 'github',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://api.githubcopilot.com/mcp/',
        previewRevision: '7985d7e7a0358c6383587d288dca157cf6c71734',
      },
    ],
    display: {
      name: 'GitHub',
      category: 'development',
      ecosystem: 'global',
      examples: [
        { icon: 'PullRequest', text: '查看当前仓库尚未合并的 PR，汇总审核和 CI 情况。' },
        { icon: 'Workflow', text: '阅读最近提交的变更，列出需要重点回归的功能。' },
        { icon: 'Checklist', text: '查找指派给我的未关闭 Issue，按紧急程度排序。' },
      ],
      description: '浏览代码仓库，查看 Issue、PR 和构建结果。',
      credentialGuide: {
        label: '个人访问令牌',
        url: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
      },
    },
  },
  {
    id: 'gitee',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://api.gitee.com/mcp' }],
    display: {
      name: 'Gitee',
      category: 'development',
      ecosystem: 'china',
      description: '查看码云仓库、Issue 和 Pull Request。',
      examples: [{ icon: 'PullRequest', text: '汇总这个仓库待审的 Pull Request，只查看状态。' }],
      credentialGuide: {
        label: 'Gitee 私人令牌',
        url: 'https://gitee.com/oschina/mcp-gitee/blob/master/docs/install/continue.md',
      },
    },
  },
  {
    id: 'firecrawl',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.firecrawl.dev/v2/mcp' }],
    display: {
      name: 'Firecrawl',
      category: 'research',
      ecosystem: 'global',
      description: '搜索公开网页并提取页面正文，用于调研与资料整理。',
      examples: [{ icon: 'Search', text: '找出这项功能的官方文档并提取配置要求。' }],
      credentialGuide: { label: 'API Key', url: 'https://docs.firecrawl.dev/mcp-server' },
    },
  },
  {
    id: 'zhipu-search',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',
      },
    ],
    display: {
      name: '智谱联网搜索',
      category: 'research',
      ecosystem: 'china',
      description: '搜索中文和海外网页并查看来源。需要支持联网搜索的 GLM Coding Plan Key。',
      examples: [{ icon: 'Search', text: '搜索这个软件的官方更新记录，整理主要变化与来源。' }],
      credentialGuide: {
        label: 'GLM Coding Plan API Key',
        url: 'https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server',
      },
    },
  },
  {
    id: 'tavily',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.tavily.com/mcp/' }],
    display: {
      name: 'Tavily',
      category: 'research',
      ecosystem: 'global',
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
  },
  {
    id: 'perplexity',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://api.perplexity.ai/mcp' }],
    display: {
      name: 'Perplexity',
      category: 'research',
      ecosystem: 'global',
      description: '检索网页、核对来源并整理调研结果。工具调用使用你的 Perplexity API 额度。',
      examples: [{ icon: 'Search', text: '查找这个问题的一手文档，列出可复核的来源。' }],
      credentialGuide: {
        label: 'API Key',
        url: 'https://github.com/perplexityai/modelcontextprotocol',
      },
    },
  },
  {
    id: 'cloudbase-cn',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://tcb-api.cloud.tencent.com/mcp/v1' }],
    display: {
      name: '腾讯云开发',
      category: 'infrastructure',
      ecosystem: 'china',
      description: '查看国内站云开发环境、部署资源及日志。',
      retired: true,
      examples: [{ icon: 'Search', text: '列出已授权的云开发环境，汇总部署状态。' }],
    },
  },
  {
    id: 'yunxiao',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://openapi-rdc.aliyuncs.com/ai/mcp' }],
    display: {
      retired: true,
      name: '阿里云云效',
      category: 'development',
      ecosystem: 'china',
      description: '查询云效项目、代码仓库与流水线。授权沿用云效账号的现有权限，不限于只读。',
      examples: [{ icon: 'Search', text: '汇总当前云效项目最近的流水线状态。' }],
    },
  },
  {
    id: 'maxcompute-cn',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.maxcompute.aliyun.com/mcp' }],
    display: {
      name: 'MaxCompute',
      category: 'data',
      ecosystem: 'china',
      description: '查询阿里云中国站已授权的 MaxCompute 项目与数据目录。',
      examples: [{ icon: 'Search', text: '列出当前账号可访问的 MaxCompute 项目和表元数据。' }],
    },
  },
  {
    id: 'atlassian',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.atlassian.com/v2/mcp' }],
    display: {
      name: 'Atlassian Rovo',
      category: 'projects',
      ecosystem: 'global',
      description: '在 Jira 与 Confluence 中检索问题单和团队文档。',
      examples: [{ icon: 'Search', text: '找出当前项目里尚未解决的 Jira 问题并汇总。' }],
    },
  },
  {
    id: 'clickup',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.clickup.com/mcp' }],
    display: {
      name: 'ClickUp',
      category: 'projects',
      ecosystem: 'global',
      description: '查找任务、列表与文档，梳理团队进度。',
      examples: [{ icon: 'Search', text: '列出分配给我的未完成任务，按截止日期整理。' }],
    },
  },
  {
    id: 'monday',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.monday.com/mcp' }],
    display: {
      name: 'monday.com',
      category: 'projects',
      ecosystem: 'global',
      description: '读取工作板、条目与进度，汇总团队工作。',
      examples: [{ icon: 'Search', text: '查看项目工作板，汇总还未更新状态的条目。' }],
    },
  },
  {
    id: 'gitlab',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://gitlab.com/api/v4/mcp' }],
    display: {
      name: 'GitLab.com',
      category: 'development',
      ecosystem: 'global',
      description: '搜索 GitLab.com 项目中的议题、合并请求和流水线。',
      examples: [{ icon: 'Search', text: '汇总当前 GitLab 项目等待审查的合并请求。' }],
    },
  },
  {
    id: 'render',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.render.com/mcp' }],
    display: {
      name: 'Render',
      category: 'infrastructure',
      ecosystem: 'global',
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
  },
  {
    id: 'guance-hangzhou',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://owl-mcp.guance.com/mcp' }],
    display: {
      name: '观测云 OWL（杭州）',
      retired: true,
      category: 'infrastructure',
      ecosystem: 'china',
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
  },
  {
    id: 'sentry',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.sentry.dev/mcp' }],
    display: {
      name: 'Sentry',
      category: 'infrastructure',
      ecosystem: 'global',
      description: '查询应用异常、问题和相关诊断信息。',
      examples: [{ icon: 'Search', text: '查看最近出现频率最高的错误，列出影响范围。' }],
    },
  },
  {
    id: 'cloudflare',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.cloudflare.com/mcp' }],
    display: {
      name: 'Cloudflare',
      category: 'infrastructure',
      ecosystem: 'global',
      description: '查看已授权的 Cloudflare 账户资源和服务配置。',
      examples: [{ icon: 'Search', text: '列出当前账户的 Workers，并整理可见的部署信息。' }],
    },
  },
  {
    id: 'posthog',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.posthog.com/mcp' }],
    display: {
      name: 'PostHog',
      category: 'data',
      ecosystem: 'global',
      description: '查看产品事件、分析报表与功能开关。',
      examples: [{ icon: 'Search', text: '汇总最近一周的关键产品事件趋势。' }],
    },
  },
  {
    id: 'airtable',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.airtable.com/mcp' }],
    display: {
      name: 'Airtable',
      category: 'data',
      ecosystem: 'global',
      description: '查找数据表和记录，从结构化数据中提取结果。',
      examples: [{ icon: 'Search', text: '列出当前工作区可访问的表和各表的关键字段。' }],
    },
  },
  {
    id: 'miro',
    authentication: 'oauth',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.miro.com/' }],
    display: {
      name: 'Miro',
      category: 'design',
      ecosystem: 'global',
      description: '查找团队白板，整理便签和协作内容。',
      examples: [{ icon: 'Search', text: '总结选定白板上的决策、疑问与下一步。' }],
    },
  },
  {
    id: 'zread',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://open.bigmodel.cn/api/mcp/zread/mcp',
      },
    ],
    display: {
      name: '智谱 ZRead',
      retired: true,
      category: 'development',
      ecosystem: 'china',
      description: '检索 GitHub 开源仓库的文档、目录和代码；不连接私有仓库。',
      examples: [{ icon: 'Search', text: '读这个开源库的目录和文档，说明客户端从哪里启动。' }],
      credentialGuide: {
        label: 'GLM Coding Plan API Key',
        url: 'https://docs.bigmodel.cn/cn/coding-plan/mcp/zread-mcp-server',
      },
    },
  },
  {
    id: 'exa',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [{ version: '0.1.0', endpoint: 'https://mcp.exa.ai/mcp' }],
    display: {
      name: 'Exa',
      category: 'research',
      ecosystem: 'global',
      description: '搜索公开网页并提取正文。此预设使用你的 Exa API Key，不启用外部 Agent 工具。',
      examples: [{ icon: 'Search', text: '查找近期的官方公告，附上原始链接。' }],
      credentialGuide: {
        label: 'Exa API Key',
        url: 'https://github.com/exa-labs/exa-mcp-server#authentication',
      },
    },
  },
  {
    id: 'bailian-search',
    authentication: 'bearer',
    adapter: 'standard',
    editable: false,
    releases: [
      {
        version: '0.1.0',
        endpoint: 'https://dashscope.aliyuncs.com/api/v1/mcps/WebSearch/mcp',
      },
    ],
    display: {
      name: '阿里云百炼联网搜索',
      retired: true,
      category: 'research',
      ecosystem: 'china',
      description: '使用阿里云百炼中国站的联网搜索。需在百炼开通服务并使用对应 API Key。',
      examples: [{ icon: 'Search', text: '找出阿里云百炼最近的官方公告及原文。' }],
      credentialGuide: {
        label: '阿里云百炼 API Key',
        url: 'https://help.aliyun.com/zh/model-studio/mcp-external-calls',
      },
    },
  },
];
export function appConnectionConfig(entryId?: string, endpoint?: string) {
  const app = standardMcpApps.find((item) => 'kite-apps:' + item.id === entryId);
  if (!app || (endpoint !== undefined && !app.releases.some((item) => item.endpoint === endpoint)))
    return;
  const { authentication, adapter, editable } = app;
  return {
    type: 'http',
    endpoint: endpoint ?? app.releases[0].endpoint,
    authentication,
    adapter,
    editable,
  } satisfies McpConnectionConfig;
}
