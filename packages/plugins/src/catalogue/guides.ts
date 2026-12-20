import type { GoogleWorkspaceService } from '../google-workspace';
import type { AppCategory } from './apps';

export type GoogleConnectionCapability = {
  service: GoogleWorkspaceService;
  name: string;
  description: string;
};

export type AppConnectionGuide = {
  id: string;
  name: string;
  category: AppCategory;
  ecosystem: 'china' | 'global';
  description: string;
  requirement: string;
  url: `https://${string}`;
  googleServices?: readonly GoogleConnectionCapability[];
};

// Static guides are never installation sources. Google entries select a fixed Native connector.
export const appConnectionGuides: readonly AppConnectionGuide[] = [
  {
    id: 'dingtalk',
    name: '钉钉',
    category: 'collaboration',
    ecosystem: 'china',
    description: '接入文档、日历、表格和待办等办公能力。',
    requirement:
      '在钉钉 MCP 广场开通所需服务。不同服务的连接地址各不相同；包含凭据的地址不要分享。',
    url: 'https://mcp.dingtalk.com/',
  },
  {
    id: 'wecom',
    name: '企业微信',
    category: 'collaboration',
    ecosystem: 'china',
    description: '查看企业微信面向智能体的官方接入方式。',
    requirement: '请按官方指引确认企业和管理权限；Kite 未内置通用远程连接。',
    url: 'https://work.weixin.qq.com/nl/index/aicli',
  },
  {
    id: 'wps-365',
    name: 'WPS 365',
    category: 'knowledge',
    ecosystem: 'china',
    description: '接入企业办公的日历和协作能力。',
    requirement: '需要在企业开放平台创建应用、申请对应能力权限并完成用户授权。',
    url: 'https://open.wps.cn/documents/app-integration-dev/mcp-server/use-guide',
  },
  {
    id: 'amap',
    name: '高德地图',
    category: 'maps',
    ecosystem: 'china',
    description: '查询地点、路线、天气和周边服务。',
    requirement: '需要高德 Web 服务 Key。连接地址含凭据；Kite 暂不提供一键安装。',
    url: 'https://lbs.amap.com/api/mcp-server/gettingstarted',
  },
  {
    id: 'baidu-maps',
    name: '百度地图',
    category: 'maps',
    ecosystem: 'china',
    description: '查找地点、规划路线和查询地理信息。',
    requirement: '地图服务需单独申请服务端 AK，公开开发文档检索不等同于地图查询。',
    url: 'https://lbs.baidu.com/docs/ai?title=docs-mcp%2Fguide',
  },
  {
    id: 'aliyun-openapi',
    name: '阿里云 OpenAPI',
    category: 'infrastructure',
    ecosystem: 'china',
    description: '按授权范围接入阿里云资源和 OpenAPI。',
    requirement: '先在控制台选择服务、权限和授权方式，再使用生成的配置。',
    url: 'https://help.aliyun.com/zh/openapi/user-guide/openapi-mcp-server-guide',
  },
  {
    id: 'volcengine',
    name: '火山引擎',
    category: 'infrastructure',
    ecosystem: 'china',
    description: '检索云服务文档和已授权的云资源。',
    requirement: '接入时请按官方指南选定只读或操作确认模式；Kite 不使用未设权限模式的默认地址。',
    url: 'https://docs.volcengine.com/docs/agent-toolkit/connect-agent-with-mcp',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'collaboration',
    ecosystem: 'global',
    description: '查找团队频道、讨论和已授权的消息。',
    requirement: '需要配置 Slack 应用的 OAuth 客户端，工作区也可能要求管理员批准。',
    url: 'https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/',
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    category: 'knowledge',
    ecosystem: 'global',
    description: '查找云端文件，按需读取 Google Docs 文档和 Google Sheets 表格。',
    requirement: '使用 Google Cloud 桌面 OAuth 客户端，仅授权所选服务。',
    url: 'https://developers.google.com/workspace/drive/api/guides/configure-mcp-server',
    googleServices: [
      { service: 'drive', name: 'Google Drive', description: '查找和读取云端文件。' },
      { service: 'docs', name: 'Google Docs', description: '读取文档内容。' },
      { service: 'sheets', name: 'Google Sheets', description: '读取表格和单元格。' },
    ],
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    category: 'projects',
    ecosystem: 'global',
    description: '仅查看日历列表。',
    requirement: '使用 Google Cloud 桌面 OAuth 客户端，仅授权所选服务。',
    url: 'https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server',
    googleServices: [
      { service: 'calendar', name: 'Google Calendar', description: '仅查看日历列表。' },
    ],
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'collaboration',
    ecosystem: 'global',
    description: '搜索和读取已授权的邮件。不提供发送或修改邮件。',
    requirement: '使用 Google Cloud 桌面 OAuth 客户端，启用 Gmail API 和 Gmail MCP API。',
    url: 'https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server',
    googleServices: [
      { service: 'gmail', name: 'Gmail', description: '只读访问，不发送或修改邮件。' },
    ],
  },
  {
    id: 'asana',
    name: 'Asana',
    category: 'projects',
    ecosystem: 'global',
    description: '整理项目、日程和团队待办。',
    requirement: '当前服务器要求预先注册 OAuth 客户端，不支持动态注册。',
    url: 'https://developers.asana.com/docs/connecting-mcp-clients-to-asanas-v2-server',
  },
  {
    id: 'figma',
    name: 'Figma',
    category: 'design',
    ecosystem: 'global',
    description: '在支持的客户端中读取设计稿和组件信息。',
    requirement: '远程服务要求支持的客户端；Kite 的客户端权限尚未核实。',
    url: 'https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'infrastructure',
    ecosystem: 'global',
    description: '查看项目、部署和运行日志。',
    requirement: 'Vercel 对 MCP 客户端有限制；Kite 的客户端权限尚未核实。',
    url: 'https://vercel.com/docs/agent-resources/vercel-mcp',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    category: 'data',
    ecosystem: 'global',
    description: '查询数据库项目、表结构及开发环境。',
    requirement: '建议先限定开发项目并开启只读；Kite 目前不预填未限定范围的连接。',
    url: 'https://supabase.com/docs/guides/ai-tools/mcp',
  },
  {
    id: 'canva',
    name: 'Canva',
    category: 'design',
    ecosystem: 'global',
    description: '制作封面、海报和社媒素材，搜索和编辑已有设计。',
    requirement: 'Kite 需要先注册并启用 Canva MCP 的 OAuth 应用；目前不提供直接连接。',
    url: 'https://www.canva.dev/docs/apps/mcp/access/',
  },
  {
    id: 'gamma',
    name: 'Gamma',
    category: 'design',
    ecosystem: 'global',
    description: '将内容大纲整理成演示文稿、文档或社媒素材。',
    requirement: '平台接入方需向 Gamma 申请 MCP 接入并登记回调地址；生成会消耗账号积分。',
    url: 'https://developers.gamma.app/mcp/gamma-mcp-server',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    category: 'data',
    ecosystem: 'global',
    description: '接入 Stripe 文档和已授权的账单数据。',
    requirement: '先在测试环境验证，并使用最小权限；Kite 不预配置真实账单的读写权限。',
    url: 'https://docs.stripe.com/mcp',
  },
  {
    id: 'datadog',
    name: 'Datadog',
    category: 'infrastructure',
    ecosystem: 'global',
    description: '查看已授权组织的指标、日志和服务状态。',
    requirement: '连接地址须匹配工作区站点，优先使用 OAuth；组织可能要求管理员开通。',
    url: 'https://docs.datadoghq.com/mcp_server/setup/',
  },
];
